#import "direct_media_overlay_mac.h"

#import <AppKit/AppKit.h>
#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#include <stdatomic.h>

static void wao_overlay_run_on_main_sync(dispatch_block_t block) {
  if ([NSThread isMainThread]) {
    block();
  } else {
    dispatch_sync(dispatch_get_main_queue(), block);
  }
}

// ============================================================================
// 1. Auxiliary Excluded Window Registry (Thread-Safe)
// ============================================================================

static _Atomic int64_t gWaoBorderWindowNumber = 0;
static _Atomic int64_t gWaoPipWindowNumber = 0;

void wao_dm_overlay_set_pip_window_number(int64_t window_number) {
  atomic_store(&gWaoPipWindowNumber, window_number > 0 ? window_number : 0);
}

size_t wao_dm_overlay_get_excluded_window_numbers(int64_t *out_numbers, size_t max_count) {
  if (!out_numbers || max_count == 0) {
    return 0;
  }
  size_t count = 0;
  int64_t borderNum = atomic_load(&gWaoBorderWindowNumber);
  if (borderNum > 0 && count < max_count) {
    out_numbers[count++] = borderNum;
  }
  int64_t pipNum = atomic_load(&gWaoPipWindowNumber);
  if (pipNum > 0 && pipNum != borderNum && count < max_count) {
    out_numbers[count++] = pipNum;
  }
  return count;
}

// ============================================================================
// 2. Coordinate & Screen Helpers
// ============================================================================

static NSScreen *wao_overlay_screen_for_display_id(CGDirectDisplayID displayId) {
  for (NSScreen *screen in [NSScreen screens]) {
    NSNumber *num = screen.deviceDescription[@"NSScreenNumber"];
    if (num && (CGDirectDisplayID)num.unsignedIntValue == displayId) {
      return screen;
    }
  }
  return nil;
}

static CGFloat wao_overlay_primary_screen_max_y(void) {
  NSScreen *primary = [NSScreen screens].firstObject;
  return primary ? NSMaxY(primary.frame) : 0.0;
}

static NSRect wao_overlay_appkit_rect_from_quartz(CGRect quartzRect) {
  CGFloat primaryMaxY = wao_overlay_primary_screen_max_y();
  CGFloat appKitY = primaryMaxY - CGRectGetMaxY(quartzRect);
  return NSMakeRect(quartzRect.origin.x, appKitY, quartzRect.size.width, quartzRect.size.height);
}

static NSScreen *wao_overlay_screen_containing_rect(NSRect appKitRect) {
  NSPoint center = NSMakePoint(NSMidX(appKitRect), NSMidY(appKitRect));
  for (NSScreen *screen in [NSScreen screens]) {
    if (NSPointInRect(center, screen.frame)) {
      return screen;
    }
  }
  NSScreen *best = nil;
  CGFloat bestArea = 0.0;
  for (NSScreen *screen in [NSScreen screens]) {
    NSRect inter = NSIntersectionRect(appKitRect, screen.frame);
    CGFloat area = inter.size.width * inter.size.height;
    if (area > bestArea) {
      bestArea = area;
      best = screen;
    }
  }
  return best ?: [NSScreen screens].firstObject;
}

static NSRect wao_overlay_window_border_frame(CGRect quartzBounds, NSScreen **outScreen) {
  NSRect appKitWin = wao_overlay_appkit_rect_from_quartz(quartzBounds);
  NSScreen *screen = wao_overlay_screen_containing_rect(appKitWin);
  if (outScreen) {
    *outScreen = screen;
  }
  NSRect expanded = NSInsetRect(appKitWin, -3.0, -3.0);
  if (screen) {
    NSRect clipped = NSIntersectionRect(expanded, screen.frame);
    if (!NSIsEmptyRect(clipped)) {
      return clipped;
    }
  }
  return expanded;
}

static CGPathRef wao_overlay_create_border_path(
    CGRect rect, CGFloat topRadius, CGFloat bottomRadius) {
  CGFloat w = CGRectGetWidth(rect);
  CGFloat h = CGRectGetHeight(rect);
  if (w <= 0.0 || h <= 0.0) {
    return CGPathCreateWithRect(CGRectZero, NULL);
  }
  CGFloat maxR = MIN(w, h) * 0.5;
  CGFloat tr = MIN(MAX(0.0, topRadius), maxR);
  CGFloat br = MIN(MAX(0.0, bottomRadius), maxR);

  if (tr <= 0.0 && br <= 0.0) {
    return CGPathCreateWithRect(rect, NULL);
  }
  if (fabs(tr - br) < 0.01) {
    return CGPathCreateWithRoundedRect(rect, tr, tr, NULL);
  }

  // AppKit non-flipped layer coordinates: minY = bottom, maxY = top.
  CGFloat minX = CGRectGetMinX(rect);
  CGFloat maxX = CGRectGetMaxX(rect);
  CGFloat minY = CGRectGetMinY(rect);
  CGFloat maxY = CGRectGetMaxY(rect);

  CGMutablePathRef path = CGPathCreateMutable();
  // Start on bottom edge near bottom-left.
  CGPathMoveToPoint(path, NULL, minX + br, minY);
  // Bottom edge -> bottom-right corner
  if (br > 0.0) {
    CGPathAddArcToPoint(path, NULL, maxX, minY, maxX, minY + br, br);
  } else {
    CGPathAddLineToPoint(path, NULL, maxX, minY);
  }
  // Right edge -> top-right corner
  if (tr > 0.0) {
    CGPathAddArcToPoint(path, NULL, maxX, maxY, maxX - tr, maxY, tr);
  } else {
    CGPathAddLineToPoint(path, NULL, maxX, maxY);
  }
  // Top edge -> top-left corner
  if (tr > 0.0) {
    CGPathAddArcToPoint(path, NULL, minX, maxY, minX, maxY - tr, tr);
  } else {
    CGPathAddLineToPoint(path, NULL, minX, maxY);
  }
  // Left edge -> bottom-left corner
  if (br > 0.0) {
    CGPathAddArcToPoint(path, NULL, minX, minY, minX + br, minY, br);
  } else {
    CGPathAddLineToPoint(path, NULL, minX, minY);
  }
  CGPathCloseSubpath(path);
  return path;
}

// ============================================================================
// 3. Retina Crisp Green Border View (CAShapeLayer)
// ============================================================================

@interface WaoShareBorderView : NSView
@property(nonatomic, strong) CAShapeLayer *outerHaloLayer;
@property(nonatomic, strong) CAShapeLayer *greenStrokeLayer;
@property(nonatomic, assign) CGFloat topCornerRadius;
@property(nonatomic, assign) CGFloat bottomCornerRadius;
@property(nonatomic, assign) CGFloat renderScale;
- (void)updateStrokeWithTopRadius:(CGFloat)topRadius
                     bottomRadius:(CGFloat)bottomRadius
                            scale:(CGFloat)scale;
@end

@implementation WaoShareBorderView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  self.wantsLayer = YES;
  self.layer.backgroundColor = NSColor.clearColor.CGColor;

  _outerHaloLayer = [CAShapeLayer layer];
  _outerHaloLayer.fillColor = NSColor.clearColor.CGColor;
  _outerHaloLayer.strokeColor =
      [NSColor colorWithSRGBRed:0.0 green:0.0 blue:0.0 alpha:0.28].CGColor;
  _outerHaloLayer.lineWidth = 1.0;

  _greenStrokeLayer = [CAShapeLayer layer];
  _greenStrokeLayer.fillColor = NSColor.clearColor.CGColor;
  // Shared screen green (#22C55E) matching Feishu/Teams high-contrast border.
  _greenStrokeLayer.strokeColor =
      [NSColor colorWithSRGBRed:34.0 / 255.0 green:197.0 / 255.0 blue:94.0 / 255.0 alpha:1.0].CGColor;
  _greenStrokeLayer.lineWidth = 4.0;

  [self.layer addSublayer:_outerHaloLayer];
  [self.layer addSublayer:_greenStrokeLayer];
  _renderScale = 2.0;
  return self;
}

- (void)updateStrokeWithTopRadius:(CGFloat)topRadius
                     bottomRadius:(CGFloat)bottomRadius
                            scale:(CGFloat)scale {
  self.topCornerRadius = topRadius;
  self.bottomCornerRadius = bottomRadius;
  self.renderScale = scale > 0.0 ? scale : 1.0;
  [self refreshPaths];
}

- (void)setFrameSize:(NSSize)newSize {
  [super setFrameSize:newSize];
  [self refreshPaths];
}

