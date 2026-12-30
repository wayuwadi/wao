#import "direct_media_overlay_mac.h"

#import <AppKit/AppKit.h>
#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#include <stdatomic.h>
#include <unistd.h>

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
static _Atomic uint64_t gWaoPipClosedEpoch = 0;
static _Atomic BOOL gWaoPipMinimized = NO;
static id<NSObject> gWaoMainProcessActivityToken = nil;

static const CGFloat kPipDefaultWidth = 440.0;
static const CGFloat kPipMinWidth = 320.0;
static const CGFloat kPipMaxWidth = 640.0;
static const CGFloat kPipHeaderHeight = 32.0;
static const CGFloat kPipDockAreaHeight = 53.0;
static const CGFloat kPipDockCapsuleHeight = 38.0;
static const CGFloat kPipDockBtnSize = 30.0;
static const CGFloat kPipDockBtnGap = 8.0;
static const CGFloat kPipDockPadX = 10.0;
static const CGFloat kPipVideoInset = 8.0;
static const CGFloat kPipExpandedCornerRadius = 14.0;
static const CGFloat kPipPillWidth = 220.0;
static const CGFloat kPipPillHeight = 34.0;
static const CGFloat kPipPillCornerRadius = 17.0;
static const CGFloat kPipSnapThreshold = 20.0;
static const CGFloat kPipEdgeMargin = 16.0;
static const NSTimeInterval kPipPendingToggleGrace = 0.30;
static const size_t kPipMaxJpegBytes = 384 * 1024;

static void wao_pip_advance_closed_epoch(uint64_t epoch) {
  if (epoch == 0) {
    return;
  }
  uint64_t current = atomic_load(&gWaoPipClosedEpoch);
  while (epoch > current) {
    if (atomic_compare_exchange_weak(&gWaoPipClosedEpoch, &current, epoch)) {
      break;
    }
  }
}

static BOOL wao_pip_is_epoch_stale(uint64_t epoch) {
  return epoch > 0 && epoch <= atomic_load(&gWaoPipClosedEpoch);
}

static uint64_t wao_pip_parse_epoch(id raw) {
  if (![raw isKindOfClass:[NSNumber class]]) {
    return 0;
  }
  if (CFGetTypeID((__bridge CFTypeRef)raw) == CFBooleanGetTypeID()) {
    return 0;
  }
  long long signedVal = [(NSNumber *)raw longLongValue];
  if (signedVal <= 0) {
    return 0;
  }
  return [(NSNumber *)raw unsignedLongLongValue];
}

static BOOL wao_pip_is_wao_family_app(NSRunningApplication *app) {
  if (!app) {
    return NO;
  }
  if (app.processIdentifier == getpid()) {
    return YES;
  }
  NSString *ownBundle = NSBundle.mainBundle.bundleIdentifier.lowercaseString;
  NSString *appBundle = app.bundleIdentifier.lowercaseString;
  if (ownBundle.length > 0 && appBundle.length > 0 &&
      ([appBundle isEqualToString:ownBundle] ||
       [appBundle isEqualToString:[ownBundle stringByAppendingString:@".chat"]])) {
    return YES;
  }
  NSString *execName = app.executableURL.lastPathComponent;
  return [execName isEqualToString:@"wao-chat-helper"];
}

static CGFloat wao_pip_height_for_width(CGFloat width) {
  CGFloat videoW = MAX(160.0, width - kPipVideoInset * 2.0);
  CGFloat videoH = round(videoW * 9.0 / 16.0);
  return kPipHeaderHeight + kPipDockAreaHeight + videoH;
}

static NSString *wao_pip_frame_defaults_key(NSScreen *screen) {
  NSNumber *num = screen.deviceDescription[@"NSScreenNumber"];
  return [NSString stringWithFormat:@"WAODirectMediaPipFrame-%@", num ?: @0];
}

static NSString *wao_pip_pill_origin_defaults_key(NSScreen *screen) {
  NSNumber *num = screen.deviceDescription[@"NSScreenNumber"];
  return [NSString stringWithFormat:@"WAODirectMediaPipPillOrigin-%@", num ?: @0];
}

static NSScreen *wao_pip_target_screen_for_rect(NSRect rect) {
  NSScreen *screen = wao_overlay_screen_containing_rect(rect);
  return screen ?: [NSScreen mainScreen] ?: [NSScreen screens].firstObject;
}

static NSRect wao_pip_clamp_frame(NSRect frame, NSScreen *screen) {
  NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
  CGFloat width = MIN(kPipMaxWidth, MAX(kPipMinWidth, frame.size.width));
  if (width > visible.size.width - kPipEdgeMargin * 2.0) {
    width = MAX(240.0, visible.size.width - kPipEdgeMargin * 2.0);
  }
  CGFloat height = wao_pip_height_for_width(width);
  if (height > visible.size.height - kPipEdgeMargin * 2.0) {
    height = MAX(200.0, visible.size.height - kPipEdgeMargin * 2.0);
  }
  frame.size.width = width;
  frame.size.height = height;
  CGFloat minX = NSMinX(visible) + kPipEdgeMargin;
  CGFloat maxX = NSMaxX(visible) - width - kPipEdgeMargin;
  CGFloat minY = NSMinY(visible) + kPipEdgeMargin;
  CGFloat maxY = NSMaxY(visible) - height - kPipEdgeMargin;
  frame.origin.x = (maxX >= minX) ? MAX(minX, MIN(frame.origin.x, maxX)) : NSMinX(visible);
  frame.origin.y = (maxY >= minY) ? MAX(minY, MIN(frame.origin.y, maxY)) : NSMinY(visible);
  return frame;
}

static NSRect wao_pip_clamp_pill_frame(NSRect frame, NSScreen *screen) {
  NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
  frame.size.width = kPipPillWidth;
  frame.size.height = kPipPillHeight;
  CGFloat minX = NSMinX(visible) + kPipEdgeMargin;
  CGFloat maxX = NSMaxX(visible) - kPipPillWidth - kPipEdgeMargin;
  CGFloat minY = NSMinY(visible) + kPipEdgeMargin;
  CGFloat maxY = NSMaxY(visible) - kPipPillHeight - kPipEdgeMargin;
  frame.origin.x = (maxX >= minX) ? MAX(minX, MIN(frame.origin.x, maxX)) : NSMinX(visible);
  frame.origin.y = (maxY >= minY) ? MAX(minY, MIN(frame.origin.y, maxY)) : NSMinY(visible);
  return frame;
}

static NSRect wao_pip_snap_frame_to_screen(NSRect frame, NSRect visible) {
  CGFloat leftGap = NSMinX(frame) - NSMinX(visible);
  CGFloat rightGap = NSMaxX(visible) - NSMaxX(frame);
  if (leftGap <= kPipSnapThreshold && leftGap <= rightGap) {
    frame.origin.x = NSMinX(visible) + kPipEdgeMargin;
  } else if (rightGap <= kPipSnapThreshold) {
    frame.origin.x = NSMaxX(visible) - frame.size.width - kPipEdgeMargin;
  }
  CGFloat bottomGap = NSMinY(frame) - NSMinY(visible);
  CGFloat topGap = NSMaxY(visible) - NSMaxY(frame);
  if (bottomGap <= kPipSnapThreshold && bottomGap <= topGap) {
    frame.origin.y = NSMinY(visible) + kPipEdgeMargin;
  } else if (topGap <= kPipSnapThreshold) {
    frame.origin.y = NSMaxY(visible) - frame.size.height - kPipEdgeMargin;
  }
  return frame;
}

static BOOL wao_pip_is_nonblank_cstr(const char *s) {
  if (!s) return NO;
  while (*s != '\0') {
    unsigned char ch = (unsigned char)*s;
    if (ch != ' ' && ch != '\t' && ch != '\r' && ch != '\n') {
      return YES;
    }
    s++;
  }
  return NO;
}

static BOOL wao_pip_trimmed_eq_cstr(const char *s, const char *expected) {
  if (!s || !expected) return NO;
  while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') s++;
  size_t len = strlen(s);
  while (len > 0) {
    char ch = s[len - 1];
    if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') len--;
    else break;
  }
  return len == strlen(expected) && strncmp(s, expected, len) == 0;
}

CGRect wao_dm_pip_compute_thumb_hint_frame(
    CGSize canvas_size,
    CGRect thumb_frame,
    CGSize hint_size,
    CGFloat reserved_top_height) {
  const CGFloat margin = 8.0;
  const CGFloat gap = 6.0;
  CGFloat w = MIN(MAX(0.0, hint_size.width), MAX(0.0, canvas_size.width - margin * 2.0));
  CGFloat h = MIN(MAX(0.0, hint_size.height), MAX(0.0, canvas_size.height - margin * 2.0));
  if (w <= 0.0 || h <= 0.0) {
    return CGRectZero;
  }

  CGFloat maxX = MAX(margin, canvas_size.width - margin - w);
  CGFloat x = MAX(margin, MIN(CGRectGetMaxX(thumb_frame) - w, maxX));
  CGFloat aboveY = CGRectGetMaxY(thumb_frame) + gap;
  CGFloat safeTop = canvas_size.height - margin - MAX(0.0, reserved_top_height);

  if (aboveY + h <= safeTop) {
    return CGRectMake(round(x), round(aboveY), round(w), round(h));
  }

  CGFloat leftX = CGRectGetMinX(thumb_frame) - w - gap;
  if (leftX >= margin) {
    CGFloat centerY = CGRectGetMidY(thumb_frame) - h * 0.5;
    CGFloat maxLeftY = MAX(margin, MIN(safeTop - h, canvas_size.height - margin - h));
    CGFloat clampedY = MAX(margin, MIN(centerY, maxLeftY));
    return CGRectMake(round(leftX), round(clampedY), round(w), round(h));
  }

  CGFloat fallbackMaxY = MAX(margin, canvas_size.height - margin - h);
  CGFloat clampedTop = (safeTop - h >= margin) ? (safeTop - h) : fallbackMaxY;
  return CGRectMake(round(x), round(MIN(clampedTop, fallbackMaxY)), round(w), round(h));
}

int wao_dm_pip_is_failure_state(
    const char *connection_state,
    const char *connection_error) {
  if (wao_pip_is_nonblank_cstr(connection_error)) {
    return 1;
  }
  if (wao_pip_trimmed_eq_cstr(connection_state, "failed") ||
      wao_pip_trimmed_eq_cstr(connection_state, "nat-failed") ||
      wao_pip_trimmed_eq_cstr(connection_state, "disconnected")) {
    return 1;
  }
  return 0;
}

