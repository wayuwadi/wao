#import <AppKit/AppKit.h>
#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>
#import <stdint.h>
#import <stdlib.h>
#import <string.h>

// STRICTLY READ-ONLY macOS EventKit bridge.
// Never writes, edits, deletes, or responds to any system calendar event.
// Never reads event notes/descriptions or attendee lists.

static EKEventStore *shared_store(void) {
    static EKEventStore *store = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        store = [[EKEventStore alloc] init];
    });
    return store;
}

static char *copy_json_string(id obj, const char *fallback) {
    if (!obj) return strdup(fallback);
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
    if (!data || err) return strdup(fallback);
    NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (!str) return strdup(fallback);
    return strdup([str UTF8String]);
}

// 0 = not_determined, 1 = restricted, 2 = denied, 3 = authorized
int wao_eventkit_auth_status(void) {
    @autoreleasepool {
        EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
        switch (status) {
            case EKAuthorizationStatusNotDetermined:
                return 0;
            case EKAuthorizationStatusRestricted:
                return 1;
            case EKAuthorizationStatusDenied:
                return 2;
            default:
                // EKAuthorizationStatusAuthorized == EKAuthorizationStatusFullAccess == 3.
                // macOS 14+ EKAuthorizationStatusWriteOnly == 4 does not grant read access.
                return ((NSInteger)status == 3) ? 3 : 2;
        }
    }
}

int wao_eventkit_request_access(void) {
    @autoreleasepool {
        int current = wao_eventkit_auth_status();
        if (current == 3) return 3;
        EKEventStore *store = shared_store();
        dispatch_semaphore_t signal = dispatch_semaphore_create(0);
        if (@available(macOS 14.0, *)) {
            [store requestFullAccessToEventsWithCompletion:^(BOOL granted, NSError *error) {
                (void)granted;
                (void)error;
                dispatch_semaphore_signal(signal);
            }];
        } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            [store requestAccessToEntityType:EKEntityTypeEvent completion:^(BOOL granted, NSError *error) {
                (void)granted;
                (void)error;
                dispatch_semaphore_signal(signal);
            }];
#pragma clang diagnostic pop
        }
        dispatch_semaphore_wait(signal, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC));
        int after = wao_eventkit_auth_status();
        if (after == 3) {
            [store reset];
        }
        return after;
    }
}

