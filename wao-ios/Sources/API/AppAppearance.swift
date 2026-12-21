import Foundation

/// Global appearance policy for WAO iOS.
/// WAO iOS stays in clean light mode day and night; only immersive media viewers
/// (full-screen image gallery / editor / camera) intentionally use dark backdrops.
enum AppAppearancePolicy {
    static let infoPlistKey = "UIUserInterfaceStyle"
    static let infoPlistValue = "Light"
    static let forcesLightMode = true
}
