#import "direct_media_overlay_mac.h"

#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <WebKit/WebKit.h>
#import <dlfcn.h>
#import <objc/runtime.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef bool (*WaoDirectMediaOriginCheckFn)(const char *scheme, const char *host, int port, int is_main_frame);
typedef void (*WaoDirectMediaLifecycleCallback)(int reason_code);
typedef void (*WaoDirectMediaFrameCallback)(
    const char *capture_id,
    uint32_t width,
    uint32_t height,
    const uint8_t *jpeg_bytes,
    size_t jpeg_len,
    int64_t ts_ms);
typedef void (*WaoDirectMediaStreamStoppedCallback)(
    const char *capture_id,
    const char *error_message);

enum {
  kWaoDirectMediaLifecycleSleep = 1,
  kWaoDirectMediaLifecycleLock = 2,
  kWaoDirectMediaLifecycleTerminate = 3,
};

static const void *kWaoDirectMediaUIDelegateKey = &kWaoDirectMediaUIDelegateKey;

static void wao_dm_run_on_main_sync(dispatch_block_t block) {
  if ([NSThread isMainThread]) {
    block();
  } else {
    dispatch_sync(dispatch_get_main_queue(), block);
  }
}

static char *wao_dm_strdup_nsstring(NSString *str) {
  if (!str) return NULL;
  const char *utf8 = [str UTF8String];
  return utf8 ? strdup(utf8) : NULL;
}

static char *wao_dm_json_strdup(id obj) {
  if (!obj || ![NSJSONSerialization isValidJSONObject:obj]) return NULL;
  NSError *err = nil;
  NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
  if (!data || err) return NULL;
  NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  return wao_dm_strdup_nsstring(str);
}

void wao_direct_media_free_string(char *ptr) {
  if (ptr) free(ptr);
}

void wao_direct_media_free_bytes(uint8_t *ptr) {
  if (ptr) free(ptr);
}

// ============================================================================
// 1. WKUIDelegate proxy preserving all existing wry callbacks
// ============================================================================

@interface WaoDirectMediaUIDelegateProxy : NSObject <WKUIDelegate>
@property(nonatomic, weak) id<WKUIDelegate> original;
@property(nonatomic, assign) WaoDirectMediaOriginCheckFn originChecker;
@end

@implementation WaoDirectMediaUIDelegateProxy

- (BOOL)conformsToProtocol:(Protocol *)aProtocol {
  return [super conformsToProtocol:aProtocol] ||
         (self.original && [self.original conformsToProtocol:aProtocol]);
}

- (BOOL)respondsToSelector:(SEL)aSelector {
  if (@available(macOS 12.0, *)) {
    if (aSelector == @selector(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:)) {
      return YES;
    }
  }
  if ([super respondsToSelector:aSelector]) {
    return YES;
  }
  return self.original ? [self.original respondsToSelector:aSelector] : NO;
}

- (id)forwardingTargetForSelector:(SEL)aSelector {
  if (self.original && [self.original respondsToSelector:aSelector]) {
    return self.original;
  }
  return [super forwardingTargetForSelector:aSelector];
}

- (NSMethodSignature *)methodSignatureForSelector:(SEL)aSelector {
  NSMethodSignature *sig = [super methodSignatureForSelector:aSelector];
  if (!sig && self.original) {
    sig = [(NSObject *)self.original methodSignatureForSelector:aSelector];
  }
  return sig;
}

- (void)forwardInvocation:(NSInvocation *)anInvocation {
  if (self.original && [self.original respondsToSelector:anInvocation.selector]) {
    [anInvocation invokeWithTarget:self.original];
  } else {
    [super forwardInvocation:anInvocation];
  }
}

- (void)webView:(WKWebView *)webView
    requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
                          initiatedByFrame:(WKFrameInfo *)frame
                                      type:(WKMediaCaptureType)type
                           decisionHandler:(void (^)(WKPermissionDecision decision))decisionHandler
    API_AVAILABLE(macos(12.0)) {
  (void)webView;
  if (!decisionHandler) return;
  switch (type) {
    case WKMediaCaptureTypeCamera:
    case WKMediaCaptureTypeMicrophone:
    case WKMediaCaptureTypeCameraAndMicrophone:
      break;
    default:
      decisionHandler(WKPermissionDecisionDeny);
      return;
  }
  if (!origin || !frame || !frame.isMainFrame) {
    decisionHandler(WKPermissionDecisionDeny);
    return;
  }
  NSString *scheme = origin.protocol ?: @"";
  NSString *host = origin.host ?: @"";
  NSInteger port = origin.port;
  if (scheme.length == 0 || host.length == 0) {
    decisionHandler(WKPermissionDecisionDeny);
    return;
  }
  WKSecurityOrigin *frameOrigin = frame.securityOrigin;
  if (!frameOrigin ||
      ![frameOrigin.protocol.lowercaseString isEqualToString:scheme.lowercaseString] ||
      ![frameOrigin.host.lowercaseString isEqualToString:host.lowercaseString] ||
      frameOrigin.port != port) {
    decisionHandler(WKPermissionDecisionDeny);
    return;
  }
  BOOL allowed = self.originChecker
      ? self.originChecker(scheme.UTF8String, host.UTF8String, (int)port, 1)
      : NO;
  decisionHandler(allowed ? WKPermissionDecisionGrant : WKPermissionDecisionDeny);
}

@end

void wao_direct_media_install_ui_delegate(void *webview_ptr, WaoDirectMediaOriginCheckFn checker) {
  if (!webview_ptr) return;
  @autoreleasepool {
    WKWebView *view = (__bridge WKWebView *)webview_ptr;
    if (view.configuration) {
      view.configuration.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
      view.configuration.allowsAirPlayForMediaPlayback = NO;
      if (@available(macOS 12.3, *)) {
        view.configuration.preferences.elementFullscreenEnabled = YES;
      }
    }
    id<WKUIDelegate> current = view.UIDelegate;
    if ([current isKindOfClass:[WaoDirectMediaUIDelegateProxy class]]) {
      ((WaoDirectMediaUIDelegateProxy *)current).originChecker = checker;
      return;
    }
    WaoDirectMediaUIDelegateProxy *proxy = [WaoDirectMediaUIDelegateProxy new];
    proxy.original = current;
    proxy.originChecker = checker;
    objc_setAssociatedObject(
        view, kWaoDirectMediaUIDelegateKey, proxy, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    view.UIDelegate = proxy;
  }
}

// ============================================================================
// 2. Capabilities & Privacy Settings
// ============================================================================

static NSString *wao_dm_av_auth_status_string(AVMediaType mediaType) {
  AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:mediaType];
  switch (status) {
    case AVAuthorizationStatusAuthorized:
      return @"granted";
    case AVAuthorizationStatusDenied:
      return @"denied";
    case AVAuthorizationStatusRestricted:
      return @"restricted";
    case AVAuthorizationStatusNotDetermined:
    default:
      return @"prompt";
  }
}

