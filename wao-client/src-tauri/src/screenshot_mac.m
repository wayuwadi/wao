#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Cocoa/Cocoa.h>
#import <CoreFoundation/CoreFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <Vision/Vision.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <dlfcn.h>
#import <objc/runtime.h>
#import <stdlib.h>
#import <string.h>
#import <unistd.h>

typedef struct {
  CGDirectDisplayID displayId;
  double x;
  double y;
  double width;
  double height;
  double scale;
  BOOL isCursorDisplay;
} WaoScreenSnapshotInfo;

static char *wao_strdup_nsstring(NSString *str) {
  if (!str) return NULL;
  const char *utf8 = [str UTF8String];
  return utf8 ? strdup(utf8) : NULL;
}

static char *wao_json_strdup(id obj) {
  if (!obj || ![NSJSONSerialization isValidJSONObject:obj]) return NULL;
  NSError *err = nil;
  NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
  if (!data || err) return NULL;
  NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  return wao_strdup_nsstring(str);
}

static NSData *wao_encode_cgimage_png(CGImageRef image) {
  if (!image) return nil;
  NSMutableData *data = [NSMutableData data];
  CGImageDestinationRef dest = CGImageDestinationCreateWithData(
      (__bridge CFMutableDataRef)data, CFSTR("public.png"), 1, NULL);
  if (!dest) return nil;
  NSDictionary *options = @{(__bridge NSString *)kCGImagePropertyPNGDictionary:
      @{(__bridge NSString *)kCGImagePropertyPNGCompressionFilter: @(IMAGEIO_PNG_FILTER_SUB)}};
  CGImageDestinationAddImage(dest, image, (__bridge CFDictionaryRef)options);
  BOOL ok = CGImageDestinationFinalize(dest);
  CFRelease(dest);
  return ok ? data : nil;
}

static CGImageRef wao_capture_display_legacy(CGDirectDisplayID displayId) {
  typedef CGImageRef (*FnCGDisplayCreateImage)(CGDirectDisplayID);
  FnCGDisplayCreateImage fn = (FnCGDisplayCreateImage)dlsym(RTLD_DEFAULT, "CGDisplayCreateImage");
  return fn ? fn(displayId) : NULL;
}

// All monitors share one inventory taken before any overlay becomes visible.
static SCShareableContent *wao_shareable_content(void) API_AVAILABLE(macos(14.0)) {
  __block SCShareableContent *snapshot = nil;
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
      completionHandler:^(SCShareableContent *content, NSError *error) {
        if (!error) snapshot = content;
        dispatch_semaphore_signal(sem);
      }];
  if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC))) return nil;
  return snapshot;
}

static CGImageRef wao_capture_display_sck(CGDirectDisplayID displayId,
                                          double width,
                                          double height,
                                          double scale,
                                          id snapshot) {
  if (@available(macOS 14.0, *)) {
    SCShareableContent *content = snapshot;
    if (!content) return NULL;
    SCDisplay *target = nil;
    for (SCDisplay *d in content.displays) {
      if (d.displayID == displayId) {
        target = d;
        break;
      }
    }
    if (!target) return NULL;

    NSMutableArray<SCWindow *> *excluded = [NSMutableArray array];
    for (SCWindow *win in content.windows) {
      if (win.owningApplication.processID == getpid() &&
          [win.title isEqualToString:@"WAO · 截图"]) [excluded addObject:win];
    }
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:target
                                                     excludingWindows:excluded];
    SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
    cfg.width = (size_t)llround(width * scale);
    cfg.height = (size_t)llround(height * scale);
    cfg.showsCursor = NO;
    if ([cfg respondsToSelector:@selector(setCapturesAudio:)]) {
      cfg.capturesAudio = NO;
    }
    cfg.scalesToFit = NO;

    __block id captured = nil;
    dispatch_semaphore_t capSem = dispatch_semaphore_create(0);
    [SCScreenshotManager
        captureImageWithFilter:filter
                 configuration:cfg
             completionHandler:^(CGImageRef sampleBufferImage, NSError *error) {
               if (!error && sampleBufferImage) {
                 captured = (__bridge id)sampleBufferImage;
               }
               dispatch_semaphore_signal(capSem);
             }];
    if (dispatch_semaphore_wait(capSem, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC))) return NULL;
    return captured ? CGImageRetain((__bridge CGImageRef)captured) : NULL;
  }
  return NULL;
}

static void wao_run_on_main_sync(dispatch_block_t block) {
  if ([NSThread isMainThread]) {
    block();
  } else {
    dispatch_sync(dispatch_get_main_queue(), block);
  }
}

char *wao_screenshot_permission_status(void) {
  @autoreleasepool {
    BOOL screen = CGPreflightScreenCaptureAccess();
    BOOL accessibility = AXIsProcessTrusted();
    return wao_json_strdup(@{
      @"screen" : @(screen),
      @"accessibility" : @(accessibility),
      @"platform" : @"macos"
    });
  }
}

