// Standalone macOS regression test. No permission prompts or screen reads.
// clang -fobjc-arc -fblocks -framework AppKit -framework WebKit -framework ApplicationServices -framework Vision \
//   -framework ImageIO -framework ScreenCaptureKit -framework UniformTypeIdentifiers \
//   -framework AVFoundation -framework CoreMedia -framework CoreVideo -framework CoreImage -framework QuartzCore screenshot-region-test.m -o "$TMPDIR/wao-region-test" && "$TMPDIR/wao-region-test"
#import "../src-tauri/src/screenshot_mac.m"
#include <assert.h>
#import <CoreImage/CoreImage.h>

static void testScroll(void) {
  WaoRegion *region = [WaoRegion new];
  region.scrollPoint = CGPointMake(-420, 380);
  region.scrollStep = 127;
  NSMutableDictionary *info = [@{
    (__bridge NSString *)kCGWindowNumber: @51,
    (__bridge NSString *)kCGWindowOwnerPID: @71,
    (__bridge NSString *)kCGWindowLayer: @0,
    (__bridge NSString *)kCGWindowAlpha: @1,
    (__bridge NSString *)kCGWindowBounds: CFBridgingRelease(CGRectCreateDictionaryRepresentation(CGRectMake(-800, 100, 600, 500)))
  } mutableCopy];
  info[(__bridge NSString *)kCGWindowLayer] = @(NSPopUpMenuWindowLevel);
  assert(!wao_match_scroll_window(region, @[info], YES, nil));
  NSMutableDictionary *dock = info.mutableCopy;
  dock[(__bridge NSString *)kCGWindowLayer] = @(kCGDockWindowLevel);
  dock[(__bridge NSString *)kCGWindowNumber] = @12;
  dock[(__bridge NSString *)kCGWindowOwnerPID] = @32;
  info[(__bridge NSString *)kCGWindowLayer] = @(NSNormalWindowLevel);
  NSArray *stack = @[dock, info];
  __block CGWindowID hit = 0;
  CGWindowID (^dockHit)(pid_t, CGRect) = ^CGWindowID(pid_t pid, CGRect bounds) {
    return pid == 32 && CGRectEqualToRect(bounds, CGRectMake(-800,100,600,500)) ? hit : 0;
  };
  assert(!wao_match_scroll_window(region, stack, YES, dockHit));
  hit = 12;
  assert(!wao_match_scroll_window(region, stack, YES, dockHit));
  hit = 50;
  assert(!wao_match_scroll_window(region, stack, YES, dockHit));
  assert(region.scrollWindow == 0);
  hit = 51;
  assert(wao_match_scroll_window(region, stack, YES, dockHit));
  assert(wao_match_scroll_window(region, stack, NO, dockHit));
  dock[(__bridge NSString *)kCGWindowOwnerPID] = @33;
  assert(!wao_match_scroll_window(region, stack, NO, dockHit));
  dock[(__bridge NSString *)kCGWindowOwnerPID] = @32;
  hit = 12;
  assert(!wao_match_scroll_window(region, stack, NO, dockHit));
  info[(__bridge NSString *)kCGWindowLayer] = @(NSFloatingWindowLevel);
  assert(wao_match_scroll_window(region, @[info], YES, nil));
  assert(wao_match_scroll_window(region, @[info], NO, nil));
  info[(__bridge NSString *)kCGWindowLayer] = @(NSNormalWindowLevel);
  assert(wao_match_scroll_window(region, @[info], YES, nil));
  assert(wao_match_scroll_window(region, @[info], NO, nil));
  assert(!wao_match_scroll_window(region, @[], NO, nil));
  info[(__bridge NSString *)kCGWindowNumber] = @52;
  assert(!wao_match_scroll_window(region, @[info], NO, nil));
  assert(!wao_match_scroll_window(region, @[info], YES, nil));
  assert(region.scrollWindow == 51);
  info[(__bridge NSString *)kCGWindowNumber] = @51;
  info[(__bridge NSString *)kCGWindowOwnerPID] = @72;
  assert(!wao_match_scroll_window(region, @[info], NO, nil));
  info[(__bridge NSString *)kCGWindowOwnerPID] = @71;
  info[(__bridge NSString *)kCGWindowBounds] = CFBridgingRelease(CGRectCreateDictionaryRepresentation(CGRectMake(-780, 100, 600, 500)));
  assert(!wao_match_scroll_window(region, @[info], NO, nil));
  for (int axis = 0; axis < 2; axis++) {
    region.horizontal = axis;
    CGEventRef event = wao_scroll_event(region, NO);
    assert(event && CGEventGetType(event) == kCGEventScrollWheel);
    assert(CGEventGetIntegerValueField(event, kCGEventTargetUnixProcessID) == 71);
    assert(CGPointEqualToPoint(CGEventGetLocation(event), region.scrollPoint));
    assert(CGEventGetIntegerValueField(event, kCGScrollWheelEventPointDeltaAxis1) == (axis ? 0 : -127));
    assert(CGEventGetIntegerValueField(event, kCGScrollWheelEventPointDeltaAxis2) == (axis ? -127 : 0));
    CFRelease(event);
    event = wao_scroll_event(region, YES);
    assert(event && CGPointEqualToPoint(CGEventGetLocation(event), region.scrollPoint));
    assert(CGEventGetIntegerValueField(event, kCGScrollWheelEventDeltaAxis1) == (axis ? 0 : -1));
    assert(CGEventGetIntegerValueField(event, kCGScrollWheelEventDeltaAxis2) == (axis ? -1 : 0));
    CFRelease(event);
  }
  puts("scroll target identity, layout and both wheel axes OK");
}

