#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <AppKit/AppKit.h>

static id readAttribute(AXUIElementRef element, CFStringRef attribute) {
    CFTypeRef value = NULL;
    AXError result = AXUIElementCopyAttributeValue(element, attribute, &value);
    return result == kAXErrorSuccess ? CFBridgingRelease(value) : nil;
}

// Read AX only for an explicit shortcut or an opted-in selection gesture.
static char *readSelection(BOOL prompt, pid_t expected) {
    @autoreleasepool {
        NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
        if (!(prompt ? AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options) : AXIsProcessTrusted())) return NULL;
        if (IsSecureEventInputEnabled()) return strdup("");
        AXUIElementRef system = AXUIElementCreateSystemWide();
        AXUIElementSetMessagingTimeout(system, 0.5);
        id value = readAttribute(system, kAXFocusedUIElementAttribute);
        CFRelease(system);
        if (!value || CFGetTypeID((__bridge CFTypeRef)value) != AXUIElementGetTypeID()) return strdup("");
        AXUIElementRef element = (__bridge AXUIElementRef)value;
        pid_t pid = 0;
        if (AXUIElementGetPid(element, &pid) != kAXErrorSuccess || pid == getpid() || (expected && pid != expected)) return strdup("");
        AXUIElementSetMessagingTimeout(element, 0.5);
        id role = readAttribute(element, kAXRoleAttribute);
        id subrole = readAttribute(element, kAXSubroleAttribute);
        if (![role isKindOfClass:NSString.class] || [subrole isEqual:@"AXSecureTextField"] ||
            [role isEqual:@"AXSecureTextField"] || [readAttribute(element, CFSTR("AXProtectedContent")) isEqual:@YES])
            return strdup("");
        NSString *text = readAttribute(element, kAXSelectedTextAttribute);
        if (![text isKindOfClass:NSString.class] || text.length > 4000 || IsSecureEventInputEnabled())
            return strdup("");
        return strdup(text.UTF8String ?: "");
    }
}

char *wao_lookup_selection(void) {
    return readSelection(YES, 0);
}

// AppKit owns the non-activating panel. No selected text crosses the bridge until a click.
typedef void (*WaoAction)(uint64_t, const char *, const char *);
@interface WaoLookupButton : NSButton
@end
@implementation WaoLookupButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

@interface WaoLookupBar : NSObject
@property(nonatomic, strong) NSPanel *panel;
@property(nonatomic, strong) id mouse;
@property(nonatomic, strong) id local;
@property(nonatomic, strong) id activation;
@property(nonatomic, copy) NSString *selection;
@property(nonatomic) NSPoint origin;
@property(nonatomic) BOOL tracking;
@property(nonatomic) NSUInteger revision;
@property(nonatomic) uint64_t token;
@property(nonatomic) WaoAction callback;
@end