int wao_screenshot_request_permission(int kind) {
  @autoreleasepool {
    if (kind == 0) {
      CGRequestScreenCaptureAccess();
      NSURL *url = [NSURL URLWithString:
                              @"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"];
      __block BOOL opened = NO;
      wao_run_on_main_sync(^{
        opened = [[NSWorkspace sharedWorkspace] openURL:url];
      });
      return opened ? 1 : 0;
    }
    if (kind == 1) {
      NSDictionary *opts = @{(__bridge id)kAXTrustedCheckOptionPrompt : @YES};
      AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts);
      NSURL *url = [NSURL URLWithString:
                              @"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"];
      __block BOOL opened = NO;
      wao_run_on_main_sync(^{
        opened = [[NSWorkspace sharedWorkspace] openURL:url];
      });
      return opened ? 1 : 0;
    }
    return 0;
  }
}

int wao_screenshot_capture_displays(char **out_json,
                                    uint8_t ***out_pngs,
                                    size_t **out_lens,
                                    size_t *out_count) {
  @autoreleasepool {
    if (!out_json || !out_pngs || !out_lens || !out_count) return -1;
    *out_json = NULL;
    *out_pngs = NULL;
    *out_lens = NULL;
    *out_count = 0;

    if (!CGPreflightScreenCaptureAccess()) {
      return -2;
    }

    __block NSMutableArray<NSValue *> *screenInfos = [NSMutableArray array];
    __block NSPoint cursorGlobalTopLeft = NSMakePoint(0, 0);
    wao_run_on_main_sync(^{
      NSArray<NSScreen *> *screens = [NSScreen screens];
      if (!screens.count) return;
      CGFloat primaryH = screens.firstObject.frame.size.height;
      NSPoint mouse = [NSEvent mouseLocation];
      cursorGlobalTopLeft = NSMakePoint(mouse.x, primaryH - mouse.y);

      for (NSScreen *scr in screens) {
        NSRect f = scr.frame;
        WaoScreenSnapshotInfo info;
        info.displayId = [scr.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
        info.x = f.origin.x;
        info.y = primaryH - (f.origin.y + f.size.height);
        info.width = f.size.width;
        info.height = f.size.height;
        info.scale = scr.backingScaleFactor > 0 ? scr.backingScaleFactor : 1.0;
        info.isCursorDisplay = NSPointInRect(mouse, f);
        [screenInfos addObject:[NSValue valueWithBytes:&info objCType:@encode(WaoScreenSnapshotInfo)]];
      }
    });

    size_t count = screenInfos.count;
    if (count == 0) return -3;

    // 枚举屏幕上可见窗口（按从前到后的顺序）
    pid_t selfPid = getpid();
    CFArrayRef windowList = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID);
    NSMutableArray<NSDictionary *> *rawWindows = [NSMutableArray array];
    if (windowList) {
      CFIndex winCount = CFArrayGetCount(windowList);
      pid_t front = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
      for (CFIndex i = 0; i < winCount; i++) {
        NSDictionary *dict = (__bridge NSDictionary *)CFArrayGetValueAtIndex(windowList, i);
        NSNumber *layer = dict[(__bridge NSString *)kCGWindowLayer];
        NSNumber *alpha = dict[(__bridge NSString *)kCGWindowAlpha];
        NSNumber *ownerPid = dict[(__bridge NSString *)kCGWindowOwnerPID];
        NSDictionary *boundsDict = dict[(__bridge NSString *)kCGWindowBounds];
        if (!layer || layer.intValue != 0) continue;
        if (!alpha || alpha.doubleValue <= 0.01) continue;
        if (ownerPid.intValue == selfPid &&
            [dict[(__bridge NSString *)kCGWindowName] isEqualToString:@"WAO · 截图"]) continue;
        CGRect bounds = CGRectZero;
        if (!boundsDict || !CGRectMakeWithDictionaryRepresentation(
                               (__bridge CFDictionaryRef)boundsDict, &bounds)) {
          continue;
        }
        if (bounds.size.width < 8 || bounds.size.height < 8) continue;
        [rawWindows addObject:@{
          @"x" : @(bounds.origin.x),
          @"y" : @(bounds.origin.y),
          @"width" : @(bounds.size.width),
          @"height" : @(bounds.size.height),
          @"title" : dict[(__bridge NSString *)kCGWindowName] ?: @"",
          @"active": @(ownerPid.intValue == front),
          @"pid" : ownerPid ?: @0,
          @"owner" : dict[(__bridge NSString *)kCGWindowOwnerName] ?: @""
        }];
      }
      CFRelease(windowList);
    }

    uint8_t **pngs = (uint8_t **)calloc(count, sizeof(uint8_t *));
    size_t *lens = (size_t *)calloc(count, sizeof(size_t));
    if (!pngs || !lens) {
      free(pngs);
      free(lens);
      return -4;
    }

    id snapshot = nil;
    if (@available(macOS 14.0, *)) snapshot = wao_shareable_content();
    CGSize *dimensions = calloc(count, sizeof(CGSize));
    if (!dimensions) { free(pngs); free(lens); return -4; }
    // Each worker owns a single slot. Only assemble JSON after all workers finish.
    dispatch_apply(count, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^(size_t i) {
      @autoreleasepool {
        WaoScreenSnapshotInfo info;
        [screenInfos[i] getValue:&info];
        CGImageRef image = wao_capture_display_sck(info.displayId, info.width, info.height, info.scale, snapshot);
        if (!image) image = wao_capture_display_legacy(info.displayId);
        if (!image) return;
        dimensions[i] = CGSizeMake(CGImageGetWidth(image), CGImageGetHeight(image));
        NSData *data = wao_encode_cgimage_png(image);
        CGImageRelease(image);
        if (!data.length) return;
        pngs[i] = malloc(data.length);
        if (!pngs[i]) return;
        memcpy(pngs[i], data.bytes, data.length);
        lens[i] = data.length;
      }
    });

    NSMutableArray<NSDictionary *> *displayMeta = [NSMutableArray arrayWithCapacity:count];
    for (size_t i = 0; i < count; i++) {
      if (!pngs[i]) {
        for (size_t j = 0; j < count; j++) free(pngs[j]);
        free(pngs); free(lens); free(dimensions);
        return -5;
      }
      WaoScreenSnapshotInfo info;
      [screenInfos[i] getValue:&info];
      size_t pixelWidth = dimensions[i].width;
      size_t pixelHeight = dimensions[i].height;

      // 裁剪可见窗口到当前屏，并转为屏内逻辑坐标
      CGRect screenRect = CGRectMake(info.x, info.y, info.width, info.height);
      NSMutableArray<NSDictionary *> *screenWins = [NSMutableArray array];
      for (NSDictionary *w in rawWindows) {
        CGRect wr = CGRectMake([w[@"x"] doubleValue], [w[@"y"] doubleValue],
                               [w[@"width"] doubleValue], [w[@"height"] doubleValue]);
        CGRect inter = CGRectIntersection(screenRect, wr);
        if (CGRectIsNull(inter) || inter.size.width < 8 || inter.size.height < 8) continue;
        [screenWins addObject:@{
          @"x" : @(inter.origin.x - info.x),
          @"y" : @(inter.origin.y - info.y),
          @"width" : @(inter.size.width),
          @"height" : @(inter.size.height),
          @"title" : w[@"title"],
          @"active": w[@"active"],
          @"pid" : w[@"pid"],
          @"owner" : w[@"owner"]
        }];
      }

      [displayMeta addObject:@{
        @"index" : @(i),
        @"displayId" : @(info.displayId),
        @"x" : @(info.x),
        @"y" : @(info.y),
        @"width" : @(info.width),
        @"height" : @(info.height),
        @"pixelWidth" : @(pixelWidth),
        @"pixelHeight" : @(pixelHeight),
        @"scale" : @(info.scale),
        @"isCursorDisplay" : @(info.isCursorDisplay),
        @"cursorX" : @(cursorGlobalTopLeft.x - info.x),
        @"cursorY" : @(cursorGlobalTopLeft.y - info.y),
        @"windows" : screenWins
      }];
    }

    free(dimensions);
    char *json = wao_json_strdup(displayMeta);
    if (!json) {
      for (size_t j = 0; j < count; j++) free(pngs[j]);
      free(pngs);
      free(lens);
      return -7;
    }

    *out_json = json;
    *out_pngs = pngs;
    *out_lens = lens;
    *out_count = count;
    return 0;
  }
}

