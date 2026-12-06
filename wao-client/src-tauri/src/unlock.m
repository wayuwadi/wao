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

// Only iCloud can attest to a completed upload. Other sync folders stay unconfirmed.
int wao_cloud_status(const char *path) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
        NSNumber *uploaded = nil;
        NSError *problem = nil;
        [url getResourceValue:&problem forKey:NSURLUbiquitousItemUploadingErrorKey error:NULL];
        if (problem) return -1;
        [url getResourceValue:&uploaded forKey:NSURLUbiquitousItemIsUploadedKey error:NULL];
        return uploaded.boolValue ? 1 : 0;
    }
}
