#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

extern void wao_remember_window_return_app(void *ptr);
extern void wao_hide_window_and_restore_focus(void *ptr, int is_main, int has_other_visible_windows);

static const void *kWaoEditorFocusBridgeKey = &kWaoEditorFocusBridgeKey;

static BOOL wao_responder_in_webview(NSResponder *responder, WKWebView *view) {
    if (!responder || !view) return NO;
    return responder == view || ([responder isKindOfClass:NSView.class] && [(NSView *)responder isDescendantOf:view]);
}

// AppKit resolves the Edit menu before the WebView can handle these shortcuts.
// Keep its native text actions for standard inputs/textareas, and forward
// Cmd+Z / Cmd+Shift+Z (and Cmd+A for Excalidraw) to custom-undo editors.
@interface WaoEditorFocusBridge : NSObject <WKScriptMessageHandler>
@property(nonatomic) BOOL drawingFocused;
@property(nonatomic) BOOL customUndoFocused;
@property(nonatomic) BOOL handleCloseTab;
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, strong) id monitor;
@property(nonatomic, strong) id resignKeyObserver;
@property(nonatomic, strong) id becomeKeyObserver;
- (void)resetCustomUndoFocus;
@end

@implementation WaoEditorFocusBridge
- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
    if (_resignKeyObserver) [NSNotificationCenter.defaultCenter removeObserver:_resignKeyObserver];
    if (_becomeKeyObserver) [NSNotificationCenter.defaultCenter removeObserver:_becomeKeyObserver];
}
- (void)resetCustomUndoFocus {
    self.customUndoFocused = NO;
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller;
    if (!message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSNumber.class]) return;
    BOOL value = [message.body boolValue];
    if ([message.name isEqualToString:@"waoDrawingFocus"]) {
        self.drawingFocused = value;
    } else if ([message.name isEqualToString:@"waoCustomUndoFocus"]) {
        self.customUndoFocused = value;
    }
}
@end

static void wao_install_editor_shortcuts(WKWebView *view, BOOL handleCloseTab) {
    if (!view) return;
    WaoEditorFocusBridge *existing = objc_getAssociatedObject(view, kWaoEditorFocusBridgeKey);
    if (existing) {
        if (handleCloseTab) existing.handleCloseTab = YES;
        return;
    }
    WaoEditorFocusBridge *bridge = [WaoEditorFocusBridge new];
    bridge.webView = view;
    bridge.handleCloseTab = handleCloseTab;
    WKUserContentController *controller = view.configuration.userContentController;
    [controller addScriptMessageHandler:bridge name:@"waoDrawingFocus"];
    [controller addScriptMessageHandler:bridge name:@"waoCustomUndoFocus"];
    objc_setAssociatedObject(view, kWaoEditorFocusBridgeKey, bridge, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

    __weak WKWebView *workspace = view;
    __weak WaoEditorFocusBridge *focus = bridge;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    bridge.resignKeyObserver = [center addObserverForName:NSWindowDidResignKeyNotification
                                                   object:nil
                                                    queue:NSOperationQueue.mainQueue
                                               usingBlock:^(NSNotification *note) {
        WKWebView *strongView = workspace;
        WaoEditorFocusBridge *strongFocus = focus;
        if (!strongView || !strongFocus || note.object != strongView.window) return;
        [strongFocus resetCustomUndoFocus];
    }];
    bridge.becomeKeyObserver = [center addObserverForName:NSWindowDidBecomeKeyNotification
                                                   object:nil
                                                    queue:NSOperationQueue.mainQueue
                                               usingBlock:^(NSNotification *note) {
        WKWebView *strongView = workspace;
        if (!strongView || note.object != strongView.window) return;
        [strongView evaluateJavaScript:@"window.dispatchEvent(new Event('wao-custom-undo-resync'));void 0"
                     completionHandler:nil];
    }];
    bridge.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        NSEventModifierFlags modifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                         NSEventModifierFlagOption | NSEventModifierFlagShift;
        NSEventModifierFlags flags = event.modifierFlags & modifiers;
        if ((flags & ~NSEventModifierFlagShift) != NSEventModifierFlagCommand) return event;

        WKWebView *strongView = workspace;
        WaoEditorFocusBridge *strongFocus = focus;
        NSWindow *window = strongView.window;
        if (!strongView || !strongFocus || !window.isKeyWindow || window.attachedSheet || event.window != window) return event;
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        if (wao_responder_in_webview(window.firstResponder, strongView)) {
            if ((strongFocus.drawingFocused || strongFocus.customUndoFocused) && [key isEqualToString:@"z"]) {
                [strongView keyDown:event];
                return nil;
            }
            if (strongFocus.drawingFocused && flags == NSEventModifierFlagCommand && [key isEqualToString:@"a"]) {
                [strongView keyDown:event];
                return nil;
            }
        }
        if (!strongFocus.handleCloseTab || flags != NSEventModifierFlagCommand || ![key isEqualToString:@"w"]) return event;
        if (!event.isARepeat) {
            [strongView evaluateJavaScript:@"window.dispatchEvent(new Event('wao-close-active-tab', {cancelable:true}))"
                         completionHandler:^(id unhandled, NSError *error) {
                if (!error && [unhandled boolValue] && window.isKeyWindow && !window.attachedSheet) {
                    [window performClose:nil];
                }
            }];
        }
        return nil;
    }];
}