void wao_screenshot_free_capture(char *json, uint8_t **pngs, size_t *lens, size_t count) {
  if (json) free(json);
  if (pngs) {
    for (size_t i = 0; i < count; i++) {
      if (pngs[i]) free(pngs[i]);
    }
    free(pngs);
  }
  if (lens) free(lens);
}

static BOOL wao_ax_read_rect(AXUIElementRef el, CGRect *outRect) {
  if (!el || !outRect) return NO;
  CFTypeRef posVal = NULL;
  CFTypeRef sizeVal = NULL;
  if (AXUIElementCopyAttributeValue(el, kAXPositionAttribute, &posVal) != kAXErrorSuccess ||
      !posVal) {
    return NO;
  }
  if (AXUIElementCopyAttributeValue(el, kAXSizeAttribute, &sizeVal) != kAXErrorSuccess ||
      !sizeVal) {
    CFRelease(posVal);
    return NO;
  }
  CGPoint pt = CGPointZero;
  CGSize sz = CGSizeZero;
  BOOL okPos = AXValueGetValue((AXValueRef)posVal, kAXValueCGPointType, &pt);
  BOOL okSize = AXValueGetValue((AXValueRef)sizeVal, kAXValueCGSizeType, &sz);
  CFRelease(posVal);
  CFRelease(sizeVal);
  if (!okPos || !okSize || sz.width < 4 || sz.height < 4) return NO;
  *outRect = CGRectMake(pt.x, pt.y, sz.width, sz.height);
  return YES;
}

static const int WaoAxMaxParentDepth = 32;

static BOOL wao_ax_is_overlay_window_title(NSString *title) {
  return [title isEqualToString:@"WAO · 截图"];
}

static NSString *wao_ax_read_string(AXUIElementRef el, CFStringRef attribute) {
  if (!el || !attribute) return @"";
  CFTypeRef val = NULL;
  if (AXUIElementCopyAttributeValue(el, attribute, &val) != kAXErrorSuccess || !val) {
    return @"";
  }
  NSString *out = @"";
  if (CFGetTypeID(val) == CFStringGetTypeID()) {
    out = [(__bridge NSString *)val copy];
  }
  CFRelease(val);
  return out ?: @"";
}