// Hidden AppKit window with two independent scrolling areas. Test actual
// WebKit scrolling without posting to the user's desktop or reading pixels.
static void testWebScroll(void) API_AVAILABLE(macos(14.0)) {
  [NSApplication sharedApplication];
  [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
  NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(100, 100, 640, 400)
      styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  WKWebView *web = [[WKWebView alloc] initWithFrame:NSMakeRect(20, 50, 600, 320)];
  [window.contentView addSubview:web];
  [web loadHTMLString:@"<!doctype html><style>body{margin:0;display:flex}section{width:300px;height:320px;overflow:auto}div{width:1200px;height:2000px}</style>"
      "<section id='left'><div></div></section><section id='right'><div></div></section>" baseURL:nil];
  NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:8];
  while (web.loading && deadline.timeIntervalSinceNow > 0)
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
  assert(!web.loading);
  WaoRegion *region = [WaoRegion new];
  region.scrollOwner = getpid();
  region.scrollWindow = window.windowNumber;
  region.scrollStep = 60;
  NSPoint center = [window convertPointToScreen:NSMakePoint(460,200)];
  region.scrollPoint = CGPointMake(center.x, NSMaxY(NSScreen.screens.firstObject.frame) - center.y);
  assert(wao_scroll_webview(region, window));
  region.horizontal = YES;
  assert(wao_scroll_webview(region, window));
  region.scrollWindow++;
  assert(!wao_scroll_webview(region, window));
  __block NSArray *positions = nil;
  [web evaluateJavaScript:@"[left.scrollTop,left.scrollLeft,right.scrollTop,right.scrollLeft]"
      completionHandler:^(id result, NSError *error) {
        assert(!error);
        positions = result;
      }];
  while (!positions && deadline.timeIntervalSinceNow > 0)
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
  assert(([positions isEqual:@[@0, @0, @60, @60]]));
  assert(!window.visible);
  puts("hidden WKWebView: only selected pane scrolled, both axes OK");
}

// Run with --overlay from a separate full-screen Space. The test only
// creates empty windows. It never reads the screen or injects input.
static void testOverlay(void) {
  [NSApplication sharedApplication];
  pid_t front = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  CGFloat top = NSMaxY(NSScreen.screens.firstObject.frame);
  assert(NSScreen.screens.count);
  for (NSScreen *screen in NSScreen.screens) {
    NSRect frame = screen.frame;
    NSWindow *win = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 64, 64)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    win.releasedWhenClosed = NO;
    WKWebView *editor = [[WKWebView alloc] initWithFrame:win.contentView.bounds];
    [win.contentView addSubview:editor];
    void *ptr = (__bridge void *)win;
    assert(wao_screenshot_configure_overlay_window(ptr, NSMinX(frame), top - NSMaxY(frame)));
    wao_screenshot_show_overlay(ptr);
    WaoCapturePanel *panel = wao_overlay(ptr);
    assert(editor.window == panel && !win.visible);
    assert(panel.styleMask & NSWindowStyleMaskNonactivatingPanel);
    assert(panel.canBecomeKeyWindow && !panel.canBecomeMainWindow);
    assert(panel.visible && panel.onActiveSpace && NSEqualRects(panel.frame, frame));
    assert(NSEqualRects(editor.frame, panel.contentView.bounds));
    wao_screenshot_focus_overlay(ptr);
    assert(wao_screenshot_overlay_visible(ptr, 1));
    assert(panel.firstResponder == editor);
    assert(NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == front);
    assert(wao_screenshot_hide_overlay(ptr));
    assert(!wao_screenshot_overlay_visible(ptr, 0));
    wao_screenshot_show_overlay(ptr);
    wao_screenshot_focus_overlay(ptr);
    assert(wao_screenshot_overlay_visible(ptr, 1) && panel.onActiveSpace);
    [win close];
    assert(!panel.visible && !wao_overlay(ptr));
    assert(NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == front);
  }
  puts("overlay placement, input, foreground, restore and cleanup OK");
}

