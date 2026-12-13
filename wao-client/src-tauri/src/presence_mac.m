#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>

// Read only the elapsed idle interval. No event tap or input contents.
int wao_desktop_idle_seconds(void) {
    @autoreleasepool {
        NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
        if (!session) return -2;
        if ([session[@"CGSSessionScreenIsLocked"] boolValue] ||
            ![session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue] ||
            CGDisplayIsAsleep(CGMainDisplayID())) return -1;
        double seconds = CGEventSourceSecondsSinceLastEventType(
            kCGEventSourceStateHIDSystemState, kCGAnyInputEventType);
        if (!isfinite(seconds) || seconds < 0) return -2;
        return (int)MIN(seconds, 300);
    }
}
