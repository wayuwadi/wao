import Foundation
import XCTest
@testable import WAO
#if canImport(UIKit)
import UIKit
#endif

@MainActor
final class AppIconPresetTests: XCTestCase {
    private var suiteName: String!
    private var defaults: UserDefaults!

    override func setUp() {
        super.setUp()
        suiteName = "wao.tests.appicon.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
        defaults.removePersistentDomain(forName: suiteName)
    }

    override func tearDown() {
        if let suiteName {
            defaults?.removePersistentDomain(forName: suiteName)
        }
        defaults = nil
        suiteName = nil
        super.tearDown()
    }

    func testAllFivePresetsMappingAndOrder() {
        let presets = AppIconPreset.allCases
        XCTAssertEqual(presets, [.classic, .indigo, .obsidian, .aurora, .ink])
        XCTAssertEqual(presets.map(\.id), ["classic", "indigo", "obsidian", "aurora", "ink"])
        XCTAssertEqual(presets.map(\.title), ["经典", "品牌蓝", "夜幕", "极光", "纸墨"])
        XCTAssertNil(AppIconPreset.classic.alternateIconName)
        XCTAssertEqual(AppIconPreset.indigo.alternateIconName, "AppIconIndigo")
        XCTAssertEqual(AppIconPreset.obsidian.alternateIconName, "AppIconObsidian")
        XCTAssertEqual(AppIconPreset.aurora.alternateIconName, "AppIconAurora")
        XCTAssertEqual(AppIconPreset.ink.alternateIconName, "AppIconInk")
        XCTAssertEqual(
            AppIconPreset.alternateIconNames,
            ["AppIconIndigo", "AppIconObsidian", "AppIconAurora", "AppIconInk"]
        )
        XCTAssertEqual(
            presets.map(\.previewImageName),
            [
                "AppIconPreviewClassic",
                "AppIconPreviewIndigo",
                "AppIconPreviewObsidian",
                "AppIconPreviewAurora",
                "AppIconPreviewInk"
            ]
        )

        XCTAssertEqual(AppIconPreset.from(alternateIconName: nil), .classic)
        XCTAssertEqual(AppIconPreset.from(alternateIconName: ""), .classic)
        XCTAssertEqual(AppIconPreset.from(alternateIconName: "UnknownIcon"), .classic)
        XCTAssertEqual(AppIconPreset.from(alternateIconName: "AppIconIndigo"), .indigo)
        XCTAssertEqual(AppIconPreset.from(alternateIconName: "AppIconObsidian"), .obsidian)
        XCTAssertEqual(AppIconPreset.from(alternateIconName: "AppIconAurora"), .aurora)
        XCTAssertEqual(AppIconPreset.from(alternateIconName: "AppIconInk"), .ink)
    }

    func testPersistenceAndReconciliationWithSystemState() {
        // Stale UserDefaults says "aurora", but real system icon is "AppIconObsidian".
        defaults.set(AppIconPreset.aurora.rawValue, forKey: AppIconStore.storageKey)
        let switcher = MockAppIconSwitcher(currentAlternateIconName: "AppIconObsidian")

        let store = AppIconStore(switcher: switcher, defaults: defaults)
        XCTAssertEqual(store.selectedPreset, .obsidian)
        XCTAssertEqual(defaults.string(forKey: AppIconStore.storageKey), AppIconPreset.obsidian.rawValue)

        // System resets back to primary icon externally.
        switcher.currentAlternateIconName = nil
        store.reconcileWithSystem()
        XCTAssertEqual(store.selectedPreset, .classic)
        XCTAssertEqual(defaults.string(forKey: AppIconStore.storageKey), AppIconPreset.classic.rawValue)
    }

