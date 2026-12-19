#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface WAOOrcaPickerPanel : NSPanel <NSWindowDelegate>
@property(nonatomic, weak) WKWebView *picker;
- (void)present;
- (void)dismiss;
- (void)focusPicker;
@end

static NSRect pickerFrame(NSRect screen) {
    CGFloat width = MIN(screen.size.width - 32.0, 560.0);
    CGFloat height = MIN(screen.size.height - 64.0, 440.0);
    CGFloat x = NSMidX(screen) - width / 2.0;
    CGFloat y = NSMaxY(screen) - height - MAX(48.0, screen.size.height * 0.22);
    x = MAX(NSMinX(screen) + 16.0, MIN(x, NSMaxX(screen) - width - 16.0));
    y = MAX(NSMinY(screen) + 16.0, MIN(y, NSMaxY(screen) - height - 16.0));
    return NSMakeRect(round(x), round(y), round(width), round(height));
}

@implementation WAOOrcaPickerPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }

- (instancetype)initWithPicker:(WKWebView *)picker {
    self = [super initWithContentRect:NSMakeRect(0, 0, 560, 440)
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    if (!self) return nil;
    self.releasedWhenClosed = NO;
    self.hidesOnDeactivate = NO;
    self.floatingPanel = YES;
    self.level = NSFloatingWindowLevel;
    self.opaque = NO;
    self.backgroundColor = NSColor.clearColor;
    self.hasShadow = YES;
    NSWindowCollectionBehavior behavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
    if (@available(macOS 13.0, *)) behavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
    self.collectionBehavior = behavior;
    self.delegate = self;
    self.picker = picker;

    NSView *container = self.contentView;
    container.wantsLayer = YES;
    container.layer.cornerRadius = 14.0;
    container.layer.masksToBounds = YES;

    [picker removeFromSuperview];
    picker.frame = container.bounds;
    picker.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [container addSubview:picker];
    return self;
}

- (void)focusPicker {
    [self makeFirstResponder:self.picker];
    [self.picker evaluateJavaScript:@"window.dispatchEvent(new Event('wao-orca-picker-focus'));void 0"
                  completionHandler:nil];
}

- (void)present {
    NSScreen *screen = NSScreen.mainScreen;
    for (NSScreen *candidate in NSScreen.screens) {
        if (NSPointInRect(NSEvent.mouseLocation, candidate.frame)) {
            screen = candidate;
            break;
        }
    }
    if (screen) {
        [self setFrame:pickerFrame(screen.visibleFrame) display:YES];
    }
    [self makeKeyAndOrderFront:nil];
    [self focusPicker];
}

- (void)dismiss {
    [self orderOut:nil];
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if (event.keyCode == 53) {
        [self dismiss];
        return YES;
    }
    if ((event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask) == NSEventModifierFlagCommand &&
        [event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"w"]) {
        [self dismiss];
        return YES;
    }
    return [super performKeyEquivalent:event];
}

- (BOOL)windowShouldClose:(NSWindow *)window {
    [self dismiss];
    return NO;
}

- (void)windowDidResignKey:(NSNotification *)notification {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.visible && !self.keyWindow) [self dismiss];
    });
}
@end

void wao_orca_picker_panel(void *view, const char *action) {
    static WAOOrcaPickerPanel *panel;
    WKWebView *picker = (__bridge WKWebView *)view;
    if (!strcmp(action, "ready")) {
        if (panel.picker != picker) {
            [panel orderOut:nil];
            panel = [[WAOOrcaPickerPanel alloc] initWithPicker:picker];
        }
        [panel present];
    } else if (panel.picker == picker) {
        if (!strcmp(action, "show")) {
            [panel present];
        } else if (!strcmp(action, "dispose")) {
            [panel orderOut:nil];
            panel.contentView = nil;
            panel = nil;
        } else {
            [panel dismiss];
        }
    }
}