char *wao_direct_media_get_capabilities(void) {
  @autoreleasepool {
    BOOL nativeScreenCapture = NO;
    if (@available(macOS 12.3, *)) {
      nativeScreenCapture = ([SCShareableContent class] != Nil);
    }

    NSString *cameraPermission = wao_dm_av_auth_status_string(AVMediaTypeVideo);
    NSString *microphonePermission = wao_dm_av_auth_status_string(AVMediaTypeAudio);

    // Read-only probe: CGPreflightScreenCaptureAccess never displays a system prompt.
    NSString *screenPermission = CGPreflightScreenCaptureAccess() ? @"granted" : @"denied";
    return wao_dm_json_strdup(@{
      @"nativeScreenCapture" : @(nativeScreenCapture),
      @"nativeWindowFullscreen" : @YES,
      @"nativeShareBorder" : @(nativeScreenCapture),
      @"nativeFloatingPip" : @(nativeScreenCapture),
      @"cameraPermission" : cameraPermission,
      @"microphonePermission" : microphonePermission,
      @"screenPermission" : screenPermission,
    });
  }
}

int wao_direct_media_open_privacy_settings(int kind) {
  @autoreleasepool {
    NSString *urlString = nil;
    if (kind == 0) {
      urlString = @"x-apple.systempreferences:com.apple.preference.security?Privacy_Camera";
    } else if (kind == 1) {
      urlString = @"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
    } else if (kind == 2) {
      urlString = @"x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
    } else {
      return 0;
    }
    NSURL *url = [NSURL URLWithString:urlString];
    if (!url) return 0;
    __block BOOL opened = NO;
    wao_dm_run_on_main_sync(^{
      opened = [[NSWorkspace sharedWorkspace] openURL:url];
    });
    return opened ? 1 : 0;
  }
}

// ============================================================================
// 3. JPEG encoding & dimension math helpers
// ============================================================================

static NSData *wao_dm_encode_cgimage_jpeg(CGImageRef image, CGFloat quality) {
  if (!image) return nil;
  NSMutableData *data = [NSMutableData data];
  CGImageDestinationRef dest = CGImageDestinationCreateWithData(
      (__bridge CFMutableDataRef)data, CFSTR("public.jpeg"), 1, NULL);
  if (!dest) return nil;
  NSDictionary *options = @{
    (__bridge NSString *)kCGImageDestinationLossyCompressionQuality : @(quality),
  };
  CGImageDestinationAddImage(dest, image, (__bridge CFDictionaryRef)options);
  BOOL ok = CGImageDestinationFinalize(dest);
  CFRelease(dest);
  return ok && data.length > 0 ? data : nil;
}

static CGImageRef wao_dm_scale_cgimage(CGImageRef src, size_t maxW, size_t maxH) {
  if (!src) return NULL;
  size_t srcW = CGImageGetWidth(src);
  size_t srcH = CGImageGetHeight(src);
  if (srcW == 0 || srcH == 0) return NULL;
  double scale = MIN((double)maxW / (double)srcW, (double)maxH / (double)srcH);
  if (scale >= 1.0) {
    return CGImageRetain(src);
  }
  size_t dstW = MAX((size_t)2, (size_t)llround((double)srcW * scale) & ~(size_t)1);
  size_t dstH = MAX((size_t)2, (size_t)llround((double)srcH * scale) & ~(size_t)1);
  CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  if (!cs) return NULL;
  CGContextRef ctx = CGBitmapContextCreate(
      NULL, dstW, dstH, 8, dstW * 4, cs,
      kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaNoneSkipFirst);
  CGColorSpaceRelease(cs);
  if (!ctx) return NULL;
  CGContextSetInterpolationQuality(ctx, kCGInterpolationMedium);
  CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)dstW, (CGFloat)dstH), src);
  CGImageRef out = CGBitmapContextCreateImage(ctx);
  CGContextRelease(ctx);
  return out;
}

static NSData *wao_dm_encode_pixel_buffer_jpeg(CVPixelBufferRef pixelBuffer, CGFloat quality) {
  if (!pixelBuffer) return nil;
  if (CVPixelBufferLockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
    return nil;
  }
  NSData *jpegData = nil;
  @try {
    size_t width = CVPixelBufferGetWidth(pixelBuffer);
    size_t height = CVPixelBufferGetHeight(pixelBuffer);
    size_t bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer);
    void *baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer);
    if (width > 0 && height > 0 && bytesPerRow >= width * 4 && baseAddress != NULL) {
      CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
      if (!cs) {
        cs = CGColorSpaceCreateDeviceRGB();
      }
      if (cs) {
        CGDataProviderRef provider = CGDataProviderCreateWithData(
            NULL, baseAddress, bytesPerRow * height, NULL);
        if (provider) {
          CGImageRef cgImage = CGImageCreate(
              width,
              height,
              8,
              32,
              bytesPerRow,
              cs,
              kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaNoneSkipFirst,
              provider,
              NULL,
              false,
              kCGRenderingIntentDefault);
          if (cgImage) {
            jpegData = wao_dm_encode_cgimage_jpeg(cgImage, quality);
            CGImageRelease(cgImage);
          }
          CGDataProviderRelease(provider);
        }
        CGColorSpaceRelease(cs);
      }
    }
  } @finally {
    CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
  }
  return jpegData;
}

int wao_direct_media_encode_test_bgra_jpeg(
    uint32_t width,
    uint32_t height,
    uint32_t extra_stride_bytes,
    const uint8_t *bgra_pixels,
    size_t bgra_len,
    uint8_t **out_jpeg,
    size_t *out_jpeg_len) {
  @autoreleasepool {
    if (out_jpeg) *out_jpeg = NULL;
    if (out_jpeg_len) *out_jpeg_len = 0;
    if (width == 0 || height == 0 || !bgra_pixels || !out_jpeg || !out_jpeg_len) {
      return -1;
    }
    size_t rowBytes = (size_t)width * 4u;
    if (bgra_len < rowBytes * (size_t)height) {
      return -2;
    }
    NSDictionary *attrs = extra_stride_bytes > 0
        ? @{ (__bridge NSString *)kCVPixelBufferBytesPerRowAlignmentKey : @(rowBytes + extra_stride_bytes) }
        : @{};
    CVPixelBufferRef pb = NULL;
    CVReturn cvRes = CVPixelBufferCreate(
        kCFAllocatorDefault,
        width,
        height,
        kCVPixelFormatType_32BGRA,
        (__bridge CFDictionaryRef)attrs,
        &pb);
    if (cvRes != kCVReturnSuccess || !pb) {
      return -3;
    }
    NSData *jpeg = nil;
    if (CVPixelBufferLockBaseAddress(pb, 0) == kCVReturnSuccess) {
      uint8_t *dst = (uint8_t *)CVPixelBufferGetBaseAddress(pb);
      size_t dstStride = CVPixelBufferGetBytesPerRow(pb);
      if (dst && dstStride >= rowBytes) {
        memset(dst, 0, dstStride * (size_t)height);
        for (size_t y = 0; y < (size_t)height; y++) {
          memcpy(dst + y * dstStride, bgra_pixels + y * rowBytes, rowBytes);
        }
      }
      CVPixelBufferUnlockBaseAddress(pb, 0);
      jpeg = wao_dm_encode_pixel_buffer_jpeg(pb, 0.85);
    }
    CVPixelBufferRelease(pb);
    if (!jpeg || jpeg.length == 0) {
      return -4;
    }
    uint8_t *copy = (uint8_t *)malloc(jpeg.length);
    if (!copy) {
      return -5;
    }
    memcpy(copy, jpeg.bytes, jpeg.length);
    *out_jpeg = copy;
    *out_jpeg_len = jpeg.length;
    return 0;
  }
}

