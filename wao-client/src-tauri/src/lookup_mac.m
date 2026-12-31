#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <libproc.h>
#include <stdbool.h>
#include <string.h>
#include <strings.h>

static id readAttribute(AXUIElementRef element, CFStringRef attribute) {
    CFTypeRef value = NULL;
    AXError result = AXUIElementCopyAttributeValue(element, attribute, &value);
    return result == kAXErrorSuccess ? CFBridgingRelease(value) : nil;
}

static bool hasBundlePrefix(const char *bundle_id, const char *prefix) {
    if (!bundle_id || !prefix || !*prefix) return false;
    size_t len = strlen(prefix);
    if (strncasecmp(bundle_id, prefix, len) != 0) return false;
    return bundle_id[len] == '\0' || bundle_id[len] == '.';
}

bool wao_lookup_is_own_app(const char *bundle_id, const char *own_bundle_id, const char *exec_name) {
    if (hasBundlePrefix(bundle_id, "cn.wayuwa.wao")) return true;
    if (hasBundlePrefix(bundle_id, own_bundle_id)) return true;
    if ((!bundle_id || !*bundle_id) && exec_name &&
        (strcmp(exec_name, "wao-chat-helper") == 0 || strcmp(exec_name, "wao-client") == 0)) {
        return true;
    }
    return false;
}

#ifndef WAO_LOOKUP_APP_INFO_FOR_PID
static void lookupAppInfoForPid(pid_t pid, NSString **bundleIdOut, NSString **execNameOut) {
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    NSString *bundleId = app.bundleIdentifier;
    NSString *execName = app.executableURL.lastPathComponent;
    if (!bundleId.length && !execName.length) {
        char pathbuf[PROC_PIDPATHINFO_MAXSIZE];
        int len = proc_pidpath(pid, pathbuf, sizeof(pathbuf));
        if (len > 0) {
            const char *slash = strrchr(pathbuf, '/');
            const char *base = slash ? slash + 1 : pathbuf;
            if (*base) execName = [NSString stringWithUTF8String:base];
        }
    }
    if (bundleIdOut) *bundleIdOut = bundleId;
    if (execNameOut) *execNameOut = execName;
}
#endif

#ifndef WAO_LOOKUP_FRONTMOST_PID
static pid_t lookupFrontmostPid(void) {
    return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
}
#endif

static BOOL isWaoProcess(pid_t pid) {
    if (pid <= 0) return NO;
    if (pid == getpid()) return YES;
    NSString *bundleId = nil;
    NSString *execName = nil;
    lookupAppInfoForPid(pid, &bundleId, &execName);
    NSString *ownBundleId = NSBundle.mainBundle.bundleIdentifier;
    return wao_lookup_is_own_app(bundleId.UTF8String, ownBundleId.UTF8String, execName.UTF8String);
}

static BOOL shouldIgnoreSelectionTarget(pid_t frontPid, pid_t originWindowPid, pid_t endWindowPid) {
    if (frontPid <= 0 || isWaoProcess(frontPid)) return YES;
    if (originWindowPid > 0) return isWaoProcess(originWindowPid);
    return endWindowPid > 0 && isWaoProcess(endWindowPid);
}

static pid_t windowOwnerPidAtPoint(NSPoint point) {
    NSInteger winNum = [NSWindow windowNumberAtPoint:point belowWindowWithWindowNumber:0];
    if (winNum <= 0) return 0;
    CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, (CGWindowID)winNum);
    if (!list) return 0;
    pid_t owner = 0;
    if (CFArrayGetCount(list) > 0) {
        CFDictionaryRef info = (CFDictionaryRef)CFArrayGetValueAtIndex(list, 0);
        if (info && CFGetTypeID(info) == CFDictionaryGetTypeID()) {
            CFNumberRef pidNum = (CFNumberRef)CFDictionaryGetValue(info, kCGWindowOwnerPID);
            if (pidNum && CFGetTypeID(pidNum) == CFNumberGetTypeID()) {
                int32_t value = 0;
                if (CFNumberGetValue(pidNum, kCFNumberSInt32Type, &value) && value > 0) {
                    owner = (pid_t)value;
                }
            }
        }
    }
    CFRelease(list);
    return owner;
}

