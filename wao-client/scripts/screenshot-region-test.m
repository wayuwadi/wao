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