static NSString *color_hex_from_calendar(EKCalendar *cal) {
    NSColor *nsColor = nil;
    if (cal.CGColor != NULL) {
        nsColor = [NSColor colorWithCGColor:cal.CGColor];
    }
    if (!nsColor && cal.color) {
        nsColor = cal.color;
    }
    if (!nsColor) return @"#0E8A78";
    NSColor *srgb = [nsColor colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
    if (!srgb) return @"#0E8A78";
    int r = (int)llround(fmax(0.0, fmin(1.0, srgb.redComponent)) * 255.0);
    int g = (int)llround(fmax(0.0, fmin(1.0, srgb.greenComponent)) * 255.0);
    int b = (int)llround(fmax(0.0, fmin(1.0, srgb.blueComponent)) * 255.0);
    return [NSString stringWithFormat:@"#%02X%02X%02X", r, g, b];
}

static NSString *calendar_type_name(EKCalendarType type) {
    switch (type) {
        case EKCalendarTypeLocal: return @"local";
        case EKCalendarTypeCalDAV: return @"caldav";
        case EKCalendarTypeExchange: return @"exchange";
        case EKCalendarTypeSubscription: return @"subscription";
        case EKCalendarTypeBirthday: return @"birthday";
        default: return @"unknown";
    }
}

char *wao_eventkit_list_calendars(void) {
    @autoreleasepool {
        if (wao_eventkit_auth_status() != 3) {
            return strdup("[]");
        }
        EKEventStore *store = shared_store();
        NSArray<EKCalendar *> *calendars = [store calendarsForEntityType:EKEntityTypeEvent];
        NSMutableArray *result = [NSMutableArray arrayWithCapacity:calendars.count];
        for (EKCalendar *cal in calendars) {
            if (!cal.calendarIdentifier || cal.calendarIdentifier.length == 0) continue;
            [result addObject:@{
                @"id": cal.calendarIdentifier,
                @"title": cal.title ?: @"未命名日历",
                @"sourceTitle": cal.source.title ?: @"本机日历",
                @"colorHex": color_hex_from_calendar(cal),
                @"type": calendar_type_name(cal.type),
            }];
        }
        return copy_json_string(result, "[]");
    }
}

static NSDate *parse_iso_bound(const char *raw, BOOL is_end_bound, NSTimeZone *shanghaiTz) {
    if (!raw || raw[0] == '\0') return nil;
    NSString *str = [[NSString stringWithUTF8String:raw] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (str.length == 0) return nil;

    // Date-only YYYY-MM-DD in Asia/Shanghai
    if (str.length == 10) {
        NSDateFormatter *df = [[NSDateFormatter alloc] init];
        df.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
        df.timeZone = shanghaiTz;
        df.dateFormat = @"yyyy-MM-dd";
        NSDate *dayStart = [df dateFromString:str];
        if (!dayStart) return nil;
        if (!is_end_bound) return dayStart;
        NSCalendar *greg = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
        greg.timeZone = shanghaiTz;
        return [greg dateByAddingUnit:NSCalendarUnitDay value:1 toDate:dayStart options:0];
    }

    NSISO8601DateFormatter *iso = [[NSISO8601DateFormatter alloc] init];
    iso.formatOptions = NSISO8601DateFormatWithInternetDateTime | NSISO8601DateFormatWithFractionalSeconds;
    NSDate *parsed = [iso dateFromString:str];
    if (parsed) return parsed;
    iso.formatOptions = NSISO8601DateFormatWithInternetDateTime;
    parsed = [iso dateFromString:str];
    if (parsed) return parsed;

    NSDateFormatter *localDf = [[NSDateFormatter alloc] init];
    localDf.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
    localDf.timeZone = shanghaiTz;
    localDf.dateFormat = str.length >= 19 ? @"yyyy-MM-dd'T'HH:mm:ss" : @"yyyy-MM-dd'T'HH:mm";
    return [localDf dateFromString:str];
}

static NSString *availability_to_busy(EKEvent *event) {
    switch (event.availability) {
        case EKEventAvailabilityFree:
            return @"FREE";
        case EKEventAvailabilityTentative:
            return @"UNKNOWN";
        case EKEventAvailabilityBusy:
        case EKEventAvailabilityUnavailable:
            return @"BUSY";
        case EKEventAvailabilityNotSupported:
        default:
            return event.isAllDay ? @"UNKNOWN" : @"BUSY";
    }
}

char *wao_eventkit_list_events(const char *calendar_ids_json, const char *from_iso, const char *to_iso) {
    @autoreleasepool {
        if (wao_eventkit_auth_status() != 3 || !calendar_ids_json) {
            return strdup("[]");
        }
        NSData *idsData = [NSData dataWithBytes:calendar_ids_json length:strlen(calendar_ids_json)];
        id parsedIds = [NSJSONSerialization JSONObjectWithData:idsData options:0 error:nil];
        if (![parsedIds isKindOfClass:[NSArray class]]) {
            return strdup("[]");
        }
        NSMutableSet<NSString *> *allowedIds = [NSMutableSet set];
        for (id item in (NSArray *)parsedIds) {
            if ([item isKindOfClass:[NSString class]] && ((NSString *)item).length > 0) {
                [allowedIds addObject:(NSString *)item];
            }
        }
        // Strict whitelist: never read all calendars when list is empty.
        if (allowedIds.count == 0) {
            return strdup("[]");
        }

        NSTimeZone *shanghaiTz = [NSTimeZone timeZoneWithName:@"Asia/Shanghai"];
        if (!shanghaiTz) shanghaiTz = [NSTimeZone localTimeZone];
        NSDate *startDate = parse_iso_bound(from_iso, NO, shanghaiTz);
        NSDate *endDate = parse_iso_bound(to_iso, YES, shanghaiTz);
        if (!startDate || !endDate || [endDate compare:startDate] != NSOrderedDescending) {
            return strdup("[]");
        }

        EKEventStore *store = shared_store();
        NSArray<EKCalendar *> *allCalendars = [store calendarsForEntityType:EKEntityTypeEvent];
        NSMutableArray<EKCalendar *> *selectedCalendars = [NSMutableArray array];
        for (EKCalendar *cal in allCalendars) {
            if (cal.calendarIdentifier && [allowedIds containsObject:cal.calendarIdentifier]) {
                [selectedCalendars addObject:cal];
            }
        }
        if (selectedCalendars.count == 0) {
            return strdup("[]");
        }

        NSPredicate *predicate = [store predicateForEventsWithStartDate:startDate
                                                                endDate:endDate
                                                              calendars:selectedCalendars];
        NSArray<EKEvent *> *events = [store eventsMatchingPredicate:predicate];

        NSDateFormatter *dtFmt = [[NSDateFormatter alloc] init];
        dtFmt.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
        dtFmt.timeZone = shanghaiTz;
        dtFmt.dateFormat = @"yyyy-MM-dd'T'HH:mm";

        NSDateFormatter *dayFmt = [[NSDateFormatter alloc] init];
        dayFmt.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
        dayFmt.timeZone = shanghaiTz;
        dayFmt.dateFormat = @"yyyy-MM-dd";

        NSCalendar *greg = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
        greg.timeZone = shanghaiTz;

        NSMutableArray *result = [NSMutableArray arrayWithCapacity:events.count];
        for (EKEvent *ev in events) {
            if (ev.status == EKEventStatusCanceled) continue;
            if (!ev.startDate || !ev.endDate) continue;
            NSString *calId = ev.calendar.calendarIdentifier;
            if (!calId || ![allowedIds containsObject:calId]) continue;

            NSString *startStr;
            NSString *endStr;
            if (ev.isAllDay) {
                NSString *startDay = [dayFmt stringFromDate:ev.startDate];
                NSDate *endNextDay = [greg dateByAddingUnit:NSCalendarUnitDay value:1 toDate:ev.endDate options:0];
                NSString *endDay = [dayFmt stringFromDate:endNextDay ?: ev.endDate];
                startStr = [NSString stringWithFormat:@"%@T00:00", startDay];
                endStr = [NSString stringWithFormat:@"%@T00:00", endDay];
            } else {
                startStr = [dtFmt stringFromDate:ev.startDate];
                endStr = [dtFmt stringFromDate:ev.endDate];
            }

            NSString *uid = ev.eventIdentifier;
            if (!uid || uid.length == 0) uid = ev.calendarItemExternalIdentifier;
            if (!uid || uid.length == 0) uid = ev.calendarItemIdentifier;
            if (!uid || uid.length == 0) uid = [[NSUUID UUID] UUIDString];

            NSString *urlStr = ev.URL.absoluteString ?: @"";

            // Strictly minimal fields ONLY — never touch ev.notes or ev.attendees!
            [result addObject:@{
                @"uid": uid,
                @"calendarId": calId,
                @"title": ev.title ?: @"",
                @"start": startStr ?: @"",
                @"end": endStr ?: @"",
                @"allDay": @(ev.isAllDay),
                @"location": ev.location ?: @"",
                @"url": urlStr,
                @"busy": availability_to_busy(ev),
            }];
        }
        return copy_json_string(result, "[]");
    }
}

typedef void (*wao_eventkit_changed_cb)(void);
static wao_eventkit_changed_cb g_eventkit_changed_cb = NULL;
static dispatch_queue_t g_eventkit_debounce_queue = nil;
static uint64_t g_eventkit_change_gen = 0;

void wao_eventkit_start_observer(wao_eventkit_changed_cb callback) {
    g_eventkit_changed_cb = callback;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        g_eventkit_debounce_queue = dispatch_queue_create("cn.wayuwa.wao.eventkit.debounce", DISPATCH_QUEUE_SERIAL);
        EKEventStore *store = shared_store();
        [[NSNotificationCenter defaultCenter]
            addObserverForName:EKEventStoreChangedNotification
                        object:store
                         queue:nil
                    usingBlock:^(NSNotification *note) {
                        (void)note;
                        dispatch_async(g_eventkit_debounce_queue, ^{
                            g_eventkit_change_gen += 1;
                            uint64_t token = g_eventkit_change_gen;
                            dispatch_after(
                                dispatch_time(DISPATCH_TIME_NOW, (int64_t)(800 * NSEC_PER_MSEC)),
                                g_eventkit_debounce_queue,
                                ^{
                                    if (token != g_eventkit_change_gen) return;
                                    wao_eventkit_changed_cb cb = g_eventkit_changed_cb;
                                    if (cb) cb();
                                }
                            );
                        });
                    }];
    });
}

int wao_eventkit_open_settings(void) {
    @autoreleasepool {
        NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars"];
        if (!url) return 0;
        if ([NSThread isMainThread]) {
            return [[NSWorkspace sharedWorkspace] openURL:url] ? 1 : 0;
        }
        __block BOOL opened = NO;
        dispatch_sync(dispatch_get_main_queue(), ^{
            opened = [[NSWorkspace sharedWorkspace] openURL:url];
        });
        return opened ? 1 : 0;
    }
}
