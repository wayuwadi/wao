#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#import <stdint.h>

static NSString *const kWaoNotificationSoundIdKey = @"wao.notificationSound.id";
static NSString *const kWaoNotificationSoundVolumeKey = @"wao.notificationSound.volume";

static NSSound *sActiveNotificationSound = nil;

static NSString *waoSystemSoundName(NSString *soundId) {
    if ([soundId isEqualToString:@"glass"]) return @"Glass";
    if ([soundId isEqualToString:@"pop"]) return @"Pop";
    if ([soundId isEqualToString:@"ping"]) return @"Ping";
    if ([soundId isEqualToString:@"tink"]) return @"Tink";
    return nil;
}

static NSString *waoStoredNotificationSoundId(void) {
    NSString *stored = [[NSUserDefaults standardUserDefaults] stringForKey:kWaoNotificationSoundIdKey];
    if ([stored isKindOfClass:NSString.class] && stored.length > 0) {
        return stored;
    }
    return @"bloop";
}

static float waoStoredNotificationSoundVolume(void) {
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    id raw = [defaults objectForKey:kWaoNotificationSoundVolumeKey];
    if (raw == nil) return 1.0f;
    float value = [defaults floatForKey:kWaoNotificationSoundVolumeKey];
    if (value < 0.0f) return 0.0f;
    if (value > 1.0f) return 1.0f;
    return value;
}

void wao_set_notification_sound_preference(const char *sound_id, float volume) {
    @autoreleasepool {
        NSString *identifier = sound_id ? [NSString stringWithUTF8String:sound_id] : @"bloop";
        if (!identifier.length) identifier = @"bloop";
        float clamped = volume < 0.0f ? 0.0f : (volume > 1.0f ? 1.0f : volume);
        NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
        [defaults setObject:identifier forKey:kWaoNotificationSoundIdKey];
        [defaults setFloat:clamped forKey:kWaoNotificationSoundVolumeKey];
    }
}

UNNotificationSound *wao_notification_sound_for_center(void) {
    NSString *soundId = waoStoredNotificationSoundId();
    float volume = waoStoredNotificationSoundVolume();
    if ([soundId isEqualToString:@"none"] || volume <= 0.001f) {
        return nil;
    }
    if ([soundId isEqualToString:@"bloop"]) {
        if ([[NSBundle mainBundle] pathForResource:@"bloop" ofType:@"aiff"] != nil) {
            return [UNNotificationSound soundNamed:@"bloop.aiff"];
        }
        return UNNotificationSound.defaultSound;
    }
    NSString *systemName = waoSystemSoundName(soundId);
    if (systemName != nil) {
        NSString *fileName = [systemName stringByAppendingString:@".aiff"];
        return [UNNotificationSound soundNamed:fileName];
    }
    return UNNotificationSound.defaultSound;
}

int wao_play_notification_sound(
    const char *sound_id,
    float volume,
    const uint8_t *bloop_bytes,
    size_t bloop_len
) {
    @autoreleasepool {
        NSString *identifier = sound_id ? [NSString stringWithUTF8String:sound_id] : @"bloop";
        if (!identifier.length) identifier = @"bloop";
        float clamped = volume < 0.0f ? 0.0f : (volume > 1.0f ? 1.0f : volume);
        if ([identifier isEqualToString:@"none"] || clamped <= 0.001f) {
            dispatch_async(dispatch_get_main_queue(), ^{
                [sActiveNotificationSound stop];
                sActiveNotificationSound = nil;
            });
            return 1;
        }

        NSData *embeddedBloop = nil;
        if ([identifier isEqualToString:@"bloop"] && bloop_bytes != NULL && bloop_len > 0) {
            embeddedBloop = [NSData dataWithBytes:bloop_bytes length:bloop_len];
        }

        dispatch_async(dispatch_get_main_queue(), ^{
            [sActiveNotificationSound stop];
            sActiveNotificationSound = nil;

            NSSound *sound = nil;
            if ([identifier isEqualToString:@"bloop"]) {
                NSString *bundlePath = [[NSBundle mainBundle] pathForResource:@"bloop" ofType:@"aiff"];
                if (bundlePath != nil) {
                    sound = [[NSSound alloc] initWithContentsOfFile:bundlePath byReference:YES];
                }
                if (sound == nil && embeddedBloop != nil) {
                    sound = [[NSSound alloc] initWithData:embeddedBloop];
                }
            } else {
                NSString *systemName = waoSystemSoundName(identifier);
                if (systemName != nil) {
                    NSSound *named = [NSSound soundNamed:systemName];
                    sound = [named copy] ?: named;
                }
            }

            if (sound == nil) {
                return;
            }
            sound.volume = clamped;
            sActiveNotificationSound = sound;
            [sound play];
        });
        return 1;
    }
}