static void testAxHierarchy(void) {
  // Scroll viewport clipping child vertically should be preserved, while sibling or tiny boxes are rejected.
  CGPoint pt = CGPointMake(-1500, 300);
  CGRect tallChild = CGRectMake(-1600, 100, 300, 1200);
  CGRect scrollArea = CGRectMake(-1600, 200, 300, 420);
  assert(wao_ax_rect_accept_parent(scrollArea, tallChild, pt));
  CGRect tinyOverflowChild = CGRectMake(-1550, 240, 120, 60);
  CGRect tightParent = CGRectMake(-1549, 240, 120, 60);
  assert(wao_ax_rect_accept_parent(tightParent, tinyOverflowChild, pt));
  CGRect sibling = CGRectMake(-1200, 200, 300, 400);
  assert(!wao_ax_rect_accept_parent(sibling, tallChild, pt));
  CGRect shrunkInner = CGRectMake(-1520, 280, 40, 40);
  assert(!wao_ax_rect_accept_parent(shrunkInner, tallChild, pt));

  // 25-layer deep tree preserves all levels; 40-layer tree caps at WaoAxMaxParentDepth (32).
  NSMutableArray<NSDictionary *> *chain25 = [NSMutableArray array];
  CGRect base = CGRectMake(-1600, 260, 100, 40);
  for (int i = 1; i <= 25; i++) {
    [chain25 addObject:@{
      @"x" : @(base.origin.x - i * 4),
      @"y" : @(base.origin.y - i * 4),
      @"width" : @(base.size.width + i * 8),
      @"height" : @(base.size.height + i * 8),
      @"role" : i == 25 ? @"AXWindow" : (i == 12 ? @"AXScrollArea" : @"AXGroup"),
      @"subrole" : i == 25 ? @"AXStandardWindow" : (i == 12 ? @"" : @"AXDocumentArticle")
    }];
  }
  NSArray<NSDictionary *> *filtered25 = wao_ax_filter_parents(chain25, base, CGPointMake(-1550, 280));
  assert(filtered25.count == 25);
  assert([filtered25[11][@"role"] isEqualToString:@"AXScrollArea"]);
  assert([filtered25[24][@"role"] isEqualToString:@"AXWindow"]);
  assert([filtered25[24][@"subrole"] isEqualToString:@"AXStandardWindow"]);

  NSMutableArray<NSDictionary *> *chain40 = [NSMutableArray array];
  for (int i = 1; i <= 40; i++) {
    [chain40 addObject:@{
      @"x" : @(base.origin.x - i * 2),
      @"y" : @(base.origin.y - i * 2),
      @"width" : @(base.size.width + i * 4),
      @"height" : @(base.size.height + i * 4),
      @"role" : @"AXGroup",
      @"subrole" : @""
    }];
  }
  NSArray<NSDictionary *> *filtered40 = wao_ax_filter_parents(chain40, base, CGPointMake(-1550, 280));
  assert(filtered40.count == (NSUInteger)WaoAxMaxParentDepth);

  // Mixed scroll viewport + outer window with negative coordinates and roles.
  NSArray<NSDictionary *> *mixed = @[
    @{@"x": @(-1600), @"y": @200, @"width": @300, @"height": @420, @"role": @"AXScrollArea", @"subrole": @""},
    @{@"x": @(-1200), @"y": @200, @"width": @200, @"height": @420, @"role": @"AXGroup", @"subrole": @""},
    @{@"x": @(-1900), @"y": @0, @"width": @1200, @"height": @800, @"role": @"AXWindow", @"subrole": @"AXStandardWindow"}
  ];
  NSArray<NSDictionary *> *filteredMixed = wao_ax_filter_parents(mixed, tallChild, pt);
  assert(filteredMixed.count == 2);
  assert([filteredMixed[0][@"role"] isEqualToString:@"AXScrollArea"]);
  assert([filteredMixed[1][@"role"] isEqualToString:@"AXWindow"]);
  puts("AX hierarchy depth, scroll clipping, and role metadata OK");
}

