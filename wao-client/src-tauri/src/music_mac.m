#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// This web view has no Tauri bridge, message handlers, custom protocols or shared WAO cookies.
static NSString *const playerURL = @"https://music.163.com/";
static BOOL musicOrigin(NSURL *url) {
    return [url.scheme.lowercaseString isEqual:@"https"] &&
           [url.host.lowercaseString isEqual:@"music.163.com"] &&
           (!url.port || url.port.integerValue == 443);
}

@interface WaoMusicPlayer : NSObject <NSWindowDelegate, WKNavigationDelegate>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WKWebView *web;
@property(nonatomic, strong) NSUUID *owner;
@property(nonatomic, strong) NSDictionary *snapshot;
@property(nonatomic) BOOL reading;
@property(nonatomic, strong) NSButton *retry;
@end

static WaoMusicPlayer *player;
@implementation WaoMusicPlayer

- (instancetype)initWithOwner:(NSUUID *)owner {
    if (!(self = [super init])) return nil;
    self.owner = owner;
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    if (@available(macOS 14.0, *)) {
        config.websiteDataStore = [WKWebsiteDataStore dataStoreForIdentifier:owner];
    } else {
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    }
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    // Use only the official site's visible controls. The QR and sign-in form stay in WebKit.
    NSString *start =
        @"if (location.origin === 'https://music.163.com') {"
         " let tries = 0; const wait = setInterval(() => {"
         "  const bar = document.querySelector('.m-playbar');"
         "  if (!bar && ++tries < 60) return;"
         "  clearInterval(wait);"
         "  if (bar?.classList.contains('m-playbar-unlock')) bar.querySelector('[data-action=lock]')?.click();"
         "  const login = document.querySelector('a.link[data-action=login]');"
         "  if (login?.offsetWidth && !document.querySelector('.m-layer')) login.click();"
         " }, 250);"
         "}";
    WKUserScript *script = [[WKUserScript alloc] initWithSource:start
        injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES
        inContentWorld:WKContentWorld.defaultClientWorld];
    [config.userContentController addUserScript:script];

    NSRect visible = (NSApp.mainWindow.screen ?: NSScreen.mainScreen).visibleFrame;
    NSRect frame = NSMakeRect(0, 0, MIN(1180, visible.size.width - 24), MIN(800, visible.size.height - 60));
    self.window = [[NSWindow alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.delegate = self;
    self.window.releasedWhenClosed = NO;
    self.window.title = @"WAO · 网易云音乐";
    self.window.minSize = NSMakeSize(760, 520);
    [self.window center];
    [self.window setFrameAutosaveName:@"WAOMusicWindow"];
    NSStackView *tools = [NSStackView stackViewWithViews:@[
        [NSButton buttonWithTitle:@"返回" target:self action:@selector(back:)],
        [NSButton buttonWithTitle:@"刷新" target:self action:@selector(refresh:)],
        [NSButton buttonWithTitle:@"收起播放器" target:self action:@selector(hide:)]
    ]];
    tools.orientation = NSUserInterfaceLayoutOrientationHorizontal;
    tools.frame = NSMakeRect(0, 0, tools.fittingSize.width + 12, 26);
    NSTitlebarAccessoryViewController *accessory = [NSTitlebarAccessoryViewController new];
    accessory.view = tools;
    accessory.layoutAttribute = NSLayoutAttributeRight;
    [self.window addTitlebarAccessoryViewController:accessory];
    self.web = [[WKWebView alloc] initWithFrame:self.window.contentView.bounds configuration:config];
    self.web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.web.navigationDelegate = self;
    self.web.allowsBackForwardNavigationGestures = YES;
    [self.window.contentView addSubview:self.web];
    [self resize];
    self.retry = [NSButton buttonWithTitle:@"网易云音乐加载失败，点击重试" target:self action:@selector(refresh:)];
    self.retry.hidden = YES;
    self.retry.translatesAutoresizingMaskIntoConstraints = NO;
    [self.window.contentView addSubview:self.retry];
    [NSLayoutConstraint activateConstraints:@[
        [self.retry.centerXAnchor constraintEqualToAnchor:self.window.contentView.centerXAnchor],
        [self.retry.centerYAnchor constraintEqualToAnchor:self.window.contentView.centerYAnchor]
    ]];
    [self refresh:nil];
    return self;
}

- (void)resize {
    self.web.pageZoom = MIN(1.0, self.window.contentView.bounds.size.width / 1110.0);
}
- (void)windowDidResize:(NSNotification *)notification { [self resize]; }
- (void)show {
    if (self.window.miniaturized) [self.window deminiaturize:nil];
    [self.window makeKeyAndOrderFront:nil];
}
- (void)back:(id)sender { if (self.web.canGoBack) [self.web goBack]; }
- (void)hide:(id)sender { [self.window orderOut:nil]; }
- (void)refresh:(id)sender {
    self.retry.hidden = YES;
    self.snapshot = @{@"open": @YES};
    self.window.title = @"WAO · 正在加载网易云音乐";
    [self.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:playerURL]]];
}
- (void)windowWillClose:(NSNotification *)notification {
    self.web.navigationDelegate = nil;
    if (@available(macOS 12.0, *)) [self.web pauseAllMediaPlaybackWithCompletionHandler:nil];
    [self.web stopLoading];
    [self.web loadHTMLString:@"" baseURL:nil];
    [self.web removeFromSuperview];
    self.web = nil;
    if (player == self) player = nil;
}
- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    WKFrameInfo *target = action.targetFrame;
    if (!target) {
        if (musicOrigin(url) && action.navigationType == WKNavigationTypeLinkActivated)
            [view loadRequest:action.request];
        decide(WKNavigationActionPolicyCancel);
        return;
    }
    BOOL allowed = musicOrigin(url) || (!target.mainFrame &&
        ([url.scheme.lowercaseString isEqual:@"https"] || [url.absoluteString isEqual:@"about:blank"]));
    decide(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    self.window.title = @"WAO · 网易云音乐";
    self.retry.hidden = YES;
}
- (void)failed {
    self.window.title = @"WAO · 网易云音乐";
    self.retry.hidden = NO;
    self.snapshot = @{@"open": @YES, @"failed": @YES};
}
- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled) [self failed];
}
- (void)webView:(WKWebView *)view didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled) [self failed];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view { [self failed]; }