- (void)refreshPaths {
  [CATransaction begin];
  [CATransaction setDisableActions:YES];

  CGRect bounds = self.bounds;
  CGFloat scale = self.renderScale > 0.0 ? self.renderScale : 1.0;
  self.layer.contentsScale = scale;
  self.outerHaloLayer.contentsScale = scale;
  self.greenStrokeLayer.contentsScale = scale;
  self.outerHaloLayer.frame = bounds;
  self.greenStrokeLayer.frame = bounds;

  // Outer 1px crisp dark halo along the perimeter so the green border stays clear on white pages.
  CGFloat haloWidth = 1.0 / scale;
  self.outerHaloLayer.lineWidth = haloWidth;
  CGRect haloRect = CGRectInset(bounds, haloWidth * 0.5, haloWidth * 0.5);
  CGPathRef haloPath =
      wao_overlay_create_border_path(haloRect, self.topCornerRadius, self.bottomCornerRadius);
  self.outerHaloLayer.path = haloPath;
  CGPathRelease(haloPath);

  // Inner 4pt green stroke inset by 2pt so all 4 edges sit fully inside the display/window bounds.
  CGRect greenRect = CGRectInset(bounds, 2.0, 2.0);
  CGFloat innerTopR = MAX(0.0, self.topCornerRadius - 1.5);
  CGFloat innerBottomR = MAX(0.0, self.bottomCornerRadius - 1.5);
  CGPathRef greenPath = wao_overlay_create_border_path(greenRect, innerTopR, innerBottomR);
  self.greenStrokeLayer.path = greenPath;
  CGPathRelease(greenPath);

  [CATransaction commit];
}

@end

// ============================================================================
// 4. WaoShareBorderController (Display + Single-Window Tracking)
// ============================================================================

typedef NS_ENUM(NSInteger, WaoShareBorderMode) {
  WaoShareBorderModeNone = 0,
  WaoShareBorderModeDisplay = 1,
  WaoShareBorderModeWindow = 2,
};

@interface WaoShareBorderController : NSObject
@property(nonatomic, strong, nullable) NSPanel *panel;
@property(nonatomic, strong, nullable) WaoShareBorderView *borderView;
@property(nonatomic, assign) WaoShareBorderMode mode;
@property(nonatomic, assign) CGDirectDisplayID targetDisplayId;
@property(nonatomic, assign) CGWindowID targetWindowId;
@property(nonatomic, strong, nullable) dispatch_source_t trackingTimer;
@property(nonatomic, strong, nullable) id screenParamsObserver;
@end

@implementation WaoShareBorderController

+ (instancetype)shared {
  static WaoShareBorderController *instance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    instance = [WaoShareBorderController new];
  });
  return instance;
}

- (void)installScreenObserverIfNeeded {
  if (self.screenParamsObserver) {
    return;
  }
  __weak typeof(self) weakSelf = self;
  self.screenParamsObserver = [[NSNotificationCenter defaultCenter]
      addObserverForName:NSApplicationDidChangeScreenParametersNotification
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification * _Nonnull note) {
                (void)note;
                [weakSelf handleScreenParametersChanged];
              }];
}

- (void)stopTrackingTimer {
  if (self.trackingTimer) {
    dispatch_source_cancel(self.trackingTimer);
    self.trackingTimer = nil;
  }
}

- (void)hideAndReleaseOnMain {
  [self stopTrackingTimer];
  self.mode = WaoShareBorderModeNone;
  self.targetDisplayId = 0;
  self.targetWindowId = 0;
  atomic_store(&gWaoBorderWindowNumber, 0);
  if (self.panel) {
    [self.panel orderOut:nil];
    self.panel.contentView = nil;
    self.panel = nil;
  }
  self.borderView = nil;
}

- (NSPanel *)createBorderPanelWithFrame:(NSRect)frame
                                  level:(NSWindowLevel)level
                     collectionBehavior:(NSWindowCollectionBehavior)behavior {
  NSPanel *panel = [[NSPanel alloc]
      initWithContentRect:frame
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  panel.opaque = NO;
  panel.backgroundColor = NSColor.clearColor;
  panel.hasShadow = NO;
  panel.releasedWhenClosed = NO;
  panel.animationBehavior = NSWindowAnimationBehaviorNone;
  panel.ignoresMouseEvents = YES;
  panel.hidesOnDeactivate = NO;
  panel.canHide = NO;
  panel.sharingType = NSWindowSharingNone;
  panel.level = level;
  panel.collectionBehavior = behavior;

  WaoShareBorderView *view =
      [[WaoShareBorderView alloc] initWithFrame:NSMakeRect(0, 0, frame.size.width, frame.size.height)];
  view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  panel.contentView = view;
  self.borderView = view;
  return panel;
}

- (void)applyDisplayLayout:(NSScreen *)screen {
  if (!screen || !self.panel || !self.borderView) {
    return;
  }
  NSRect frame = screen.frame;
  CGFloat scale = screen.backingScaleFactor > 0.0 ? screen.backingScaleFactor : 1.0;
  CGFloat topRadius = 0.0;
  if (@available(macOS 12.0, *)) {
    if (screen.safeAreaInsets.top > 0.0) {
      topRadius = 10.0;
    }
  }
  [self.panel setFrame:frame display:NO];
  [self.borderView updateStrokeWithTopRadius:topRadius bottomRadius:0.0 scale:scale];
  [self.panel orderFrontRegardless];
  [self.panel displayIfNeeded];
  [CATransaction flush];
}

- (int64_t)showForDisplayOnMain:(CGDirectDisplayID)displayId {
  [self hideAndReleaseOnMain];
  [self installScreenObserverIfNeeded];

  NSScreen *screen = wao_overlay_screen_for_display_id(displayId);
  if (!screen) {
    return 0;
  }

  NSWindowCollectionBehavior behavior =
      NSWindowCollectionBehaviorCanJoinAllSpaces |
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorStationary |
      NSWindowCollectionBehaviorIgnoresCycle;
  if (@available(macOS 13.0, *)) {
    behavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
  }

  self.mode = WaoShareBorderModeDisplay;
  self.targetDisplayId = displayId;
  self.panel = [self createBorderPanelWithFrame:screen.frame
                                          level:NSStatusWindowLevel
                             collectionBehavior:behavior];
  [self applyDisplayLayout:screen];

  int64_t winNum = (int64_t)self.panel.windowNumber;
  atomic_store(&gWaoBorderWindowNumber, winNum > 0 ? winNum : 0);
  return winNum;
}

- (void)refreshTrackedWindowOnMain {
  if (self.mode != WaoShareBorderModeWindow || self.targetWindowId == 0 || !self.panel) {
    return;
  }
  CFArrayRef list = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListOptionIncludingWindow,
      self.targetWindowId);
  if (!list) {
    [self.panel orderOut:nil];
    return;
  }
  BOOL visibleOnSpace = NO;
  CGRect quartzBounds = CGRectZero;
  if (CFArrayGetCount(list) > 0) {
    NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(list, 0);
    NSNumber *onscreen = info[(id)kCGWindowIsOnscreen];
    NSDictionary *boundsDict = info[(id)kCGWindowBounds];
    if ((!onscreen || onscreen.boolValue) &&
        boundsDict &&
        CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &quartzBounds) &&
        quartzBounds.size.width > 1.0 &&
        quartzBounds.size.height > 1.0) {
      visibleOnSpace = YES;
    }
  }
  CFRelease(list);

  if (!visibleOnSpace) {
    if (self.panel.isVisible) {
      [self.panel orderOut:nil];
    }
    return;
  }

  NSScreen *screen = nil;
  NSRect nextFrame = wao_overlay_window_border_frame(quartzBounds, &screen);
  CGFloat scale = (screen && screen.backingScaleFactor > 0.0) ? screen.backingScaleFactor : 2.0;
  if (!NSEqualRects(self.panel.frame, nextFrame)) {
    [self.panel setFrame:nextFrame display:NO];
  }
  [self.borderView updateStrokeWithTopRadius:12.0 bottomRadius:12.0 scale:scale];
  if (!self.panel.isVisible) {
    [self.panel orderFrontRegardless];
  }
}

- (int64_t)showForWindowOnMain:(CGWindowID)windowId initialQuartzBounds:(CGRect)initialBounds {
  [self hideAndReleaseOnMain];
  [self installScreenObserverIfNeeded];

  if (windowId == 0) {
    return 0;
  }

  NSScreen *screen = nil;
  NSRect frame = wao_overlay_window_border_frame(initialBounds, &screen);
  if (frame.size.width < 10.0 || frame.size.height < 10.0) {
    return 0;
  }

  // Single-window border does NOT set CanJoinAllSpaces so it never floats orphaned in other Spaces.
  NSWindowCollectionBehavior behavior =
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorStationary |
      NSWindowCollectionBehaviorIgnoresCycle;

  self.mode = WaoShareBorderModeWindow;
  self.targetWindowId = windowId;
  self.panel = [self createBorderPanelWithFrame:frame
                                          level:NSFloatingWindowLevel
                             collectionBehavior:behavior];
  CGFloat scale = (screen && screen.backingScaleFactor > 0.0) ? screen.backingScaleFactor : 2.0;
  [self.borderView updateStrokeWithTopRadius:12.0 bottomRadius:12.0 scale:scale];
  [self.panel orderFrontRegardless];
  [self.panel displayIfNeeded];
  [CATransaction flush];

  int64_t winNum = (int64_t)self.panel.windowNumber;
  atomic_store(&gWaoBorderWindowNumber, winNum > 0 ? winNum : 0);

  // Poll target window bounds & on-screen status every 90ms (lightweight single-window query).
  __weak typeof(self) weakSelf = self;
  dispatch_source_t timer =
      dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
  dispatch_source_set_timer(
      timer,
      dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_MSEC),
      90 * NSEC_PER_MSEC,
      15 * NSEC_PER_MSEC);
  dispatch_source_set_event_handler(timer, ^{
    [weakSelf refreshTrackedWindowOnMain];
  });
  self.trackingTimer = timer;
  dispatch_resume(timer);

  return winNum;
}

