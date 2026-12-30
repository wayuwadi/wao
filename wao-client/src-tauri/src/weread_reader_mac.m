#import "weread_reader_mac.h"

#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>

static const CGFloat kWaoWeReadTopbarHeight = 34.0;
static const CGFloat kWaoWeReadTopbarControlHeight = 24.0;
static const CGFloat kWaoWeReadDefaultWidth = 760.0;
static const CGFloat kWaoWeReadDefaultHeight = 820.0;
static const CGFloat kWaoWeReadMinWidth = 480.0;
static const CGFloat kWaoWeReadMinHeight = 460.0;
static const int32_t kWaoWeReadMinBrightness = 65;
static const int32_t kWaoWeReadMaxBrightness = 100;
static const NSTimeInterval kWaoWeReadPrefsSaveDebounceSeconds = 0.35;
static NSString *const kWaoWeReadHomeURL = @"https://weread.qq.com/";
static NSString *const kWaoWeReadAudioURL = @"https://weread.qq.com/web/category/audiobooks";

static WaoWeReadSyncNotesCallback gSyncNotesCb = NULL;
static WaoWeReadDockRequestCallback gDockRequestCb = NULL;
static WaoWeReadPrefsChangedCallback gPrefsChangedCb = NULL;
static WaoWeReadWindowClosedCallback gWindowClosedCb = NULL;
static WaoWeReadQuickClipCallback gQuickClipCb = NULL;

static void wao_weread_run_main_sync(dispatch_block_t block) {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_sync(dispatch_get_main_queue(), block);
    }
}

static int32_t wao_weread_clamp_brightness(int32_t value) {
    if (value < kWaoWeReadMinBrightness) return kWaoWeReadMinBrightness;
    if (value > kWaoWeReadMaxBrightness) return kWaoWeReadMaxBrightness;
    return value;
}

static BOOL wao_weread_is_valid_host_chars(NSString *host) {
    if (host.length == 0 || [host hasPrefix:@"."] || [host hasSuffix:@"."] || [host containsString:@".."]) {
        return NO;
    }
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyz0123456789.-"];
    return [host rangeOfCharacterFromSet:[allowed invertedSet]].location == NSNotFound;
}

static BOOL wao_weread_is_weread_host(NSString *host) {
    if (!wao_weread_is_valid_host_chars(host)) return NO;
    if ([host isEqualToString:@"weread.qq.com"]) return YES;
    if ([host hasSuffix:@".weread.qq.com"] && host.length > @".weread.qq.com".length) {
        return YES;
    }
    return NO;
}

static BOOL wao_weread_is_wechat_login_host(NSString *host) {
    if (!wao_weread_is_valid_host_chars(host)) return NO;
    return [host isEqualToString:@"open.weixin.qq.com"] ||
           [host isEqualToString:@"wx.qq.com"] ||
           [host isEqualToString:@"login.weixin.qq.com"] ||
           [host isEqualToString:@"res.wx.qq.com"];
}

// Strict security allowlist enforced inside WKNavigationDelegate and WKUIDelegate.
// Allows ONLY HTTPS on weread.qq.com / *.weread.qq.com and official WeChat QR login domains.
static BOOL wao_weread_url_allowed_navigation(NSURL *url) {
    if (!url) return NO;
    NSString *scheme = url.scheme.lowercaseString;
    if (![scheme isEqualToString:@"https"]) return NO;
    if (url.user.length > 0 || url.password.length > 0) return NO;
    if (url.port != nil && url.port.integerValue != 443) return NO;
    NSString *host = url.host.lowercaseString;
    if (host.length == 0) return NO;
    return wao_weread_is_weread_host(host) || wao_weread_is_wechat_login_host(host);
}

static BOOL wao_weread_url_allowed_open(NSURL *url) {
    if (!url) return NO;
    NSString *scheme = url.scheme.lowercaseString;
    if (![scheme isEqualToString:@"https"]) return NO;
    if (url.user.length > 0 || url.password.length > 0) return NO;
    if (url.port != nil && url.port.integerValue != 443) return NO;
    NSString *host = url.host.lowercaseString;
    return wao_weread_is_weread_host(host);
}

static NSColor *wao_rgba(CGFloat r, CGFloat g, CGFloat b, CGFloat a) {
    return [NSColor colorWithSRGBRed:r / 255.0 green:g / 255.0 blue:b / 255.0 alpha:a];
}

// ============================================================================
// Non-interactive passthrough overlay (warm-paper tint & brightness dimming)
// ============================================================================

@interface WaoWeReadPassthroughView : NSView
@end

@implementation WaoWeReadPassthroughView
- (NSView *)hitTest:(NSPoint)point {
    (void)point;
    return nil;
}
@end

// ============================================================================
// Draggable 34pt Focus Topbar Background
// ============================================================================

@interface WaoWeReadTopbarView : NSView
@property(nonatomic, strong) NSView *bottomHairline;
@end

@implementation WaoWeReadTopbarView
- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (!self) return nil;
    self.wantsLayer = YES;
    _bottomHairline = [[NSView alloc] initWithFrame:NSZeroRect];
    _bottomHairline.wantsLayer = YES;
    _bottomHairline.translatesAutoresizingMaskIntoConstraints = NO;
    [self addSubview:_bottomHairline];
    [NSLayoutConstraint activateConstraints:@[
        [_bottomHairline.leadingAnchor constraintEqualToAnchor:self.leadingAnchor],
        [_bottomHairline.trailingAnchor constraintEqualToAnchor:self.trailingAnchor],
        [_bottomHairline.bottomAnchor constraintEqualToAnchor:self.bottomAnchor],
        [_bottomHairline.heightAnchor constraintEqualToConstant:1.0],
    ]];
    return self;
}

- (BOOL)mouseDownCanMoveWindow {
    return YES;
}
@end

@interface WaoWeReadDraggableLabel : NSTextField
@end

@implementation WaoWeReadDraggableLabel
- (BOOL)mouseDownCanMoveWindow {
    return YES;
}
@end

// ============================================================================
// L3 Pill Button (24pt height, crisp continuous corners, hover + active states)
// ============================================================================

typedef NS_ENUM(NSInteger, WaoWeReadPillVariant) {
    WaoWeReadPillVariantDefault = 0,
    WaoWeReadPillVariantActiveAccent = 1,
    WaoWeReadPillVariantActiveWarm = 2,
    WaoWeReadPillVariantPrimary = 3,
};

@interface WaoWeReadPillButton : NSButton
@property(nonatomic, assign) WaoWeReadPillVariant pillVariant;
@property(nonatomic, assign) BOOL warmTheme;
@property(nonatomic, assign) BOOL hovered;
@property(nonatomic, copy) NSString *symbolName;
@property(nonatomic, copy) NSString *pillTitle;
@property(nonatomic, strong) NSTrackingArea *hoverArea;
- (void)configureWithSymbol:(NSString *)symbol title:(NSString *)title;
- (void)refreshAppearance;
@end

@implementation WaoWeReadPillButton

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (!self) return nil;
    self.bordered = NO;
    self.bezelStyle = NSBezelStyleRegularSquare;
    self.buttonType = NSButtonTypeMomentaryChange;
    self.wantsLayer = YES;
    self.layer.cornerRadius = 6.0;
    if (@available(macOS 10.15, *)) {
        self.layer.cornerCurve = kCACornerCurveContinuous;
    }
    self.layer.borderWidth = 1.0;
    self.imagePosition = NSImageLeft;
    self.imageHugsTitle = YES;
    self.alignment = NSTextAlignmentCenter;
    if ([self.cell isKindOfClass:NSButtonCell.class]) {
        ((NSButtonCell *)self.cell).imageScaling = NSImageScaleProportionallyDown;
    }
    self.focusRingType = NSFocusRingTypeExterior;
    self.translatesAutoresizingMaskIntoConstraints = NO;
    [self setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [self setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [self.heightAnchor constraintEqualToConstant:kWaoWeReadTopbarControlHeight].active = YES;
    return self;
}

- (BOOL)mouseDownCanMoveWindow {
    return NO;
}

- (NSEdgeInsets)alignmentRectInsets {
    return NSEdgeInsetsZero;
}

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (self.hoverArea) {
        [self removeTrackingArea:self.hoverArea];
    }
    self.hoverArea = [[NSTrackingArea alloc]
        initWithRect:self.bounds
             options:(NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect)
               owner:self
            userInfo:nil];
    [self addTrackingArea:self.hoverArea];
}

- (void)mouseEntered:(NSEvent *)event {
    (void)event;
    self.hovered = YES;
    [self refreshAppearance];
}

- (void)mouseExited:(NSEvent *)event {
    (void)event;
    self.hovered = NO;
    [self refreshAppearance];
}

- (void)configureWithSymbol:(NSString *)symbol title:(NSString *)title {
    self.symbolName = symbol ?: @"";
    self.pillTitle = title ?: @"";
    [self refreshAppearance];
    [self invalidateIntrinsicContentSize];
}