int wao_direct_media_decode_jpeg_probe(
    const uint8_t *jpeg_bytes,
    size_t jpeg_len,
    uint32_t *out_width,
    uint32_t *out_height,
    uint8_t *out_center_rgba4) {
  @autoreleasepool {
    if (!jpeg_bytes || jpeg_len == 0 || !out_width || !out_height || !out_center_rgba4) {
      return -1;
    }
    NSData *data = [NSData dataWithBytes:jpeg_bytes length:jpeg_len];
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
    if (!src) return -2;
    CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
    CFRelease(src);
    if (!img) return -3;
    size_t w = CGImageGetWidth(img);
    size_t h = CGImageGetHeight(img);
    if (w == 0 || h == 0) {
      CGImageRelease(img);
      return -4;
    }
    *out_width = (uint32_t)w;
    *out_height = (uint32_t)h;
    uint8_t *rgba = (uint8_t *)calloc(w * h, 4);
    if (!rgba) {
      CGImageRelease(img);
      return -5;
    }
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!cs) cs = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(
        rgba,
        w,
        h,
        8,
        w * 4,
        cs,
        kCGBitmapByteOrder32Big | (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    if (cs) CGColorSpaceRelease(cs);
    if (!ctx) {
      free(rgba);
      CGImageRelease(img);
      return -6;
    }
    CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), img);
    CGContextRelease(ctx);
    CGImageRelease(img);
    size_t cx = w / 2;
    size_t cy = h / 2;
    size_t idx = (cy * w + cx) * 4;
    out_center_rgba4[0] = rgba[idx + 0];
    out_center_rgba4[1] = rgba[idx + 1];
    out_center_rgba4[2] = rgba[idx + 2];
    out_center_rgba4[3] = rgba[idx + 3];
    free(rgba);
    return 0;
  }
}

static void wao_dm_compute_even_dimensions(
    double srcW,
    double srcH,
    uint32_t maxW,
    uint32_t maxH,
    uint32_t *outW,
    uint32_t *outH) {
  uint32_t clampedMaxW = maxW < 320 ? 320 : (maxW > 2560 ? 2560 : maxW);
  uint32_t clampedMaxH = maxH < 180 ? 180 : (maxH > 1440 ? 1440 : maxH);
  if (!(srcW > 0.0 && srcH > 0.0)) {
    *outW = (clampedMaxW & ~1u) ? (clampedMaxW & ~1u) : 2u;
    *outH = (clampedMaxH & ~1u) ? (clampedMaxH & ~1u) : 2u;
    return;
  }
  double scale = MIN(1.0, MIN((double)clampedMaxW / srcW, (double)clampedMaxH / srcH));
  uint32_t w = (uint32_t)llround(srcW * scale);
  uint32_t h = (uint32_t)llround(srcH * scale);
  if (w > clampedMaxW) w = clampedMaxW;
  if (h > clampedMaxH) h = clampedMaxH;
  w = (w & ~1u);
  h = (h & ~1u);
  if (w < 2u) w = 2u;
  if (h < 2u) h = 2u;
  *outW = w;
  *outH = h;
}

// ============================================================================
// 4. ScreenCaptureKit Source Enumeration
// ============================================================================

static BOOL wao_dm_is_noise_app(NSString *bundleId, NSString *appName) {
  static NSSet<NSString *> *ignoredBundleIds = nil;
  static NSSet<NSString *> *ignoredAppNames = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    ignoredBundleIds = [NSSet setWithArray:@[
      @"com.apple.WindowServer",
      @"com.apple.dock",
      @"com.apple.controlcenter",
      @"com.apple.notificationcenterui",
      @"com.apple.Spotlight",
      @"com.apple.SystemUIServer",
      @"com.apple.loginwindow",
      @"com.apple.screencaptureui",
      @"com.apple.wallpaper.agent",
      @"com.apple.TextInputMenuAgent",
      @"com.apple.TextInputSwitcher",
      @"com.apple.CoreLocationAgent",
    ]];
    ignoredAppNames = [NSSet setWithArray:@[
      @"Window Server",
      @"Dock",
      @"程序坞",
      @"Control Center",
      @"控制中心",
      @"Notification Center",
      @"通知中心",
      @"Spotlight",
      @"聚焦",
      @"SystemUIServer",
      @"Wallpaper",
      @"墙纸",
    ]];
  });
  if (bundleId.length > 0 && [ignoredBundleIds containsObject:bundleId]) {
    return YES;
  }
  if (appName.length > 0 && [ignoredAppNames containsObject:appName]) {
    return YES;
  }
  return NO;
}

static NSString *wao_dm_data_url_from_jpeg(NSData *jpeg) {
  if (!jpeg.length) return nil;
  NSString *b64 = [jpeg base64EncodedStringWithOptions:0];
  if (!b64.length) return nil;
  return [@"data:image/jpeg;base64," stringByAppendingString:b64];
}

static NSString *wao_dm_capture_sck_thumbnail(id filterObj, double srcW, double srcH) {
  if (@available(macOS 14.0, *)) {
    SCContentFilter *filter = (SCContentFilter *)filterObj;
    if (!filter) return nil;
    uint32_t thumbW = 320;
    uint32_t thumbH = 180;
    if (srcW > 0.0 && srcH > 0.0) {
      double scale = MIN(1.0, MIN(320.0 / srcW, 180.0 / srcH));
      thumbW = MAX((uint32_t)2, (uint32_t)llround(srcW * scale) & ~1u);
      thumbH = MAX((uint32_t)2, (uint32_t)llround(srcH * scale) & ~1u);
    }
    SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
    cfg.width = thumbW;
    cfg.height = thumbH;
    cfg.showsCursor = NO;
    cfg.scalesToFit = YES;
    if ([cfg respondsToSelector:@selector(setCapturesAudio:)]) {
      cfg.capturesAudio = NO;
    }
    __block id captured = nil;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    [SCScreenshotManager
        captureImageWithFilter:filter
                 configuration:cfg
             completionHandler:^(CGImageRef sampleImage, NSError *error) {
               if (!error && sampleImage) {
                 captured = (__bridge id)sampleImage;
               }
               dispatch_semaphore_signal(sem);
             }];
    if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 450 * NSEC_PER_MSEC)) != 0) {
      return nil;
    }
    if (!captured) return nil;
    NSData *jpeg = wao_dm_encode_cgimage_jpeg((__bridge CGImageRef)captured, 0.62);
    return wao_dm_data_url_from_jpeg(jpeg);
  }
  return nil;
}

