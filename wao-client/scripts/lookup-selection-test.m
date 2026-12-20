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
static pid_t focusPid;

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
            char *text = readSelection(NO, waoPid, CGPointZero);
            assert(text && !strcmp("", text) && !reads);
            free(text);
        }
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
        puts("AX range, focused selection, WAO process and protected input guards OK");
    }
}