// Only the main workspace and module windows have tab close handling. Leave sheets and other windows to AppKit.
void wao_install_close_tab(void *ptr) {
    if (!ptr) return;
    wao_install_editor_shortcuts((__bridge WKWebView *)ptr, YES);
}

void wao_install_custom_undo(void *ptr) {
    if (!ptr) return;
    wao_install_editor_shortcuts((__bridge WKWebView *)ptr, NO);
}

void wao_reset_custom_undo_focus(void *ptr) {
    if (!ptr) return;
    WKWebView *view = (__bridge WKWebView *)ptr;
    WaoEditorFocusBridge *bridge = objc_getAssociatedObject(view, kWaoEditorFocusBridgeKey);
    [bridge resetCustomUndoFocus];
}

static const void *kWaoDrawingFrameObserverKey = &kWaoDrawingFrameObserverKey;

@interface WaoDrawingFrameObserver : NSObject
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) BOOL positioning;
@property(nonatomic, strong) id moveObserver;
@property(nonatomic, strong) id resizeObserver;
@end

@implementation WaoDrawingFrameObserver
- (void)dealloc {
    if (_moveObserver) [NSNotificationCenter.defaultCenter removeObserver:_moveObserver];
    if (_resizeObserver) [NSNotificationCenter.defaultCenter removeObserver:_resizeObserver];
}
@end

static NSScreen *wao_cursor_screen(void) {
    NSPoint cursor = NSEvent.mouseLocation;
    for (NSScreen *screen in NSScreen.screens) {
        if (NSPointInRect(cursor, screen.frame)) return screen;
    }
    return NSScreen.mainScreen ?: NSScreen.screens.firstObject;
}

static NSString *wao_drawing_frame_key(NSScreen *screen) {
    NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
    return [@"WAODrawingWindowFrame-" stringByAppendingString:(number ? number.stringValue : @"main")];
}

static NSRect wao_clamped_drawing_frame(NSRect frame, NSRect area, NSSize fallbackSize) {
    if (NSIsEmptyRect(frame)) {
        CGFloat width = MIN(fallbackSize.width > 0.0 ? fallbackSize.width : 1180.0, area.size.width);
        CGFloat height = MIN(fallbackSize.height > 0.0 ? fallbackSize.height : 780.0, area.size.height);
        return NSMakeRect(NSMidX(area) - width / 2.0, NSMidY(area) - height / 2.0, width, height);
    }
    frame.size.width = MIN(area.size.width, MAX(480.0, frame.size.width));
    frame.size.height = MIN(area.size.height, MAX(400.0, frame.size.height));
    frame.origin.x = MAX(NSMinX(area), MIN(frame.origin.x, NSMaxX(area) - frame.size.width));
    frame.origin.y = MAX(NSMinY(area), MIN(frame.origin.y, NSMaxY(area) - frame.size.height));
    return frame;
}

static void wao_remember_drawing_frame(NSWindow *window) {
    if (!window || !window.visible || window.miniaturized || !window.screen) return;
    [NSUserDefaults.standardUserDefaults setObject:NSStringFromRect(window.frame)
                                            forKey:wao_drawing_frame_key(window.screen)];
}