static NSString *wao_dm_capture_legacy_display_thumbnail(CGDirectDisplayID displayId) {
  typedef CGImageRef (*FnCGDisplayCreateImage)(CGDirectDisplayID);
  FnCGDisplayCreateImage fn = (FnCGDisplayCreateImage)dlsym(RTLD_DEFAULT, "CGDisplayCreateImage");
  if (!fn) return nil;
  CGImageRef img = fn(displayId);
  if (!img) return nil;
  CGImageRef scaled = wao_dm_scale_cgimage(img, 320, 180);
  CGImageRelease(img);
  if (!scaled) return nil;
  NSData *jpeg = wao_dm_encode_cgimage_jpeg(scaled, 0.62);
  CGImageRelease(scaled);
  return wao_dm_data_url_from_jpeg(jpeg);
}

static NSString *wao_dm_capture_legacy_window_thumbnail(CGWindowID windowId) {
  typedef CGImageRef (*FnCGWindowListCreateImage)(CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption);
  FnCGWindowListCreateImage fn =
      (FnCGWindowListCreateImage)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
  if (!fn) return nil;
  CGImageRef img = fn(
      CGRectNull,
      kCGWindowListOptionIncludingWindow,
      windowId,
      kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution);
  if (!img) return nil;
  CGImageRef scaled = wao_dm_scale_cgimage(img, 320, 180);
  CGImageRelease(img);
  if (!scaled) return nil;
  NSData *jpeg = wao_dm_encode_cgimage_jpeg(scaled, 0.62);
  CGImageRelease(scaled);
  return wao_dm_data_url_from_jpeg(jpeg);
}

static NSDictionary<NSNumber *, NSDictionary *> *wao_dm_screen_metadata_by_display_id(void) {
  __block NSMutableDictionary<NSNumber *, NSDictionary *> *map = [NSMutableDictionary dictionary];
  wao_dm_run_on_main_sync(^{
    NSArray<NSScreen *> *screens = [NSScreen screens];
    NSUInteger index = 1;
    for (NSScreen *scr in screens) {
      NSNumber *displayNum = scr.deviceDescription[@"NSScreenNumber"];
      if (!displayNum) continue;
      NSString *name = nil;
      if (@available(macOS 10.15, *)) {
        name = scr.localizedName;
      }
      if (!name.length) {
        name = [NSString stringWithFormat:@"显示器 %lu", (unsigned long)index];
      }
      double scale = scr.backingScaleFactor > 0.0 ? scr.backingScaleFactor : 1.0;
      map[displayNum] = @{
        @"name" : name,
        @"scale" : @(scale),
        @"frame" : [NSValue valueWithRect:scr.frame],
      };
      index++;
    }
  });
  return map;
}

static double wao_dm_backing_scale_for_rect(
    CGRect frame, NSDictionary<NSNumber *, NSDictionary *> *screenMap) {
  double bestScale = 1.0;
  CGPoint center = CGPointMake(CGRectGetMidX(frame), CGRectGetMidY(frame));
  for (NSDictionary *meta in screenMap.allValues) {
    NSValue *rectVal = meta[@"frame"];
    if (rectVal && CGRectContainsPoint(rectVal.rectValue, center)) {
      return [meta[@"scale"] doubleValue];
    }
    double s = [meta[@"scale"] doubleValue];
    if (s > bestScale) bestScale = s;
  }
  return bestScale;
}

char *wao_direct_media_list_sources(void) {
  @autoreleasepool {
    if (@available(macOS 12.3, *)) {
      if ([SCShareableContent class] == Nil) {
        return wao_dm_json_strdup(@{
          @"ok" : @NO,
          @"error" : @"当前 macOS 系统未加载 ScreenCaptureKit",
        });
      }
      if (!CGPreflightScreenCaptureAccess()) {
        return wao_dm_json_strdup(@{
          @"ok" : @NO,
          @"error" : @"SCREEN_PERMISSION_REQUIRED:请先在系统设置中允许 WAO 录制屏幕",
        });
      }

      __block SCShareableContent *content = nil;
      __block NSError *fetchError = nil;
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      [SCShareableContent
          getShareableContentExcludingDesktopWindows:YES
                                 onScreenWindowsOnly:YES
                                   completionHandler:^(SCShareableContent *sc, NSError *err) {
                                     content = sc;
                                     fetchError = err;
                                     dispatch_semaphore_signal(sem);
                                   }];
      if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC)) != 0 ||
          !content) {
        NSString *msg = fetchError.localizedDescription ?: @"获取可共享屏幕列表超时";
        return wao_dm_json_strdup(@{
          @"ok" : @NO,
          @"error" : msg,
        });
      }

      NSDictionary<NSNumber *, NSDictionary *> *screenMeta =
          wao_dm_screen_metadata_by_display_id();
      NSMutableArray<NSDictionary *> *sources = [NSMutableArray array];
      CFTimeInterval thumbDeadline = CACurrentMediaTime() + 1.5;

      // 1. Displays
      NSUInteger displayIdx = 1;
      for (SCDisplay *display in content.displays) {
        CGDirectDisplayID displayId = display.displayID;
        NSDictionary *meta = screenMeta[@(displayId)];
        NSString *title = meta[@"name"] ?: [NSString stringWithFormat:@"显示器 %lu", (unsigned long)displayIdx];
        NSInteger width = display.width;
        NSInteger height = display.height;
        NSMutableDictionary *item = [@{
          @"id" : [NSString stringWithFormat:@"display:%u", (unsigned int)displayId],
          @"kind" : @"display",
          @"title" : title,
          @"width" : @(width),
          @"height" : @(height),
        } mutableCopy];

        if (CACurrentMediaTime() < thumbDeadline) {
          NSString *thumb = nil;
          if (@available(macOS 14.0, *)) {
            SCContentFilter *filter =
                [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
            thumb = wao_dm_capture_sck_thumbnail(filter, (double)width, (double)height);
          } else {
            thumb = wao_dm_capture_legacy_display_thumbnail(displayId);
          }
          if (thumb.length > 0) {
            item[@"thumbnailDataUrl"] = thumb;
          }
        }
        [sources addObject:item];
        displayIdx++;
      }

      // 2. Visible normal-layer application windows
      NSUInteger windowThumbs = 0;
      const NSUInteger kMaxWindowThumbnails = 16;
      for (SCWindow *win in content.windows) {
        if (!win.isOnScreen) continue;
        if (win.windowLayer != 0) continue;
        CGRect frame = win.frame;
        if (frame.size.width < 120.0 || frame.size.height < 80.0) continue;

        NSString *rawTitle = win.title ?: @"";
        NSString *title = [rawTitle stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (title.length == 0) continue;
        if ([title isEqualToString:@"WAO · 截图"]) continue;

        NSString *appName = win.owningApplication.applicationName ?: @"";
        NSString *bundleId = win.owningApplication.bundleIdentifier ?: @"";
        if (wao_dm_is_noise_app(bundleId, appName)) continue;

        NSMutableDictionary *item = [@{
          @"id" : [NSString stringWithFormat:@"window:%u", (unsigned int)win.windowID],
          @"kind" : @"window",
          @"title" : title,
          @"width" : @((NSInteger)llround(frame.size.width)),
          @"height" : @((NSInteger)llround(frame.size.height)),
        } mutableCopy];
        if (appName.length > 0) {
          item[@"appName"] = appName;
        }

        if (windowThumbs < kMaxWindowThumbnails && CACurrentMediaTime() < thumbDeadline) {
          NSString *thumb = nil;
          if (@available(macOS 14.0, *)) {
            SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:win];
            thumb = wao_dm_capture_sck_thumbnail(filter, frame.size.width, frame.size.height);
          } else {
            thumb = wao_dm_capture_legacy_window_thumbnail(win.windowID);
          }
          if (thumb.length > 0) {
            item[@"thumbnailDataUrl"] = thumb;
            windowThumbs++;
          }
        }
        [sources addObject:item];
      }

      return wao_dm_json_strdup(@{
        @"ok" : @YES,
        @"sources" : sources,
      });
    }

    return wao_dm_json_strdup(@{
      @"ok" : @NO,
      @"error" : @"当前 macOS 版本不支持 ScreenCaptureKit（需要 macOS 12.3+）",
    });
  }
}

