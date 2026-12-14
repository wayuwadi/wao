#import <WebKit/WebKit.h>

// AppKit handles the Close Window menu shortcut before WKWebView gets keydown.
// Only the main workspace has tabs. Leave sheets and other windows to AppKit.
void wao_install_close_tab(void *ptr) {
    __weak WKWebView *workspace = (__bridge WKWebView *)ptr;
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        NSEventModifierFlags modifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                         NSEventModifierFlagOption | NSEventModifierFlagShift;
        if ((event.modifierFlags & modifiers) != NSEventModifierFlagCommand ||
            ![event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"w"]) return event;

        WKWebView *view = workspace;
        NSWindow *window = view.window;
        if (!window.isKeyWindow || window.attachedSheet || event.window != window) return event;
        if (!event.isARepeat) {
            [view evaluateJavaScript:@"window.dispatchEvent(new Event('wao-close-active-tab', {cancelable:true}))"
                   completionHandler:^(id unhandled, NSError *error) {
                if (!error && [unhandled boolValue] && window.isKeyWindow && !window.attachedSheet) {
                    [window performClose:nil];
                }
            }];
        }
        return nil;
    }];
}