static BOOL wao_pip_resolve_connection_failure(
    NSString * _Nullable connState,
    NSString * _Nullable connError,
    NSString ** _Nullable outTitle,
    NSString ** _Nullable outDetail) {
  NSString *state = [(connState ?: @"")
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  NSString *error = [(connError ?: @"")
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  BOOL active = (wao_dm_pip_is_failure_state(state.UTF8String, error.UTF8String) != 0);
  if (!active) {
    if (outTitle) *outTitle = @"";
    if (outDetail) *outDetail = @"";
    return NO;
  }
  NSString *title = @"连接失败";
  NSString *detail = @"媒体连接失败，请检查网络或代理后重试";
  if ([state isEqualToString:@"nat-failed"]) {
    title = @"NAT 穿透失败";
    detail = @"当前网络受限或代理拦截，需 TURN 中继";
  } else if ([state isEqualToString:@"disconnected"]) {
    title = @"连接已断开";
    detail = @"媒体连接已断开，请检查网络后重试";
  }
  if (error.length > 0) {
    detail = error;
  }
  if (outTitle) *outTitle = title;
  if (outDetail) *outDetail = detail;
  return YES;
}

static NSString *wao_pip_concise_status(
    NSString *title,
    BOOL screenOn,
    BOOL cameraOn,
    BOOL micOn,
    NSString * _Nullable connState,
    NSString * _Nullable connError) {
  if (wao_pip_resolve_connection_failure(connState, connError, NULL, NULL)) {
    NSString *trimmedState = [(connState ?: @"")
        stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    return [trimmedState isEqualToString:@"disconnected"] ? @"连接断开" : @"连接失败";
  }
  NSString *trimmedState = [(connState ?: @"")
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if ([trimmedState isEqualToString:@"reconnecting"]) {
    return @"重新连接中";
  }
  NSString *trimmed = [title stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (trimmed.length > 0) {
    NSArray<NSString *> *parts = [trimmed componentsSeparatedByString:@" · "];
    NSString *first = parts.firstObject ?: trimmed;
    if ([first isEqualToString:@"正在共享屏幕"]) {
      return @"共享屏幕中";
    }
    if ([first containsString:@"查看"] && [first containsString:@"屏幕"]) {
      return @"查看屏幕中";
    }
    if ([first isEqualToString:@"摄像头已开启"]) {
      return @"视频通话中";
    }
    if ([first isEqualToString:@"麦克风已开启"]) {
      return @"语音通话中";
    }
    return first;
  }
  if (screenOn) return @"共享屏幕中";
  if (cameraOn) return @"视频通话中";
  if (micOn) return @"语音通话中";
  return @"通话进行中";
}

static NSString *wao_pip_resolved_placeholder(
    NSString *rawPlaceholder,
    NSString *title,
    BOOL screenOn,
    BOOL cameraOn,
    BOOL micOn,
    NSString *mainSource) {
  NSString *trimmed = [rawPlaceholder stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  BOOL isPureVoice = (!screenOn && !cameraOn && mainSource.length == 0 &&
                      [title containsString:@"语音"]);
  if (isPureVoice) {
    if (trimmed.length == 0 ||
        [trimmed isEqualToString:@"等待画面…"] ||
        [trimmed containsString:@"摄像头"]) {
      return !micOn ? @"当前已静音" : @"语音通话中";
    }
    return trimmed;
  }
  return trimmed.length > 0 ? trimmed : @"对方暂未开启摄像头";
}

@interface WaoPipCenteredTextFieldCell : NSTextFieldCell
@property(nonatomic, assign) CGFloat opticalYOffset;
@end

@implementation WaoPipCenteredTextFieldCell

- (NSRect)titleRectForBounds:(NSRect)rect {
  NSRect titleRect = [super titleRectForBounds:rect];
  NSSize textSize = [self cellSizeForBounds:NSMakeRect(0.0, 0.0, MAX(1.0, NSWidth(rect)), CGFLOAT_MAX)];
  titleRect.origin.x = rect.origin.x;
  titleRect.size.width = NSWidth(rect);
  titleRect.size.height = textSize.height;
  titleRect.origin.y = rect.origin.y + (NSHeight(rect) - textSize.height) * 0.5 + self.opticalYOffset;
  return titleRect;
}

- (void)drawInteriorWithFrame:(NSRect)cellFrame inView:(NSView *)controlView {
  NSRect titleRect = [self titleRectForBounds:cellFrame];
  [self.attributedStringValue drawInRect:titleRect];
  (void)controlView;
}

@end

static NSTextField *wao_pip_make_centered_label(
    NSString *text,
    CGFloat fontSize,
    NSFontWeight weight,
    NSColor *color,
    CGFloat opticalYOffset) {
  NSTextField *label = [[NSTextField alloc] initWithFrame:NSZeroRect];
  WaoPipCenteredTextFieldCell *cell = [[WaoPipCenteredTextFieldCell alloc] initTextCell:text ?: @""];
  cell.opticalYOffset = opticalYOffset;
  cell.bordered = NO;
  cell.bezeled = NO;
  cell.drawsBackground = NO;
  cell.editable = NO;
  cell.selectable = NO;
  cell.usesSingleLineMode = YES;
  cell.scrollable = NO;
  cell.lineBreakMode = NSLineBreakByTruncatingTail;
  cell.truncatesLastVisibleLine = YES;
  label.cell = cell;
  label.font = [NSFont systemFontOfSize:fontSize weight:weight];
  label.textColor = color;
  label.stringValue = text ?: @"";
  return label;
}

static NSImage * _Nullable wao_pip_load_symbol(NSString *name, CGFloat pointSize, NSFontWeight weight, NSString * _Nullable desc) {
  if (@available(macOS 11.0, *)) {
    NSImage *img = [NSImage imageWithSystemSymbolName:name accessibilityDescription:desc];
    if (img) {
      NSImageSymbolConfiguration *cfg =
          [NSImageSymbolConfiguration configurationWithPointSize:pointSize weight:weight];
      NSImage *configured = [img imageWithSymbolConfiguration:cfg];
      if (configured) {
        [configured setTemplate:YES];
        return configured;
      }
      [img setTemplate:YES];
      return img;
    }
  }
  return nil;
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
@property(nonatomic, assign) BOOL pipMutedAlert;
@property(nonatomic, assign) BOOL pipAccent;
@property(nonatomic, assign) BOOL pipGhost;
@property(nonatomic, assign) BOOL pipDisabled;
@property(nonatomic, assign) BOOL pipIconOnly;
@property(nonatomic, assign) BOOL pipCircular;
@property(nonatomic, assign) BOOL pipHovered;
@end

@implementation WaoPipButton

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  // Explicitly clear default localized AppKit titles ("Button" / "按钮") immediately.
  self.title = @"";
  self.attributedTitle = [[NSAttributedString alloc] initWithString:@""];
  self.bordered = NO;
  self.bezelStyle = NSBezelStyleShadowlessSquare;
  self.imageScaling = NSImageScaleProportionallyDown;
  self.focusRingType = NSFocusRingTypeNone;
  [self setButtonType:NSButtonTypeMomentaryChange];
  if ([self.cell isKindOfClass:[NSButtonCell class]]) {
    NSButtonCell *cell = (NSButtonCell *)self.cell;
    cell.highlightsBy = NSNoCellMask;
    cell.showsStateBy = NSNoCellMask;
    cell.bordered = NO;
  }
  [self addTrackingArea:[[NSTrackingArea alloc]
                            initWithRect:NSZeroRect
                                 options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways |
                                         NSTrackingInVisibleRect
                                   owner:self
                                userInfo:nil]];
  return self;
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (void)mouseEntered:(NSEvent *)event {
  (void)event;
  if (self.pipDisabled) {
    return;
  }
  self.pipHovered = YES;
  [self applyVisualStyle];
}

- (void)mouseExited:(NSEvent *)event {
  (void)event;
  if (self.pipDisabled) {
    return;
  }
  self.pipHovered = NO;
  [self applyVisualStyle];
}

- (void)setFrameSize:(NSSize)newSize {
  [super setFrameSize:newSize];
  if (self.pipCircular && self.layer) {
    self.layer.cornerRadius = round(MIN(newSize.width, newSize.height) * 0.5);
  }
}

- (void)applyVisualStyle {
  self.wantsLayer = YES;
  self.bordered = NO;
  CGFloat minDim = MIN(NSWidth(self.bounds), NSHeight(self.bounds));
  self.layer.cornerRadius = (self.pipCircular && minDim > 0.0) ? round(minDim * 0.5) : 8.0;
  self.layer.borderWidth = 1.0;

  BOOL hover = self.pipHovered && !self.pipDisabled;
  if (self.pipDanger) {
    // Solid hangup button (#C84641) clearly separated from muted-alert soft red.
    self.layer.backgroundColor = hover
        ? [NSColor colorWithSRGBRed:217.0 / 255.0 green:79.0 / 255.0 blue:74.0 / 255.0 alpha:1.0].CGColor
        : [NSColor colorWithSRGBRed:200.0 / 255.0 green:70.0 / 255.0 blue:65.0 / 255.0 alpha:1.0].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:1.0 green:160.0 / 255.0 blue:156.0 / 255.0 alpha:0.36].CGColor;
    self.contentTintColor = NSColor.whiteColor;
  } else if (self.pipMutedAlert) {
    // Unified soft-red muted mic alert state across both expanded dock & privacy micro-pill.
    self.layer.backgroundColor = hover
        ? [NSColor colorWithSRGBRed:220.0 / 255.0 green:38.0 / 255.0 blue:38.0 / 255.0 alpha:0.34].CGColor
        : [NSColor colorWithSRGBRed:220.0 / 255.0 green:38.0 / 255.0 blue:38.0 / 255.0 alpha:0.24].CGColor;
    self.layer.borderColor = hover
        ? [NSColor colorWithSRGBRed:248.0 / 255.0 green:113.0 / 255.0 blue:113.0 / 255.0 alpha:0.75].CGColor
        : [NSColor colorWithSRGBRed:248.0 / 255.0 green:113.0 / 255.0 blue:113.0 / 255.0 alpha:0.55].CGColor;
    self.contentTintColor =
        [NSColor colorWithSRGBRed:252.0 / 255.0 green:165.0 / 255.0 blue:165.0 / 255.0 alpha:1.0];
  } else if (self.pipAccent) {
    // Active always-on-top pin matching WAO brand indigo (#4358D6 / #5066E8).
    self.layer.backgroundColor = hover
        ? [NSColor colorWithSRGBRed:80.0 / 255.0 green:102.0 / 255.0 blue:232.0 / 255.0 alpha:1.0].CGColor
        : [NSColor colorWithSRGBRed:67.0 / 255.0 green:88.0 / 255.0 blue:214.0 / 255.0 alpha:1.0].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:147.0 / 255.0 green:173.0 / 255.0 blue:255.0 / 255.0 alpha:0.62].CGColor;
    self.contentTintColor = NSColor.whiteColor;
  } else if (self.pipDisabled) {
    self.layer.backgroundColor =
        [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.04].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.07].CGColor;
    self.contentTintColor =
        [NSColor colorWithSRGBRed:241.0 / 255.0 green:245.0 / 255.0 blue:249.0 / 255.0 alpha:0.30];
  } else if (self.pipActive) {
    self.layer.backgroundColor = hover
        ? [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:1.0].CGColor
        : [NSColor colorWithSRGBRed:244.0 / 255.0 green:247.0 / 255.0 blue:252.0 / 255.0 alpha:0.96].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.98].CGColor;
    self.contentTintColor =
        [NSColor colorWithSRGBRed:17.0 / 255.0 green:21.0 / 255.0 blue:30.0 / 255.0 alpha:1.0];
  } else if (self.pipGhost) {
    self.layer.backgroundColor = hover
        ? [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.16].CGColor
        : [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.06].CGColor;
    self.layer.borderColor = hover
        ? [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.22].CGColor
        : [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.08].CGColor;
    self.contentTintColor =
        [NSColor colorWithSRGBRed:229.0 / 255.0 green:234.0 / 255.0 blue:242.0 / 255.0 alpha:1.0];
  } else {
    self.layer.backgroundColor = hover
        ? [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.20].CGColor
        : [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.11].CGColor;
    self.layer.borderColor = hover
        ? [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.26].CGColor
        : [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.14].CGColor;
    self.contentTintColor =
        [NSColor colorWithSRGBRed:241.0 / 255.0 green:245.0 / 255.0 blue:249.0 / 255.0 alpha:1.0];
  }

  // Strictly suppress localized "按钮"/"Button" titles on icon-only controls.
  if (self.pipIconOnly || self.imagePosition == NSImageOnly) {
    if (self.title.length > 0) {
      self.title = @"";
    }
    if (self.attributedTitle.length > 0) {
      self.attributedTitle = [[NSAttributedString alloc] initWithString:@""];
    }
  } else if (self.imagePosition != NSImageOnly && self.title.length > 0) {
    NSColor *fg = (self.pipDanger || self.pipAccent)
        ? NSColor.whiteColor
        : (self.pipActive
               ? [NSColor colorWithSRGBRed:17.0 / 255.0 green:21.0 / 255.0 blue:30.0 / 255.0 alpha:1.0]
               : [NSColor colorWithSRGBRed:241.0 / 255.0 green:245.0 / 255.0 blue:249.0 / 255.0 alpha:1.0]);
    NSMutableParagraphStyle *ps = [[NSMutableParagraphStyle alloc] init];
    ps.alignment = NSTextAlignmentCenter;
    self.attributedTitle = [[NSAttributedString alloc]
        initWithString:self.title
            attributes:@{
              NSForegroundColorAttributeName : fg,
              NSFontAttributeName : [NSFont systemFontOfSize:11.5
                                                      weight:(self.pipDanger || self.pipAccent) ? NSFontWeightSemibold : NSFontWeightMedium],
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

@interface WaoPipDragView : NSView
@property(nonatomic, copy, nullable) void (^onDoubleClick)(void);
@property(nonatomic, assign) NSPoint downScreenPoint;
@property(nonatomic, strong, nullable) NSEvent *downEvent;
@property(nonatomic, assign) BOOL trackingDrag;
@end

@implementation WaoPipDragView

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (void)mouseDown:(NSEvent *)event {
  if (!self.window) {
    [super mouseDown:event];
    return;
  }
  if (event.clickCount >= 2 && self.onDoubleClick) {
    self.trackingDrag = NO;
    self.downEvent = nil;
    self.onDoubleClick();
    return;
  }
  self.downScreenPoint = [self.window convertPointToScreen:event.locationInWindow];
  self.downEvent = event;
  self.trackingDrag = YES;
}

- (void)mouseDragged:(NSEvent *)event {
  if (!self.trackingDrag || !self.window) {
    return;
  }
  NSPoint cur = [self.window convertPointToScreen:event.locationInWindow];
  if (hypot(cur.x - self.downScreenPoint.x, cur.y - self.downScreenPoint.y) >= 3.0) {
    NSEvent *dragEvent = self.downEvent ?: event;
    self.trackingDrag = NO;
    self.downEvent = nil;
    [self.window performWindowDragWithEvent:dragEvent];
    if ([self.window isKindOfClass:[WaoDirectMediaPipPanel class]]) {
      WaoDirectMediaPipPanel *panel = (WaoDirectMediaPipPanel *)self.window;
      if (panel.onFrameCommitted) {
        panel.onFrameCommitted();
      }
    }
  }
}

- (void)mouseUp:(NSEvent *)event {
  (void)event;
  self.trackingDrag = NO;
  self.downEvent = nil;
}

@end

@interface WaoPipMutedHintView : NSView
@property(nonatomic, strong) NSImageView *iconView;
@property(nonatomic, strong) NSTextField *textLabel;
@property(nonatomic, copy, nullable) void (^onClick)(void);
@property(nonatomic, assign) BOOL hovered;
@end

@implementation WaoPipMutedHintView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  self.wantsLayer = YES;
  self.layer.cornerRadius = 13.0;
  self.layer.borderWidth = 1.0;
  self.layer.shadowColor = NSColor.blackColor.CGColor;
  self.layer.shadowOpacity = 0.36;
  self.layer.shadowRadius = 6.0;
  self.layer.shadowOffset = CGSizeMake(0.0, -2.0);
  self.toolTip = @"点击立即开麦";

  _iconView = [[NSImageView alloc] initWithFrame:NSZeroRect];
  _iconView.image = wao_pip_load_symbol(@"mic.slash.fill", 11.0, NSFontWeightSemibold, @"静音");
  _iconView.contentTintColor =
      [NSColor colorWithSRGBRed:253.0 / 255.0 green:230.0 / 255.0 blue:138.0 / 255.0 alpha:1.0];
  [self addSubview:_iconView];

  _textLabel = wao_pip_make_centered_label(
      @"你当前处于静音状态 · 点击开麦",
      11.5,
      NSFontWeightMedium,
      [NSColor colorWithSRGBRed:253.0 / 255.0 green:230.0 / 255.0 blue:138.0 / 255.0 alpha:1.0],
      0.5);
  [self addSubview:_textLabel];

  [self updateAppearance];
  [self addTrackingArea:[[NSTrackingArea alloc]
                            initWithRect:NSZeroRect
                                 options:NSTrackingMouseEnteredAndExited |
                                         NSTrackingCursorUpdate |
                                         NSTrackingActiveAlways |
                                         NSTrackingInVisibleRect
                                   owner:self
                                userInfo:nil]];
  return self;
}

- (void)resetCursorRects {
  [self addCursorRect:self.bounds cursor:NSCursor.pointingHandCursor];
}

- (void)cursorUpdate:(NSEvent *)event {
  (void)event;
  [NSCursor.pointingHandCursor set];
}

- (NSSize)intrinsicCapsuleSize {
  CGFloat textW = ceil([self.textLabel.cell cellSizeForBounds:NSMakeRect(0.0, 0.0, CGFLOAT_MAX, CGFLOAT_MAX)].width);
  CGFloat w = 11.0 + 14.0 + 6.0 + textW + 13.0;
  return NSMakeSize(w, 26.0);
}

- (void)layout {
  [super layout];
  CGFloat h = NSHeight(self.bounds);
  CGFloat textW = ceil([self.textLabel.cell cellSizeForBounds:NSMakeRect(0.0, 0.0, CGFLOAT_MAX, CGFLOAT_MAX)].width);
  self.iconView.frame = NSMakeRect(11.0, round((h - 14.0) * 0.5), 14.0, 14.0);
  self.textLabel.frame = NSMakeRect(31.0, 0.0, textW, h);
}

- (void)updateAppearance {
  if (self.hovered) {
    self.layer.backgroundColor =
        [NSColor colorWithSRGBRed:76.0 / 255.0 green:51.0 / 255.0 blue:14.0 / 255.0 alpha:0.95].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:252.0 / 255.0 green:211.0 / 255.0 blue:77.0 / 255.0 alpha:0.72].CGColor;
  } else {
    self.layer.backgroundColor =
        [NSColor colorWithSRGBRed:54.0 / 255.0 green:37.0 / 255.0 blue:11.0 / 255.0 alpha:0.92].CGColor;
    self.layer.borderColor =
        [NSColor colorWithSRGBRed:251.0 / 255.0 green:191.0 / 255.0 blue:36.0 / 255.0 alpha:0.48].CGColor;
  }
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (void)mouseEntered:(NSEvent *)event {
  (void)event;
  self.hovered = YES;
  [self updateAppearance];
}

- (void)mouseExited:(NSEvent *)event {
  (void)event;
  self.hovered = NO;
  [self updateAppearance];
}

- (void)mouseUp:(NSEvent *)event {
  NSPoint local = [self convertPoint:event.locationInWindow fromView:nil];
  if (self.onClick && NSPointInRect(local, self.bounds)) {
    self.onClick();
  }
}

@end

@interface WaoPipThumbHoverHintView : NSView
@property(nonatomic, strong) NSImageView *iconView;
@property(nonatomic, strong) NSTextField *textLabel;
- (NSSize)intrinsicHintSize;
@end

@implementation WaoPipThumbHoverHintView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  self.wantsLayer = YES;
  self.layer.cornerRadius = 11.0;
  self.layer.borderWidth = 1.0;
  self.layer.backgroundColor =
      [NSColor colorWithSRGBRed:15.0 / 255.0 green:19.0 / 255.0 blue:28.0 / 255.0 alpha:0.88].CGColor;
  self.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.16].CGColor;
  self.layer.shadowColor = NSColor.blackColor.CGColor;
  self.layer.shadowOpacity = 0.36;
  self.layer.shadowRadius = 6.0;
  self.layer.shadowOffset = CGSizeMake(0.0, -2.0);
  self.alphaValue = 0.0;

  _iconView = [[NSImageView alloc] initWithFrame:NSZeroRect];
  _iconView.image = wao_pip_load_symbol(@"arrow.left.arrow.right", 9.5, NSFontWeightSemibold, nil);
  _iconView.contentTintColor =
      [NSColor colorWithSRGBRed:226.0 / 255.0 green:232.0 / 255.0 blue:240.0 / 255.0 alpha:1.0];
  [self addSubview:_iconView];

  _textLabel = wao_pip_make_centered_label(
      @"互换主副画面",
      10.5,
      NSFontWeightMedium,
      [NSColor colorWithSRGBRed:241.0 / 255.0 green:245.0 / 255.0 blue:249.0 / 255.0 alpha:1.0],
      0.5);
  [self addSubview:_textLabel];
  return self;
}

- (NSView *)hitTest:(NSPoint)point {
  (void)point;
  return nil;
}

- (NSSize)intrinsicHintSize {
  CGFloat textW = ceil([self.textLabel.cell cellSizeForBounds:NSMakeRect(0.0, 0.0, CGFLOAT_MAX, CGFLOAT_MAX)].width);
  return NSMakeSize(8.0 + 12.0 + 4.0 + textW + 9.0, 22.0);
}

- (void)layout {
  [super layout];
  CGFloat h = NSHeight(self.bounds);
  CGFloat w = NSWidth(self.bounds);
  self.iconView.frame = NSMakeRect(8.0, round((h - 12.0) * 0.5), 12.0, 12.0);
  self.textLabel.frame = NSMakeRect(24.0, 0.0, MAX(0.0, w - 33.0), h);
}

@end

@interface WaoPipConnectionBannerView : NSView
@property(nonatomic, strong) NSImageView *iconView;
@property(nonatomic, strong) NSTextField *messageLabel;
@property(nonatomic, strong) WaoPipButton *retryButton;
@property(nonatomic, copy, nullable) void (^onRetry)(void);
- (void)setMessage:(NSString *)message;
- (NSSize)intrinsicBannerSizeForMaxWidth:(CGFloat)maxWidth;
@end

@implementation WaoPipConnectionBannerView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  self.wantsLayer = YES;
  self.layer.cornerRadius = 15.0;
  self.layer.borderWidth = 1.0;
  self.layer.backgroundColor =
      [NSColor colorWithSRGBRed:58.0 / 255.0 green:18.0 / 255.0 blue:22.0 / 255.0 alpha:0.92].CGColor;
  self.layer.borderColor =
      [NSColor colorWithSRGBRed:248.0 / 255.0 green:113.0 / 255.0 blue:113.0 / 255.0 alpha:0.45].CGColor;
  self.layer.shadowColor = NSColor.blackColor.CGColor;
  self.layer.shadowOpacity = 0.40;
  self.layer.shadowRadius = 7.0;
  self.layer.shadowOffset = CGSizeMake(0.0, -2.0);

  _iconView = [[NSImageView alloc] initWithFrame:NSZeroRect];
  NSImage *warnImg = wao_pip_load_symbol(@"wifi.exclamationmark", 11.5, NSFontWeightSemibold, @"连接异常");
  if (!warnImg) {
    warnImg = wao_pip_load_symbol(@"exclamationmark.triangle.fill", 11.0, NSFontWeightSemibold, @"连接异常");
  }
  _iconView.image = warnImg;
  _iconView.contentTintColor =
      [NSColor colorWithSRGBRed:252.0 / 255.0 green:165.0 / 255.0 blue:165.0 / 255.0 alpha:1.0];
  [self addSubview:_iconView];

  _messageLabel = wao_pip_make_centered_label(
      @"连接失败",
      11.0,
      NSFontWeightMedium,
      [NSColor colorWithSRGBRed:254.0 / 255.0 green:226.0 / 255.0 blue:226.0 / 255.0 alpha:1.0],
      0.5);
  [self addSubview:_messageLabel];

  _retryButton = [[WaoPipButton alloc] initWithFrame:NSZeroRect];
  _retryButton.pipAction = @"retry";
  _retryButton.pipIconOnly = NO;
  _retryButton.pipCircular = YES;
  _retryButton.pipAccent = YES;
  _retryButton.imagePosition = NSImageLeft;
  _retryButton.imageHugsTitle = YES;
  _retryButton.image = wao_pip_load_symbol(@"arrow.clockwise", 10.0, NSFontWeightSemibold, nil);
  _retryButton.title = @"重试连接";
  _retryButton.target = self;
  _retryButton.action = @selector(handleRetryClick);
  [_retryButton applyVisualStyle];
  [self addSubview:_retryButton];
  return self;
}

- (void)handleRetryClick {
  if (self.onRetry) {
    self.onRetry();
  }
}

- (void)setMessage:(NSString *)message {
  self.messageLabel.stringValue = message.length > 0 ? message : @"连接失败";
  self.messageLabel.toolTip = self.messageLabel.stringValue;
  [self layout];
}

- (NSSize)intrinsicBannerSizeForMaxWidth:(CGFloat)maxWidth {
  CGFloat textW = ceil([self.messageLabel.cell cellSizeForBounds:NSMakeRect(0.0, 0.0, CGFLOAT_MAX, CGFLOAT_MAX)].width);
  CGFloat btnW = 76.0;
  CGFloat fullW = 10.0 + 14.0 + 6.0 + textW + 8.0 + btnW + 5.0;
  CGFloat clampedW = MIN(MAX(148.0, maxWidth), fullW);
  return NSMakeSize(clampedW, 30.0);
}

- (void)resetCursorRects {
  if (!self.retryButton.hidden && !NSIsEmptyRect(self.retryButton.frame)) {
    [self addCursorRect:self.retryButton.frame cursor:NSCursor.pointingHandCursor];
  }
}

- (void)layout {
  [super layout];
  CGFloat w = NSWidth(self.bounds);
  CGFloat h = NSHeight(self.bounds);
  CGFloat btnW = 76.0;
  CGFloat btnH = 22.0;
  self.iconView.frame = NSMakeRect(10.0, round((h - 14.0) * 0.5), 14.0, 14.0);
  self.retryButton.frame = NSMakeRect(w - 5.0 - btnW, round((h - btnH) * 0.5), btnW, btnH);
  CGFloat msgX = 30.0;
  CGFloat msgW = MAX(20.0, NSMinX(self.retryButton.frame) - msgX - 8.0);
  self.messageLabel.frame = NSMakeRect(msgX, 0.0, msgW, h);
  [self.window invalidateCursorRectsForView:self];
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

@end

@interface WaoPipPlaceholderView : NSView
@property(nonatomic, strong) CAGradientLayer *bgGradient;
@property(nonatomic, strong) NSView *avatarCircle;
@property(nonatomic, strong) CAGradientLayer *avatarGradient;
@property(nonatomic, strong) NSTextField *initialLabel;
@property(nonatomic, strong) NSImageView *fallbackIconView;
@property(nonatomic, strong) NSImageView *errorIconView;
@property(nonatomic, strong) NSTextField *captionLabel;
@property(nonatomic, strong) NSTextField *errorTitleLabel;
@property(nonatomic, strong) NSTextField *errorDetailLabel;
@property(nonatomic, strong) WaoPipButton *retryButton;
@property(nonatomic, copy, nullable) void (^onRetry)(void);
@property(nonatomic, assign) BOOL failureMode;
@property(nonatomic, assign) NSRect avoidThumbFrame;
- (void)setPeerInitial:(NSString *)initial
               caption:(NSString *)caption
           failureMode:(BOOL)failureMode
            errorTitle:(NSString * _Nullable)errorTitle
           errorDetail:(NSString * _Nullable)errorDetail;
@end

@implementation WaoPipPlaceholderView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  self.wantsLayer = YES;
  self.layer.masksToBounds = YES;

  // Ambient twilight slate gradient so empty video slots never look like dead black blocks.
  _bgGradient = [CAGradientLayer layer];
  _bgGradient.colors = @[
    (__bridge id)[NSColor colorWithSRGBRed:35.0 / 255.0 green:44.0 / 255.0 blue:64.0 / 255.0 alpha:1.0].CGColor,
    (__bridge id)[NSColor colorWithSRGBRed:24.0 / 255.0 green:30.0 / 255.0 blue:45.0 / 255.0 alpha:1.0].CGColor,
    (__bridge id)[NSColor colorWithSRGBRed:17.0 / 255.0 green:22.0 / 255.0 blue:34.0 / 255.0 alpha:1.0].CGColor,
  ];
  _bgGradient.locations = @[ @0.0, @0.55, @1.0 ];
  _bgGradient.startPoint = CGPointMake(0.2, 1.0);
  _bgGradient.endPoint = CGPointMake(0.8, 0.0);
  [self.layer addSublayer:_bgGradient];

  _avatarCircle = [[NSView alloc] initWithFrame:NSZeroRect];
  _avatarCircle.wantsLayer = YES;
  _avatarCircle.layer.borderWidth = 1.0;
  _avatarCircle.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.24].CGColor;
  _avatarCircle.layer.shadowColor =
      [NSColor colorWithSRGBRed:79.0 / 255.0 green:70.0 / 255.0 blue:229.0 / 255.0 alpha:0.55].CGColor;
  _avatarCircle.layer.shadowOpacity = 0.55;
  _avatarCircle.layer.shadowRadius = 14.0;
  _avatarCircle.layer.shadowOffset = CGSizeMake(0.0, -3.0);

  _avatarGradient = [CAGradientLayer layer];
  _avatarGradient.colors = @[
    (__bridge id)[NSColor colorWithSRGBRed:92.0 / 255.0 green:106.0 / 255.0 blue:196.0 / 255.0 alpha:1.0].CGColor,
    (__bridge id)[NSColor colorWithSRGBRed:52.0 / 255.0 green:63.0 / 255.0 blue:123.0 / 255.0 alpha:1.0].CGColor,
  ];
  _avatarGradient.startPoint = CGPointMake(0.0, 1.0);
  _avatarGradient.endPoint = CGPointMake(1.0, 0.0);
  _avatarGradient.masksToBounds = YES;
  [_avatarCircle.layer addSublayer:_avatarGradient];

  _initialLabel = [NSTextField labelWithString:@""];
  _initialLabel.alignment = NSTextAlignmentCenter;
  _initialLabel.font = [NSFont systemFontOfSize:22.0 weight:NSFontWeightSemibold];
  _initialLabel.textColor =
      [NSColor colorWithSRGBRed:248.0 / 255.0 green:250.0 / 255.0 blue:252.0 / 255.0 alpha:1.0];
  [_avatarCircle addSubview:_initialLabel];

  _fallbackIconView = [[NSImageView alloc] initWithFrame:NSZeroRect];
  _fallbackIconView.image = wao_pip_load_symbol(@"person.fill", 22.0, NSFontWeightMedium, nil);
  _fallbackIconView.contentTintColor =
      [NSColor colorWithSRGBRed:226.0 / 255.0 green:232.0 / 255.0 blue:240.0 / 255.0 alpha:0.95];
  [_avatarCircle addSubview:_fallbackIconView];

  _errorIconView = [[NSImageView alloc] initWithFrame:NSZeroRect];
  NSImage *errImg = wao_pip_load_symbol(@"wifi.exclamationmark", 19.0, NSFontWeightSemibold, @"连接失败");
  if (!errImg) {
    errImg = wao_pip_load_symbol(@"exclamationmark.triangle.fill", 18.0, NSFontWeightSemibold, @"连接失败");
  }
  _errorIconView.image = errImg;
  _errorIconView.contentTintColor =
      [NSColor colorWithSRGBRed:252.0 / 255.0 green:165.0 / 255.0 blue:165.0 / 255.0 alpha:1.0];
  _errorIconView.hidden = YES;
  [_avatarCircle addSubview:_errorIconView];

  [self addSubview:_avatarCircle];

  _captionLabel = [NSTextField labelWithString:@"等待画面…"];
  _captionLabel.alignment = NSTextAlignmentCenter;
  _captionLabel.font = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
  _captionLabel.textColor =
      [NSColor colorWithSRGBRed:203.0 / 255.0 green:213.0 / 255.0 blue:225.0 / 255.0 alpha:0.96];
  _captionLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  [self addSubview:_captionLabel];

  _errorTitleLabel = [NSTextField labelWithString:@""];
  _errorTitleLabel.alignment = NSTextAlignmentCenter;
  _errorTitleLabel.font = [NSFont systemFontOfSize:13.0 weight:NSFontWeightSemibold];
  _errorTitleLabel.textColor =
      [NSColor colorWithSRGBRed:248.0 / 255.0 green:250.0 / 255.0 blue:252.0 / 255.0 alpha:1.0];
  _errorTitleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  _errorTitleLabel.hidden = YES;
  [self addSubview:_errorTitleLabel];

  _errorDetailLabel = [NSTextField wrappingLabelWithString:@""];
  _errorDetailLabel.alignment = NSTextAlignmentCenter;
  _errorDetailLabel.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightRegular];
  _errorDetailLabel.textColor =
      [NSColor colorWithSRGBRed:203.0 / 255.0 green:213.0 / 255.0 blue:225.0 / 255.0 alpha:0.96];
  _errorDetailLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  _errorDetailLabel.maximumNumberOfLines = 2;
  _errorDetailLabel.hidden = YES;
  [self addSubview:_errorDetailLabel];

  _retryButton = [[WaoPipButton alloc] initWithFrame:NSZeroRect];
  _retryButton.pipAction = @"retry";
  _retryButton.pipIconOnly = NO;
  _retryButton.pipCircular = YES;
  _retryButton.pipAccent = YES;
  _retryButton.imagePosition = NSImageLeft;
  _retryButton.imageHugsTitle = YES;
  _retryButton.image = wao_pip_load_symbol(@"arrow.clockwise", 11.0, NSFontWeightSemibold, nil);
  _retryButton.title = @"重试连接";
  _retryButton.target = self;
  _retryButton.action = @selector(handleRetryClick);
  _retryButton.hidden = YES;
  [_retryButton applyVisualStyle];
  [self addSubview:_retryButton];

  return self;
}

- (void)handleRetryClick {
  if (self.onRetry) {
    self.onRetry();
  }
}

- (void)resetCursorRects {
  if (!self.retryButton.hidden && !NSIsEmptyRect(self.retryButton.frame)) {
    [self addCursorRect:self.retryButton.frame cursor:NSCursor.pointingHandCursor];
  }
}

- (void)setPeerInitial:(NSString *)initial
               caption:(NSString *)caption
           failureMode:(BOOL)failureMode
            errorTitle:(NSString * _Nullable)errorTitle
           errorDetail:(NSString * _Nullable)errorDetail {
  self.failureMode = failureMode;
  if (failureMode) {
    self.avatarGradient.hidden = YES;
    self.avatarCircle.layer.backgroundColor =
        [NSColor colorWithSRGBRed:220.0 / 255.0 green:38.0 / 255.0 blue:38.0 / 255.0 alpha:0.22].CGColor;
    self.avatarCircle.layer.borderColor =
        [NSColor colorWithSRGBRed:248.0 / 255.0 green:113.0 / 255.0 blue:113.0 / 255.0 alpha:0.42].CGColor;
    self.avatarCircle.layer.shadowColor =
        [NSColor colorWithSRGBRed:220.0 / 255.0 green:38.0 / 255.0 blue:38.0 / 255.0 alpha:0.42].CGColor;
    self.initialLabel.hidden = YES;
    self.fallbackIconView.hidden = YES;
    self.errorIconView.hidden = NO;
    self.captionLabel.hidden = YES;
    self.errorTitleLabel.stringValue = errorTitle.length > 0 ? errorTitle : @"连接失败";
    self.errorDetailLabel.stringValue = errorDetail.length > 0 ? errorDetail : @"媒体连接失败，请检查网络或代理后重试";
    self.errorTitleLabel.hidden = NO;
    self.errorDetailLabel.hidden = NO;
    self.retryButton.hidden = NO;
    [self.retryButton applyVisualStyle];
  } else {
    self.avatarGradient.hidden = NO;
    self.avatarCircle.layer.backgroundColor = NSColor.clearColor.CGColor;
    self.avatarCircle.layer.borderColor =
        [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.24].CGColor;
    self.avatarCircle.layer.shadowColor =
        [NSColor colorWithSRGBRed:79.0 / 255.0 green:70.0 / 255.0 blue:229.0 / 255.0 alpha:0.55].CGColor;
    self.errorIconView.hidden = YES;
    self.errorTitleLabel.hidden = YES;
    self.errorDetailLabel.hidden = YES;
    self.retryButton.hidden = YES;
    self.captionLabel.hidden = NO;
    NSString *trimmed = [initial stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmed.length > 0) {
      NSRange firstRange = [trimmed rangeOfComposedCharacterSequenceAtIndex:0];
      NSString *firstGlyph = [trimmed substringWithRange:firstRange].uppercaseString;
      self.initialLabel.stringValue = firstGlyph;
      self.initialLabel.hidden = NO;
      self.fallbackIconView.hidden = YES;
    } else {
      self.initialLabel.stringValue = @"";
      self.initialLabel.hidden = YES;
      self.fallbackIconView.hidden = NO;
    }
    self.captionLabel.stringValue = caption.length > 0 ? caption : @"等待画面…";
  }
  [self layout];
}

- (void)layout {
  [super layout];
  NSRect bounds = self.bounds;
  CGFloat w = NSWidth(bounds);
  CGFloat h = NSHeight(bounds);

  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.bgGradient.frame = bounds;

  if (self.failureMode) {
    BOOL compact = (h < 190.0);
    CGFloat avatarSize = compact ? 34.0 : 42.0;
    CGFloat radius = round(avatarSize * 0.5);
    self.avatarCircle.layer.cornerRadius = radius;
    self.avatarGradient.frame = CGRectMake(0.0, 0.0, avatarSize, avatarSize);
    self.avatarGradient.cornerRadius = radius;
    [CATransaction commit];

    CGFloat btnW = 94.0;
    CGFloat btnH = compact ? 26.0 : 28.0;
    CGFloat titleH = 18.0;
    CGFloat maxDetailW = MAX(80.0, MIN(280.0, w - 32.0));
    CGFloat detailH = MIN(34.0, MAX(16.0, ceil([self.errorDetailLabel.cell cellSizeForBounds:NSMakeRect(0.0, 0.0, maxDetailW, 34.0)].height)));
    CGFloat gap1 = compact ? 6.0 : 8.0;
    CGFloat gap2 = compact ? 3.0 : 4.0;
    CGFloat gap3 = compact ? 8.0 : 10.0;
    CGFloat totalH = btnH + gap3 + detailH + gap2 + titleH + gap1 + avatarSize;
    CGFloat bottomY = MAX(10.0, round((h - totalH) * 0.5));
    CGFloat centerX = round(w * 0.5);

    if (!NSIsEmptyRect(self.avoidThumbFrame)) {
      NSRect tentativeBtn = NSMakeRect(round(centerX - btnW * 0.5), bottomY, btnW, btnH);
      NSRect guardedThumb = NSInsetRect(self.avoidThumbFrame, -4.0, -4.0);
      if (NSIntersectsRect(tentativeBtn, guardedThumb)) {
        CGFloat shiftedCenterX = round(NSMinX(self.avoidThumbFrame) - 8.0 - btnW * 0.5);
        CGFloat minCenterX = round(12.0 + btnW * 0.5);
        centerX = MAX(minCenterX, shiftedCenterX);
      }
    }

    CGFloat btnX = MAX(10.0, MIN(round(centerX - btnW * 0.5), w - btnW - 10.0));
    self.retryButton.frame = NSMakeRect(btnX, bottomY, btnW, btnH);

    CGFloat detailY = bottomY + btnH + gap3;
    CGFloat detailX = MAX(14.0, MIN(round(centerX - maxDetailW * 0.5), w - maxDetailW - 14.0));
    self.errorDetailLabel.frame = NSMakeRect(detailX, detailY, maxDetailW, detailH);

    CGFloat titleY = detailY + detailH + gap2;
    CGFloat titleW = MAX(80.0, w - 28.0);
    CGFloat titleX = MAX(14.0, MIN(round(centerX - titleW * 0.5), w - titleW - 14.0));
    self.errorTitleLabel.frame = NSMakeRect(titleX, titleY, titleW, titleH);

    CGFloat avatarY = titleY + titleH + gap1;
    CGFloat avatarX = MAX(12.0, MIN(round(centerX - avatarSize * 0.5), w - avatarSize - 12.0));
    self.avatarCircle.frame = NSMakeRect(avatarX, avatarY, avatarSize, avatarSize);
    CGFloat iconDim = round(avatarSize * 0.50);
    self.errorIconView.frame = NSMakeRect(
        round((avatarSize - iconDim) * 0.5),
        round((avatarSize - iconDim) * 0.5),
        iconDim,
        iconDim);
    [self.window invalidateCursorRectsForView:self];
    return;
  }

  CGFloat avatarSize = (h < 190.0) ? 46.0 : 58.0;
  CGFloat radius = round(avatarSize * 0.5);
  self.avatarCircle.layer.cornerRadius = radius;
  self.avatarGradient.frame = CGRectMake(0.0, 0.0, avatarSize, avatarSize);
  self.avatarGradient.cornerRadius = radius;
  [CATransaction commit];

  CGFloat captionH = 18.0;
  CGFloat totalStackH = avatarSize + 10.0 + captionH;
  CGFloat stackBottom = round((h - totalStackH) * 0.5) - 6.0;
  if (stackBottom < 14.0) stackBottom = 14.0;
  self.captionLabel.frame = NSMakeRect(16.0, stackBottom, MAX(40.0, w - 32.0), captionH);

  CGFloat avatarX = round((w - avatarSize) * 0.5);
  CGFloat avatarY = stackBottom + captionH + 10.0;
  self.avatarCircle.frame = NSMakeRect(avatarX, avatarY, avatarSize, avatarSize);
  self.initialLabel.font = [NSFont systemFontOfSize:(avatarSize > 50.0 ? 23.0 : 19.0) weight:NSFontWeightSemibold];
  [self.initialLabel sizeToFit];
  self.initialLabel.frame = NSMakeRect(
      round((avatarSize - NSWidth(self.initialLabel.frame)) * 0.5),
      round((avatarSize - NSHeight(self.initialLabel.frame)) * 0.5),
      NSWidth(self.initialLabel.frame),
      NSHeight(self.initialLabel.frame));
  CGFloat iconDim = round(avatarSize * 0.44);
  self.fallbackIconView.frame = NSMakeRect(
      round((avatarSize - iconDim) * 0.5),
      round((avatarSize - iconDim) * 0.5),
      iconDim,
      iconDim);
  [self.window invalidateCursorRectsForView:self];
}

@end

@interface WaoPipClickableVideoView : NSView
@property(nonatomic, copy, nullable) void (^onClick)(void);
@property(nonatomic, copy, nullable) void (^onDoubleClick)(void);
@property(nonatomic, copy, nullable) void (^onHoverChanged)(BOOL hovered);
@property(nonatomic, assign) BOOL clickable;
@property(nonatomic, assign) BOOL hoverEnabled;
@property(nonatomic, strong, nullable) NSView *hoverBadgeView;
@property(nonatomic, assign) NSPoint downScreenPoint;
@property(nonatomic, strong, nullable) NSEvent *downEvent;
@property(nonatomic, assign) BOOL trackingDrag;
@property(nonatomic, assign) uint64_t pendingClickToken;
- (void)setHoverHighlighted:(BOOL)highlighted;
@end

@implementation WaoPipClickableVideoView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  [self addTrackingArea:[[NSTrackingArea alloc]
                            initWithRect:NSZeroRect
                                 options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways |
                                         NSTrackingInVisibleRect
                                   owner:self
                                userInfo:nil]];
  return self;
}