// ============================================================================
// 5. ScreenCaptureKit Single-Instance Stream Controller
// ============================================================================

static const void *kWaoDirectMediaFrameQueueKey = &kWaoDirectMediaFrameQueueKey;

API_AVAILABLE(macos(12.3))
@interface WaoDirectMediaStreamController : NSObject <SCStreamOutput, SCStreamDelegate> {
  _Atomic BOOL _frameBusy;
  _Atomic uint64_t _completeFrameCount;
  _Atomic uint64_t _nonCompleteFrameCount;
  _Atomic uint64_t _encodeFailCount;
  _Atomic uint64_t _filterUpdateSeq;
}
@property(nonatomic, strong) dispatch_queue_t frameQueue;
@property(nonatomic, strong) dispatch_queue_t filterQueue;
@property(nonatomic, strong) id stateLock;
@property(nonatomic, strong, nullable) SCStream *activeStream;
@property(nonatomic, copy, nullable) NSString *activeCaptureId;
@property(nonatomic, assign) int activeSourceKind;
@property(nonatomic, assign) CGDirectDisplayID activeDisplayId;
@property(nonatomic, assign) WaoDirectMediaFrameCallback frameCallback;
@property(nonatomic, assign) WaoDirectMediaStreamStoppedCallback stoppedCallback;
@property(nonatomic, strong, nullable) dispatch_semaphore_t firstFrameSem;
@property(nonatomic, assign) BOOL firstFrameSignaled;
@property(nonatomic, copy, nullable) NSString *pendingStartError;
@end

API_AVAILABLE(macos(12.3))
@implementation WaoDirectMediaStreamController

+ (instancetype)shared {
  static WaoDirectMediaStreamController *instance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    instance = [WaoDirectMediaStreamController new];
  });
  return instance;
}

- (instancetype)init {
  self = [super init];
  if (self) {
    dispatch_queue_attr_t attr = dispatch_queue_attr_make_with_qos_class(
        DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0);
    _frameQueue = dispatch_queue_create("cn.wayuwa.wao.direct-media.frames", attr);
    dispatch_queue_set_specific(
        _frameQueue, kWaoDirectMediaFrameQueueKey, (void *)kWaoDirectMediaFrameQueueKey, NULL);
    _filterQueue = dispatch_queue_create("cn.wayuwa.wao.direct-media.filter", attr);
    _stateLock = [NSObject new];
    atomic_store(&_frameBusy, NO);
    atomic_store(&_completeFrameCount, 0);
    atomic_store(&_nonCompleteFrameCount, 0);
    atomic_store(&_encodeFailCount, 0);
    atomic_store(&_filterUpdateSeq, 0);
  }
  return self;
}

- (void)signalFirstFrameWaiterLocked {
  if (self.firstFrameSem && !self.firstFrameSignaled) {
    self.firstFrameSignaled = YES;
    dispatch_semaphore_signal(self.firstFrameSem);
  }
}

- (SCShareableContent * _Nullable)fetchShareableContentWithError:(NSError ** _Nullable)outError {
  __block SCShareableContent *content = nil;
  __block NSError *fetchError = nil;
  dispatch_semaphore_t contentSem = dispatch_semaphore_create(0);
  [SCShareableContent
      getShareableContentExcludingDesktopWindows:YES
                             onScreenWindowsOnly:YES
                               completionHandler:^(SCShareableContent *sc, NSError *err) {
                                 content = sc;
                                 fetchError = err;
                                 dispatch_semaphore_signal(contentSem);
                               }];
  if (dispatch_semaphore_wait(contentSem, dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC)) != 0) {
    if (outError) *outError = fetchError;
    return nil;
  }
  if (outError) *outError = fetchError;
  return content;
}

- (SCContentFilter * _Nullable)buildDisplayFilterForDisplayId:(CGDirectDisplayID)displayId
                                               requiredWinNum:(int64_t)requiredWinNum
                                             outTargetDisplay:(SCDisplay * _Nullable * _Nullable)outDisplay
                                                     outError:(NSError ** _Nullable)outError {
  int64_t excludedIds[8] = {0};
  size_t excludedCount = wao_dm_overlay_get_excluded_window_numbers(excludedIds, 8);
  if (requiredWinNum > 0) {
    BOOL present = NO;
    for (size_t i = 0; i < excludedCount; i++) {
      if (excludedIds[i] == requiredWinNum) {
        present = YES;
        break;
      }
    }
    if (!present && excludedCount < 8) {
      excludedIds[excludedCount++] = requiredWinNum;
    }
  }

  SCDisplay *targetDisplay = nil;
  NSMutableArray<SCWindow *> *excludedWindows = [NSMutableArray array];
  NSError *lastError = nil;
  int maxAttempts = excludedCount > 0 ? 5 : 1;

  for (int attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      [NSThread sleepForTimeInterval:0.045];
    }
    SCShareableContent *content = [self fetchShareableContentWithError:&lastError];
    if (!content) {
      break;
    }
    targetDisplay = nil;
    for (SCDisplay *d in content.displays) {
      if (d.displayID == displayId) {
        targetDisplay = d;
        break;
      }
    }
    if (!targetDisplay) {
      break;
    }
    [excludedWindows removeAllObjects];
    size_t matchedCount = 0;
    for (SCWindow *win in content.windows) {
      int64_t wid = (int64_t)win.windowID;
      for (size_t i = 0; i < excludedCount; i++) {
        if (excludedIds[i] > 0 && wid == excludedIds[i]) {
          [excludedWindows addObject:win];
          matchedCount++;
          break;
        }
      }
    }
    if (excludedCount == 0 || matchedCount >= excludedCount) {
      break;
    }
  }

  if (outError) *outError = lastError;
  if (!targetDisplay) {
    return nil;
  }
  if (outDisplay) *outDisplay = targetDisplay;
  return [[SCContentFilter alloc] initWithDisplay:targetDisplay excludingWindows:excludedWindows];
}