static void testAxSelfPidGuard(void) {
  pid_t selfPid = getpid();
  AXUIElementRef selfApp = AXUIElementCreateApplication(selfPid);
  AXUIElementRef sysWide = AXUIElementCreateSystemWide();
  AXUIElementRef otherApp = AXUIElementCreateApplication(selfPid + 1);
  assert(!wao_ax_is_foreign_element(NULL, selfPid));
  assert(!wao_ax_is_foreign_element(selfApp, selfPid));
  assert(!wao_ax_is_foreign_element(sysWide, selfPid));
  assert(wao_ax_is_foreign_element(otherApp, selfPid));
  if (selfApp) CFRelease(selfApp);
  if (sysWide) CFRelease(sysWide);
  if (otherApp) CFRelease(otherApp);

  assert(wao_screenshot_hit_element(120.0, 120.0, selfPid) == NULL);

  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  __block BOOL bgPassed = NO;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    char *posHit = wao_screenshot_hit_element(120.0, 120.0, selfPid);
    char *negHit = wao_screenshot_hit_element(-500.0, 200.0, selfPid);
    WaoRegion *region = [WaoRegion new];
    region.scrollOwner = selfPid;
    region.scrollPoint = CGPointMake(120.0, 120.0);
    id scrollBar = wao_scroll_bar(region);
    bgPassed = (posHit == NULL && negHit == NULL && scrollBar == nil);
    free(posHit);
    free(negHit);
    dispatch_semaphore_signal(done);
  });
  assert(dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) == 0);
  assert(bgPassed);
  puts("AX self-pid guard (main + background thread, scroll bar) OK");
}

