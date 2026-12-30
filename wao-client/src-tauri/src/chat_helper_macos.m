#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include <dispatch/dispatch.h>

static NSString *const kBridgeHeader = @"X-WAO-Bridge-Token";
static NSString *const kScheme = @"waochat";
static const NSUInteger kMaxRequestBodyBytes = 64u * 1024u * 1024u;

static NSData *ReadBodyFromRequest(NSURLRequest *request) {
    if (request.HTTPBody) {
        return request.HTTPBody;
    }
    NSInputStream *stream = request.HTTPBodyStream;
    if (!stream) {
        return [NSData data];
    }
    NSMutableData *data = [NSMutableData data];
    uint8_t buffer[65536];
    [stream open];
    @try {
        while ([stream hasBytesAvailable] || stream.streamStatus == NSStreamStatusOpen) {
            NSInteger readBytes = [stream read:buffer maxLength:sizeof(buffer)];
            if (readBytes <= 0) {
                break;
            }
            if (data.length + (NSUInteger)readBytes > kMaxRequestBodyBytes) {
                break;
            }
            [data appendBytes:buffer length:(NSUInteger)readBytes];
        }
    } @finally {
        [stream close];
    }
    return data;
}

static NSString *JsonStringLiteral(NSString *value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:(value ?: @"") options:NSJSONWritingFragmentsAllowed error:nil];
    if (!data) {
        return @"\"\"";
    }
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"\"\"";
}

@interface WaoChatSchemeHandler : NSObject <WKURLSchemeHandler>
@property(nonatomic, assign) NSInteger port;
@property(nonatomic, copy) NSString *token;
@property(nonatomic, strong) NSURLSession *session;
@property(nonatomic, strong) NSMutableSet<id<WKURLSchemeTask>> *activeTasks;
@property(nonatomic, strong) NSMapTable<id<WKURLSchemeTask>, NSURLSessionDataTask *> *netTasks;
@end

@implementation WaoChatSchemeHandler

- (instancetype)initWithPort:(NSInteger)port token:(NSString *)token {
    self = [super init];
    if (self) {
        _port = port;
        _token = [token copy];
        NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        cfg.timeoutIntervalForRequest = 120;
        cfg.timeoutIntervalForResource = 300;
        cfg.HTTPShouldSetCookies = NO;
        _session = [NSURLSession sessionWithConfiguration:cfg];
        _activeTasks = [NSMutableSet set];
        _netTasks = [NSMapTable strongToStrongObjectsMapTable];
    }
    return self;
}

- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)urlSchemeTask {
    (void)webView;
    NSURL *url = urlSchemeTask.request.URL;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSString *path = parts.percentEncodedPath.length ? parts.percentEncodedPath : @"/index.html";
    if ([path isEqualToString:@"/"]) {
        path = @"/index.html";
    }
    NSString *query = parts.percentEncodedQuery.length ? [@"?" stringByAppendingString:parts.percentEncodedQuery] : @"";
    NSString *targetStr = [NSString stringWithFormat:@"http://127.0.0.1:%ld%@%@", (long)self.port, path, query];
    NSURL *targetUrl = [NSURL URLWithString:targetStr];
    if (!targetUrl) {
        NSError *err = [NSError errorWithDomain:@"WAOChatBridge" code:400 userInfo:@{NSLocalizedDescriptionKey: @"无效本地请求地址"}];
        [urlSchemeTask didFailWithError:err];
        return;
    }

    NSMutableURLRequest *forward = [NSMutableURLRequest requestWithURL:targetUrl];
    forward.HTTPMethod = urlSchemeTask.request.HTTPMethod ?: @"GET";
    [urlSchemeTask.request.allHTTPHeaderFields enumerateKeysAndObjectsUsingBlock:^(NSString *key, NSString *val, BOOL *stop) {
        (void)stop;
        NSString *lower = key.lowercaseString;
        if ([lower isEqualToString:@"content-type"] ||
            [lower isEqualToString:@"accept"] ||
            [lower isEqualToString:@"range"] ||
            [lower isEqualToString:@"if-range"] ||
            [lower isEqualToString:@"if-match"] ||
            [lower isEqualToString:@"if-none-match"] ||
            [lower isEqualToString:@"if-modified-since"] ||
            [lower isEqualToString:@"idempotency-key"] ||
            [lower hasPrefix:@"x-wao-"]) {
            [forward setValue:val forHTTPHeaderField:key];
        }
    }];
    [forward setValue:self.token forHTTPHeaderField:kBridgeHeader];

    if (![forward.HTTPMethod isEqualToString:@"GET"] && ![forward.HTTPMethod isEqualToString:@"HEAD"]) {
        forward.HTTPBody = ReadBodyFromRequest(urlSchemeTask.request);
    }

    @synchronized(self.activeTasks) {
        [self.activeTasks addObject:urlSchemeTask];
    }

    __weak typeof(self) weakSelf = self;
    NSURLSessionDataTask *dataTask = [self.session dataTaskWithRequest:forward completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        __strong typeof(self) strongSelf = weakSelf;
        if (!strongSelf) {
            return;
        }
        BOOL stillActive = NO;
        @synchronized(strongSelf.activeTasks) {
            stillActive = [strongSelf.activeTasks containsObject:urlSchemeTask];
            if (stillActive) {
                [strongSelf.activeTasks removeObject:urlSchemeTask];
                [strongSelf.netTasks removeObjectForKey:urlSchemeTask];
            }
        }
        if (!stillActive) {
            return;
        }
        if (error) {
            [urlSchemeTask didFailWithError:error];
            return;
        }
        NSHTTPURLResponse *httpResp = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
        NSInteger statusCode = httpResp ? httpResp.statusCode : 500;
        BOOL isHead = [[forward.HTTPMethod uppercaseString] isEqualToString:@"HEAD"];
        NSMutableDictionary *headers = [NSMutableDictionary dictionary];
        if (httpResp) {
            [httpResp.allHeaderFields enumerateKeysAndObjectsUsingBlock:^(id key, id obj, BOOL *stop) {
                (void)stop;
                if ([key isKindOfClass:[NSString class]] && [obj isKindOfClass:[NSString class]]) {
                    NSString *lower = ((NSString *)key).lowercaseString;
                    if (![lower isEqualToString:@"connection"] && ![lower isEqualToString:@"transfer-encoding"] &&
                        (isHead || ![lower isEqualToString:@"content-length"])) {
                        headers[(NSString *)key] = (NSString *)obj;
                    }
                }
            }];
        }
        if (!isHead && statusCode != 204 && statusCode != 304) {
            headers[@"Content-Length"] = [NSString stringWithFormat:@"%lu", (unsigned long)data.length];
        }
        if (!headers[@"Content-Type"] && !headers[@"content-type"]) {
            headers[@"Content-Type"] = @"application/octet-stream";
        }
        NSHTTPURLResponse *reply = [[NSHTTPURLResponse alloc] initWithURL:url
                                                               statusCode:statusCode
                                                              HTTPVersion:@"HTTP/1.1"
                                                             headerFields:headers];
        if (reply) {
            [urlSchemeTask didReceiveResponse:reply];
            if (data.length > 0) {
                [urlSchemeTask didReceiveData:data];
            }
            [urlSchemeTask didFinish];
        } else {
            NSError *fallbackErr = [NSError errorWithDomain:@"WAOChatBridge" code:502 userInfo:@{NSLocalizedDescriptionKey: @"无法构造本地响应"}];
            [urlSchemeTask didFailWithError:fallbackErr];
        }
    }];

    @synchronized(self.activeTasks) {
        if ([self.activeTasks containsObject:urlSchemeTask]) {
            [self.netTasks setObject:dataTask forKey:urlSchemeTask];
        }
    }
    [dataTask resume];
}

- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)urlSchemeTask {
    (void)webView;
    NSURLSessionDataTask *netTask = nil;
    @synchronized(self.activeTasks) {
        [self.activeTasks removeObject:urlSchemeTask];
        netTask = [self.netTasks objectForKey:urlSchemeTask];
        [self.netTasks removeObjectForKey:urlSchemeTask];
    }
    [netTask cancel];
}

@end

static BOOL WaoChatResponderInWebView(NSResponder *responder, WKWebView *view) {
    if (!responder || !view) {
        return NO;
    }
    return responder == view || ([responder isKindOfClass:[NSView class]] && [(NSView *)responder isDescendantOf:view]);
}

@interface WaoChatCustomUndoMonitor : NSObject <WKScriptMessageHandler>
@property(nonatomic) BOOL customUndoFocused;
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, strong) id keyMonitor;
@property(nonatomic, strong) id resignKeyObserver;
@property(nonatomic, strong) id becomeKeyObserver;
- (void)attachToWebView:(WKWebView *)webView;
- (void)resetFocus;
- (void)detach;
@end

@implementation WaoChatCustomUndoMonitor

- (void)attachToWebView:(WKWebView *)webView {
    if (!webView) {
        return;
    }
    if (self.webView == webView && self.keyMonitor) {
        return;
    }
    [self detach];
    self.webView = webView;
    [webView.configuration.userContentController addScriptMessageHandler:self name:@"waoCustomUndoFocus"];

    __weak typeof(self) weakSelf = self;
    __weak WKWebView *weakWebView = webView;
    NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
    self.resignKeyObserver = [center addObserverForName:NSWindowDidResignKeyNotification
                                                 object:nil
                                                  queue:[NSOperationQueue mainQueue]
                                             usingBlock:^(NSNotification *note) {
        __strong typeof(self) strongSelf = weakSelf;
        WKWebView *strongView = weakWebView;
        if (!strongSelf || !strongView || note.object != strongView.window) {
            return;
        }
        [strongSelf resetFocus];
    }];
    self.becomeKeyObserver = [center addObserverForName:NSWindowDidBecomeKeyNotification
                                                 object:nil
                                                  queue:[NSOperationQueue mainQueue]
                                             usingBlock:^(NSNotification *note) {
        WKWebView *strongView = weakWebView;
        if (!strongView || note.object != strongView.window) {
            return;
        }
        [strongView evaluateJavaScript:@"window.dispatchEvent(new Event('wao-custom-undo-resync'));void 0"
                     completionHandler:nil];
    }];
    self.keyMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        NSEventModifierFlags modifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                         NSEventModifierFlagOption | NSEventModifierFlagShift;
        NSEventModifierFlags flags = event.modifierFlags & modifiers;
        if ((flags & ~NSEventModifierFlagShift) != NSEventModifierFlagCommand) {
            return event;
        }
        __strong typeof(self) strongSelf = weakSelf;
        WKWebView *strongView = weakWebView;
        NSWindow *window = strongView.window;
        if (!strongSelf || !strongSelf.customUndoFocused || !strongView || !window.isKeyWindow ||
            window.attachedSheet || event.window != window) {
            return event;
        }
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        if ([key isEqualToString:@"z"] && WaoChatResponderInWebView(window.firstResponder, strongView)) {
            [strongView keyDown:event];
            return nil;
        }
        return event;
    }];
}

- (void)resetFocus {
    self.customUndoFocused = NO;
}

- (void)detach {
    self.customUndoFocused = NO;
    if (self.keyMonitor) {
        [NSEvent removeMonitor:self.keyMonitor];
        self.keyMonitor = nil;
    }
    NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
    if (self.resignKeyObserver) {
        [center removeObserver:self.resignKeyObserver];
        self.resignKeyObserver = nil;
    }
    if (self.becomeKeyObserver) {
        [center removeObserver:self.becomeKeyObserver];
        self.becomeKeyObserver = nil;
    }
    WKWebView *view = self.webView;
    self.webView = nil;
    if (view) {
        [view.configuration.userContentController removeScriptMessageHandlerForName:@"waoCustomUndoFocus"];
    }
}

- (void)dealloc {
    [self detach];
}

- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)userContentController;
    if (!message.frameInfo.mainFrame || ![message.body isKindOfClass:[NSNumber class]]) {
        return;
    }
    if ([message.name isEqualToString:@"waoCustomUndoFocus"]) {
        self.customUndoFocused = [message.body boolValue];
    }
}

@end

static const NSUInteger kWaoChatMaxTrackedApps = 8;

@interface WaoChatPreviousAppTracker : NSObject
@property(nonatomic, strong) NSMutableArray<NSRunningApplication *> *history;
@property(nonatomic, strong) id observer;
@end

@implementation WaoChatPreviousAppTracker

+ (instancetype)shared {
    static WaoChatPreviousAppTracker *instance = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        instance = [WaoChatPreviousAppTracker new];
        instance.history = [NSMutableArray array];
    });
    return instance;
}

- (void)recordApplication:(NSRunningApplication *)app {
    if (!app) {
        return;
    }
    pid_t pid = app.processIdentifier;
    if (pid <= 0 || pid == getpid()) {
        return;
    }
    if (app.terminated || app.activationPolicy != NSApplicationActivationPolicyRegular) {
        return;
    }
    for (NSInteger i = (NSInteger)self.history.count - 1; i >= 0; i--) {
        NSRunningApplication *existing = self.history[(NSUInteger)i];
        if (existing.terminated || existing.processIdentifier == pid) {
            [self.history removeObjectAtIndex:(NSUInteger)i];
        }
    }
    [self.history addObject:app];
    while (self.history.count > kWaoChatMaxTrackedApps) {
        [self.history removeObjectAtIndex:0];
    }
}

- (void)recordCurrentFrontmostIfExternal {
    [self recordApplication:NSWorkspace.sharedWorkspace.frontmostApplication];
}

- (void)install {
    if (self.observer) {
        return;
    }
    [self recordCurrentFrontmostIfExternal];
    __weak typeof(self) weakSelf = self;
    self.observer = [NSWorkspace.sharedWorkspace.notificationCenter
        addObserverForName:NSWorkspaceDidActivateApplicationNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *note) {
        NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
        [weakSelf recordApplication:app];
    }];
}

- (BOOL)activateApplication:(NSRunningApplication *)target {
    if (!target || target.terminated || target.hidden) {
        return NO;
    }
    if (target.processIdentifier <= 0 || target.processIdentifier == getpid()) {
        return NO;
    }
    if (target.activationPolicy != NSApplicationActivationPolicyRegular) {
        return NO;
    }
    BOOL activated = NO;
    if (@available(macOS 14.0, *)) {
        [NSApp yieldActivationToApplication:target];
        activated = [target activateWithOptions:0];
    }
    if (!activated) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        activated = [target activateWithOptions:NSApplicationActivateIgnoringOtherApps];
#pragma clang diagnostic pop
    }
    return activated;
}