- (void)refreshAppearance {
    NSColor *bg = nil;
    NSColor *border = nil;
    NSColor *fg = nil;

    switch (self.pillVariant) {
        case WaoWeReadPillVariantPrimary:
            // Aligned with WAO design token --wao-primary (#4358D6) / --wao-primary-hover (#3A4CC2)
            bg = self.hovered ? wao_rgba(58, 76, 194, 1.0) : wao_rgba(67, 88, 214, 1.0);
            border = wao_rgba(58, 76, 194, 1.0);
            fg = NSColor.whiteColor;
            break;
        case WaoWeReadPillVariantActiveAccent:
            // Aligned with --wao-primary-soft (#E7EBFA) / --wao-primary-soft-2 (#DCE3FA) / --wao-primary-text (#3A4CC2)
            bg = self.hovered ? wao_rgba(220, 227, 250, 1.0) : wao_rgba(231, 235, 250, 1.0);
            border = wao_rgba(67, 88, 214, 0.78);
            fg = wao_rgba(58, 76, 194, 1.0);
            break;
        case WaoWeReadPillVariantActiveWarm:
            bg = self.hovered ? wao_rgba(241, 215, 166, 1.0) : wao_rgba(245, 223, 182, 1.0);
            border = wao_rgba(198, 138, 42, 0.85);
            fg = wao_rgba(100, 60, 5, 1.0);
            break;
        case WaoWeReadPillVariantDefault:
        default:
            if (self.warmTheme) {
                bg = self.hovered ? wao_rgba(242, 232, 212, 1.0) : wao_rgba(251, 247, 238, 1.0);
                border = wao_rgba(214, 198, 168, 1.0);
                fg = wao_rgba(52, 39, 24, 1.0);
            } else {
                bg = self.hovered ? wao_rgba(240, 242, 247, 1.0) : wao_rgba(255, 255, 255, 1.0);
                border = wao_rgba(214, 221, 233, 1.0);
                fg = wao_rgba(33, 41, 56, 1.0);
            }
            break;
    }

    self.layer.backgroundColor = bg.CGColor;
    self.layer.borderColor = border.CGColor;

    NSFont *font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium];
    if (self.pillTitle.length > 0) {
        NSAttributedString *attr = [[NSAttributedString alloc]
            initWithString:self.pillTitle
                attributes:@{
                    NSFontAttributeName: font,
                    NSForegroundColorAttributeName: fg,
                }];
        self.attributedTitle = attr;
    } else {
        self.attributedTitle = [[NSAttributedString alloc] initWithString:@""];
    }

    if (self.symbolName.length > 0) {
        if (@available(macOS 11.0, *)) {
            NSImage *img = [NSImage imageWithSystemSymbolName:self.symbolName accessibilityDescription:self.pillTitle];
            NSImageSymbolConfiguration *cfg = [NSImageSymbolConfiguration configurationWithPointSize:11.0 weight:NSFontWeightMedium];
            img = [img imageWithSymbolConfiguration:cfg];
            img.template = YES;
            self.image = img;
            self.contentTintColor = fg;
        }
        self.imagePosition = self.pillTitle.length > 0 ? NSImageLeft : NSImageOnly;
    } else {
        self.image = nil;
        self.imagePosition = NSNoImage;
    }
}

- (NSSize)intrinsicContentSize {
    NSFont *font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium];
    CGFloat textWidth = 0.0;
    if (self.pillTitle.length > 0) {
        textWidth = ceil([self.pillTitle sizeWithAttributes:@{NSFontAttributeName: font}].width);
    }
    CGFloat iconWidth = (self.symbolName.length > 0) ? 13.0 : 0.0;
    CGFloat iconGap = (self.symbolName.length > 0 && self.pillTitle.length > 0) ? 4.0 : 0.0;
    CGFloat hPad = (self.pillTitle.length > 0) ? 8.0 : 6.0;
    CGFloat total = hPad * 2.0 + iconWidth + iconGap + textWidth;
    if (total < 26.0) total = 26.0;
    return NSMakeSize(total, kWaoWeReadTopbarControlHeight);
}

@end

// ============================================================================
// Custom Crisp Brightness Slider (65%-100%, Hairline Track + Crisp Knob)
// ============================================================================

@interface WaoWeReadSliderCell : NSSliderCell
@property(nonatomic, assign) BOOL warmTheme;
@end

@implementation WaoWeReadSliderCell

- (void)drawBarInside:(NSRect)rect flipped:(BOOL)flipped {
    (void)flipped;
    CGFloat barHeight = 3.5;
    NSRect barRect = NSMakeRect(
        rect.origin.x + 2.0,
        NSMidY(rect) - barHeight / 2.0,
        MAX(4.0, rect.size.width - 4.0),
        barHeight);
    CGFloat progress = (self.maxValue > self.minValue)
        ? (CGFloat)((self.doubleValue - self.minValue) / (self.maxValue - self.minValue))
        : 1.0;
    progress = MIN(1.0, MAX(0.0, progress));

    NSColor *trackColor = self.warmTheme
        ? wao_rgba(214, 198, 168, 1.0)
        : wao_rgba(212, 219, 231, 1.0);
    NSColor *fillColor = self.warmTheme
        ? wao_rgba(196, 134, 38, 1.0)
        : wao_rgba(67, 88, 214, 1.0);

    NSBezierPath *trackPath = [NSBezierPath bezierPathWithRoundedRect:barRect xRadius:barHeight / 2.0 yRadius:barHeight / 2.0];
    [trackColor setFill];
    [trackPath fill];

    CGFloat fillWidth = MAX(barHeight, barRect.size.width * progress);
    NSRect fillRect = NSMakeRect(barRect.origin.x, barRect.origin.y, fillWidth, barHeight);
    NSBezierPath *fillPath = [NSBezierPath bezierPathWithRoundedRect:fillRect xRadius:barHeight / 2.0 yRadius:barHeight / 2.0];
    [fillColor setFill];
    [fillPath fill];
}

- (void)drawKnob:(NSRect)knobRect {
    CGFloat diameter = 11.0;
    NSRect circle = NSMakeRect(
        NSMidX(knobRect) - diameter / 2.0,
        NSMidY(knobRect) - diameter / 2.0,
        diameter,
        diameter);
    [NSGraphicsContext saveGraphicsState];
    NSShadow *shadow = [NSShadow new];
    shadow.shadowColor = [NSColor colorWithWhite:0.0 alpha:0.18];
    shadow.shadowOffset = NSMakeSize(0.0, -0.5);
    shadow.shadowBlurRadius = 2.0;
    [shadow set];
    NSBezierPath *path = [NSBezierPath bezierPathWithOvalInRect:circle];
    [NSColor.whiteColor setFill];
    [path fill];
    [NSGraphicsContext restoreGraphicsState];

    NSColor *stroke = self.warmTheme
        ? wao_rgba(176, 130, 58, 0.75)
        : wao_rgba(148, 160, 184, 0.85);
    [stroke setStroke];
    path.lineWidth = 1.0;
    [path stroke];
}

@end

@interface WaoWeReadSlider : NSSlider
@end

@implementation WaoWeReadSlider
+ (Class)cellClass {
    return WaoWeReadSliderCell.class;
}
- (BOOL)mouseDownCanMoveWindow {
    return NO;
}

- (NSEdgeInsets)alignmentRectInsets {
    return NSEdgeInsetsZero;
}
@end

// ============================================================================
// Single Reusable Native Companion Reader Controller
// ============================================================================

@interface WaoWeReadWindowController : NSObject <NSWindowDelegate, WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, strong) NSUUID *ownerUUID;
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WaoWeReadTopbarView *topbar;
@property(nonatomic, strong) NSImageView *modeIconView;
@property(nonatomic, strong) WaoWeReadDraggableLabel *titleLabel;
@property(nonatomic, strong) NSStackView *controlsStack;
@property(nonatomic, strong) WaoWeReadPillButton *audioButton;
@property(nonatomic, strong) WaoWeReadPillButton *warmPaperButton;
@property(nonatomic, strong) NSView *brightnessBox;
@property(nonatomic, strong) NSImageView *brightnessIconView;
@property(nonatomic, strong) WaoWeReadSlider *brightnessSlider;
@property(nonatomic, strong) NSLayoutConstraint *brightnessSliderWidthConstraint;
@property(nonatomic, strong) NSTextField *brightnessLabel;
@property(nonatomic, strong) WaoWeReadPillButton *pinButton;
@property(nonatomic, strong) WaoWeReadPillButton *dockButton;
@property(nonatomic, strong) WaoWeReadPillButton *clipButton;
@property(nonatomic, strong) WaoWeReadPillButton *syncNotesButton;
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) WaoWeReadPassthroughView *warmPaperOverlay;
@property(nonatomic, strong) WaoWeReadPassthroughView *brightnessOverlay;
@property(nonatomic, strong) NSView *errorContainer;
@property(nonatomic, strong) NSTextField *errorLabel;
@property(nonatomic, strong) WaoWeReadPillButton *retryButton;
@property(nonatomic, strong) NSTimer *prefsSaveTimer;
@property(nonatomic, assign) BOOL prefsDirty;

