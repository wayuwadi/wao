#import <LocalAuthentication/LocalAuthentication.h>

// Called only from a blocking worker. macOS owns both Touch ID and password fallback.
static int confirm_owner(NSString *reason, dispatch_time_t deadline) {
    @autoreleasepool {
        LAContext *context = [[LAContext alloc] init];
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        __block BOOL ok = NO;
        [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication
                localizedReason:reason
                          reply:^(BOOL success, NSError *error) {
            (void)error;
            ok = success;
            dispatch_semaphore_signal(ready);
        }];
        if (dispatch_semaphore_wait(ready, deadline) != 0) {
            [context invalidate];
            return 0;
        }
        return ok ? 1 : 0;
    }
}

int wao_unlock(void) {
    return confirm_owner(@"解锁此 Mac 上的 WAO 资料", DISPATCH_TIME_FOREVER);
}

int wao_confirm_cli_grant(const char *member, int scope) {
    @autoreleasepool {
        NSString *template = scope == 1
            ? @"允许本机 CLI 长期读取账号身份并公开发布 HTML 页面，可归属到可见项目（账号 %@）"
            : scope == 2
                ? @"允许本机 CLI 长期查看、创建、更新和按需分享你的 WAO 画板（账号 %@）"
                : @"允许本机 CLI 长期查询和创建小记及可见项目待办，读取身份和项目列表（账号 %@）";
        NSString *reason = [NSString stringWithFormat:template,
            [NSString stringWithUTF8String:member]];
        return confirm_owner(reason, dispatch_time(DISPATCH_TIME_NOW, 45 * NSEC_PER_SEC));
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