- (void)drainFrameQueueIfSafe {
  if (dispatch_get_specific(kWaoDirectMediaFrameQueueKey) != kWaoDirectMediaFrameQueueKey) {
    dispatch_sync(self.frameQueue, ^{});
  }
}

- (void)updateExcludedWindowsAsync {
  SCStream *stream = nil;
  CGDirectDisplayID displayId = 0;
  @synchronized(self.stateLock) {
    if (self.activeStream && self.activeSourceKind == 0 && self.activeDisplayId != 0) {
      stream = self.activeStream;
      displayId = self.activeDisplayId;
    }
  }
  if (!stream || displayId == 0) {
    return;
  }
  uint64_t seq = atomic_fetch_add(&_filterUpdateSeq, 1) + 1;
  dispatch_async(self.filterQueue, ^{
    @autoreleasepool {
      if (atomic_load(&_filterUpdateSeq) != seq) {
        return;
      }
      SCContentFilter *filter = [self buildDisplayFilterForDisplayId:displayId
                                                      requiredWinNum:0
                                                    outTargetDisplay:NULL
                                                            outError:NULL];
      if (!filter || atomic_load(&_filterUpdateSeq) != seq) {
        return;
      }
      @synchronized(self.stateLock) {
        if (self.activeStream != stream) {
          return;
        }
      }
      dispatch_semaphore_t doneSem = dispatch_semaphore_create(0);
      [stream updateContentFilter:filter
                completionHandler:^(NSError * _Nullable error) {
                  (void)error;
                  dispatch_semaphore_signal(doneSem);
                }];
      dispatch_semaphore_wait(doneSem, dispatch_time(DISPATCH_TIME_NOW, 1 * NSEC_PER_SEC));
    }
  });
}

- (int)stopCaptureMatchingId:(NSString * _Nullable)captureId {
  SCStream *streamToStop = nil;
  BOOL shouldHideBorder = NO;
  @synchronized(self.stateLock) {
    if (!self.activeStream) {
      [self signalFirstFrameWaiterLocked];
      shouldHideBorder = !captureId.length;
    } else if (captureId.length > 0 && ![self.activeCaptureId isEqualToString:captureId]) {
      return 0;
    } else {
      streamToStop = self.activeStream;
      self.activeStream = nil;
      self.activeCaptureId = nil;
      self.activeSourceKind = -1;
      self.activeDisplayId = 0;
      self.frameCallback = NULL;
      self.stoppedCallback = NULL;
      shouldHideBorder = YES;
      [self signalFirstFrameWaiterLocked];
    }
  }

  // Stop accepting new local screen frames into the PiP panel immediately before tearing down SCStream.
  if (shouldHideBorder) {
    wao_dm_pip_set_local_stream_active(0);
    wao_dm_border_hide();
  }

  if (streamToStop) {
    NSError *removeErr = nil;
    [streamToStop removeStreamOutput:self type:SCStreamOutputTypeScreen error:&removeErr];
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    [streamToStop stopCaptureWithCompletionHandler:^(NSError * _Nullable error) {
      (void)error;
      dispatch_semaphore_signal(sem);
    }];
    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
    // Drain any in-flight didOutputSampleBuffer callback on frameQueue BEFORE clearing PiP pixel buffer.
    [self drainFrameQueueIfSafe];
  }

  if (shouldHideBorder) {
    wao_dm_pip_clear_local_screen();
  }
  return 1;
}