- (void)setHoverHighlighted:(BOOL)highlighted {
  BOOL show = highlighted && self.hoverEnabled;
  if (self.hoverBadgeView) {
    self.hoverBadgeView.alphaValue = show ? 1.0 : 0.0;
    // Restrained hairline border on PiP sub-window; avoid loud bright silver rims.
    self.layer.borderColor = show
        ? [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.26].CGColor
        : [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.22].CGColor;
  }
  if (self.onHoverChanged) {
    self.onHoverChanged(show);
  }
}

- (void)mouseEntered:(NSEvent *)event {
  (void)event;
  if (self.hoverEnabled) {
    [self setHoverHighlighted:YES];
  }
}

- (void)mouseExited:(NSEvent *)event {
  (void)event;
  if (self.hoverBadgeView) {
    [self setHoverHighlighted:NO];
  }
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (void)mouseDown:(NSEvent *)event {
  if (!self.window) {
    [super mouseDown:event];
    return;
  }
  if (event.clickCount >= 2 && self.onDoubleClick) {
    self.pendingClickToken++;
    self.trackingDrag = NO;
    self.downEvent = nil;
    self.onDoubleClick();
    return;
  }
  self.downScreenPoint = [self.window convertPointToScreen:event.locationInWindow];
  self.downEvent = event;
  self.trackingDrag = YES;
}

- (void)mouseDragged:(NSEvent *)event {
  if (!self.trackingDrag || !self.window) {
    return;
  }
  NSPoint cur = [self.window convertPointToScreen:event.locationInWindow];
  CGFloat dx = cur.x - self.downScreenPoint.x;
  CGFloat dy = cur.y - self.downScreenPoint.y;
  if (hypot(dx, dy) >= 4.0) {
    self.pendingClickToken++;
    NSEvent *dragEvent = self.downEvent ?: event;
    self.trackingDrag = NO;
    self.downEvent = nil;
    [self.window performWindowDragWithEvent:dragEvent];
    if ([self.window isKindOfClass:[WaoDirectMediaPipPanel class]]) {
      WaoDirectMediaPipPanel *panel = (WaoDirectMediaPipPanel *)self.window;
      if (panel.onFrameCommitted) {
        panel.onFrameCommitted();
      }
    }
  }
}

- (void)mouseUp:(NSEvent *)event {
  if (!self.trackingDrag) {
    return;
  }
  self.trackingDrag = NO;
  self.downEvent = nil;
  NSPoint localPoint = [self convertPoint:event.locationInWindow fromView:nil];
  if (self.clickable && self.onClick && NSPointInRect(localPoint, self.bounds)) {
    if (self.onDoubleClick) {
      uint64_t token = ++self.pendingClickToken;
      __weak typeof(self) weakSelf = self;
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 220 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (strongSelf && strongSelf.pendingClickToken == token && strongSelf.onClick) {
          strongSelf.onClick();
        }
      });
    } else {
      self.onClick();
    }
  }
}