- (BOOL)restorePreviousFocusWithPreferredPid:(pid_t)preferredPid {
    if (preferredPid > 0 && preferredPid != getpid()) {
        NSRunningApplication *preferred =
            [NSRunningApplication runningApplicationWithProcessIdentifier:preferredPid];
        if ([self activateApplication:preferred]) {
            return YES;
        }
    }
    for (NSInteger i = (NSInteger)self.history.count - 1; i >= 0; i--) {
        NSRunningApplication *candidate = self.history[(NSUInteger)i];
        if (candidate.terminated) {
            [self.history removeObjectAtIndex:(NSUInteger)i];
            continue;
        }
        if ([self activateApplication:candidate]) {
            return YES;
        }
    }
    return NO;
}

- (BOOL)activateAnyFallbackRegularApp {
    NSRunningApplication *finder = nil;
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        if (app.terminated || app.hidden) {
            continue;
        }
        if (app.processIdentifier <= 0 || app.processIdentifier == getpid()) {
            continue;
        }
        if (app.activationPolicy != NSApplicationActivationPolicyRegular) {
            continue;
        }
        if ([app.bundleIdentifier isEqualToString:@"com.apple.finder"]) {
            finder = app;
            continue;
        }
        if ([self activateApplication:app]) {
            return YES;
        }
    }
    return finder ? [self activateApplication:finder] : NO;
}

@end

static void WriteChatReply(NSString *seq, NSString *status) {
    if (seq.length == 0 || status.length == 0) {
        return;
    }
    NSString *line = [NSString stringWithFormat:@"WAO_CHAT_REPLY:%@:%@\n", seq, status];
    const char *utf8 = line.UTF8String;
    if (utf8) {
        fputs(utf8, stdout);
        fflush(stdout);
    }
}

static void WriteChatClosedSignal(void) {
    fputs("WAO_CHAT_CLOSED\n", stdout);
    fflush(stdout);
}

static NSInteger WaoNormalizePort(NSString *scheme, NSInteger rawPort) {
    if (rawPort > 0 && rawPort <= 65535) {
        return rawPort;
    }
    if ([scheme isEqualToString:@"https"]) {
        return 443;
    }
    if ([scheme isEqualToString:@"http"]) {
        return 80;
    }
    return 0;
}

static BOOL WaoParseTrustedOriginString(NSString *raw, NSString **outScheme, NSString **outHost, NSInteger *outPort) {
    if (![raw isKindOfClass:[NSString class]]) {
        return NO;
    }
    NSString *trimmed = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmed.length == 0 || [trimmed.lowercaseString isEqualToString:@"null"]) {
        return NO;
    }
    NSURLComponents *comp = [NSURLComponents componentsWithString:trimmed];
    if (!comp || comp.user.length > 0 || comp.password.length > 0) {
        return NO;
    }
    NSString *scheme = comp.scheme.lowercaseString;
    NSString *host = comp.host.lowercaseString;
    if (!([scheme isEqualToString:@"https"] || [scheme isEqualToString:@"http"] || [scheme isEqualToString:kScheme])) {
        return NO;
    }
    if (host.length == 0) {
        return NO;
    }
    NSInteger port = WaoNormalizePort(scheme, comp.port ? comp.port.integerValue : 0);
    if (outScheme) *outScheme = scheme;
    if (outHost) *outHost = host;
    if (outPort) *outPort = port;
    return YES;
}

static BOOL WaoOriginMatchesTrusted(
    NSString *scheme,
    NSString *host,
    NSInteger rawPort,
    NSString *trustedScheme,
    NSString *trustedHost,
    NSInteger trustedPort) {
    if (scheme.length == 0 || host.length == 0) {
        return NO;
    }
    NSString *lowerScheme = scheme.lowercaseString;
    NSString *lowerHost = host.lowercaseString;
    if ([lowerScheme isEqualToString:@"null"] || [lowerHost isEqualToString:@"null"]) {
        return NO;
    }
    NSInteger normPort = WaoNormalizePort(lowerScheme, rawPort);
    if ([lowerScheme isEqualToString:kScheme] && [lowerHost isEqualToString:@"localhost"] && normPort == 0) {
        return YES;
    }
    if (trustedScheme.length > 0 && trustedHost.length > 0) {
        return [lowerScheme isEqualToString:trustedScheme] &&
               [lowerHost isEqualToString:trustedHost] &&
               normPort == trustedPort;
    }
    return NO;
}

@interface WaoChatAppDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler>
@property(nonatomic, assign) NSInteger port;
@property(nonatomic, copy) NSString *token;
@property(nonatomic, copy) NSString *initialRoom;
@property(nonatomic, copy) NSString *initialMessage;
@property(nonatomic, copy) NSString *trustedOriginScheme;
@property(nonatomic, copy) NSString *trustedOriginHost;
@property(nonatomic, assign) NSInteger trustedOriginPort;
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) WaoChatSchemeHandler *schemeHandler;
@property(nonatomic, strong) WaoChatCustomUndoMonitor *customUndoMonitor;
@property(nonatomic, strong) id sleepObserver;
@property(nonatomic, strong) id sessionResignObserver;
@property(nonatomic, strong) id screenLockObserver;
@property(nonatomic, strong, nullable) id<NSObject> dmActivityToken;
@property(nonatomic) NSTimeInterval activatingUntil;
@property(nonatomic) BOOL desiredFloating;
@property(nonatomic) BOOL dmImmersiveFullscreen;
@property(nonatomic) BOOL dmWasWindowFullscreen;
@property(nonatomic) BOOL dmPendingExitFullscreen;
@property(nonatomic) pid_t returnPid;
@end

@implementation WaoChatAppDelegate

- (void)installMenus {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"WAO 消息"];
    [appMenu addItemWithTitle:@"隐藏 WAO 消息" action:@selector(hide:) keyEquivalent:@"h"];
    NSMenuItem *hideOthers = [appMenu addItemWithTitle:@"隐藏其他" action:@selector(hideOtherApplications:) keyEquivalent:@"h"];
    hideOthers.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [appMenu addItemWithTitle:@"全部显示" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"退出 WAO 消息" action:@selector(terminate:) keyEquivalent:@"q"];
    [appItem setSubmenu:appMenu];
    [mainMenu addItem:appItem];

    NSMenuItem *editItem = [[NSMenuItem alloc] init];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"编辑"];
    [editMenu addItemWithTitle:@"撤销" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redo = [editMenu addItemWithTitle:@"重做" action:@selector(redo:) keyEquivalent:@"z"];
    redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"复制" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editItem setSubmenu:editMenu];
    [mainMenu addItem:editItem];

    NSMenuItem *windowItem = [[NSMenuItem alloc] init];
    NSMenu *windowMenu = [[NSMenu alloc] initWithTitle:@"窗口"];
    [windowMenu addItemWithTitle:@"最小化" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [windowMenu addItemWithTitle:@"关闭窗口" action:@selector(performClose:) keyEquivalent:@"w"];
    [windowItem setSubmenu:windowMenu];
    [mainMenu addItem:windowItem];

    [NSApp setMainMenu:mainMenu];
}

static BOOL IsDigitsOnly(NSString *value) {
    if (value.length == 0) {
        return NO;
    }
    NSCharacterSet *nonDigits = [[NSCharacterSet decimalDigitCharacterSet] invertedSet];
    return [value rangeOfCharacterFromSet:nonDigits].location == NSNotFound;
}