// Only selected text from the foreground process is eligible. Some editors
// expose a range on their text view, but no AXSelectedText string.
static BOOL readableElement(AXUIElementRef element, pid_t expected) {
    pid_t pid = 0;
    if (!element || CFGetTypeID(element) != AXUIElementGetTypeID() ||
        AXUIElementGetPid(element, &pid) != kAXErrorSuccess || pid <= 0 ||
        isWaoProcess(pid) || (expected && pid != expected)) return NO;
    AXUIElementSetMessagingTimeout(element, 0.15);
    id role = readAttribute(element, kAXRoleAttribute);
    return [role isKindOfClass:NSString.class] && ![role isEqual:@"AXSecureTextField"] &&
        ![readAttribute(element, kAXSubroleAttribute) isEqual:@"AXSecureTextField"] &&
        ![readAttribute(element, CFSTR("AXProtectedContent")) isEqual:@YES];
}

static NSString *selectedText(AXUIElementRef element) {
    NSString *text = readAttribute(element, kAXSelectedTextAttribute);
    if (![text isKindOfClass:NSString.class] || !text.length) {
        id range = readAttribute(element, kAXSelectedTextRangeAttribute);
        CFRange span;
        if (!range || CFGetTypeID((__bridge CFTypeRef)range) != AXValueGetTypeID() ||
            !AXValueGetValue((__bridge AXValueRef)range, kAXValueCFRangeType, &span) ||
            span.location < 0 || span.length <= 0 || span.length > 4000) return nil;
        CFTypeRef result = NULL;
        if (AXUIElementCopyParameterizedAttributeValue(element, kAXStringForRangeParameterizedAttribute,
            (__bridge CFTypeRef)range, &result) != kAXErrorSuccess) return nil;
        text = CFBridgingRelease(result);
    }
    return [text isKindOfClass:NSString.class] && text.length <= 4000 ? text : nil;
}

static char *readSelection(BOOL prompt, pid_t expected, CGPoint point) {
    @autoreleasepool {
        NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
        if (!(prompt ? AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options) : AXIsProcessTrusted())) return NULL;
        if (IsSecureEventInputEnabled()) return strdup("");
        pid_t targetPid = expected > 0 ? expected : lookupFrontmostPid();
        if (targetPid <= 0 || targetPid == getpid() || isWaoProcess(targetPid)) return strdup("");
        NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 0.8;
        AXUIElementRef app = AXUIElementCreateApplication(targetPid);
        if (!app) return strdup("");
        AXUIElementSetMessagingTimeout(app, 0.2);
        id focused = readAttribute(app, kAXFocusedUIElementAttribute);
        AXUIElementRef hit = NULL;
        if (expected > 0) AXUIElementCopyElementAtPosition(app, point.x, point.y, &hit);
        CFRelease(app);
        id node = CFBridgingRelease(hit);
        if (focused && !readableElement((__bridge AXUIElementRef)focused, targetPid)) return strdup("");
        // In a browser the pointer often hits a static text child while the
        // enclosing web area owns the selected range.
        NSMutableArray *candidates = [NSMutableArray array];
        for (int depth = 0; node && depth < 6; depth++) {
            if (NSProcessInfo.processInfo.systemUptime >= deadline || [candidates containsObject:node]) break;
            AXUIElementRef element = (__bridge AXUIElementRef)node;
            if ([node isEqual:focused]) break;
            // Check the whole hit path first. A text leaf can be inside a
            // protected field even when the leaf itself is not marked secure.
            if (!readableElement(element, targetPid)) return strdup("");
            [candidates addObject:node];
            node = readAttribute(element, kAXParentAttribute);
        }
        if (focused) [candidates addObject:focused];
        NSString *text = nil;
        for (id candidate in candidates) {
            if (NSProcessInfo.processInfo.systemUptime >= deadline || IsSecureEventInputEnabled()) return strdup("");
            text = selectedText((__bridge AXUIElementRef)candidate);
            if (text.length) break;
        }
        if (!text.length || IsSecureEventInputEnabled()) return strdup("");
        return strdup(text.UTF8String ?: "");
    }
}