static void wao_position_drawing_window(WKWebView *view, NSWindow *window, BOOL display) {
    NSScreen *screen = wao_cursor_screen();
    if (!screen) return;
    NSString *saved = [NSUserDefaults.standardUserDefaults stringForKey:wao_drawing_frame_key(screen)];
    NSRect parsed = saved ? NSRectFromString(saved) : NSZeroRect;
    NSRect target = wao_clamped_drawing_frame(parsed, screen.visibleFrame, window.frame.size);
    WaoDrawingFrameObserver *observer = objc_getAssociatedObject(view, kWaoDrawingFrameObserverKey);
    observer.positioning = YES;
    [window setFrame:target display:display];
    observer.positioning = NO;
}

// Use AppKit points throughout, including displays to the left of the primary
// screen and displays with a different backing scale.
void wao_prepare_drawing_window(void *ptr) {
    wao_install_close_tab(ptr);
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSWindow *window = view.window;
    if (!window) return;
    window.collectionBehavior =
        (window.collectionBehavior & ~NSWindowCollectionBehaviorCanJoinAllSpaces) |
        NSWindowCollectionBehaviorMoveToActiveSpace;
    WaoDrawingFrameObserver *observer = [WaoDrawingFrameObserver new];
    observer.window = window;
    __weak WaoDrawingFrameObserver *weakObserver = observer;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    observer.moveObserver = [center addObserverForName:NSWindowDidMoveNotification
                                                object:window
                                                 queue:NSOperationQueue.mainQueue
                                            usingBlock:^(__unused NSNotification *note) {
        WaoDrawingFrameObserver *strong = weakObserver;
        if (!strong || strong.positioning) return;
        wao_remember_drawing_frame(strong.window);
    }];
    observer.resizeObserver = [center addObserverForName:NSWindowDidEndLiveResizeNotification
                                                  object:window
                                                   queue:NSOperationQueue.mainQueue
                                              usingBlock:^(__unused NSNotification *note) {
        WaoDrawingFrameObserver *strong = weakObserver;
        if (!strong || strong.positioning) return;
        wao_remember_drawing_frame(strong.window);
    }];
    objc_setAssociatedObject(view, kWaoDrawingFrameObserverKey, observer, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    wao_position_drawing_window(view, window, NO);
}

void wao_present_drawing_window(void *ptr) {
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSWindow *window = view.window;
    if (!window) return;
    wao_remember_window_return_app(ptr);
    window.collectionBehavior =
        (window.collectionBehavior & ~NSWindowCollectionBehaviorCanJoinAllSpaces) |
        NSWindowCollectionBehaviorMoveToActiveSpace;
    BOOL needsReposition = !window.visible || window.miniaturized || !window.isOnActiveSpace;
    if (window.miniaturized) [window deminiaturize:nil];
    if (needsReposition) wao_position_drawing_window(view, window, YES);
    // Activate only this window without NSApplicationActivateAllWindows so a
    // hidden or background main workspace window is never raised alongside it.
    [window makeKeyAndOrderFront:nil];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [[NSRunningApplication currentApplication]
        activateWithOptions:NSApplicationActivateIgnoringOtherApps];
#pragma clang diagnostic pop
    [window makeKeyAndOrderFront:nil];
    [window makeFirstResponder:view];
}

void wao_hide_drawing_window(void *ptr, int has_other_visible_windows) {
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSWindow *window = view.window;
    if (!window) return;
    wao_reset_custom_undo_focus(ptr);
    wao_remember_drawing_frame(window);
    wao_hide_window_and_restore_focus(ptr, 0, has_other_visible_windows);
}

void wao_set_drawing_window_floating(void *ptr, int floating) {
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSWindow *window = view.window;
    if (!window) return;
    window.level = floating ? NSFloatingWindowLevel : NSNormalWindowLevel;
}

static const void *kWaoFloatingFrameObserverKey = &kWaoFloatingFrameObserverKey;

@interface WaoFloatingFrameObserver : NSObject
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, copy) NSString *moduleKey;
@property(nonatomic) BOOL positioning;
@property(nonatomic, strong) id moveObserver;
@property(nonatomic, strong) id resizeObserver;
@end

@implementation WaoFloatingFrameObserver
- (void)dealloc {
    if (_moveObserver) [NSNotificationCenter.defaultCenter removeObserver:_moveObserver];
    if (_resizeObserver) [NSNotificationCenter.defaultCenter removeObserver:_resizeObserver];
}
@end

static NSString *wao_floating_frame_key(NSString *moduleKey, NSScreen *screen) {
    NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
    NSString *mod = moduleKey.length > 0 ? moduleKey : @"module";
    return [NSString stringWithFormat:@"WAOFloatingWindowFrame-%@-%@", mod, number ? number.stringValue : @"main"];
}

