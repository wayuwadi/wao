// Standalone test using synthetic AX elements. No screen, clipboard or permission access.
// clang -fobjc-arc -fblocks -framework AppKit -framework ApplicationServices -framework Carbon lookup-selection-test.m -o "$TMPDIR/wao-selection-test" && "$TMPDIR/wao-selection-test"
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <AppKit/AppKit.h>
#include <assert.h>

static AXUIElementRef leaf, area, focus;
static BOOL secure, protectedParent, foreign, secureInput;
static CFIndex length;
static int reads;
static int attrCalls;
static pid_t focusPid;
static pid_t frontmostPid = 11;

static void mockLookupAppInfoForPid(pid_t pid, NSString **bundleIdOut, NSString **execNameOut) {
    NSString *bundleId = nil;
    NSString *execName = nil;
    switch (pid) {
        case 11: bundleId = @"com.google.Chrome"; execName = @"Google Chrome"; break;
        case 21: bundleId = @"cn.wayuwa.wao.mac.chat"; execName = @"wao-chat-helper"; break;
        case 22: bundleId = @"cn.wayuwa.wao.livedev"; execName = @"wao-client"; break;
        case 23: bundleId = @"cn.wayuwa.wao.livedev.chat"; execName = @"wao-chat-helper"; break;
        case 24: bundleId = @"cn.wayuwa.wao.mac"; execName = @"WAO"; break;
        case 25: bundleId = nil; execName = @"wao-chat-helper"; break;
        case 26: bundleId = @"cn.wayuwa.wao2"; execName = @"wao2"; break;
        default: break;
    }
    if (bundleIdOut) *bundleIdOut = bundleId;
    if (execNameOut) *execNameOut = execName;
}

static AXError mockAttribute(AXUIElementRef node, CFStringRef key, CFTypeRef *result) {
    attrCalls++;
    id value = nil;
    if (CFEqual(key, kAXRoleAttribute)) value = @"AXStaticText";
    if (CFEqual(key, kAXFocusedUIElementAttribute)) value = (__bridge id)focus;
    if (CFEqual(key, kAXSubroleAttribute) && node == focus && secure) value = @"AXSecureTextField";
    if (CFEqual(key, CFSTR("AXProtectedContent")) && node == area && protectedParent) value = @YES;
    if (CFEqual(key, kAXParentAttribute) && node == leaf) value = (__bridge id)area;
    if (CFEqual(key, kAXSelectedTextAttribute)) {
        reads++;
        if (node == focus && !length) value = @"editor";
    }
    if (CFEqual(key, kAXSelectedTextRangeAttribute) && node == area) {
        CFRange span = CFRangeMake(7, length);
        *result = AXValueCreate(kAXValueCFRangeType, &span);
        return kAXErrorSuccess;
    }
    if (!value) return kAXErrorNoValue;
    *result = CFBridgingRetain(value);
    return kAXErrorSuccess;
}
static AXError stringForRange(AXUIElementRef node, CFStringRef key, CFTypeRef range, CFTypeRef *result) {
    assert(node == area && CFEqual(key, kAXStringForRangeParameterizedAttribute));
    assert(length == 3);
    *result = CFRetain(CFSTR("web"));
    return kAXErrorSuccess;
}
#define AXIsProcessTrusted() true
#define AXIsProcessTrustedWithOptions(options) true
#define IsSecureEventInputEnabled() secureInput
#define AXUIElementSetMessagingTimeout(node, timeout) ((void)0)
#define AXUIElementCopyAttributeValue mockAttribute
#define AXUIElementCopyParameterizedAttributeValue stringForRange
#define AXUIElementGetPid(node, out) (*(out) = (foreign && (node) == leaf) ? 12 : (focusPid && (node) == focus) ? focusPid : 11, kAXErrorSuccess)
#define AXUIElementCopyElementAtPosition(app,x,y,out) (*(out) = (AXUIElementRef)CFRetain(leaf), kAXErrorSuccess)
#define WAO_LOOKUP_APP_INFO_FOR_PID
static void lookupAppInfoForPid(pid_t pid, NSString **bundleIdOut, NSString **execNameOut) {
    mockLookupAppInfoForPid(pid, bundleIdOut, execNameOut);
}
#define WAO_LOOKUP_FRONTMOST_PID
static pid_t lookupFrontmostPid(void) {
    return frontmostPid;
}
#import "../src-tauri/src/lookup_mac.m"

