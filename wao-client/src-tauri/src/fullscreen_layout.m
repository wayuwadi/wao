#import <AppKit/AppKit.h>
#import <objc/runtime.h>

@interface WaoFullscreenLayout : NSObject
@property(nonatomic, strong) NSLayoutConstraint *top;
@end

@implementation WaoFullscreenLayout
- (void)updateForWindow:(NSWindow *)window {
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
    [self updateForWindow:notification.object];
}
@end

void wao_install_fullscreen_layout(void *ptr) {
    NSView *view = (__bridge NSView *)ptr;
    NSView *parent = view.superview;
    NSWindow *window = view.window;
    WaoFullscreenLayout *layout = [WaoFullscreenLayout new];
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
    [center addObserver:layout selector:@selector(fullscreenChanged:) name:NSWindowDidChangeScreenNotification object:window];
    [center addObserver:layout selector:@selector(fullscreenChanged:) name:NSWindowDidBecomeKeyNotification object:window];
}
