#import <QuartzCore/QuartzCore.h>
#include "screenshot_movie.m"
// Compiled with screenshot_mac.m. A session owns one fixed display crop.
// No microphone, camera or input monitoring. MP4 uses a temporary writer file.
@interface WaoRegion : NSObject
@property(nonatomic, strong) SCContentFilter *filter API_AVAILABLE(macos(14.0));
@property(nonatomic, strong) SCStreamConfiguration *configuration API_AVAILABLE(macos(14.0));
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, strong) NSPanel *border;
@property(nonatomic) NSRect original;
@property(nonatomic) BOOL gif;
@property(nonatomic) BOOL horizontal;
@property(nonatomic) CGPoint scrollPoint;
@property(nonatomic) CGRect scrollBounds;
@property(nonatomic) CGWindowID scrollWindow;
@property(nonatomic) pid_t scrollOwner;
@property(nonatomic) int32_t scrollStep;
@property(nonatomic) BOOL scrollPrepared;
@property(nonatomic,strong) WaoMovie *movie;
@property(nonatomic) double speed;
@property(nonatomic, strong) NSMutableArray<NSData *> *frames;
@property(nonatomic, strong) NSMutableArray<NSNumber *> *times;
@property(nonatomic) NSUInteger stored;
@end
@implementation WaoRegion
@end

static NSData *wao_encode_gif(NSArray<NSData *> *frames, NSArray<NSNumber *> *times) {
  if (!frames.count || frames.count != times.count) return nil;
  NSMutableData *out = [NSMutableData data];
  CGImageDestinationRef dst = CGImageDestinationCreateWithData(
      (__bridge CFMutableDataRef)out, CFSTR("com.compuserve.gif"), frames.count, NULL);
  if (!dst) return nil;
  NSDictionary *props = @{(__bridge NSString *)kCGImagePropertyGIFDictionary:
      @{(__bridge NSString *)kCGImagePropertyGIFLoopCount:@0}};
  CGImageDestinationSetProperties(dst, (__bridge CFDictionaryRef)props);
  BOOL ok = YES;
  for (NSUInteger i = 0; i < frames.count; i++) {
    @autoreleasepool {
      CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)frames[i], NULL);
      if (!src) { ok = NO; break; }
      CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
      CFRelease(src);
      if (!img) { ok = NO; break; }
      double delay = i+1 < frames.count ? times[i+1].doubleValue - times[i].doubleValue :
          (i ? times[i].doubleValue - times[i-1].doubleValue : 0.1);
      NSDictionary *options = @{(__bridge NSString *)kCGImagePropertyGIFDictionary:
          @{(__bridge NSString *)kCGImagePropertyGIFDelayTime:@(MAX(0.04, MIN(delay, 2.0)))}};
      CGImageDestinationAddImage(dst, img, (__bridge CFDictionaryRef)options);
      CGImageRelease(img);
      if (out.length > 40 * 1024 * 1024) { ok = NO; break; }
    }
  }
  ok = ok && CGImageDestinationFinalize(dst);
  CFRelease(dst);
  return ok && out.length <= 40 * 1024 * 1024 ? out : nil;
}

typedef struct {
  uint32_t displayId;
  double x, y, width, height, scale;
} WaoDisplay;

static BOOL wao_display_matches(WaoDisplay d, uint32_t displayId, CGRect bounds, double scale) {
  return d.displayId && d.displayId == displayId && d.scale == scale &&
      CGRectEqualToRect(bounds, CGRectMake(d.x, d.y, d.width, d.height));
}