static void check(const char *expected, BOOL blocked) {
    reads = 0;
    char *text = readSelection(NO, 11, CGPointZero);
    assert(text && !strcmp(expected, text));
    if (blocked) assert(!reads);
    free(text);
}
int main(void) {
    @autoreleasepool {
        leaf = AXUIElementCreateApplication(101);
        area = AXUIElementCreateApplication(102);
        focus = AXUIElementCreateApplication(103);
        length = 3; check("web", NO);
        length = 4001; check("", NO);
        length = 0; check("editor", NO);
        secure = YES; check("", YES); secure = NO;
        protectedParent = YES; check("", YES); protectedParent = NO;
        foreign = YES; check("", YES); foreign = NO;
        secureInput = YES; check("", YES); secureInput = NO;

        assert(isWaoProcess(getpid()));
        for (pid_t waoPid = 21; waoPid <= 25; waoPid++) assert(isWaoProcess(waoPid));
        assert(!isWaoProcess(11));
        assert(!isWaoProcess(26));

        for (pid_t waoPid = 21; waoPid <= 22; waoPid++) {
            reads = 0;
            attrCalls = 0;
            char *text = readSelection(NO, waoPid, CGPointZero);
            assert(text && !strcmp("", text) && !reads && !attrCalls);
            free(text);
        }
        reads = 0;
        attrCalls = 0;
        char *selfText = readSelection(NO, getpid(), CGPointZero);
        assert(selfText && !strcmp("", selfText) && !reads && !attrCalls);
        free(selfText);

        frontmostPid = getpid();
        reads = 0;
        attrCalls = 0;
        char *frontSelfMain = readSelection(NO, 0, CGPointZero);
        assert(frontSelfMain && !strcmp("", frontSelfMain) && !reads && !attrCalls);
        free(frontSelfMain);

        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block BOOL frontSelfBgOk = NO;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            reads = 0;
            attrCalls = 0;
            char *frontSelfBg = readSelection(NO, 0, CGPointZero);
            frontSelfBgOk = (frontSelfBg && !strcmp("", frontSelfBg) && !reads && !attrCalls);
            free(frontSelfBg);
            dispatch_semaphore_signal(done);
        });
        assert(dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) == 0);
        assert(frontSelfBgOk);

        frontmostPid = 21;
        reads = 0;
        attrCalls = 0;
        char *frontHelper = readSelection(NO, 0, CGPointZero);
        assert(frontHelper && !strcmp("", frontHelper) && !reads && !attrCalls);
        free(frontHelper);

        frontmostPid = 11;
        focusPid = 21;
        reads = 0;
        char *shortcutText = readSelection(NO, 0, CGPointZero);
        assert(shortcutText && !strcmp("", shortcutText) && !reads);
        free(shortcutText);
        focusPid = 0;

        assert(shouldIgnoreSelectionTarget(21, 21, 0));
        assert(shouldIgnoreSelectionTarget(22, 22, 0));
        assert(shouldIgnoreSelectionTarget(11, 24, 24));
        assert(shouldIgnoreSelectionTarget(11, 24, 11));
        assert(shouldIgnoreSelectionTarget(11, 0, 24));
        assert(!shouldIgnoreSelectionTarget(11, 11, 0));
        assert(!shouldIgnoreSelectionTarget(11, 11, 24));

        CFRelease(leaf);
        CFRelease(area);
        CFRelease(focus);

        NSView *parentView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)];
        NSView *childView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 50, 50)];
        NSView *siblingView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 50, 50)];
        NSWindow *dummyWindow = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 100, 100)
                                                            styleMask:NSWindowStyleMaskTitled
                                                              backing:NSBackingStoreBuffered
                                                                defer:NO];
        [parentView addSubview:childView];
        assert(wao_lookup_responder_in_view(parentView, parentView));
        assert(wao_lookup_responder_in_view(childView, parentView));
        assert(!wao_lookup_responder_in_view(siblingView, parentView));
        assert(!wao_lookup_responder_in_view(dummyWindow, parentView));
        assert(!wao_lookup_responder_in_view(nil, parentView));
        assert(!wao_lookup_responder_has_marked_text(parentView));
        assert(!wao_lookup_responder_has_marked_text(nil));

        [dummyWindow.contentView addSubview:parentView];
        dummyWindow.hasShadow = NO;
        dummyWindow.opaque = NO;
        dummyWindow.backgroundColor = NSColor.clearColor;
        wao_configure_lookup_window((__bridge void *)parentView);
        assert(dummyWindow.hasShadow == YES);
        assert(dummyWindow.opaque == YES);
        assert(dummyWindow.backgroundColor != nil &&
               ![dummyWindow.backgroundColor isEqual:NSColor.clearColor]);
        assert((dummyWindow.styleMask & NSWindowStyleMaskTitled) != 0);
        if (@available(macOS 11.0, *)) {
            assert(dummyWindow.titlebarSeparatorStyle == NSTitlebarSeparatorStyleLine);
        }

        WaoLookupEscapeContext base = {
            .isKeyDown = YES,
            .keyCode = 53,
            .modifierFlags = 0,
            .isRepeat = NO,
            .windowIsKey = YES,
            .windowMatchesEvent = YES,
            .hasAttachedSheet = NO,
            .menuTracking = NO,
            .responderInWebView = NO,
            .responderHasMarkedText = NO,
        };
        assert(wao_lookup_decide_escape(base) == WaoLookupEscapeCloseWindow);

        WaoLookupEscapeContext ctx = base;
        ctx.responderInWebView = YES;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.windowIsKey = NO;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.windowMatchesEvent = NO;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.hasAttachedSheet = YES;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.menuTracking = YES;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.responderHasMarkedText = YES;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.isRepeat = YES;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.keyCode = 36;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        ctx = base; ctx.isKeyDown = NO;
        assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);

        NSEventModifierFlags mods[] = {
            NSEventModifierFlagCommand,
            NSEventModifierFlagControl,
            NSEventModifierFlagOption,
            NSEventModifierFlagShift,
        };
        for (size_t i = 0; i < sizeof(mods) / sizeof(mods[0]); i++) {
            ctx = base;
            ctx.modifierFlags = mods[i];
            assert(wao_lookup_decide_escape(ctx) == WaoLookupEscapePassThrough);
        }

        puts("AX range, focused selection, WAO process, protected input and escape guards OK");
    }
}
