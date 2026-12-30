#import "app_icon_mac.h"

#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>

static const size_t kWaoAppIconMaxPngBytes = 2u * 1024u * 1024u;

static int wao_apply_icon_on_main_thread(NSData *data) {
    NSImage *img = [[NSImage alloc] initWithData:data];
    if (img == nil) {
        return 0;
    }
    NSSize size = img.size;
    if (size.width <= 0.0 || size.height <= 0.0 || img.representations.count == 0) {
        return 0;
    }
    NSApplication *app = [NSApplication sharedApplication];
    if (app == nil) {
        return 0;
    }
    [app setApplicationIconImage:img];
    return 1;
}

int wao_set_application_icon_png(const uint8_t *bytes, size_t len) {
    if (bytes == NULL || len == 0 || len > kWaoAppIconMaxPngBytes) {
        return 0;
    }
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:bytes length:len];
        if (data == nil || data.length != len) {
            return 0;
        }
        if ([NSThread isMainThread]) {
            return wao_apply_icon_on_main_thread(data);
        }
        __block int result = 0;
        dispatch_sync(dispatch_get_main_queue(), ^{
            result = wao_apply_icon_on_main_thread(data);
        });
        return result;
    }
}

void wao_reset_application_icon(void) {
    @autoreleasepool {
        if ([NSThread isMainThread]) {
            [[NSApplication sharedApplication] setApplicationIconImage:nil];
            return;
        }
        dispatch_sync(dispatch_get_main_queue(), ^{
            [[NSApplication sharedApplication] setApplicationIconImage:nil];
        });
    }
}