@end

@interface WaoPipDockHostView : NSView
@property(nonatomic, strong) NSView *capsuleView;
@property(nonatomic, strong) CAGradientLayer *sheenLayer;
@property(nonatomic, strong) CAShapeLayer *innerHighlightLayer;
@end

@implementation WaoPipDockHostView

- (instancetype)initWithFrame:(NSRect)frameRect {
  self = [super initWithFrame:frameRect];
  if (!self) return nil;
  self.wantsLayer = YES;
  self.layer.masksToBounds = NO;
  self.layer.shadowColor = NSColor.blackColor.CGColor;
  self.layer.shadowOpacity = 0.45;
  self.layer.shadowRadius = 10.0;
  self.layer.shadowOffset = CGSizeMake(0.0, -3.0);

  _capsuleView = [[NSView alloc] initWithFrame:self.bounds];
  _capsuleView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  _capsuleView.wantsLayer = YES;
  _capsuleView.layer.masksToBounds = YES;
  _capsuleView.layer.cornerRadius = kPipDockCapsuleHeight * 0.5;
  _capsuleView.layer.backgroundColor =
      [NSColor colorWithSRGBRed:28.0 / 255.0 green:34.0 / 255.0 blue:48.0 / 255.0 alpha:0.90].CGColor;
  _capsuleView.layer.borderWidth = 1.0;
  _capsuleView.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.14].CGColor;

  _sheenLayer = [CAGradientLayer layer];
  _sheenLayer.colors = @[
    (__bridge id)[NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.10].CGColor,
    (__bridge id)[NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.01].CGColor,
  ];
  _sheenLayer.startPoint = CGPointMake(0.5, 1.0);
  _sheenLayer.endPoint = CGPointMake(0.5, 0.0);
  [_capsuleView.layer addSublayer:_sheenLayer];

  _innerHighlightLayer = [CAShapeLayer layer];
  _innerHighlightLayer.fillColor = NSColor.clearColor.CGColor;
  _innerHighlightLayer.strokeColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.16].CGColor;
  _innerHighlightLayer.lineWidth = 1.0;
  _innerHighlightLayer.zPosition = 20.0;
  [_capsuleView.layer addSublayer:_innerHighlightLayer];

  [self addSubview:_capsuleView];
  return self;
}

- (void)layout {
  [super layout];
  NSRect bounds = self.bounds;
  CGFloat r = round(NSHeight(bounds) * 0.5);
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  CGPathRef shadowPath = CGPathCreateWithRoundedRect(bounds, r, r, NULL);
  self.layer.shadowPath = shadowPath;
  CGPathRelease(shadowPath);
  self.capsuleView.layer.cornerRadius = r;
  self.sheenLayer.frame = self.capsuleView.bounds;
  CGRect innerRect = CGRectInset(self.capsuleView.bounds, 1.5, 1.5);
  CGFloat innerR = MAX(0.0, r - 1.5);
  CGPathRef innerPath = CGPathCreateWithRoundedRect(innerRect, innerR, innerR, NULL);
  self.innerHighlightLayer.path = innerPath;
  self.innerHighlightLayer.frame = self.capsuleView.bounds;
  CGPathRelease(innerPath);
  [CATransaction commit];
}

@end

@interface WaoPipResizeGrip : NSView
@property(nonatomic, assign) NSInteger side;     // -1 left, 0 center, +1 right
@property(nonatomic, assign) NSInteger vertical; // -1 bottom, 0 middle, +1 top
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
  if (@available(macOS 15.0, *)) {
    if (self.vertical > 0 && self.side < 0) {
      return [NSCursor frameResizeCursorFromPosition:NSCursorFrameResizePositionTopLeft
                                        inDirections:NSCursorFrameResizeDirectionsAll];
    }
    if (self.vertical > 0 && self.side > 0) {
      return [NSCursor frameResizeCursorFromPosition:NSCursorFrameResizePositionTopRight
                                        inDirections:NSCursorFrameResizeDirectionsAll];
    }
    if (self.vertical < 0 && self.side < 0) {
      return [NSCursor frameResizeCursorFromPosition:NSCursorFrameResizePositionBottomLeft
                                        inDirections:NSCursorFrameResizeDirectionsAll];
    }
    if (self.vertical < 0 && self.side > 0) {
      return [NSCursor frameResizeCursorFromPosition:NSCursorFrameResizePositionBottomRight
                                        inDirections:NSCursorFrameResizeDirectionsAll];
    }
    if (self.vertical < 0) {
      return [NSCursor frameResizeCursorFromPosition:NSCursorFrameResizePositionBottom
                                        inDirections:NSCursorFrameResizeDirectionsAll];
    }
    if (self.side < 0) {
      return [NSCursor frameResizeCursorFromPosition:NSCursorFrameResizePositionLeft
                                        inDirections:NSCursorFrameResizeDirectionsAll];
    }
    return [NSCursor frameResizeCursorFromPosition:NSCursorFrameResizePositionRight
                                      inDirections:NSCursorFrameResizeDirectionsAll];
  }
  if (self.vertical != 0 && self.side != 0) {
    BOOL diagMain = (self.vertical > 0 && self.side < 0) || (self.vertical < 0 && self.side > 0);
    NSString *sym = diagMain ? @"arrow.up.left.and.arrow.down.right" : @"arrow.up.right.and.arrow.down.left";
    NSImage *icon = wao_pip_load_symbol(sym, 14.0, NSFontWeightRegular, nil);
    if (icon) {
      return [[NSCursor alloc] initWithImage:icon hotSpot:NSMakePoint(icon.size.width * 0.5, icon.size.height * 0.5)];
    }
  }
  if (self.vertical != 0 && self.side == 0) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    return NSCursor.resizeUpDownCursor;
#pragma clang diagnostic pop
  }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  return NSCursor.resizeLeftRightCursor;
#pragma clang diagnostic pop
}

- (void)cursorUpdate:(NSEvent *)event {
  (void)event;
  [self.resizeCursor set];
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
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
  } else if (self.vertical < 0) {
    CGFloat targetH = frame.size.height + (self.initialPoint.y - point.y);
    CGFloat videoH = MAX(100.0, targetH - kPipHeaderHeight - kPipDockAreaHeight);
    targetWidth = round(videoH * 16.0 / 9.0) + kPipVideoInset * 2.0;
  }
  targetWidth = MIN(kPipMaxWidth, MAX(kPipMinWidth, targetWidth));
  CGFloat targetHeight = wao_pip_height_for_width(targetWidth);
  frame.size.width = targetWidth;
  frame.size.height = targetHeight;
  if (self.side < 0) {
    frame.origin.x = NSMaxX(self.initialFrame) - targetWidth;
  }
  if (self.vertical > 0) {
    frame.origin.y = NSMinY(self.initialFrame);
  } else {
    frame.origin.y = NSMaxY(self.initialFrame) - targetHeight;
  }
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
@property(nonatomic, strong, nullable) NSVisualEffectView *blurView;
@property(nonatomic, strong, nullable) NSView *tintOverlayView;
@property(nonatomic, strong, nullable) CAShapeLayer *cardBorderLayer;
// Expanded UI
@property(nonatomic, strong, nullable) WaoPipDragView *expandedContainerView;
@property(nonatomic, strong, nullable) NSView *statusDotHalo;
@property(nonatomic, strong, nullable) NSView *statusDot;
@property(nonatomic, strong, nullable) NSTextField *titleLabel;
@property(nonatomic, strong, nullable) WaoPipButton *pinButton;
@property(nonatomic, strong, nullable) WaoPipButton *minimizeButton;
@property(nonatomic, strong, nullable) WaoPipClickableVideoView *mainVideoView;
@property(nonatomic, strong, nullable) WaoPipPlaceholderView *mainPlaceholderView;
@property(nonatomic, strong, nullable) CALayer *mainVideoLayer;
@property(nonatomic, strong, nullable) WaoPipMutedHintView *mutedHintView;
@property(nonatomic, strong, nullable) WaoPipConnectionBannerView *connectionBannerView;
@property(nonatomic, strong, nullable) WaoPipThumbHoverHintView *thumbHoverHintView;
@property(nonatomic, strong, nullable) NSView *thumbShadowHost;
@property(nonatomic, strong, nullable) WaoPipClickableVideoView *thumbVideoView;
@property(nonatomic, strong, nullable) CALayer *thumbVideoLayer;
@property(nonatomic, strong, nullable) NSImageView *thumbFallbackIcon;
@property(nonatomic, strong, nullable) WaoPipDockHostView *dockHostView;
@property(nonatomic, strong, nullable) WaoPipButton *micButton;
@property(nonatomic, strong, nullable) WaoPipButton *cameraButton;
@property(nonatomic, strong, nullable) WaoPipButton *dockButton;
@property(nonatomic, strong, nullable) WaoPipButton *fullscreenButton;
@property(nonatomic, strong, nullable) WaoPipButton *stopButton;
@property(nonatomic, strong, nullable) NSMutableArray<WaoPipResizeGrip *> *resizeGrips;
// Minimized 1-line privacy micro-pill UI
@property(nonatomic, strong, nullable) WaoPipDragView *pillContainerView;
@property(nonatomic, strong, nullable) NSView *pillStatusDotHalo;
@property(nonatomic, strong, nullable) NSView *pillStatusDot;
@property(nonatomic, strong, nullable) NSTextField *pillStatusLabel;
@property(nonatomic, strong, nullable) NSView *pillDivider;
@property(nonatomic, strong, nullable) WaoPipButton *pillMicButton;
@property(nonatomic, strong, nullable) WaoPipButton *pillExpandButton;
@property(nonatomic, strong, nullable) WaoPipButton *pillStopButton;
// Observers & State
@property(nonatomic, strong) dispatch_queue_t decodeQueue;
@property(nonatomic, strong, nullable) id screenParamsObserver;
@property(nonatomic, strong, nullable) id workspaceAppObserver;
@property(nonatomic, copy) NSString *lastMainSource;
@property(nonatomic, copy) NSString *lastThumbSource;
@property(nonatomic, copy) NSString *lastTitle;
@property(nonatomic, copy) NSString *lastPlaceholder;
@property(nonatomic, copy) NSString *lastPeerInitial;
@property(nonatomic, copy) NSString *lastPeerScreenTitle;
@property(nonatomic, copy) NSString *lastPeerName;
@property(nonatomic, copy) NSString *lastPeerInitialForTitle;
@property(nonatomic, copy) NSString *lastConnectionState;
@property(nonatomic, copy) NSString *lastConnectionError;
@property(nonatomic, assign) BOOL connectionFailureActive;
@property(nonatomic, assign) BOOL thumbHovered;
@property(nonatomic, assign) BOOL visible;
@property(nonatomic, assign) BOOL minimized;
@property(nonatomic, assign) BOOL scopeAlwaysOnTop;
@property(nonatomic, assign) BOOL mutedSpeechHint;
@property(nonatomic, assign) BOOL hasThumb;
@property(nonatomic, assign) BOOL canFullscreen;
@property(nonatomic, assign) BOOL screenOn;
@property(nonatomic, assign) BOOL micOn;
@property(nonatomic, assign) BOOL cameraOn;
@property(nonatomic, assign) BOOL mainMirrored;
@property(nonatomic, assign) BOOL thumbMirrored;
@property(nonatomic, assign) BOOL mainIsScreen;
@property(nonatomic, assign) BOOL thumbIsScreen;
@property(nonatomic, assign) NSTimeInterval pendingMinimizeUntil;
@property(nonatomic, assign) BOOL pendingMinimizeTarget;
@property(nonatomic, assign) NSTimeInterval pendingScopeUntil;
@property(nonatomic, assign) BOOL pendingScopeTarget;
@property(nonatomic, assign) BOOL suppressFrameRemember;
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
    _lastTitle = @"通话中";
    _lastPlaceholder = @"等待画面…";
    _lastPeerInitial = @"";
    _lastPeerScreenTitle = @"";
    _lastPeerName = @"";
    _lastPeerInitialForTitle = @"";
    _lastConnectionState = @"";
    _lastConnectionError = @"";
    _resizeGrips = [NSMutableArray array];
    atomic_store(&_mainFrameGen, 0);
    atomic_store(&_thumbFrameGen, 0);
  }
  return self;
}

