#import "direct_media_overlay_mac.h"

#import <AppKit/AppKit.h>
#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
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
