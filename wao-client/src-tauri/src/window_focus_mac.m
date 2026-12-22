#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static const void *kWaoWindowReturnPidKey = &kWaoWindowReturnPidKey;
static const NSUInteger kWaoMaxTrackedExternalApps = 8;
static const NSTimeInterval kWaoPendingActivationWindowSeconds = 0.4;
static __weak NSWindow *sWaoActivatingWindow = nil;
static NSTimeInterval sWaoActivatingUntil = 0;

@interface WaoPreviousAppTracker : NSObject
@property(nonatomic, strong) NSMutableArray<NSRunningApplication *> *history;
@property(nonatomic, strong) id observer;
@end

@implementation WaoPreviousAppTracker
+ (instancetype)shared {
    static WaoPreviousAppTracker *instance = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        instance = [WaoPreviousAppTracker new];
        instance.history = [NSMutableArray array];
    });
    return instance;
}

static BOOL wao_is_own_chat_helper_app(NSRunningApplication *app) {
    if (!app) return NO;
    NSString *ownBundle = NSBundle.mainBundle.bundleIdentifier.lowercaseString;
    NSString *appBundle = app.bundleIdentifier.lowercaseString;
    if (ownBundle.length > 0 && appBundle.length > 0 &&
        ([appBundle isEqualToString:ownBundle] ||
         [appBundle isEqualToString:[ownBundle stringByAppendingString:@".chat"]])) {
        return YES;
    }
    NSString *execName = app.executableURL.lastPathComponent;
    return [execName isEqualToString:@"wao-chat-helper"];
}

- (void)recordApplication:(NSRunningApplication *)app {
    if (!app) return;
    pid_t pid = app.processIdentifier;
    if (pid <= 0 || pid == getpid()) return;
    if (app.terminated || app.activationPolicy != NSApplicationActivationPolicyRegular) return;
    if (wao_is_own_chat_helper_app(app)) return;

    for (NSInteger i = (NSInteger)self.history.count - 1; i >= 0; i--) {
        NSRunningApplication *existing = self.history[(NSUInteger)i];
        if (existing.terminated || existing.processIdentifier == pid) {
            [self.history removeObjectAtIndex:(NSUInteger)i];
        }
    }
    [self.history addObject:app];
    while (self.history.count > kWaoMaxTrackedExternalApps) {
        [self.history removeObjectAtIndex:0];
    }
}

- (void)recordCurrentFrontmostIfExternal {
    [self recordApplication:NSWorkspace.sharedWorkspace.frontmostApplication];
}

- (void)install {
    if (self.observer) return;
    [self recordCurrentFrontmostIfExternal];
    __weak typeof(self) weakSelf = self;
    self.observer = [NSWorkspace.sharedWorkspace.notificationCenter
        addObserverForName:NSWorkspaceDidActivateApplicationNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *note) {
        NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
        [weakSelf recordApplication:app];
    }];
}

- (BOOL)activateApplication:(NSRunningApplication *)target {
    if (!target || target.terminated || target.hidden) return NO;
    if (target.processIdentifier <= 0 || target.processIdentifier == getpid()) return NO;
    if (target.activationPolicy != NSApplicationActivationPolicyRegular) return NO;
    if (wao_is_own_chat_helper_app(target)) return NO;

    BOOL activated = NO;
    if (@available(macOS 14.0, *)) {
        [NSApp yieldActivationToApplication:target];
        activated = [target activateWithOptions:0];
    }
    if (!activated) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        activated = [target activateWithOptions:NSApplicationActivateIgnoringOtherApps];
#pragma clang diagnostic pop
    }
    return activated;
}

- (BOOL)restorePreviousFocusWithPreferredPid:(pid_t)preferredPid {
    if (preferredPid > 0 && preferredPid != getpid()) {
        NSRunningApplication *preferred =
            [NSRunningApplication runningApplicationWithProcessIdentifier:preferredPid];
        if ([self activateApplication:preferred]) {
            return YES;
        }
    }
    for (NSInteger i = (NSInteger)self.history.count - 1; i >= 0; i--) {
        NSRunningApplication *candidate = self.history[(NSUInteger)i];
        if (candidate.terminated) {
            [self.history removeObjectAtIndex:(NSUInteger)i];
            continue;
        }
        if ([self activateApplication:candidate]) {
            return YES;
        }
    }
    return NO;
}

- (BOOL)activateAnyFallbackRegularApp {
    NSRunningApplication *finder = nil;
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        if (app.terminated || app.hidden) continue;
        if (app.processIdentifier <= 0 || app.processIdentifier == getpid()) continue;
        if (app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
        if (wao_is_own_chat_helper_app(app)) continue;
        if ([app.bundleIdentifier isEqualToString:@"com.apple.finder"]) {
            finder = app;
            continue;
        }
        if ([self activateApplication:app]) {
            return YES;
        }
    }
    return finder ? [self activateApplication:finder] : NO;
}
@end

static void wao_run_main_sync(dispatch_block_t block) {
    if (NSThread.isMainThread) {
        block();
    } else {
        dispatch_sync(dispatch_get_main_queue(), block);
    }
}