static NSColor *ColorFromHexString(NSString *raw) {
    if (![raw isKindOfClass:[NSString class]] || raw.length != 7 || [raw characterAtIndex:0] != '#') {
        return nil;
    }
    unsigned int rgb = 0;
    NSScanner *scanner = [NSScanner scannerWithString:[raw substringFromIndex:1]];
    if (![scanner scanHexInt:&rgb] || !scanner.atEnd) {
        return nil;
    }
    return [NSColor colorWithSRGBRed:((rgb >> 16) & 0xff) / 255.0
                               green:((rgb >> 8) & 0xff) / 255.0
                                blue:(rgb & 0xff) / 255.0
                               alpha:1.0];
}

- (void)applyFloatingMode:(BOOL)enableFloating {
    self.desiredFloating = enableFloating;
    if (!self.window) {
        return;
    }
    if ((self.window.styleMask & NSWindowStyleMaskFullScreen) != 0) {
        return;
    }
    NSWindowLevel targetLevel = enableFloating ? NSFloatingWindowLevel : NSNormalWindowLevel;
    if (self.window.level != targetLevel) {
        self.window.level = targetLevel;
    }
    NSWindowCollectionBehavior behavior = self.window.collectionBehavior & ~NSWindowCollectionBehaviorCanJoinAllSpaces;
    if (enableFloating) {
        behavior |= NSWindowCollectionBehaviorMoveToActiveSpace;
    } else {
        behavior &= ~NSWindowCollectionBehaviorMoveToActiveSpace;
    }
    if (self.window.collectionBehavior != behavior) {
        self.window.collectionBehavior = behavior;
    }
}

- (void)rememberReturnAppWithHintPid:(pid_t)hintPid {
    [[WaoChatPreviousAppTracker shared] recordCurrentFrontmostIfExternal];
    if (NSApp.isActive) {
        return;
    }
    if (hintPid > 0 && hintPid != getpid()) {
        self.returnPid = hintPid;
        return;
    }
    NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (front && !front.terminated && front.processIdentifier > 0 &&
        front.processIdentifier != getpid() &&
        front.activationPolicy == NSApplicationActivationPolicyRegular) {
        self.returnPid = front.processIdentifier;
    }
}

- (BOOL)isChatWindowForegroundFocused {
    if (!self.window || !self.window.isVisible || self.window.isMiniaturized ||
        self.window.attachedSheet != nil || NSApp.modalWindow != nil ||
        !self.window.isOnActiveSpace) {
        return NO;
    }
    BOOL settledKey = NSApp.isActive && self.window.isKeyWindow;
    if (settledKey) {
        self.activatingUntil = 0;
    }
    BOOL frontmostSelf =
        NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == getpid();
    BOOL pendingActivation =
        ([NSProcessInfo.processInfo systemUptime] < self.activatingUntil &&
         NSApp.keyWindow == nil);
    BOOL activeOrFrontmost = NSApp.isActive || frontmostSelf;
    BOOL windowActive = self.window.isKeyWindow || self.window.isMainWindow ||
                        (frontmostSelf && (pendingActivation || NSApp.keyWindow == nil));
    return activeOrFrontmost && windowActive;
}

- (void)hideChatWindow {
    self.activatingUntil = 0;
    [self.customUndoMonitor resetFocus];
    pid_t preferredPid = self.returnPid;
    self.returnPid = 0;
    WaoChatPreviousAppTracker *tracker = [WaoChatPreviousAppTracker shared];
    BOOL isFullScreen = self.window && (self.window.styleMask & NSWindowStyleMaskFullScreen) != 0;
    if (isFullScreen) {
        // Never orderOut or hide a native fullscreen window in place.
        BOOL restored = [tracker restorePreviousFocusWithPreferredPid:preferredPid];
        if (!restored) {
            restored = [tracker activateAnyFallbackRegularApp];
        }
        if (!restored) {
            [NSApp hide:nil];
        }
        return;
    }
    [tracker restorePreviousFocusWithPreferredPid:preferredPid];
    [NSApp hide:nil];
}

- (void)activateChatWindow {
    if (NSApp.isHidden) [NSApp unhide:nil];
    if (self.window) {
        if (self.window.isMiniaturized) {
            [self.window deminiaturize:nil];
        }
        self.activatingUntil = [NSProcessInfo.processInfo systemUptime] + 0.4;
        [self.window makeKeyAndOrderFront:nil];
    }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
    if (self.window) {
        [self.window makeKeyAndOrderFront:nil];
        if (self.webView) {
            [self.window makeFirstResponder:self.webView];
        }
    }
}

- (void)dispatchJumpLatest {
    if (!self.webView) {
        return;
    }
    [self.webView evaluateJavaScript:
        @"window.waoPendingChatJumpLatest = true; window.dispatchEvent(new CustomEvent('wao-chat-jump-latest')); void 0"
                   completionHandler:nil];
}

- (void)focusWithRoom:(NSString *)room message:(NSString *)message notifyWhenEmpty:(BOOL)notifyWhenEmpty {
    [self activateChatWindow];
    if (self.webView && (room.length > 0 || notifyWhenEmpty)) {
        NSString *escaped = JsonStringLiteral(room ?: @"");
        NSString *msgExpr = IsDigitsOnly(message) ? message : @"undefined";
        NSString *script = [NSString stringWithFormat:
            @"window.waoPendingChatRoom = %@; window.waoPendingChatMessage = %@; window.dispatchEvent(new CustomEvent('wao-open-room', { detail: %@ }));",
            escaped, msgExpr, escaped];
        [self.webView evaluateJavaScript:script completionHandler:nil];
    }
}

- (void)updateBadgeCount:(NSInteger)count {
    NSString *label = count > 0 ? [NSString stringWithFormat:@"%ld", (long)count] : nil;
    [[NSApp dockTile] setBadgeLabel:label];
}

- (void)applyAppearanceDict:(NSDictionary *)dict {
    if (!self.window || ![dict isKindOfClass:[NSDictionary class]]) {
        return;
    }
    BOOL isDark = [dict[@"theme"] isEqualToString:@"dark"];
    BOOL isCyber = [dict[@"waoTimeCyber"] boolValue];
    NSColor *titlebarColor = ColorFromHexString(dict[@"titlebarHex"]);
    if (!titlebarColor) {
        titlebarColor = ColorFromHexString(dict[@"bgHex"]);
    }
    if (isDark) {
        self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
        if (titlebarColor) {
            self.window.titlebarAppearsTransparent = YES;
            self.window.backgroundColor = titlebarColor;
        } else {
            self.window.titlebarAppearsTransparent = NO;
            self.window.backgroundColor = [NSColor windowBackgroundColor];
        }
    } else {
        self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
        self.window.titlebarAppearsTransparent = NO;
        self.window.backgroundColor = [NSColor windowBackgroundColor];
    }
    self.window.title = isCyber ? @"WAO · 消息 · 娃与娃Time" : @"WAO · 消息";
}

- (void)updateTrustedOriginString:(NSString *)rawOrigin {
    NSString *scheme = nil;
    NSString *host = nil;
    NSInteger port = 0;
    if (WaoParseTrustedOriginString(rawOrigin, &scheme, &host, &port)) {
        self.trustedOriginScheme = scheme;
        self.trustedOriginHost = host;
        self.trustedOriginPort = port;
    }
}