@implementation WaoLookupBar
- (void)hide {
    self.revision++;
    self.tracking = NO;
    self.selection = nil;
    [self.panel orderOut:nil];
}
- (void)stop {
    [self hide];
    if (self.mouse) [NSEvent removeMonitor:self.mouse];
    if (self.local) [NSEvent removeMonitor:self.local];
    if (self.activation) [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self.activation];
    self.mouse = self.local = self.activation = nil;
}
- (void)clicked:(NSButton *)button {
    NSString *text = self.selection;
    [self hide];
    if (!text.length || IsSecureEventInputEnabled() || !AXIsProcessTrusted()) return;
    if (button.tag == 3) {
        NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
        [pasteboard clearContents];
        [pasteboard setString:text forType:NSPasteboardTypeString];
        return;
    }
    NSString *action = @[@"translate", @"explain", @"save"][button.tag];
    self.callback(self.token, action.UTF8String, text.UTF8String);
}
- (NSPanel *)makePanel {
    NSRect frame = NSMakeRect(0, 0, 308, 40);
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.hidesOnDeactivate = NO;
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorTransient |
        NSWindowCollectionBehaviorIgnoresCycle;
    NSVisualEffectView *surface = [[NSVisualEffectView alloc] initWithFrame:frame];
    surface.material = NSVisualEffectMaterialPopover;
    surface.state = NSVisualEffectStateActive;
    surface.wantsLayer = YES;
    surface.layer.cornerRadius = 10;
    surface.layer.masksToBounds = YES;
    panel.contentView = surface;
    NSArray *titles = @[@"翻译", @"解释", @"保存", @"复制"];
    NSArray *symbols = @[@"character.bubble", @"lightbulb", @"bookmark", @"doc.on.doc"];
    NSArray *tips = @[@"查词或翻译", @"用 AI 解释选中文字", @"翻译并保存到我的单词本", @"复制原文"];
    for (NSInteger i = 0; i < 4; i++) {
        WaoLookupButton *button = [[WaoLookupButton alloc] initWithFrame:NSMakeRect(6 + i*74, 4, 74, 32)];
        button.bordered = NO;
        button.title = titles[i];
        button.toolTip = tips[i];
        button.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
        button.image = [NSImage imageWithSystemSymbolName:symbols[i] accessibilityDescription:nil];
        button.imagePosition = NSImageLeading;
        button.tag = i;
        button.target = self;
        button.action = @selector(clicked:);
        [surface addSubview:button];
    }
    return panel;
}
- (void)showAt:(NSPoint)point {
    NSScreen *screen = nil;
    for (NSScreen *candidate in NSScreen.screens)
        if (NSPointInRect(point, candidate.frame)) { screen = candidate; break; }
    if (!screen) { [self hide]; return; }
    if (!self.panel) self.panel = [self makePanel];
    NSRect bounds = NSInsetRect(screen.visibleFrame, 6, 6);
    NSSize size = self.panel.frame.size;
    CGFloat x = MAX(NSMinX(bounds), MIN(point.x - size.width/2, NSMaxX(bounds) - size.width));
    CGFloat y = point.y - size.height - 12;
    if (y < NSMinY(bounds)) y = point.y + 18;
    [self.panel setFrameOrigin:NSMakePoint(x, MIN(y, NSMaxY(bounds) - size.height))];
    [self.panel orderFrontRegardless];
    NSUInteger stamp = self.revision;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (self.revision == stamp) [self hide];
    });
}
- (void)event:(NSEvent *)event {
    NSPoint end = NSEvent.mouseLocation;
    if (event.type != NSEventTypeLeftMouseUp) {
        [self hide];
        if (event.type == NSEventTypeLeftMouseDown) {
            self.origin = end;
            self.tracking = YES;
        }
        return;
    }
    if (!self.tracking) return;
    self.tracking = NO;
    if (event.clickCount < 2 && hypot(end.x - self.origin.x, end.y - self.origin.y) < 3) return;
    pid_t pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    if (pid <= 0 || pid == getpid()) return;
    NSUInteger stamp = ++self.revision;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 95*NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (stamp != self.revision) return;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            char *raw = readSelection(NO, pid);
            if (!raw) return;
            NSString *text = [NSString stringWithUTF8String:raw];
            free(raw);
            if (![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self.revision != stamp || NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != pid) return;
                self.selection = text;
                [self showAt:end];
            });
        });
    });
}
- (void)start {
    __weak typeof(self) weak = self;
    self.mouse = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown |
        NSEventMaskLeftMouseUp | NSEventMaskRightMouseDown | NSEventMaskScrollWheel
        handler:^(NSEvent *event) { [weak event:event]; }];
    self.local = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown |
        NSEventMaskRightMouseDown | NSEventMaskScrollWheel handler:^NSEvent *(NSEvent *event) {
        if (event.window != weak.panel) [weak hide];
        return event;
    }];
    self.activation = [NSWorkspace.sharedWorkspace.notificationCenter
        addObserverForName:NSWorkspaceDidActivateApplicationNotification object:nil queue:NSOperationQueue.mainQueue
        usingBlock:^(NSNotification *__unused note) { [weak hide]; }];
}
@end

void wao_lookup_monitor(uint64_t token, WaoAction callback) {
    dispatch_async(dispatch_get_main_queue(), ^{
        static WaoLookupBar *bar;
        [bar stop];
        bar = nil;
        if (!token) return;
        bar = [WaoLookupBar new];
        bar.token = token;
        bar.callback = callback;
        [bar start];
    });
}