void wao_install_focus_tracker(void) {
    wao_run_main_sync(^{
        [[WaoPreviousAppTracker shared] install];
    });
}

void wao_record_frontmost_external_app(void) {
    wao_run_main_sync(^{
        [[WaoPreviousAppTracker shared] recordCurrentFrontmostIfExternal];
    });
}

int wao_frontmost_app_pid(void) {
    __block pid_t result = 0;
    wao_run_main_sync(^{
        NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
        if (front && !front.terminated && front.processIdentifier > 0) {
            result = front.processIdentifier;
        }
    });
    return (int)result;
}

int wao_capture_external_frontmost_pid(void) {
    __block pid_t result = 0;
    wao_run_main_sync(^{
        WaoPreviousAppTracker *tracker = [WaoPreviousAppTracker shared];
        [tracker recordCurrentFrontmostIfExternal];
        NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
        if (front && !front.terminated && front.processIdentifier > 0 &&
            front.processIdentifier != getpid() &&
            front.activationPolicy == NSApplicationActivationPolicyRegular &&
            !wao_is_own_chat_helper_app(front)) {
            result = front.processIdentifier;
        }
    });
    return (int)result;
}

void wao_set_window_return_pid(void *ptr, int pid) {
    if (!ptr) return;
    wao_run_main_sync(^{
        WKWebView *view = (__bridge WKWebView *)ptr;
        NSWindow *window = view.window;
        if (!window) return;
        NSNumber *value = pid > 0 ? @(pid) : nil;
        objc_setAssociatedObject(window, kWaoWindowReturnPidKey, value, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    });
}

void wao_remember_window_return_app(void *ptr) {
    if (!ptr) return;
    wao_run_main_sync(^{
        WaoPreviousAppTracker *tracker = [WaoPreviousAppTracker shared];
        [tracker recordCurrentFrontmostIfExternal];
        WKWebView *view = (__bridge WKWebView *)ptr;
        NSWindow *window = view.window;
        if (!window) return;
        if (!NSApp.isActive) {
            NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
            pid_t pid = (front && !front.terminated && front.processIdentifier > 0 &&
                         front.processIdentifier != getpid() &&
                         front.activationPolicy == NSApplicationActivationPolicyRegular &&
                         !wao_is_own_chat_helper_app(front))
                ? front.processIdentifier
                : 0;
            objc_setAssociatedObject(window, kWaoWindowReturnPidKey, pid > 0 ? @(pid) : nil,
                                     OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        } else {
            objc_setAssociatedObject(window, kWaoWindowReturnPidKey, nil,
                                     OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        }
    });
}

// Bitmask returned to Rust GlobalShortcutState / MainWindowSnapshot:
// bit 0 (1):  NSApp.isActive
// bit 1 (2):  window.isVisible
// bit 2 (4):  window.isMiniaturized
// bit 3 (8):  window.isKeyWindow
// bit 4 (16): (window.styleMask & NSWindowStyleMaskFullScreen) != 0
// bit 5 (32): window.attachedSheet != nil
// bit 6 (64): window.isOnActiveSpace
int wao_window_focus_state(void *ptr) {
    if (!ptr) return 0;
    __block int bits = 0;
    wao_run_main_sync(^{
        WKWebView *view = (__bridge WKWebView *)ptr;
        NSWindow *window = view.window;
        if (!window) return;
        BOOL settledKey = NSApp.isActive && window.isKeyWindow;
        if (settledKey && sWaoActivatingWindow == window) {
            sWaoActivatingWindow = nil;
            sWaoActivatingUntil = 0;
        }
        BOOL frontmostSelf =
            NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == getpid();
        BOOL pendingActivation =
            (sWaoActivatingWindow == window &&
             [NSProcessInfo.processInfo systemUptime] < sWaoActivatingUntil &&
             window.isVisible && !window.isMiniaturized && NSApp.keyWindow == nil);
        BOOL mainWindowFallback =
            (window.isMainWindow && NSApp.keyWindow == nil &&
             window.isVisible && !window.isMiniaturized &&
             (NSApp.isActive || frontmostSelf));
        BOOL appActive = NSApp.isActive || ((pendingActivation || mainWindowFallback) && frontmostSelf);
        BOOL keyWindow = window.isKeyWindow || (pendingActivation && frontmostSelf) || mainWindowFallback;

        if (appActive) bits |= (1 << 0);
        if (window.isVisible) bits |= (1 << 1);
        if (window.isMiniaturized) bits |= (1 << 2);
        if (keyWindow) bits |= (1 << 3);
        if ((window.styleMask & NSWindowStyleMaskFullScreen) != 0) bits |= (1 << 4);
        if (window.attachedSheet != nil) bits |= (1 << 5);
        if (window.isOnActiveSpace) bits |= (1 << 6);
    });
    return bits;
}

static void wao_activate_window_on_main(NSWindow *window, WKWebView *view) {
    if (!window) return;
    if (NSApp.isHidden) {
        [NSApp unhide:nil];
    }
    if (window.isMiniaturized) {
        [window deminiaturize:nil];
    }
    sWaoActivatingWindow = window;
    sWaoActivatingUntil = [NSProcessInfo.processInfo systemUptime] + kWaoPendingActivationWindowSeconds;
    [window makeKeyAndOrderFront:nil];
    // On macOS 14+, NSRunningApplication's NSApplicationActivateIgnoringOtherApps
    // option is ignored and returns NO when another app is frontmost, leaving
    // NSApp.isActive and window.isKeyWindow false. Use NSApp activateIgnoringOtherApps:
    // (same as tao's set_focus) so global shortcuts reliably activate and focus.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
    [window makeKeyAndOrderFront:nil];
    if (view) {
        [window makeFirstResponder:view];
    }
}

void wao_activate_window(void *ptr) {
    if (!ptr) return;
    wao_run_main_sync(^{
        WKWebView *view = (__bridge WKWebView *)ptr;
        wao_activate_window_on_main(view.window, view);
    });
}

void wao_yield_activation_to_pid(int pid) {
    if (pid <= 0 || pid == getpid()) return;
    wao_run_main_sync(^{
        if (!NSApp.isActive) return;
        NSRunningApplication *target =
            [NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)pid];
        if (!target || target.terminated) return;
        if (@available(macOS 14.0, *)) {
            [NSApp yieldActivationToApplication:target];
        }
    });
}

int wao_has_other_visible_appkit_panels(void *exclude_ptr) {
    __block int found = 0;
    wao_run_main_sync(^{
        NSWindow *excludeWindow = nil;
        if (exclude_ptr) {
            WKWebView *view = (__bridge WKWebView *)exclude_ptr;
            excludeWindow = view.window;
        }
        for (NSWindow *win in NSApp.windows) {
            if (!win || win == excludeWindow) continue;
            if (!win.isVisible || win.isMiniaturized) continue;
            if (![win isKindOfClass:NSPanel.class]) continue;
            NSString *className = NSStringFromClass(win.class);
            if ([className hasPrefix:@"WAO"] || [className hasPrefix:@"Wao"]) {
                found = 1;
                break;
            }
        }
    });
    return found;
}

void wao_show_main_window(void *ptr) {
    if (!ptr) return;
    wao_run_main_sync(^{
        WaoPreviousAppTracker *tracker = [WaoPreviousAppTracker shared];
        [tracker recordCurrentFrontmostIfExternal];
        WKWebView *view = (__bridge WKWebView *)ptr;
        wao_activate_window_on_main(view.window, view);
    });
}

void wao_hide_window_and_restore_focus(void *ptr, int is_main, int has_other_visible_windows) {
    if (!ptr) return;
    wao_run_main_sync(^{
        WKWebView *view = (__bridge WKWebView *)ptr;
        NSWindow *window = view.window;
        if (!window) return;
        if (sWaoActivatingWindow == window) {
            sWaoActivatingWindow = nil;
            sWaoActivatingUntil = 0;
        }
        WaoPreviousAppTracker *tracker = [WaoPreviousAppTracker shared];
        BOOL isFullScreen = (window.styleMask & NSWindowStyleMaskFullScreen) != 0;

        NSNumber *savedPid = objc_getAssociatedObject(window, kWaoWindowReturnPidKey);
        pid_t preferredPid = savedPid ? (pid_t)savedPid.intValue : 0;
        objc_setAssociatedObject(window, kWaoWindowReturnPidKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

        if (isFullScreen) {
            // Never orderOut a native fullscreen window in place, which would strand
            // the user on an empty black Space. Yield focus to the previous app so
            // macOS slides cleanly back to its Space.
            BOOL restored = [tracker restorePreviousFocusWithPreferredPid:preferredPid];
            if (!restored) {
                restored = [tracker activateAnyFallbackRegularApp];
            }
            if (!restored && !has_other_visible_windows) {
                [NSApp hide:nil];
            }
            return;
        }

        [window orderOut:nil];

        if (is_main) {
            BOOL restored = [tracker restorePreviousFocusWithPreferredPid:0];
            if (!restored) {
                if (!has_other_visible_windows) {
                    [NSApp hide:nil];
                } else {
                    [tracker activateAnyFallbackRegularApp];
                }
            }
            return;
        }

        // Floating / auxiliary window path:
        // - If opened from an external app, return focus straight to that app.
        // - Otherwise keep focus if another WAO window (e.g. main) is now key;
        //   if no other WAO window is focused, return focus to the previous app.
        if (preferredPid > 0) {
            BOOL restored = [tracker restorePreviousFocusWithPreferredPid:preferredPid];
            if (!restored && !has_other_visible_windows) {
                [NSApp hide:nil];
            }
            return;
        }

        NSWindow *nextKey = NSApp.keyWindow;
        BOOL hasFocusedWaoWindow = (nextKey != nil && nextKey != window && nextKey.isVisible && !nextKey.isMiniaturized);
        if (!hasFocusedWaoWindow) {
            BOOL restored = [tracker restorePreviousFocusWithPreferredPid:0];
            if (!restored && !has_other_visible_windows) {
                [NSApp hide:nil];
            }
        }
    });
}
