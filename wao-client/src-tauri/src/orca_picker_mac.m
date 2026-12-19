#import <ApplicationServices/ApplicationServices.h>
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface WAOOrcaPickerPanel : NSPanel <NSWindowDelegate>
@property(nonatomic, weak) WKWebView *picker;
@property(nonatomic) BOOL tipMode;
@property(nonatomic) uint64_t lastGeneration;
@property(nonatomic) NSUInteger presentRevision;
@property(nonatomic, strong) id tipLocalKeyMonitor;
@property(nonatomic, strong) id tipGlobalKeyMonitor;
- (void)presentPickerSync:(BOOL)sync generation:(uint64_t)generation;
- (void)presentTipWithWidth:(CGFloat)width
                     height:(CGFloat)height
                    tipKind:(NSString *)tipKind
                       sync:(BOOL)sync
                 generation:(uint64_t)generation;
- (void)dismiss;
- (void)focusPicker;
@end

static NSScreen *activeScreen(void) {
    NSScreen *screen = NSScreen.mainScreen;
    for (NSScreen *candidate in NSScreen.screens) {
        if (NSPointInRect(NSEvent.mouseLocation, candidate.frame)) {
            screen = candidate;
            break;
        }
    }
    return screen;
}

static NSRect pickerFrame(NSRect screen) {
    CGFloat width = MIN(screen.size.width - 32.0, 560.0);
    CGFloat height = MIN(screen.size.height - 64.0, 440.0);
    CGFloat x = NSMidX(screen) - width / 2.0;
    CGFloat y = NSMaxY(screen) - height - MAX(48.0, screen.size.height * 0.22);
    x = MAX(NSMinX(screen) + 16.0, MIN(x, NSMaxX(screen) - width - 16.0));
    y = MAX(NSMinY(screen) + 16.0, MIN(y, NSMaxY(screen) - height - 16.0));
    return NSMakeRect(round(x), round(y), round(width), round(height));
}

static NSRect tipFrame(NSRect screen, CGFloat desiredWidth, CGFloat desiredHeight) {
    CGFloat width = MIN(screen.size.width - 32.0, desiredWidth);
    CGFloat height = MIN(screen.size.height - 64.0, desiredHeight);
    CGFloat x = NSMidX(screen) - width / 2.0;
    CGFloat topOffset = MAX(48.0, MIN(140.0, screen.size.height * 0.14));
    CGFloat y = NSMaxY(screen) - height - topOffset;
    x = MAX(NSMinX(screen) + 16.0, MIN(x, NSMaxX(screen) - width - 16.0));
    y = MAX(NSMinY(screen) + 16.0, MIN(y, NSMaxY(screen) - height - 16.0));
    return NSMakeRect(round(x), round(y), round(width), round(height));
}

@implementation WAOOrcaPickerPanel
- (BOOL)canBecomeKeyWindow { return !self.tipMode; }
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
    container.layer.cornerRadius = 16.0;
    container.layer.masksToBounds = YES;

    [picker removeFromSuperview];
    picker.frame = container.bounds;
    picker.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [container addSubview:picker];
    return self;
}

- (void)dealloc {
    [self removeTipKeyMonitors];
}

- (void)removeTipKeyMonitors {
    if (self.tipLocalKeyMonitor) {
        [NSEvent removeMonitor:self.tipLocalKeyMonitor];
        self.tipLocalKeyMonitor = nil;
    }
    if (self.tipGlobalKeyMonitor) {
        [NSEvent removeMonitor:self.tipGlobalKeyMonitor];
        self.tipGlobalKeyMonitor = nil;
    }
}

- (void)installTipKeyMonitors {
    [self removeTipKeyMonitors];
    __weak typeof(self) weak = self;
    self.tipLocalKeyMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
        handler:^NSEvent *(NSEvent *event) {
            __strong typeof(weak) strong = weak;
            if (strong && strong.visible && strong.tipMode && event.keyCode == 53) {
                [strong dismiss];
            }
            return event;
        }];
    if (AXIsProcessTrusted()) {
        self.tipGlobalKeyMonitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskKeyDown
            handler:^(NSEvent *event) {
                __strong typeof(weak) strong = weak;
                if (strong && strong.visible && strong.tipMode && event.keyCode == 53) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        [strong dismiss];
                    });
                }
            }];
    }
}

- (void)focusPicker {
    [self makeFirstResponder:self.picker];
    [self.picker evaluateJavaScript:@"window.dispatchEvent(new Event('wao-orca-picker-focus'));void 0"
                  completionHandler:nil];
}

- (void)applyPickerPresentation {
    [self removeTipKeyMonitors];
    self.tipMode = NO;
    self.contentView.layer.cornerRadius = 16.0;
    NSScreen *screen = activeScreen();
    if (screen) {
        [self setFrame:pickerFrame(screen.visibleFrame) display:YES];
    }
    self.picker.frame = self.contentView.bounds;
    [self invalidateShadow];
    [self makeKeyAndOrderFront:nil];
    [self focusPicker];
}