static void wao_remember_floating_frame(NSWindow *window, NSString *moduleKey) {
    if (!window || !window.visible || window.miniaturized || !window.screen) return;
    [NSUserDefaults.standardUserDefaults setObject:NSStringFromRect(window.frame)
                                            forKey:wao_floating_frame_key(moduleKey, window.screen)];
}

static void wao_position_floating_window(WKWebView *view, NSWindow *window, NSString *moduleKey, BOOL display) {
    NSScreen *screen = wao_cursor_screen();
    if (!screen) return;
    NSString *saved = [NSUserDefaults.standardUserDefaults stringForKey:wao_floating_frame_key(moduleKey, screen)];
    NSRect parsed = saved ? NSRectFromString(saved) : NSZeroRect;
    NSRect target = wao_clamped_drawing_frame(parsed, screen.visibleFrame, window.frame.size);
    WaoFloatingFrameObserver *observer = objc_getAssociatedObject(view, kWaoFloatingFrameObserverKey);
    observer.positioning = YES;
    [window setFrame:target display:display];
    observer.positioning = NO;
}

void wao_prepare_floating_window(void *ptr, const char *key, int floating) {
    wao_install_close_tab(ptr);
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSWindow *window = view.window;
    if (!window) return;
    NSString *moduleKey = key ? [NSString stringWithUTF8String:key] : @"module";
    window.level = floating ? NSFloatingWindowLevel : NSNormalWindowLevel;
    window.collectionBehavior =
        (window.collectionBehavior & ~NSWindowCollectionBehaviorCanJoinAllSpaces) |
        NSWindowCollectionBehaviorMoveToActiveSpace;
    WaoFloatingFrameObserver *observer = [WaoFloatingFrameObserver new];
    observer.window = window;
    observer.moduleKey = moduleKey;
    __weak WaoFloatingFrameObserver *weakObserver = observer;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    observer.moveObserver = [center addObserverForName:NSWindowDidMoveNotification
                                                object:window
                                                 queue:NSOperationQueue.mainQueue
                                            usingBlock:^(__unused NSNotification *note) {
        WaoFloatingFrameObserver *strong = weakObserver;
        if (!strong || strong.positioning) return;
        wao_remember_floating_frame(strong.window, strong.moduleKey);
    }];
    observer.resizeObserver = [center addObserverForName:NSWindowDidEndLiveResizeNotification
                                                  object:window
                                                   queue:NSOperationQueue.mainQueue
                                              usingBlock:^(__unused NSNotification *note) {
        WaoFloatingFrameObserver *strong = weakObserver;
        if (!strong || strong.positioning) return;
        wao_remember_floating_frame(strong.window, strong.moduleKey);
    }];
    objc_setAssociatedObject(view, kWaoFloatingFrameObserverKey, observer, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    wao_position_floating_window(view, window, moduleKey, NO);
}

void wao_present_floating_window(void *ptr, const char *key, int floating) {
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSWindow *window = view.window;
    if (!window) return;
    wao_remember_window_return_app(ptr);
    NSString *moduleKey = key ? [NSString stringWithUTF8String:key] : @"module";
    window.level = floating ? NSFloatingWindowLevel : NSNormalWindowLevel;
    window.collectionBehavior =
        (window.collectionBehavior & ~NSWindowCollectionBehaviorCanJoinAllSpaces) |
        NSWindowCollectionBehaviorMoveToActiveSpace;
    BOOL needsReposition = !window.visible || window.miniaturized || !window.isOnActiveSpace;
    if (window.miniaturized) [window deminiaturize:nil];
    if (needsReposition) wao_position_floating_window(view, window, moduleKey, YES);
    [window makeKeyAndOrderFront:nil];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [[NSRunningApplication currentApplication]
        activateWithOptions:NSApplicationActivateIgnoringOtherApps];
#pragma clang diagnostic pop
    [window makeKeyAndOrderFront:nil];
    [window makeFirstResponder:view];
}

void wao_hide_floating_window(void *ptr, const char *key, int has_other_visible_windows) {
    WKWebView *view = (__bridge WKWebView *)ptr;
    NSWindow *window = view.window;
    if (!window) return;
    wao_reset_custom_undo_focus(ptr);
    NSString *moduleKey = key ? [NSString stringWithUTF8String:key] : @"module";
    wao_remember_floating_frame(window, moduleKey);
    wao_hide_window_and_restore_focus(ptr, 0, has_other_visible_windows);
}