static BOOL wao_ax_rect_accept_parent(CGRect parent, CGRect child, CGPoint point) {
  if (parent.size.width < 4.0 || parent.size.height < 4.0) return NO;
  if (CGRectEqualToRect(parent, child)) return NO;
  CGRect parentTol = CGRectInset(parent, -2.0, -2.0);
  if (!CGRectContainsPoint(parentTol, point)) return NO;
  if (CGRectContainsRect(parentTol, child)) return YES;
  CGRect inter = CGRectIntersection(parent, child);
  if (CGRectIsNull(inter) || inter.size.width < 4.0 || inter.size.height < 4.0) return NO;
  // Tolerate scroll viewports clipping a child along one axis while rejecting shrunken siblings.
  BOOL spansAxis = parent.size.width >= child.size.width - 2.0 ||
                   parent.size.height >= child.size.height - 2.0;
  if (!spansAxis) return NO;
  double childArea = child.size.width * child.size.height;
  double parentArea = parent.size.width * parent.size.height;
  double interArea = inter.size.width * inter.size.height;
  if (childArea > 0.0 && interArea / childArea >= 0.70) return YES;
  if (parentArea > 0.0 && interArea / parentArea >= 0.70 &&
      (parent.size.width >= 16.0 && parent.size.height >= 16.0)) {
    return YES;
  }
  return NO;
}

static NSArray<NSDictionary *> *wao_ax_filter_parents(NSArray<NSDictionary *> *rawParents,
                                                      CGRect initialRect,
                                                      CGPoint point) {
  NSMutableArray<NSDictionary *> *parents = [NSMutableArray array];
  CGRect last = initialRect;
  NSUInteger limit = MIN(rawParents.count, (NSUInteger)WaoAxMaxParentDepth);
  for (NSUInteger i = 0; i < limit; i++) {
    NSDictionary *item = rawParents[i];
    double x = [item[@"x"] doubleValue];
    double y = [item[@"y"] doubleValue];
    double w = [item[@"width"] doubleValue];
    double h = [item[@"height"] doubleValue];
    CGRect bounds = CGRectMake(x, y, w, h);
    if (!wao_ax_rect_accept_parent(bounds, last, point)) continue;
    NSString *role = [item[@"role"] isKindOfClass:NSString.class] ? item[@"role"] : @"";
    NSString *subrole = [item[@"subrole"] isKindOfClass:NSString.class] ? item[@"subrole"] : @"";
    [parents addObject:@{
      @"x" : @(bounds.origin.x),
      @"y" : @(bounds.origin.y),
      @"width" : @(bounds.size.width),
      @"height" : @(bounds.size.height),
      @"role" : role,
      @"subrole" : subrole
    }];
    last = bounds;
  }
  return parents;
}

static BOOL wao_ax_is_overlay_element(AXUIElementRef el) {
  if (!el) return NO;
  NSString *role = wao_ax_read_string(el, kAXRoleAttribute);
  if ([role isEqualToString:(__bridge NSString *)kAXWindowRole]) {
    return wao_ax_is_overlay_window_title(wao_ax_read_string(el, kAXTitleAttribute));
  }
  CFTypeRef winVal = NULL;
  if (AXUIElementCopyAttributeValue(el, kAXWindowAttribute, &winVal) == kAXErrorSuccess && winVal) {
    BOOL isOverlay = NO;
    if (CFGetTypeID(winVal) == AXUIElementGetTypeID()) {
      AXUIElementRef winEl = (AXUIElementRef)winVal;
      AXUIElementSetMessagingTimeout(winEl, 0.04);
      isOverlay = wao_ax_is_overlay_window_title(wao_ax_read_string(winEl, kAXTitleAttribute));
    }
    CFRelease(winVal);
    return isOverlay;
  }
  AXUIElementRef cur = (AXUIElementRef)CFRetain(el);
  BOOL isOverlay = NO;
  for (int i = 0; i < WaoAxMaxParentDepth; i++) {
    NSString *curRole = wao_ax_read_string(cur, kAXRoleAttribute);
    if ([curRole isEqualToString:(__bridge NSString *)kAXWindowRole]) {
      isOverlay = wao_ax_is_overlay_window_title(wao_ax_read_string(cur, kAXTitleAttribute));
      break;
    }
    CFTypeRef parent = NULL;
    if (AXUIElementCopyAttributeValue(cur, kAXParentAttribute, &parent) != kAXErrorSuccess ||
        !parent) {
      break;
    }
    if (CFGetTypeID(parent) != AXUIElementGetTypeID()) {
      CFRelease(parent);
      break;
    }
    CFRelease(cur);
    cur = (AXUIElementRef)parent;
    AXUIElementSetMessagingTimeout(cur, 0.04);
  }
  CFRelease(cur);
  return isOverlay;
}