- (void)handleScreenParametersChanged {
  if (self.mode == WaoShareBorderModeDisplay) {
    NSScreen *screen = wao_overlay_screen_for_display_id(self.targetDisplayId);
    if (!screen) {
      [self hideAndReleaseOnMain];
      return;
    }
    [self applyDisplayLayout:screen];
  } else if (self.mode == WaoShareBorderModeWindow) {
    [self refreshTrackedWindowOnMain];
  }
}

@end

// ============================================================================
// 5. C Entry Points
// ============================================================================

int64_t wao_dm_border_show_display(CGDirectDisplayID display_id) {
  @autoreleasepool {
    __block int64_t winNum = 0;
    wao_overlay_run_on_main_sync(^{
      winNum = [[WaoShareBorderController shared] showForDisplayOnMain:display_id];
    });
    return winNum;
  }
}

int64_t wao_dm_border_show_window(CGWindowID window_id, CGRect initial_quartz_bounds) {
  @autoreleasepool {
    __block int64_t winNum = 0;
    wao_overlay_run_on_main_sync(^{
      winNum = [[WaoShareBorderController shared]
          showForWindowOnMain:window_id initialQuartzBounds:initial_quartz_bounds];
    });
    return winNum;
  }
}

void wao_dm_border_hide(void) {
  @autoreleasepool {
    wao_overlay_run_on_main_sync(^{
      [[WaoShareBorderController shared] hideAndReleaseOnMain];
    });
  }
}

// ============================================================================
// 6. Native Non-Activating Floating PiP Panel (WaoDirectMediaPipPanel)
// ============================================================================

static WaoPipActionCallback gWaoPipActionCallback = NULL;
// 0 = disabled, 1 = main layer accepts local screen zero-copy, 2 = thumb layer accepts local screen zero-copy
static _Atomic int gWaoPipLocalScreenSlot = 0;
static _Atomic BOOL gWaoPipLocalStreamActive = NO;
static _Atomic BOOL gWaoPipLocalFrameInFlight = NO;
static id<NSObject> gWaoMainProcessActivityToken = nil;

static const CGFloat kPipDefaultWidth = 440.0;
static const CGFloat kPipDefaultHeight = 336.0;
static const CGFloat kPipMinWidth = 320.0;
static const CGFloat kPipMaxWidth = 640.0;
static const CGFloat kPipHeaderHeight = 34.0;
static const CGFloat kPipFooterHeight = 44.0;
static const CGFloat kPipPadding = 10.0;
static const size_t kPipMaxJpegBytes = 384 * 1024;

static CGFloat wao_pip_height_for_width(CGFloat width) {
  CGFloat videoW = MAX(160.0, width - kPipPadding * 2.0);
  CGFloat videoH = round(videoW * 9.0 / 16.0);
  return kPipHeaderHeight + kPipFooterHeight + videoH + kPipPadding * 2.0;
}

static NSString *wao_pip_frame_defaults_key(NSScreen *screen) {
  NSNumber *num = screen.deviceDescription[@"NSScreenNumber"];
  return [NSString stringWithFormat:@"WAODirectMediaPipFrame-%@", num ?: @0];
}

static NSRect wao_pip_clamp_frame(NSRect frame, NSScreen *screen) {
  NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
  CGFloat width = MIN(kPipMaxWidth, MAX(kPipMinWidth, frame.size.width));
  if (width > visible.size.width - 16.0) {
    width = MAX(240.0, visible.size.width - 16.0);
  }
  CGFloat height = wao_pip_height_for_width(width);
  if (height > visible.size.height - 16.0) {
    height = MAX(200.0, visible.size.height - 16.0);
  }
  frame.size.width = width;
  frame.size.height = height;
  frame.origin.x = MAX(NSMinX(visible) + 8.0, MIN(frame.origin.x, NSMaxX(visible) - width - 8.0));
  frame.origin.y = MAX(NSMinY(visible) + 8.0, MIN(frame.origin.y, NSMaxY(visible) - height - 8.0));
  return frame;
}

static void wao_pip_emit_action(NSString *action) {
  WaoPipActionCallback cb = gWaoPipActionCallback;
  if (!cb || action.length == 0) {
    return;
  }
  NSString *copy = [action copy];
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @autoreleasepool {
      cb(copy.UTF8String);
    }
  });
}

@interface WaoPipButton : NSButton
@property(nonatomic, copy) NSString *pipAction;
@property(nonatomic, assign) BOOL pipActive;
@property(nonatomic, assign) BOOL pipDanger;
@end

@implementation WaoPipButton

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (void)applyVisualStyle {
  self.wantsLayer = YES;
  self.bordered = NO;
  self.layer.cornerRadius = 7.0;
  self.layer.borderWidth = 1.0;
  if (self.pipDanger) {
    self.layer.backgroundColor =
        [NSColor colorWithSRGBRed:192.0 / 255.0 green:60.0 / 255.0 blue:60.0 / 255.0 alpha:1.0].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:220.0 / 255.0 green:80.0 / 255.0 blue:80.0 / 255.0 alpha:0.9].CGColor;
    self.contentTintColor = NSColor.whiteColor;
  } else if (self.pipActive) {
    self.layer.backgroundColor =
        [NSColor colorWithSRGBRed:0.95 green:0.96 blue:0.98 alpha:0.94].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.96].CGColor;
    self.contentTintColor =
        [NSColor colorWithSRGBRed:17.0 / 255.0 green:20.0 / 255.0 blue:28.0 / 255.0 alpha:1.0];
  } else {
    self.layer.backgroundColor =
        [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.09].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.18].CGColor;
    self.contentTintColor =
        [NSColor colorWithSRGBRed:242.0 / 255.0 green:244.0 / 255.0 blue:248.0 / 255.0 alpha:1.0];
  }
  if (self.title.length > 0) {
    NSColor *fg = self.pipDanger
        ? NSColor.whiteColor
        : (self.pipActive
               ? [NSColor colorWithSRGBRed:17.0 / 255.0 green:20.0 / 255.0 blue:28.0 / 255.0 alpha:1.0]
               : [NSColor colorWithSRGBRed:242.0 / 255.0 green:244.0 / 255.0 blue:248.0 / 255.0 alpha:1.0]);
    NSMutableParagraphStyle *ps = [[NSMutableParagraphStyle alloc] init];
    ps.alignment = NSTextAlignmentCenter;
    self.attributedTitle = [[NSAttributedString alloc]
        initWithString:self.title
            attributes:@{
              NSForegroundColorAttributeName : fg,
              NSFontAttributeName : [NSFont systemFontOfSize:11.5
                                                      weight:self.pipDanger ? NSFontWeightSemibold : NSFontWeightMedium],
              NSParagraphStyleAttributeName : ps,
            }];
  }
}

@end

@interface WaoDirectMediaPipPanel : NSPanel
@property(nonatomic, copy, nullable) void (^onFrameCommitted)(void);
@end

@implementation WaoDirectMediaPipPanel

- (BOOL)canBecomeKeyWindow {
  return NO;
}

- (BOOL)canBecomeMainWindow {
  return NO;
}

@end

@interface WaoPipClickableVideoView : NSView
@property(nonatomic, copy, nullable) void (^onClick)(void);
@property(nonatomic, assign) BOOL clickable;
@property(nonatomic, assign) NSPoint downScreenPoint;
@property(nonatomic, assign) NSPoint windowInitialOrigin;
@property(nonatomic, assign) BOOL trackingDrag;
@property(nonatomic, assign) BOOL draggedBeyondThreshold;
@end

@implementation WaoPipClickableVideoView

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (void)mouseDown:(NSEvent *)event {
  if (!self.window) {
    [super mouseDown:event];
    return;
  }
  self.downScreenPoint = [self.window convertPointToScreen:event.locationInWindow];
  self.windowInitialOrigin = self.window.frame.origin;
  self.trackingDrag = YES;
  self.draggedBeyondThreshold = NO;
}

