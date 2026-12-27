#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static const void *kWaoNoteUndoBridgeKey = &kWaoNoteUndoBridgeKey;

static BOOL wao_note_responder_in_webview(NSResponder *responder, WKWebView *view) {
    if (!responder || !view) return NO;
    return responder == view || ([responder isKindOfClass:NSView.class] && [(NSView *)responder isDescendantOf:view]);
}

@interface WAONoteUndoBridge : NSObject <WKScriptMessageHandler>
@property(nonatomic) BOOL customUndoFocused;
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, strong) id keyMonitor;
- (void)resetFocus;
- (void)detach;
@end

@implementation WAONoteUndoBridge
- (void)resetFocus {
    self.customUndoFocused = NO;
}
- (void)detach {
    self.customUndoFocused = NO;
    if (_keyMonitor) {
        [NSEvent removeMonitor:_keyMonitor];
        _keyMonitor = nil;
    }
    WKWebView *view = _webView;
    _webView = nil;
    if (view) {
        [view.configuration.userContentController removeScriptMessageHandlerForName:@"waoCustomUndoFocus"];
        objc_setAssociatedObject(view, kWaoNoteUndoBridgeKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
}
- (void)dealloc {
    if (_keyMonitor) [NSEvent removeMonitor:_keyMonitor];
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller;
    if (!message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSNumber.class]) return;
    if ([message.name isEqualToString:@"waoCustomUndoFocus"]) {
        self.customUndoFocused = [message.body boolValue];
    }
}
@end

static WAONoteUndoBridge *wao_note_ensure_undo_bridge(WKWebView *editor) {
    if (!editor) return nil;
    WAONoteUndoBridge *existing = objc_getAssociatedObject(editor, kWaoNoteUndoBridgeKey);
    if (existing) return existing;
    WAONoteUndoBridge *bridge = [WAONoteUndoBridge new];
    bridge.webView = editor;
    [editor.configuration.userContentController addScriptMessageHandler:bridge name:@"waoCustomUndoFocus"];
    objc_setAssociatedObject(editor, kWaoNoteUndoBridgeKey, bridge, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    __weak WKWebView *weakEditor = editor;
    __weak WAONoteUndoBridge *weakBridge = bridge;
    bridge.keyMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        NSEventModifierFlags modifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                         NSEventModifierFlagOption | NSEventModifierFlagShift;
        NSEventModifierFlags flags = event.modifierFlags & modifiers;
        if ((flags & ~NSEventModifierFlagShift) != NSEventModifierFlagCommand) return event;
        WKWebView *view = weakEditor;
        WAONoteUndoBridge *strongBridge = weakBridge;
        NSWindow *window = view.window;
        if (!view || !strongBridge || !strongBridge.customUndoFocused || !window.isKeyWindow ||
            window.attachedSheet || event.window != window) {
            return event;
        }
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        if ([key isEqualToString:@"z"] && wao_note_responder_in_webview(window.firstResponder, view)) {
            [view keyDown:event];
            return nil;
        }
        return event;
    }];
    return bridge;
}

static void wao_note_reset_undo_focus(WKWebView *editor) {
    if (!editor) return;
    WAONoteUndoBridge *bridge = objc_getAssociatedObject(editor, kWaoNoteUndoBridgeKey);
    [bridge resetFocus];
}

static void wao_note_detach_undo_bridge(WKWebView *editor) {
    if (!editor) return;
    WAONoteUndoBridge *bridge = objc_getAssociatedObject(editor, kWaoNoteUndoBridgeKey);
    [bridge detach];
}

// The original Tauri window stays hidden. A nonactivating panel can take keyboard
// focus over another app's full-screen Space without activating the WAO workspace.
@interface WAONotePanel : NSPanel <NSWindowDelegate>
@property(nonatomic, strong) NSView *accessoryBar;
@property(nonatomic, strong) NSButton *openAll;
@property(nonatomic, strong) NSButton *pin;
@property(nonatomic, weak) WKWebView *editor;
@property(nonatomic) BOOL presenting;
- (void)present;
- (void)dismiss;
- (void)rememberFrame;
@end

static NSRect noteFrame(NSRect frame, NSRect screen) {
    if (NSIsEmptyRect(frame)) {
        frame = NSMakeRect(NSMidX(screen) - 300, NSMidY(screen) - 165, 600, 330);
    }
    frame.size.width = MIN(screen.size.width, MAX(360, frame.size.width));
    frame.size.height = MIN(screen.size.height, MAX(220, frame.size.height));
    frame.origin.x = MAX(NSMinX(screen), MIN(frame.origin.x, NSMaxX(screen) - frame.size.width));
    frame.origin.y = MAX(NSMinY(screen), MIN(frame.origin.y, NSMaxY(screen) - frame.size.height));
    return frame;
}

