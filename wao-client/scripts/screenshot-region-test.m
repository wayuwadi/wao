// Standalone macOS regression test. No permission prompts or screen reads.
// clang -fobjc-arc -fblocks -framework AppKit -framework ApplicationServices -framework Vision \
//   -framework ImageIO -framework ScreenCaptureKit -framework UniformTypeIdentifiers \
//   -framework AVFoundation -framework CoreMedia -framework CoreVideo -framework CoreImage -framework QuartzCore screenshot-region-test.m -o "$TMPDIR/wao-region-test" && "$TMPDIR/wao-region-test"
#import "../src-tauri/src/screenshot_mac.m"
#include <assert.h>
#import <CoreImage/CoreImage.h>

// Run with --overlay from a separate full-screen Space. The test only
// creates empty windows. It never reads the screen or injects input.
static void testOverlay(void) {
  [NSApplication sharedApplication];
  CGFloat top = NSMaxY(NSScreen.screens.firstObject.frame);
  assert(NSScreen.screens.count);
  for (NSScreen *screen in NSScreen.screens) {
    NSRect frame = screen.frame;
    NSWindow *win = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 64, 64)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    win.releasedWhenClosed = NO;
    win.ignoresMouseEvents = YES;
    void *ptr = (__bridge void *)win;
    assert(wao_screenshot_configure_overlay_window(ptr, NSMinX(frame), top - NSMaxY(frame)));
    wao_screenshot_show_overlay(ptr);
    NSWindow *anchor = win.parentWindow;
    assert([anchor isKindOfClass:NSPanel.class] && anchor.ignoresMouseEvents);
    assert(anchor.styleMask & NSWindowStyleMaskNonactivatingPanel);
    assert(win.visible && win.onActiveSpace && NSEqualRects(win.frame, frame));
    [win orderOut:nil];
    assert(!win.visible);
    wao_screenshot_show_overlay(ptr);
    assert(win.visible && win.onActiveSpace && win.parentWindow == anchor);
    [win close];
    assert(!anchor.visible && !win.parentWindow);
  }
  puts("overlay placement, restore and cleanup OK");
}

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc == 2 && !strcmp(argv[1], "--overlay")) {
      testOverlay();
      return 0;
    }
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