- (void)mouseDragged:(NSEvent *)event {
  if (!self.trackingDrag || !self.window) {
    return;
  }
  NSPoint cur = [self.window convertPointToScreen:event.locationInWindow];
  CGFloat dx = cur.x - self.downScreenPoint.x;
  CGFloat dy = cur.y - self.downScreenPoint.y;
  if (!self.draggedBeyondThreshold && hypot(dx, dy) >= 4.0) {
    self.draggedBeyondThreshold = YES;
  }
  if (self.draggedBeyondThreshold) {
    [self.window setFrameOrigin:NSMakePoint(self.windowInitialOrigin.x + dx,
                                            self.windowInitialOrigin.y + dy)];
  }
}

- (void)mouseUp:(NSEvent *)event {
  (void)event;
  if (!self.trackingDrag) {
    return;
  }
  BOOL didDrag = self.draggedBeyondThreshold;
  self.trackingDrag = NO;
  self.draggedBeyondThreshold = NO;
  if (didDrag) {
    if ([self.window isKindOfClass:[WaoDirectMediaPipPanel class]]) {
      WaoDirectMediaPipPanel *panel = (WaoDirectMediaPipPanel *)self.window;
      if (panel.onFrameCommitted) {
        panel.onFrameCommitted();
      }
    }
    return;
  }
  if (self.clickable && self.onClick) {
    self.onClick();
  }
}

@end

@interface WaoPipResizeGrip : NSView
@property(nonatomic, assign) NSInteger side; // -1 left, +1 right, 0 bottom only
@property(nonatomic, assign) BOOL bottom;
@property(nonatomic, assign) NSRect initialFrame;
@property(nonatomic, assign) NSPoint initialPoint;
@end

@implementation WaoPipResizeGrip

- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  [self addTrackingArea:[[NSTrackingArea alloc]
                            initWithRect:NSZeroRect
                                 options:NSTrackingCursorUpdate | NSTrackingActiveAlways |
                                         NSTrackingInVisibleRect
                                   owner:self
                                userInfo:nil]];
  return self;
}

- (NSCursor *)resizeCursor {
  if (!self.bottom) return NSCursor.resizeLeftRightCursor;
  if (!self.side) return NSCursor.resizeUpDownCursor;
  return NSCursor.resizeLeftRightCursor;
}

- (void)cursorUpdate:(NSEvent *)event {
  (void)event;
  [self.resizeCursor set];
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (void)mouseDown:(NSEvent *)event {
  self.initialFrame = self.window.frame;
  self.initialPoint = [self.window convertPointToScreen:event.locationInWindow];
  [self.resizeCursor set];
}

- (void)mouseDragged:(NSEvent *)event {
  NSPoint point = [self.window convertPointToScreen:event.locationInWindow];
  NSRect frame = self.initialFrame;
  CGFloat targetWidth = frame.size.width;
  if (self.side != 0) {
    targetWidth = frame.size.width + (CGFloat)self.side * (point.x - self.initialPoint.x);
  } else if (self.bottom) {
    CGFloat targetH = frame.size.height + (self.initialPoint.y - point.y);
    CGFloat videoH = MAX(100.0, targetH - kPipHeaderHeight - kPipFooterHeight - kPipPadding * 2.0);
    targetWidth = round(videoH * 16.0 / 9.0) + kPipPadding * 2.0;
  }
  targetWidth = MIN(kPipMaxWidth, MAX(kPipMinWidth, targetWidth));
  CGFloat targetHeight = wao_pip_height_for_width(targetWidth);
  frame.size.width = targetWidth;
  frame.size.height = targetHeight;
  if (self.side < 0) {
    frame.origin.x = NSMaxX(self.initialFrame) - targetWidth;
  }
  frame.origin.y = NSMaxY(self.initialFrame) - targetHeight;
  NSScreen *screen = self.window.screen ?: [NSScreen mainScreen] ?: [NSScreen screens].firstObject;
  frame = wao_pip_clamp_frame(frame, screen);
  [self.window setFrame:frame display:YES];
  [self.resizeCursor set];
}

- (void)mouseUp:(NSEvent *)event {
  (void)event;
  [self.window invalidateCursorRectsForView:self];
  if ([self.window isKindOfClass:[WaoDirectMediaPipPanel class]]) {
    WaoDirectMediaPipPanel *panel = (WaoDirectMediaPipPanel *)self.window;
    if (panel.onFrameCommitted) {
      panel.onFrameCommitted();
    }
  }
}

@end

@interface WaoDirectMediaPipController : NSObject <NSWindowDelegate> {
  CVPixelBufferRef _retainedLocalPixelBuffer;
  _Atomic uint64_t _mainFrameGen;
  _Atomic uint64_t _thumbFrameGen;
}
@property(nonatomic, strong, nullable) WaoDirectMediaPipPanel *panel;
@property(nonatomic, strong, nullable) NSView *cardView;
@property(nonatomic, strong, nullable) NSView *statusDot;
@property(nonatomic, strong, nullable) NSTextField *titleLabel;
@property(nonatomic, strong, nullable) NSView *qualityDot;
@property(nonatomic, strong, nullable) WaoPipClickableVideoView *mainVideoView;
@property(nonatomic, strong, nullable) CALayer *mainVideoLayer;
@property(nonatomic, strong, nullable) NSTextField *mainPlaceholderLabel;
@property(nonatomic, strong, nullable) WaoPipClickableVideoView *thumbVideoView;
@property(nonatomic, strong, nullable) CALayer *thumbVideoLayer;
@property(nonatomic, strong, nullable) WaoPipButton *micButton;
@property(nonatomic, strong, nullable) WaoPipButton *cameraButton;
@property(nonatomic, strong, nullable) WaoPipButton *dockButton;
@property(nonatomic, strong, nullable) WaoPipButton *fullscreenButton;
@property(nonatomic, strong, nullable) WaoPipButton *stopButton;
@property(nonatomic, strong) dispatch_queue_t decodeQueue;
@property(nonatomic, strong, nullable) id screenParamsObserver;
@property(nonatomic, copy) NSString *lastMainSource;
@property(nonatomic, copy) NSString *lastThumbSource;
@property(nonatomic, assign) BOOL visible;
@property(nonatomic, assign) BOOL hasThumb;
@property(nonatomic, assign) BOOL canFullscreen;
@property(nonatomic, assign) BOOL mainMirrored;
@property(nonatomic, assign) BOOL thumbMirrored;
@property(nonatomic, assign) BOOL mainIsScreen;
@property(nonatomic, assign) BOOL thumbIsScreen;
@end

@implementation WaoDirectMediaPipController

+ (instancetype)shared {
  static WaoDirectMediaPipController *instance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    instance = [WaoDirectMediaPipController new];
  });
  return instance;
}

- (instancetype)init {
  self = [super init];
  if (self) {
    dispatch_queue_attr_t attr = dispatch_queue_attr_make_with_qos_class(
        DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0);
    _decodeQueue = dispatch_queue_create("cn.wayuwa.wao.direct-media.pip-decode", attr);
    _retainedLocalPixelBuffer = NULL;
    _lastMainSource = @"";
    _lastThumbSource = @"";
    atomic_store(&_mainFrameGen, 0);
    atomic_store(&_thumbFrameGen, 0);
  }
  return self;
}

- (void)dealloc {
  if (_screenParamsObserver) {
    [[NSNotificationCenter defaultCenter] removeObserver:_screenParamsObserver];
    _screenParamsObserver = nil;
  }
  // Always clear layer contents and flush CoreAnimation before releasing any retained CVPixelBuffer.
  if (_mainVideoLayer || _thumbVideoLayer) {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    _mainVideoLayer.contents = nil;
    _thumbVideoLayer.contents = nil;
    [CATransaction commit];
    [CATransaction flush];
  }
  if (_retainedLocalPixelBuffer) {
    CVPixelBufferRelease(_retainedLocalPixelBuffer);
    _retainedLocalPixelBuffer = NULL;
  }
}

- (void)installScreenObserverIfNeededOnMain {
  if (self.screenParamsObserver) {
    return;
  }
  __weak typeof(self) weakSelf = self;
  self.screenParamsObserver = [[NSNotificationCenter defaultCenter]
      addObserverForName:NSApplicationDidChangeScreenParametersNotification
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification * _Nonnull note) {
                (void)note;
                [weakSelf clampPanelIntoVisibleScreensOnMain];
              }];
}

- (void)clampPanelIntoVisibleScreensOnMain {
  if (!self.panel || !self.visible) {
    return;
  }
  NSScreen *screen = self.panel.screen ?: [NSScreen mainScreen] ?: [NSScreen screens].firstObject;
  if (!screen) {
    return;
  }
  NSRect clamped = wao_pip_clamp_frame(self.panel.frame, screen);
  if (!NSEqualRects(self.panel.frame, clamped)) {
    [self.panel setFrame:clamped display:YES];
    [self rememberPanelFrameOnMain];
  }
}

- (void)releaseRetainedLocalPixelBufferOnMain {
  if (_retainedLocalPixelBuffer) {
    CVPixelBufferRelease(_retainedLocalPixelBuffer);
    _retainedLocalPixelBuffer = NULL;
  }
}

