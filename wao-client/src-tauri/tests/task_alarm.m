// clang -fobjc-arc -framework Foundation -framework UserNotifications tests/task_alarm.m -o /tmp/wao-alarm-test
#import "../src/task_alarm.m"
#import <assert.h>

// Use real request, sound and trigger objects without prompting for system permission.
@interface TestCenter : NSObject
@property(nonatomic) BOOL allowed;
@property(nonatomic, strong) NSMutableDictionary<NSString *, UNNotificationRequest *> *requests;
@end
@implementation TestCenter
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

int main(void) {
    @autoreleasepool {
        TestCenter *fake = [TestCenter new];
        fake.requests = [NSMutableDictionary dictionary];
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