@property(nonatomic, copy) NSString *bookId;
@property(nonatomic, copy) NSString *bookTitle;
@property(nonatomic, copy) NSString *currentURLString;
@property(nonatomic, copy) NSString *savedReadURLString;
@property(nonatomic, assign) BOOL audioMode;
@property(nonatomic, assign) BOOL warmPaper;
@property(nonatomic, assign) int32_t brightness;
@property(nonatomic, assign) BOOL pinned;
@property(nonatomic, assign) BOOL bossHidden;
@property(nonatomic, assign) NSRect savedBossFrame;
@property(nonatomic, assign) BOOL hasSavedBossFrame;
@property(nonatomic, assign) BOOL closingIntentionally;
@property(nonatomic, assign) NSInteger responsiveTier; // 2=full, 1=standard, 0=compact
@end

static WaoWeReadWindowController *gWeReadController = nil;

@implementation WaoWeReadWindowController

- (instancetype)initWithOwner:(NSUUID *)owner
                    warmPaper:(BOOL)warmPaper
                   brightness:(int32_t)brightness
                       pinned:(BOOL)pinned {
    self = [super init];
    if (!self) return nil;
    _ownerUUID = owner;
    _warmPaper = warmPaper;
    _brightness = wao_weread_clamp_brightness(brightness);
    _pinned = pinned;
    _responsiveTier = -1;
    _savedReadURLString = kWaoWeReadHomeURL;

    // Isolated persistent WKWebsiteDataStore: preserves WeChat QR login independently
    // from WAO's own WebView. ZERO WAO cookies, ZERO WAO auth tokens, ZERO WAO IPC bridge.
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    if (@available(macOS 14.0, *)) {
        config.websiteDataStore = [WKWebsiteDataStore dataStoreForIdentifier:owner];
    } else {
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    }
    // Keep WeChat audiobook playback seamless without blocking audio autoplay
    // or suspending when user switches focus back to WAO main window.
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;

    NSRect visible = (NSApp.mainWindow.screen ?: NSScreen.mainScreen).visibleFrame;
    CGFloat initW = MIN(kWaoWeReadDefaultWidth, MAX(kWaoWeReadMinWidth, visible.size.width - 48.0));
    CGFloat initH = MIN(kWaoWeReadDefaultHeight, MAX(kWaoWeReadMinHeight, visible.size.height - 64.0));
    NSRect frame = NSMakeRect(
        visible.origin.x + floor((visible.size.width - initW) * 0.5),
        visible.origin.y + floor((visible.size.height - initH) * 0.5),
        initW,
        initH);

    NSWindowStyleMask style = NSWindowStyleMaskTitled |
                              NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable |
                              NSWindowStyleMaskResizable |
                              NSWindowStyleMaskFullSizeContentView;
    _window = [[NSWindow alloc] initWithContentRect:frame
                                          styleMask:style
                                            backing:NSBackingStoreBuffered
                                              defer:NO];
    _window.delegate = self;
    _window.releasedWhenClosed = NO;
    _window.titlebarAppearsTransparent = YES;
    _window.titleVisibility = NSWindowTitleHidden;
    _window.title = @"WAO · 微信读书";
    _window.minSize = NSMakeSize(kWaoWeReadMinWidth, kWaoWeReadMinHeight);
    _window.movableByWindowBackground = NO;
    _window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    _window.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace | NSWindowCollectionBehaviorFullScreenAuxiliary;

    NSView *content = _window.contentView;
    content.wantsLayer = YES;

    // 1. 34pt Native Focus Topbar
    _topbar = [[WaoWeReadTopbarView alloc] initWithFrame:NSZeroRect];
    _topbar.translatesAutoresizingMaskIntoConstraints = NO;
    [content addSubview:_topbar];

    // Mode indicator icon beside book title
    _modeIconView = [[NSImageView alloc] initWithFrame:NSZeroRect];
    _modeIconView.translatesAutoresizingMaskIntoConstraints = NO;
    _modeIconView.imageScaling = NSImageScaleProportionallyDown;
    [_modeIconView setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [_modeIconView setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [_topbar addSubview:_modeIconView];

    // Book title (clean tail truncation)
    _titleLabel = [[WaoWeReadDraggableLabel alloc] initWithFrame:NSZeroRect];
    _titleLabel.translatesAutoresizingMaskIntoConstraints = NO;
    _titleLabel.editable = NO;
    _titleLabel.selectable = NO;
    _titleLabel.bordered = NO;
    _titleLabel.drawsBackground = NO;
    _titleLabel.usesSingleLineMode = YES;
    _titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    _titleLabel.font = [NSFont systemFontOfSize:12.5 weight:NSFontWeightSemibold];
    _titleLabel.stringValue = @"微信读书";
    [_titleLabel setContentHuggingPriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
    [_titleLabel setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
    [_topbar addSubview:_titleLabel];

    // Control buttons
    _audioButton = [[WaoWeReadPillButton alloc] initWithFrame:NSZeroRect];
    _audioButton.target = self;
    _audioButton.action = @selector(handleToggleAudioMode:);
    _audioButton.toolTip = @"切换微信听书（切回 WAO 主窗处理聊天/待办时不中断播放）";

    _warmPaperButton = [[WaoWeReadPillButton alloc] initWithFrame:NSZeroRect];
    _warmPaperButton.target = self;
    _warmPaperButton.action = @selector(handleToggleWarmPaper:);
    _warmPaperButton.toolTip = @"暖纸护眼模式（纯视觉滤色，不抓取页面正文）";

    // Brightness slider pill box
    _brightnessBox = [[NSView alloc] initWithFrame:NSZeroRect];
    _brightnessBox.wantsLayer = YES;
    _brightnessBox.layer.cornerRadius = 6.0;
    if (@available(macOS 10.15, *)) {
        _brightnessBox.layer.cornerCurve = kCACornerCurveContinuous;
    }
    _brightnessBox.layer.borderWidth = 1.0;
    _brightnessBox.translatesAutoresizingMaskIntoConstraints = NO;
    [_brightnessBox setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [_brightnessBox setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];

    _brightnessIconView = [[NSImageView alloc] initWithFrame:NSZeroRect];
    _brightnessIconView.translatesAutoresizingMaskIntoConstraints = NO;
    if (@available(macOS 11.0, *)) {
        NSImage *sun = [NSImage imageWithSystemSymbolName:@"sun.min.fill" accessibilityDescription:@"阅读亮度"];
        sun = [sun imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:11.0 weight:NSFontWeightMedium]];
        sun.template = YES;
        _brightnessIconView.image = sun;
    }
    [_brightnessBox addSubview:_brightnessIconView];

    _brightnessSlider = [[WaoWeReadSlider alloc] initWithFrame:NSZeroRect];
    _brightnessSlider.translatesAutoresizingMaskIntoConstraints = NO;
    _brightnessSlider.minValue = (double)kWaoWeReadMinBrightness;
    _brightnessSlider.maxValue = (double)kWaoWeReadMaxBrightness;
    _brightnessSlider.doubleValue = (double)_brightness;
    _brightnessSlider.continuous = YES;
    _brightnessSlider.target = self;
    _brightnessSlider.action = @selector(handleBrightnessChanged:);
    _brightnessSlider.toolTip = @"调节伴随阅读窗局部亮度（65%–100%，不影响系统屏幕亮度）";
    [_brightnessBox addSubview:_brightnessSlider];

    _brightnessLabel = [NSTextField labelWithString:[NSString stringWithFormat:@"%d%%", _brightness]];
    _brightnessLabel.translatesAutoresizingMaskIntoConstraints = NO;
    _brightnessLabel.alignment = NSTextAlignmentRight;
    _brightnessLabel.font = [NSFont monospacedDigitSystemFontOfSize:10.5 weight:NSFontWeightMedium];
    [_brightnessBox addSubview:_brightnessLabel];

    _brightnessSliderWidthConstraint = [_brightnessSlider.widthAnchor constraintEqualToConstant:52.0];
    [NSLayoutConstraint activateConstraints:@[
        [_brightnessBox.heightAnchor constraintEqualToConstant:kWaoWeReadTopbarControlHeight],
        [_brightnessIconView.leadingAnchor constraintEqualToAnchor:_brightnessBox.leadingAnchor constant:6.0],
        [_brightnessIconView.centerYAnchor constraintEqualToAnchor:_brightnessBox.centerYAnchor],
        [_brightnessIconView.widthAnchor constraintEqualToConstant:12.0],
        [_brightnessIconView.heightAnchor constraintEqualToConstant:12.0],
        [_brightnessSlider.leadingAnchor constraintEqualToAnchor:_brightnessIconView.trailingAnchor constant:4.0],
        [_brightnessSlider.centerYAnchor constraintEqualToAnchor:_brightnessBox.centerYAnchor],
        _brightnessSliderWidthConstraint,
        [_brightnessSlider.heightAnchor constraintEqualToConstant:16.0],
        [_brightnessLabel.leadingAnchor constraintEqualToAnchor:_brightnessSlider.trailingAnchor constant:3.0],
        [_brightnessLabel.trailingAnchor constraintEqualToAnchor:_brightnessBox.trailingAnchor constant:-6.0],
        [_brightnessLabel.centerYAnchor constraintEqualToAnchor:_brightnessBox.centerYAnchor],
        [_brightnessLabel.widthAnchor constraintEqualToConstant:29.0],
    ]];

    _pinButton = [[WaoWeReadPillButton alloc] initWithFrame:NSZeroRect];
    _pinButton.target = self;
    _pinButton.action = @selector(handleTogglePin:);
    _pinButton.toolTip = @"切换伴随阅读窗置顶状态";

    _dockButton = [[WaoWeReadPillButton alloc] initWithFrame:NSZeroRect];
    _dockButton.target = self;
    _dockButton.action = @selector(handleDockBesideMain:);
    _dockButton.toolTip = @"一键并排停靠在 WAO 主窗口旁";

    _clipButton = [[WaoWeReadPillButton alloc] initWithFrame:NSZeroRect];
    _clipButton.target = self;
    _clipButton.action = @selector(handleShowClipMenu:);
    _clipButton.toolTip = @"快传选中书摘或当前页面到 WAO 小记 / 自我对话";

    _syncNotesButton = [[WaoWeReadPillButton alloc] initWithFrame:NSZeroRect];
    _syncNotesButton.pillVariant = WaoWeReadPillVariantPrimary;
    _syncNotesButton.target = self;
    _syncNotesButton.action = @selector(handleSyncNotes:);
    _syncNotesButton.toolTip = @"唤起 WAO 阅读书房并聚焦当前书籍笔记";

    _controlsStack = [NSStackView stackViewWithViews:@[
        _audioButton,
        _warmPaperButton,
        _brightnessBox,
        _pinButton,
        _dockButton,
        _clipButton,
        _syncNotesButton,
    ]];
    _controlsStack.orientation = NSUserInterfaceLayoutOrientationHorizontal;
    _controlsStack.alignment = NSLayoutAttributeCenterY;
    _controlsStack.spacing = 5.0;
    _controlsStack.translatesAutoresizingMaskIntoConstraints = NO;
    [_controlsStack setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [_controlsStack setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [_topbar addSubview:_controlsStack];

    // 2. WKWebView filling area strictly below 34pt topbar
    _webView = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    _webView.translatesAutoresizingMaskIntoConstraints = NO;
    _webView.navigationDelegate = self;
    _webView.UIDelegate = self;
    _webView.allowsBackForwardNavigationGestures = YES;
    [content addSubview:_webView];

    // 3. Pure visual passthrough eye-care overlays over WKWebView
    // Native warm-paper layer stays ultra-subtle (0.03 alpha) so it never lifts dark ink or occludes
    // WKWebView's remote IOSurface; true multiply warm-paper tint runs inside WebKit compositor via CSS.
    _warmPaperOverlay = [[WaoWeReadPassthroughView alloc] initWithFrame:NSZeroRect];
    _warmPaperOverlay.translatesAutoresizingMaskIntoConstraints = NO;
    _warmPaperOverlay.wantsLayer = YES;
    _warmPaperOverlay.layer.backgroundColor = wao_rgba(245, 223, 176, 1.0).CGColor;
    _warmPaperOverlay.alphaValue = 0.0;
    _warmPaperOverlay.hidden = YES;
    [content addSubview:_warmPaperOverlay];

    _brightnessOverlay = [[WaoWeReadPassthroughView alloc] initWithFrame:NSZeroRect];
    _brightnessOverlay.translatesAutoresizingMaskIntoConstraints = NO;
    _brightnessOverlay.wantsLayer = YES;
    _brightnessOverlay.layer.backgroundColor = wao_rgba(12, 14, 20, 1.0).CGColor;
    _brightnessOverlay.alphaValue = 0.0;
    _brightnessOverlay.hidden = YES;
    [content addSubview:_brightnessOverlay];

    // 4. Error fallback overlay (hidden by default)
    _errorContainer = [[NSView alloc] initWithFrame:NSZeroRect];
    _errorContainer.translatesAutoresizingMaskIntoConstraints = NO;
    _errorContainer.wantsLayer = YES;
    _errorContainer.layer.cornerRadius = 10.0;
    _errorContainer.layer.backgroundColor = wao_rgba(255, 255, 255, 0.96).CGColor;
    _errorContainer.layer.borderWidth = 1.0;
    _errorContainer.layer.borderColor = wao_rgba(220, 225, 235, 1.0).CGColor;
    _errorContainer.hidden = YES;

    _errorLabel = [NSTextField labelWithString:@"微信读书页面加载失败，请检查网络后重试"];
    _errorLabel.translatesAutoresizingMaskIntoConstraints = NO;
    _errorLabel.font = [NSFont systemFontOfSize:13.0 weight:NSFontWeightMedium];
    _errorLabel.textColor = wao_rgba(51, 60, 77, 1.0);
    [_errorContainer addSubview:_errorLabel];

    _retryButton = [[WaoWeReadPillButton alloc] initWithFrame:NSZeroRect];
    _retryButton.pillVariant = WaoWeReadPillVariantPrimary;
    [_retryButton configureWithSymbol:@"arrow.clockwise" title:@"重新加载"];
    _retryButton.target = self;
    _retryButton.action = @selector(handleRetry:);
    [_errorContainer addSubview:_retryButton];
    [content addSubview:_errorContainer];

    [NSLayoutConstraint activateConstraints:@[
        // Topbar 34pt pinned at very top
        [_topbar.leadingAnchor constraintEqualToAnchor:content.leadingAnchor],
        [_topbar.trailingAnchor constraintEqualToAnchor:content.trailingAnchor],
        [_topbar.topAnchor constraintEqualToAnchor:content.topAnchor],
        [_topbar.heightAnchor constraintEqualToConstant:kWaoWeReadTopbarHeight],

        // Left title cluster starts at 78pt to clear standard macOS traffic lights cleanly
        [_modeIconView.leadingAnchor constraintEqualToAnchor:_topbar.leadingAnchor constant:78.0],
        [_modeIconView.centerYAnchor constraintEqualToAnchor:_topbar.centerYAnchor],
        [_modeIconView.widthAnchor constraintEqualToConstant:13.0],
        [_modeIconView.heightAnchor constraintEqualToConstant:13.0],

        [_titleLabel.leadingAnchor constraintEqualToAnchor:_modeIconView.trailingAnchor constant:5.0],
        [_titleLabel.centerYAnchor constraintEqualToAnchor:_topbar.centerYAnchor],
        [_titleLabel.trailingAnchor constraintEqualToAnchor:_controlsStack.leadingAnchor constant:-10.0],

        // Right control cluster (all interactive controls unified at 24pt height on topbar centerY)
        [_controlsStack.trailingAnchor constraintEqualToAnchor:_topbar.trailingAnchor constant:-10.0],
        [_controlsStack.centerYAnchor constraintEqualToAnchor:_topbar.centerYAnchor],
        [_controlsStack.heightAnchor constraintEqualToConstant:kWaoWeReadTopbarControlHeight],

        // WebView below 34pt topbar
        [_webView.leadingAnchor constraintEqualToAnchor:content.leadingAnchor],
        [_webView.trailingAnchor constraintEqualToAnchor:content.trailingAnchor],
        [_webView.topAnchor constraintEqualToAnchor:_topbar.bottomAnchor],
        [_webView.bottomAnchor constraintEqualToAnchor:content.bottomAnchor],

        // Overlays match WebView bounds
        [_warmPaperOverlay.leadingAnchor constraintEqualToAnchor:_webView.leadingAnchor],
        [_warmPaperOverlay.trailingAnchor constraintEqualToAnchor:_webView.trailingAnchor],
        [_warmPaperOverlay.topAnchor constraintEqualToAnchor:_webView.topAnchor],
        [_warmPaperOverlay.bottomAnchor constraintEqualToAnchor:_webView.bottomAnchor],

        [_brightnessOverlay.leadingAnchor constraintEqualToAnchor:_webView.leadingAnchor],
        [_brightnessOverlay.trailingAnchor constraintEqualToAnchor:_webView.trailingAnchor],
        [_brightnessOverlay.topAnchor constraintEqualToAnchor:_webView.topAnchor],
        [_brightnessOverlay.bottomAnchor constraintEqualToAnchor:_webView.bottomAnchor],

        // Error card centered in WebView
        [_errorContainer.centerXAnchor constraintEqualToAnchor:_webView.centerXAnchor],
        [_errorContainer.centerYAnchor constraintEqualToAnchor:_webView.centerYAnchor],
        [_errorLabel.topAnchor constraintEqualToAnchor:_errorContainer.topAnchor constant:16.0],
        [_errorLabel.leadingAnchor constraintEqualToAnchor:_errorContainer.leadingAnchor constant:20.0],
        [_errorLabel.trailingAnchor constraintEqualToAnchor:_errorContainer.trailingAnchor constant:-20.0],
        [_retryButton.topAnchor constraintEqualToAnchor:_errorLabel.bottomAnchor constant:12.0],
        [_retryButton.centerXAnchor constraintEqualToAnchor:_errorContainer.centerXAnchor],
        [_retryButton.bottomAnchor constraintEqualToAnchor:_errorContainer.bottomAnchor constant:-16.0],
    ]];

    [self applyPinLevel];
    [self updateResponsiveControlsForWidth:frame.size.width force:YES];
    [self applyVisualAppearance];
    [self alignTrafficLightsVertically];
    return self;
}

- (void)alignTrafficLightsVertically {
    NSButton *closeBtn = [self.window standardWindowButton:NSWindowCloseButton];
    NSButton *miniBtn = [self.window standardWindowButton:NSWindowMiniaturizeButton];
    NSButton *zoomBtn = [self.window standardWindowButton:NSWindowZoomButton];
    NSArray<NSButton *> *buttons = @[closeBtn ?: (id)NSNull.null, miniBtn ?: (id)NSNull.null, zoomBtn ?: (id)NSNull.null];
    for (id item in buttons) {
        if (![item isKindOfClass:NSButton.class]) continue;
        NSButton *btn = (NSButton *)item;
        NSView *superview = btn.superview;
        if (!superview) continue;
        NSRect f = btn.frame;
        CGFloat targetCenterFromTop = kWaoWeReadTopbarHeight * 0.5;
        CGFloat y = superview.isFlipped
            ? floor(targetCenterFromTop - f.size.height * 0.5)
            : floor(superview.bounds.size.height - targetCenterFromTop - f.size.height * 0.5);
        if (fabs(f.origin.y - y) > 0.5) {
            f.origin.y = y;
            btn.frame = f;
        }
    }
}

- (void)updateResponsiveControlsForWidth:(CGFloat)width force:(BOOL)force {
    NSInteger tier = 0;
    if (width >= 740.0) {
        tier = 2; // Full descriptive Chinese labels
    } else if (width >= 600.0) {
        tier = 1; // Concise labels (640pt mid-width tier)
    } else {
        tier = 0; // Narrow compact mode (down to 480pt)
    }
    if (!force && tier == self.responsiveTier) return;
    self.responsiveTier = tier;

    NSString *audioSymbol = self.audioMode ? @"book" : @"headphones";
    NSString *pinSymbol = self.pinned ? @"pin.fill" : @"pin";
    NSString *audioLabel = nil;
    NSString *warmLabel = nil;
    NSString *pinLabel = nil;
    NSString *dockLabel = nil;
    NSString *clipLabel = nil;
    NSString *syncLabel = nil;
    CGFloat sliderWidth = 48.0;

    if (tier == 2) {
        audioLabel = self.audioMode ? @"切回阅读" : @"微信听书";
        warmLabel = @"暖纸护眼";
        pinLabel = self.pinned ? @"已置顶" : @"置顶";
        dockLabel = @"并排停靠";
        clipLabel = @"快传";
        syncLabel = @"同步笔记";
        sliderWidth = 48.0;
    } else if (tier == 1) {
        audioLabel = self.audioMode ? @"阅读" : @"听书";
        warmLabel = @"暖纸";
        pinLabel = @"";
        dockLabel = @"";
        clipLabel = @"快传";
        syncLabel = @"同步笔记";
        sliderWidth = 42.0;
    } else {
        audioLabel = @"";
        warmLabel = @"";
        pinLabel = @"";
        dockLabel = @"";
        clipLabel = @"";
        syncLabel = @"笔记";
        sliderWidth = 36.0;
    }

    [self.audioButton configureWithSymbol:audioSymbol title:audioLabel];
    [self.warmPaperButton configureWithSymbol:@"eye" title:warmLabel];
    [self.pinButton configureWithSymbol:pinSymbol title:pinLabel];
    [self.dockButton configureWithSymbol:@"rectangle.split.2x1" title:dockLabel];
    [self.clipButton configureWithSymbol:@"text.quote" title:clipLabel];
    [self.syncNotesButton configureWithSymbol:@"square.and.pencil" title:syncLabel];
    self.brightnessSliderWidthConstraint.constant = sliderWidth;
}

- (void)applyPinLevel {
    self.window.level = self.pinned ? NSFloatingWindowLevel : NSNormalWindowLevel;
}

- (void)applyVisualAppearance {
    BOOL warm = self.warmPaper;

    // 1. Topbar surface & hairline
    self.topbar.layer.backgroundColor = warm
        ? wao_rgba(244, 236, 220, 1.0).CGColor
        : wao_rgba(248, 249, 251, 1.0).CGColor;
    self.topbar.bottomHairline.layer.backgroundColor = warm
        ? wao_rgba(225, 210, 182, 1.0).CGColor
        : wao_rgba(226, 230, 238, 1.0).CGColor;
    self.window.backgroundColor = warm
        ? wao_rgba(246, 239, 224, 1.0)
        : wao_rgba(255, 255, 255, 1.0);

    // 2. Book title & mode icon
    self.titleLabel.textColor = warm
        ? wao_rgba(51, 39, 24, 1.0)
        : wao_rgba(26, 31, 44, 1.0);
    if (@available(macOS 11.0, *)) {
        NSString *sym = self.audioMode ? @"headphones" : @"book.closed.fill";
        NSImage *icon = [NSImage imageWithSystemSymbolName:sym accessibilityDescription:@"阅读模式"];
        icon = [icon imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:11.5 weight:NSFontWeightSemibold]];
        icon.template = YES;
        self.modeIconView.image = icon;
        self.modeIconView.contentTintColor = self.audioMode
            ? wao_rgba(194, 114, 18, 1.0)
            : wao_rgba(67, 88, 214, 1.0);
    }

    // 3. Pill variants
    self.audioButton.warmTheme = warm;
    self.audioButton.pillVariant = self.audioMode ? WaoWeReadPillVariantActiveAccent : WaoWeReadPillVariantDefault;
    [self.audioButton refreshAppearance];

    self.warmPaperButton.warmTheme = warm;
    self.warmPaperButton.pillVariant = warm ? WaoWeReadPillVariantActiveWarm : WaoWeReadPillVariantDefault;
    [self.warmPaperButton refreshAppearance];

    self.pinButton.warmTheme = warm;
    self.pinButton.pillVariant = self.pinned ? WaoWeReadPillVariantActiveAccent : WaoWeReadPillVariantDefault;
    [self.pinButton refreshAppearance];

    self.dockButton.warmTheme = warm;
    self.dockButton.pillVariant = WaoWeReadPillVariantDefault;
    [self.dockButton refreshAppearance];

    self.clipButton.warmTheme = warm;
    self.clipButton.pillVariant = WaoWeReadPillVariantDefault;
    [self.clipButton refreshAppearance];

    self.syncNotesButton.warmTheme = warm;
    self.syncNotesButton.pillVariant = WaoWeReadPillVariantPrimary;
    [self.syncNotesButton refreshAppearance];

    // 4. Brightness box & custom slider (high-contrast secondary icon & readout)
    self.brightnessBox.layer.backgroundColor = warm
        ? wao_rgba(251, 247, 238, 1.0).CGColor
        : wao_rgba(255, 255, 255, 1.0).CGColor;
    self.brightnessBox.layer.borderColor = warm
        ? wao_rgba(214, 198, 168, 1.0).CGColor
        : wao_rgba(214, 221, 233, 1.0).CGColor;
    self.brightnessIconView.contentTintColor = warm
        ? wao_rgba(120, 82, 24, 1.0)
        : wao_rgba(62, 73, 94, 1.0);
    self.brightnessLabel.textColor = warm
        ? wao_rgba(56, 43, 27, 1.0)
        : wao_rgba(40, 48, 64, 1.0);
    self.brightnessLabel.stringValue = [NSString stringWithFormat:@"%d%%", self.brightness];
    self.brightnessSlider.doubleValue = (double)self.brightness;
    if ([self.brightnessSlider.cell isKindOfClass:WaoWeReadSliderCell.class]) {
        ((WaoWeReadSliderCell *)self.brightnessSlider.cell).warmTheme = warm;
        [self.brightnessSlider setNeedsDisplay:YES];
    }

    // 5. Visual-only overlays (ultra-low black-lift fallback tint + local dimming; zero OS brightness change)
    // Primary warm-paper tint uses CSS mix-blend-mode:multiply inside WKWebView so dark ink stays crisp.
    self.warmPaperOverlay.layer.backgroundColor = wao_rgba(245, 223, 176, 1.0).CGColor;
    self.warmPaperOverlay.hidden = !warm;
    self.warmPaperOverlay.alphaValue = warm ? 0.03 : 0.0;

    self.brightnessOverlay.layer.backgroundColor = warm
        ? wao_rgba(20, 15, 10, 1.0).CGColor
        : wao_rgba(12, 14, 20, 1.0).CGColor;
    CGFloat dimFraction = (100.0 - (CGFloat)self.brightness) / 100.0; // 0.0..0.35
    CGFloat dimAlpha = MIN(0.24, MAX(0.0, dimFraction * 0.55));
    self.brightnessOverlay.hidden = (dimAlpha <= 0.001);
    self.brightnessOverlay.alphaValue = dimAlpha;

    // 6. Pure cosmetic CSS warm-paper multiply styling inside WKWebView (zero content scraping)
    [self injectWarmPaperCSSIfNeeded];
}

- (void)injectWarmPaperCSSIfNeeded {
    if (!self.webView) return;
    NSString *js = self.warmPaper
        ? @"(function(){"
           "var id='wao-weread-warm-paper-style';"
           "var el=document.getElementById(id);"
           "if(!el){el=document.createElement('style');el.id=id;(document.head||document.documentElement).appendChild(el);}"
           "el.textContent='html,body{background-color:#FAF1DD !important;color:#1F1810 !important;}"
           "html::after{content:\"\";position:fixed;inset:0;pointer-events:none;z-index:2147483647;"
           "background:#FAF0DA;mix-blend-mode:multiply;}';"
           "})();"
        : @"(function(){"
           "var el=document.getElementById('wao-weread-warm-paper-style');"
           "if(el)el.remove();"
           "})();";
    [self.webView evaluateJavaScript:js completionHandler:nil];
}

- (void)scheduleDebouncedPrefsSave {
    self.prefsDirty = YES;
    if (self.prefsSaveTimer) {
        [self.prefsSaveTimer invalidate];
        self.prefsSaveTimer = nil;
    }
    __weak typeof(self) weakSelf = self;
    self.prefsSaveTimer = [NSTimer scheduledTimerWithTimeInterval:kWaoWeReadPrefsSaveDebounceSeconds
                                                          repeats:NO
                                                            block:^(NSTimer *timer) {
        (void)timer;
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) return;
        strongSelf.prefsSaveTimer = nil;
        [strongSelf flushPrefsChanged];
    }];
}

- (void)flushPrefsChanged {
    if (self.prefsSaveTimer) {
        [self.prefsSaveTimer invalidate];
        self.prefsSaveTimer = nil;
    }
    if (!self.prefsDirty) return;
    self.prefsDirty = NO;
    if (!gPrefsChangedCb) return;

    WaoWeReadRect frameRect = {0.0, 0.0, 0.0, 0.0};
    int32_t hasFrame = 0;
    if (self.window) {
        NSRect f = (self.bossHidden && self.hasSavedBossFrame) ? self.savedBossFrame : self.window.frame;
        if (f.size.width >= kWaoWeReadMinWidth && f.size.height >= kWaoWeReadMinHeight) {
            frameRect.x = f.origin.x;
            frameRect.y = f.origin.y;
            frameRect.width = f.size.width;
            frameRect.height = f.size.height;
            hasFrame = 1;
        }
    }
    gPrefsChangedCb(
        self.warmPaper ? 1 : 0,
        self.brightness,
        self.pinned ? 1 : 0,
        self.audioMode ? 1 : 0,
        hasFrame,
        frameRect);
}

- (void)openWithBookId:(NSString *)bookId
                 title:(NSString *)title
                   url:(NSString *)urlString
             audioMode:(BOOL)audioMode
             warmPaper:(BOOL)warmPaper
            brightness:(int32_t)brightness
                pinned:(BOOL)pinned
          hasDockFrame:(BOOL)hasDockFrame
             dockFrame:(WaoWeReadRect)dockFrame {
    NSURL *url = [NSURL URLWithString:urlString ?: @""];
    if (!wao_weread_url_allowed_open(url)) {
        return;
    }
    BOOL sameTarget = [self.currentURLString isEqualToString:url.absoluteString] &&
                      self.audioMode == audioMode;
    self.bookId = bookId ?: @"";
    self.bookTitle = title.length > 0 ? title : @"微信读书";
    self.audioMode = audioMode;
    self.warmPaper = warmPaper;
    self.brightness = wao_weread_clamp_brightness(brightness);
    self.pinned = pinned;

    NSString *displayTitle = self.audioMode
        ? [NSString stringWithFormat:@"%@ · 听书", self.bookTitle]
        : self.bookTitle;
    self.titleLabel.stringValue = displayTitle;
    self.titleLabel.toolTip = displayTitle;
    self.window.title = [NSString stringWithFormat:@"WAO · %@", displayTitle];

    if (!audioMode) {
        self.savedReadURLString = url.absoluteString;
    }
    if (!sameTarget || self.webView.URL == nil) {
        self.currentURLString = url.absoluteString;
        self.errorContainer.hidden = YES;
        [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
    }

    if (hasDockFrame && dockFrame.width >= kWaoWeReadMinWidth && dockFrame.height >= kWaoWeReadMinHeight) {
        NSRect target = NSMakeRect(dockFrame.x, dockFrame.y, dockFrame.width, dockFrame.height);
        [self.window setFrame:target display:YES animate:NO];
    } else if (self.bossHidden && self.hasSavedBossFrame) {
        [self.window setFrame:self.savedBossFrame display:YES animate:NO];
    }

    self.bossHidden = NO;
    if (@available(macOS 12.0, *)) {
        [self.webView setAllMediaPlaybackSuspended:NO completionHandler:nil];
    }
    [self applyPinLevel];
    [self updateResponsiveControlsForWidth:self.window.frame.size.width force:YES];
    [self applyVisualAppearance];
    [self alignTrafficLightsVertically];

    if (self.window.isMiniaturized) {
        [self.window deminiaturize:nil];
    }
    [self.window makeKeyAndOrderFront:nil];
}

// Instantaneous boss-key hide/restore:
// - On hide: saves exact frame, orders window out without reloading WKWebView,
//   preserving scroll position & WeChat login; suspends media playback so audiobook
//   does not leak audio while hidden.
// - On restore: restores exact saved frame & window level, resumes media playback.
- (BOOL)applyBossHidden:(BOOL)hide {
    if (hide) {
        if (!self.bossHidden) {
            self.savedBossFrame = self.window.frame;
            self.hasSavedBossFrame = YES;
            self.bossHidden = YES;
            if (@available(macOS 12.0, *)) {
                [self.webView setAllMediaPlaybackSuspended:YES completionHandler:nil];
            }
            [self.window orderOut:nil];
        }
        return YES;
    } else {
        if (self.bossHidden) {
            self.bossHidden = NO;
            if (self.hasSavedBossFrame) {
                [self.window setFrame:self.savedBossFrame display:YES animate:NO];
            }
            [self applyPinLevel];
            if (self.window.isMiniaturized) {
                [self.window deminiaturize:nil];
            }
            [self.window makeKeyAndOrderFront:nil];
            if (@available(macOS 12.0, *)) {
                [self.webView setAllMediaPlaybackSuspended:NO completionHandler:nil];
            }
            [self alignTrafficLightsVertically];
        }
        return NO;
    }
}

- (void)applyFrame:(WaoWeReadRect)frame {
    NSRect rect = NSMakeRect(frame.x, frame.y, frame.width, frame.height);
    [self.window setFrame:rect display:YES animate:YES];
    if (self.bossHidden) {
        self.savedBossFrame = rect;
        self.hasSavedBossFrame = YES;
    }
    [self updateResponsiveControlsForWidth:rect.size.width force:NO];
    [self alignTrafficLightsVertically];
    [self scheduleDebouncedPrefsSave];
}

- (void)closeCleanly {
    [self flushPrefsChanged];
    self.closingIntentionally = YES;
    self.webView.navigationDelegate = nil;
    self.webView.UIDelegate = nil;
    if (@available(macOS 12.0, *)) {
        [self.webView pauseAllMediaPlaybackWithCompletionHandler:nil];
    }
    [self.webView stopLoading];
    [self.webView loadHTMLString:@"" baseURL:nil];
    [self.window orderOut:nil];
    [self.window close];
}

// ============================================================================
// Topbar Control Actions
// ============================================================================

- (void)handleToggleAudioMode:(id)sender {
    (void)sender;
    self.audioMode = !self.audioMode;
    NSString *targetURLString = self.audioMode
        ? kWaoWeReadAudioURL
        : (self.savedReadURLString.length > 0 ? self.savedReadURLString : kWaoWeReadHomeURL);
    NSURL *targetURL = [NSURL URLWithString:targetURLString];
    if (wao_weread_url_allowed_open(targetURL)) {
        self.currentURLString = targetURL.absoluteString;
        self.errorContainer.hidden = YES;
        [self.webView loadRequest:[NSURLRequest requestWithURL:targetURL]];
    }
    NSString *displayTitle = self.audioMode
        ? [NSString stringWithFormat:@"%@ · 听书", self.bookTitle ?: @"微信读书"]
        : (self.bookTitle ?: @"微信读书");
    self.titleLabel.stringValue = displayTitle;
    self.titleLabel.toolTip = displayTitle;
    self.window.title = [NSString stringWithFormat:@"WAO · %@", displayTitle];

    [self updateResponsiveControlsForWidth:self.window.frame.size.width force:YES];
    [self applyVisualAppearance];
    [self scheduleDebouncedPrefsSave];
}

- (void)handleToggleWarmPaper:(id)sender {
    (void)sender;
    self.warmPaper = !self.warmPaper;
    [self applyVisualAppearance];
    [self scheduleDebouncedPrefsSave];
}

- (void)handleBrightnessChanged:(NSSlider *)sender {
    int32_t next = wao_weread_clamp_brightness((int32_t)llround(sender.doubleValue));
    if (next == self.brightness) return;
    self.brightness = next;
    [self applyVisualAppearance];
    [self scheduleDebouncedPrefsSave];
}

- (void)handleTogglePin:(id)sender {
    (void)sender;
    self.pinned = !self.pinned;
    [self applyPinLevel];
    [self updateResponsiveControlsForWidth:self.window.frame.size.width force:YES];
    [self applyVisualAppearance];
    [self scheduleDebouncedPrefsSave];
}

- (void)handleDockBesideMain:(id)sender {
    (void)sender;
    if (gDockRequestCb) {
        gDockRequestCb();
    }
}

- (void)handleShowClipMenu:(id)sender {
    (void)sender;
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"快传摘录"];
    menu.autoenablesItems = NO;

    NSMenuItem *noteItem = [[NSMenuItem alloc] initWithTitle:@"摘录到小记"
                                                      action:@selector(handleQuickClipToNote:)
                                               keyEquivalent:@""];
    noteItem.target = self;
    if (@available(macOS 11.0, *)) {
        NSImage *img = [NSImage imageWithSystemSymbolName:@"note.text" accessibilityDescription:@"摘录到小记"];
        img = [img imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:12.0 weight:NSFontWeightMedium]];
        img.template = YES;
        noteItem.image = img;
    }
    [menu addItem:noteItem];

    NSMenuItem *selfChatItem = [[NSMenuItem alloc] initWithTitle:@"发到自我对话"
                                                          action:@selector(handleQuickClipToSelfChat:)
                                                   keyEquivalent:@""];
    selfChatItem.target = self;
    if (@available(macOS 11.0, *)) {
        NSImage *img = [NSImage imageWithSystemSymbolName:@"paperplane" accessibilityDescription:@"发到自我对话"];
        img = [img imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:12.0 weight:NSFontWeightMedium]];
        img.template = YES;
        selfChatItem.image = img;
    }
    [menu addItem:selfChatItem];

    NSPoint anchor = NSMakePoint(0.0, self.clipButton.bounds.size.height + 4.0);
    [menu popUpMenuPositioningItem:nil atLocation:anchor inView:self.clipButton];
}

- (void)handleQuickClipToNote:(id)sender {
    (void)sender;
    [self triggerCompliantQuickClipWithTarget:@"note"];
}

- (void)handleQuickClipToSelfChat:(id)sender {
    (void)sender;
    [self triggerCompliantQuickClipWithTarget:@"self_chat"];
}

// Strictly compliant quick-clip extraction:
// Reads ONLY explicit user selection (window.getSelection().toString(), trimmed <= 2000 chars),
// document.title, and window.location.href. ZERO chapter DOM scraping, ZERO network interception, ZERO OCR.
- (void)triggerCompliantQuickClipWithTarget:(NSString *)target {
    if (!gQuickClipCb) return;
    NSString *safeTarget = target ?: @"note";
    NSString *fallbackBookTitle = self.bookTitle ?: @"";
    NSString *fallbackURL = self.webView.URL.absoluteString ?: (self.currentURLString ?: @"");

    if (!self.webView) {
        gQuickClipCb(safeTarget.UTF8String, "", "", fallbackURL.UTF8String, fallbackBookTitle.UTF8String);
        return;
    }

    NSString *js =
        @"(function(){"
         "var s='';"
         "try{var sel=window.getSelection?window.getSelection():null;s=sel?String(sel.toString()||''):'';}catch(e){}"
         "return {"
           "selection:s.trim().slice(0,2000),"
           "title:String(document.title||'').trim().slice(0,200),"
           "url:String(window.location?window.location.href:'').trim()"
         "};"
         "})();";

    [self.webView evaluateJavaScript:js completionHandler:^(id result, NSError *error) {
        (void)error;
        if (!gQuickClipCb) return;
        NSString *selection = @"";
        NSString *pageTitle = @"";
        NSString *pageURL = fallbackURL;
        if ([result isKindOfClass:NSDictionary.class]) {
            NSDictionary *dict = (NSDictionary *)result;
            id rawSel = dict[@"selection"];
            if ([rawSel isKindOfClass:NSString.class]) selection = (NSString *)rawSel;
            id rawTitle = dict[@"title"];
            if ([rawTitle isKindOfClass:NSString.class]) pageTitle = (NSString *)rawTitle;
            id rawUrl = dict[@"url"];
            if ([rawUrl isKindOfClass:NSString.class] && ((NSString *)rawUrl).length > 0) {
                pageURL = (NSString *)rawUrl;
            }
        }
        gQuickClipCb(
            safeTarget.UTF8String,
            selection.UTF8String,
            pageTitle.UTF8String,
            pageURL.UTF8String,
            fallbackBookTitle.UTF8String);
    }];
}

- (void)handleSyncNotes:(id)sender {
    (void)sender;
    if (gSyncNotesCb) {
        const char *bid = self.bookId ? self.bookId.UTF8String : "";
        gSyncNotesCb(bid);
    }
}

- (void)handleRetry:(id)sender {
    (void)sender;
    self.errorContainer.hidden = YES;
    NSURL *url = [NSURL URLWithString:self.currentURLString ?: kWaoWeReadHomeURL];
    if (wao_weread_url_allowed_open(url)) {
        [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
    }
}

// ============================================================================
// NSWindowDelegate
// ============================================================================

- (void)windowDidMove:(NSNotification *)notification {
    (void)notification;
    if (!self.bossHidden) {
        [self scheduleDebouncedPrefsSave];
    }
}

- (void)windowDidResize:(NSNotification *)notification {
    (void)notification;
    [self updateResponsiveControlsForWidth:self.window.frame.size.width force:NO];
    [self alignTrafficLightsVertically];
    if (!self.bossHidden) {
        [self scheduleDebouncedPrefsSave];
    }
}

- (void)windowWillClose:(NSNotification *)notification {
    (void)notification;
    [self flushPrefsChanged];
    self.webView.navigationDelegate = nil;
    self.webView.UIDelegate = nil;
    if (@available(macOS 12.0, *)) {
        [self.webView pauseAllMediaPlaybackWithCompletionHandler:nil];
    }
    [self.webView stopLoading];
    if (gWeReadController == self) {
        gWeReadController = nil;
    }
    if (!self.closingIntentionally && gWindowClosedCb) {
        gWindowClosedCb();
    }
}

// ============================================================================
// WKNavigationDelegate & WKUIDelegate (Strict Security Allowlist)
// ============================================================================

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = navigationAction.request.URL;
    WKFrameInfo *target = navigationAction.targetFrame;

#ifdef WAO_WEREAD_SCREENSHOT_HARNESS
    if ([url.scheme.lowercaseString isEqualToString:@"about"] ||
        [url.absoluteString hasPrefix:@"https://weread.qq.com/"]) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
#endif

    // Handle target="_blank" / popup links inside the same single window ONLY if allowlisted.
    if (!target) {
        if (wao_weread_url_allowed_navigation(url)) {
            [webView loadRequest:navigationAction.request];
        }
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }

    if (target.isMainFrame) {
        decisionHandler(wao_weread_url_allowed_navigation(url)
            ? WKNavigationActionPolicyAllow
            : WKNavigationActionPolicyCancel);
        return;
    }

    // Subframes (e.g. WeChat QR login iframe): allow ONLY allowlisted HTTPS domains or about:blank.
    BOOL subframeAllowed = wao_weread_url_allowed_navigation(url) ||
                           [url.absoluteString isEqualToString:@"about:blank"];
    decisionHandler(subframeAllowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (WKWebView *)webView:(WKWebView *)webView
    createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
               forNavigationAction:(WKNavigationAction *)navigationAction
                    windowFeatures:(WKWindowFeatures *)windowFeatures {
    (void)configuration;
    (void)windowFeatures;
    NSURL *url = navigationAction.request.URL;
    if (wao_weread_url_allowed_navigation(url)) {
        [webView loadRequest:navigationAction.request];
    }
    return nil;
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)webView;
    (void)navigation;
    self.errorContainer.hidden = YES;
    [self injectWarmPaperCSSIfNeeded];
}

- (void)webView:(WKWebView *)webView
    didFailProvisionalNavigation:(WKNavigation *)navigation
                       withError:(NSError *)error {
    (void)webView;
    (void)navigation;
    if (error.code != NSURLErrorCancelled) {
        self.errorContainer.hidden = NO;
    }
}

- (void)webView:(WKWebView *)webView
              didFailNavigation:(WKNavigation *)navigation
                      withError:(NSError *)error {
    (void)webView;
    (void)navigation;
    if (error.code != NSURLErrorCancelled) {
        self.errorContainer.hidden = NO;
    }
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    (void)webView;
    self.errorContainer.hidden = NO;
}

@end

// ============================================================================
// C FFI Entrypoints (called from Rust weread_reader.rs)
// ============================================================================

void wao_weread_set_callbacks(
    WaoWeReadSyncNotesCallback sync_notes_cb,
    WaoWeReadDockRequestCallback dock_request_cb,
    WaoWeReadPrefsChangedCallback prefs_changed_cb,
    WaoWeReadWindowClosedCallback window_closed_cb,
    WaoWeReadQuickClipCallback quick_clip_cb) {
    gSyncNotesCb = sync_notes_cb;
    gDockRequestCb = dock_request_cb;
    gPrefsChangedCb = prefs_changed_cb;
    gWindowClosedCb = window_closed_cb;
    gQuickClipCb = quick_clip_cb;
}

int32_t wao_weread_open(
    const char *owner_uuid,
    const char *book_id,
    const char *title,
    const char *url,
    int32_t audio_mode,
    int32_t warm_paper,
    int32_t brightness,
    int32_t pinned,
    int32_t has_dock_frame,
    WaoWeReadRect dock_frame) {
    if (!owner_uuid || !url) return 0;
    NSString *ownerStr = @(owner_uuid);
    NSString *bookIdStr = book_id ? @(book_id) : @"";
    NSString *titleStr = title ? @(title) : @"微信读书";
    NSString *urlStr = @(url);
    __block int32_t opened = 0;

    wao_weread_run_main_sync(^{
        @autoreleasepool {
            NSUUID *owner = [[NSUUID alloc] initWithUUIDString:ownerStr];
            NSURL *parsed = [NSURL URLWithString:urlStr];
            if (!owner || !wao_weread_url_allowed_open(parsed)) {
                opened = 0;
                return;
            }
            if (gWeReadController && ![gWeReadController.ownerUUID isEqual:owner]) {
                [gWeReadController closeCleanly];
                gWeReadController = nil;
            }
            if (!gWeReadController) {
                gWeReadController = [[WaoWeReadWindowController alloc]
                    initWithOwner:owner
                        warmPaper:(warm_paper != 0)
                       brightness:brightness
                           pinned:(pinned != 0)];
            }
            [gWeReadController openWithBookId:bookIdStr
                                        title:titleStr
                                          url:urlStr
                                    audioMode:(audio_mode != 0)
                                    warmPaper:(warm_paper != 0)
                                   brightness:brightness
                                       pinned:(pinned != 0)
                                 hasDockFrame:(has_dock_frame != 0)
                                    dockFrame:dock_frame];
            opened = 1;
        }
    });
    return opened;
}

int32_t wao_weread_toggle_boss_hide(void) {
    __block int32_t hidden = 0;
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            if (!gWeReadController) {
                hidden = 0;
                return;
            }
            BOOL nextHidden = !gWeReadController.bossHidden;
            hidden = [gWeReadController applyBossHidden:nextHidden] ? 1 : 0;
        }
    });
    return hidden;
}

