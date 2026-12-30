#import <AppKit/AppKit.h>
#import <objc/runtime.h>

typedef void (*WaoFullscreenChangedCallback)(int fullscreen);
static WaoFullscreenChangedCallback gWaoFullscreenChangedCallback = NULL;

void wao_set_fullscreen_changed_callback(WaoFullscreenChangedCallback callback) {
    gWaoFullscreenChangedCallback = callback;
}

@interface WaoFullscreenLayout : NSObject
@property(nonatomic, strong) NSLayoutConstraint *top;
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, assign) BOOL immersive;
@property(nonatomic, assign) BOOL pendingExit;
@property(nonatomic, assign) uint64_t pendingExitGen;
@property(nonatomic, strong, nullable) NSColor *savedBackgroundColor;
@property(nonatomic, assign) BOOL hasSavedBackgroundColor;
@end

@implementation WaoFullscreenLayout
- (void)dealloc {
    [[NSNotificationCenter defaultCenter] removeObserver:self];
}

- (void)updateForWindow:(NSWindow *)window {
    if (!window) {
        return;
    }
    if (self.immersive) {
        self.top.constant = 0;
        if (!self.hasSavedBackgroundColor) {
            self.savedBackgroundColor = window.backgroundColor;
            self.hasSavedBackgroundColor = YES;
        }
        window.backgroundColor = [NSColor blackColor];
        return;
    }

    if (self.hasSavedBackgroundColor) {
        window.backgroundColor = self.savedBackgroundColor;
        self.savedBackgroundColor = nil;
        self.hasSavedBackgroundColor = NO;
    }

    NSWindowStyleMask style = window.styleMask;
    if (!(style & NSWindowStyleMaskFullScreen)) {
        self.top.constant = 0;
        return;
    }

    // AppKit can reveal the title bar over the fullscreen web view. On an
    // external display the menu bar can also appear over the window.
    NSRect titledFrame = [NSWindow frameRectForContentRect:NSZeroRect styleMask:style & ~NSWindowStyleMaskFullScreen];
    NSScreen *screen = window.screen;
    CGFloat menuOverlap = screen ? MAX(0, NSMaxY(window.frame) - NSMaxY(screen.visibleFrame)) : 0;
    self.top.constant = NSHeight(titledFrame) + menuOverlap;
}

- (void)fullscreenChanged:(NSNotification *)notification {
    NSWindow *window = notification.object;
    BOOL entered = [notification.name isEqualToString:NSWindowDidEnterFullScreenNotification];
    BOOL exited = [notification.name isEqualToString:NSWindowDidExitFullScreenNotification];
    BOOL failedToEnter = [notification.name isEqualToString:@"NSWindowDidFailToEnterFullScreenNotification"];
    if (failedToEnter) {
        self.pendingExit = NO;
        self.pendingExitGen += 1;
        [self updateForWindow:window];
        return;
    }
    if (entered && !self.immersive && self.pendingExit) {
        self.pendingExit = NO;
        self.pendingExitGen += 1;
        [self updateForWindow:window];
        if (window && (window.styleMask & NSWindowStyleMaskFullScreen)) {
            [window toggleFullScreen:nil];
        }
        return;
    }
    if (exited) {
        self.pendingExit = NO;
        self.pendingExitGen += 1;
        if (self.immersive) {
            self.immersive = NO;
        }
    }
    [self updateForWindow:window];
    if (exited && gWaoFullscreenChangedCallback) {
        gWaoFullscreenChangedCallback(0);
    }
}
@end

void wao_set_fullscreen_immersive(void *webview_ptr, int immersive) {
    if (!webview_ptr) {
        return;
    }
    dispatch_block_t work = ^{
        NSView *view = (__bridge NSView *)webview_ptr;
        WaoFullscreenLayout *layout = objc_getAssociatedObject(view, @selector(fullscreenChanged:));
        if (!layout) {
            return;
        }
        layout.immersive = (immersive != 0);
        if (layout.immersive) {
            layout.pendingExit = NO;
        }
        [layout updateForWindow:view.window];
    };
    if ([NSThread isMainThread]) {
        work();
    } else {
        dispatch_sync(dispatch_get_main_queue(), work);
    }
}

void wao_set_fullscreen_pending_exit(void *webview_ptr, int pending_exit) {
    if (!webview_ptr) {
        return;
    }
    dispatch_block_t work = ^{
        NSView *view = (__bridge NSView *)webview_ptr;
        WaoFullscreenLayout *layout = objc_getAssociatedObject(view, @selector(fullscreenChanged:));
        if (!layout) {
            return;
        }
        layout.pendingExitGen += 1;
        uint64_t gen = layout.pendingExitGen;
        layout.pendingExit = (pending_exit != 0);
        if (layout.pendingExit) {
            __weak WaoFullscreenLayout *weakLayout = layout;
            dispatch_after(
                dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2500 * NSEC_PER_MSEC)),
                dispatch_get_main_queue(),
                ^{
                    WaoFullscreenLayout *strongLayout = weakLayout;
                    if (strongLayout && strongLayout.pendingExitGen == gen) {
                        strongLayout.pendingExit = NO;
                    }
                });
        }
    };
    if ([NSThread isMainThread]) {
        work();
    } else {
        dispatch_sync(dispatch_get_main_queue(), work);
    }
}

void wao_install_fullscreen_layout(void *ptr) {
    NSView *view = (__bridge NSView *)ptr;
    NSView *parent = view.superview;
    NSWindow *window = view.window;
    WaoFullscreenLayout *layout = [WaoFullscreenLayout new];
    layout.window = window;
    view.translatesAutoresizingMaskIntoConstraints = NO;
    layout.top = [view.topAnchor constraintEqualToAnchor:parent.topAnchor];
    [layout updateForWindow:window];
    [NSLayoutConstraint activateConstraints:@[
        layout.top,
        [view.bottomAnchor constraintEqualToAnchor:parent.bottomAnchor],
        [view.leadingAnchor constraintEqualToAnchor:parent.leadingAnchor],
        [view.trailingAnchor constraintEqualToAnchor:parent.trailingAnchor],
    ]];

    objc_setAssociatedObject(view, @selector(fullscreenChanged:), layout, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:layout selector:@selector(fullscreenChanged:) name:NSWindowDidEnterFullScreenNotification object:window];
    [center addObserver:layout selector:@selector(fullscreenChanged:) name:NSWindowDidExitFullScreenNotification object:window];
    [center addObserver:layout selector:@selector(fullscreenChanged:) name:@"NSWindowDidFailToEnterFullScreenNotification" object:window];
    [center addObserver:layout selector:@selector(fullscreenChanged:) name:NSWindowDidChangeScreenNotification object:window];
    [center addObserver:layout selector:@selector(fullscreenChanged:) name:NSWindowDidBecomeKeyNotification object:window];
}