- (void)dispatchDirectMediaSystemStop:(NSString *)reason {
    if (!([reason isEqualToString:@"sleep"] ||
          [reason isEqualToString:@"lock"] ||
          [reason isEqualToString:@"window-close"] ||
          [reason isEqualToString:@"logout"])) {
        return;
    }
    [self setDirectMediaActivityEnabled:NO];
    if (!self.webView) {
        return;
    }
    NSString *escaped = JsonStringLiteral(reason);
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('wao-direct-media-system-stop', { detail: { reason: %@ } })); void 0",
        escaped];
    [self.webView evaluateJavaScript:script completionHandler:nil];
}

- (void)dispatchDirectMediaPipAction:(NSString *)action {
    if (!([action isEqualToString:@"dock"] ||
          [action isEqualToString:@"fullscreen"] ||
          [action isEqualToString:@"toggle-mic"] ||
          [action isEqualToString:@"toggle-camera"] ||
          [action isEqualToString:@"swap-focus"] ||
          [action isEqualToString:@"toggle-minimize"] ||
          [action isEqualToString:@"toggle-scope"] ||
          [action isEqualToString:@"retry"] ||
          [action isEqualToString:@"stop"] ||
          [action isEqualToString:@"watchdog-closed"])) {
        return;
    }
    if (!self.webView) {
        return;
    }
    NSString *escaped = JsonStringLiteral(action);
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('wao-direct-media-pip-action', { detail: { action: %@ } })); void 0",
        escaped];
    [self.webView evaluateJavaScript:script completionHandler:nil];
}

- (void)setDirectMediaActivityEnabled:(BOOL)enabled {
    if (enabled) {
        if (!self.dmActivityToken) {
            self.dmActivityToken = [[NSProcessInfo processInfo]
                beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
                                  reason:@"WAO Direct Media"];
        }
    } else if (self.dmActivityToken) {
        [[NSProcessInfo processInfo] endActivity:self.dmActivityToken];
        self.dmActivityToken = nil;
    }
}

- (void)installDirectMediaLifecycleObservers {
    if (self.sleepObserver || self.screenLockObserver) {
        return;
    }
    __weak typeof(self) weakSelf = self;
    NSNotificationCenter *wsCenter = NSWorkspace.sharedWorkspace.notificationCenter;
    self.sleepObserver = [wsCenter
        addObserverForName:NSWorkspaceWillSleepNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification * _Nonnull note) {
        (void)note;
        [weakSelf dispatchDirectMediaSystemStop:@"sleep"];
    }];
    self.sessionResignObserver = [wsCenter
        addObserverForName:NSWorkspaceSessionDidResignActiveNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification * _Nonnull note) {
        (void)note;
        [weakSelf dispatchDirectMediaSystemStop:@"lock"];
    }];
    self.screenLockObserver = [[NSDistributedNotificationCenter defaultCenter]
        addObserverForName:@"com.apple.screenIsLocked"
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification * _Nonnull note) {
        (void)note;
        [weakSelf dispatchDirectMediaSystemStop:@"lock"];
    }];
}

- (void)removeDirectMediaLifecycleObservers {
    NSNotificationCenter *wsCenter = NSWorkspace.sharedWorkspace.notificationCenter;
    if (self.sleepObserver) {
        [wsCenter removeObserver:self.sleepObserver];
        self.sleepObserver = nil;
    }
    if (self.sessionResignObserver) {
        [wsCenter removeObserver:self.sessionResignObserver];
        self.sessionResignObserver = nil;
    }
    if (self.screenLockObserver) {
        [[NSDistributedNotificationCenter defaultCenter] removeObserver:self.screenLockObserver];
        self.screenLockObserver = nil;
    }
}

