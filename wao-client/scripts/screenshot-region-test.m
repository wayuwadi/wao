// Standalone macOS regression test. No permission prompts or screen reads.
// clang -fobjc-arc -fblocks -framework AppKit -framework ApplicationServices -framework Vision \
//   -framework ImageIO -framework ScreenCaptureKit -framework UniformTypeIdentifiers \
//   -framework CoreImage -framework QuartzCore screenshot-region-test.m -o "$TMPDIR/wao-region-test" && "$TMPDIR/wao-region-test"
#import "../src-tauri/src/screenshot_mac.m"
#include <assert.h>
#import <CoreImage/CoreImage.h>

int main(void) {
  @autoreleasepool {
    CIFilter *qr = [CIFilter filterWithName:@"CIQRCodeGenerator"];
    [qr setValue:[@"WAO-QA-42" dataUsingEncoding:NSUTF8StringEncoding] forKey:@"inputMessage"];
    CIImage *image = [qr.outputImage imageByApplyingTransform:CGAffineTransformMakeScale(12,12)];
    CIImage *white = [CIImage imageWithColor:CIColor.whiteColor];
    CGImageRef qrImage = [[CIContext contextWithOptions:nil] createCGImage:[image imageByCompositingOverImage:white]
                                               fromRect:CGRectInset(image.extent,-60,-60)];
    NSData *sample = wao_encode_cgimage_png(qrImage);
    CGImageRelease(qrImage);
    char *result = wao_screenshot_ocr_png(sample.bytes,sample.length);
    assert(result && strstr(result,"WAO-QA-42") && strstr(result,"barcode"));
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
    for (int i = 0; i < 2; i++) {
      CGContextSetRGBFillColor(ctx, i, 0, 1-i, 1);
      CGContextFillRect(ctx, CGRectMake(0, 0, 64, 64));
      CGImageRef frame = CGBitmapContextCreateImage(ctx);
      assert(wao_append_frame(region, wao_encode_cgimage_png(frame), @(i * 0.1)));
      CGImageRelease(frame);
    }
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