static NSString *frameKey(NSScreen *screen) {
    return [@"WAOQuickNoteFrame-" stringByAppendingString:[screen.deviceDescription[@"NSScreenNumber"] stringValue]];
}

// AppKit owns the title bar and outer frame. Keep a narrow grip inside the
// other three edges so WebKit's text cursor cannot obscure the resize target.
@interface WAONoteGrip : NSView
@property(nonatomic) NSInteger side; // -1 left, +1 right, 0 bottom only
@property(nonatomic) BOOL bottom;
@property(nonatomic) NSRect initialFrame;
@property(nonatomic) NSPoint initialPoint;
@end

@implementation WAONoteGrip
- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    // A pinned note can be visible while a different application has focus.
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingCursorUpdate | NSTrackingActiveAlways | NSTrackingInVisibleRect
        owner:self userInfo:nil]];
    return self;
}
- (NSCursor *)resizeCursor {
    if (!self.bottom) return NSCursor.resizeLeftRightCursor;
    if (!self.side) return NSCursor.resizeUpDownCursor;
    if (@available(macOS 15.0, *)) {
        return [NSCursor frameResizeCursorFromPosition:self.side < 0 ? NSCursorFrameResizePositionBottomLeft
                                                                    : NSCursorFrameResizePositionBottomRight
                                         inDirections:NSCursorFrameResizeDirectionsAll];
    }
    NSImage *icon = [NSImage imageWithSystemSymbolName:self.side < 0 ? @"arrow.up.right.and.arrow.down.left"
                                                                   : @"arrow.up.left.and.arrow.down.right"
                              accessibilityDescription:nil];
    if (!icon) return NSCursor.resizeUpDownCursor;
    return [[NSCursor alloc] initWithImage:icon hotSpot:NSMakePoint(icon.size.width / 2, icon.size.height / 2)];
}
- (void)cursorUpdate:(NSEvent *)event { [self.resizeCursor set]; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)mouseDown:(NSEvent *)event {
    self.initialFrame = self.window.frame;
    self.initialPoint = [self.window convertPointToScreen:event.locationInWindow];
    [self.resizeCursor set];
}
- (void)mouseDragged:(NSEvent *)event {
    NSPoint point = [self.window convertPointToScreen:event.locationInWindow];
    NSRect frame = self.initialFrame;
    if (self.side) {
        frame.size.width = MAX(self.window.minSize.width, frame.size.width + self.side * (point.x - self.initialPoint.x));
        if (self.side < 0) frame.origin.x = NSMaxX(self.initialFrame) - frame.size.width;
    }
    if (self.bottom) {
        frame.size.height = MAX(self.window.minSize.height, frame.size.height + self.initialPoint.y - point.y);
        frame.origin.y = NSMaxY(self.initialFrame) - frame.size.height;
    }
    [self.window setFrame:frame display:YES];
    [self.resizeCursor set];
}
- (void)mouseUp:(NSEvent *)event {
    [self.window invalidateCursorRectsForView:self];
    [(WAONotePanel *)self.window rememberFrame];
}
@end

static void addNoteGrips(NSView *content) {
    CGFloat width = NSWidth(content.bounds), height = NSHeight(content.bounds);
    for (NSInteger side = -1; side <= 1; side++) {
        WAONoteGrip *bottom = [[WAONoteGrip alloc] initWithFrame:
            NSMakeRect(side < 0 ? 0 : side > 0 ? width - 10 : 10, 0, side ? 10 : width - 20, side ? 10 : 5)];
        bottom.side = side;
        bottom.bottom = YES;
        bottom.autoresizingMask = NSViewMaxYMargin | (side < 0 ? NSViewMaxXMargin : side > 0 ? NSViewMinXMargin : NSViewWidthSizable);
        [content addSubview:bottom];
        if (!side) continue;
        WAONoteGrip *edge = [[WAONoteGrip alloc] initWithFrame:NSMakeRect(side < 0 ? 0 : width - 5, 10, 5, height - 10)];
        edge.side = side;
        edge.autoresizingMask = NSViewHeightSizable | (side < 0 ? NSViewMaxXMargin : NSViewMinXMargin);
        [content addSubview:edge];
    }
}

@implementation WAONotePanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }

- (instancetype)initWithEditor:(WKWebView *)editor {
    self = [super initWithContentRect:NSMakeRect(0, 0, 600, 300)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                  NSWindowStyleMaskResizable | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    if (!self) return nil;
    self.releasedWhenClosed = NO;
    self.hidesOnDeactivate = NO;
    self.floatingPanel = YES;
    self.level = NSFloatingWindowLevel;
    self.minSize = NSMakeSize(360, 220);
    NSWindowCollectionBehavior behavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
    if (@available(macOS 13.0, *)) behavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
    self.collectionBehavior = behavior;
    self.title = @"快速小记";
    self.delegate = self;
    self.editor = editor;
    [editor removeFromSuperview];
    editor.frame = self.contentView.bounds;
    editor.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [self.contentView addSubview:editor];
    addNoteGrips(self.contentView);
    self.openAll = [NSButton buttonWithTitle:@"全部小记" target:self action:@selector(openAllNotes:)];
    self.openAll.bordered = NO;
    self.openAll.image = [NSImage imageWithSystemSymbolName:@"arrow.up.right.square" accessibilityDescription:nil];
    self.openAll.imagePosition = NSImageLeading;
    self.openAll.alignment = NSTextAlignmentLeft;
    self.openAll.font = [NSFont systemFontOfSize:NSFont.smallSystemFontSize weight:NSFontWeightSemibold];
    self.openAll.contentTintColor = NSColor.secondaryLabelColor;
    self.openAll.toolTip = @"打开知识库小记页面，查看全部小记";
    self.openAll.accessibilityLabel = @"打开全部小记";
    self.openAll.translatesAutoresizingMaskIntoConstraints = NO;
    [self.openAll setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [self.openAll setContentHuggingPriority:NSLayoutPriorityDefaultHigh forOrientation:NSLayoutConstraintOrientationHorizontal];

    self.pin = [NSButton buttonWithTitle:@"" target:self action:@selector(togglePin:)];
    self.pin.bordered = NO;
    [self.pin setButtonType:NSButtonTypePushOnPushOff];
    self.pin.imagePosition = NSImageLeading;
    self.pin.alignment = NSTextAlignmentLeft;
    self.pin.font = [NSFont systemFontOfSize:NSFont.smallSystemFontSize weight:NSFontWeightSemibold];
    self.pin.translatesAutoresizingMaskIntoConstraints = NO;
    [self.pin setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [self.pin setContentHuggingPriority:NSLayoutPriorityDefaultHigh forOrientation:NSLayoutConstraintOrientationHorizontal];

    self.accessoryBar = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 160, 24)];
    [self.accessoryBar addSubview:self.openAll];
    [self.accessoryBar addSubview:self.pin];
    NSLayoutConstraint *leading = [self.openAll.leadingAnchor constraintEqualToAnchor:self.accessoryBar.leadingAnchor constant:4.0];
    leading.priority = NSLayoutPriorityDefaultHigh;
    [NSLayoutConstraint activateConstraints:@[
        [self.openAll.leadingAnchor constraintGreaterThanOrEqualToAnchor:self.accessoryBar.leadingAnchor constant:4.0],
        leading,
        [self.pin.leadingAnchor constraintEqualToAnchor:self.openAll.trailingAnchor constant:8.0],
        [self.pin.trailingAnchor constraintEqualToAnchor:self.accessoryBar.trailingAnchor constant:-8.0],
        [self.openAll.centerYAnchor constraintEqualToAnchor:self.accessoryBar.centerYAnchor],
        [self.pin.centerYAnchor constraintEqualToAnchor:self.accessoryBar.centerYAnchor],
        [self.openAll.heightAnchor constraintEqualToConstant:24.0],
        [self.pin.heightAnchor constraintEqualToConstant:24.0],
    ]];

    [self updatePinAppearance];
    NSTitlebarAccessoryViewController *accessory = [NSTitlebarAccessoryViewController new];
    accessory.layoutAttribute = NSLayoutAttributeRight;
    accessory.view = self.accessoryBar;
    [self addTitlebarAccessoryViewController:accessory];
    return self;
}

- (void)updateAccessoryLayout {
    if (!self.accessoryBar) return;
    CGFloat openAllWidth = ceil(self.openAll.intrinsicContentSize.width);
    CGFloat pinWidth = ceil(self.pin.intrinsicContentSize.width);
    [self.accessoryBar setFrameSize:NSMakeSize(openAllWidth + pinWidth + 20.0, 24.0)];
    [self.accessoryBar layoutSubtreeIfNeeded];
}

- (void)updatePinAppearance {
    BOOL pinned = self.pin.state == NSControlStateValueOn;
    self.pin.title = pinned ? @"已置顶" : @"置顶";
    self.pin.image = [NSImage imageWithSystemSymbolName:pinned ? @"pin.fill" : @"pin" accessibilityDescription:nil];
    self.pin.contentTintColor = pinned ? NSColor.systemBlueColor : NSColor.secondaryLabelColor;
    self.pin.toolTip = pinned ? @"取消置顶" : @"置顶，切换应用时保留小记";
    self.pin.accessibilityLabel = pinned ? @"已置顶，点击取消置顶" : @"置顶快速小记";
    [self updateAccessoryLayout];
}

- (void)openAllNotes:(NSButton *)sender {
    (void)sender;
    WKWebView *editor = self.editor;
    if (!editor) return;
    BOOL closeSelf = self.pin.state != NSControlStateValueOn;
    NSString *script = closeSelf
        ? @"window.dispatchEvent(new CustomEvent('wao-note-open-all', { detail: { closeSelf: true } }));void 0"
        : @"window.dispatchEvent(new CustomEvent('wao-note-open-all', { detail: { closeSelf: false } }));void 0";
    [editor evaluateJavaScript:script completionHandler:nil];
}

- (void)togglePin:(NSButton *)sender {
    [self updatePinAppearance];
    [self focusEditor];
}

- (void)focusEditor {
    [self makeFirstResponder:self.editor];
    [self.editor evaluateJavaScript:@"window.dispatchEvent(new Event('wao-note-focus'));void 0" completionHandler:nil];
}

- (void)present {
    if (!self.visible) {
        NSScreen *screen = NSScreen.mainScreen;
        for (NSScreen *candidate in NSScreen.screens) {
            if (NSPointInRect(NSEvent.mouseLocation, candidate.frame)) { screen = candidate; break; }
        }
        if (!screen) return;
        self.presenting = YES;
        NSString *saved = [NSUserDefaults.standardUserDefaults stringForKey:frameKey(screen)];
        [self setFrame:noteFrame(saved ? NSRectFromString(saved) : NSZeroRect, screen.visibleFrame) display:YES];
        self.presenting = NO;
    }
    [self makeKeyAndOrderFront:nil];
    [self focusEditor];
}

- (void)rememberFrame {
    if (!self.presenting && self.visible && self.screen)
        [NSUserDefaults.standardUserDefaults setObject:NSStringFromRect(self.frame) forKey:frameKey(self.screen)];
}
- (void)windowDidMove:(NSNotification *)notification { [self rememberFrame]; }
- (void)windowDidEndLiveResize:(NSNotification *)notification { [self rememberFrame]; }
- (void)dismiss {
    wao_note_reset_undo_focus(self.editor);
    [self rememberFrame];
    [self orderOut:nil];
    self.pin.state = NSControlStateValueOff;
    [self updatePinAppearance];
    [self.editor evaluateJavaScript:@"window.dispatchEvent(new Event('wao-note-hide'));void 0" completionHandler:nil];
}
- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if ((event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask) == NSEventModifierFlagCommand &&
        [event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"w"]) {
        [self dismiss];
        return YES;
    }
    return [super performKeyEquivalent:event];
}
- (BOOL)windowShouldClose:(NSWindow *)window { [self dismiss]; return NO; }
- (void)windowDidBecomeKey:(NSNotification *)notification {
    (void)notification;
    [self.editor evaluateJavaScript:@"window.dispatchEvent(new Event('wao-custom-undo-resync'));void 0"
                  completionHandler:nil];
}
- (void)windowDidResignKey:(NSNotification *)notification {
    (void)notification;
    wao_note_reset_undo_focus(self.editor);
    // Allow a file picker sheet to attach before deciding to dismiss.
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.visible && !self.keyWindow && !self.pin.state && !self.attachedSheet &&
            ![NSApp.keyWindow isKindOfClass:NSSavePanel.class]) [self dismiss];
    });
}
@end

