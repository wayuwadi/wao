#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <Foundation/Foundation.h>

static id readAttribute(AXUIElementRef element, CFStringRef attribute) {
    CFTypeRef value = NULL;
    AXError result = AXUIElementCopyAttributeValue(element, attribute, &value);
    return result == kAXErrorSuccess ? CFBridgingRelease(value) : nil;
}

// Called once by a user shortcut, before showing the lookup window. Never simulate Copy.
char *wao_lookup_selection(void) {
    @autoreleasepool {
        NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
        if (!AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options)) return NULL;
        if (IsSecureEventInputEnabled()) return strdup("");
        AXUIElementRef system = AXUIElementCreateSystemWide();
        AXUIElementSetMessagingTimeout(system, 0.5);
        id value = readAttribute(system, kAXFocusedUIElementAttribute);
        CFRelease(system);
        if (!value || CFGetTypeID((__bridge CFTypeRef)value) != AXUIElementGetTypeID()) return strdup("");
        AXUIElementRef element = (__bridge AXUIElementRef)value;
        pid_t pid = 0;
        if (AXUIElementGetPid(element, &pid) != kAXErrorSuccess || pid == getpid()) return strdup("");
        AXUIElementSetMessagingTimeout(element, 0.5);
        id role = readAttribute(element, kAXRoleAttribute);
        id subrole = readAttribute(element, kAXSubroleAttribute);
        if (![role isKindOfClass:NSString.class] || [subrole isEqual:@"AXSecureTextField"] ||
            [role isEqual:@"AXSecureTextField"] || [readAttribute(element, CFSTR("AXProtectedContent")) isEqual:@YES])
            return strdup("");
        NSString *text = readAttribute(element, kAXSelectedTextAttribute);
        if (![text isKindOfClass:NSString.class] || text.length > 4000 || IsSecureEventInputEnabled())
            return strdup("");
        return strdup(text.UTF8String ?: "");
    }
}
