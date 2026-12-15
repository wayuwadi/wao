#import <WebKit/WebKit.h>

// AppKit resolves the Edit menu before the WebView can handle these shortcuts.
// Keep its native text actions everywhere outside the focused drawing editor.
@interface WaoDrawingFocus : NSObject <WKScriptMessageHandler>
@property(nonatomic) BOOL focused;
@property(nonatomic, strong) id monitor;
@end

@implementation WaoDrawingFocus
- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (message.frameInfo.isMainFrame && [message.body isKindOfClass:NSNumber.class]) {
        self.focused = [message.body boolValue];
    }
}
@end

// Only the main workspace has tabs. Leave sheets and other windows to AppKit.
void wao_install_close_tab(void *ptr) {
    __weak WKWebView *workspace = (__bridge WKWebView *)ptr;
    WaoDrawingFocus *drawing = [WaoDrawingFocus new];
    [workspace.configuration.userContentController addScriptMessageHandler:drawing name:@"waoDrawingFocus"];
    __weak WaoDrawingFocus *focus = drawing;
    drawing.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        NSEventModifierFlags modifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                         NSEventModifierFlagOption | NSEventModifierFlagShift;
        NSEventModifierFlags flags = event.modifierFlags & modifiers;
        if ((flags & ~NSEventModifierFlagShift) != NSEventModifierFlagCommand) return event;

        WKWebView *view = workspace;
        NSWindow *window = view.window;
        if (!window.isKeyWindow || window.attachedSheet || event.window != window) return event;
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        if (focus.focused && window.firstResponder == view && ([key isEqualToString:@"z"] ||
            ([key isEqualToString:@"a"] && flags == NSEventModifierFlagCommand))) {
            [view keyDown:event];
            return nil;
        }
        if (flags != NSEventModifierFlagCommand || ![key isEqualToString:@"w"]) return event;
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

// Use AppKit points throughout, including displays to the left of the primary
// screen and displays with a different backing scale.
void wao_prepare_drawing_window(void *ptr) {
    wao_install_close_tab(ptr);
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSPoint cursor = NSEvent.mouseLocation;
    for (NSScreen *screen in NSScreen.screens) {
        if (!NSPointInRect(cursor, screen.frame)) continue;
        NSRect area = screen.visibleFrame;
        NSRect frame = view.window.frame;
        frame.size.width = MIN(frame.size.width, area.size.width);
        frame.size.height = MIN(frame.size.height, area.size.height);
        frame.origin.x = NSMidX(area) - frame.size.width / 2;
        frame.origin.y = NSMidY(area) - frame.size.height / 2;
        [view.window setFrame:frame display:NO];
        break;
    }
}
