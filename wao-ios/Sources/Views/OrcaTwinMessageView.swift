import SwiftUI
#if os(iOS)
import UIKit

enum OrcaTwinPalette {
    static let cardBorder = Color(red: 218/255, green: 223/255, blue: 236/255)
    static let subtleBorder = Color(red: 229/255, green: 231/255, blue: 235/255)
    static let bubbleBorder = Color(red: 235/255, green: 237/255, blue: 240/255)
    static let runningBorder = Color(red: 212/255, green: 220/255, blue: 242/255)
    static let warnBorder = Color(red: 240/255, green: 213/255, blue: 168/255)
    static let warnTint = Color(red: 168/255, green: 98/255, blue: 12/255)
    static let warnBg = Color(red: 255/255, green: 249/255, blue: 236/255)
    static let failBorder = Color(red: 243/255, green: 197/255, blue: 197/255)
    static let failTint = Color(red: 185/255, green: 45/255, blue: 45/255)
    static let failBg = Color(red: 254/255, green: 245/255, blue: 245/255)
    static let noticeBg = Color(red: 242/255, green: 243/255, blue: 245/255)
    static let noticeInk = Color(red: 107/255, green: 114/255, blue: 128/255)
    static let chipBg = Color(red: 245/255, green: 246/255, blue: 248/255)
    static let onlineGreen = Color(red: 34/255, green: 197/255, blue: 94/255)
    static let offlineGray = Color(red: 156/255, green: 163/255, blue: 175/255)
    static let ink = Color(red: 31/255, green: 35/255, blue: 41/255)
    static let secondaryInk = Color(red: 82/255, green: 88/255, blue: 102/255)
    static let mutedInk = Color(red: 134/255, green: 141/255, blue: 153/255)
}

/// 极轻灰色单行系统提示：未授权成员 @ 分身（零派发，不打扰群主与主人）。
struct OrcaTwinNoticeRow: View {
    let text: String

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "lock.shield")
                .font(.caption2.weight(.medium))
                .foregroundStyle(OrcaTwinPalette.noticeInk)
            Text(text)
                .font(.caption)
                .foregroundStyle(OrcaTwinPalette.noticeInk)
                .lineLimit(1)
                .minimumScaleFactor(0.88)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 5)
        .background(OrcaTwinPalette.noticeBg, in: Capsule())
        .frame(maxWidth: .infinity, alignment: .center)
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("orcaTwinUnauthorizedNotice")
    }
}

/// 原生群聊 Orca 数字分身消息视图（单层外框，无卡片套卡片）。
struct OrcaTwinMessageView: View {
    let seq: Int
    let bodyText: String
    let meta: MessageMeta
    let canOperate: Bool
    let viewerId: String
    let busy: Bool
    let linksEnabled: Bool
    let onCancel: (String) -> Void
    let onRetry: (String) -> Void
    let onCopy: () -> Void
    let onSaveNote: () -> Void
    let onFollowup: () -> Void

    @State private var expanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var state: OrcaTwinMessageState { meta.resolvedState }
    private var charCount: Int { OrcaTwinPresentation.charCount(body: bodyText, meta: meta) }
    private var isCollapsible: Bool { OrcaTwinPresentation.isCollapsible(body: bodyText, meta: meta) }
    private var cardTitle: String { OrcaTwinPresentation.cardTitle(body: bodyText, meta: meta) }
    private var cardSummary: String? { OrcaTwinPresentation.cardSummary(meta: meta) }
    private var displayBody: String { OrcaTwinPresentation.displayBody(body: bodyText, meta: meta) }
    private var previewBody: String {
        expanded ? displayBody : OrcaTwinPresentation.previewBody(displayBody: displayBody)
    }

    private var canCancel: Bool {
        canOperate && meta.canCancel(viewerId: viewerId)
    }

    private var canRetry: Bool {
        canOperate && meta.canRetry(viewerId: viewerId)
    }

    var body: some View {
        if state != .succeeded {
            statusBubble
        } else if isCollapsible {
            collapsibleCard
        } else {
            shortBubble
        }
    }

    // MARK: - 1. 单一原地演化状态气泡

