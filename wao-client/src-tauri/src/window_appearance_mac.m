#import <AppKit/AppKit.h>

void wao_set_window_appearance(void *ptr, int dark, double r, double g, double b, int has_bg) {
    if (!ptr) {
        return;
    }
    NSView *view = (__bridge NSView *)ptr;
    NSWindow *window = view.window;
    if (!window) {
        return;
    }
    if (dark > 0) {
        window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    } else if (dark == 0) {
        window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    } else {
        window.appearance = nil;
    }
    if (has_bg) {
        window.backgroundColor = [NSColor colorWithSRGBRed:r green:g blue:b alpha:1.0];
    }
}