- (void)dealloc {
  [self removeObserversOnMain];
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

- (void)removeObserversOnMain {
  if (_screenParamsObserver) {
    [[NSNotificationCenter defaultCenter] removeObserver:_screenParamsObserver];
    _screenParamsObserver = nil;
  }
  if (_workspaceAppObserver) {
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:_workspaceAppObserver];
    _workspaceAppObserver = nil;
  }
}

- (void)installObserversIfNeededOnMain {
  __weak typeof(self) weakSelf = self;
  if (!self.screenParamsObserver) {
    self.screenParamsObserver = [[NSNotificationCenter defaultCenter]
        addObserverForName:NSApplicationDidChangeScreenParametersNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification * _Nonnull note) {
                  (void)note;
                  [weakSelf clampPanelIntoVisibleScreensOnMain];
                }];
  }
  if (!self.workspaceAppObserver) {
    self.workspaceAppObserver = [NSWorkspace.sharedWorkspace.notificationCenter
        addObserverForName:NSWorkspaceDidActivateApplicationNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification * _Nonnull note) {
                  NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
                  [weakSelf applyScopeVisibilityForActiveApp:app forceShow:NO];
                }];
  }
}

- (void)applyScopeVisibilityForActiveApp:(NSRunningApplication * _Nullable)activeApp
                               forceShow:(BOOL)forceShow {
  if (!self.panel || !self.visible) {
    return;
  }
  if (self.scopeAlwaysOnTop) {
    NSWindowCollectionBehavior behavior =
        NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary |
        NSWindowCollectionBehaviorIgnoresCycle;
    if (@available(macOS 13.0, *)) {
      behavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
    }
    self.panel.hidesOnDeactivate = NO;
    self.panel.level = NSFloatingWindowLevel + 1;
    self.panel.collectionBehavior = behavior;
    if (forceShow || !self.panel.isVisible) {
      [self.panel orderFrontRegardless];
    }
    return;
  }

  // wao-only (default): strictly omit CanJoinAllSpaces & CanJoinAllApplications.
  self.panel.level = NSFloatingWindowLevel;
  self.panel.collectionBehavior =
      NSWindowCollectionBehaviorMoveToActiveSpace |
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorIgnoresCycle;

  NSRunningApplication *front = activeApp ?: NSWorkspace.sharedWorkspace.frontmostApplication;
  BOOL isSelf = (front != nil && front.processIdentifier == getpid()) || NSApp.isActive;
  BOOL isWaoHelper = (front != nil && !isSelf && wao_pip_is_wao_family_app(front));

  if (isSelf) {
    self.panel.hidesOnDeactivate = YES;
    if (forceShow || !self.panel.isVisible) {
      [self.panel orderFrontRegardless];
    }
  } else if (isWaoHelper) {
    // Keep floating PiP visible over WAO's independent chat window without activating main app.
    self.panel.hidesOnDeactivate = NO;
    if (forceShow || !self.panel.isVisible) {
      [self.panel orderFrontRegardless];
    }
  } else {
    self.panel.hidesOnDeactivate = YES;
    if (self.panel.isVisible) {
      [self.panel orderOut:nil];
    }
  }
}

- (void)clampPanelIntoVisibleScreensOnMain {
  if (!self.panel || !self.visible) {
    return;
  }
  NSScreen *screen = wao_pip_target_screen_for_rect(self.panel.frame);
  if (!screen) {
    return;
  }
  NSRect clamped = self.minimized
      ? wao_pip_clamp_pill_frame(self.panel.frame, screen)
      : wao_pip_clamp_frame(self.panel.frame, screen);
  if (!NSEqualRects(self.panel.frame, clamped)) {
    self.suppressFrameRemember = YES;
    [self.panel setFrame:clamped display:YES];
    self.suppressFrameRemember = NO;
    [self rememberPanelFrameOnMain];
  }
}

- (void)releaseRetainedLocalPixelBufferOnMain {
  if (_retainedLocalPixelBuffer) {
    CVPixelBufferRelease(_retainedLocalPixelBuffer);
    _retainedLocalPixelBuffer = NULL;
  }
}

- (void)clearVideoLayersAndBufferOnMain {
  atomic_fetch_add(&_mainFrameGen, 1);
  atomic_fetch_add(&_thumbFrameGen, 1);
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.mainVideoLayer.contents = nil;
  self.thumbVideoLayer.contents = nil;
  [CATransaction commit];
  [CATransaction flush];
  [self releaseRetainedLocalPixelBufferOnMain];
  [self refreshConnectionOverlayVisibilityOnMain];
}

- (void)rememberPanelFrameOnMain {
  if (!self.panel || self.suppressFrameRemember) return;
  NSScreen *screen = wao_pip_target_screen_for_rect(self.panel.frame);
  if (!screen) return;
  if (self.minimized) {
    NSString *key = wao_pip_pill_origin_defaults_key(screen);
    [[NSUserDefaults standardUserDefaults] setObject:NSStringFromPoint(self.panel.frame.origin) forKey:key];
  } else {
    NSString *key = wao_pip_frame_defaults_key(screen);
    [[NSUserDefaults standardUserDefaults] setObject:NSStringFromRect(self.panel.frame) forKey:key];
  }
}

- (void)snapAndRememberPanelFrameOnMain {
  if (!self.panel) return;
  NSScreen *screen = wao_pip_target_screen_for_rect(self.panel.frame);
  if (!screen) return;
  NSRect current = self.panel.frame;
  NSRect snapped = wao_pip_snap_frame_to_screen(current, screen.visibleFrame);
  snapped = self.minimized
      ? wao_pip_clamp_pill_frame(snapped, screen)
      : wao_pip_clamp_frame(snapped, screen);
  if (!NSEqualRects(current, snapped)) {
    self.suppressFrameRemember = YES;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
      ctx.duration = 0.14;
      ctx.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
      [[self.panel animator] setFrame:snapped display:YES];
    } completionHandler:^{
      self.suppressFrameRemember = NO;
      [self rememberPanelFrameOnMain];
    }];
  } else {
    [self rememberPanelFrameOnMain];
  }
}

- (NSRect)restoredExpandedFrameOnMain {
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
    CGFloat h = wao_pip_height_for_width(w);
    frame = NSMakeRect(NSMaxX(visible) - w - kPipEdgeMargin, NSMinY(visible) + 84.0, w, h);
  }
  return wao_pip_clamp_frame(frame, screen);
}

- (NSRect)restoredPillFrameOnMain {
  NSScreen *screen = self.panel ? wao_pip_target_screen_for_rect(self.panel.frame)
                                : ([NSScreen mainScreen] ?: [NSScreen screens].firstObject);
  NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
  NSString *saved = screen
      ? [[NSUserDefaults standardUserDefaults] stringForKey:wao_pip_pill_origin_defaults_key(screen)]
      : nil;
  NSPoint origin;
  if (saved.length > 0) {
    origin = NSPointFromString(saved);
  } else if (self.panel) {
    NSRect cur = self.panel.frame;
    origin = NSMakePoint(NSMaxX(cur) - kPipPillWidth, NSMaxY(cur) - kPipPillHeight);
  } else {
    origin = NSMakePoint(NSMaxX(visible) - kPipPillWidth - kPipEdgeMargin,
                         NSMaxY(visible) - kPipPillHeight - kPipEdgeMargin);
  }
  return wao_pip_clamp_pill_frame(NSMakeRect(origin.x, origin.y, kPipPillWidth, kPipPillHeight), screen);
}

- (WaoPipButton *)makeIconButtonWithSymbol:(NSString *)symbolName
                                 pointSize:(CGFloat)pointSize
                                    weight:(NSFontWeight)weight
                              fallbackText:(NSString *)fallback
                                   tooltip:(NSString *)tooltip
                                    action:(NSString *)actionName
                                  circular:(BOOL)circular
                                     ghost:(BOOL)ghost
                                    danger:(BOOL)danger {
  WaoPipButton *btn = [[WaoPipButton alloc] initWithFrame:NSZeroRect];
  btn.pipAction = actionName;
  btn.pipCircular = circular;
  btn.pipGhost = ghost;
  btn.pipDanger = danger;
  btn.toolTip = tooltip;
  btn.target = self;
  btn.action = @selector(handleButtonClick:);
  btn.title = @"";
  btn.attributedTitle = [[NSAttributedString alloc] initWithString:@""];
  NSImage *img = wao_pip_load_symbol(symbolName, pointSize, weight, tooltip);
  if (img) {
    btn.pipIconOnly = YES;
    btn.image = img;
    btn.imagePosition = NSImageOnly;
  } else {
    btn.pipIconOnly = NO;
    btn.imagePosition = NSNoImage;
    btn.title = fallback;
  }
  [btn applyVisualStyle];
  return btn;
}

- (void)handleButtonClick:(id)sender {
  if (![sender isKindOfClass:[WaoPipButton class]]) {
    return;
  }
  WaoPipButton *btn = (WaoPipButton *)sender;
  if (btn.pipDisabled || !btn.enabled) {
    return;
  }
  NSString *action = btn.pipAction;
  if ([action isEqualToString:@"toggle-minimize"]) {
    [self toggleMinimizeOptimisticallyOnMain];
    wao_pip_emit_action(@"toggle-minimize");
    return;
  }
  if ([action isEqualToString:@"toggle-scope"]) {
    [self toggleScopeOptimisticallyOnMain];
    wao_pip_emit_action(@"toggle-scope");
    return;
  }
  wao_pip_emit_action(action);
}

- (void)toggleMinimizeOptimisticallyOnMain {
  BOOL nextMin = !self.minimized;
  self.pendingMinimizeTarget = nextMin;
  self.pendingMinimizeUntil = [NSProcessInfo.processInfo systemUptime] + kPipPendingToggleGrace;
  [self applyMinimized:nextMin animated:YES];
}

- (void)toggleScopeOptimisticallyOnMain {
  BOOL nextPinned = !self.scopeAlwaysOnTop;
  self.pendingScopeTarget = nextPinned;
  self.pendingScopeUntil = [NSProcessInfo.processInfo systemUptime] + kPipPendingToggleGrace;
  self.scopeAlwaysOnTop = nextPinned;
  [self updatePinButtonAppearanceOnMain];
  [self applyScopeVisibilityForActiveApp:nil forceShow:YES];
}

- (void)applyMinimized:(BOOL)nextMin animated:(BOOL)animated {
  if (!self.panel) return;
  BOOL changed = (self.minimized != nextMin);
  if (changed) {
    [self rememberPanelFrameOnMain];
  }
  self.minimized = nextMin;
  atomic_store(&gWaoPipMinimized, nextMin);

  if (nextMin) {
    [self clearVideoLayersAndBufferOnMain];
    self.expandedContainerView.hidden = YES;
    self.pillContainerView.hidden = NO;
    for (WaoPipResizeGrip *grip in self.resizeGrips) {
      grip.hidden = YES;
    }
    NSRect targetFrame = [self restoredPillFrameOnMain];
    self.panel.minSize = NSMakeSize(kPipPillWidth, kPipPillHeight);
    self.panel.maxSize = NSMakeSize(kPipPillWidth, kPipPillHeight);
    self.suppressFrameRemember = YES;
    if (animated && changed) {
      [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
        ctx.duration = 0.20;
        ctx.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
        [[self.panel animator] setFrame:targetFrame display:YES];
      } completionHandler:^{
        self.suppressFrameRemember = NO;
        [self updateCardChromePathsOnMain];
      }];
    } else {
      [self.panel setFrame:targetFrame display:YES];
      self.suppressFrameRemember = NO;
    }
  } else {
    self.pillContainerView.hidden = YES;
    self.expandedContainerView.hidden = NO;
    for (WaoPipResizeGrip *grip in self.resizeGrips) {
      grip.hidden = NO;
    }
    NSRect targetFrame = [self restoredExpandedFrameOnMain];
    self.panel.minSize = NSMakeSize(kPipMinWidth, wao_pip_height_for_width(kPipMinWidth));
    self.panel.maxSize = NSMakeSize(kPipMaxWidth, wao_pip_height_for_width(kPipMaxWidth));
    self.suppressFrameRemember = YES;
    if (animated && changed) {
      [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
        ctx.duration = 0.20;
        ctx.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
        [[self.panel animator] setFrame:targetFrame display:YES];
      } completionHandler:^{
        self.suppressFrameRemember = NO;
        [self layoutSubviewsOnMain];
        [self updateCardChromePathsOnMain];
      }];
    } else {
      [self.panel setFrame:targetFrame display:YES];
      self.suppressFrameRemember = NO;
    }
  }
  [self layoutSubviewsOnMain];
  [self updateCardChromePathsOnMain];
}

- (void)addResizeGripsToView:(NSView *)content {
  [self.resizeGrips removeAllObjects];
  CGFloat w = NSWidth(content.bounds);
  CGFloat h = NSHeight(content.bounds);
  const CGFloat cornerSize = 8.0;
  const CGFloat edgeThickness = 5.0;

  // Bottom corners & bottom edge
  for (NSInteger side = -1; side <= 1; side++) {
    NSRect rect = (side < 0)
        ? NSMakeRect(0, 0, cornerSize, cornerSize)
        : (side > 0)
              ? NSMakeRect(w - cornerSize, 0, cornerSize, cornerSize)
              : NSMakeRect(cornerSize, 0, MAX(0, w - cornerSize * 2.0), edgeThickness);
    WaoPipResizeGrip *grip = [[WaoPipResizeGrip alloc] initWithFrame:rect];
    grip.side = side;
    grip.vertical = -1;
    grip.autoresizingMask =
        NSViewMaxYMargin | (side < 0 ? NSViewMaxXMargin : side > 0 ? NSViewMinXMargin : NSViewWidthSizable);
    [content addSubview:grip];
    [self.resizeGrips addObject:grip];
  }

  // Top-left & top-right corners (compact 8x8pt so topbar buttons remain fully unobstructed)
  for (NSInteger side = -1; side <= 1; side += 2) {
    NSRect rect = (side < 0)
        ? NSMakeRect(0, h - cornerSize, cornerSize, cornerSize)
        : NSMakeRect(w - cornerSize, h - cornerSize, cornerSize, cornerSize);
    WaoPipResizeGrip *grip = [[WaoPipResizeGrip alloc] initWithFrame:rect];
    grip.side = side;
    grip.vertical = 1;
    grip.autoresizingMask = NSViewMinYMargin | (side < 0 ? NSViewMaxXMargin : NSViewMinXMargin);
    [content addSubview:grip];
    [self.resizeGrips addObject:grip];
  }

  // Left & right edges
  for (NSInteger side = -1; side <= 1; side += 2) {
    NSRect rect = NSMakeRect(side < 0 ? 0 : w - edgeThickness, cornerSize,
                             edgeThickness, MAX(0, h - cornerSize * 2.0));
    WaoPipResizeGrip *grip = [[WaoPipResizeGrip alloc] initWithFrame:rect];
    grip.side = side;
    grip.vertical = 0;
    grip.autoresizingMask = NSViewHeightSizable | (side < 0 ? NSViewMaxXMargin : NSViewMinXMargin);
    [content addSubview:grip];
    [self.resizeGrips addObject:grip];
  }
}

- (void)updateCardChromePathsOnMain {
  if (!self.cardView || !self.cardBorderLayer) return;
  CGFloat r = self.minimized ? kPipPillCornerRadius : kPipExpandedCornerRadius;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.cardView.layer.cornerRadius = r;
  self.blurView.layer.cornerRadius = r;
  self.tintOverlayView.layer.cornerRadius = r;
  self.cardBorderLayer.frame = self.cardView.bounds;
  CGRect insetBounds = CGRectInset(self.cardView.bounds, 0.5, 0.5);
  CGPathRef borderPath = CGPathCreateWithRoundedRect(insetBounds, MAX(0.0, r - 0.5), MAX(0.0, r - 0.5), NULL);
  self.cardBorderLayer.path = borderPath;
  CGPathRelease(borderPath);
  [CATransaction commit];
}

