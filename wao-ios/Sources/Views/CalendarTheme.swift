import SwiftUI

struct CalendarCardPalette {
    let accentBar: Color
    let background: Color
    let title: Color
    let subtitle: Color
    let border: Color
}

struct CalendarAnchorVisualPalette {
    let line: Color
    let active: Color
    let text: Color
    let pillBackground: Color
    let pillBorder: Color
    let twilight: Color
    let twilightEdge: Color
}

enum CalendarPalette {
    static let appleRed = Color(red: 1.0, green: 0.231, blue: 0.188)

    static func rgb(from hex: String) -> (r: Double, g: Double, b: Double) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        guard cleaned.count == 6, let value = UInt64(cleaned, radix: 16) else {
            return (0.055, 0.647, 0.914) // #0EA5E9 fallback
        }
        let r = Double((value >> 16) & 0xFF) / 255.0
        let g = Double((value >> 8) & 0xFF) / 255.0
        let b = Double(value & 0xFF) / 255.0
        return (r, g, b)
    }

    static func color(hex: String) -> Color {
        let c = rgb(from: hex)
        return Color(red: c.r, green: c.g, blue: c.b)
    }

    static func cardPalette(hex: String, scheme: ColorScheme) -> CalendarCardPalette {
        let c = rgb(from: hex)
        if scheme == .dark {
            // Match Apple Calendar dark mode: rich deep translucent-feel surface with crisp bright cyan/tinted bar & text.
            let barR = min(1.0, c.r * 0.78 + 0.28)
            let barG = min(1.0, c.g * 0.78 + 0.28)
            let barB = min(1.0, c.b * 0.78 + 0.28)

            // Opaque dark-blended fill so stacked cards never bleed muddily through each other while looking translucent.
            let bgBase = 0.045
            let bgR = bgBase + c.r * 0.23
            let bgG = bgBase + c.g * 0.23
            let bgB = bgBase + c.b * 0.23

            let titleR = min(1.0, c.r * 0.68 + 0.38)
            let titleG = min(1.0, c.g * 0.68 + 0.38)
            let titleB = min(1.0, c.b * 0.68 + 0.38)

            let subR = min(1.0, c.r * 0.65 + 0.28)
            let subG = min(1.0, c.g * 0.65 + 0.28)
            let subB = min(1.0, c.b * 0.65 + 0.28)

            return CalendarCardPalette(
                accentBar: Color(red: barR, green: barG, blue: barB),
                background: Color(red: bgR, green: bgG, blue: bgB).opacity(0.95),
                title: Color(red: titleR, green: titleG, blue: titleB),
                subtitle: Color(red: subR, green: subG, blue: subB).opacity(0.92),
                border: Color(.systemBackground)
            )
        } else {
            // Apple Calendar light mode: crisp pastel tint + deep readable same-hue text + white outer stroke.
            let bgR = 1.0 * 0.85 + c.r * 0.15
            let bgG = 1.0 * 0.85 + c.g * 0.15
            let bgB = 1.0 * 0.85 + c.b * 0.15

            let titleR = c.r * 0.56
            let titleG = c.g * 0.56
            let titleB = c.b * 0.56

            let subR = c.r * 0.64
            let subG = c.g * 0.64
            let subB = c.b * 0.64

            return CalendarCardPalette(
                accentBar: Color(red: c.r, green: c.g, blue: c.b),
                background: Color(red: bgR, green: bgG, blue: bgB).opacity(0.96),
                title: Color(red: titleR, green: titleG, blue: titleB),
                subtitle: Color(red: subR, green: subG, blue: subB).opacity(0.92),
                border: Color(.systemBackground)
            )
        }
    }

    static func anchorPalette(tone: CalendarTimeAnchorTone, scheme: ColorScheme) -> CalendarAnchorVisualPalette {
        let isDark = scheme == .dark
        let hex = tone.hexPalette(dark: isDark)
        return CalendarAnchorVisualPalette(
            line: color(hex: hex.line),
            active: color(hex: hex.active),
            text: color(hex: hex.text),
            pillBackground: color(hex: hex.pillBg).opacity(isDark ? 0.88 : 0.92),
            pillBorder: color(hex: hex.pillBorder).opacity(isDark ? 0.36 : 0.42),
            twilight: color(hex: hex.twilight).opacity(isDark ? 0.060 : 0.048),
            twilightEdge: color(hex: hex.twilightEdge).opacity(isDark ? 0.16 : 0.15)
        )
    }
}