// Read only the playback bar. A missing or changed selector never reports fabricated playback.
- (void)update:(NSString *)action {
    if (![self.retry isHidden] || !musicOrigin(self.web.URL)) return;
    if (self.reading && [action isEqual:@"status"]) return;
    NSString *selector = @{@"toggle": @".ply", @"prev": @".prv", @"next": @".nxt"}[action] ?: @"";
    self.reading = YES;
    NSString *script =
        @"const bar=document.querySelector('.m-playbar');"
         "if (!bar || location.origin!=='https://music.163.com') return null;"
         "if (selector) bar.querySelector(selector)?.click();"
         "const text=sel=>(bar.querySelector(sel)?.textContent||'').trim().slice(0,160);"
         "return { open:true, title:text('.words > a') || text('.words'), artist:text('.words .by'),"
         " time:text('.time'), playing:!!bar.querySelector('.ply.pas, .ply[data-action=pause]'),"
         " needsLogin:!!document.querySelector('a.link[data-action=login]')?.offsetWidth };";
    __weak WaoMusicPlayer *weakSelf = self;
    [self.web callAsyncJavaScript:script arguments:@{@"selector":selector}
        inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
        completionHandler:^(id result, NSError *error) {
            WaoMusicPlayer *strong = weakSelf;
            strong.reading = NO;
            if ([result isKindOfClass:NSDictionary.class]) strong.snapshot = result;
            if (selector.length && (error || !result)) [strong show];
        }];
}
@end

// Called exclusively on the main thread. The caller owns the returned UTF-8 JSON.
char *wao_music_action(const char *owner, const char *operation) {
    @autoreleasepool {
        NSUUID *scope = [[NSUUID alloc] initWithUUIDString:@(owner)];
        NSString *op = @(operation);
        if (!scope) return NULL;
        if (player && ![player.owner isEqual:scope]) [player.window close];
        if ([op isEqual:@"open"]) {
            if (!player) player = [[WaoMusicPlayer alloc] initWithOwner:scope];
            [player show];
        } else if ([op isEqual:@"close"]) {
            [player.window close];
        } else {
            [player update:op];
        }
        NSDictionary *state = player.snapshot ?: @{@"open":@NO};
        NSData *data = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
        return data ? strndup(data.bytes, data.length) : NULL;
    }
}
void wao_music_clear(void) {
    [player.window close];
}