static AXUIElementRef wao_ax_hit_self_window(AXUIElementRef app,
                                             double global_x,
                                             double global_y,
                                             CFTimeInterval deadline) CF_RETURNS_RETAINED {
  if (!app) return NULL;
  CFTypeRef winsVal = NULL;
  if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &winsVal) != kAXErrorSuccess ||
      !winsVal) {
    return NULL;
  }
  if (CFGetTypeID(winsVal) != CFArrayGetTypeID()) {
    CFRelease(winsVal);
    return NULL;
  }
  CGPoint pt = CGPointMake(global_x, global_y);
  AXUIElementRef targetWin = NULL;
  CFArrayRef wins = (CFArrayRef)winsVal;
  CFIndex winCount = CFArrayGetCount(wins);
  for (CFIndex i = 0; i < winCount && CACurrentMediaTime() < deadline; i++) {
    CFTypeRef item = CFArrayGetValueAtIndex(wins, i);
    if (!item || CFGetTypeID(item) != AXUIElementGetTypeID()) continue;
    AXUIElementRef win = (AXUIElementRef)item;
    AXUIElementSetMessagingTimeout(win, 0.04);
    if (wao_ax_is_overlay_window_title(wao_ax_read_string(win, kAXTitleAttribute))) continue;
    CGRect winRect = CGRectZero;
    if (!wao_ax_read_rect(win, &winRect)) continue;
    if (CGRectContainsPoint(winRect, pt)) {
      targetWin = (AXUIElementRef)CFRetain(win);
      break;
    }
  }
  CFRelease(winsVal);
  if (!targetWin) return NULL;

  AXUIElementRef best = targetWin;
  for (int depth = 0; depth < 24 && CACurrentMediaTime() < deadline; depth++) {
    CFTypeRef childrenVal = NULL;
    if (AXUIElementCopyAttributeValue(best, kAXChildrenAttribute, &childrenVal) !=
            kAXErrorSuccess ||
        !childrenVal) {
      break;
    }
    if (CFGetTypeID(childrenVal) != CFArrayGetTypeID()) {
      CFRelease(childrenVal);
      break;
    }
    CFArrayRef children = (CFArrayRef)childrenVal;
    AXUIElementRef next = NULL;
    for (CFIndex i = CFArrayGetCount(children) - 1; i >= 0 && CACurrentMediaTime() < deadline;
         i--) {
      CFTypeRef childItem = CFArrayGetValueAtIndex(children, i);
      if (!childItem || CFGetTypeID(childItem) != AXUIElementGetTypeID()) continue;
      AXUIElementRef child = (AXUIElementRef)childItem;
      AXUIElementSetMessagingTimeout(child, 0.04);
      CGRect childRect = CGRectZero;
      if (!wao_ax_read_rect(child, &childRect)) continue;
      if (CGRectContainsPoint(childRect, pt)) {
        next = (AXUIElementRef)CFRetain(child);
        break;
      }
    }
    CFRelease(childrenVal);
    if (!next) break;
    CFRelease(best);
    best = next;
  }
  return best;
}

char *wao_screenshot_hit_element(double global_x, double global_y, int pid) {
  @autoreleasepool {
    if (!AXIsProcessTrusted()) return NULL;
    CFTimeInterval deadline = CACurrentMediaTime() + 0.12;
    // Query the window owner captured before our full-screen overlay appeared.
    AXUIElementRef sys = pid > 0 ? AXUIElementCreateApplication(pid) : AXUIElementCreateSystemWide();
    if (!sys) return NULL;
    AXUIElementSetMessagingTimeout(sys, 0.06);
    AXUIElementRef el = NULL;
    if (pid == getpid()) {
      el = wao_ax_hit_self_window(sys, global_x, global_y, deadline);
    } else {
      AXError err = AXUIElementCopyElementAtPosition(sys, (float)global_x, (float)global_y, &el);
      if (err != kAXErrorSuccess) el = NULL;
    }
    CFRelease(sys);
    if (!el) return NULL;

    pid_t elPid = 0;
    if (AXUIElementGetPid(el, &elPid) == kAXErrorSuccess && elPid == getpid() &&
        wao_ax_is_overlay_element(el)) {
      CFRelease(el);
      return NULL;
    }

    AXUIElementSetMessagingTimeout(el, 0.06);
    CGRect rect = CGRectZero;
    if (!wao_ax_read_rect(el, &rect)) {
      CFTypeRef parent = NULL;
      if (AXUIElementCopyAttributeValue(el, kAXParentAttribute, &parent) == kAXErrorSuccess &&
          parent) {
        if (CFGetTypeID(parent) == AXUIElementGetTypeID()) {
          AXUIElementSetMessagingTimeout((AXUIElementRef)parent, 0.06);
          wao_ax_read_rect((AXUIElementRef)parent, &rect);
        }
        CFRelease(parent);
      }
    }

    NSString *role = wao_ax_read_string(el, kAXRoleAttribute);
    NSString *subrole = wao_ax_read_string(el, kAXSubroleAttribute);
    NSMutableArray<NSDictionary *> *rawParents = [NSMutableArray array];
    AXUIElementRef cursorEl = (AXUIElementRef)CFRetain(el);
    for (int i = 0; i < WaoAxMaxParentDepth && CACurrentMediaTime() < deadline; i++) {
      CFTypeRef parent = NULL;
      if (AXUIElementCopyAttributeValue(cursorEl, kAXParentAttribute, &parent) != kAXErrorSuccess ||
          !parent) {
        break;
      }
      if (CFGetTypeID(parent) != AXUIElementGetTypeID()) {
        CFRelease(parent);
        break;
      }
      CFRelease(cursorEl);
      cursorEl = (AXUIElementRef)parent;
      AXUIElementSetMessagingTimeout(cursorEl, 0.06);
      CGRect bounds = CGRectZero;
      if (wao_ax_read_rect(cursorEl, &bounds)) {
        NSString *pRole = wao_ax_read_string(cursorEl, kAXRoleAttribute);
        NSString *pSubrole = wao_ax_read_string(cursorEl, kAXSubroleAttribute);
        [rawParents addObject:@{
          @"x" : @(bounds.origin.x),
          @"y" : @(bounds.origin.y),
          @"width" : @(bounds.size.width),
          @"height" : @(bounds.size.height),
          @"role" : pRole ?: @"",
          @"subrole" : pSubrole ?: @""
        }];
      }
    }
    CFRelease(cursorEl);
    CFRelease(el);

    if (rect.size.width < 4 || rect.size.height < 4) return NULL;
    NSArray<NSDictionary *> *parents =
        wao_ax_filter_parents(rawParents, rect, CGPointMake(global_x, global_y));
    return wao_json_strdup(@{
      @"x" : @(rect.origin.x),
      @"y" : @(rect.origin.y),
      @"width" : @(rect.size.width),
      @"height" : @(rect.size.height),
      @"parents" : parents,
      @"role" : role ?: @"",
      @"subrole" : subrole ?: @""
    });
  }
}

