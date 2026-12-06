#import <LocalAuthentication/LocalAuthentication.h>

// Called only from a blocking worker. macOS owns both Touch ID and password fallback.
int wao_unlock(void) {
    @autoreleasepool {
        LAContext *context = [[LAContext alloc] init];
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        __block BOOL ok = NO;
        [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication
                localizedReason:@"解锁此 Mac 上的 WAO 资料"
                          reply:^(BOOL success, NSError *error) {
            (void)error;
            ok = success;
            dispatch_semaphore_signal(ready);
        }];
        dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
        return ok ? 1 : 0;
    }
}
