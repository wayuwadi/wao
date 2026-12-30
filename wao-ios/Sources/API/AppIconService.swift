import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Built-in WAO iOS app icon presets, aligned with Web/Mac `wao-soft-loop-v4` presets.
enum AppIconPreset: String, CaseIterable, Identifiable, Sendable, Equatable {
    case classic
    case indigo
    case obsidian
    case aurora
    case ink

    var id: String { rawValue }

    var title: String {
        switch self {
        case .classic: return "经典"
        case .indigo: return "品牌蓝"
        case .obsidian: return "夜幕"
        case .aurora: return "极光"
        case .ink: return "纸墨"
        }
    }

    var subtitle: String {
        switch self {
        case .classic: return "白底蓝标"
        case .indigo: return "蓝底白标"
        case .obsidian: return "深邃夜幕"
        case .aurora: return "靛蓝极光"
        case .ink: return "暖雾纸墨"
        }
    }

    var badge: String {
        switch self {
        case .classic: return "默认"
        case .indigo: return "高辨识"
        case .obsidian: return "暗黑"
        case .aurora: return "灵动"
        case .ink: return "克制"
        }
    }

    var descriptionText: String {
        switch self {
        case .classic: return "温润白底微渐变与品牌蓝柔环，官方默认图标"
        case .indigo: return "饱满 WAO 品牌蓝底与纯白柔环，主屏一眼锁定"
        case .obsidian: return "深邃碳黑底与柔和亮蓝柔环，低调沉稳"
        case .aurora: return "克制靛蓝到薄荷青柔彩渐变与纯白柔环"
        case .ink: return "暖雾米纸底与深墨炭线柔环，安静温润"
        }
    }

    /// `UIApplication.setAlternateIconName` argument (`nil` restores the primary `AppIcon`).
    var alternateIconName: String? {
        switch self {
        case .classic: return nil
        case .indigo: return "AppIconIndigo"
        case .obsidian: return "AppIconObsidian"
        case .aurora: return "AppIconAurora"
        case .ink: return "AppIconInk"
        }
    }

    /// Dedicated `.imageset` name for reliable SwiftUI `Image(_:)` rendering.
    var previewImageName: String {
        switch self {
        case .classic: return "AppIconPreviewClassic"
        case .indigo: return "AppIconPreviewIndigo"
        case .obsidian: return "AppIconPreviewObsidian"
        case .aurora: return "AppIconPreviewAurora"
        case .ink: return "AppIconPreviewInk"
        }
    }

    static let alternateIconNames: [String] = allCases.compactMap(\.alternateIconName)

    static func from(alternateIconName: String?) -> AppIconPreset {
        guard let name = alternateIconName, !name.isEmpty else {
            return .classic
        }
        return allCases.first(where: { $0.alternateIconName == name }) ?? .classic
    }
}

enum AppIconSwitchError: LocalizedError, Equatable {
    case unsupported
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .unsupported:
            return "当前设备或系统暂不支持更换应用图标"
        case .failed(let detail):
            return detail.isEmpty ? "切换应用图标失败，请稍后重试" : "切换应用图标失败：\(detail)"
        }
    }
}

@MainActor
protocol AppIconSwitching: AnyObject {
    var supportsAlternateIcons: Bool { get }
    var currentAlternateIconName: String? { get }
    func setAlternateIconName(_ iconName: String?) async throws
}

#if canImport(UIKit)
@MainActor
final class LiveAppIconSwitcher: AppIconSwitching {
    var supportsAlternateIcons: Bool {
        UIApplication.shared.supportsAlternateIcons
    }

    var currentAlternateIconName: String? {
        UIApplication.shared.alternateIconName
    }

    func setAlternateIconName(_ iconName: String?) async throws {
        guard UIApplication.shared.supportsAlternateIcons else {
            throw AppIconSwitchError.unsupported
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            UIApplication.shared.setAlternateIconName(iconName) { error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: ())
                }
            }
        }
    }
}
#endif

@MainActor
final class MockAppIconSwitcher: AppIconSwitching {
    var supportsAlternateIcons: Bool
    var currentAlternateIconName: String?
    var nextError: Error?
    private(set) var recordedRequests: [String?] = []

    init(
        supportsAlternateIcons: Bool = true,
        currentAlternateIconName: String? = nil,
        nextError: Error? = nil
    ) {
        self.supportsAlternateIcons = supportsAlternateIcons
        self.currentAlternateIconName = currentAlternateIconName
        self.nextError = nextError
    }