    private var statusBubble: some View {
        let isActivePulse = state == .queued || state == .running
        let isWarn = state == .offlineQueued || state == .timeout
        let isFailed = state == .failed
        let borderColor: Color = isFailed
            ? OrcaTwinPalette.failBorder
            : (isWarn ? OrcaTwinPalette.warnBorder : (isActivePulse ? OrcaTwinPalette.runningBorder : OrcaTwinPalette.subtleBorder))
        let bgColor: Color = isFailed
            ? OrcaTwinPalette.failBg
            : (isWarn ? OrcaTwinPalette.warnBg : Color.white)
        let textColor: Color = isFailed
            ? OrcaTwinPalette.failTint
            : (isWarn ? OrcaTwinPalette.warnTint : (state == .cancelled ? OrcaTwinPalette.mutedInk : OrcaTwinPalette.secondaryInk))
        let text = OrcaTwinPresentation.statusText(body: bodyText, meta: meta)

        return HStack(alignment: .center, spacing: 9) {
            statusIcon(isActivePulse: isActivePulse, isWarn: isWarn, isFailed: isFailed)

            Text(text)
                .font(.subheadline)
                .foregroundStyle(textColor)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)

            if canCancel, let dispatchId = meta.dispatchId {
                Button {
                    onCancel(dispatchId)
                } label: {
                    Text("取消")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(OrcaTwinPalette.secondaryInk)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color.white, in: Capsule())
                        .overlay(Capsule().stroke(OrcaTwinPalette.subtleBorder, lineWidth: 0.9))
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .opacity(busy ? 0.55 : 1)
                .accessibilityIdentifier("twinCancel-\(dispatchId)")
            } else if canRetry, let dispatchId = meta.dispatchId {
                Button {
                    onRetry(dispatchId)
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "arrow.clockwise")
                            .font(.caption2.weight(.semibold))
                        Text("重试")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.wao, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .opacity(busy ? 0.55 : 1)
                .accessibilityIdentifier("twinRetry-\(dispatchId)")
            }
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
        .background(bgColor, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(borderColor, lineWidth: 0.9)
        }
        .frame(maxWidth: 308, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("twinStatus-\(seq)")
    }

    @ViewBuilder
    private func statusIcon(isActivePulse: Bool, isWarn: Bool, isFailed: Bool) -> some View {
        if isActivePulse {
            OrcaTwinPulseDot(animate: !reduceMotion)
        } else if isWarn {
            Image(systemName: "clock")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(OrcaTwinPalette.warnTint)
        } else if isFailed {
            Image(systemName: "exclamationmark.triangle")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(OrcaTwinPalette.failTint)
        } else {
            Image(systemName: "minus.circle")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(OrcaTwinPalette.mutedInk)
        }
    }

    // MARK: - 2. >300 字结构化可折叠线框成果卡（单层白底细边框，无嵌套套壳）

    private var collapsibleCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(cardTitle)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(OrcaTwinPalette.ink)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text("共 \(charCount) 字")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(OrcaTwinPalette.mutedInk)
                        .fixedSize()
                }
                if let summary = cardSummary, !expanded {
                    Text(summary)
                        .font(.caption)
                        .foregroundStyle(OrcaTwinPalette.mutedInk)
                        .lineLimit(2)
                        .lineSpacing(2)
                }
            }
            .padding(.horizontal, 13)
            .padding(.top, 11)
            .padding(.bottom, 9)

            Divider()
                .background(OrcaTwinPalette.bubbleBorder)

            ZStack(alignment: .bottom) {
                OrcaTwinMarkdownView(markdown: previewBody, linksEnabled: linksEnabled)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)

                if !expanded {
                    LinearGradient(
                        colors: [Color.white.opacity(0), Color.white.opacity(0.94)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 22)
                    .allowsHitTesting(false)
                }
            }

            Divider()
                .background(OrcaTwinPalette.bubbleBorder)

            VStack(alignment: .leading, spacing: 8) {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        expanded.toggle()
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(expanded ? "收起" : "展开全文（共 \(charCount) 字）")
                            .font(.caption.weight(.semibold))
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            .font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(Color.wao)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.wao.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .stroke(Color.wao.opacity(0.24), lineWidth: 0.8)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("twinExpand-\(seq)")

                actionChipsRow
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 9)
        }
        .background(Color.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(OrcaTwinPalette.cardBorder, lineWidth: 1)
        }
        .frame(maxWidth: 304, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("twinCard-\(seq)")
    }

    // MARK: - 3. ≤300 字标准群消息气泡（无多余卡片套壳）

    private var shortBubble: some View {
        VStack(alignment: .leading, spacing: 8) {
            OrcaTwinMarkdownView(markdown: bodyText, linksEnabled: linksEnabled)

            Divider()
                .background(OrcaTwinPalette.bubbleBorder)

            VStack(alignment: .leading, spacing: 6) {
                if meta.autoFollowup == true {
                    Text("已自动继承上下文")
                        .font(.caption2)
                        .foregroundStyle(OrcaTwinPalette.mutedInk)
                }
                actionChipsRow
            }
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(OrcaTwinPalette.bubbleBorder, lineWidth: 0.75)
        }
        .frame(maxWidth: 300, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("twinShort-\(seq)")
    }

    private var actionChipsRow: some View {
        HStack(spacing: 6) {
            chipButton(title: "复制", systemImage: "doc.on.doc", id: "twinCopy-\(seq)", action: onCopy)
            chipButton(title: "转小记", systemImage: "note.text", id: "twinNote-\(seq)", action: onSaveNote)
            chipButton(title: "引用追问", systemImage: "arrowshape.turn.up.left", id: "twinFollowup-\(seq)", action: onFollowup)
        }
    }

    private func chipButton(title: String, systemImage: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 3.5) {
                Image(systemName: systemImage)
                    .font(.system(size: 11, weight: .medium))
                Text(title)
                    .font(.caption2.weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(OrcaTwinPalette.secondaryInk)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(OrcaTwinPalette.chipBg, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(OrcaTwinPalette.subtleBorder, lineWidth: 0.75)
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

private struct OrcaTwinPulseDot: View {
    let animate: Bool
    @State private var pulsing = false

    var body: some View {
        Circle()
            .fill(Color.wao)
            .frame(width: 8, height: 8)
            .scaleEffect(pulsing ? 0.78 : 1.0)
            .opacity(pulsing ? 0.38 : 1.0)
            .onAppear {
                guard animate else { return }
                withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) {
                    pulsing = true
                }
            }
    }
}

/// 轻量结构化 Markdown 渲染器（浅色克制排版，零 WebView 开销）。
struct OrcaTwinMarkdownView: View {
    let markdown: String
    var linksEnabled: Bool = true

    private enum Block: Identifiable {
        case heading(id: Int, level: Int, text: String)
        case bullet(id: Int, text: String)
        case ordered(id: Int, marker: String, text: String)
        case quote(id: Int, text: String)
        case paragraph(id: Int, text: String)

        var id: Int {
            switch self {
            case .heading(let id, _, _),
                 .bullet(let id, _),
                 .ordered(let id, _, _),
                 .quote(let id, _),
                 .paragraph(let id, _):
                return id
            }
        }
    }

    private var blocks: [Block] {
        let lines = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .components(separatedBy: "\n")
        var result: [Block] = []
        var nextId = 0
        for raw in lines {
            let trimmed = raw.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || trimmed.hasPrefix("```") { continue }
            if let heading = trimmed.prefixMatch(of: #/^(#{1,4})\s+(.+)$/#) {
                result.append(.heading(id: nextId, level: heading.1.count, text: String(heading.2)))
            } else if let bullet = trimmed.prefixMatch(of: #/^[-*+•]\s+(.+)$/#) {
                result.append(.bullet(id: nextId, text: String(bullet.1)))
            } else if let ordered = trimmed.prefixMatch(of: #/^(\d+[.)])\s+(.+)$/#) {
                result.append(.ordered(id: nextId, marker: String(ordered.1), text: String(ordered.2)))
            } else if let quote = trimmed.prefixMatch(of: #/^>\s?(.*)$/#) {
                let value = String(quote.1).trimmed
                if !value.isEmpty { result.append(.quote(id: nextId, text: value)) }
            } else {
                result.append(.paragraph(id: nextId, text: trimmed))
            }
            nextId += 1
        }
        return result
    }

    private func inline(_ raw: String) -> AttributedString {
        if var parsed = try? AttributedString(
            markdown: raw,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            if !linksEnabled {
                for run in parsed.runs where run.link != nil {
                    parsed[run.range].link = nil
                }
            }
            return parsed
        }
        return AttributedString(OrcaTwinPresentation.stripMarkdown(raw))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(blocks) { block in
                switch block {
                case .heading(_, let level, let text):
                    Text(inline(text))
                        .font(level <= 2 ? .subheadline.weight(.semibold) : .footnote.weight(.semibold))
                        .foregroundStyle(OrcaTwinPalette.ink)
                        .lineSpacing(2)
                case .bullet(_, let text):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("•")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(OrcaTwinPalette.mutedInk)
                        Text(inline(text))
                            .font(.footnote)
                            .foregroundStyle(OrcaTwinPalette.ink)
                            .lineSpacing(2.5)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                case .ordered(_, let marker, let text):
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(marker)
                            .font(.footnote.monospacedDigit().weight(.medium))
                            .foregroundStyle(OrcaTwinPalette.mutedInk)
                        Text(inline(text))
                            .font(.footnote)
                            .foregroundStyle(OrcaTwinPalette.ink)
                            .lineSpacing(2.5)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                case .quote(_, let text):
                    Text(inline(text))
                        .font(.footnote)
                        .foregroundStyle(OrcaTwinPalette.secondaryInk)
                        .lineSpacing(2.5)
                        .padding(.leading, 8)
                        .overlay(alignment: .leading) {
                            Capsule().fill(Color.wao.opacity(0.42)).frame(width: 2.5)
                        }
                case .paragraph(_, let text):
                    Text(inline(text))
                        .font(.footnote)
                        .foregroundStyle(OrcaTwinPalette.ink)
                        .lineSpacing(2.5)
                }
            }
        }
        .tint(LinkTextTone.standard.color)
    }
}
#endif