int32_t wao_weread_set_boss_hidden(int32_t hide) {
    __block int32_t hidden = 0;
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            if (!gWeReadController) {
                hidden = 0;
                return;
            }
            hidden = [gWeReadController applyBossHidden:(hide != 0)] ? 1 : 0;
        }
    });
    return hidden;
}

int32_t wao_weread_apply_frame(WaoWeReadRect frame) {
    __block int32_t applied = 0;
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            if (!gWeReadController) {
                applied = 0;
                return;
            }
            [gWeReadController applyFrame:frame];
            applied = 1;
        }
    });
    return applied;
}

int32_t wao_weread_query_main_and_screen_frames(
    void *main_webview_ptr,
    WaoWeReadRect *out_main_frame,
    WaoWeReadRect *out_visible_frame,
    double *out_reader_width) {
    if (!out_main_frame || !out_visible_frame) return 0;
    __block int32_t ok = 0;
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            NSWindow *mainWin = nil;
            if (main_webview_ptr) {
                WKWebView *view = (__bridge WKWebView *)main_webview_ptr;
                mainWin = view.window;
            }
            if (!mainWin) {
                mainWin = NSApp.mainWindow;
            }
            NSScreen *screen = mainWin.screen ?: NSScreen.mainScreen ?: NSScreen.screens.firstObject;
            if (!screen) {
                ok = 0;
                return;
            }
            NSRect visible = screen.visibleFrame;
            NSRect mainRect = mainWin ? mainWin.frame : NSMakeRect(visible.origin.x, visible.origin.y, floor(visible.size.width * 0.55), visible.size.height);
            out_main_frame->x = mainRect.origin.x;
            out_main_frame->y = mainRect.origin.y;
            out_main_frame->width = mainRect.size.width;
            out_main_frame->height = mainRect.size.height;

            out_visible_frame->x = visible.origin.x;
            out_visible_frame->y = visible.origin.y;
            out_visible_frame->width = visible.size.width;
            out_visible_frame->height = visible.size.height;

            if (out_reader_width) {
                *out_reader_width = gWeReadController
                    ? gWeReadController.window.frame.size.width
                    : kWaoWeReadDefaultWidth;
            }
            ok = 1;
        }
    });
    return ok;
}

