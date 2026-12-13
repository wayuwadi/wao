#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// Wry's navigation hook receives only the URL. Keep the original delegate for
// the main frame and all unrelated callbacks, including downloads and redirects.
@interface WaoDrawingNavigation : NSObject <WKNavigationDelegate>
@property(nonatomic, weak) id<WKNavigationDelegate> original;
@end

@implementation WaoDrawingNavigation
- (BOOL)respondsToSelector:(SEL)selector {
    return [super respondsToSelector:selector] || [self.original respondsToSelector:selector];
}
- (id)forwardingTargetForSelector:(SEL)selector {
    return self.original;
}
- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    WKFrameInfo *target = action.targetFrame;
    if (target && !target.mainFrame) {
        NSString *scheme = url.scheme.lowercaseString;
        // Only the isolated frame has a CSP permitting HTTP(S) descendants.
        if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"] ||
            [url.absoluteString isEqualToString:@"about:blank"] ||
            [url.absoluteString hasPrefix:@"about:srcdoc"]) {
            decide(WKNavigationActionPolicyAllow);
            return;
        }
    }
    if (!target || !self.original ||
        (([url.path isEqualToString:@"/_wao/drawing-frame"] || [url.path isEqualToString:@"/_wao/chat-html-frame"]) && target.mainFrame)) {
        decide(WKNavigationActionPolicyCancel);
        return;
    }
    [self.original webView:view decidePolicyForNavigationAction:action decisionHandler:decide];
}
@end

void wao_install_drawing_navigation(void *ptr) {
    WKWebView *view = (__bridge WKWebView *)ptr;
    WaoDrawingNavigation *delegate = [WaoDrawingNavigation new];
    delegate.original = view.navigationDelegate;
    objc_setAssociatedObject(view, @selector(waoDrawingNavigation), delegate, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    view.navigationDelegate = delegate;
}