void wao_note_panel(void *view, const char *action) {
    static WAONotePanel *panel;
    WKWebView *editor = (__bridge WKWebView *)view;
    if (!strcmp(action, "prepare")) {
        wao_note_ensure_undo_bridge(editor);
        return;
    }
    if (!strcmp(action, "reset")) {
        wao_note_reset_undo_focus(editor);
        return;
    }
    if (!strcmp(action, "dispose")) {
        wao_note_detach_undo_bridge(editor);
        if (panel.editor == editor) {
            [panel orderOut:nil];
            panel.contentView = nil;
            panel = nil;
        }
        return;
    }
    if (!strcmp(action, "ready")) {
        wao_note_ensure_undo_bridge(editor);
        if (panel.editor != editor) {
            if (panel.editor) {
                wao_note_detach_undo_bridge(panel.editor);
            }
            [panel orderOut:nil];
            panel = [[WAONotePanel alloc] initWithEditor:editor];
        }
        [panel present];
    } else if (panel.editor == editor) {
        if (!strcmp(action, "toggle")) {
            if (panel.visible && panel.isKeyWindow && panel.isOnActiveSpace && !panel.attachedSheet) {
                [panel dismiss];
            } else {
                [panel present];
            }
        } else if (!strcmp(action, "saved") && panel.pin.state) {
            if (panel.keyWindow) [panel focusEditor];
        } else {
            [panel dismiss];
        }
    }
}