int32_t wao_weread_query_visible_screens(
    void *main_webview_ptr,
    WaoWeReadRect *out_frames,
    int32_t max_frames) {
    if (!out_frames || max_frames <= 0) return 0;
    __block int32_t count = 0;
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            NSWindow *mainWin = nil;
            if (main_webview_ptr) {
                WKWebView *view = (__bridge WKWebView *)main_webview_ptr;
                mainWin = view.window;
            }
            if (!mainWin) {
                mainWin = NSApp.mainWindow;
            }
            NSScreen *primary = mainWin.screen ?: NSScreen.mainScreen ?: NSScreen.screens.firstObject;
            if (primary && count < max_frames) {
                NSRect v = primary.visibleFrame;
                out_frames[count].x = v.origin.x;
                out_frames[count].y = v.origin.y;
                out_frames[count].width = v.size.width;
                out_frames[count].height = v.size.height;
                count += 1;
            }
            for (NSScreen *screen in NSScreen.screens) {
                if (count >= max_frames) break;
                if (screen == primary) continue;
                NSRect v = screen.visibleFrame;
                out_frames[count].x = v.origin.x;
                out_frames[count].y = v.origin.y;
                out_frames[count].width = v.size.width;
                out_frames[count].height = v.size.height;
                count += 1;
            }
        }
    });
    return count;
}