- (void)applyTipPresentationWithWidth:(CGFloat)width height:(CGFloat)height {
    if (self.keyWindow) {
        [self orderOut:nil];
    }
    self.tipMode = YES;
    self.contentView.layer.cornerRadius = round(height / 2.0);
    NSScreen *screen = activeScreen();
    if (screen) {
        [self setFrame:tipFrame(screen.visibleFrame, width, height) display:YES];
    }
    self.picker.frame = self.contentView.bounds;
    [self invalidateShadow];
    [self orderFrontRegardless];
    [self installTipKeyMonitors];
}

- (void)presentPickerSync:(BOOL)sync generation:(uint64_t)generation {
    if (generation > 0 && generation < self.lastGeneration) return;
    self.lastGeneration = MAX(self.lastGeneration, generation);
    NSUInteger rev = ++self.presentRevision;
    if (!sync || !self.picker) {
        [self applyPickerPresentation];
        return;
    }
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('wao-orca-picker-mode',{detail:{mode:'picker',generation:%llu}}));void 0",
        (unsigned long long)generation];
    __weak typeof(self) weak = self;
    [self.picker evaluateJavaScript:script completionHandler:^(id _Nullable __unused result, NSError * _Nullable __unused error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            __strong typeof(weak) strong = weak;
            if (!strong || strong.presentRevision != rev) return;
            [strong applyPickerPresentation];
        });
    }];
}

- (void)presentTipWithWidth:(CGFloat)width
                     height:(CGFloat)height
                    tipKind:(NSString *)tipKind
                       sync:(BOOL)sync
                 generation:(uint64_t)generation {
    if (generation > 0 && generation < self.lastGeneration) return;
    self.lastGeneration = MAX(self.lastGeneration, generation);
    NSUInteger rev = ++self.presentRevision;
    if (!sync || !self.picker) {
        [self applyTipPresentationWithWidth:width height:height];
        return;
    }
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('wao-orca-picker-mode',{detail:{mode:'tip',tipKind:'%@',generation:%llu}}));void 0",
        tipKind, (unsigned long long)generation];
    __weak typeof(self) weak = self;
    [self.picker evaluateJavaScript:script completionHandler:^(id _Nullable __unused result, NSError * _Nullable __unused error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            __strong typeof(weak) strong = weak;
            if (!strong || strong.presentRevision != rev) return;
            [strong applyTipPresentationWithWidth:width height:height];
        });
    }];
}

- (void)dismiss {
    self.presentRevision++;
    [self removeTipKeyMonitors];
    [self orderOut:nil];
}

- (void)sendEvent:(NSEvent *)event {
    if (self.tipMode && event.type == NSEventTypeLeftMouseDown) {
        [self dismiss];
        return;
    }
    [super sendEvent:event];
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
        if (self.visible && !self.tipMode && !self.keyWindow) [self dismiss];
    });
}
@end

void wao_orca_picker_panel(void *view, const char *action, uint64_t generation) {
    static WAOOrcaPickerPanel *panel;
    WKWebView *picker = (__bridge WKWebView *)view;
    BOOL isReadyPicker = !strcmp(action, "ready-picker");
    BOOL isReadyTipEmpty = !strcmp(action, "ready-tip-empty");
    BOOL isReadyTipOffline = !strcmp(action, "ready-tip-offline");
    BOOL isReadyHidden = !strcmp(action, "ready-hidden");
    BOOL isShowPicker = !strcmp(action, "show-picker");
    BOOL isShowTipEmpty = !strcmp(action, "show-tip-empty");
    BOOL isShowTipOffline = !strcmp(action, "show-tip-offline");

    if (isReadyPicker || isReadyTipEmpty || isReadyTipOffline || isReadyHidden ||
        isShowPicker || isShowTipEmpty || isShowTipOffline) {
        if (panel.picker != picker) {
            [panel dismiss];
            panel = [[WAOOrcaPickerPanel alloc] initWithPicker:picker];
        }
        if (isReadyHidden) {
            panel.lastGeneration = MAX(panel.lastGeneration, generation);
            [panel dismiss];
        } else if (isReadyPicker) {
            [panel presentPickerSync:NO generation:generation];
        } else if (isShowPicker) {
            [panel presentPickerSync:YES generation:generation];
        } else if (isReadyTipEmpty) {
            [panel presentTipWithWidth:320.0 height:52.0 tipKind:@"empty" sync:NO generation:generation];
        } else if (isShowTipEmpty) {
            [panel presentTipWithWidth:320.0 height:52.0 tipKind:@"empty" sync:YES generation:generation];
        } else if (isReadyTipOffline) {
            [panel presentTipWithWidth:280.0 height:52.0 tipKind:@"offline" sync:NO generation:generation];
        } else if (isShowTipOffline) {
            [panel presentTipWithWidth:280.0 height:52.0 tipKind:@"offline" sync:YES generation:generation];
        }
    } else if (panel.picker == picker) {
        if (!strcmp(action, "dispose")) {
            [panel dismiss];
            panel.contentView = nil;
            panel = nil;
        } else if (!strcmp(action, "hide")) {
            if (generation > 0 && generation < panel.lastGeneration) return;
            panel.lastGeneration = MAX(panel.lastGeneration, generation);
            [panel dismiss];
        }
    }
}