char *wao_lookup_selection(void) {
    return readSelection(YES, 0, CGPointZero);
}

char *wao_lookup_clipboard_text(void) {
    @autoreleasepool {
        __block NSString *text = nil;
        dispatch_block_t read = ^{
            NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
            if (!pasteboard) return;
            NSString *raw = [pasteboard stringForType:NSPasteboardTypeString];
            if ([raw isKindOfClass:NSString.class] && raw.length > 0 && raw.length <= 4096) {
                text = [raw copy];
            }
        };
        if (NSThread.isMainThread) {
            read();
        } else {
            dispatch_sync(dispatch_get_main_queue(), read);
        }
        if (!text.length) return NULL;
        const char *utf8 = text.UTF8String;
        return utf8 ? strdup(utf8) : NULL;
    }
}

// AppKit owns the non-activating panel. No selected text crosses the bridge until a click.
typedef void (*WaoAction)(uint64_t, const char *, const char *);
@interface WaoLookupButton : NSButton
@end
@implementation WaoLookupButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

@interface WaoLookupBar : NSObject
@property(nonatomic, strong) NSPanel *panel;
@property(nonatomic, strong) id mouse;
@property(nonatomic, strong) id local;
@property(nonatomic, strong) id activation;
@property(nonatomic, copy) NSString *selection;
@property(nonatomic) NSPoint origin;
@property(nonatomic) pid_t originWindowPid;
@property(nonatomic) BOOL tracking;
@property(nonatomic) NSUInteger revision;
@property(nonatomic) uint64_t token;
@property(nonatomic) WaoAction callback;
@end

