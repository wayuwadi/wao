import SwiftUI
import UIKit

struct AppIconPickerSection: View {
    @StateObject private var store: AppIconStore

    private static let brandBlue = Color(red: 67/255, green: 88/255, blue: 214/255) // #4358D6
    private static let brandBlueSoft = Color(red: 238/255, green: 242/255, blue: 255/255) // #EEF2FF
    private static let brandBlueBorder = Color(red: 199/255, green: 210/255, blue: 254/255) // #C7D2FE
    private static let neutralBadgeBg = Color(red: 241/255, green: 245/255, blue: 249/255) // #F1F5F9
    private static let neutralBadgeBorder = Color(red: 226/255, green: 232/255, blue: 240/255) // #E2E8F0
    private static let inkPrimary = Color(red: 15/255, green: 23/255, blue: 42/255) // #0F172A
    private static let inkSecondary = Color(red: 71/255, green: 85/255, blue: 105/255) // #475569
    private static let borderSubtle = Color(red: 15/255, green: 23/255, blue: 42/255).opacity(0.12)
    private static let dangerBg = Color(red: 254/255, green: 242/255, blue: 242/255) // #FEF2F2
    private static let dangerText = Color(red: 185/255, green: 28/255, blue: 28/255) // #B91C1C
    private static let dangerBorder = Color(red: 252/255, green: 165/255, blue: 165/255) // #FCA5A5

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 8), count: 5)

    @MainActor
    init(store: AppIconStore? = nil) {
        _store = StateObject(wrappedValue: store ?? AppIconStore.makeDefault())
    }

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 14) {
                headerRow

                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(AppIconPreset.allCases) { preset in
                        presetTile(for: preset)
                    }
                }

                Text(store.selectedPreset.descriptionText)
                    .font(.caption)
                    .foregroundStyle(Self.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("appIconPresetDescription")

                if let errorMessage = store.errorMessage {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.caption)
                            .foregroundStyle(Self.dangerText)
                            .accessibilityHidden(true)
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(Self.dangerText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(Self.dangerBg)
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .stroke(Self.dangerBorder, lineWidth: 0.75)
                            )
                    )
                    .accessibilityIdentifier("appIconErrorMessage")
                } else if store.statusMessage != nil || store.selectedPreset != .classic {
                    Divider()
                    HStack(alignment: .center, spacing: 8) {
                        if let statusMessage = store.statusMessage {
                            HStack(spacing: 5) {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(Self.brandBlue)
                                    .accessibilityHidden(true)
                                Text(statusMessage)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(Self.brandBlue)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.9)
                            }
                            .accessibilityIdentifier("appIconStatusMessage")
                        } else {
                            Text("当前使用备用图标")
                                .font(.caption)
                                .foregroundStyle(Self.inkSecondary)
                        }

                        Spacer(minLength: 8)

                        if store.selectedPreset != .classic {
                            Button {
                                handleResetToClassic()
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: "arrow.counterclockwise")
                                        .font(.system(size: 10.5, weight: .semibold))
                                    Text("恢复经典默认")
                                        .font(.caption.weight(.semibold))
                                }
                                .foregroundStyle(Self.brandBlue)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(
                                    Capsule(style: .continuous)
                                        .fill(Self.brandBlueSoft)
                                        .overlay(
                                            Capsule(style: .continuous)
                                                .strokeBorder(Self.brandBlueBorder, lineWidth: 0.85)
                                        )
                                )
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            .disabled(store.isSwitching)
                            .accessibilityIdentifier("resetAppIconToClassic")
                        }
                    }
                }
            }
            .padding(.vertical, 4)
            .listRowInsets(EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14))
        }
        .preferredColorScheme(.light)
        .onAppear {
            store.reconcileWithSystem()
        }
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "app.badge")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Self.brandBlue)
                    .accessibilityHidden(true)
                Text("应用图标")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Self.inkPrimary)
            }
            Spacer(minLength: 8)
            Text("\(store.selectedPreset.title) · \(store.selectedPreset.badge)")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Self.inkSecondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 3.5)
                .background(
                    Capsule(style: .continuous)
                        .fill(Self.neutralBadgeBg)
                        .overlay(
                            Capsule(style: .continuous)
                                .strokeBorder(Self.neutralBadgeBorder, lineWidth: 0.75)
                        )
                )
                .accessibilityIdentifier("appIconCurrentBadge")
        }
    }

    private func presetTile(for preset: AppIconPreset) -> some View {
        let isSelected = store.selectedPreset == preset

        return Button {
            handleSelect(preset)
        } label: {
            VStack(spacing: 6) {
                ZStack(alignment: .bottomTrailing) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 15, style: .continuous)
                            .stroke(
                                isSelected ? Self.brandBlue : Color.clear,
                                lineWidth: 2.2
                            )
                            .frame(width: 58, height: 58)

                        Image(preset.previewImageName)
                            .resizable()
                            .scaledToFill()
                            .frame(width: 50, height: 50)
                            .clipShape(RoundedRectangle(cornerRadius: 11.5, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11.5, style: .continuous)
                                    .stroke(
                                        preset == .obsidian
                                            ? Color(red: 15/255, green: 23/255, blue: 42/255).opacity(0.22)
                                            : Self.borderSubtle,
                                        lineWidth: 0.75
                                    )
                            )
                            .shadow(
                                color: Color.black.opacity(preset == .obsidian ? 0.10 : 0.06),
                                radius: 2,
                                x: 0,
                                y: 1
                            )
                    }

                    if isSelected {
                        ZStack {
                            Circle()
                                .fill(Self.brandBlue)
                                .frame(width: 18, height: 18)
                                .overlay(
                                    Circle()
                                        .stroke(Color.white, lineWidth: 1.5)
                                )
                            Image(systemName: "checkmark")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(.white)
                        }
                        .offset(x: 2, y: 2)
                        .accessibilityHidden(true)
                    }
                }
                .frame(width: 60, height: 60)

                Text(preset.title)
                    .font(.caption2.weight(isSelected ? .semibold : .medium))
                    .foregroundStyle(isSelected ? Self.brandBlue : Self.inkPrimary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.9)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .disabled(store.isSwitching)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(preset.title)，\(preset.subtitle)")
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : [.isButton])
        .accessibilityIdentifier("appIconPreset-\(preset.id)")
    }

    private func handleSelect(_ preset: AppIconPreset) {
        let selectionFeedback = UISelectionFeedbackGenerator()
        selectionFeedback.prepare()
        selectionFeedback.selectionChanged()

        Task {
            let success = await store.select(preset)
            let notificationFeedback = UINotificationFeedbackGenerator()
            notificationFeedback.prepare()
            notificationFeedback.notificationOccurred(success ? .success : .error)
        }
    }

    private func handleResetToClassic() {
        let selectionFeedback = UISelectionFeedbackGenerator()
        selectionFeedback.prepare()
        selectionFeedback.selectionChanged()

        Task {
            let success = await store.resetToClassic()
            let notificationFeedback = UINotificationFeedbackGenerator()
            notificationFeedback.prepare()
            notificationFeedback.notificationOccurred(success ? .success : .error)
        }
    }
}