- (void)layoutSubviewsOnMain {
  if (!self.cardView) return;
  NSRect bounds = self.cardView.bounds;
  CGFloat w = bounds.size.width;
  CGFloat h = bounds.size.height;

  [self updateCardChromePathsOnMain];

  self.expandedContainerView.frame = bounds;
  self.pillContainerView.frame = bounds;

  // --- Minimized 1-line privacy micro-pill (220 x 34pt) ---
  CGFloat pillDotCenterX = 16.0;
  CGFloat pillDotCenterY = round(h * 0.5);
  self.pillStatusDotHalo.frame = NSMakeRect(pillDotCenterX - 7.0, pillDotCenterY - 7.0, 14.0, 14.0);
  self.pillStatusDot.frame = NSMakeRect(pillDotCenterX - 3.5, pillDotCenterY - 3.5, 7.0, 7.0);
  // Symmetric ~8pt spacing around the 1pt divider: label [30..115], divider [121..122], mic [130..154].
  self.pillStatusLabel.frame = NSMakeRect(30.0, 0.0, 85.0, kPipPillHeight);
  self.pillDivider.frame = NSMakeRect(121.0, round((h - 14.0) * 0.5), 1.0, 14.0);
  CGFloat pBtn = 24.0;
  CGFloat pY = round((h - pBtn) * 0.5);
  self.pillMicButton.frame = NSMakeRect(130.0, pY, pBtn, pBtn);
  self.pillExpandButton.frame = NSMakeRect(160.0, pY, pBtn, pBtn);
  self.pillStopButton.frame = NSMakeRect(190.0, pY, pBtn, pBtn);

  if (self.minimized) {
    return;
  }

  // --- Expanded topbar (32pt: green dot + short title + pin + minimize) ---
  CGFloat headerY = h - kPipHeaderHeight;
  self.statusDotHalo.frame = NSMakeRect(12.0, headerY + (kPipHeaderHeight - 14.0) * 0.5, 14.0, 14.0);
  self.statusDot.frame = NSMakeRect(15.5, headerY + (kPipHeaderHeight - 7.0) * 0.5, 7.0, 7.0);

  CGFloat topBtnSize = 22.0;
  CGFloat topBtnY = headerY + round((kPipHeaderHeight - topBtnSize) * 0.5);
  CGFloat minBtnX = w - 10.0 - topBtnSize;
  CGFloat pinBtnX = minBtnX - 6.0 - topBtnSize;
  self.minimizeButton.frame = NSMakeRect(minBtnX, topBtnY, topBtnSize, topBtnSize);
  self.pinButton.frame = NSMakeRect(pinBtnX, topBtnY, topBtnSize, topBtnSize);
  self.titleLabel.frame = NSMakeRect(28.0, headerY, MAX(40.0, pinBtnX - 36.0), kPipHeaderHeight);

  // --- Main 16:9 video canvas ---
  CGFloat videoY = kPipDockAreaHeight;
  CGFloat videoH = MAX(100.0, h - kPipHeaderHeight - kPipDockAreaHeight);
  CGFloat videoW = MAX(160.0, w - kPipVideoInset * 2.0);
  self.mainVideoView.frame = NSMakeRect(kPipVideoInset, videoY, videoW, videoH);
  self.mainPlaceholderView.frame = self.mainVideoView.bounds;

  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.mainVideoLayer.frame = self.mainVideoView.bounds;
  self.mainVideoLayer.transform =
      self.mainMirrored ? CATransform3DMakeScale(-1.0, 1.0, 1.0) : CATransform3DIdentity;
  [CATransaction commit];

  // Top amber muted speech hint capsule + optional crimson connection failure banner
  CGFloat reservedTop = 0.0;
  if (self.mutedSpeechHint) {
    NSSize hintSize = [self.mutedHintView intrinsicCapsuleSize];
    CGFloat hintW = MIN(videoW - 20.0, hintSize.width);
    self.mutedHintView.frame = NSMakeRect(
        round((videoW - hintW) * 0.5),
        videoH - hintSize.height - 10.0,
        hintW,
        hintSize.height);
    [self.mutedHintView layout];
    self.mutedHintView.hidden = NO;
    reservedTop = 10.0 + hintSize.height;
  } else {
    self.mutedHintView.hidden = YES;
  }

  BOOL showBanner = self.connectionFailureActive && (self.mainVideoLayer.contents != nil);
  self.connectionBannerView.hidden = !showBanner;
  if (showBanner) {
    NSSize bannerSize = [self.connectionBannerView intrinsicBannerSizeForMaxWidth:videoW - 20.0];
    CGFloat bannerTopGap = (reservedTop > 0.0) ? (reservedTop + 6.0) : 10.0;
    self.connectionBannerView.frame = NSMakeRect(
        round((videoW - bannerSize.width) * 0.5),
        videoH - bannerTopGap - bannerSize.height,
        bannerSize.width,
        bannerSize.height);
    [self.connectionBannerView layout];
    reservedTop = bannerTopGap + bannerSize.height;
  }

  // Bottom-right floating PiP thumbnail inside main video canvas
  CGFloat thumbW = MIN(124.0, MAX(88.0, round(videoW * 0.28)));
  CGFloat thumbH = round(thumbW * 9.0 / 16.0);
  CGFloat thumbMargin = 10.0;
  NSRect thumbFrame = NSMakeRect(videoW - thumbW - thumbMargin, thumbMargin, thumbW, thumbH);
  self.thumbShadowHost.frame = thumbFrame;
  self.thumbShadowHost.hidden = !self.hasThumb;
  self.thumbVideoView.frame = self.thumbShadowHost.bounds;
  self.thumbFallbackIcon.frame = NSMakeRect(round((thumbW - 18.0) * 0.5), round((thumbH - 18.0) * 0.5), 18.0, 18.0);
  if (self.thumbVideoView.hoverBadgeView) {
    self.thumbVideoView.hoverBadgeView.frame = NSMakeRect(thumbW - 20.0 - 6.0, thumbH - 20.0 - 6.0, 20.0, 20.0);
  }
  self.mainPlaceholderView.avoidThumbFrame = self.hasThumb ? thumbFrame : NSZeroRect;
  [self.mainPlaceholderView layout];

  if (self.thumbHoverHintView) {
    BOOL allowHint = self.hasThumb && self.thumbVideoView.hoverEnabled && !self.minimized;
    self.thumbHoverHintView.hidden = !allowHint;
    if (allowHint) {
      NSSize tipSize = [self.thumbHoverHintView intrinsicHintSize];
      CGRect tipFrame = wao_dm_pip_compute_thumb_hint_frame(
          CGSizeMake(videoW, videoH), thumbFrame, tipSize, reservedTop);
      self.thumbHoverHintView.frame = tipFrame;
      [self.thumbHoverHintView layout];
      self.thumbHoverHintView.alphaValue = self.thumbHovered ? 1.0 : 0.0;
    } else {
      self.thumbHoverHintView.alphaValue = 0.0;
    }
  }
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  CGPathRef thumbShadowPath = CGPathCreateWithRoundedRect(self.thumbShadowHost.bounds, 8.0, 8.0, NULL);
  self.thumbShadowHost.layer.shadowPath = thumbShadowPath;
  CGPathRelease(thumbShadowPath);
  self.thumbVideoLayer.frame = self.thumbVideoView.bounds;
  self.thumbVideoLayer.transform =
      self.thumbMirrored ? CATransform3DMakeScale(-1.0, 1.0, 1.0) : CATransform3DIdentity;
  [CATransaction commit];

  // --- Centered floating frosted capsule icon dock (stable 5-slot width, equal 7pt / 7pt breathing gap) ---
  const NSInteger btnCount = 5;
  CGFloat dockW = kPipDockPadX * 2.0 + btnCount * kPipDockBtnSize + (btnCount - 1) * kPipDockBtnGap;
  CGFloat dockX = round((w - dockW) * 0.5);
  // Outer card 1pt border sits at y=0..1; y=8..46 leaves 7pt bottom & 7pt top inside kPipDockAreaHeight=53.
  CGFloat dockY = 8.0;
  self.dockHostView.frame = NSMakeRect(dockX, dockY, dockW, kPipDockCapsuleHeight);

  CGFloat bx = kPipDockPadX;
  CGFloat by = round((kPipDockCapsuleHeight - kPipDockBtnSize) * 0.5);
  self.micButton.frame = NSMakeRect(bx, by, kPipDockBtnSize, kPipDockBtnSize);
  bx += kPipDockBtnSize + kPipDockBtnGap;

  self.cameraButton.frame = NSMakeRect(bx, by, kPipDockBtnSize, kPipDockBtnSize);
  bx += kPipDockBtnSize + kPipDockBtnGap;

  self.dockButton.frame = NSMakeRect(bx, by, kPipDockBtnSize, kPipDockBtnSize);
  bx += kPipDockBtnSize + kPipDockBtnGap;

  self.fullscreenButton.hidden = NO;
  self.fullscreenButton.frame = NSMakeRect(bx, by, kPipDockBtnSize, kPipDockBtnSize);
  bx += kPipDockBtnSize + kPipDockBtnGap;

  self.stopButton.frame = NSMakeRect(bx, by, kPipDockBtnSize, kPipDockBtnSize);
}