@implementation WaoLookupBar
- (void)hide {
    self.revision++;
    self.tracking = NO;
    self.originWindowPid = 0;
    self.selection = nil;
    [self.panel orderOut:nil];
}
- (void)stop {
    [self hide];
    if (self.mouse) [NSEvent removeMonitor:self.mouse];
    if (self.local) [NSEvent removeMonitor:self.local];
    if (self.activation) [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self.activation];
    self.mouse = self.local = self.activation = nil;
}
- (void)clicked:(NSButton *)button {
    NSString *text = self.selection;
    [self hide];
    if (!text.length || IsSecureEventInputEnabled() || !AXIsProcessTrusted()) return;
    if (button.tag == 3) {
        NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
        [pasteboard clearContents];
        [pasteboard setString:text forType:NSPasteboardTypeString];
        return;
    }
    NSString *action = @[@"translate", @"explain", @"save"][button.tag];
    self.callback(self.token, action.UTF8String, text.UTF8String);
}
- (NSPanel *)makePanel {
    NSRect frame = NSMakeRect(0, 0, 308, 40);
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.hidesOnDeactivate = NO;
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorTransient |
        NSWindowCollectionBehaviorIgnoresCycle;
    NSVisualEffectView *surface = [[NSVisualEffectView alloc] initWithFrame:frame];
    surface.material = NSVisualEffectMaterialPopover;
    surface.state = NSVisualEffectStateActive;
    surface.wantsLayer = YES;
    surface.layer.cornerRadius = 10;
    surface.layer.masksToBounds = YES;
    panel.contentView = surface;
    NSArray *titles = @[@"翻译", @"解释", @"保存", @"复制"];
    NSArray *symbols = @[@"character.bubble", @"lightbulb", @"bookmark", @"doc.on.doc"];
    NSArray *tips = @[@"查词或翻译", @"用 AI 解释选中文字", @"翻译并保存到我的单词本", @"复制原文"];
    for (NSInteger i = 0; i < 4; i++) {
        WaoLookupButton *button = [[WaoLookupButton alloc] initWithFrame:NSMakeRect(6 + i*74, 4, 74, 32)];
        button.bordered = NO;
        button.title = titles[i];
        button.toolTip = tips[i];
        button.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
        button.image = [NSImage imageWithSystemSymbolName:symbols[i] accessibilityDescription:nil];
        button.imagePosition = NSImageLeading;
        button.tag = i;
        button.target = self;
        button.action = @selector(clicked:);
        [surface addSubview:button];
    }
    return panel;
}
- (void)showAt:(NSPoint)point {
    NSScreen *screen = nil;
    for (NSScreen *candidate in NSScreen.screens)
        if (NSPointInRect(point, candidate.frame)) { screen = candidate; break; }
    if (!screen) { [self hide]; return; }
    if (!self.panel) self.panel = [self makePanel];
    NSRect bounds = NSInsetRect(screen.visibleFrame, 6, 6);
    NSSize size = self.panel.frame.size;
    CGFloat x = MAX(NSMinX(bounds), MIN(point.x - size.width/2, NSMaxX(bounds) - size.width));
    CGFloat y = point.y - size.height - 12;
    if (y < NSMinY(bounds)) y = point.y + 18;
    [self.panel setFrameOrigin:NSMakePoint(x, MIN(y, NSMaxY(bounds) - size.height))];
    [self.panel orderFrontRegardless];
    NSUInteger stamp = self.revision;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (self.revision == stamp) [self hide];
    });
}
- (void)event:(NSEvent *)event {
    NSPoint end = NSEvent.mouseLocation;
    if (event.type == NSEventTypeLeftMouseDragged) {
        if (!self.tracking) {
            self.origin = end;
            self.originWindowPid = windowOwnerPidAtPoint(end);
            self.tracking = YES;
        }
        return;
    }
    if (event.type != NSEventTypeLeftMouseUp) {
        [self hide];
        if (event.type == NSEventTypeLeftMouseDown) {
            self.origin = end;
            self.originWindowPid = windowOwnerPidAtPoint(end);
            self.tracking = YES;
        }
        return;
    }
    if (!self.tracking && event.clickCount < 2) return;
    pid_t originPid = self.originWindowPid;
    self.tracking = NO;
    self.originWindowPid = 0;
    if (event.clickCount < 2 && hypot(end.x - self.origin.x, end.y - self.origin.y) < 3) return;
    pid_t pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    pid_t endPid = originPid ? 0 : windowOwnerPidAtPoint(end);
    if (shouldIgnoreSelectionTarget(pid, originPid, endPid)) return;
    CGPoint point = event.CGEvent ? CGEventGetLocation(event.CGEvent) :
        CGPointMake(end.x, CGDisplayBounds(CGMainDisplayID()).size.height - end.y);
    NSUInteger stamp = ++self.revision;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 95*NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (stamp != self.revision) return;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            char *raw = readSelection(NO, pid, point);
            if (!raw) return;
            NSString *text = [NSString stringWithUTF8String:raw];
            free(raw);
            if (![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                pid_t currentFront = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
                if (self.revision != stamp || IsSecureEventInputEnabled() || !AXIsProcessTrusted() ||
                    currentFront != pid || isWaoProcess(currentFront)) return;
                self.selection = text;
                [self showAt:end];
            });
        });
    });
}
- (void)start {
    __weak typeof(self) weak = self;
    self.mouse = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown |
        NSEventMaskLeftMouseDragged | NSEventMaskLeftMouseUp | NSEventMaskRightMouseDown | NSEventMaskScrollWheel
        handler:^(NSEvent *event) { [weak event:event]; }];
    self.local = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown |
        NSEventMaskRightMouseDown | NSEventMaskScrollWheel handler:^NSEvent *(NSEvent *event) {
        if (event.window != weak.panel) [weak hide];
        return event;
    }];
    self.activation = [NSWorkspace.sharedWorkspace.notificationCenter
        addObserverForName:NSWorkspaceDidActivateApplicationNotification object:nil queue:NSOperationQueue.mainQueue
        usingBlock:^(NSNotification *__unused note) { [weak hide]; }];
}
@end

void wao_lookup_monitor(uint64_t token, WaoAction callback) {
    dispatch_async(dispatch_get_main_queue(), ^{
        static WaoLookupBar *bar;
        [bar stop];
        bar = nil;
        if (!token) return;
        bar = [WaoLookupBar new];
        bar.token = token;
        bar.callback = callback;
        [bar start];
    });
}