static void testCaptureVisibleWindows(void) {
  pid_t selfPid = getpid();
  pid_t extPid = selfPid + 100;
  NSDictionary * (^makeWin)(NSNumber *, NSNumber *, NSNumber *, NSNumber *, NSNumber *, NSString *, NSString *, CGRect) =
      ^NSDictionary *(NSNumber *number, NSNumber *pid, NSNumber *layer, NSNumber *alpha,
                      NSNumber *unused, NSString *title, NSString *owner, CGRect bounds) {
        (void)unused;
        return @{
          (__bridge NSString *)kCGWindowNumber : number,
          (__bridge NSString *)kCGWindowOwnerPID : pid,
          (__bridge NSString *)kCGWindowLayer : layer,
          (__bridge NSString *)kCGWindowAlpha : alpha,
          (__bridge NSString *)kCGWindowName : title,
          (__bridge NSString *)kCGWindowOwnerName : owner,
          (__bridge NSString *)kCGWindowBounds :
              CFBridgingRelease(CGRectCreateDictionaryRepresentation(bounds))
        };
      };

  NSArray<NSDictionary *> *input = @[
    makeWin(@901, @(selfPid), @26, @1.0, nil, @"WAO · 截图", @"WAO", CGRectMake(0, 0, 1440, 900)),
    makeWin(@902, @(selfPid), @5, @1.0, nil, @"", @"WAO", CGRectMake(0, 0, 1440, 900)),
    makeWin(@903, @(extPid), @20, @1.0, nil, @"Dock", @"程序坞", CGRectMake(0, 0, 1440, 900)),
    makeWin(@101, @(selfPid), @5, @1.0, nil, @"WAO · 查词", @"WAO", CGRectMake(240, 180, 440, 410)),
    makeWin(@102, @(selfPid), @3, @1.0, nil, @"快速小记", @"WAO", CGRectMake(120, 120, 600, 330)),
    makeWin(@103, @(selfPid), @3, @0.0, nil, @"隐藏浮窗", @"WAO", CGRectMake(100, 100, 300, 200)),
    makeWin(@104, @(selfPid), @3, @1.0, nil, @"极小角标", @"WAO", CGRectMake(100, 100, 6, 30)),
    makeWin(@201, @(extPid), @0, @1.0, nil, @"文档", @"Safari", CGRectMake(0, 0, 1200, 800)),
  ];
  NSSet<NSNumber *> *excluded = [NSSet setWithObject:@902];
  NSArray<NSDictionary *> *out =
      wao_screenshot_collect_visible_windows(input, selfPid, selfPid, excluded);
  assert(out.count == 3);
  assert([out[0][@"title"] isEqualToString:@"WAO · 查词"]);
  assert([out[0][@"layer"] intValue] == 5);
  assert([out[0][@"pid"] intValue] == selfPid);
  assert([out[0][@"active"] boolValue] == YES);
  assert([out[1][@"title"] isEqualToString:@"快速小记"]);
  assert([out[1][@"layer"] intValue] == 3);
  assert([out[1][@"pid"] intValue] == selfPid);
  assert([out[2][@"title"] isEqualToString:@"文档"]);
  assert([out[2][@"layer"] intValue] == 0);
  assert([out[2][@"pid"] intValue] == extPid);
  assert([out[2][@"active"] boolValue] == NO);
  puts("capture visible windows filter and z-order OK");
}

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc == 2 && !strcmp(argv[1], "--overlay")) {
      testOverlay();
      return 0;
    }
    if (argc == 2 && !strcmp(argv[1], "--web-scroll")) {
      if (@available(macOS 14.0, *)) testWebScroll();
      return 0;
    }
    testCaptureVisibleWindows();
    testAxHierarchy();
    testAxSelfPidGuard();
    testScroll();
    CIFilter *qr = [CIFilter filterWithName:@"CIQRCodeGenerator"];
    [qr setValue:[@"WAO-QA-42" dataUsingEncoding:NSUTF8StringEncoding] forKey:@"inputMessage"];
    CIImage *image = [qr.outputImage imageByApplyingTransform:CGAffineTransformMakeScale(12,12)];
    CIImage *white = [CIImage imageWithColor:CIColor.whiteColor];
    CGImageRef qrImage = [[CIContext contextWithOptions:nil] createCGImage:[image imageByCompositingOverImage:white]
                                               fromRect:CGRectInset(image.extent,-60,-60)];
    NSData *sample = wao_encode_cgimage_png(qrImage);
    CGImageRelease(qrImage);
    char *result = wao_screenshot_ocr_png(sample.bytes,sample.length);
    assert(result && strstr(result,"WAO-QA-42") && strstr(result,"barcode") && strstr(result,"faces"));
    free(result);
    puts("QR detection OK");
    WaoDisplay left = { 7, -1920, -120, 1920, 1080, 1 };
    CGRect bounds = CGRectMake(-1920, -120, 1920, 1080);
    assert(wao_display_matches(left, 7, bounds, 1));
    assert(!wao_display_matches(left, 8, bounds, 1));
    assert(!wao_display_matches(left, 7, CGRectMake(0, 0, 1920, 1080), 1));
    assert(!wao_display_matches(left, 7, CGRectMake(-1920, -120, 1600, 900), 1));
    assert(!wao_display_matches(left, 7, bounds, 2));
    assert(!wao_layout_matches(&left, 0));

    WaoRegion *region = [WaoRegion new];
    region.frames = [NSMutableArray array];
    region.times = [NSMutableArray array];
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, 64, 64, 8, 0, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    WaoMovie *movie = [[WaoMovie alloc] initWithWidth:64 height:64];
    assert(movie);
    for (int i = 0; i < 2; i++) {
      CGContextSetRGBFillColor(ctx, i, 0, 1-i, 1);
      CGContextFillRect(ctx, CGRectMake(0, 0, 64, 64));
      CGImageRef frame = CGBitmapContextCreateImage(ctx);
      assert(wao_append_frame(region, wao_encode_cgimage_png(frame), @(i * 0.1)));
      assert([movie append:frame at:i*0.1]==1);
      CGImageRelease(frame);
    }
    NSData *video=[movie finish];
    assert(video.length>16 && !memcmp((const char *)video.bytes+4,"ftyp",4));
    NSURL *tmp=movie.file;
    AVURLAsset *asset=[AVURLAsset assetWithURL:tmp];
    AVAssetImageGenerator *generator=[AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
    CGImageRef check=[generator copyCGImageAtTime:kCMTimeZero actualTime:NULL error:nil];
    assert(check && CGImageGetWidth(check)==64);
    CGImageRelease(check);
    movie=nil;
    assert(![NSFileManager.defaultManager fileExistsAtPath:tmp.path]);
    puts("MP4 encode, decode and temporary cleanup OK");
    CGContextRelease(ctx);
    CGColorSpaceRelease(space);
    region.stored = WaoGifBudget - 1;
    assert(!wao_append_frame(region, region.frames.firstObject, @0.2));
    assert(region.stored == WaoGifBudget - 1 && region.frames.count == 2 && region.times.count == 2);
    NSData *gif = wao_encode_gif(region.frames, region.times);
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)gif, NULL);
    assert(src && CGImageSourceGetCount(src) == 2);
    CGImageRef decoded = CGImageSourceCreateImageAtIndex(src, 1, NULL);
    assert(decoded && CGImageGetWidth(decoded) == 64);
    CGImageRelease(decoded);
    CFRelease(src);
    region.stored = WaoGifBudget - region.frames.firstObject.length;
    assert(wao_append_frame(region, region.frames.firstObject, @0.2));
    assert(region.stored == WaoGifBudget);
    assert(!wao_append_frame(region, region.frames.firstObject, @0.3));
    puts("display identity, bounds, scale, GIF byte limit and decode OK");
  }
}