- (void)rememberPanelFrameOnMain {
  if (!self.panel) return;
  NSScreen *screen = self.panel.screen ?: [NSScreen mainScreen] ?: [NSScreen screens].firstObject;
  if (!screen) return;
  NSString *key = wao_pip_frame_defaults_key(screen);
  [[NSUserDefaults standardUserDefaults] setObject:NSStringFromRect(self.panel.frame) forKey:key];
}

- (NSRect)restoredInitialFrameOnMain {
  NSScreen *screen = [NSScreen mainScreen] ?: [NSScreen screens].firstObject;
  NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
  NSString *saved = screen
      ? [[NSUserDefaults standardUserDefaults] stringForKey:wao_pip_frame_defaults_key(screen)]
      : nil;
  NSRect frame = NSZeroRect;
  if (saved.length > 0) {
    frame = NSRectFromString(saved);
  }
  if (frame.size.width < kPipMinWidth || frame.size.height < 200.0) {
    CGFloat w = kPipDefaultWidth;
    CGFloat h = kPipDefaultHeight;
    frame = NSMakeRect(NSMaxX(visible) - w - 24.0, NSMinY(visible) + 84.0, w, h);
  }
  return wao_pip_clamp_frame(frame, screen);
}

- (WaoPipButton *)makeIconButtonWithSymbol:(NSString *)symbolName
                               fallbackText:(NSString *)fallback
                                    tooltip:(NSString *)tooltip
                                     action:(NSString *)actionName {
  WaoPipButton *btn = [[WaoPipButton alloc] initWithFrame:NSZeroRect];
  btn.pipAction = actionName;
  btn.toolTip = tooltip;
  btn.target = self;
  btn.action = @selector(handleButtonClick:);
  if (@available(macOS 11.0, *)) {
    NSImage *img = [NSImage imageWithSystemSymbolName:symbolName accessibilityDescription:tooltip];
    if (img) {
      NSImageSymbolConfiguration *cfg =
          [NSImageSymbolConfiguration configurationWithPointSize:13.0 weight:NSFontWeightMedium];
      btn.image = [img imageWithSymbolConfiguration:cfg];
      btn.imagePosition = NSImageOnly;
    } else {
      btn.title = fallback;
    }
  } else {
    btn.title = fallback;
  }
  [btn applyVisualStyle];
  return btn;
}

- (WaoPipButton *)makeTextButtonWithTitle:(NSString *)title
                                  tooltip:(NSString *)tooltip
                                   action:(NSString *)actionName
                                   danger:(BOOL)danger {
  WaoPipButton *btn = [[WaoPipButton alloc] initWithFrame:NSZeroRect];
  btn.pipAction = actionName;
  btn.pipDanger = danger;
  btn.title = title;
  btn.toolTip = tooltip;
  btn.target = self;
  btn.action = @selector(handleButtonClick:);
  [btn applyVisualStyle];
  return btn;
}

- (void)handleButtonClick:(id)sender {
  if ([sender isKindOfClass:[WaoPipButton class]]) {
    WaoPipButton *btn = (WaoPipButton *)sender;
    wao_pip_emit_action(btn.pipAction);
  }
}

- (void)addResizeGripsToView:(NSView *)content {
  CGFloat w = NSWidth(content.bounds);
  CGFloat h = NSHeight(content.bounds);
  for (NSInteger side = -1; side <= 1; side++) {
    WaoPipResizeGrip *bottomGrip = [[WaoPipResizeGrip alloc]
        initWithFrame:NSMakeRect(side < 0 ? 0 : side > 0 ? w - 10 : 10, 0,
                                 side ? 10 : w - 20, side ? 10 : 5)];
    bottomGrip.side = side;
    bottomGrip.bottom = YES;
    bottomGrip.autoresizingMask =
        NSViewMaxYMargin | (side < 0 ? NSViewMaxXMargin : side > 0 ? NSViewMinXMargin : NSViewWidthSizable);
    [content addSubview:bottomGrip];
    if (side == 0) continue;
    WaoPipResizeGrip *edgeGrip = [[WaoPipResizeGrip alloc]
        initWithFrame:NSMakeRect(side < 0 ? 0 : w - 5, 10, 5, h - 10)];
    edgeGrip.side = side;
    edgeGrip.bottom = NO;
    edgeGrip.autoresizingMask = NSViewHeightSizable | (side < 0 ? NSViewMaxXMargin : NSViewMinXMargin);
    [content addSubview:edgeGrip];
  }
}

- (void)layoutSubviewsOnMain {
  if (!self.cardView) return;
  NSRect bounds = self.cardView.bounds;
  CGFloat w = bounds.size.width;
  CGFloat h = bounds.size.height;

  // Header bar at top
  CGFloat headerY = h - kPipHeaderHeight;
  self.statusDot.frame = NSMakeRect(kPipPadding + 2.0, headerY + (kPipHeaderHeight - 8.0) * 0.5, 8.0, 8.0);
  self.qualityDot.frame = NSMakeRect(w - kPipPadding - 10.0, headerY + (kPipHeaderHeight - 8.0) * 0.5, 8.0, 8.0);
  self.titleLabel.frame = NSMakeRect(kPipPadding + 16.0, headerY + 7.0,
                                     MAX(60.0, w - kPipPadding * 2.0 - 34.0), 18.0);

  // Main video canvas in middle
  CGFloat videoY = kPipFooterHeight + 4.0;
  CGFloat videoH = MAX(100.0, h - kPipHeaderHeight - kPipFooterHeight - 8.0);
  CGFloat videoW = MAX(160.0, w - kPipPadding * 2.0);
  self.mainVideoView.frame = NSMakeRect(kPipPadding, videoY, videoW, videoH);
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.mainVideoLayer.frame = self.mainVideoView.bounds;
  self.mainVideoLayer.transform =
      self.mainMirrored ? CATransform3DMakeScale(-1.0, 1.0, 1.0) : CATransform3DIdentity;
  [CATransaction commit];
  self.mainPlaceholderLabel.frame = NSMakeRect(12.0, (videoH - 22.0) * 0.5, videoW - 24.0, 22.0);

  // Bottom-left PiP thumbnail inside main video canvas
  CGFloat thumbW = MIN(124.0, MAX(88.0, round(videoW * 0.28)));
  CGFloat thumbH = round(thumbW * 9.0 / 16.0);
  self.thumbVideoView.frame = NSMakeRect(8.0, 8.0, thumbW, thumbH);
  self.thumbVideoView.hidden = !self.hasThumb;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.thumbVideoLayer.frame = self.thumbVideoView.bounds;
  self.thumbVideoLayer.transform =
      self.thumbMirrored ? CATransform3DMakeScale(-1.0, 1.0, 1.0) : CATransform3DIdentity;
  [CATransaction commit];

  // Bottom control dock
  CGFloat btnH = 28.0;
  CGFloat btnY = (kPipFooterHeight - btnH) * 0.5;
  CGFloat gap = 6.0;
  CGFloat x = kPipPadding;

  self.micButton.frame = NSMakeRect(x, btnY, 32.0, btnH);
  x += 32.0 + gap;

  self.cameraButton.frame = NSMakeRect(x, btnY, 32.0, btnH);
  x += 32.0 + gap;

  CGFloat stopW = 74.0;
  CGFloat stopX = w - kPipPadding - stopW;
  self.stopButton.frame = NSMakeRect(stopX, btnY, stopW, btnH);

  CGFloat fsRight = stopX - gap;
  if (self.canFullscreen) {
    self.fullscreenButton.hidden = NO;
    CGFloat fsW = 32.0;
    self.fullscreenButton.frame = NSMakeRect(fsRight - fsW, btnY, fsW, btnH);
    fsRight -= (fsW + gap);
  } else {
    self.fullscreenButton.hidden = YES;
  }

  CGFloat dockW = MAX(68.0, fsRight - x);
  self.dockButton.frame = NSMakeRect(x, btnY, dockW, btnH);
}