WaoWeReadStatus wao_weread_get_status(void) {
    __block WaoWeReadStatus status = {0, 0, 0, 0, 100, 0};
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            if (!gWeReadController) return;
            status.open = 1;
            status.hidden = gWeReadController.bossHidden ? 1 : 0;
            status.pinned = gWeReadController.pinned ? 1 : 0;
            status.warm_paper = gWeReadController.warmPaper ? 1 : 0;
            status.brightness = gWeReadController.brightness;
            status.audio_mode = gWeReadController.audioMode ? 1 : 0;
        }
    });
    return status;
}

void wao_weread_apply_prefs(int32_t warm_paper, int32_t brightness, int32_t pinned) {
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            if (!gWeReadController) return;
            gWeReadController.warmPaper = (warm_paper != 0);
            gWeReadController.brightness = wao_weread_clamp_brightness(brightness);
            gWeReadController.pinned = (pinned != 0);
            [gWeReadController applyPinLevel];
            [gWeReadController updateResponsiveControlsForWidth:gWeReadController.window.frame.size.width force:YES];
            [gWeReadController applyVisualAppearance];
        }
    });
}

void wao_weread_close(void) {
    wao_weread_run_main_sync(^{
        @autoreleasepool {
            if (gWeReadController) {
                [gWeReadController closeCleanly];
                gWeReadController = nil;
            }
        }
    });
}

int32_t wao_weread_is_allowed_navigation_url(const char *url) {
    if (!url) return 0;
    @autoreleasepool {
        NSURL *parsed = [NSURL URLWithString:@(url)];
        return wao_weread_url_allowed_navigation(parsed) ? 1 : 0;
    }
}
