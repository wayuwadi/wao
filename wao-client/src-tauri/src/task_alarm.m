#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#import <stdatomic.h>
#import <string.h>

// macOS normally suppresses banners for the foreground application.
extern void wao_open_chat_alert(const char *scope, const char *room);
@interface WAOAlarmDelegate : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation WAOAlarmDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
        didReceiveNotificationResponse:(UNNotificationResponse *)response
        withCompletionHandler:(void (^)(void))done {
    NSDictionary *info = response.notification.request.content.userInfo;
    if ([response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier] &&
        [info[@"scope"] isKindOfClass:NSString.class] && [info[@"room"] isKindOfClass:NSString.class]) {
        wao_open_chat_alert([info[@"scope"] UTF8String], [info[@"room"] UTF8String]);
    }
    done();
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))reply {
    UNNotificationPresentationOptions options = UNNotificationPresentationOptionSound;
    if (@available(macOS 11, *)) options |= UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList;
    reply(options);
}
@end

void wao_alarm_setup(void) {
    if (!NSBundle.mainBundle.bundleIdentifier) return;
    static WAOAlarmDelegate *delegate;
    delegate = [WAOAlarmDelegate new];
    UNUserNotificationCenter.currentNotificationCenter.delegate = delegate;
}

static BOOL timedOut(dispatch_semaphore_t signal) {
    return dispatch_semaphore_wait(signal, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC)) != 0;
}

static const UNAuthorizationOptions chatOptions =
    UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;

API_AVAILABLE(macos(13.0))
static BOOL writeChatBadge(UNUserNotificationCenter *center, NSInteger count) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block BOOL applied = NO;
    [center setBadgeCount:count withCompletionHandler:^(NSError *error) {
        applied = error == nil;
        dispatch_semaphore_signal(done);
    }];
    return !timedOut(done) && applied;
}

static void writeDockTile(NSInteger count) {
    NSApp.dockTile.badgeLabel = count > 0 ? @(count).stringValue : nil;
}

void wao_chat_badge(long long unread) {
    if (@available(macOS 13.0, *)) {
        static dispatch_queue_t queue;
        static dispatch_once_t initQueue, requestPermission;
        static atomic_ulong revision;
        static NSInteger latestCount;
        dispatch_once(&initQueue, ^{
            queue = dispatch_queue_create("cn.wayuwa.wao.chat-badge", DISPATCH_QUEUE_SERIAL);
        });
        unsigned long request = atomic_fetch_add(&revision, 1) + 1;
        dispatch_async(queue, ^{
            if (request != atomic_load(&revision)) return;
            latestCount = unread;
            UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
            if (unread > 0) {
                dispatch_once(&requestPermission, ^{
                    [center requestAuthorizationWithOptions:chatOptions completionHandler:^(BOOL allowed, NSError *error) {
                        if (allowed && !error) {
                            dispatch_async(queue, ^{ writeChatBadge(center, latestCount); });
                        }
                    }];
                });
            }
            // Keep AppKit as a fallback when Notification Center does not apply the count.
            if (writeChatBadge(center, unread) || request != atomic_load(&revision)) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                if (request == atomic_load(&revision)) writeDockTile(unread);
            });
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), queue, ^{
                if (request == atomic_load(&revision)) writeChatBadge(center, unread);
            });
        });
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{ writeDockTile(unread); });
    }
}

int wao_chat_alert(const char *scope, const char *room, const char *title) {
    @autoreleasepool {
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = [NSString stringWithUTF8String:title];
        content.body = @"收到新消息";
        content.sound = UNNotificationSound.defaultSound;
        content.userInfo = @{@"scope": @(scope), @"room": @(room)};
        NSString *key = [NSString stringWithFormat:@"chat.%s.%s", scope, room];
        UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:key content:content trigger:nil];
        dispatch_semaphore_t signal = dispatch_semaphore_create(0);
        __block BOOL saved = NO;
        [center requestAuthorizationWithOptions:chatOptions
            completionHandler:^(BOOL allowed, NSError *error) {
                if (!allowed) { dispatch_semaphore_signal(signal); return; }
                [center addNotificationRequest:request withCompletionHandler:^(NSError *err) {
                    saved = !err;
                    dispatch_semaphore_signal(signal);
                }];
            }];
        return !timedOut(signal) && saved;
    }
}