- (void)ensurePanelOnMain {
  if (self.panel) return;

  NSRect frame = [self restoredInitialFrameOnMain];
  WaoDirectMediaPipPanel *panel = [[WaoDirectMediaPipPanel alloc]
      initWithContentRect:frame
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  panel.floatingPanel = YES;
  panel.hidesOnDeactivate = NO;
  panel.canHide = NO;
  panel.opaque = NO;
  panel.backgroundColor = NSColor.clearColor;
  panel.hasShadow = YES;
  panel.releasedWhenClosed = NO;
  panel.animationBehavior = NSWindowAnimationBehaviorNone;
  panel.movableByWindowBackground = YES;
  panel.sharingType = NSWindowSharingNone;
  panel.level = NSFloatingWindowLevel + 1;
  panel.minSize = NSMakeSize(kPipMinWidth, wao_pip_height_for_width(kPipMinWidth));
  panel.maxSize = NSMakeSize(kPipMaxWidth, wao_pip_height_for_width(kPipMaxWidth));
  panel.delegate = self;

  NSWindowCollectionBehavior behavior =
      NSWindowCollectionBehaviorCanJoinAllSpaces |
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorIgnoresCycle;
  if (@available(macOS 13.0, *)) {
    behavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
  }
  panel.collectionBehavior = behavior;

  __weak typeof(self) weakSelf = self;
  panel.onFrameCommitted = ^{
    [weakSelf rememberPanelFrameOnMain];
  };

  NSView *card = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, frame.size.width, frame.size.height)];
  card.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  card.wantsLayer = YES;
  card.layer.cornerRadius = 12.0;
  card.layer.masksToBounds = YES;
  card.layer.backgroundColor =
      [NSColor colorWithSRGBRed:20.0 / 255.0 green:23.0 / 255.0 blue:32.0 / 255.0 alpha:0.96].CGColor;
  card.layer.borderWidth = 1.0;
  card.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.15].CGColor;

  NSView *statusDot = [[NSView alloc] initWithFrame:NSZeroRect];
  statusDot.wantsLayer = YES;
  statusDot.layer.cornerRadius = 4.0;
  statusDot.layer.backgroundColor =
      [NSColor colorWithSRGBRed:217.0 / 255.0 green:63.0 / 255.0 blue:63.0 / 255.0 alpha:1.0].CGColor;
  [card addSubview:statusDot];

  NSTextField *titleLabel = [NSTextField labelWithString:@"正在共享屏幕"];
  titleLabel.font = [NSFont systemFontOfSize:12.5 weight:NSFontWeightSemibold];
  titleLabel.textColor =
      [NSColor colorWithSRGBRed:242.0 / 255.0 green:244.0 / 255.0 blue:248.0 / 255.0 alpha:1.0];
  titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  [card addSubview:titleLabel];

  NSView *qualityDot = [[NSView alloc] initWithFrame:NSZeroRect];
  qualityDot.wantsLayer = YES;
  qualityDot.layer.cornerRadius = 4.0;
  qualityDot.layer.backgroundColor =
      [NSColor colorWithSRGBRed:34.0 / 255.0 green:197.0 / 255.0 blue:94.0 / 255.0 alpha:1.0].CGColor;
  [card addSubview:qualityDot];

  WaoPipClickableVideoView *mainView = [[WaoPipClickableVideoView alloc] initWithFrame:NSZeroRect];
  mainView.wantsLayer = YES;
  mainView.layer.cornerRadius = 8.0;
  mainView.layer.masksToBounds = YES;
  mainView.layer.backgroundColor =
      [NSColor colorWithSRGBRed:12.0 / 255.0 green:14.0 / 255.0 blue:19.0 / 255.0 alpha:1.0].CGColor;
  mainView.onClick = ^{
    wao_pip_emit_action(@"swap-focus");
  };

  CALayer *mainLayer = [CALayer layer];
  mainLayer.contentsGravity = kCAGravityResizeAspect;
  mainLayer.backgroundColor = NSColor.clearColor.CGColor;
  [mainView.layer addSublayer:mainLayer];

  NSTextField *placeholder = [NSTextField labelWithString:@"等待画面…"];
  placeholder.alignment = NSTextAlignmentCenter;
  placeholder.font = [NSFont systemFontOfSize:12.0 weight:NSFontWeightRegular];
  placeholder.textColor =
      [NSColor colorWithSRGBRed:196.0 / 255.0 green:202.0 / 255.0 blue:214.0 / 255.0 alpha:0.85];
  [mainView addSubview:placeholder];

  WaoPipClickableVideoView *thumbView = [[WaoPipClickableVideoView alloc] initWithFrame:NSZeroRect];
  thumbView.wantsLayer = YES;
  thumbView.clickable = YES;
  thumbView.toolTip = @"点击互换主副画面";
  thumbView.layer.cornerRadius = 6.0;
  thumbView.layer.masksToBounds = YES;
  thumbView.layer.borderWidth = 1.0;
  thumbView.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.28].CGColor;
  thumbView.layer.backgroundColor =
      [NSColor colorWithSRGBRed:24.0 / 255.0 green:27.0 / 255.0 blue:34.0 / 255.0 alpha:1.0].CGColor;
  thumbView.onClick = ^{
    wao_pip_emit_action(@"swap-focus");
  };
  CALayer *thumbLayer = [CALayer layer];
  thumbLayer.contentsGravity = kCAGravityResizeAspectFill;
  [thumbView.layer addSublayer:thumbLayer];
  [mainView addSubview:thumbView];
  [card addSubview:mainView];

  WaoPipButton *micBtn = [self makeIconButtonWithSymbol:@"mic.slash.fill"
                                           fallbackText:@"麦"
                                                tooltip:@"开麦"
                                                 action:@"toggle-mic"];
  WaoPipButton *camBtn = [self makeIconButtonWithSymbol:@"video.slash.fill"
                                           fallbackText:@"摄"
                                                tooltip:@"开启摄像头"
                                                 action:@"toggle-camera"];
  WaoPipButton *dockBtn = [self makeTextButtonWithTitle:@"还原停靠"
                                                tooltip:@"还原停靠到聊天区顶部"
                                                 action:@"dock"
                                                 danger:NO];
  WaoPipButton *fsBtn = [self makeIconButtonWithSymbol:@"arrow.up.left.and.arrow.down.right"
                                          fallbackText:@"全"
                                               tooltip:@"全屏查看"
                                                action:@"fullscreen"];
  WaoPipButton *stopBtn = [self makeTextButtonWithTitle:@"停止共享"
                                                tooltip:@"停止共享"
                                                 action:@"stop"
                                                 danger:YES];
  [card addSubview:micBtn];
  [card addSubview:camBtn];
  [card addSubview:dockBtn];
  [card addSubview:fsBtn];
  [card addSubview:stopBtn];

  [self addResizeGripsToView:card];

  panel.contentView = card;
  self.panel = panel;
  self.cardView = card;
  self.statusDot = statusDot;
  self.titleLabel = titleLabel;
  self.qualityDot = qualityDot;
  self.mainVideoView = mainView;
  self.mainVideoLayer = mainLayer;
  self.mainPlaceholderLabel = placeholder;
  self.thumbVideoView = thumbView;
  self.thumbVideoLayer = thumbLayer;
  self.micButton = micBtn;
  self.cameraButton = camBtn;
  self.dockButton = dockBtn;
  self.fullscreenButton = fsBtn;
  self.stopButton = stopBtn;

  [self layoutSubviewsOnMain];
}

- (void)windowDidResize:(NSNotification *)notification {
  if (notification.object == self.panel) {
    [self layoutSubviewsOnMain];
  }
}

- (void)windowDidMove:(NSNotification *)notification {
  if (notification.object == self.panel) {
    [self rememberPanelFrameOnMain];
  }
}

- (void)updateSymbolForButton:(WaoPipButton *)btn
                       symbol:(NSString *)symbolName
                      tooltip:(NSString *)tooltip
                       active:(BOOL)active {
  btn.pipActive = active;
  btn.toolTip = tooltip;
  if (@available(macOS 11.0, *)) {
    NSImage *img = [NSImage imageWithSystemSymbolName:symbolName accessibilityDescription:tooltip];
    if (img) {
      NSImageSymbolConfiguration *cfg =
          [NSImageSymbolConfiguration configurationWithPointSize:13.0 weight:NSFontWeightMedium];
      btn.image = [img imageWithSymbolConfiguration:cfg];
    }
  }
  [btn applyVisualStyle];
}