- (int)startCaptureWithId:(NSString *)captureId
               sourceKind:(int)sourceKind
                numericId:(uint32_t)numericId
                 maxWidth:(uint32_t)maxWidth
                maxHeight:(uint32_t)maxHeight
                      fps:(uint32_t)fps
                  onFrame:(WaoDirectMediaFrameCallback)onFrame
                onStopped:(WaoDirectMediaStreamStoppedCallback)onStopped
                 outWidth:(uint32_t *)outWidth
                outHeight:(uint32_t *)outHeight
                 outError:(char **)outError {
  if (!CGPreflightScreenCaptureAccess()) {
    if (outError) {
      *outError = wao_dm_strdup_nsstring(
          @"SCREEN_PERMISSION_REQUIRED:请先在系统设置中允许 WAO 录制屏幕");
    }
    return -2;
  }

  // Always tear down any previous capture completely before starting the new stream.
  [self stopCaptureMatchingId:nil];

  NSDictionary<NSNumber *, NSDictionary *> *screenMeta = wao_dm_screen_metadata_by_display_id();
  SCContentFilter *filter = nil;
  double naturalW = 0.0;
  double naturalH = 0.0;
  CGDirectDisplayID activeDisplayId = 0;

  if (sourceKind == 0) {
    CGDirectDisplayID displayId = (CGDirectDisplayID)numericId;
    // Order the green border before resolving SCShareableContent so its windowNumber
    // is registered and excluded from SCContentFilter (zero border leak into stream).
    int64_t borderWinNum = wao_dm_border_show_display(displayId);
    SCDisplay *targetDisplay = nil;
    NSError *filterErr = nil;
    filter = [self buildDisplayFilterForDisplayId:displayId
                                   requiredWinNum:borderWinNum
                                 outTargetDisplay:&targetDisplay
                                         outError:&filterErr];
    if (!filter || !targetDisplay) {
      wao_dm_border_hide();
      if (outError) {
        *outError = wao_dm_strdup_nsstring(
            filterErr.localizedDescription ?: @"指定的显示器不存在或已断开");
      }
      return -4;
    }
    activeDisplayId = displayId;
    double scale = [screenMeta[@(numericId)][@"scale"] doubleValue];
    if (!(scale > 0.0)) scale = 1.0;
    naturalW = (double)targetDisplay.width * scale;
    naturalH = (double)targetDisplay.height * scale;
  } else if (sourceKind == 1) {
    NSError *fetchError = nil;
    SCShareableContent *content = [self fetchShareableContentWithError:&fetchError];
    if (!content) {
      if (outError) {
        *outError = wao_dm_strdup_nsstring(fetchError.localizedDescription ?: @"无法读取可共享源");
      }
      return -3;
    }
    SCWindow *targetWin = nil;
    for (SCWindow *w in content.windows) {
      if (w.windowID == numericId) {
        targetWin = w;
        break;
      }
    }
    if (!targetWin) {
      if (outError) *outError = wao_dm_strdup_nsstring(@"指定的共享窗口不存在或已关闭");
      return -4;
    }
    double scale = wao_dm_backing_scale_for_rect(targetWin.frame, screenMeta);
    naturalW = targetWin.frame.size.width * scale;
    naturalH = targetWin.frame.size.height * scale;
    filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:targetWin];
    wao_dm_border_show_window(targetWin.windowID, targetWin.frame);
  } else {
    if (outError) *outError = wao_dm_strdup_nsstring(@"不支持的共享源类型");
    return -1;
  }

  uint32_t clampedFps = fps < 1 ? 1 : (fps > 30 ? 30 : fps);
  uint32_t targetW = 0;
  uint32_t targetH = 0;
  wao_dm_compute_even_dimensions(naturalW, naturalH, maxWidth, maxHeight, &targetW, &targetH);

  SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
  cfg.width = targetW;
  cfg.height = targetH;
  cfg.minimumFrameInterval = CMTimeMake(1, (int32_t)clampedFps);
  cfg.pixelFormat = kCVPixelFormatType_32BGRA;
  cfg.queueDepth = 3;
  cfg.showsCursor = YES;
  cfg.scalesToFit = YES;
  if ([cfg respondsToSelector:@selector(setCapturesAudio:)]) {
    cfg.capturesAudio = NO;
  }

  SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:self];
  if (!stream) {
    wao_dm_border_hide();
    if (outError) *outError = wao_dm_strdup_nsstring(@"创建原生录屏流失败");
    return -5;
  }

  NSError *addErr = nil;
  BOOL added = [stream addStreamOutput:self
                                  type:SCStreamOutputTypeScreen
                    sampleHandlerQueue:self.frameQueue
                                 error:&addErr];
  if (!added) {
    wao_dm_border_hide();
    if (outError) {
      *outError = wao_dm_strdup_nsstring(addErr.localizedDescription ?: @"挂载录屏帧输出失败");
    }
    return -6;
  }

  dispatch_semaphore_t firstFrameSem = dispatch_semaphore_create(0);
  @synchronized(self.stateLock) {
    atomic_store(&_completeFrameCount, 0);
    atomic_store(&_nonCompleteFrameCount, 0);
    atomic_store(&_encodeFailCount, 0);
    self.activeStream = stream;
    self.activeCaptureId = [captureId copy];
    self.activeSourceKind = sourceKind;
    self.activeDisplayId = activeDisplayId;
    self.frameCallback = onFrame;
    self.stoppedCallback = onStopped;
    self.firstFrameSem = firstFrameSem;
    self.firstFrameSignaled = NO;
    self.pendingStartError = nil;
  }

  __block NSError *startErr = nil;
  wao_dm_pip_set_local_stream_active(1);
  dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
  [stream startCaptureWithCompletionHandler:^(NSError * _Nullable error) {
    startErr = error;
    dispatch_semaphore_signal(startSem);
  }];
  BOOL timedOut =
      dispatch_semaphore_wait(startSem, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) != 0;
  if (timedOut || startErr) {
    [self stopCaptureMatchingId:captureId];
    @synchronized(self.stateLock) {
      if (self.firstFrameSem == firstFrameSem) {
        self.firstFrameSem = nil;
      }
    }
    if (outError) {
      NSString *msg = timedOut ? @"启动原生屏幕采集超时" : (startErr.localizedDescription ?: @"启动原生屏幕采集失败");
      *outError = wao_dm_strdup_nsstring(msg);
    }
    return -7;
  }

  // Wait up to 3s for the first complete encoded frame so TCC/blank-stream failures surface
  // immediately instead of hanging silently on a black video stage.
  dispatch_semaphore_wait(firstFrameSem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC));

  BOOL streamStillActive = NO;
  NSString *earlyStopErr = nil;
  @synchronized(self.stateLock) {
    if (self.firstFrameSem == firstFrameSem) {
      self.firstFrameSem = nil;
    }
    streamStillActive = (self.activeStream == stream);
    earlyStopErr = self.pendingStartError;
  }

  uint64_t completeCount = atomic_load(&_completeFrameCount);
  uint64_t nonCompleteCount = atomic_load(&_nonCompleteFrameCount);
  uint64_t encodeFailCount = atomic_load(&_encodeFailCount);

  if (!streamStillActive) {
    if (outError) {
      *outError = wao_dm_strdup_nsstring(earlyStopErr ?: @"原生屏幕共享已中断");
    }
    return -9;
  }

  if (completeCount == 0) {
    fprintf(stderr,
            "[wao-direct-media] zero-frame timeout for captureId=%s (nonComplete=%llu, encodeFailed=%llu)\n",
            captureId.UTF8String ?: "",
            (unsigned long long)nonCompleteCount,
            (unsigned long long)encodeFailCount);
    [self stopCaptureMatchingId:captureId];
    if (!CGPreflightScreenCaptureAccess()) {
      if (outError) {
        *outError = wao_dm_strdup_nsstring(
            @"SCREEN_PERMISSION_REQUIRED:请先在系统设置中允许 WAO 录制屏幕");
      }
      return -2;
    }
    if (outError) {
      *outError = wao_dm_strdup_nsstring(
          @"SCREEN_CAPTURE_NO_FRAME:启动屏幕共享后 3 秒内未收到有效画面帧，请检查系统「屏幕录制」权限或重新选择共享源");
    }
    return -8;
  }

  if (outWidth) *outWidth = targetW;
  if (outHeight) *outHeight = targetH;
  return 0;
}

- (void)stream:(SCStream *)stream
    didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
                   ofType:(SCStreamOutputType)type {
  if (type != SCStreamOutputTypeScreen || !sampleBuffer || !CMSampleBufferIsValid(sampleBuffer)) {
    return;
  }

  BOOL expected = NO;
  if (!atomic_compare_exchange_strong(&_frameBusy, &expected, YES)) {
    // Backpressure drop: previous frame is still encoding/dispatching.
    return;
  }

  @try {
    @autoreleasepool {
      NSString *captureId = nil;
      WaoDirectMediaFrameCallback cb = NULL;
      @synchronized(self.stateLock) {
        if (stream != self.activeStream || !self.frameCallback || !self.activeCaptureId.length) {
          return;
        }
        captureId = self.activeCaptureId;
        cb = self.frameCallback;
      }

      CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
      if (attachments && CFArrayGetCount(attachments) > 0) {
        NSDictionary *dict = (__bridge NSDictionary *)CFArrayGetValueAtIndex(attachments, 0);
        NSNumber *statusNum = dict[SCStreamFrameInfoStatus];
        if (statusNum && statusNum.integerValue != SCFrameStatusComplete) {
          atomic_fetch_add(&_nonCompleteFrameCount, 1);
          return;
        }
      }

      CVImageBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
      if (!pixelBuffer) {
        atomic_fetch_add(&_nonCompleteFrameCount, 1);
        return;
      }

      size_t width = CVPixelBufferGetWidth(pixelBuffer);
      size_t height = CVPixelBufferGetHeight(pixelBuffer);
      if (width == 0 || height == 0) {
        atomic_fetch_add(&_nonCompleteFrameCount, 1);
        return;
      }

      // Zero-copy local screen preview directly into the native floating PiP panel when visible.
      wao_dm_pip_present_local_screen_pixel_buffer((void *)pixelBuffer);

      NSData *jpegData = wao_dm_encode_pixel_buffer_jpeg(pixelBuffer, 0.75);
      if (!jpegData.length) {
        atomic_fetch_add(&_encodeFailCount, 1);
        return;
      }

      int64_t tsMs = (int64_t)llround([[NSDate date] timeIntervalSince1970] * 1000.0);
      atomic_fetch_add(&_completeFrameCount, 1);
      cb(captureId.UTF8String,
         (uint32_t)width,
         (uint32_t)height,
         (const uint8_t *)jpegData.bytes,
         jpegData.length,
         tsMs);

      @synchronized(self.stateLock) {
        if (stream == self.activeStream) {
          [self signalFirstFrameWaiterLocked];
        }
      }
    }
  } @finally {
    atomic_store(&_frameBusy, NO);
  }
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  NSString *captureId = nil;
  WaoDirectMediaStreamStoppedCallback stoppedCb = NULL;
  NSString *errMsg = error.localizedDescription ?: @"屏幕共享已停止";
  @synchronized(self.stateLock) {
    if (stream != self.activeStream) {
      return;
    }
    captureId = self.activeCaptureId;
    stoppedCb = self.stoppedCallback;
    self.pendingStartError = errMsg;
    self.activeStream = nil;
    self.activeCaptureId = nil;
    self.activeSourceKind = -1;
    self.activeDisplayId = 0;
    self.frameCallback = NULL;
    self.stoppedCallback = NULL;
    [self signalFirstFrameWaiterLocked];
  }
  wao_dm_pip_set_local_stream_active(0);
  wao_dm_border_hide();
  [stream removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
  [self drainFrameQueueIfSafe];
  wao_dm_pip_clear_local_screen();

  if (stoppedCb && captureId.length > 0) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      @autoreleasepool {
        stoppedCb(captureId.UTF8String, errMsg.UTF8String);
      }
    });
  }
}

