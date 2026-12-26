#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>

typedef void (*WaoPresencePowerCallback)(int event_kind);

enum {
    kWaoPresencePowerWillSleep = 1,
    kWaoPresencePowerDidWake = 2,
};

@interface WaoPresencePowerObserver : NSObject
@property(nonatomic, strong) id sleepObserver;
@property(nonatomic, strong) id wakeObserver;
@property(nonatomic, assign) WaoPresencePowerCallback callback;
@end

@implementation WaoPresencePowerObserver
+ (instancetype)shared {
    static WaoPresencePowerObserver *instance = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        instance = [WaoPresencePowerObserver new];
    });
    return instance;
}

- (void)installWithCallback:(WaoPresencePowerCallback)callback {
    self.callback = callback;
    if (self.sleepObserver || self.wakeObserver) return;
    NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
    __weak typeof(self) weakSelf = self;
    self.sleepObserver = [center
        addObserverForName:NSWorkspaceWillSleepNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification * _Nonnull note) {
        (void)note;
        WaoPresencePowerCallback cb = weakSelf.callback;
        if (cb) cb(kWaoPresencePowerWillSleep);
    }];
    self.wakeObserver = [center
        addObserverForName:NSWorkspaceDidWakeNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification * _Nonnull note) {
        (void)note;
        WaoPresencePowerCallback cb = weakSelf.callback;
        if (cb) cb(kWaoPresencePowerDidWake);
    }];
}
@end

void wao_install_presence_power_observer(WaoPresencePowerCallback callback) {
    @autoreleasepool {
        [[WaoPresencePowerObserver shared] installWithCallback:callback];
    }
}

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