- (int)syncStateDictOnMain:(NSDictionary *)dict {
  BOOL visible = [dict[@"visible"] boolValue];
  if (!visible) {
    [self closePanelOnMain];
    return 0;
  }

  BOOL wasVisible = self.visible;
  [self ensurePanelOnMain];
  [self installScreenObserverIfNeededOnMain];

  NSString *title = [dict[@"title"] isKindOfClass:[NSString class]] ? dict[@"title"] : @"正在共享屏幕";
  NSString *placeholder = [dict[@"placeholder"] isKindOfClass:[NSString class]] ? dict[@"placeholder"] : @"等待画面…";
  NSString *dockLabel = [dict[@"dockLabel"] isKindOfClass:[NSString class]] ? dict[@"dockLabel"] : @"还原停靠";
  NSString *stopLabel = [dict[@"stopLabel"] isKindOfClass:[NSString class]] ? dict[@"stopLabel"] : @"停止共享";
  NSString *quality = [dict[@"quality"] isKindOfClass:[NSString class]] ? dict[@"quality"] : @"good";
  NSString *mainSource = [dict[@"mainSource"] isKindOfClass:[NSString class]] ? dict[@"mainSource"] : @"";
  NSString *rawThumbSource = [dict[@"thumbSource"] isKindOfClass:[NSString class]] ? dict[@"thumbSource"] : @"";
  BOOL screenOn = [dict[@"screenOn"] boolValue];
  BOOL micOn = [dict[@"micOn"] boolValue];
  BOOL cameraOn = [dict[@"cameraOn"] boolValue];
  BOOL canFullscreen = [dict[@"canFullscreen"] boolValue];
  BOOL hasThumb = [dict[@"hasThumb"] boolValue];
  NSString *thumbSource = hasThumb ? rawThumbSource : @"";
  BOOL mainMirrored = [dict[@"mainMirrored"] boolValue];
  BOOL thumbMirrored = [dict[@"thumbMirrored"] boolValue];
  BOOL mainSwappable = [dict[@"mainSwappable"] boolValue];
  BOOL thumbSwappable = dict[@"thumbSwappable"] != nil ? [dict[@"thumbSwappable"] boolValue] : hasThumb;

  int prevLocalSlot = atomic_load(&gWaoPipLocalScreenSlot);
  int nextLocalSlot = 0;
  if ([mainSource isEqualToString:@"local-screen"]) {
    nextLocalSlot = 1;
  } else if (hasThumb && [thumbSource isEqualToString:@"local-screen"]) {
    nextLocalSlot = 2;
  }
  atomic_store(&gWaoPipLocalScreenSlot, nextLocalSlot);

  BOOL mainSourceChanged = ![self.lastMainSource isEqualToString:mainSource];
  BOOL thumbSourceChanged = ![self.lastThumbSource isEqualToString:thumbSource];
  BOOL clearMain = mainSourceChanged || mainSource.length == 0 || (prevLocalSlot == 1 && nextLocalSlot != 1);
  BOOL clearThumb = thumbSourceChanged || thumbSource.length == 0 || !hasThumb || (prevLocalSlot == 2 && nextLocalSlot != 2);

  if (clearMain) {
    atomic_fetch_add(&_mainFrameGen, 1);
  }
  if (clearThumb) {
    atomic_fetch_add(&_thumbFrameGen, 1);
  }

  // Strictly clear CALayer contents and flush CoreAnimation BEFORE releasing CVPixelBuffer.
  if (clearMain || clearThumb || prevLocalSlot != nextLocalSlot) {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    if (clearMain) {
      self.mainVideoLayer.contents = nil;
    }
    if (clearThumb) {
      self.thumbVideoLayer.contents = nil;
    }
    [CATransaction commit];
    [CATransaction flush];
    if (prevLocalSlot != nextLocalSlot || clearMain || clearThumb) {
      if ((prevLocalSlot == 1 && clearMain) || (prevLocalSlot == 2 && clearThumb) || prevLocalSlot != nextLocalSlot) {
        [self releaseRetainedLocalPixelBufferOnMain];
      }
    }
  }

  self.lastMainSource = [mainSource copy];
  self.lastThumbSource = [thumbSource copy];

  BOOL mainIsScreen = [mainSource isEqualToString:@"local-screen"] || [mainSource isEqualToString:@"remote-screen"];
  BOOL thumbIsScreen = [thumbSource isEqualToString:@"local-screen"] || [thumbSource isEqualToString:@"remote-screen"];
  self.mainIsScreen = mainIsScreen;
  self.thumbIsScreen = thumbIsScreen;
  self.mainVideoLayer.contentsGravity = mainIsScreen ? kCAGravityResizeAspect : kCAGravityResizeAspectFill;
  self.thumbVideoLayer.contentsGravity = thumbIsScreen ? kCAGravityResizeAspect : kCAGravityResizeAspectFill;
  self.mainMirrored = mainMirrored;
  self.thumbMirrored = thumbMirrored;
  self.mainVideoView.clickable = mainSwappable;
  self.thumbVideoView.clickable = thumbSwappable;
  self.thumbVideoView.toolTip = thumbSwappable ? @"点击互换主副画面" : nil;
  self.hasThumb = hasThumb;
  self.canFullscreen = canFullscreen;

  self.titleLabel.stringValue = title.length > 0 ? title : @"正在共享屏幕";
  self.mainPlaceholderLabel.stringValue = placeholder;
  self.mainPlaceholderLabel.hidden = (self.mainVideoLayer.contents != nil);

  // Status indicator color
  if (screenOn) {
    self.statusDot.layer.backgroundColor =
        [NSColor colorWithSRGBRed:217.0 / 255.0 green:63.0 / 255.0 blue:63.0 / 255.0 alpha:1.0].CGColor;
  } else if (cameraOn) {
    self.statusDot.layer.backgroundColor =
        [NSColor colorWithSRGBRed:31.0 / 255.0 green:157.0 / 255.0 blue:92.0 / 255.0 alpha:1.0].CGColor;
  } else {
    self.statusDot.layer.backgroundColor =
        [NSColor colorWithSRGBRed:148.0 / 255.0 green:163.0 / 255.0 blue:184.0 / 255.0 alpha:1.0].CGColor;
  }

  // Quality dot color
  if ([quality isEqualToString:@"poor"]) {
    self.qualityDot.layer.backgroundColor =
        [NSColor colorWithSRGBRed:240.0 / 255.0 green:98.0 / 255.0 blue:98.0 / 255.0 alpha:1.0].CGColor;
  } else if ([quality isEqualToString:@"fair"]) {
    self.qualityDot.layer.backgroundColor =
        [NSColor colorWithSRGBRed:224.0 / 255.0 green:172.0 / 255.0 blue:82.0 / 255.0 alpha:1.0].CGColor;
  } else {
    self.qualityDot.layer.backgroundColor =
        [NSColor colorWithSRGBRed:34.0 / 255.0 green:197.0 / 255.0 blue:94.0 / 255.0 alpha:1.0].CGColor;
  }

  [self updateSymbolForButton:self.micButton
                       symbol:micOn ? @"mic.fill" : @"mic.slash.fill"
                      tooltip:micOn ? @"静音" : @"开麦"
                       active:micOn];
  [self updateSymbolForButton:self.cameraButton
                       symbol:cameraOn ? @"video.fill" : @"video.slash.fill"
                      tooltip:cameraOn ? @"关闭摄像头" : @"开启摄像头"
                       active:cameraOn];
  self.dockButton.title = dockLabel.length > 0 ? dockLabel : @"还原停靠";
  [self.dockButton applyVisualStyle];
  self.stopButton.title = stopLabel.length > 0 ? stopLabel : @"停止共享";
  [self.stopButton applyVisualStyle];

  [self layoutSubviewsOnMain];

  if (!self.panel.isVisible) {
    [self.panel orderFrontRegardless];
    [self.panel displayIfNeeded];
    [CATransaction flush];
  }
  self.visible = YES;

  int64_t winNum = (int64_t)self.panel.windowNumber;
  wao_dm_overlay_set_pip_window_number(winNum);
  if (!wasVisible) {
    // Dynamically update active display SCStream filter to exclude the PiP panel (anti-recursion).
    wao_direct_media_update_excluded_windows();
  }
  return 1;
}

- (void)closePanelOnMain {
  BOOL wasVisible = self.visible;
  self.visible = NO;
  atomic_store(&gWaoPipLocalScreenSlot, 0);
  atomic_fetch_add(&_mainFrameGen, 1);
  atomic_fetch_add(&_thumbFrameGen, 1);
  self.lastMainSource = @"";
  self.lastThumbSource = @"";
  wao_dm_overlay_set_pip_window_number(0);

  // Clear layer contents and flush CoreAnimation synchronously BEFORE releasing CVPixelBuffer.
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.mainVideoLayer.contents = nil;
  self.thumbVideoLayer.contents = nil;
  [CATransaction commit];
  [CATransaction flush];
  [self releaseRetainedLocalPixelBufferOnMain];

  if (self.panel) {
    [self rememberPanelFrameOnMain];
    [self.panel orderOut:nil];
    self.panel.delegate = nil;
    self.panel.contentView = nil;
    self.panel = nil;
  }
  self.cardView = nil;
  self.statusDot = nil;
  self.titleLabel = nil;
  self.qualityDot = nil;
  self.mainVideoView = nil;
  self.mainVideoLayer = nil;
  self.mainPlaceholderLabel = nil;
  self.thumbVideoView = nil;
  self.thumbVideoLayer = nil;
  self.micButton = nil;
  self.cameraButton = nil;
  self.dockButton = nil;
  self.fullscreenButton = nil;
  self.stopButton = nil;

  if (wasVisible) {
    wao_direct_media_update_excluded_windows();
  }
}

- (void)clearLocalScreenOnMain {
  int slot = atomic_load(&gWaoPipLocalScreenSlot);
  if (slot == 1) {
    atomic_fetch_add(&_mainFrameGen, 1);
  } else if (slot == 2) {
    atomic_fetch_add(&_thumbFrameGen, 1);
  }
  // Clear CALayer contents and flush CoreAnimation BEFORE releasing CVPixelBuffer.
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  if (slot == 1) {
    self.mainVideoLayer.contents = nil;
    self.mainPlaceholderLabel.hidden = NO;
  } else if (slot == 2) {
    self.thumbVideoLayer.contents = nil;
  }
  [CATransaction commit];
  [CATransaction flush];
  [self releaseRetainedLocalPixelBufferOnMain];
}