    func testSelectAndResetToClassicSuccess() async {
        let switcher = MockAppIconSwitcher()
        let store = AppIconStore(switcher: switcher, defaults: defaults)
        XCTAssertEqual(store.selectedPreset, .classic)

        let switchedToIndigo = await store.select(.indigo)
        XCTAssertTrue(switchedToIndigo)
        XCTAssertEqual(store.selectedPreset, .indigo)
        XCTAssertEqual(switcher.currentAlternateIconName, "AppIconIndigo")
        XCTAssertEqual(switcher.recordedRequests, ["AppIconIndigo"])
        XCTAssertEqual(defaults.string(forKey: AppIconStore.storageKey), "indigo")
        XCTAssertEqual(store.statusMessage, "已切换为「品牌蓝」图标")
        XCTAssertNil(store.errorMessage)

        let switchedToObsidian = await store.select(.obsidian)
        XCTAssertTrue(switchedToObsidian)
        XCTAssertEqual(store.selectedPreset, .obsidian)
        XCTAssertEqual(switcher.currentAlternateIconName, "AppIconObsidian")
        XCTAssertEqual(defaults.string(forKey: AppIconStore.storageKey), "obsidian")

        let reset = await store.resetToClassic()
        XCTAssertTrue(reset)
        XCTAssertEqual(store.selectedPreset, .classic)
        XCTAssertNil(switcher.currentAlternateIconName)
        XCTAssertEqual(switcher.recordedRequests, ["AppIconIndigo", "AppIconObsidian", nil])
        XCTAssertEqual(defaults.string(forKey: AppIconStore.storageKey), "classic")
        XCTAssertEqual(store.statusMessage, "已恢复经典默认图标")
        XCTAssertNil(store.errorMessage)
    }

    func testSwitchFailureRollsBackAndSurfacesError() async {
        let switcher = MockAppIconSwitcher(currentAlternateIconName: "AppIconIndigo")
        let store = AppIconStore(switcher: switcher, defaults: defaults)
        XCTAssertEqual(store.selectedPreset, .indigo)

        switcher.nextError = NSError(
            domain: "WAOAppIconTest",
            code: 42,
            userInfo: [NSLocalizedDescriptionKey: "系统暂时拒绝更换图标"]
        )

        let ok = await store.select(.aurora)
        XCTAssertFalse(ok)
        XCTAssertEqual(store.selectedPreset, .indigo)
        XCTAssertEqual(defaults.string(forKey: AppIconStore.storageKey), "indigo")
        XCTAssertNil(store.statusMessage)
        XCTAssertTrue(store.errorMessage?.contains("系统暂时拒绝更换图标") == true)
    }

    func testUnsupportedDeviceReturnsGracefulError() async {
        let switcher = MockAppIconSwitcher(supportsAlternateIcons: false, currentAlternateIconName: nil)
        let store = AppIconStore(switcher: switcher, defaults: defaults)

        let ok = await store.select(.ink)
        XCTAssertFalse(ok)
        XCTAssertEqual(store.selectedPreset, .classic)
        XCTAssertTrue(switcher.recordedRequests.isEmpty)
        XCTAssertEqual(store.errorMessage, AppIconSwitchError.unsupported.localizedDescription)
    }

    func testProjectYmlHardBaselinesPreserved() throws {
        let testsDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let projectYmlURL = testsDir.deletingLastPathComponent().appendingPathComponent("project.yml")
        let content = try String(contentsOf: projectYmlURL, encoding: .utf8)

        XCTAssertTrue(content.contains("MARKETING_VERSION: 0.9.2"))
        XCTAssertTrue(content.contains("CURRENT_PROJECT_VERSION: 23"))
        XCTAssertTrue(content.contains("PRODUCT_BUNDLE_IDENTIFIER: cn.wayuwa.wao.iphone"))
        XCTAssertTrue(content.contains("INFOPLIST_KEY_UIUserInterfaceStyle: Light"))
        XCTAssertTrue(content.contains("ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon"))
        XCTAssertTrue(content.contains("ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS: YES"))
        for iconName in AppIconPreset.alternateIconNames {
            XCTAssertTrue(content.contains(iconName), "project.yml missing \(iconName)")
        }
    }

    #if os(iOS)
    func testAppBundleInfoPlistContainsAllFourAlternateIconsAndPreviews() throws {
        let bundle = Bundle.main
        let icons = try XCTUnwrap(bundle.infoDictionary?["CFBundleIcons"] as? [String: Any])
        let primary = try XCTUnwrap(icons["CFBundlePrimaryIcon"] as? [String: Any])
        XCTAssertEqual(primary["CFBundleIconName"] as? String, "AppIcon")

        let alternates = try XCTUnwrap(icons["CFBundleAlternateIcons"] as? [String: Any])
        let expectedKeys = Set(AppIconPreset.alternateIconNames)
        XCTAssertTrue(
            expectedKeys.isSubset(of: Set(alternates.keys)),
            "Missing alternate icon keys in CFBundleAlternateIcons: \(expectedKeys.subtracting(alternates.keys))"
        )

        for preset in AppIconPreset.allCases {
            XCTAssertNotNil(
                UIImage(named: preset.previewImageName, in: bundle, compatibleWith: nil),
                "Missing preview image asset \(preset.previewImageName)"
            )
        }
    }
    #endif
}