- (void)ensurePanelOnMain {
  if (self.panel) return;

  NSRect frame = [self restoredExpandedFrameOnMain];
  WaoDirectMediaPipPanel *panel = [[WaoDirectMediaPipPanel alloc]
      initWithContentRect:frame
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  panel.floatingPanel = YES;
  // Default wao-only scope; updated dynamically via applyScopeVisibilityForActiveApp.
  panel.hidesOnDeactivate = YES;
  panel.canHide = NO;
  panel.opaque = NO;
  panel.backgroundColor = NSColor.clearColor;
  panel.hasShadow = YES;
  panel.releasedWhenClosed = NO;
  panel.animationBehavior = NSWindowAnimationBehaviorNone;
  panel.movableByWindowBackground = NO;
  // P0-1: Allow screenshots (WAO screenshot & Cmd+Shift+4) to capture real panel pixels;
  // SCContentFilter(excludingWindows) in direct_media_mac.m prevents screen-share recursion.
  panel.sharingType = NSWindowSharingReadOnly;
  panel.level = NSFloatingWindowLevel;
  panel.collectionBehavior =
      NSWindowCollectionBehaviorMoveToActiveSpace |
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorIgnoresCycle;
  panel.minSize = NSMakeSize(kPipMinWidth, wao_pip_height_for_width(kPipMinWidth));
  panel.maxSize = NSMakeSize(kPipMaxWidth, wao_pip_height_for_width(kPipMaxWidth));
  panel.delegate = self;

  __weak typeof(self) weakSelf = self;
  panel.onFrameCommitted = ^{
    [weakSelf snapAndRememberPanelFrameOnMain];
  };

  // Root frosted obsidian card
  NSView *card = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, frame.size.width, frame.size.height)];
  card.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  card.wantsLayer = YES;
  card.layer.cornerRadius = kPipExpandedCornerRadius;
  card.layer.masksToBounds = YES;
  card.layer.backgroundColor = NSColor.clearColor.CGColor;

  NSVisualEffectView *blur = [[NSVisualEffectView alloc] initWithFrame:card.bounds];
  blur.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  blur.blendingMode = NSVisualEffectBlendingModeBehindWindow;
  blur.material = NSVisualEffectMaterialHUDWindow;
  blur.state = NSVisualEffectStateActive;
  blur.appearance = [NSAppearance appearanceNamed:NSAppearanceNameVibrantDark];
  blur.wantsLayer = YES;
  blur.layer.cornerRadius = kPipExpandedCornerRadius;
  blur.layer.masksToBounds = YES;
  [card addSubview:blur];

  NSView *tint = [[NSView alloc] initWithFrame:card.bounds];
  tint.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  tint.wantsLayer = YES;
  tint.layer.cornerRadius = kPipExpandedCornerRadius;
  tint.layer.masksToBounds = YES;
  tint.layer.backgroundColor =
      [NSColor colorWithSRGBRed:16.0 / 255.0 green:20.0 / 255.0 blue:29.0 / 255.0 alpha:0.90].CGColor;
  [card addSubview:tint];

  CAShapeLayer *borderLayer = [CAShapeLayer layer];
  borderLayer.fillColor = NSColor.clearColor.CGColor;
  borderLayer.strokeColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.16].CGColor;
  borderLayer.lineWidth = 1.0;
  borderLayer.zPosition = 1000.0;
  [card.layer addSublayer:borderLayer];

  // --- Expanded Container ---
  WaoPipDragView *expanded = [[WaoPipDragView alloc] initWithFrame:card.bounds];

  NSView *statusDotHalo = [[NSView alloc] initWithFrame:NSZeroRect];
  statusDotHalo.wantsLayer = YES;
  statusDotHalo.layer.cornerRadius = 7.0;
  statusDotHalo.layer.backgroundColor =
      [NSColor colorWithSRGBRed:48.0 / 255.0 green:209.0 / 255.0 blue:88.0 / 255.0 alpha:0.22].CGColor;
  [expanded addSubview:statusDotHalo];

  NSView *statusDot = [[NSView alloc] initWithFrame:NSZeroRect];
  statusDot.wantsLayer = YES;
  statusDot.layer.cornerRadius = 3.5;
  statusDot.layer.backgroundColor =
      [NSColor colorWithSRGBRed:48.0 / 255.0 green:209.0 / 255.0 blue:88.0 / 255.0 alpha:1.0].CGColor;
  [expanded addSubview:statusDot];

  NSTextField *titleLabel = wao_pip_make_centered_label(
      @"通话中",
      12.0,
      NSFontWeightMedium,
      [NSColor colorWithSRGBRed:243.0 / 255.0 green:246.0 / 255.0 blue:250.0 / 255.0 alpha:1.0],
      0.5);
  [expanded addSubview:titleLabel];

  WaoPipButton *pinBtn = [self makeIconButtonWithSymbol:@"pin"
                                              pointSize:11.0
                                                 weight:NSFontWeightSemibold
                                           fallbackText:@"钉"
                                                tooltip:@"跨应用置顶（切到其他 App 也保持悬浮）"
                                                 action:@"toggle-scope"
                                               circular:YES
                                                  ghost:YES
                                                 danger:NO];
  WaoPipButton *minBtn = [self makeIconButtonWithSymbol:@"minus"
                                              pointSize:11.5
                                                 weight:NSFontWeightSemibold
                                           fallbackText:@"−"
                                                tooltip:@"收起为隐私微胶囊"
                                                 action:@"toggle-minimize"
                                               circular:YES
                                                  ghost:YES
                                                 danger:NO];
  [expanded addSubview:pinBtn];
  [expanded addSubview:minBtn];

  WaoPipClickableVideoView *mainView = [[WaoPipClickableVideoView alloc] initWithFrame:NSZeroRect];
  mainView.wantsLayer = YES;
  mainView.layer.cornerRadius = 10.0;
  mainView.layer.masksToBounds = YES;
  mainView.layer.borderWidth = 1.0;
  mainView.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.08].CGColor;
  mainView.layer.backgroundColor =
      [NSColor colorWithSRGBRed:20.0 / 255.0 green:25.0 / 255.0 blue:37.0 / 255.0 alpha:1.0].CGColor;
  mainView.onClick = ^{
    wao_pip_emit_action(@"swap-focus");
  };
  mainView.onDoubleClick = ^{
    __strong typeof(weakSelf) strongSelf = weakSelf;
    if (!strongSelf) return;
    if (strongSelf.mainIsScreen && strongSelf.canFullscreen) {
      wao_pip_emit_action(@"fullscreen");
    } else {
      wao_pip_emit_action(@"dock");
    }
  };

  WaoPipPlaceholderView *placeholderView = [[WaoPipPlaceholderView alloc] initWithFrame:NSZeroRect];
  placeholderView.onRetry = ^{
    wao_pip_emit_action(@"retry");
  };
  [mainView addSubview:placeholderView];

  CALayer *mainLayer = [CALayer layer];
  mainLayer.contentsGravity = kCAGravityResizeAspect;
  mainLayer.backgroundColor = NSColor.clearColor.CGColor;
  [mainView.layer addSublayer:mainLayer];

  WaoPipMutedHintView *mutedHint = [[WaoPipMutedHintView alloc] initWithFrame:NSZeroRect];
  mutedHint.hidden = YES;
  mutedHint.onClick = ^{
    wao_pip_emit_action(@"toggle-mic");
  };
  [mainView addSubview:mutedHint];

  WaoPipConnectionBannerView *connBanner = [[WaoPipConnectionBannerView alloc] initWithFrame:NSZeroRect];
  connBanner.hidden = YES;
  connBanner.onRetry = ^{
    wao_pip_emit_action(@"retry");
  };
  [mainView addSubview:connBanner];

  NSView *thumbShadowHost = [[NSView alloc] initWithFrame:NSZeroRect];
  thumbShadowHost.wantsLayer = YES;
  thumbShadowHost.layer.masksToBounds = NO;
  thumbShadowHost.layer.shadowColor = NSColor.blackColor.CGColor;
  thumbShadowHost.layer.shadowOpacity = 0.42;
  thumbShadowHost.layer.shadowRadius = 8.0;
  thumbShadowHost.layer.shadowOffset = CGSizeMake(0.0, -2.0);

  WaoPipClickableVideoView *thumbView = [[WaoPipClickableVideoView alloc] initWithFrame:NSZeroRect];
  thumbView.wantsLayer = YES;
  thumbView.clickable = YES;
  thumbView.hoverEnabled = YES;
  // Never assign system toolTip on thumbnail: it clips against window edges and occludes faces.
  thumbView.toolTip = nil;
  [thumbView setAccessibilityLabel:@"点击互换主副画面"];
  thumbView.layer.cornerRadius = 8.0;
  thumbView.layer.masksToBounds = YES;
  thumbView.layer.borderWidth = 1.0;
  thumbView.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.22].CGColor;
  thumbView.layer.backgroundColor =
      [NSColor colorWithSRGBRed:30.0 / 255.0 green:36.0 / 255.0 blue:51.0 / 255.0 alpha:1.0].CGColor;
  thumbView.onClick = ^{
    wao_pip_emit_action(@"swap-focus");
  };
  thumbView.onHoverChanged = ^(BOOL hovered) {
    __strong typeof(weakSelf) strongSelf = weakSelf;
    if (!strongSelf || !strongSelf.thumbHoverHintView) return;
    BOOL show = hovered && strongSelf.hasThumb && strongSelf.thumbVideoView.hoverEnabled && !strongSelf.minimized;
    strongSelf.thumbHovered = show;
    if (show) {
      strongSelf.thumbHoverHintView.hidden = NO;
    }
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
      ctx.duration = 0.12;
      strongSelf.thumbHoverHintView.animator.alphaValue = show ? 1.0 : 0.0;
    }];
  };

  NSImageView *thumbFallback = [[NSImageView alloc] initWithFrame:NSZeroRect];
  thumbFallback.image = wao_pip_load_symbol(@"video.fill", 15.0, NSFontWeightMedium, nil);
  thumbFallback.contentTintColor =
      [NSColor colorWithSRGBRed:148.0 / 255.0 green:163.0 / 255.0 blue:184.0 / 255.0 alpha:0.65];
  [thumbView addSubview:thumbFallback];

  CALayer *thumbLayer = [CALayer layer];
  thumbLayer.contentsGravity = kCAGravityResizeAspectFill;
  [thumbView.layer addSublayer:thumbLayer];

  // Frosted dark hover swap micro-badge on PiP thumbnail (no loud white ring, 6pt top-right inset)
  NSView *swapBadge = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 20, 20)];
  swapBadge.wantsLayer = YES;
  swapBadge.alphaValue = 0.0;
  swapBadge.layer.cornerRadius = 10.0;
  swapBadge.layer.backgroundColor =
      [NSColor colorWithSRGBRed:15.0 / 255.0 green:19.0 / 255.0 blue:28.0 / 255.0 alpha:0.72].CGColor;
  swapBadge.layer.borderWidth = 1.0;
  swapBadge.layer.borderColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.16].CGColor;
  NSImageView *swapIcon = [[NSImageView alloc] initWithFrame:NSMakeRect(4, 4, 12, 12)];
  swapIcon.image = wao_pip_load_symbol(@"arrow.left.arrow.right", 9.5, NSFontWeightSemibold, @"互换画面");
  swapIcon.contentTintColor = NSColor.whiteColor;
  [swapBadge addSubview:swapIcon];
  [thumbView addSubview:swapBadge];
  thumbView.hoverBadgeView = swapBadge;

  [thumbShadowHost addSubview:thumbView];
  [mainView addSubview:thumbShadowHost];

  WaoPipThumbHoverHintView *thumbHoverHint = [[WaoPipThumbHoverHintView alloc] initWithFrame:NSZeroRect];
  thumbHoverHint.hidden = YES;
  [mainView addSubview:thumbHoverHint];

  [expanded addSubview:mainView];

  // Centered floating frosted capsule dock
  WaoPipDockHostView *dockHost = [[WaoPipDockHostView alloc] initWithFrame:NSZeroRect];
  WaoPipButton *micBtn = [self makeIconButtonWithSymbol:@"mic.slash.fill"
                                              pointSize:13.0
                                                 weight:NSFontWeightMedium
                                           fallbackText:@"麦"
                                                tooltip:@"开麦"
                                                 action:@"toggle-mic"
                                               circular:YES
                                                  ghost:NO
                                                 danger:NO];
  WaoPipButton *camBtn = [self makeIconButtonWithSymbol:@"video.slash.fill"
                                              pointSize:12.5
                                                 weight:NSFontWeightMedium
                                           fallbackText:@"摄"
                                                tooltip:@"开启摄像头"
                                                 action:@"toggle-camera"
                                               circular:YES
                                                  ghost:NO
                                                 danger:NO];
  WaoPipButton *dockBtn = [self makeIconButtonWithSymbol:@"pip.exit"
                                               pointSize:12.5
                                                  weight:NSFontWeightMedium
                                            fallbackText:@"聊"
                                                 tooltip:@"返回私聊"
                                                  action:@"dock"
                                                circular:YES
                                                   ghost:NO
                                                  danger:NO];
  WaoPipButton *fsBtn = [self makeIconButtonWithSymbol:@"arrow.up.left.and.arrow.down.right"
                                             pointSize:12.0
                                                weight:NSFontWeightMedium
                                          fallbackText:@"全"
                                               tooltip:@"全屏查看"
                                                action:@"fullscreen"
                                              circular:YES
                                                 ghost:NO
                                                danger:NO];
  WaoPipButton *stopBtn = [self makeIconButtonWithSymbol:@"phone.down.fill"
                                               pointSize:13.0
                                                  weight:NSFontWeightSemibold
                                            fallbackText:@"挂"
                                                 tooltip:@"结束通话"
                                                  action:@"stop"
                                                circular:YES
                                                   ghost:NO
                                                  danger:YES];
  [dockHost.capsuleView addSubview:micBtn];
  [dockHost.capsuleView addSubview:camBtn];
  [dockHost.capsuleView addSubview:dockBtn];
  [dockHost.capsuleView addSubview:fsBtn];
  [dockHost.capsuleView addSubview:stopBtn];
  [expanded addSubview:dockHost];
  [card addSubview:expanded];

  // --- Minimized 1-line Privacy Micro-Pill Container (220 x 34pt) ---
  WaoPipDragView *pill = [[WaoPipDragView alloc] initWithFrame:NSMakeRect(0, 0, kPipPillWidth, kPipPillHeight)];
  pill.hidden = YES;
  pill.toolTip = @"双击展开视频浮窗";
  pill.onDoubleClick = ^{
    __strong typeof(weakSelf) strongSelf = weakSelf;
    if (!strongSelf) return;
    [strongSelf toggleMinimizeOptimisticallyOnMain];
    wao_pip_emit_action(@"toggle-minimize");
  };

  NSView *pillDotHalo = [[NSView alloc] initWithFrame:NSZeroRect];
  pillDotHalo.wantsLayer = YES;
  pillDotHalo.layer.cornerRadius = 7.0;
  pillDotHalo.layer.backgroundColor =
      [NSColor colorWithSRGBRed:48.0 / 255.0 green:209.0 / 255.0 blue:88.0 / 255.0 alpha:0.22].CGColor;
  [pill addSubview:pillDotHalo];

  NSView *pillDot = [[NSView alloc] initWithFrame:NSZeroRect];
  pillDot.wantsLayer = YES;
  pillDot.layer.cornerRadius = 3.5;
  pillDot.layer.backgroundColor =
      [NSColor colorWithSRGBRed:48.0 / 255.0 green:209.0 / 255.0 blue:88.0 / 255.0 alpha:1.0].CGColor;
  [pill addSubview:pillDot];

  NSTextField *pillLabel = wao_pip_make_centered_label(
      @"通话中",
      12.0,
      NSFontWeightMedium,
      [NSColor colorWithSRGBRed:243.0 / 255.0 green:246.0 / 255.0 blue:250.0 / 255.0 alpha:1.0],
      0.5);
  [pill addSubview:pillLabel];

  NSView *pillDivider = [[NSView alloc] initWithFrame:NSZeroRect];
  pillDivider.wantsLayer = YES;
  pillDivider.layer.backgroundColor =
      [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.14].CGColor;
  [pill addSubview:pillDivider];

  WaoPipButton *pillMic = [self makeIconButtonWithSymbol:@"mic.slash.fill"
                                               pointSize:11.5
                                                  weight:NSFontWeightMedium
                                            fallbackText:@"麦"
                                                 tooltip:@"开麦"
                                                  action:@"toggle-mic"
                                                circular:YES
                                                   ghost:NO
                                                  danger:NO];
  WaoPipButton *pillExpand = [self makeIconButtonWithSymbol:@"arrow.up.left.and.arrow.down.right"
                                                  pointSize:10.5
                                                     weight:NSFontWeightSemibold
                                               fallbackText:@"展"
                                                    tooltip:@"展开视频浮窗"
                                                     action:@"toggle-minimize"
                                                   circular:YES
                                                      ghost:YES
                                                     danger:NO];
  WaoPipButton *pillStop = [self makeIconButtonWithSymbol:@"phone.down.fill"
                                                pointSize:11.0
                                                   weight:NSFontWeightSemibold
                                             fallbackText:@"挂"
                                                  tooltip:@"结束通话"
                                                   action:@"stop"
                                                 circular:YES
                                                    ghost:NO
                                                   danger:YES];
  [pill addSubview:pillMic];
  [pill addSubview:pillExpand];
  [pill addSubview:pillStop];
  [card addSubview:pill];

  [self addResizeGripsToView:card];

  panel.contentView = card;
  self.panel = panel;
  self.cardView = card;
  self.blurView = blur;
  self.tintOverlayView = tint;
  self.cardBorderLayer = borderLayer;
  self.expandedContainerView = expanded;
  self.statusDotHalo = statusDotHalo;
  self.statusDot = statusDot;
  self.titleLabel = titleLabel;
  self.pinButton = pinBtn;
  self.minimizeButton = minBtn;
  self.mainVideoView = mainView;
  self.mainPlaceholderView = placeholderView;
  self.mainVideoLayer = mainLayer;
  self.mutedHintView = mutedHint;
  self.connectionBannerView = connBanner;
  self.thumbHoverHintView = thumbHoverHint;
  self.thumbShadowHost = thumbShadowHost;
  self.thumbVideoView = thumbView;
  self.thumbVideoLayer = thumbLayer;
  self.thumbFallbackIcon = thumbFallback;
  self.dockHostView = dockHost;
  self.micButton = micBtn;
  self.cameraButton = camBtn;
  self.dockButton = dockBtn;
  self.fullscreenButton = fsBtn;
  self.stopButton = stopBtn;
  self.pillContainerView = pill;
  self.pillStatusDotHalo = pillDotHalo;
  self.pillStatusDot = pillDot;
  self.pillStatusLabel = pillLabel;
  self.pillDivider = pillDivider;
  self.pillMicButton = pillMic;
  self.pillExpandButton = pillExpand;
  self.pillStopButton = pillStop;

  [self layoutSubviewsOnMain];
}

- (void)windowDidResize:(NSNotification *)notification {
  if (notification.object == self.panel) {
    [self layoutSubviewsOnMain];
  }
}

- (void)windowDidMove:(NSNotification *)notification {
  if (notification.object == self.panel && !self.suppressFrameRemember) {
    [self rememberPanelFrameOnMain];
  }
}

- (void)updateSymbolForButton:(WaoPipButton *)btn
                       symbol:(NSString *)symbolName
                    pointSize:(CGFloat)pointSize
                       weight:(NSFontWeight)weight
                      tooltip:(NSString *)tooltip
                       active:(BOOL)active
                       accent:(BOOL)accent {
  btn.pipActive = active;
  btn.pipAccent = accent;
  btn.toolTip = tooltip;
  btn.title = @"";
  btn.attributedTitle = [[NSAttributedString alloc] initWithString:@""];
  NSImage *img = wao_pip_load_symbol(symbolName, pointSize, weight, tooltip);
  if (img) {
    btn.pipIconOnly = YES;
    btn.image = img;
    btn.imagePosition = NSImageOnly;
  }
  [btn applyVisualStyle];
}

- (void)updatePinButtonAppearanceOnMain {
  if (!self.pinButton) return;
  if (self.scopeAlwaysOnTop) {
    self.pinButton.pipGhost = NO;
    [self updateSymbolForButton:self.pinButton
                         symbol:@"pin.fill"
                      pointSize:11.0
                         weight:NSFontWeightSemibold
                        tooltip:@"取消跨应用置顶（仅在 WAO 内显示）"
                         active:NO
                         accent:YES];
  } else {
    self.pinButton.pipGhost = YES;
    [self updateSymbolForButton:self.pinButton
                         symbol:@"pin"
                      pointSize:11.0
                         weight:NSFontWeightSemibold
                        tooltip:@"跨应用置顶（切到其他 App 也保持悬浮）"
                         active:NO
                         accent:NO];
  }
}