- (void)presentLocalPixelBufferOnMain:(CVPixelBufferRef)pixelBuffer {
  int slot = atomic_load(&gWaoPipLocalScreenSlot);
  if (!self.visible || slot == 0 || !pixelBuffer || !atomic_load(&gWaoPipLocalStreamActive)) {
    return;
  }
  CALayer *targetLayer = (slot == 1) ? self.mainVideoLayer : self.thumbVideoLayer;
  if (!targetLayer) {
    return;
  }

  IOSurfaceRef surface = CVPixelBufferGetIOSurface(pixelBuffer);
  if (surface != NULL) {
    // Retain new buffer, bind its IOSurface, commit AND flush to WindowServer BEFORE releasing the old buffer.
    CVPixelBufferRetain(pixelBuffer);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    targetLayer.contents = (__bridge id)surface;
    if (slot == 1) {
      self.mainPlaceholderLabel.hidden = YES;
    }
    [CATransaction commit];
    [CATransaction flush];
    if (_retainedLocalPixelBuffer) {
      CVPixelBufferRelease(_retainedLocalPixelBuffer);
    }
    _retainedLocalPixelBuffer = pixelBuffer;
    return;
  }

  // Fallback for non-IOSurface software buffers: copy into an independent CGImageRef.
  if (CVPixelBufferLockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly) == kCVReturnSuccess) {
    CGImageRef cgImg = NULL;
    @try {
      size_t w = CVPixelBufferGetWidth(pixelBuffer);
      size_t h = CVPixelBufferGetHeight(pixelBuffer);
      size_t stride = CVPixelBufferGetBytesPerRow(pixelBuffer);
      void *base = CVPixelBufferGetBaseAddress(pixelBuffer);
      if (w > 0 && h > 0 && stride >= w * 4 && base) {
        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if (cs) {
          CGContextRef ctx = CGBitmapContextCreate(
              NULL, w, h, 8, w * 4, cs,
              kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaNoneSkipFirst);
          if (ctx) {
            uint8_t *dst = (uint8_t *)CGBitmapContextGetData(ctx);
            if (dst) {
              for (size_t y = 0; y < h; y++) {
                memcpy(dst + y * w * 4, (const uint8_t *)base + y * stride, w * 4);
              }
              cgImg = CGBitmapContextCreateImage(ctx);
            }
            CGContextRelease(ctx);
          }
          CGColorSpaceRelease(cs);
        }
      }
    } @finally {
      CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
    }
    if (cgImg) {
      [CATransaction begin];
      [CATransaction setDisableActions:YES];
      targetLayer.contents = (__bridge_transfer id)cgImg;
      if (slot == 1) {
        self.mainPlaceholderLabel.hidden = YES;
      }
      [CATransaction commit];
    }
  }
}

- (int)pushJpegFrame:(NSData *)jpegData slot:(int)slot {
  if (!jpegData.length || jpegData.length > kPipMaxJpegBytes || (slot != 0 && slot != 1)) {
    return 0;
  }
  uint64_t expectedGen = (slot == 0) ? atomic_load(&_mainFrameGen) : atomic_load(&_thumbFrameGen);
  __weak typeof(self) weakSelf = self;
  dispatch_async(self.decodeQueue, ^{
    @autoreleasepool {
      CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)jpegData, NULL);
      if (!src) return;
      CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
      CFRelease(src);
      if (!img) return;
      dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
          WaoDirectMediaPipController *strongSelf = weakSelf;
          if (!strongSelf || !strongSelf.visible) {
            CGImageRelease(img);
            return;
          }
          uint64_t currentGen = (slot == 0)
              ? atomic_load(&strongSelf->_mainFrameGen)
              : atomic_load(&strongSelf->_thumbFrameGen);
          if (currentGen != expectedGen) {
            // Source switched or cleared while this JPEG was decoding; discard stale frame.
            CGImageRelease(img);
            return;
          }
          NSString *slotSource = (slot == 0) ? strongSelf.lastMainSource : strongSelf.lastThumbSource;
          if (slotSource.length == 0 || [slotSource isEqualToString:@"local-screen"]) {
            CGImageRelease(img);
            return;
          }
          int localSlot = atomic_load(&gWaoPipLocalScreenSlot);
          if ((slot == 0 && localSlot == 1) || (slot == 1 && localSlot == 2)) {
            // Local zero-copy screen owns this slot; ignore stale canvas frames.
            CGImageRelease(img);
            return;
          }
          CALayer *targetLayer = (slot == 0) ? strongSelf.mainVideoLayer : strongSelf.thumbVideoLayer;
          if (!targetLayer) {
            CGImageRelease(img);
            return;
          }
          [CATransaction begin];
          [CATransaction setDisableActions:YES];
          targetLayer.contents = (__bridge_transfer id)img;
          if (slot == 0) {
            strongSelf.mainPlaceholderLabel.hidden = YES;
          }
          [CATransaction commit];
        }
      });
    }
  });
  return 1;
}

@end

// ============================================================================
// 7. Native Floating PiP C Entry Points
// ============================================================================

void wao_dm_pip_set_action_callback(WaoPipActionCallback callback) {
  gWaoPipActionCallback = callback;
}

int wao_dm_pip_sync_json(const char *state_json) {
  @autoreleasepool {
    if (!state_json || !state_json[0]) {
      return 0;
    }
    NSData *data = [NSData dataWithBytes:state_json length:strlen(state_json)];
    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![parsed isKindOfClass:[NSDictionary class]]) {
      return 0;
    }
    NSDictionary *dict = (NSDictionary *)parsed;
    __block int shown = 0;
    wao_overlay_run_on_main_sync(^{
      shown = [[WaoDirectMediaPipController shared] syncStateDictOnMain:dict];
    });
    return shown;
  }
}

int wao_dm_pip_push_jpeg_frame(int slot, const uint8_t *jpeg_bytes, size_t jpeg_len) {
  @autoreleasepool {
    if (!jpeg_bytes || jpeg_len == 0 || jpeg_len > kPipMaxJpegBytes || (slot != 0 && slot != 1)) {
      return 0;
    }
    NSData *copy = [NSData dataWithBytes:jpeg_bytes length:jpeg_len];
    return [[WaoDirectMediaPipController shared] pushJpegFrame:copy slot:slot];
  }
}

void wao_dm_pip_set_local_stream_active(int active) {
  atomic_store(&gWaoPipLocalStreamActive, active != 0);
}

void wao_dm_pip_present_local_screen_pixel_buffer(void *cv_pixel_buffer) {
  if (!cv_pixel_buffer) return;
  if (!atomic_load(&gWaoPipLocalStreamActive)) return;
  if (atomic_load(&gWaoPipLocalScreenSlot) == 0) return;
  BOOL expected = NO;
  if (!atomic_compare_exchange_strong(&gWaoPipLocalFrameInFlight, &expected, YES)) {
    // Coalesce: drop frame while previous main-thread presentation is still queued.
    return;
  }
  CVPixelBufferRef pb = (CVPixelBufferRef)cv_pixel_buffer;
  CVPixelBufferRetain(pb);
  dispatch_async(dispatch_get_main_queue(), ^{
    @try {
      @autoreleasepool {
        if (atomic_load(&gWaoPipLocalStreamActive)) {
          [[WaoDirectMediaPipController shared] presentLocalPixelBufferOnMain:pb];
        }
      }
    } @finally {
      CVPixelBufferRelease(pb);
      atomic_store(&gWaoPipLocalFrameInFlight, NO);
    }
  });
}

void wao_dm_pip_clear_local_screen(void) {
  @autoreleasepool {
    atomic_store(&gWaoPipLocalStreamActive, NO);
    wao_overlay_run_on_main_sync(^{
      [[WaoDirectMediaPipController shared] clearLocalScreenOnMain];
    });
  }
}

void wao_dm_pip_close(void) {
  @autoreleasepool {
    wao_overlay_run_on_main_sync(^{
      [[WaoDirectMediaPipController shared] closePanelOnMain];
    });
  }
}

void wao_dm_set_app_activity_active(int active) {
  @autoreleasepool {
    wao_overlay_run_on_main_sync(^{
      if (active != 0) {
        if (!gWaoMainProcessActivityToken) {
          gWaoMainProcessActivityToken = [[NSProcessInfo processInfo]
              beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
                                reason:@"WAO Direct Media"];
        }
      } else if (gWaoMainProcessActivityToken) {
        [[NSProcessInfo processInfo] endActivity:gWaoMainProcessActivityToken];
        gWaoMainProcessActivityToken = nil;
      }
    });
  }
}