@end

int wao_direct_media_start_capture(
    const char *capture_id,
    int source_kind,
    uint32_t source_numeric_id,
    uint32_t max_width,
    uint32_t max_height,
    uint32_t fps,
    WaoDirectMediaFrameCallback on_frame,
    WaoDirectMediaStreamStoppedCallback on_stopped,
    uint32_t *out_width,
    uint32_t *out_height,
    char **out_error) {
  @autoreleasepool {
    if (out_error) *out_error = NULL;
    if (!capture_id || !capture_id[0] || !on_frame) {
      if (out_error) *out_error = wao_dm_strdup_nsstring(@"无效的采集参数");
      return -1;
    }
    if (@available(macOS 12.3, *)) {
      if ([SCShareableContent class] == Nil) {
        if (out_error) *out_error = wao_dm_strdup_nsstring(@"当前 macOS 系统未加载 ScreenCaptureKit");
        return -1;
      }
      NSString *capId = [NSString stringWithUTF8String:capture_id];
      return [[WaoDirectMediaStreamController shared]
          startCaptureWithId:capId
                  sourceKind:source_kind
                   numericId:source_numeric_id
                    maxWidth:max_width
                   maxHeight:max_height
                         fps:fps
                     onFrame:on_frame
                   onStopped:on_stopped
                    outWidth:out_width
                   outHeight:out_height
                    outError:out_error];
    }
    if (out_error) {
      *out_error = wao_dm_strdup_nsstring(@"当前 macOS 版本不支持 ScreenCaptureKit（需要 macOS 12.3+）");
    }
    return -1;
  }
}

int wao_direct_media_stop_capture(const char *capture_id) {
  @autoreleasepool {
    if (@available(macOS 12.3, *)) {
      if ([SCShareableContent class] == Nil) return 1;
      NSString *capId = (capture_id && capture_id[0]) ? [NSString stringWithUTF8String:capture_id] : nil;
      return [[WaoDirectMediaStreamController shared] stopCaptureMatchingId:capId];
    }
    wao_dm_border_hide();
    return 1;
  }
}

void wao_direct_media_update_excluded_windows(void) {
  @autoreleasepool {
    if (@available(macOS 12.3, *)) {
      if ([SCShareableContent class] == Nil) return;
      [[WaoDirectMediaStreamController shared] updateExcludedWindowsAsync];
    }
  }
}

// ============================================================================
// 6. Hard Privacy Lifecycle Observer (Sleep / Screen Lock / Session Resign / Terminate)
// ============================================================================

@interface WaoDirectMediaLifecycleObserver : NSObject
@property(nonatomic, assign) WaoDirectMediaLifecycleCallback callback;
@property(nonatomic, strong) id sleepObserver;
@property(nonatomic, strong) id sessionResignObserver;
@property(nonatomic, strong) id screenLockObserver;
@property(nonatomic, strong) id terminateObserver;
@end

@implementation WaoDirectMediaLifecycleObserver

+ (instancetype)shared {
  static WaoDirectMediaLifecycleObserver *instance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    instance = [WaoDirectMediaLifecycleObserver new];
  });
  return instance;
}

- (void)handleHardStopWithCode:(int)code {
  // Immediately terminate any active SCStream, share border, and floating PiP natively without waiting on JS.
  wao_dm_pip_set_local_stream_active(0);
  wao_direct_media_stop_capture(NULL);
  wao_dm_border_hide();
  wao_dm_pip_close();
  wao_dm_set_app_activity_active(0);
  WaoDirectMediaLifecycleCallback cb = self.callback;
  if (cb) {
    cb(code);
  }
}

- (void)installWithCallback:(WaoDirectMediaLifecycleCallback)callback {
  self.callback = callback;
  if (self.sleepObserver || self.screenLockObserver) {
    return;
  }
  __weak typeof(self) weakSelf = self;
  NSNotificationCenter *wsCenter = NSWorkspace.sharedWorkspace.notificationCenter;
  self.sleepObserver = [wsCenter
      addObserverForName:NSWorkspaceWillSleepNotification
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification * _Nonnull note) {
                (void)note;
                [weakSelf handleHardStopWithCode:kWaoDirectMediaLifecycleSleep];
              }];
  self.sessionResignObserver = [wsCenter
      addObserverForName:NSWorkspaceSessionDidResignActiveNotification
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification * _Nonnull note) {
                (void)note;
                [weakSelf handleHardStopWithCode:kWaoDirectMediaLifecycleLock];
              }];
  self.screenLockObserver = [[NSDistributedNotificationCenter defaultCenter]
      addObserverForName:@"com.apple.screenIsLocked"
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification * _Nonnull note) {
                (void)note;
                [weakSelf handleHardStopWithCode:kWaoDirectMediaLifecycleLock];
              }];
  self.terminateObserver = [[NSNotificationCenter defaultCenter]
      addObserverForName:NSApplicationWillTerminateNotification
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification * _Nonnull note) {
                (void)note;
                [weakSelf handleHardStopWithCode:kWaoDirectMediaLifecycleTerminate];
              }];
}

@end

void wao_direct_media_install_lifecycle_observer(WaoDirectMediaLifecycleCallback callback) {
  @autoreleasepool {
    wao_dm_run_on_main_sync(^{
      [[WaoDirectMediaLifecycleObserver shared] installWithCallback:callback];
    });
  }
}