char *wao_screenshot_ocr_png(const uint8_t *bytes, size_t len) {
  @autoreleasepool {
    if (!bytes || len == 0) return NULL;
    NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:len freeWhenDone:NO];
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
    if (!src) return NULL;
    CGImageRef image = CGImageSourceCreateImageAtIndex(src, 0, NULL);
    CFRelease(src);
    if (!image) return NULL;

    __block NSMutableArray<NSDictionary *> *lines = [NSMutableArray array];
    __block NSMutableArray<NSString *> *texts = [NSMutableArray array];
    __block NSError *ocrError = nil;

    VNRecognizeTextRequest *req = [[VNRecognizeTextRequest alloc]
        initWithCompletionHandler:^(VNRequest *request, NSError *error) {
          if (error) {
            ocrError = error;
            return;
          }
          for (VNRecognizedTextObservation *obs in request.results) {
            VNRecognizedText *top = [[obs topCandidates:1] firstObject];
            if (!top || !top.string.length) continue;
            CGRect bbox = obs.boundingBox;
            [texts addObject:top.string];
            [lines addObject:@{
              @"text" : top.string,
              @"confidence" : @(top.confidence),
              @"x" : @(bbox.origin.x),
              @"y" : @(1.0 - bbox.origin.y - bbox.size.height),
              @"width" : @(bbox.size.width),
              @"height" : @(bbox.size.height)
            }];
          }
        }];
    req.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    req.usesLanguageCorrection = YES;
    req.recognitionLanguages = @[ @"zh-Hans", @"zh-Hant", @"en-US" ];

    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
    NSError *performError = nil;
    VNDetectBarcodesRequest *codes = [VNDetectBarcodesRequest new];
    VNDetectFaceRectanglesRequest *detectFaces = [VNDetectFaceRectanglesRequest new];
    [handler performRequests:@[ req, codes, detectFaces ] error:&performError];
    NSMutableArray *faces = [NSMutableArray array];
    for (VNFaceObservation *face in detectFaces.results) {
      CGRect r = face.boundingBox;
      [faces addObject:@{@"x":@(r.origin.x),@"y":@(1-CGRectGetMaxY(r)),
                         @"width":@(r.size.width),@"height":@(r.size.height)}];
    }
    for (VNBarcodeObservation *code in codes.results) {
      if (!code.payloadStringValue.length) continue;
      CGRect r = code.boundingBox;
      [texts addObject:code.payloadStringValue];
      [lines addObject:@{@"text":code.payloadStringValue,@"confidence":@(code.confidence),
        @"x":@(r.origin.x),@"y":@(1-CGRectGetMaxY(r)),@"width":@(r.size.width),@"height":@(r.size.height),@"barcode":@YES}];
    }
    CGImageRelease(image);
    if (performError || ocrError) {
      NSString *msg = (performError ?: ocrError).localizedDescription ?: @"OCR 识别失败";
      return wao_json_strdup(@{ @"error" : msg, @"text" : @"", @"lines" : @[] });
    }
    return wao_json_strdup(@{
      @"text" : [texts componentsJoinedByString:@"\n"],
      @"faces": faces, @"lines" : lines
    });
  }
}

int wao_copy_png_file(const uint8_t *bytes, size_t len, const char *file) {
  @autoreleasepool {
    NSData *image = [NSData dataWithBytes:bytes length:len];
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:file]];
    __block BOOL ok = NO;
    wao_run_on_main_sync(^{
      NSPasteboardItem *item = [NSPasteboardItem new];
      [item setData:image forType:NSPasteboardTypePNG];
      [item setString:url.absoluteString forType:NSPasteboardTypeFileURL];
      [NSPasteboard.generalPasteboard clearContents];
      ok = [NSPasteboard.generalPasteboard writeObjects:@[item]];
    });
    return ok;
  }
}