- (NSString *)resolveDefenseInDepthTitleWithRawTitle:(NSString *)rawTitle
                                         peerInitial:(NSString *)peerInitial
                                            screenOn:(BOOL)screenOn
                                            cameraOn:(BOOL)cameraOn
                                          mainSource:(NSString *)mainSource
                                         thumbSource:(NSString *)thumbSource
                                            hasThumb:(BOOL)hasThumb {
  NSString *trimmedInit = [(peerInitial ?: @"")
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (trimmedInit.length > 0) {
    if (self.lastPeerInitialForTitle.length > 0 &&
        ![self.lastPeerInitialForTitle isEqualToString:trimmedInit]) {
      self.lastPeerScreenTitle = @"";
      self.lastPeerName = @"";
    }
    self.lastPeerInitialForTitle = trimmedInit;
  }

  NSString *trimmed = [(rawTitle ?: @"")
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  for (NSString *seg in [trimmed componentsSeparatedByString:@" · "]) {
    NSString *s = [seg stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if ([s hasPrefix:@"正在查看"] && [s containsString:@"屏幕"]) {
      self.lastPeerScreenTitle = s;
      if ([s hasSuffix:@"的屏幕"] && s.length > 7) {
        NSString *name = [[s substringWithRange:NSMakeRange(4, s.length - 7)]
            stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (name.length > 0 && ![name isEqualToString:@"对方"]) {
          self.lastPeerName = name;
        }
      }
    } else if ([s hasPrefix:@"正在观看"] && s.length > 4) {
      NSString *name = [[s substringFromIndex:4]
          stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
      if (name.length > 0 && ![name isEqualToString:@"对方"]) {
        self.lastPeerName = name;
      }
    }
  }

  BOOL viewingRemoteScreen = !screenOn &&
      ([mainSource isEqualToString:@"remote-screen"] ||
       (hasThumb && [thumbSource isEqualToString:@"remote-screen"]));
  if (!viewingRemoteScreen) {
    self.lastPeerScreenTitle = @"";
    return trimmed;
  }
  if ([trimmed containsString:@"屏幕"]) {
    return trimmed;
  }

  NSString *prefix = self.lastPeerScreenTitle.length > 0
      ? self.lastPeerScreenTitle
      : (self.lastPeerName.length > 0
             ? [NSString stringWithFormat:@"正在查看%@的屏幕", self.lastPeerName]
             : @"正在查看对方屏幕");

  if (trimmed.length > 0 &&
      ![trimmed isEqualToString:@"通话中"] &&
      ![trimmed isEqualToString:@"通话进行中"] &&
      ![trimmed isEqualToString:@"语音通话中"]) {
    return [NSString stringWithFormat:@"%@ · %@", prefix, trimmed];
  }
  if (cameraOn) {
    return [NSString stringWithFormat:@"%@ · 摄像头已开启", prefix];
  }
  return prefix;
}

- (void)refreshConnectionOverlayVisibilityOnMain {
  BOOL hasVideo = (self.mainVideoLayer.contents != nil);
  BOOL prevBannerHidden = self.connectionBannerView ? self.connectionBannerView.hidden : YES;
  BOOL nextBannerHidden = !(self.connectionFailureActive && hasVideo);
  self.mainPlaceholderView.hidden = hasVideo;
  self.connectionBannerView.hidden = nextBannerHidden;
  self.thumbFallbackIcon.hidden = (self.thumbVideoLayer.contents != nil);
  if (prevBannerHidden != nextBannerHidden && !self.minimized) {
    [self layoutSubviewsOnMain];
  }
}

- (int)syncStateDictOnMain:(NSDictionary *)dict {
  uint64_t epoch = wao_pip_parse_epoch(dict[@"epoch"]);
  BOOL visible = [dict[@"visible"] boolValue];
  if (!visible) {
    wao_pip_advance_closed_epoch(epoch);
    [self closePanelOnMain];
    return 0;
  }
  if (wao_pip_is_epoch_stale(epoch)) {
    return 0;
  }

  BOOL wasVisible = self.visible;
  [self ensurePanelOnMain];
  [self installObserversIfNeededOnMain];

  NSTimeInterval now = [NSProcessInfo.processInfo systemUptime];
  NSString *rawTitle = [dict[@"title"] isKindOfClass:[NSString class]] ? dict[@"title"] : @"通话中";
  NSString *placeholder = [dict[@"placeholder"] isKindOfClass:[NSString class]] ? dict[@"placeholder"] : @"等待画面…";
  NSString *dockLabel = [dict[@"dockLabel"] isKindOfClass:[NSString class]] ? dict[@"dockLabel"] : @"返回私聊";
  NSString *stopLabel = [dict[@"stopLabel"] isKindOfClass:[NSString class]] ? dict[@"stopLabel"] : @"结束通话";
  NSString *mainSource = [dict[@"mainSource"] isKindOfClass:[NSString class]] ? dict[@"mainSource"] : @"";
  NSString *rawThumbSource = [dict[@"thumbSource"] isKindOfClass:[NSString class]] ? dict[@"thumbSource"] : @"";
  NSString *connState = [dict[@"connectionState"] isKindOfClass:[NSString class]] ? dict[@"connectionState"] : @"";
  NSString *connError = [dict[@"connectionError"] isKindOfClass:[NSString class]] ? dict[@"connectionError"] : @"";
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
  BOOL mutedSpeechHint = [dict[@"mutedSpeechHint"] boolValue];
  NSString *peerInitial = [dict[@"peerInitial"] isKindOfClass:[NSString class]] ? dict[@"peerInitial"] : @"";

  NSString *title = [self resolveDefenseInDepthTitleWithRawTitle:rawTitle
                                                     peerInitial:peerInitial
                                                        screenOn:screenOn
                                                        cameraOn:cameraOn
                                                      mainSource:mainSource
                                                     thumbSource:thumbSource
                                                        hasThumb:hasThumb];
  NSString *trimmedConnState = [connState
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  NSString *trimmedConnError = [connError
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  NSString *failureTitle = @"";
  NSString *failureDetail = @"";
  BOOL failureActive = wao_pip_resolve_connection_failure(
      trimmedConnState, trimmedConnError, &failureTitle, &failureDetail);
  self.lastConnectionState = trimmedConnState;
  self.lastConnectionError = trimmedConnError;
  self.connectionFailureActive = failureActive;

  // Explicit scope handling with optimistic toggle grace guard
  id rawScope = dict[@"scope"];
  if ([rawScope isKindOfClass:[NSString class]]) {
    BOOL requestedPinned = [(NSString *)rawScope isEqualToString:@"always-on-top"];
    if ([(NSString *)rawScope isEqualToString:@"wao-only"] || requestedPinned) {
      if (now < self.pendingScopeUntil && requestedPinned != self.pendingScopeTarget) {
        // Ignore stale in-flight state echoing the previous scope.
      } else {
        self.pendingScopeUntil = 0;
        self.scopeAlwaysOnTop = requestedPinned;
      }
    }
  } else if (!wasVisible) {
    self.scopeAlwaysOnTop = NO;
  }

  // Explicit minimized handling with optimistic toggle grace guard
  id rawMin = dict[@"minimized"];
  BOOL nextMinimized = self.minimized;
  if (rawMin && rawMin != [NSNull null]) {
    BOOL requestedMin = [rawMin boolValue];
    if (now < self.pendingMinimizeUntil && requestedMin != self.pendingMinimizeTarget) {
      nextMinimized = self.pendingMinimizeTarget;
    } else {
      self.pendingMinimizeUntil = 0;
      nextMinimized = requestedMin;
    }
  } else if (!wasVisible) {
    nextMinimized = NO;
  }

  self.lastTitle = [title copy];
  self.lastPlaceholder = [placeholder copy];
  self.lastPeerInitial = [peerInitial copy];
  self.screenOn = screenOn;
  self.micOn = micOn;
  self.cameraOn = cameraOn;
  self.mutedSpeechHint = mutedSpeechHint;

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
  BOOL clearMain = nextMinimized || mainSourceChanged || mainSource.length == 0 || (prevLocalSlot == 1 && nextLocalSlot != 1);
  BOOL clearThumb = nextMinimized || thumbSourceChanged || thumbSource.length == 0 || !hasThumb || (prevLocalSlot == 2 && nextLocalSlot != 2);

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
    if ((prevLocalSlot == 1 && clearMain) || (prevLocalSlot == 2 && clearThumb) || prevLocalSlot != nextLocalSlot) {
      [self releaseRetainedLocalPixelBufferOnMain];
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
  self.thumbVideoView.hoverEnabled = thumbSwappable;
  self.thumbVideoView.toolTip = nil;
  [self.thumbVideoView setAccessibilityLabel:(thumbSwappable ? @"点击互换主副画面" : nil)];
  if (!thumbSwappable || !hasThumb) {
    self.thumbHovered = NO;
    [self.thumbVideoView setHoverHighlighted:NO];
    self.thumbHoverHintView.alphaValue = 0.0;
    self.thumbHoverHintView.hidden = YES;
  }
  self.hasThumb = hasThumb;
  self.canFullscreen = canFullscreen;

  NSString *resolvedPlaceholder = wao_pip_resolved_placeholder(
      placeholder, title, screenOn, cameraOn, micOn, mainSource);
  if (!failureActive && [trimmedConnState isEqualToString:@"reconnecting"] &&
      ([resolvedPlaceholder isEqualToString:@"等待画面…"] ||
       [resolvedPlaceholder isEqualToString:@"对方暂未开启摄像头"] ||
       resolvedPlaceholder.length == 0)) {
    resolvedPlaceholder = @"网络波动，正在重新连接…";
  }
  self.titleLabel.stringValue = title.length > 0 ? title : @"通话中";
  self.pillStatusLabel.stringValue = wao_pip_concise_status(
      title, screenOn, cameraOn, micOn, trimmedConnState, trimmedConnError);
  [self.mainPlaceholderView setPeerInitial:peerInitial
                                   caption:resolvedPlaceholder
                               failureMode:failureActive
                                errorTitle:failureTitle
                               errorDetail:failureDetail];
  if (failureActive) {
    NSString *bannerText = trimmedConnError.length > 0
        ? trimmedConnError
        : [NSString stringWithFormat:@"%@ · %@", failureTitle, failureDetail];
    [self.connectionBannerView setMessage:bannerText];
  }
  [self refreshConnectionOverlayVisibilityOnMain];

  // Status indicator color: crimson on failure/disconnect, amber on reconnecting, emerald otherwise.
  CGColorRef dotColor;
  CGColorRef haloColor;
  if (failureActive) {
    dotColor = [NSColor colorWithSRGBRed:248.0 / 255.0 green:113.0 / 255.0 blue:113.0 / 255.0 alpha:1.0].CGColor;
    haloColor = [NSColor colorWithSRGBRed:248.0 / 255.0 green:113.0 / 255.0 blue:113.0 / 255.0 alpha:0.28].CGColor;
  } else if ([trimmedConnState isEqualToString:@"reconnecting"]) {
    dotColor = [NSColor colorWithSRGBRed:245.0 / 255.0 green:158.0 / 255.0 blue:11.0 / 255.0 alpha:1.0].CGColor;
    haloColor = [NSColor colorWithSRGBRed:245.0 / 255.0 green:158.0 / 255.0 blue:11.0 / 255.0 alpha:0.24].CGColor;
  } else {
    dotColor = [NSColor colorWithSRGBRed:48.0 / 255.0 green:209.0 / 255.0 blue:88.0 / 255.0 alpha:1.0].CGColor;
    haloColor = [NSColor colorWithSRGBRed:48.0 / 255.0 green:209.0 / 255.0 blue:88.0 / 255.0 alpha:0.24].CGColor;
  }
  self.statusDot.layer.backgroundColor = dotColor;
  self.statusDotHalo.layer.backgroundColor = haloColor;
  self.pillStatusDot.layer.backgroundColor = dotColor;
  self.pillStatusDotHalo.layer.backgroundColor = haloColor;

  [self updatePinButtonAppearanceOnMain];
  self.micButton.pipMutedAlert = !micOn;
  [self updateSymbolForButton:self.micButton
                       symbol:micOn ? @"mic.fill" : @"mic.slash.fill"
                    pointSize:13.0
                       weight:NSFontWeightMedium
                      tooltip:micOn ? @"静音" : @"开麦"
                       active:micOn
                       accent:NO];
  self.pillMicButton.pipGhost = NO;
  self.pillMicButton.pipMutedAlert = !micOn;
  [self updateSymbolForButton:self.pillMicButton
                       symbol:micOn ? @"mic.fill" : @"mic.slash.fill"
                    pointSize:11.5
                       weight:NSFontWeightMedium
                      tooltip:micOn ? @"静音" : @"开麦"
                       active:micOn
                       accent:NO];
  self.cameraButton.pipMutedAlert = NO;
  [self updateSymbolForButton:self.cameraButton
                       symbol:cameraOn ? @"video.fill" : @"video.slash.fill"
                    pointSize:12.5
                       weight:NSFontWeightMedium
                      tooltip:cameraOn ? @"关闭摄像头" : @"开启摄像头"
                       active:cameraOn
                       accent:NO];
  self.fullscreenButton.enabled = canFullscreen;
  self.fullscreenButton.pipDisabled = !canFullscreen;
  if (!canFullscreen) {
    self.fullscreenButton.pipHovered = NO;
  }
  self.fullscreenButton.toolTip = canFullscreen ? @"全屏查看" : @"当前无共享画面可全屏";
  [self.fullscreenButton applyVisualStyle];
  self.dockButton.toolTip = dockLabel.length > 0 ? dockLabel : @"返回私聊";
  [self.dockButton applyVisualStyle];
  self.stopButton.toolTip = stopLabel.length > 0 ? stopLabel : @"结束通话";
  [self.stopButton applyVisualStyle];
  self.pillStopButton.toolTip = stopLabel.length > 0 ? stopLabel : @"结束通话";
  [self.pillStopButton applyVisualStyle];

  [self applyMinimized:nextMinimized animated:wasVisible];
  self.visible = YES;

  [self applyScopeVisibilityForActiveApp:nil forceShow:!wasVisible];
  [self.panel displayIfNeeded];
  [CATransaction flush];

  int64_t winNum = (int64_t)self.panel.windowNumber;
  wao_dm_overlay_set_pip_window_number(winNum);
  if (!wasVisible) {
    // Dynamically update active display SCStream filter to exclude the PiP panel (zero recursion).
    wao_direct_media_update_excluded_windows();
  }
  return 1;
}

- (void)closePanelOnMain {
  BOOL wasVisible = self.visible;
  self.visible = NO;
  self.minimized = NO;
  self.pendingMinimizeUntil = 0;
  self.pendingScopeUntil = 0;
  atomic_store(&gWaoPipMinimized, NO);
  atomic_store(&gWaoPipLocalScreenSlot, 0);
  atomic_fetch_add(&_mainFrameGen, 1);
  atomic_fetch_add(&_thumbFrameGen, 1);
  self.lastMainSource = @"";
  self.lastThumbSource = @"";
  self.lastPeerScreenTitle = @"";
  self.lastPeerName = @"";
  self.lastPeerInitialForTitle = @"";
  self.lastConnectionState = @"";
  self.lastConnectionError = @"";
  self.connectionFailureActive = NO;
  self.thumbHovered = NO;
  wao_dm_overlay_set_pip_window_number(0);
  [self removeObserversOnMain];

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
  self.blurView = nil;
  self.tintOverlayView = nil;
  self.cardBorderLayer = nil;
  self.expandedContainerView = nil;
  self.statusDotHalo = nil;
  self.statusDot = nil;
  self.titleLabel = nil;
  self.pinButton = nil;
  self.minimizeButton = nil;
  self.mainVideoView = nil;
  self.mainPlaceholderView = nil;
  self.mainVideoLayer = nil;
  self.mutedHintView = nil;
  self.connectionBannerView = nil;
  self.thumbHoverHintView = nil;
  self.thumbShadowHost = nil;
  self.thumbVideoView = nil;
  self.thumbVideoLayer = nil;
  self.thumbFallbackIcon = nil;
  self.dockHostView = nil;
  self.micButton = nil;
  self.cameraButton = nil;
  self.dockButton = nil;
  self.fullscreenButton = nil;
  self.stopButton = nil;
  [self.resizeGrips removeAllObjects];
  self.pillContainerView = nil;
  self.pillStatusDotHalo = nil;
  self.pillStatusDot = nil;
  self.pillStatusLabel = nil;
  self.pillDivider = nil;
  self.pillMicButton = nil;
  self.pillExpandButton = nil;
  self.pillStopButton = nil;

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
    self.mainPlaceholderView.hidden = NO;
  } else if (slot == 2) {
    self.thumbVideoLayer.contents = nil;
    self.thumbFallbackIcon.hidden = NO;
  }
  [CATransaction commit];
  [CATransaction flush];
  [self releaseRetainedLocalPixelBufferOnMain];
  [self refreshConnectionOverlayVisibilityOnMain];
}

- (void)presentLocalPixelBufferOnMain:(CVPixelBufferRef)pixelBuffer {
  int slot = atomic_load(&gWaoPipLocalScreenSlot);
  if (!self.visible || self.minimized || atomic_load(&gWaoPipMinimized) ||
      slot == 0 || !pixelBuffer || !atomic_load(&gWaoPipLocalStreamActive)) {
    return;
  }
  CALayer *targetLayer = (slot == 1) ? self.mainVideoLayer : self.thumbVideoLayer;
  if (!targetLayer) {
    return;
  }

  IOSurfaceRef surface = CVPixelBufferGetIOSurface(pixelBuffer);
  if (surface != NULL) {
    CVPixelBufferRetain(pixelBuffer);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    targetLayer.contents = (__bridge id)surface;
    [CATransaction commit];
    [CATransaction flush];
    [self refreshConnectionOverlayVisibilityOnMain];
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
      [CATransaction commit];
      [self refreshConnectionOverlayVisibilityOnMain];
    }
  }
}

- (int)pushJpegFrame:(NSData *)jpegData slot:(int)slot epoch:(uint64_t)epoch {
  if (!jpegData.length || jpegData.length > kPipMaxJpegBytes || (slot != 0 && slot != 1)) {
    return 0;
  }
  if (wao_pip_is_epoch_stale(epoch) || atomic_load(&gWaoPipMinimized)) {
    return 0;
  }
  uint64_t expectedGen = (slot == 0) ? atomic_load(&_mainFrameGen) : atomic_load(&_thumbFrameGen);
  __weak typeof(self) weakSelf = self;
  dispatch_async(self.decodeQueue, ^{
    @autoreleasepool {
      if (wao_pip_is_epoch_stale(epoch) || atomic_load(&gWaoPipMinimized)) {
        return;
      }
      CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)jpegData, NULL);
      if (!src) return;
      CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
      CFRelease(src);
      if (!img) return;
      dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
          WaoDirectMediaPipController *strongSelf = weakSelf;
          if (!strongSelf || !strongSelf.visible || strongSelf.minimized ||
              atomic_load(&gWaoPipMinimized) || wao_pip_is_epoch_stale(epoch)) {
            CGImageRelease(img);
            return;
          }
          uint64_t currentGen = (slot == 0)
              ? atomic_load(&strongSelf->_mainFrameGen)
              : atomic_load(&strongSelf->_thumbFrameGen);
          if (currentGen != expectedGen) {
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
          [CATransaction commit];
          [strongSelf refreshConnectionOverlayVisibilityOnMain];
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

uint64_t wao_dm_pip_get_closed_epoch(void) {
  return atomic_load(&gWaoPipClosedEpoch);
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
    uint64_t epoch = wao_pip_parse_epoch(dict[@"epoch"]);
    BOOL visible = [dict[@"visible"] boolValue];
    if (!visible) {
      wao_dm_pip_close_epoch(epoch);
      return 0;
    }
    // Fast-path reject stale epochs off the main thread without ever resurrecting a panel.
    if (wao_pip_is_epoch_stale(epoch)) {
      return 0;
    }
    __block int shown = 0;
    wao_overlay_run_on_main_sync(^{
      shown = [[WaoDirectMediaPipController shared] syncStateDictOnMain:dict];
    });
    return shown;
  }
}

int wao_dm_pip_push_jpeg_frame_epoch(
    int slot, const uint8_t *jpeg_bytes, size_t jpeg_len, uint64_t epoch) {
  @autoreleasepool {
    if (!jpeg_bytes || jpeg_len == 0 || jpeg_len > kPipMaxJpegBytes || (slot != 0 && slot != 1)) {
      return 0;
    }
    if (wao_pip_is_epoch_stale(epoch) || atomic_load(&gWaoPipMinimized)) {
      return 0;
    }
    NSData *copy = [NSData dataWithBytes:jpeg_bytes length:jpeg_len];
    return [[WaoDirectMediaPipController shared] pushJpegFrame:copy slot:slot epoch:epoch];
  }
}

int wao_dm_pip_push_jpeg_frame(int slot, const uint8_t *jpeg_bytes, size_t jpeg_len) {
  return wao_dm_pip_push_jpeg_frame_epoch(slot, jpeg_bytes, jpeg_len, 0);
}

void wao_dm_pip_set_local_stream_active(int active) {
  atomic_store(&gWaoPipLocalStreamActive, active != 0);
}

void wao_dm_pip_present_local_screen_pixel_buffer(void *cv_pixel_buffer) {
  if (!cv_pixel_buffer) return;
  if (!atomic_load(&gWaoPipLocalStreamActive)) return;
  if (atomic_load(&gWaoPipMinimized)) return;
  if (atomic_load(&gWaoPipLocalScreenSlot) == 0) return;
  BOOL expected = NO;
  if (!atomic_compare_exchange_strong(&gWaoPipLocalFrameInFlight, &expected, YES)) {
    return;
  }
  CVPixelBufferRef pb = (CVPixelBufferRef)cv_pixel_buffer;
  CVPixelBufferRetain(pb);
  dispatch_async(dispatch_get_main_queue(), ^{
    @try {
      @autoreleasepool {
        if (atomic_load(&gWaoPipLocalStreamActive) && !atomic_load(&gWaoPipMinimized)) {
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

void wao_dm_pip_close_epoch(uint64_t epoch) {
  @autoreleasepool {
    // Advance closedEpoch synchronously before main-thread teardown so any concurrent
    // open/update/pushFrame with epoch <= closedEpoch is immediately dropped.
    wao_pip_advance_closed_epoch(epoch);
    atomic_store(&gWaoPipMinimized, NO);
    wao_dm_overlay_set_pip_window_number(0);
    wao_overlay_run_on_main_sync(^{
      [[WaoDirectMediaPipController shared] closePanelOnMain];
    });
  }
}

void wao_dm_pip_close(void) {
  wao_dm_pip_close_epoch(0);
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