int wao_layout_matches(const WaoDisplay *expected, size_t count) {
  __block BOOL matches = NO;
  wao_run_on_main_sync(^{
    NSArray<NSScreen *> *screens = NSScreen.screens;
    if (!count || count != screens.count) return;
    for (size_t i = 0; i < count; i++) {
      WaoDisplay d = expected[i];
      if (!d.displayId || !CGDisplayIsActive(d.displayId)) return;
      CGRect bounds = CGDisplayBounds(d.displayId);
      BOOL found = NO;
      for (NSScreen *screen in screens) {
        uint32_t displayId = [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
        if (wao_display_matches(d, displayId, bounds, screen.backingScaleFactor)) { found = YES; break; }
      }
      if (!found) return;
    }
    matches = YES;
  });
  return matches;
}

static const NSUInteger WaoGifBudget = 48 * 1024 * 1024;
static BOOL wao_append_frame(WaoRegion *region, NSData *data, NSNumber *now) {
  if (region.stored >= WaoGifBudget || data.length > WaoGifBudget - region.stored) return NO;
  [region.times addObject:now];
  [region.frames addObject:data];
  region.stored += data.length;
  return YES;
}

void wao_region_release(void *ptr, int restore);

// Bind the centre of the original crop to one window. Never move the pointer,
// activate the target, or fall back to posting a system-wide wheel event.
static BOOL wao_match_scroll_window(WaoRegion *region, NSArray *windows, BOOL bind,
                                    CGWindowID (^dockHit)(pid_t, CGRect)) {
  CGWindowID requiredHit = 0;
  for (NSDictionary *info in windows) {
    CGWindowID number = [info[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
    if (number == region.window.windowNumber || number == region.border.windowNumber) continue;
    if ([info[(__bridge NSString *)kCGWindowAlpha] doubleValue] <= 0.01) continue;
    CGRect bounds;
    NSDictionary *rect = info[(__bridge NSString *)kCGWindowBounds];
    if (!rect || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)rect, &bounds) ||
        !CGRectContainsPoint(bounds, region.scrollPoint)) continue;
    NSInteger layer = [info[(__bridge NSString *)kCGWindowLayer] integerValue];
    pid_t pid = [info[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    if (!number || pid <= 0) return NO;
    // A full-display Dock surface can precede every application on the
    // primary screen even though it doesn't receive mouse events.
    if (layer == kCGDockWindowLevel && dockHit && !requiredHit) {
      requiredHit = dockHit(pid, bounds);
      if (!requiredHit || requiredHit == number) return NO;
      continue;
    }
    if (layer != NSNormalWindowLevel && layer != NSFloatingWindowLevel) return NO;
    if (requiredHit && requiredHit != number) return NO;
    if (bind && !region.scrollWindow) {
      region.scrollWindow = number;
      region.scrollOwner = pid;
      region.scrollBounds = bounds;
    }
    return region.scrollWindow == number && region.scrollOwner == pid &&
        CGRectEqualToRect(region.scrollBounds, bounds);
  }
  return NO;
}

static BOOL wao_scroll_target(WaoRegion *region, BOOL bind) {
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
  return wao_match_scroll_window(region, windows, bind, ^CGWindowID(pid_t pid, CGRect bounds) {
    NSRunningApplication *owner = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if (![owner.bundleIdentifier isEqualToString:@"com.apple.dock"]) return 0;
    CGDirectDisplayID display = 0;
    uint32_t count = 0;
    if (CGGetDisplaysWithPoint(region.scrollPoint, 1, &display, &count) != kCGErrorSuccess ||
        !count || !CGRectEqualToRect(bounds, CGDisplayBounds(display))) return 0;
    NSPoint point = NSMakePoint(region.scrollPoint.x, NSMaxY(NSScreen.screens.firstObject.frame) - region.scrollPoint.y);
    NSInteger hit = [NSWindow windowNumberAtPoint:point belowWindowWithWindowNumber:0];
    if (hit && hit == region.window.windowNumber)
      hit = [NSWindow windowNumberAtPoint:point belowWindowWithWindowNumber:hit];
    if (hit && hit == region.border.windowNumber)
      hit = [NSWindow windowNumberAtPoint:point belowWindowWithWindowNumber:hit];
    return hit > 0 ? (CGWindowID)hit : 0;
  });
}

// Finish resolving the target before taking the reference frame. The window
// server may still be retiring the selector when the toolbar first appears.
// Never bind a new target after sampling has begun, even in manual mode.
static void wao_prepare_scroll(WaoRegion *region) {
  if (!region.scrollStep || region.scrollPrepared) return;
  region.scrollPrepared = YES;
  for (int i = 0; !region.scrollWindow && i < 5; i++) {
    if (i) [NSThread sleepForTimeInterval:0.06];
    wao_run_on_main_sync(^{
      if (region.window.visible && region.border.visible) wao_scroll_target(region, YES);
    });
  }
}

static int32_t wao_effective_scroll_step(WaoRegion *region, int32_t stepOverride) {
  if (stepOverride > 0) return MAX(12, MIN(240, stepOverride));
  return region.scrollStep;
}

// While the capture panel is key, posting a wheel to our own PID can route it
// straight back to the toolbar. Hit-test the original WebView in screen points
// and scroll just its innermost container. No page content leaves WebKit.
static BOOL wao_scroll_webview_with_step(WaoRegion *region, NSWindow *target, int32_t stepOverride) API_AVAILABLE(macos(14.0)) {
  int32_t step = wao_effective_scroll_step(region, stepOverride);
  if (step <= 0) return NO;
  if (!target || target.windowNumber != region.scrollWindow || region.scrollOwner != getpid() ||
      target == region.window || target == region.border) return NO;
  NSPoint screen = NSMakePoint(region.scrollPoint.x, NSMaxY(NSScreen.screens.firstObject.frame) - region.scrollPoint.y);
  NSPoint local = [target convertPointFromScreen:screen];
  NSView *hit = [target.contentView hitTest:local];
  while (hit && ![hit isKindOfClass:WKWebView.class]) hit = hit.superview;
  if (!hit) return NO;
  WKWebView *web = (WKWebView *)hit;
  NSPoint point = [web convertPoint:local fromView:nil];
  if (!NSPointInRect(point, web.bounds)) return NO;
  CGFloat y = web.isFlipped ? point.y - NSMinY(web.bounds) : NSMaxY(web.bounds) - point.y;
  double zoom = web.pageZoom > 0 ? web.pageZoom : 1.0;
  double maxRatio = stepOverride > 0 ? 0.65 : 0.25;
  NSDictionary *args = @{@"x":@((point.x - NSMinX(web.bounds)) / NSWidth(web.bounds)),
                         @"y":@(y / NSHeight(web.bounds)), @"horizontal":@(region.horizontal),
                         @"step":@(step / zoom), @"maxRatio":@(maxRatio)};
  NSString *script =
      @"let node = document.elementFromPoint(x * innerWidth, y * innerHeight);"
       "for (; node; node = node.parentElement) {"
       "  const style = getComputedStyle(node);"
       "  const overflow = horizontal ? style.overflowX : style.overflowY;"
       "  const size = horizontal ? node.clientWidth : node.clientHeight;"
       "  if ((horizontal ? node.scrollWidth : node.scrollHeight) <= size) continue;"
       "  if (!['auto','scroll','overlay'].includes(overflow) &&"
       "      !(node === document.scrollingElement && overflow === 'visible')) continue;"
       "  const amount = Math.min(step, Math.max(1, Math.floor(size * maxRatio)));"
       "  node.scrollBy({left: horizontal ? amount : 0, top: horizontal ? 0 : amount, behavior:'instant'});"
       "  break;"
       "}";
  [web callAsyncJavaScript:script arguments:args inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
      completionHandler:nil];
  return YES;
}

static BOOL wao_scroll_webview(WaoRegion *region, NSWindow *target) API_AVAILABLE(macos(14.0)) {
  return wao_scroll_webview_with_step(region, target, 0);
}

static CGEventRef wao_scroll_event_with_step(WaoRegion *region, BOOL line, int32_t stepOverride) CF_RETURNS_RETAINED {
  int32_t delta = line ? -1 : -wao_effective_scroll_step(region, stepOverride);
  CGEventRef event = CGEventCreateScrollWheelEvent2(NULL, line ? kCGScrollEventUnitLine : kCGScrollEventUnitPixel, 2,
      region.horizontal ? 0 : delta, region.horizontal ? delta : 0, 0);
  if (event) {
    CGEventSetFlags(event, 0);
    CGEventSetLocation(event, region.scrollPoint);
    CGEventSetIntegerValueField(event, kCGEventTargetUnixProcessID, region.scrollOwner);
  }
  return event;
}

static CGEventRef wao_scroll_event(WaoRegion *region, BOOL line) CF_RETURNS_RETAINED {
  return wao_scroll_event_with_step(region, line, 0);
}

// Query only the bound application's scroll area. Do not perform an increment
// on the element under the pointer (it could be a slider or a number field).
static id wao_ax_child(AXUIElementRef element, CFStringRef attribute) {
  CFTypeRef result = NULL;
  if (AXUIElementCopyAttributeValue(element, attribute, &result) != kAXErrorSuccess || !result) return nil;
  return CFBridgingRelease(result);
}

static id wao_scroll_bar(WaoRegion *region) {
  if (region.scrollOwner <= 0 || region.scrollOwner == getpid() || !AXIsProcessTrusted()) return nil;
  AXUIElementRef app = AXUIElementCreateApplication(region.scrollOwner);
  if (!app) return nil;
  CFTimeInterval deadline = CACurrentMediaTime() + 0.3;
  AXUIElementSetMessagingTimeout(app, 0.12);
  AXUIElementRef hit = NULL;
  AXError error = AXUIElementCopyElementAtPosition(app, region.scrollPoint.x, region.scrollPoint.y, &hit);
  CFRelease(app);
  if (error != kAXErrorSuccess || !hit) return nil;
  id node = CFBridgingRelease(hit);
  CFStringRef axis = region.horizontal ? kAXHorizontalScrollBarAttribute : kAXVerticalScrollBarAttribute;
  for (int i = 0; node && i < 16 && CACurrentMediaTime() < deadline; i++) {
    AXUIElementRef element = (__bridge AXUIElementRef)node;
    if (CFGetTypeID(element) != AXUIElementGetTypeID()) break;
    pid_t elPid = 0;
    if (AXUIElementGetPid(element, &elPid) != kAXErrorSuccess || elPid <= 0 ||
        elPid == getpid() || elPid != region.scrollOwner) {
      break;
    }
    AXUIElementSetMessagingTimeout(element, 0.12);
    id bar = wao_ax_child(element, axis);
    if (bar && CFGetTypeID((__bridge CFTypeRef)bar) == AXUIElementGetTypeID()) {
      AXUIElementRef scrollBar = (__bridge AXUIElementRef)bar;
      pid_t pid = 0;
      if (AXUIElementGetPid(scrollBar, &pid) == kAXErrorSuccess && pid == region.scrollOwner &&
          pid != getpid()) {
        AXUIElementSetMessagingTimeout(scrollBar, 0.12);
        if ([wao_ax_child(scrollBar, kAXRoleAttribute) isEqual:(__bridge NSString *)kAXScrollBarRole])
          return bar;
      }
    }
    node = wao_ax_child(element, kAXParentAttribute);
  }
  return nil;
}

int wao_region_scroll(void *ptr, int alternate, int32_t stepOverride) {
  @autoreleasepool {
    WaoRegion *region = (__bridge WaoRegion *)ptr;
    if (!region.scrollStep || !CGPreflightScreenCaptureAccess()) return 0;
    if (!region.scrollWindow) return -2;
    if (region.scrollOwner == getpid()) {
      __block int status = 0;
      wao_run_on_main_sync(^{
        if (@available(macOS 14.0, *)) {
          if (!region.window.visible || !region.border.visible || !wao_scroll_target(region, NO)) return;
          NSWindow *target = [NSApp windowWithWindowNumber:region.scrollWindow];
          status = (stepOverride > 0 ? wao_scroll_webview_with_step(region, target, stepOverride)
                                     : wao_scroll_webview(region, target)) ? 1 : -3;
        }
      });
      return status;
    }
    BOOL canPost = CGPreflightPostEventAccess();
    if (!canPost && !AXIsProcessTrusted()) return -1;
    // AX calls can wait on another process. Keep them off AppKit's main queue
    // and recheck the original window after resolving the element.
    id bar = alternate || !canPost ? wao_scroll_bar(region) : nil;
    __block BOOL valid = NO;
    wao_run_on_main_sync(^{
      valid = region.window.visible && region.border.visible && wao_scroll_target(region, NO);
    });
    if (!valid) return 0;
    if (bar) {
      AXError status = AXUIElementPerformAction((__bridge AXUIElementRef)bar, kAXIncrementAction);
      // An unresponsive application may still handle the action later.
      if (status == kAXErrorSuccess || status == kAXErrorCannotComplete) return 1;
    }
    if (!canPost) return -1;
    CGEventRef event = stepOverride > 0 ? wao_scroll_event_with_step(region, alternate, stepOverride)
                                        : wao_scroll_event(region, alternate);
    if (!event) return 0;
    CGEventPostToPid(region.scrollOwner, event);
    CFRelease(event);
    return 1;
  }
}

static NSRect wao_region_toolbar_frame(NSRect box, NSRect screen, CGFloat width, CGFloat height) {
  CGFloat left = MAX(NSMinX(screen), MIN(NSMidX(box) - width / 2, NSMaxX(screen) - width));
  CGFloat above = NSMaxY(box) + 8;
  if (above >= NSMinY(screen) && above + height <= NSMaxY(screen)) {
    return NSMakeRect(left, above, width, height);
  }
  CGFloat below = NSMinY(box) - height - 8;
  if (below >= NSMinY(screen) && below + height <= NSMaxY(screen)) {
    return NSMakeRect(left, below, width, height);
  }
  CGFloat sideY = MAX(NSMinY(screen), MIN(NSMaxY(box) - height, NSMaxY(screen) - height));
  CGFloat rightX = NSMaxX(box) + 8;
  if (rightX >= NSMinX(screen) && rightX + width <= NSMaxX(screen)) {
    return NSMakeRect(rightX, sideY, width, height);
  }
  CGFloat leftX = NSMinX(box) - width - 8;
  if (leftX >= NSMinX(screen) && leftX + width <= NSMaxX(screen)) {
    return NSMakeRect(leftX, sideY, width, height);
  }
  return NSMakeRect(left, NSMaxY(screen) - height, width, height);
}

void *wao_region_open(void *nsWindow, uint32_t displayId, double dx, double x, double y,
                      double w, double h, double scale, int format, int cursor, int maxEdge, double speed,
                      int horizontal) {
  @autoreleasepool {
    if (@available(macOS 14.0, *)) {
      if (!CGPreflightScreenCaptureAccess()) return NULL;
      if (!nsWindow) return NULL;
      WaoRegion *region = [WaoRegion new];
      __block NSInteger number = 0, borderNumber = 0;
      SCStreamConfiguration *cfg = [SCStreamConfiguration new];
      cfg.sourceRect = CGRectMake(x, y, w, h);
      BOOL gif = format==1;
      BOOL mp4 = format==2;
      double factor = format ? MIN(scale, maxEdge / MAX(w,h)) : scale;
      cfg.width = MAX(1, llround(w*factor));
      cfg.height = MAX(1, llround(h*factor));
      if (mp4) {
        cfg.width = MAX(32,cfg.width & ~(size_t)1);
        cfg.height = MAX(32,cfg.height & ~(size_t)1);
        region.movie = [[WaoMovie alloc] initWithWidth:cfg.width height:cfg.height];
        if (!region.movie) return NULL;
      }
      region.speed=speed;
      cfg.showsCursor = format && cursor;
      cfg.capturesAudio = NO;
      region.configuration = cfg;
      region.gif = gif;
      region.frames = [NSMutableArray array];
      region.times = [NSMutableArray array];
      wao_run_on_main_sync(^{
        WaoCapturePanel *win = wao_overlay(nsWindow);
        if (!win.visible) return;
        region.window = win;
        number = win.windowNumber;
        region.original = win.frame;
        NSRect box = NSMakeRect(dx + x, NSMaxY(region.original) - y - h, w, h);
        NSPanel *border = [[NSPanel alloc] initWithContentRect:NSInsetRect(box,-2,-2)
            styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
            backing:NSBackingStoreBuffered defer:NO];
        border.animationBehavior = NSWindowAnimationBehaviorNone;
        border.releasedWhenClosed = NO;
        border.hidesOnDeactivate = NO;
        border.ignoresMouseEvents = YES;
        border.hasShadow = NO;
        border.opaque = NO;
        border.backgroundColor = NSColor.clearColor;
        border.level = win.level - 1;
        border.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
        border.contentView.wantsLayer = YES;
        border.contentView.layer.borderColor = (format ? NSColor.systemRedColor : NSColor.systemBlueColor).CGColor;
        border.contentView.layer.borderWidth = 2;
        [border setFrame:NSInsetRect(box,-2,-2) display:NO];
        [border orderFrontRegardless];
        [border displayIfNeeded];
        [CATransaction flush];
        region.border = border;
        borderNumber = border.windowNumber;
        NSRect screen = NSInsetRect(win.screen.visibleFrame, 8, 8);
        CGFloat width = MIN(format ? 420 : 544, screen.size.width), height = 62;
        [win setFrame:wao_region_toolbar_frame(box, screen, width, height) display:YES];
        if (!format) {
          [win displayIfNeeded];
          [CATransaction flush];
          region.horizontal = horizontal != 0;
          CGRect displayBounds = CGDisplayBounds(displayId);
          region.scrollPoint = CGPointMake(displayBounds.origin.x + x + w/2, displayBounds.origin.y + y + h/2);
          region.scrollStep = MIN(100, MAX(1, floor((horizontal ? w : h) * 0.18)));
          wao_scroll_target(region, YES);
        }
      });
      if (!region.window) return NULL;
      // Resolve both windows after ordering the border. macOS may animate its
      // initial frame inside the crop even when its final bounds are outside.
      SCDisplay *display = nil;
      NSMutableArray<SCWindow *> *excluded = [NSMutableArray array];
      BOOL found = NO, foundBorder = NO;
      for (int attempt = 0; attempt < 5; attempt++) {
        if (attempt) [NSThread sleepForTimeInterval:0.045];
        SCShareableContent *content = wao_shareable_content();
        if (!content) break;
        display = nil;
        for (SCDisplay *d in content.displays) {
          if (d.displayID == displayId) { display = d; break; }
        }
        [excluded removeAllObjects];
        found = foundBorder = NO;
        for (SCWindow *window in content.windows) {
          if (window.windowID == number) found = YES;
          if (window.windowID == borderNumber) foundBorder = YES;
          if (window.windowID == number || window.windowID == borderNumber ||
              (window.owningApplication.processID == getpid() &&
              [window.title isEqualToString:@"WAO · 截图"])) [excluded addObject:window];
        }
        if (found && foundBorder) break;
      }
      if (!display || !found || !foundBorder) {
        wao_region_release((__bridge_retained void *)region, 1);
        return NULL;
      }
      region.filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:excluded];
      return (__bridge_retained void *)region;
    }
    return NULL;
  }
}

int wao_region_read(void *ptr, int finish, uint8_t **bytes, size_t *size) {
  @autoreleasepool {
    if (@available(macOS 14.0, *)) {
      WaoRegion *region = (__bridge WaoRegion *)ptr;
      NSData *data = nil;
      if (finish) {
        if (region.movie) data = [region.movie finish];
        else if (region.gif) {
          NSMutableArray *times=[NSMutableArray array];
          for (NSNumber *time in region.times) [times addObject:@(time.doubleValue / region.speed)];
          data = wao_encode_gif(region.frames, times);
        } else return 1;
        if (!data) return -3;
      } else {
        if (!CGPreflightScreenCaptureAccess()) return -2;
        if (region.gif && (region.frames.count >= 200 || region.stored >= WaoGifBudget ||
            (region.times.count && NSProcessInfo.processInfo.systemUptime - region.times[0].doubleValue >= 20))) return 2;
        wao_prepare_scroll(region);
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block id image = nil;
        [SCScreenshotManager captureImageWithFilter:region.filter configuration:region.configuration
            completionHandler:^(CGImageRef frame, NSError *err) {
              if (frame && !err) image = (__bridge id)frame;
              dispatch_semaphore_signal(sem);
            }];
        if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 3*NSEC_PER_SEC)) || !image) return -1;
        NSNumber *now = @(NSProcessInfo.processInfo.systemUptime);
        if (region.movie) return [region.movie append:(__bridge CGImageRef)image at:now.doubleValue];
        data = wao_encode_cgimage_png((__bridge CGImageRef)image);
        if (!data.length) return -1;
        if (region.gif) {
          return wao_append_frame(region, data, now) ? 1 : 2;
        }
      }
      *bytes = malloc(data.length);
      if (!*bytes) return -1;
      memcpy(*bytes,data.bytes,data.length);
      *size = data.length;
      return 1;
    }
    return -1;
  }
}

void wao_region_release(void *ptr, int restore) {
  WaoRegion *region = (__bridge_transfer WaoRegion *)ptr;
  dispatch_async(dispatch_get_main_queue(), ^{
    [region.border orderOut:nil];
    [region.border close];
    NSWindow *win = region.window;
    if (restore && win.visible) {
      [win setFrame:region.original display:YES];
      [win makeKeyAndOrderFront:nil];
    }
  });
}

int wao_copy_gif(const uint8_t *bytes, size_t size) {
  @autoreleasepool {
    NSData *data = [NSData dataWithBytes:bytes length:size];
    __block BOOL ok = NO;
    wao_run_on_main_sync(^{
      NSPasteboard *pb = NSPasteboard.generalPasteboard;
      [pb clearContents];
      ok = [pb setData:data forType:@"com.compuserve.gif"];
    });
    return ok;
  }
}