int wao_screenshot_copy_png(const uint8_t *bytes, size_t len) {
  @autoreleasepool {
    if (!bytes || len == 0) return 0;
    NSData *pngData = [NSData dataWithBytes:bytes length:len];
    NSImage *img = [[NSImage alloc] initWithData:pngData];
    __block BOOL ok = NO;
    wao_run_on_main_sync(^{
      NSPasteboard *pb = [NSPasteboard generalPasteboard];
      [pb clearContents];
      ok = [pb setData:pngData forType:NSPasteboardTypePNG];
      if (img) {
        NSData *tiff = [img TIFFRepresentation];
        if (tiff) {
          [pb setData:tiff forType:NSPasteboardTypeTIFF];
        }
      }
    });
    return ok ? 1 : 0;
  }
}

int wao_screenshot_copy_text(const char *utf8) {
  @autoreleasepool {
    if (!utf8) return 0;
    NSString *str = [NSString stringWithUTF8String:utf8];
    if (!str) return 0;
    __block BOOL ok = NO;
    wao_run_on_main_sync(^{
      NSPasteboard *pb = [NSPasteboard generalPasteboard];
      [pb clearContents];
      ok = [pb setString:str forType:NSPasteboardTypeString];
    });
    return ok ? 1 : 0;
  }
}

int wao_screenshot_read_clipboard(uint8_t **out_png, size_t *out_len, char **out_text) {
  @autoreleasepool {
    if (!out_png || !out_len || !out_text) return -1;
    *out_png = NULL;
    *out_len = 0;
    *out_text = NULL;

    __block NSData *pngData = nil;
    __block NSString *text = nil;
    wao_run_on_main_sync(^{
      NSPasteboard *pb = [NSPasteboard generalPasteboard];
      pngData = [pb dataForType:@"com.compuserve.gif"] ?: [pb dataForType:NSPasteboardTypePNG];
      if (!pngData) {
        NSData *tiff = [pb dataForType:NSPasteboardTypeTIFF];
        if (tiff) {
          NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiff];
          pngData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        }
      }
      if (!pngData) {
        // Finder publishes file URLs. Accept only local image files, never fetch URLs.
        NSURL *url = [pb readObjectsForClasses:@[[NSURL class]]
                                      options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}].firstObject;
        if (url.isFileURL) {
          NSNumber *size = nil;
          [url getResourceValue:&size forKey:NSURLFileSizeKey error:nil];
          if (size && size.unsignedLongLongValue <= 40 * 1024 * 1024) {
            NSData *file = [NSData dataWithContentsOfURL:url];
            if (file.length>=10 && !memcmp(file.bytes,"GIF8",4)) { pngData=file; return; }
            NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithData:file];
            if (rep && rep.pixelsWide * rep.pixelsHigh <= 64000000)
              pngData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
          }
        }
      }
      if (!pngData) {
        text = [pb stringForType:NSPasteboardTypeString];
      }
    });

    if (pngData && pngData.length > 0) {
      uint8_t *buf = (uint8_t *)malloc(pngData.length);
      if (!buf) return -2;
      memcpy(buf, pngData.bytes, pngData.length);
      *out_png = buf;
      *out_len = pngData.length;
      return 1;
    }
    if (text && text.length > 0) {
      *out_text = wao_strdup_nsstring(text);
      return 2;
    }
    return 0;
  }
}

// Let AppKit route keys to the capture without activating WAO or changing
// Spaces. The Tauri owner stays hidden and controls the WebView lifetime.
static char waoOverlayKey;
@interface WaoCapturePanel : NSPanel
@property(nonatomic, weak) WKWebView *editor;
@end

