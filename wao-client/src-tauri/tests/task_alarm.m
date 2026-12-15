// clang -fobjc-arc -framework AppKit -framework UserNotifications tests/task_alarm.m -o /tmp/wao-alarm-test
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
static NSApplication *testApp;
#define NSApp testApp
#import "../src/task_alarm.m"
#undef NSApp
void wao_open_chat_alert(const char *scope, const char *room) {}
#import <assert.h>

// Use real request, sound and trigger objects without prompting for system permission.
@interface TestCenter : NSObject
@property(nonatomic) BOOL allowed;
@property(nonatomic, copy) NSString *badgeLabel;
@property(nonatomic) NSInteger count;
@property(nonatomic, copy) void (^delayed)(NSError *);
@property(nonatomic, strong) NSMutableDictionary<NSString *, UNNotificationRequest *> *requests;
@end
@implementation TestCenter
- (id)dockTile { return self; }
- (void)display {}
- (void)setBadgeCount:(NSInteger)count withCompletionHandler:(void (^)(NSError *))reply {
    self.count = count;
    if (count == 1) self.delayed = reply;
    else reply(nil);
}
- (void)getPendingNotificationRequestsWithCompletionHandler:(void (^)(NSArray *))reply {
    reply(self.requests.allValues);
}
- (void)requestAuthorizationWithOptions:(UNAuthorizationOptions)options completionHandler:(void (^)(BOOL, NSError *))reply {
    assert(options & UNAuthorizationOptionAlert);
    assert(options & UNAuthorizationOptionSound);
    reply(self.allowed, nil);
}
- (void)addNotificationRequest:(UNNotificationRequest *)request withCompletionHandler:(void (^)(NSError *))reply {
    self.requests[request.identifier] = request;
    reply(nil);
}
- (void)removePendingNotificationRequestsWithIdentifiers:(NSArray *)keys {
    [self.requests removeObjectsForKeys:keys];
}
@end

static void drainMainQueue(void) {
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
}

static void testBadge(TestCenter *fake) {
    testApp = (id)fake;
    Method method = class_getClassMethod(UNUserNotificationCenter.class, @selector(currentNotificationCenter));
    IMP stub = imp_implementationWithBlock(^id(id receiver) { return fake; });
    IMP original = method_setImplementation(method, stub);
    wao_chat_badge(1);
    drainMainQueue();
    assert([fake.badgeLabel isEqual:@"1"]);
    wao_chat_badge(0);
    drainMainQueue();
    assert(!fake.badgeLabel && fake.count == 0);
    if (@available(macOS 13.0, *)) {
        assert(fake.delayed);
        fake.count = 1;
        fake.delayed(nil);
        fake.delayed = nil;
        drainMainQueue();
        assert(!fake.badgeLabel && fake.count == 0);
    }
    method_setImplementation(method, original);
    imp_removeBlock(stub);
}

int main(void) {
    @autoreleasepool {
        TestCenter *fake = [TestCenter new];
        fake.requests = [NSMutableDictionary dictionary];
        testBadge(fake);
        UNUserNotificationCenter *center = (id)fake;
        NSString *key = @"[\"parent\",\"child\"]";
        NSNumber *at = @((long long)(NSDate.date.timeIntervalSince1970 + 600) * 1000);
        NSMutableDictionary *input = [@{@"key":key, @"at":at, @"expected":@0, @"title":@"校对", @"child":@YES} mutableCopy];
        assert(alarms(center, @"a.", input)[@"error"] && !fake.requests.count);
        fake.allowed = YES;
        assert([alarms(center, @"a.", input)[@"items"][key] isEqual:at]);
        UNNotificationRequest *request = fake.requests.allValues.firstObject;
        assert([request.content.title isEqual:@"子任务闹钟"] && request.content.sound);
        assert(!request.trigger.repeats && [request.trigger isKindOfClass:UNTimeIntervalNotificationTrigger.class]);
        assert(!alarms(center, @"b.", @{})[@"items"][key]);
        assert(alarms(center, @"a.", input)[@"error"]);
        input[@"expected"] = at;
        input[@"at"] = @(at.longLongValue + 60000);
        assert([alarms(center, @"a.", input)[@"items"][key] isEqual:input[@"at"]]);
        assert(fake.requests.count == 1);
        input[@"expected"] = input[@"at"];
        input[@"at"] = @0;
        assert(!alarms(center, @"a.", input)[@"error"] && !fake.requests.count);
    }
}