// Runs serially on a blocking worker. Pending requests are the only Mac alarm store.
static NSDictionary *alarms(UNUserNotificationCenter *center, NSString *scope, NSDictionary *input) {
    dispatch_semaphore_t signal = dispatch_semaphore_create(0);
    __block NSArray<UNNotificationRequest *> *pending;
    [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray *requests) {
        pending = requests;
        dispatch_semaphore_signal(signal);
    }];
    NSDictionary *timeout = @{@"error": @"系统通知响应较慢，请重新读取闹钟"};
    if (timedOut(signal)) return timeout;
    NSMutableDictionary *items = [NSMutableDictionary dictionary];
    for (UNNotificationRequest *request in pending) {
        if ([request.identifier hasPrefix:scope] && request.content.userInfo[@"at"])
            items[[request.identifier substringFromIndex:scope.length]] = request.content.userInfo[@"at"];
    }
    NSString *key = input[@"key"];
    if (!key) return @{@"items": items};
    NSNumber *at = input[@"at"], *expected = input[@"expected"];
    if (![key isKindOfClass:NSString.class] || !key.length || key.length > 512 ||
        ![at isKindOfClass:NSNumber.class] || ![expected isKindOfClass:NSNumber.class])
        return @{@"error": @"闹钟参数无效"};
    NSArray *pair = [NSJSONSerialization JSONObjectWithData:[key dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    if (![pair isKindOfClass:NSArray.class] || pair.count != 2 || ![pair[0] isKindOfClass:NSString.class] ||
        (pair[1] != NSNull.null && ![pair[1] isKindOfClass:NSString.class]) || at.longLongValue > 8640000000000000LL)
        return @{@"error": @"闹钟目标或时间无效"};
    if ([items[key] longLongValue] != expected.longLongValue)
        return @{@"error": @"闹钟已变化，请重新打开后确认", @"items": items};
    NSString *identifier = [scope stringByAppendingString:key];
    if (at.longLongValue == 0) {
        [center removePendingNotificationRequestsWithIdentifiers:@[identifier]];
        [items removeObjectForKey:key];
        return @{@"items": items};
    }
    NSString *title = input[@"title"];
    if (![title isKindOfClass:NSString.class] || !title.length || title.length > 512)
        return @{@"error": @"请检查任务标题"};
    __block BOOL allowed = NO;
    [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                          completionHandler:^(BOOL granted, NSError *error) {
        allowed = granted && !error;
        dispatch_semaphore_signal(signal);
    }];
    // The user may take time to answer the first system prompt.
    if (dispatch_semaphore_wait(signal, dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_SEC))) return timeout;
    if (!allowed) return @{@"error": @"请在系统设置 → 通知 → WAO Mac 中允许通知，再重试"};
    NSTimeInterval delay = at.doubleValue / 1000 - NSDate.date.timeIntervalSince1970;
    if (delay < 1) return @{@"error": @"请选择未来的时间"};
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = [input[@"child"] isEqual:@YES] ? @"子任务闹钟" : @"任务闹钟";
    content.body = title;
    content.sound = UNNotificationSound.defaultSound;
    content.userInfo = @{@"at": at};
    UNTimeIntervalNotificationTrigger *trigger = [UNTimeIntervalNotificationTrigger triggerWithTimeInterval:delay repeats:NO];
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:identifier content:content trigger:trigger];
    __block BOOL saved = NO;
    [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
        saved = !error;
        dispatch_semaphore_signal(signal);
    }];
    if (timedOut(signal)) return timeout;
    if (!saved) return @{@"error": @"Mac 未能设置通知，请重试"};
    items[key] = at;
    return @{@"items": items};
}

char *wao_task_alarm(const char *prefix, const char *json) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:json length:strlen(json)];
        NSDictionary *input = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![input isKindOfClass:NSDictionary.class]) return NULL;
        if (!NSBundle.mainBundle.bundleIdentifier) return NULL;
        NSDictionary *result = alarms(UNUserNotificationCenter.currentNotificationCenter,
                                      [NSString stringWithUTF8String:prefix], input);
        NSData *output = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        return output ? strdup([[NSString alloc] initWithData:output encoding:NSUTF8StringEncoding].UTF8String) : NULL;
    }
}