@protocol WaoLookupJSView <NSObject>
- (void)evaluateJavaScript:(NSString *)javaScriptString
         completionHandler:(void (^)(id, NSError *))completionHandler;
@end

typedef struct {
    BOOL isKeyDown;
    unsigned short keyCode;
    NSEventModifierFlags modifierFlags;
    BOOL isRepeat;
    BOOL windowIsKey;
    BOOL windowMatchesEvent;
    BOOL hasAttachedSheet;
    BOOL menuTracking;
    BOOL responderInWebView;
    BOOL responderHasMarkedText;
} WaoLookupEscapeContext;

typedef NS_ENUM(NSInteger, WaoLookupEscapeAction) {
    WaoLookupEscapePassThrough = 0,
    WaoLookupEscapeCloseWindow = 1,
};

static BOOL wao_lookup_responder_in_view(NSResponder *responder, NSView *view) {
    if (!responder || !view) return NO;
    return responder == view ||
        ([responder isKindOfClass:NSView.class] && [(NSView *)responder isDescendantOf:view]);
}

static BOOL wao_lookup_responder_has_marked_text(NSResponder *responder) {
    if (!responder || ![responder conformsToProtocol:@protocol(NSTextInputClient)]) return NO;
    return [(id<NSTextInputClient>)responder hasMarkedText];
}

static WaoLookupEscapeAction wao_lookup_decide_escape(WaoLookupEscapeContext ctx) {
    if (!ctx.isKeyDown || ctx.keyCode != 53 || ctx.isRepeat) {
        return WaoLookupEscapePassThrough;
    }
    NSEventModifierFlags modifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                     NSEventModifierFlagOption | NSEventModifierFlagShift;
    if ((ctx.modifierFlags & modifiers) != 0) {
        return WaoLookupEscapePassThrough;
    }
    if (!ctx.windowIsKey || !ctx.windowMatchesEvent || ctx.hasAttachedSheet) {
        return WaoLookupEscapePassThrough;
    }
    if (ctx.menuTracking || ctx.responderHasMarkedText) {
        return WaoLookupEscapePassThrough;
    }
    if (!ctx.responderInWebView) {
        return WaoLookupEscapeCloseWindow;
    }
    return WaoLookupEscapePassThrough;
}

static const void *kWaoLookupEscapeMonitorKey = &kWaoLookupEscapeMonitorKey;

@interface WaoLookupEscapeMonitor : NSObject
@property(nonatomic, weak) NSView *webView;
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, strong) id keyMonitor;
@property(nonatomic, strong) id menuBeginObserver;
@property(nonatomic, strong) id menuEndObserver;
@property(nonatomic, strong) id willCloseObserver;
@property(nonatomic) NSInteger menuTrackingDepth;
- (void)stop;
@end

@implementation WaoLookupEscapeMonitor
- (void)removeObservers {
    if (_keyMonitor) {
        [NSEvent removeMonitor:_keyMonitor];
        _keyMonitor = nil;
    }
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    if (_menuBeginObserver) {
        [center removeObserver:_menuBeginObserver];
        _menuBeginObserver = nil;
    }
    if (_menuEndObserver) {
        [center removeObserver:_menuEndObserver];
        _menuEndObserver = nil;
    }
    if (_willCloseObserver) {
        [center removeObserver:_willCloseObserver];
        _willCloseObserver = nil;
    }
}

