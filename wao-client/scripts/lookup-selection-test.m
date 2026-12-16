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
#define AXUIElementGetPid(node, out) (*(out) = (foreign && (node) == leaf) ? 12 : 11, kAXErrorSuccess)
#define AXUIElementCopyElementAtPosition(app,x,y,out) (*(out) = (AXUIElementRef)CFRetain(leaf), kAXErrorSuccess)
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
        secureInput = YES; check("", YES);
        CFRelease(leaf);
        CFRelease(area);
        CFRelease(focus);
        puts("AX range, focused selection and protected input guards OK");
    }
}