@implementation WaoCapturePanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }
- (void)ownerClosing:(NSNotification *)note {
  [self orderOut:nil];
  [self close];
  objc_setAssociatedObject(note.object, &waoOverlayKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
- (void)focusEditor {
  if (!self.visible || self.attachedSheet) return;
  [self makeKeyWindow];
  [self makeFirstResponder:self.editor];
}
- (void)mouseEntered:(NSEvent *)event {
  if (!self.keyWindow && NSEvent.pressedMouseButtons == 0 && !NSApp.keyWindow.attachedSheet)
    [self focusEditor];
}
@end

// Resolve on the main thread. The session can close while a worker waits.
static WaoCapturePanel *wao_overlay(void *owner) {
  for (NSWindow *win in NSApp.windows) {
    if ((__bridge void *)win == owner) return objc_getAssociatedObject(win, &waoOverlayKey);
  }
  return nil;
}

// A capture covers every display above normal application windows. Keep the
// upgrade decision reachable, then restore the original window level.
void wao_upgrade_prompt(void *ns_window, int show) {
  if (!ns_window) return;
  wao_run_on_main_sync(^{
    NSWindow *win = (__bridge NSWindow *)ns_window;
    static char previousLevel;
    NSNumber *level = objc_getAssociatedObject(win, &previousLevel);
    if (show && !level) {
      objc_setAssociatedObject(win, &previousLevel, @(win.level), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
      win.level = NSMainMenuWindowLevel + 3;
      [win makeKeyAndOrderFront:nil];
    } else if (!show && level) {
      win.level = level.integerValue;
      objc_setAssociatedObject(win, &previousLevel, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
  });
}

int wao_screenshot_configure_overlay_window(void *ns_window, double x, double y) {
  if (!ns_window) return 0;
  __block BOOL ready = NO;
  wao_run_on_main_sync(^{
    NSWindow *owner = (__bridge NSWindow *)ns_window;
    WKWebView *editor = nil;
    for (NSView *view in owner.contentView.subviews) {
      if ([view isKindOfClass:WKWebView.class]) { editor = (WKWebView *)view; break; }
    }
    if (!editor) return;
    CGFloat primaryHeight = NSScreen.screens.firstObject.frame.size.height;
    for (NSScreen *screen in NSScreen.screens) {
      NSRect frame = screen.frame;
      if (fabs(NSMinX(frame) - x) >= 0.5 || fabs(primaryHeight - NSMaxY(frame) - y) >= 0.5) continue;
      WaoCapturePanel *panel = [[WaoCapturePanel alloc] initWithContentRect:frame
          styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
          backing:NSBackingStoreBuffered defer:NO];
      if (!panel) return;
      panel.title = owner.title;
      panel.releasedWhenClosed = NO;
      panel.hidesOnDeactivate = NO;
      panel.opaque = NO;
      panel.backgroundColor = NSColor.clearColor;
      panel.hasShadow = NO;
      panel.acceptsMouseMovedEvents = YES;
      panel.level = NSMainMenuWindowLevel + 2;
      panel.animationBehavior = NSWindowAnimationBehaviorNone;
      NSWindowCollectionBehavior behavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
          NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary |
          NSWindowCollectionBehaviorIgnoresCycle;
      if (@available(macOS 13.0, *)) behavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
      panel.collectionBehavior = behavior;
      [panel setFrame:frame display:NO];
      [editor removeFromSuperview];
      editor.frame = panel.contentView.bounds;
      editor.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
      [panel.contentView addSubview:editor];
      panel.editor = editor;
      [panel.contentView addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
          options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
          owner:panel userInfo:nil]];
      objc_setAssociatedObject(owner, &waoOverlayKey, panel, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
      [NSNotificationCenter.defaultCenter addObserver:panel selector:@selector(ownerClosing:)
          name:NSWindowWillCloseNotification object:owner];
      ready = YES;
      break;
    }
  });
  return ready;
}

void wao_screenshot_show_overlay(void *owner) {
  wao_run_on_main_sync(^{ [wao_overlay(owner) orderFrontRegardless]; });
}

void wao_screenshot_focus_overlay(void *owner) {
  wao_run_on_main_sync(^{ [wao_overlay(owner) focusEditor]; });
}

int wao_screenshot_hide_overlay(void *owner) {
  __block BOOL visible = NO;
  wao_run_on_main_sync(^{
    WaoCapturePanel *panel = wao_overlay(owner);
    visible = panel.visible;
    [panel orderOut:nil];
  });
  return visible;
}

int wao_screenshot_overlay_visible(void *owner, int requireKey) {
  __block BOOL matches = NO;
  wao_run_on_main_sync(^{
    WaoCapturePanel *panel = wao_overlay(owner);
    matches = panel.visible && (!requireKey || panel.keyWindow);
  });
  return matches;
}

void wao_screenshot_configure_pin_window(void *ns_window, int all_spaces, int has_shadow) {
  if (!ns_window) return;
  wao_run_on_main_sync(^{
    NSWindow *win = (__bridge NSWindow *)ns_window;
    // Tauri controls the window level, including when the user unpins it.
    NSWindowCollectionBehavior behavior = NSWindowCollectionBehaviorFullScreenAuxiliary;
    if (all_spaces) {
      behavior |= NSWindowCollectionBehaviorCanJoinAllSpaces;
    } else {
      behavior |= NSWindowCollectionBehaviorMoveToActiveSpace;
    }
    [win setCollectionBehavior:behavior];
    [win setHasShadow:has_shadow != 0];
    [win setOpaque:NO];
    [win setBackgroundColor:[NSColor clearColor]];
  });
}

void wao_screenshot_feedback(void) {
  dispatch_async(dispatch_get_main_queue(), ^{ [[NSSound soundNamed:@"Pop"] play]; });
}

// Called from a blocking worker. Keep the main run loop free while macOS
// connects the out-of-process save panel and waits for the user's decision.
char *wao_screenshot_save_path(const char *name, const char *directory, int gif, void *overlay) {
  @autoreleasepool {
    if (NSThread.isMainThread) return NULL;
    __block char *result = NULL;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_main_queue(), ^{
      NSSavePanel *panel = NSSavePanel.savePanel;
      if (!panel) { dispatch_semaphore_signal(done); return; }
      panel.nameFieldStringValue = [NSString stringWithUTF8String:name];
      if (*directory) panel.directoryURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:directory] isDirectory:YES];
      panel.allowedContentTypes = @[gif == 2 ? UTTypeMPEG4Movie : gif ? UTTypeGIF : UTTypePNG];
      panel.canCreateDirectories = YES;
      void (^finish)(NSModalResponse) = ^(NSModalResponse response) {
        if (response == NSModalResponseOK) result = wao_strdup_nsstring(panel.URL.path);
        dispatch_semaphore_signal(done);
      };
      if (!overlay) {
        [panel beginWithCompletionHandler:finish];
        return;
      }
      // A standalone save panel can switch to WAO's desktop. Resolve the
      // original overlay on the main thread in case it closed during dispatch.
      WaoCapturePanel *parent = wao_overlay(overlay);
      if (parent.visible) [panel beginSheetModalForWindow:parent completionHandler:finish];
      else finish(NSModalResponseCancel);
    });
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    return result;
  }
}

#include "screenshot_region.m"