- (void)stop {
    [self removeObservers];
    self.menuTrackingDepth = 0;
    NSView *view = self.webView;
    self.webView = nil;
    self.window = nil;
    if (view) {
        objc_setAssociatedObject(view, kWaoLookupEscapeMonitorKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
}

- (void)dealloc {
    [self removeObservers];
}
@end

static void wao_apply_lookup_window_chrome(NSWindow *window) {
    if (!window) return;
    window.opaque = YES;
    window.hasShadow = YES;
    window.backgroundColor = NSColor.windowBackgroundColor;
    if (@available(macOS 11.0, *)) {
        window.titlebarSeparatorStyle = NSTitlebarSeparatorStyleLine;
    }
    [window invalidateShadow];
}

void wao_configure_lookup_window(void *ptr) {
    if (!ptr) return;
    dispatch_block_t apply = ^{
        NSView *view = (__bridge NSView *)ptr;
        wao_apply_lookup_window_chrome(view.window);
    };
    if (NSThread.isMainThread) {
        apply();
    } else {
        dispatch_sync(dispatch_get_main_queue(), apply);
    }
}

void wao_install_lookup_escape(void *ptr) {
    if (!ptr) return;
    dispatch_block_t install = ^{
        NSView *view = (__bridge NSView *)ptr;
        NSWindow *window = view.window;
        if (!view || !window) return;
        if (objc_getAssociatedObject(view, kWaoLookupEscapeMonitorKey)) return;

        WaoLookupEscapeMonitor *monitor = [WaoLookupEscapeMonitor new];
        monitor.webView = view;
        monitor.window = window;
        objc_setAssociatedObject(view, kWaoLookupEscapeMonitorKey, monitor, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        __weak WaoLookupEscapeMonitor *weakMonitor = monitor;
        __weak NSView *weakView = view;

        monitor.menuBeginObserver = [center addObserverForName:NSMenuDidBeginTrackingNotification
                                                        object:nil
                                                         queue:NSOperationQueue.mainQueue
                                                    usingBlock:^(NSNotification *__unused note) {
            WaoLookupEscapeMonitor *strong = weakMonitor;
            if (strong) strong.menuTrackingDepth++;
        }];

        monitor.menuEndObserver = [center addObserverForName:NSMenuDidEndTrackingNotification
                                                      object:nil
                                                       queue:NSOperationQueue.mainQueue
                                                  usingBlock:^(NSNotification *__unused note) {
            WaoLookupEscapeMonitor *strong = weakMonitor;
            if (strong && strong.menuTrackingDepth > 0) strong.menuTrackingDepth--;
            dispatch_async(dispatch_get_main_queue(), ^{
                NSView *targetView = weakView;
                if (targetView && [targetView respondsToSelector:@selector(evaluateJavaScript:completionHandler:)]) {
                    [(id<WaoLookupJSView>)targetView
                        evaluateJavaScript:@"window.dispatchEvent(new Event('wao-native-menu-closed'));void 0"
                         completionHandler:nil];
                }
            });
        }];

        monitor.willCloseObserver = [center addObserverForName:NSWindowWillCloseNotification
                                                        object:window
                                                         queue:NSOperationQueue.mainQueue
                                                    usingBlock:^(NSNotification *__unused note) {
            WaoLookupEscapeMonitor *strong = weakMonitor;
            [strong stop];
        }];

        monitor.keyMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                                                   handler:^NSEvent *(NSEvent *event) {
            WaoLookupEscapeMonitor *strong = weakMonitor;
            NSView *strongView = strong.webView;
            NSWindow *strongWindow = strong.window;
            if (!strong || !strongView || !strongWindow) return event;

            NSResponder *responder = strongWindow.firstResponder;
            BOOL menuTracking = strong.menuTrackingDepth > 0 ||
                [NSRunLoop.currentRunLoop.currentMode isEqualToString:NSEventTrackingRunLoopMode];
            WaoLookupEscapeContext ctx = {
                .isKeyDown = event.type == NSEventTypeKeyDown,
                .keyCode = event.keyCode,
                .modifierFlags = event.modifierFlags,
                .isRepeat = event.isARepeat,
                .windowIsKey = strongWindow.isKeyWindow,
                .windowMatchesEvent = event.window == strongWindow,
                .hasAttachedSheet = strongWindow.attachedSheet != nil,
                .menuTracking = menuTracking,
                .responderInWebView = wao_lookup_responder_in_view(responder, strongView),
                .responderHasMarkedText = wao_lookup_responder_has_marked_text(responder),
            };
            if (wao_lookup_decide_escape(ctx) == WaoLookupEscapeCloseWindow) {
                [strongWindow performClose:nil];
                return nil;
            }
            return event;
        }];
    };
    if (NSThread.isMainThread) {
        install();
    } else {
        dispatch_sync(dispatch_get_main_queue(), install);
    }
}
