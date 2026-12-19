import Foundation
#if os(iOS)
import EventKit
import UIKit
#endif

struct DeviceCalendarInfo: Identifiable, Equatable, Codable {
    let id: String
    let title: String
    let sourceTitle: String
    let colorHex: String
}

struct DeviceCalendarEvent: Identifiable, Equatable, Codable {
    let id: String
    let calendarID: String
    let calendarTitle: String
    let sourceTitle: String
    let colorHex: String
    let title: String
    let start: String
    let end: String
    let allDay: Bool
    let location: String?
    let url: String?

    var timeLabel: String {
        AgendaEntry(title: title, start: start, end: end, allDay: allDay, frequency: "NONE").timeLabel
    }

    func matches(day: String) -> Bool {
        let startDay = String(start.prefix(10))
        let endDay = String(end.prefix(10))
        guard startDay.count == 10 else { return false }
        if startDay == day { return true }
        guard endDay.count == 10 else { return false }
        if allDay {
            return startDay <= day && day < endDay
        }
        return startDay <= day && day <= endDay
    }
}

enum DeviceCalendarAuthState: Equatable {
    case notDetermined
    case authorized
    case denied
    case restricted
}

#if os(iOS)
@MainActor
final class DeviceCalendarManager: ObservableObject {
    @Published private(set) var authState: DeviceCalendarAuthState = .notDetermined
    @Published private(set) var calendars: [DeviceCalendarInfo] = []
    @Published private(set) var events: [DeviceCalendarEvent] = []
    @Published private(set) var lastLoadedRange: String?

    private let store = EKEventStore()

    init() {
        refreshAuthState()
    }

    func refreshAuthState() {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess, .authorized:
            authState = .authorized
        case .denied, .writeOnly:
            authState = .denied
        case .restricted:
            authState = .restricted
        case .notDetermined:
            authState = .notDetermined
        @unknown default:
            authState = .denied
        }
    }

    /// Only called when the user explicitly toggles ON "同步本机 iPhone 日历".
    func requestAccessAndLoad(from startDate: Date, to endDate: Date) async -> Bool {
        refreshAuthState()
        if authState == .authorized {
            reloadCalendarsAndEvents(from: startDate, to: endDate)
            return true
        }
        if authState == .denied || authState == .restricted {
            return false
        }
        do {
            let granted = try await store.requestFullAccessToEvents()
            refreshAuthState()
            if granted {
                reloadCalendarsAndEvents(from: startDate, to: endDate)
                return true
            }
            return false
        } catch {
            refreshAuthState()
            return false
        }
    }

    /// Strictly read-only: only reads title, startDate, endDate, isAllDay, location, url and calendar metadata.
    /// Never reads notes (meeting body) or attendees.
    func reloadCalendarsAndEvents(from startDate: Date, to endDate: Date) {
        refreshAuthState()
        guard authState == .authorized else {
            calendars = []
            events = []
            return
        }
        let ekCalendars = store.calendars(for: .event)
        calendars = ekCalendars
            .map { cal in
                DeviceCalendarInfo(
                    id: cal.calendarIdentifier,
                    title: cal.title.trimmed.isEmpty ? "日历" : cal.title,
                    sourceTitle: cal.source?.title.trimmed.isEmpty == false ? cal.source.title : "本机日历",
                    colorHex: Self.hexString(from: cal.cgColor)
                )
            }
            .sorted { ($0.sourceTitle, $0.title) < ($1.sourceTitle, $1.title) }

        let rangeStart = WorkDate.calendar.startOfDay(for: startDate)
        let rangeEndDay = WorkDate.calendar.startOfDay(for: endDate)
        let rangeEnd = WorkDate.calendar.date(byAdding: .day, value: 1, to: rangeEndDay) ?? endDate.addingTimeInterval(86400)
        let predicate = store.predicateForEvents(withStart: rangeStart, end: rangeEnd, calendars: ekCalendars)
        let fetched = store.events(matching: predicate)

        var mapped: [DeviceCalendarEvent] = []
        mapped.reserveCapacity(fetched.count)
        for ev in fetched {
            guard let start = ev.startDate, let end = ev.endDate else { continue }
            let cal = ev.calendar
            let calID = cal?.calendarIdentifier ?? "default"
            let calTitle = cal?.title.trimmed.isEmpty == false ? cal!.title : "本机日历"
            let sourceTitle = cal?.source?.title.trimmed.isEmpty == false ? cal!.source.title : "本机日历"
            let colorHex = Self.hexString(from: cal?.cgColor)
            let startText: String
            let endText: String
            if ev.isAllDay {
                let sDay = WorkDate.calendar.startOfDay(for: start)
                let eDayRaw = WorkDate.calendar.startOfDay(for: end)
                let eDayExclusive = eDayRaw <= sDay
                    ? (WorkDate.calendar.date(byAdding: .day, value: 1, to: sDay) ?? sDay.addingTimeInterval(86400))
                    : (WorkDate.calendar.date(byAdding: .day, value: 1, to: eDayRaw) ?? eDayRaw.addingTimeInterval(86400))
                startText = WorkDate.time(sDay)
                endText = WorkDate.time(eDayExclusive)
            } else {
                startText = WorkDate.time(start)
                endText = WorkDate.time(max(end, start.addingTimeInterval(900)))
            }
            let eventTitle = ev.title?.trimmed.isEmpty == false ? ev.title!.trimmed : "无标题日程"
            let safeURL: String?
            if let url = ev.url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" {
                safeURL = url.absoluteString
            } else {
                safeURL = nil
            }
            let loc = ev.location?.trimmed.isEmpty == false ? ev.location?.trimmed : nil
            let uniqueKey = "\(calID)|\(ev.eventIdentifier ?? UUID().uuidString)|\(startText)|\(endText)"
            mapped.append(DeviceCalendarEvent(
                id: uniqueKey,
                calendarID: calID,
                calendarTitle: calTitle,
                sourceTitle: sourceTitle,
                colorHex: colorHex,
                title: eventTitle,
                start: startText,
                end: endText,
                allDay: ev.isAllDay,
                location: loc,
                url: safeURL
            ))
        }
        events = mapped
        lastLoadedRange = "\(WorkDate.day(startDate)):\(WorkDate.day(endDate))"
    }

    func clear() {
        events = []
        lastLoadedRange = nil
    }

    private static func hexString(from cgColor: CGColor?) -> String {
        guard let cgColor else { return "#0E8A78" }
        let uiColor = UIColor(cgColor: cgColor)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard uiColor.getRed(&r, green: &g, blue: &b, alpha: &a) else { return "#0E8A78" }
        return String(format: "#%02X%02X%02X", Int(round(r * 255)), Int(round(g * 255)), Int(round(b * 255)))
    }
}
#endif