- (void)startStdinControlLoop {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        char buf[1024];
        while (fgets(buf, sizeof(buf), stdin) != NULL) {
            NSString *line = [[NSString stringWithUTF8String:buf]
                stringByTrimmingCharactersInSet:[NSCharacterSet newlineCharacterSet]];
            if ([line isEqualToString:@"QUIT"]) {
                break;
            }
            if ([line isEqualToString:@"TOGGLE"] || [line hasPrefix:@"TOGGLE:"]) {
                NSArray<NSString *> *parts = [line componentsSeparatedByString:@":"];
                NSString *seq = (parts.count >= 2 && IsDigitsOnly(parts[1])) ? parts[1] : @"";
                pid_t returnPid = parts.count >= 3 ? (pid_t)[parts[2] intValue] : 0;
                NSString *floatingOpt = parts.count >= 4 ? parts[3] : @"keep";
                dispatch_async(dispatch_get_main_queue(), ^{
                    if ([self isChatWindowForegroundFocused]) {
                        [self hideChatWindow];
                        WriteChatReply(seq, @"HIDDEN");
                    } else {
                        if ([floatingOpt isEqualToString:@"1"]) {
                            [self applyFloatingMode:YES];
                        } else if ([floatingOpt isEqualToString:@"0"]) {
                            [self applyFloatingMode:NO];
                        }
                        [self rememberReturnAppWithHintPid:returnPid];
                        [self focusWithRoom:@"" message:@"" notifyWhenEmpty:NO];
                        [self dispatchJumpLatest];
                        WriteChatReply(seq, @"SHOWN");
                    }
                });
            } else if ([line isEqualToString:@"SHOW"] || [line hasPrefix:@"SHOW:"]) {
                NSArray<NSString *> *parts = [line componentsSeparatedByString:@":"];
                NSString *seq = (parts.count >= 2 && IsDigitsOnly(parts[1])) ? parts[1] : @"";
                pid_t returnPid = parts.count >= 3 ? (pid_t)[parts[2] intValue] : 0;
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self rememberReturnAppWithHintPid:returnPid];
                    [self focusWithRoom:@"" message:@"" notifyWhenEmpty:NO];
                    [self dispatchJumpLatest];
                    WriteChatReply(seq, @"SHOWN");
                });
            } else if ([line isEqualToString:@"HIDE"] || [line hasPrefix:@"HIDE:"]) {
                NSArray<NSString *> *parts = [line componentsSeparatedByString:@":"];
                NSString *seq = (parts.count >= 2 && IsDigitsOnly(parts[1])) ? parts[1] : @"";
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self hideChatWindow];
                    WriteChatReply(seq, @"HIDDEN");
                });
            } else if ([line isEqualToString:@"FLOATING:1"] || [line isEqualToString:@"FLOATING:0"]) {
                BOOL enableFloating = [line isEqualToString:@"FLOATING:1"];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self applyFloatingMode:enableFloating];
                });
            } else if ([line isEqualToString:@"FULLSCREEN:1"] || [line isEqualToString:@"FULLSCREEN:0"]) {
                BOOL enableFullscreen = [line isEqualToString:@"FULLSCREEN:1"];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self applyDirectMediaFullscreen:enableFullscreen];
                });
            } else if ([line isEqualToString:@"RESTORE-FOCUS"]) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self rememberReturnAppWithHintPid:0];
                    [self focusWithRoom:@"" message:@"" notifyWhenEmpty:NO];
                });
            } else if ([line hasPrefix:@"FOCUS:"]) {
                NSString *payload = [line substringFromIndex:6];
                NSString *room = payload;
                NSString *message = @"";
                NSRange sep = [payload rangeOfString:@":"];
                if (sep.location != NSNotFound) {
                    room = [payload substringToIndex:sep.location];
                    message = [payload substringFromIndex:sep.location + 1];
                }
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self rememberReturnAppWithHintPid:0];
                    [self focusWithRoom:room message:message notifyWhenEmpty:YES];
                });
            } else if ([line hasPrefix:@"BADGE:"]) {
                NSInteger count = [[line substringFromIndex:6] integerValue];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self updateBadgeCount:count];
                });
            } else if ([line hasPrefix:@"APPEARANCE:"]) {
                NSString *payload = [line substringFromIndex:11];
                NSData *jsonData = [payload dataUsingEncoding:NSUTF8StringEncoding];
                id parsed = jsonData ? [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil] : nil;
                if ([parsed isKindOfClass:[NSDictionary class]]) {
                    NSDictionary *dict = (NSDictionary *)parsed;
                    NSData *cleanData = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
                    NSString *cleanJson = cleanData
                        ? [[NSString alloc] initWithData:cleanData encoding:NSUTF8StringEncoding]
                        : nil;
                    dispatch_async(dispatch_get_main_queue(), ^{
                        [self applyAppearanceDict:dict];
                        if (self.webView && cleanJson.length > 0) {
                            NSString *script = [NSString stringWithFormat:
                                @"window.dispatchEvent(new CustomEvent('wao-appearance-sync', { detail: %@ }));",
                                cleanJson];
                            [self.webView evaluateJavaScript:script completionHandler:nil];
                        }
                    });
                }
            } else if ([line hasPrefix:@"IN-APP-SHORTCUTS:"]) {
                NSString *payload = [line substringFromIndex:17];
                NSData *jsonData = [payload dataUsingEncoding:NSUTF8StringEncoding];
                id parsed = jsonData ? [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil] : nil;
                if ([parsed isKindOfClass:[NSDictionary class]]) {
                    NSDictionary *dict = (NSDictionary *)parsed;
                    NSData *cleanData = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
                    NSString *cleanJson = cleanData
                        ? [[NSString alloc] initWithData:cleanData encoding:NSUTF8StringEncoding]
                        : nil;
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (self.webView && cleanJson.length > 0) {
                            NSString *script = [NSString stringWithFormat:
                                @"window.__WAO_IN_APP_SHORTCUTS__ = %@; window.dispatchEvent(new CustomEvent('wao-in-app-shortcuts-changed', { detail: %@ })); void 0",
                                cleanJson, cleanJson];
                            [self.webView evaluateJavaScript:script completionHandler:nil];
                        }
                    });
                }
            } else if ([line hasPrefix:@"DIRECT-MEDIA-STOP:"]) {
                NSString *reason = [[line substringFromIndex:18]
                    stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self dispatchDirectMediaSystemStop:reason];
                });
            } else if ([line hasPrefix:@"DIRECT-MEDIA-PIP-ACTION:"]) {
                NSString *action = [[line substringFromIndex:24]
                    stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self dispatchDirectMediaPipAction:action];
                });
            } else if ([line isEqualToString:@"DIRECT-MEDIA-ACTIVITY:1"] ||
                       [line isEqualToString:@"DIRECT-MEDIA-ACTIVITY:0"]) {
                BOOL enableActivity = [line isEqualToString:@"DIRECT-MEDIA-ACTIVITY:1"];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self setDirectMediaActivityEnabled:enableActivity];
                });
            } else if ([line hasPrefix:@"TRUSTED-ORIGIN:"]) {
                NSString *originStr = [[line substringFromIndex:15]
                    stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [self updateTrustedOriginString:originStr];
                });
            } else if ([line hasPrefix:@"CONVERSIONS:"]) {
                NSString *payload = [line substringFromIndex:12];
                NSString *room = payload;
                NSString *seqPart = @"";
                NSRange sep = [payload rangeOfString:@":"];
                if (sep.location != NSNotFound) {
                    room = [payload substringToIndex:sep.location];
                    seqPart = [payload substringFromIndex:sep.location + 1];
                }
                NSMutableArray<NSNumber *> *seqs = [NSMutableArray array];
                if (seqPart.length > 0) {
                    for (NSString *token in [seqPart componentsSeparatedByString:@","]) {
                        if (seqs.count >= 60) {
                            break;
                        }
                        if (IsDigitsOnly(token)) {
                            long long value = [token longLongValue];
                            if (value > 0) {
                                [seqs addObject:@(value)];
                            }
                        }
                    }
                }
                NSDictionary *detail = @{ @"roomId": room ?: @"", @"seqs": seqs };
                NSData *jsonData = [NSJSONSerialization dataWithJSONObject:detail options:0 error:nil];
                NSString *jsonStr = jsonData
                    ? [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding]
                    : @"{\"roomId\":\"\",\"seqs\":[]}";
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (self.webView) {
                        NSString *script = [NSString stringWithFormat:
                            @"window.dispatchEvent(new CustomEvent('wao-chat-conversions-changed', { detail: %@ }));",
                            jsonStr];
                        [self.webView evaluateJavaScript:script completionHandler:nil];
                    }
                });
            }
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            [NSApp terminate:nil];
        });
    });
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    (void)notification;
    [self installMenus];

    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    config.allowsAirPlayForMediaPlayback = NO;
    if (@available(macOS 12.3, *)) {
        config.preferences.elementFullscreenEnabled = YES;
    }
    self.schemeHandler = [[WaoChatSchemeHandler alloc] initWithPort:self.port token:self.token];
    [config setURLSchemeHandler:self.schemeHandler forURLScheme:kScheme];
    NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
    if (version.length) {
        NSData *json = [NSJSONSerialization dataWithJSONObject:@[version] options:0 error:nil];
        NSString *source = [NSString stringWithFormat:@"window.waoChatVersion = %@[0];",
            [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]];
        [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:source
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    }
    NSDictionary *initialAppearance = nil;
    NSString *initialAppearanceStr = [[NSProcessInfo processInfo] environment][@"WAO_INITIAL_APPEARANCE"];
    if (initialAppearanceStr.length > 0) {
        NSData *initData = [initialAppearanceStr dataUsingEncoding:NSUTF8StringEncoding];
        id parsedInit = initData ? [NSJSONSerialization JSONObjectWithData:initData options:0 error:nil] : nil;
        if ([parsedInit isKindOfClass:[NSDictionary class]]) {
            initialAppearance = (NSDictionary *)parsedInit;
            NSData *cleanData = [NSJSONSerialization dataWithJSONObject:initialAppearance options:0 error:nil];
            NSString *cleanJson = cleanData
                ? [[NSString alloc] initWithData:cleanData encoding:NSUTF8StringEncoding]
                : nil;
            if (cleanJson.length > 0) {
                NSString *source = [NSString stringWithFormat:@"window.__WAO_INITIAL_APPEARANCE__ = %@;", cleanJson];
                [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:source
                    injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
            }
        }
    }
    NSString *initialShortcutsJson = @"{\"chat_latest\":\"CommandOrControl+0\"}";
    NSString *rawShortcutsEnv = [[NSProcessInfo processInfo] environment][@"WAO_INITIAL_IN_APP_SHORTCUTS"];
    if (rawShortcutsEnv.length > 0) {
        NSData *sData = [rawShortcutsEnv dataUsingEncoding:NSUTF8StringEncoding];
        id parsedShortcuts = sData ? [NSJSONSerialization JSONObjectWithData:sData options:0 error:nil] : nil;
        if ([parsedShortcuts isKindOfClass:[NSDictionary class]]) {
            NSData *cleanData = [NSJSONSerialization dataWithJSONObject:parsedShortcuts options:0 error:nil];
            NSString *cleanJson = cleanData
                ? [[NSString alloc] initWithData:cleanData encoding:NSUTF8StringEncoding]
                : nil;
            if (cleanJson.length > 0) {
                initialShortcutsJson = cleanJson;
            }
        }
    }
    NSString *inAppShortcutScript = [NSString stringWithFormat:
        @"(function(){"
        @"window.__WAO_IN_APP_SHORTCUTS__=%@;"
        @"if(window.__WAO_IN_APP_SHORTCUT_LISTENER__)return;"
        @"window.__WAO_IN_APP_SHORTCUT_LISTENER__=true;"
        @"function matchCombo(e,raw){"
        @"if(!raw||typeof raw!=='string')return false;"
        @"var parts=raw.trim().split('+').map(function(p){return p.trim();}).filter(Boolean);"
        @"if(parts.length<2)return false;"
        @"var key=parts.pop().toLowerCase();"
        @"var needMeta=false,needCtrl=false,needAlt=false,needShift=false;"
        @"for(var i=0;i<parts.length;i++){"
        @"var m=parts[i].toLowerCase();"
        @"if(m==='commandorcontrol'||m==='cmdorctrl'||m==='command'||m==='cmd'||m==='super'||m==='meta')needMeta=true;"
        @"else if(m==='control'||m==='ctrl')needCtrl=true;"
        @"else if(m==='alt'||m==='option')needAlt=true;"
        @"else if(m==='shift')needShift=true;"
        @"else return false;"
        @"}"
        @"if(!(needMeta||needCtrl||needAlt))return false;"
        @"if(!!e.metaKey!==needMeta||!!e.ctrlKey!==needCtrl||!!e.altKey!==needAlt||!!e.shiftKey!==needShift)return false;"
        @"var code=e.code||'';"
        @"if(/^[a-z]$/.test(key))return code==='Key'+key.toUpperCase();"
        @"if(/^[0-9]$/.test(key))return code==='Digit'+key;"
        @"if(key==='slash'||key==='/'||key==='?')return code==='Slash';"
        @"if(/^f([1-9]|1[0-9]|20)$/.test(key))return code.toLowerCase()===key;"
        @"return false;"
        @"}"
        @"window.addEventListener('keydown',function(e){"
        @"if(e.defaultPrevented||e.repeat||e.isComposing||e.keyCode===229)return;"
        @"var cfg=window.__WAO_IN_APP_SHORTCUTS__;"
        @"var combo=cfg&&typeof cfg.chat_latest==='string'?cfg.chat_latest:'';"
        @"if(!combo||!matchCombo(e,combo))return;"
        @"e.preventDefault();e.stopPropagation();"
        @"window.waoPendingChatJumpLatest=true;"
        @"window.dispatchEvent(new CustomEvent('wao-chat-jump-latest',{detail:{source:'in-app-shortcut',id:'chat_latest'}}));"
        @"},true);"
        @"})();",
        initialShortcutsJson];
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:inAppShortcutScript
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    [config.userContentController addScriptMessageHandler:self name:@"waoChatBridge"];

    NSRect frame = NSMakeRect(0, 0, 1040, 760);
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    self.window = [[NSWindow alloc] initWithContentRect:frame styleMask:style backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"WAO · 消息";
    self.window.minSize = NSMakeSize(480, 400);
    const char *initialFloatingEnv = getenv("WAO_INITIAL_FLOATING");
    [self applyFloatingMode:(initialFloatingEnv && strcmp(initialFloatingEnv, "1") == 0)];
    if (initialAppearance) {
        [self applyAppearanceDict:initialAppearance];
    }
    [self.window center];
    [self.window setFrameAutosaveName:@"WAOChatWindow"];

    self.window.delegate = self;
    self.webView = [[WKWebView alloc] initWithFrame:self.window.contentView.bounds configuration:config];
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.webView.UIDelegate = self;
    self.webView.navigationDelegate = self;
    self.window.contentView = self.webView;
    self.customUndoMonitor = [[WaoChatCustomUndoMonitor alloc] init];
    [self.customUndoMonitor attachToWebView:self.webView];

    NSMutableString *query = [NSMutableString stringWithString:@"communicationWindow=1"];
    if (self.initialRoom.length > 0) {
        NSString *encodedRoom = [self.initialRoom stringByAddingPercentEncodingWithAllowedCharacters:[NSCharacterSet URLQueryAllowedCharacterSet]];
        if (encodedRoom.length > 0) {
            [query appendFormat:@"&room=%@", encodedRoom];
            if (IsDigitsOnly(self.initialMessage)) {
                [query appendFormat:@"&message=%@", self.initialMessage];
            }
        }
    }
    NSURL *entryUrl = [NSURL URLWithString:[NSString stringWithFormat:@"%@://localhost/index.html?%@", kScheme, query]];
    [self.webView loadRequest:[NSURLRequest requestWithURL:entryUrl]];

    [[WaoChatPreviousAppTracker shared] install];
    const char *initialReturnPidEnv = getenv("WAO_INITIAL_RETURN_PID");
    pid_t initialReturnPid = initialReturnPidEnv ? (pid_t)atoi(initialReturnPidEnv) : 0;
    [self rememberReturnAppWithHintPid:initialReturnPid];

    [self activateChatWindow];
    [self installDirectMediaLifecycleObservers];
    [self startStdinControlLoop];
}

- (void)applyDirectMediaFullscreen:(BOOL)enableFullscreen {
    if (!self.window) {
        return;
    }
    BOOL currentlyFullscreen = (self.window.styleMask & NSWindowStyleMaskFullScreen) != 0;
    if (enableFullscreen) {
        self.dmPendingExitFullscreen = NO;
        if (!self.dmImmersiveFullscreen) {
            self.dmWasWindowFullscreen = currentlyFullscreen;
            self.dmImmersiveFullscreen = YES;
        }
        if (!currentlyFullscreen) {
            [self.window toggleFullScreen:nil];
        }
    } else {
        BOOL shouldExit = self.dmImmersiveFullscreen && !self.dmWasWindowFullscreen;
        self.dmImmersiveFullscreen = NO;
        self.dmWasWindowFullscreen = NO;
        if (shouldExit) {
            if (currentlyFullscreen) {
                self.dmPendingExitFullscreen = NO;
                [self.window toggleFullScreen:nil];
            } else {
                // Enter-fullscreen animation (~0.7s) may still be in flight; complete exit on DidEnter.
                self.dmPendingExitFullscreen = YES;
            }
        } else {
            self.dmPendingExitFullscreen = NO;
        }
    }
}

- (void)windowDidEnterFullScreen:(NSNotification *)notification {
    if (notification.object == self.window && !self.dmImmersiveFullscreen && self.dmPendingExitFullscreen) {
        self.dmPendingExitFullscreen = NO;
        if ((self.window.styleMask & NSWindowStyleMaskFullScreen) != 0) {
            [self.window toggleFullScreen:nil];
        }
    }
}

- (void)windowDidFailToEnterFullScreen:(NSWindow *)window {
    if (window == self.window) {
        self.dmPendingExitFullscreen = NO;
    }
}

- (void)windowDidExitFullScreen:(NSNotification *)notification {
    if (notification.object == self.window) {
        self.dmImmersiveFullscreen = NO;
        self.dmWasWindowFullscreen = NO;
        self.dmPendingExitFullscreen = NO;
        [self applyFloatingMode:self.desiredFloating];
        if (self.webView) {
            [self.webView evaluateJavaScript:
                @"window.dispatchEvent(new CustomEvent('wao-direct-media-fullscreen-changed', { detail: { fullscreen: false } })); void 0"
                           completionHandler:nil];
        }
    }
}

- (void)applicationDidUnhide:(NSNotification *)notification {
    (void)notification;
    if (self.window && !self.window.isVisible && !self.window.isMiniaturized) {
        [self.window makeKeyAndOrderFront:nil];
    }
}

- (void)applicationDidBecomeActive:(NSNotification *)notification {
    (void)notification;
    if (self.window && !self.window.isVisible && !self.window.isMiniaturized) {
        [self.window makeKeyAndOrderFront:nil];
    }
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    (void)sender;
    return YES;
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    (void)sender;
    (void)flag;
    [self rememberReturnAppWithHintPid:0];
    [self focusWithRoom:@"" message:@"" notifyWhenEmpty:NO];
    return YES;
}

- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)userContentController;
    if (!message.frameInfo.mainFrame || ![message.name isEqualToString:@"waoChatBridge"] || ![message.body isKindOfClass:[NSDictionary class]]) {
        return;
    }
    NSDictionary *dict = (NSDictionary *)message.body;
    if ([dict[@"type"] isEqualToString:@"badge"]) {
        NSNumber *count = [dict[@"count"] isKindOfClass:[NSNumber class]] ? dict[@"count"] : @0;
        [self updateBadgeCount:count.integerValue];
    } else if ([dict[@"type"] isEqualToString:@"appearance"]) {
        [self applyAppearanceDict:dict];
    }
}

- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object == self.window) {
        [self setDirectMediaActivityEnabled:NO];
        [self dispatchDirectMediaSystemStop:@"window-close"];
        WriteChatClosedSignal();
        [self removeDirectMediaLifecycleObservers];
        [self.customUndoMonitor detach];
        self.customUndoMonitor = nil;
    }
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    (void)notification;
    [self setDirectMediaActivityEnabled:NO];
    [self dispatchDirectMediaSystemStop:@"window-close"];
    WriteChatClosedSignal();
    [self removeDirectMediaLifecycleObservers];
    [self.customUndoMonitor detach];
    self.customUndoMonitor = nil;
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)navigation {
    (void)webView;
    (void)navigation;
    [self.customUndoMonitor resetFocus];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    (void)webView;
    NSURL *url = navigationAction.request.URL;
    if (navigationAction.targetFrame && !navigationAction.targetFrame.mainFrame) {
        BOOL localPreview = [url.absoluteString hasPrefix:@"about:srcdoc"] ||
            [url.absoluteString isEqualToString:@"about:blank"] ||
            ([url.scheme.lowercaseString isEqualToString:kScheme] && [url.host isEqualToString:@"localhost"] &&
             [url.path isEqualToString:@"/_wao/chat-html-frame"] && navigationAction.sourceFrame.mainFrame);
        decisionHandler(localPreview ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    if ((navigationAction.sourceFrame && !navigationAction.sourceFrame.mainFrame) || [url.path isEqualToString:@"/_wao/chat-html-frame"]) {
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    if ([url.scheme.lowercaseString isEqualToString:kScheme]) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
    if ([url.scheme.lowercaseString isEqualToString:@"http"] || [url.scheme.lowercaseString isEqualToString:@"https"]) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    decisionHandler(WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView
    requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
                          initiatedByFrame:(WKFrameInfo *)frame
                                      type:(WKMediaCaptureType)type
                           decisionHandler:(void (^)(WKPermissionDecision decision))decisionHandler
    API_AVAILABLE(macos(12.0)) {
    (void)webView;
    if (!decisionHandler) {
        return;
    }
    switch (type) {
        case WKMediaCaptureTypeCamera:
        case WKMediaCaptureTypeMicrophone:
        case WKMediaCaptureTypeCameraAndMicrophone:
            break;
        default:
            decisionHandler(WKPermissionDecisionDeny);
            return;
    }
    if (!origin || !frame || !frame.isMainFrame) {
        decisionHandler(WKPermissionDecisionDeny);
        return;
    }
    NSString *scheme = origin.protocol ?: @"";
    NSString *host = origin.host ?: @"";
    NSInteger port = origin.port;
    if (scheme.length == 0 || host.length == 0) {
        decisionHandler(WKPermissionDecisionDeny);
        return;
    }
    WKSecurityOrigin *frameOrigin = frame.securityOrigin;
    if (!frameOrigin ||
        ![frameOrigin.protocol.lowercaseString isEqualToString:scheme.lowercaseString] ||
        ![frameOrigin.host.lowercaseString isEqualToString:host.lowercaseString] ||
        frameOrigin.port != port) {
        decisionHandler(WKPermissionDecisionDeny);
        return;
    }
    BOOL allowed = WaoOriginMatchesTrusted(
        scheme,
        host,
        port,
        self.trustedOriginScheme,
        self.trustedOriginHost,
        self.trustedOriginPort);
    decisionHandler(allowed ? WKPermissionDecisionGrant : WKPermissionDecisionDeny);
}

- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)navigationAction windowFeatures:(WKWindowFeatures *)windowFeatures {
    (void)webView;
    (void)configuration;
    (void)windowFeatures;
    NSURL *url = navigationAction.request.URL;
    if (navigationAction.sourceFrame.mainFrame && url && ([url.scheme.lowercaseString isEqualToString:@"http"] || [url.scheme.lowercaseString isEqualToString:@"https"])) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    return nil;
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> * _Nullable))completionHandler {
    (void)webView;
    (void)frame;
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        completionHandler(result == NSModalResponseOK ? panel.URLs : nil);
    }];
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"WAO · 消息";
    alert.informativeText = message ?: @"";
    [alert addButtonWithTitle:@"确定"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse returnCode) {
        (void)returnCode;
        completionHandler();
    }];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"WAO · 消息";
    alert.informativeText = message ?: @"";
    [alert addButtonWithTitle:@"确定"];
    [alert addButtonWithTitle:@"取消"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse returnCode) {
        completionHandler(returnCode == NSAlertFirstButtonReturn);
    }];
}

@end

int main(int argc, const char *argv[]) {
    (void)argc;
    (void)argv;
    @autoreleasepool {
        NSDictionary<NSString *, NSString *> *env = [[NSProcessInfo processInfo] environment];
        NSString *portStr = env[@"WAO_BRIDGE_PORT"];
        NSString *token = env[@"WAO_BRIDGE_TOKEN"];
        NSString *room = env[@"WAO_INITIAL_ROOM"] ?: @"";
        NSString *message = env[@"WAO_INITIAL_MESSAGE"] ?: @"";
        NSInteger port = portStr.integerValue;
        if (port <= 0 || token.length == 0) {
            return 2;
        }
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        WaoChatAppDelegate *delegate = [[WaoChatAppDelegate alloc] init];
        delegate.port = port;
        delegate.token = token;
        delegate.initialRoom = room;
        delegate.initialMessage = IsDigitsOnly(message) ? message : @"";
        NSString *trustedOriginEnv = env[@"WAO_TRUSTED_SERVER_ORIGIN"];
        [delegate updateTrustedOriginString:(trustedOriginEnv.length > 0 ? trustedOriginEnv : @"https://wao.wayuwa.cn")];
        [NSApp setDelegate:delegate];
        [NSApp run];
    }
    return 0;
}