    func setAlternateIconName(_ iconName: String?) async throws {
        recordedRequests.append(iconName)
        guard supportsAlternateIcons else {
            throw AppIconSwitchError.unsupported
        }
        if let error = nextError {
            nextError = nil
            throw error
        }
        currentAlternateIconName = iconName
    }
}

@MainActor
final class AppIconStore: ObservableObject {
    nonisolated static let storageKey = "wao.ios.app_icon_preset_v1"

    @Published private(set) var selectedPreset: AppIconPreset
    @Published private(set) var isSwitching = false
    @Published private(set) var statusMessage: String?
    @Published private(set) var errorMessage: String?

    private let switcher: AppIconSwitching
    private let defaults: UserDefaults
    private let storageKey: String

    var supportsAlternateIcons: Bool {
        switcher.supportsAlternateIcons
    }

    init(
        switcher: AppIconSwitching,
        defaults: UserDefaults = .standard,
        storageKey: String = AppIconStore.storageKey
    ) {
        self.switcher = switcher
        self.defaults = defaults
        self.storageKey = storageKey

        let stored = defaults.string(forKey: storageKey).flatMap(AppIconPreset.init(rawValue:)) ?? .classic
        self.selectedPreset = stored
        reconcileWithSystem()
    }

    /// Reconcile saved preference with the real system `alternateIconName`.
    func reconcileWithSystem() {
        let systemPreset = AppIconPreset.from(alternateIconName: switcher.currentAlternateIconName)
        if selectedPreset != systemPreset {
            selectedPreset = systemPreset
        }
        if defaults.string(forKey: storageKey) != systemPreset.rawValue {
            defaults.set(systemPreset.rawValue, forKey: storageKey)
        }
    }

    @discardableResult
    func select(_ preset: AppIconPreset) async -> Bool {
        guard !isSwitching else { return false }
        errorMessage = nil

        guard switcher.supportsAlternateIcons else {
            errorMessage = AppIconSwitchError.unsupported.localizedDescription
            return false
        }

        let currentSystemPreset = AppIconPreset.from(alternateIconName: switcher.currentAlternateIconName)
        if selectedPreset == preset && currentSystemPreset == preset {
            defaults.set(preset.rawValue, forKey: storageKey)
            return true
        }

        isSwitching = true
        defer { isSwitching = false }

        do {
            try await switcher.setAlternateIconName(preset.alternateIconName)
            selectedPreset = preset
            defaults.set(preset.rawValue, forKey: storageKey)
            statusMessage = preset == .classic ? "已恢复经典默认图标" : "已切换为「\(preset.title)」图标"
            errorMessage = nil
            return true
        } catch {
            let reverted = AppIconPreset.from(alternateIconName: switcher.currentAlternateIconName)
            selectedPreset = reverted
            defaults.set(reverted.rawValue, forKey: storageKey)
            statusMessage = nil
            if let localized = error as? AppIconSwitchError {
                errorMessage = localized.localizedDescription
            } else {
                errorMessage = AppIconSwitchError.failed(error.localizedDescription).localizedDescription
            }
            return false
        }
    }

    @discardableResult
    func resetToClassic() async -> Bool {
        await select(.classic)
    }

    static func makeDefault() -> AppIconStore {
        #if DEBUG && targetEnvironment(simulator)
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-fixture") {
            let account = ProcessInfo.processInfo.environment["WAO_FIXTURE_ACCOUNT"] ?? "default"
            let suiteName = "wao.fixture.appicon.\(account)"
            let fixtureDefaults = UserDefaults(suiteName: suiteName) ?? .standard
            let unsupported = args.contains("-appIconUnsupported")
            let initialPreset = fixtureDefaults.string(forKey: storageKey).flatMap(AppIconPreset.init(rawValue:)) ?? .classic
            let mock = MockAppIconSwitcher(
                supportsAlternateIcons: !unsupported,
                currentAlternateIconName: initialPreset.alternateIconName
            )
            return AppIconStore(switcher: mock, defaults: fixtureDefaults)
        }
        #endif

        #if canImport(UIKit)
        return AppIconStore(switcher: LiveAppIconSwitcher(), defaults: .standard)
        #else
        return AppIconStore(switcher: MockAppIconSwitcher(), defaults: .standard)
        #endif
    }
}
