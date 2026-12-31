#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class CalendarStubURLProtocol: URLProtocol {
    static var handler: ((URLRequest) throws -> (Int, Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        do {
            guard let handler = Self.handler else {
                client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
                return
            }
            let (status, data) = try handler(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
                                           headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

@Suite(.serialized) struct CalendarRedesignTests {
    private func makeClient(handler: @escaping (URLRequest) throws -> (Int, Data)) -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        CalendarStubURLProtocol.handler = handler
        config.protocolClasses = [CalendarStubURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    private func envelope(_ data: String, code: Int = 0, message: String = "ok") -> Data {
        Data(#"{"code":\#(code),"message":"\#(message)","data":\#(data)}"#.utf8)
    }

    private var demoProfile: AuthSession {
        AuthSession(
            accountId: "cal-test",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
    }

    // MARK: - 1. Chinese Lunar & Date Grids

    @Test func chineseLunarFormattingMatchesAppleCalendarReference() throws {
        let dec19 = try #require(WorkDate.date("2026-12-19"))
        let info19 = ChineseLunar.info(for: dec19)
        #expect(info19.ganZhiYear == "丙午年")
        #expect(info19.monthName == "冬月")
        #expect(info19.dayName == "十一")
        #expect(info19.shortDayLabel == "十一")
        #expect(info19.fullLabel == "丙午年冬月十一")

        let ym = ChineseLunar.chineseYearMonth(for: dec19)
        #expect(ym.year == "2026年")
        #expect(ym.month == "12月")

        // Sunday of that week (2026-12-13) is 初五, matching Apple Calendar screenshot.
        let dec13 = try #require(WorkDate.date("2026-12-13"))
        #expect(ChineseLunar.info(for: dec13).shortDayLabel == "初五")

        // Lunar first day displays month name as shortDayLabel (Apple Calendar convention).
        let dec09 = try #require(WorkDate.date("2026-12-09"))
        let info09 = ChineseLunar.info(for: dec09)
        #expect(info09.dayName == "初一")
        #expect(info09.shortDayLabel == "冬月")

        // Leap month in 2025: 2025-07-25 is 乙巳年闰六月初一.
        let leapDay = try #require(WorkDate.date("2025-07-25"))
        let leapInfo = ChineseLunar.info(for: leapDay)
        #expect(leapInfo.isLeapMonth)
        #expect(leapInfo.ganZhiYear == "乙巳年")
        #expect(leapInfo.monthName == "闰六月")
        #expect(leapInfo.shortDayLabel == "闰六月")
        #expect(leapInfo.fullLabel == "乙巳年闰六月初一")

        // Week strip is Sunday through Saturday.
        let week = ChineseLunar.weekDays(containing: dec19)
        #expect(week.count == 7)
        #expect(WorkDate.day(week[0]) == "2026-12-13")
        #expect(WorkDate.day(week[6]) == "2026-12-19")
        #expect(week.map { ChineseLunar.weekdayShortLabel(for: $0) } == ["日", "一", "二", "三", "四", "五", "六"])

        // Month grid is Sunday-aligned and covers Dec 1 and Dec 31.
        let grid = ChineseLunar.monthGridDays(containing: dec19)
        #expect(grid.count == 35 || grid.count == 42)
        #expect(ChineseLunar.weekdayShortLabel(for: grid[0]) == "日")
        let gridKeys = Set(grid.map { WorkDate.day($0) })
        #expect(gridKeys.contains("2026-12-01"))
        #expect(gridKeys.contains("2026-12-31"))
    }

    // MARK: - 2. Apple Calendar Overlap & Cascade Layout

    @Test func timelineLayoutSplitsNearStartsAndCascadesStaggeredOverlaps() throws {
        // Near-start events (< 15 min) split cleanly side-by-side.
        let concurrent = TimelineLayout.compute([
            .init(id: "a", startMinute: 9 * 60, endMinute: 10 * 60),
            .init(id: "b", startMinute: 9 * 60 + 10, endMinute: 10 * 60 + 30)
        ])
        let pA = try #require(concurrent["a"])
        let pB = try #require(concurrent["b"])
        #expect(pA.colCount == 2 && pB.colCount == 2)
        #expect(pA.col != pB.col)
        #expect(pA.stackDepth == 0 && pB.stackDepth == 0)

        // Screenshot 1 layout: 11:00 & 11:15 start side-by-side, later overlapping events cascade inside columns.
        let screenshotCases = TimelineLayout.compute([
            .init(id: "r1", startMinute: 11 * 60, endMinute: 17 * 60 + 30),
            .init(id: "l1", startMinute: 11 * 60 + 15, endMinute: 19 * 60 + 15),
            .init(id: "l2", startMinute: 12 * 60, endMinute: 15 * 60 + 30),
            .init(id: "r2", startMinute: 13 * 60, endMinute: 13 * 60 + 15),
            .init(id: "r3", startMinute: 14 * 60, endMinute: 20 * 60),
            .init(id: "l3", startMinute: 15 * 60, endMinute: 21 * 60)
        ])
        let r1 = try #require(screenshotCases["r1"])
        let l1 = try #require(screenshotCases["l1"])
        let l2 = try #require(screenshotCases["l2"])
        let l3 = try #require(screenshotCases["l3"])
        #expect(r1.colCount == 2 && l1.colCount == 2)
        #expect(r1.col != l1.col)
        #expect(l2.stackDepth == 1)
        #expect(l3.stackDepth >= 1)
        #expect(l2.zIndex > l1.zIndex)

        // Frame geometry honors indent & stays within container bounds even on deep stacks.
        let deepInputs = (0..<6).map { i in
            TimelineLayout.Input(id: "e\(i)", startMinute: (8 + i) * 60, endMinute: 18 * 60)
        }
        let deep = TimelineLayout.compute(deepInputs)
        let f0 = try #require(deep["e0"]?.frame(in: 300, hourHeight: 64))
        let f1 = try #require(deep["e1"]?.frame(in: 300, hourHeight: 64))
        let f5 = try #require(deep["e5"]?.frame(in: 300, hourHeight: 64))
        #expect(f1.x > f0.x)
        #expect(f5.x <= f0.x + 32.01) // maxIndent protection
        #expect(f5.x + f5.width <= 300.01)
        #expect(f5.width >= 100)
        #expect(try #require(deep["e5"]?.zIndex) > (try #require(deep["e0"]?.zIndex)))

        // Cluster mode: single long background event + two concurrent sub-events.
        let cluster = TimelineLayout.compute([
            .init(id: "bg", startMinute: 9 * 60, endMinute: 17 * 60),
            .init(id: "sub1", startMinute: 11 * 60, endMinute: 12 * 60),
            .init(id: "sub2", startMinute: 11 * 60 + 5, endMinute: 12 * 60 + 30)
        ])
        let bg = try #require(cluster["bg"])
        let sub1 = try #require(cluster["sub1"])
        let sub2 = try #require(cluster["sub2"])
        #expect(bg.stackDepth == 0 && bg.colCount == 1)
        #expect(sub1.indentMode == .cluster && sub2.indentMode == .cluster)
        #expect(sub1.stackDepth == 1 && sub2.stackDepth == 1)
        #expect(sub1.col != sub2.col)
        let sub1Frame = sub1.frame(in: 300, hourHeight: 64)
        let sub2Frame = sub2.frame(in: 300, hourHeight: 64)
        #expect(sub1Frame.x > 0)
        #expect(sub2Frame.x >= sub1Frame.x + sub1Frame.width)
    }

    // MARK: - 3. All-Day Collapsing & Completed Task Hiding

    @Test func allDayCollapseAndCompletedTaskFiltering() throws {
        let two = AllDayCollapse.partition([1, 2], expanded: false, limit: 2)
        #expect(two.visible == [1, 2] && two.hiddenCount == 0 && !two.canToggle)

        let fiveCollapsed = AllDayCollapse.partition([1, 2, 3, 4, 5], expanded: false, limit: 2)
        #expect(fiveCollapsed.visible == [1, 2] && fiveCollapsed.hiddenCount == 3 && fiveCollapsed.canToggle)

        let fiveExpanded = AllDayCollapse.partition([1, 2, 3, 4, 5], expanded: true, limit: 2)
        #expect(fiveExpanded.visible == [1, 2, 3, 4, 5] && fiveExpanded.hiddenCount == 0 && fiveExpanded.canToggle)

        let todos = [
            PhoneTodo(id: "done1", title: "已完成任务", status: "已完成", owner: "demo", project: "",
                      due: "2026-12-19", start: nil, startAt: nil, endAt: nil, desc: nil,
                      completedAt: "2026-12-19T10:00", workItemType: "task", editVersion: "v1"),
            PhoneTodo(id: "open1", title: "待完成截止", status: "待办", owner: "demo", project: "",
                      due: "2026-12-19", start: nil, startAt: nil, endAt: nil, desc: nil,
                      completedAt: nil, workItemType: "task", editVersion: "v1"),
            PhoneTodo(id: "timed1", title: "定时执行任务", status: "进行中", owner: "demo", project: "",
                      due: "2026-12-19", start: "2026-12-19", startAt: "2026-12-19T14:00", endAt: "2026-12-19T15:30",
                      desc: nil, completedAt: nil, workItemType: "task", editVersion: "v1")
        ]

        // Default filters hide all-day section (including untimed todos & holidays) and keep timed items visible.
        var filters = AgendaFilterPreferences()
        #expect(!filters.showAllDaySection)
        let snapDefault = AgendaDayAggregator.build(
            day: "2026-12-19",
            personalItems: [],
            todos: todos,
            externalFeeds: [],
            deviceEvents: [],
            filters: filters
        )
        #expect(snapDefault.allDayItems.isEmpty)
        #expect(snapDefault.timedItems.map(\.title) == ["定时执行任务"])
        #expect(snapDefault.timedItems.first?.startMinute == 14 * 60)
        #expect(snapDefault.timedItems.first?.endMinute == 15 * 60 + 30)

        // Enabling showAllDaySection reveals untimed open tasks in all-day while still hiding completed tasks.
        filters.showAllDaySection = true
        let snapAllDay = AgendaDayAggregator.build(
            day: "2026-12-19",
            personalItems: [],
            todos: todos,
            externalFeeds: [],
            deviceEvents: [],
            filters: filters
        )
        #expect(snapAllDay.allDayItems.map(\.title) == ["待完成截止"])
        #expect(snapAllDay.timedItems.map(\.title) == ["定时执行任务"])

        // Enabling showCompletedTasks reveals completed tasks at the bottom of all-day section.
        filters.showCompletedTasks = true
        let snapWithDone = AgendaDayAggregator.build(
            day: "2026-12-19",
            personalItems: [],
            todos: todos,
            externalFeeds: [],
            deviceEvents: [],
            filters: filters
        )
        #expect(snapWithDone.allDayItems.map(\.title) == ["待完成截止", "已完成任务"])

        // Activity dots respect showCompletedTasks and showAllDaySection.
        var allDayFilters = AgendaFilterPreferences()
        allDayFilters.showAllDaySection = true
        let activeDefault = AgendaDayAggregator.daysWithActivity(
            days: ["2026-12-19", "2026-12-20"],
            personalByDay: [:],
            todos: [todos[0]],
            externalFeeds: [],
            deviceEvents: [],
            filters: allDayFilters
        )
        #expect(activeDefault.isEmpty)
    }

    // MARK: - 4. Multi-Source Feeds, Account Grouping & 404 Silent Degradation

    @Test func multiSourceFeedsDecodeGroupingAndPrivacyMask() async throws {
        let payload = """
        [
          {
            "id": "f1", "provider": "MAC_EVENTKIT", "sourceType": "MAC_EVENTKIT",
            "name": "中国节假日", "color": "#999999", "accountName": "alice@example.com",
            "enabled": true, "sortOrder": 0, "hideTitle": false,
            "events": [
              {"key": "h1", "title": "冬至", "start": "2026-12-21T00:00:00", "end": "2026-12-22T00:00:00", "allDay": true}
            ]
          },
          {
            "id": "f2", "provider": "MAC_EVENTKIT", "sourceType": "MAC_EVENTKIT",
            "name": "工作日历", "color": "#6957E6", "accountName": "alice@example.com",
            "enabled": true, "sortOrder": 1, "hideTitle": true,
            "events": [
              {"key": "m1", "title": "机密评审", "start": "2026-12-19T10:00:00", "end": "2026-12-19T11:00:00", "allDay": false, "location": "301室", "url": "https://meet.example/1", "busy": "BUSY"}
            ]
          },
          {
            "id": "f3", "provider": "FEISHU", "sourceType": "ICS_URL",
            "name": "飞书日程", "color": "#3370FF", "accountName": "Lark Enterprise",
            "enabled": true, "sortOrder": 2, "hideTitle": false,
            "events": []
          }
        ]
        """
        let api = makeClient { req in
            if req.url?.path == "/api/calendar/agenda/feeds" {
                return (200, self.envelope(payload))
            }
            return (404, self.envelope("null", code: 40400, message: "接口不存在或功能已下线"))
        }

        let feeds = try await api.agendaFeeds(from: "2026-12-13", to: "2026-12-19")
        #expect(feeds.count == 3)

        // hideTitle masks title, location, and URL.
        let maskedFeed = try #require(feeds.first { $0.id == "f2" })
        let maskedEvent = try #require(maskedFeed.events.first)
        #expect(maskedFeed.displayTitle(for: maskedEvent) == "忙碌")
        #expect(maskedFeed.displayLocation(for: maskedEvent) == nil)
        #expect(maskedFeed.displayURL(for: maskedEvent) == nil)

        // Account grouping aggregates by email & normalizes Lark/Feishu to "飞书", preferring primary color over holiday color.
        let groups = ExternalFeedAccountGroup.group(feeds)
        #expect(groups.count == 2)
        #expect(groups[0].label == "alice@example.com")
        #expect(groups[0].colorHex == "#6957E6")
        #expect(groups[0].feedIDs == ["f1", "f2"])
        #expect(groups[1].label == "飞书")
        #expect(groups[1].feedIDs == ["f3"])
    }

    @MainActor @Test func legacyFallbackAndSilent404Degradation() async throws {
        // Case A: /feeds returns 404, legacy /feeds/FEISHU works.
        let fallbackAPI = makeClient { req in
            switch req.url?.path {
            case "/api/calendar/agenda/feeds":
                return (404, self.envelope("null", code: 40400, message: "接口不存在或功能已下线"))
            case "/api/calendar/agenda/feeds/FEISHU":
                return (200, self.envelope(#"{"events":[{"key":"e1","title":"周会","start":"2026-12-19T14:00:00","end":"2026-12-19T15:00:00","allDay":false}]}"#))
            case "/api/calendar/agenda/feeds/WECOM", "/api/calendar/agenda/feeds/MICROSOFT":
                return (200, self.envelope("null"))
            default:
                return (404, self.envelope("null", code: 40400, message: "接口不存在或功能已下线"))
            }
        }
        let legacyFeeds = try await fallbackAPI.agendaFeeds(from: "2026-12-19", to: "2026-12-19")
        #expect(legacyFeeds.count == 1)
        #expect(legacyFeeds[0].provider == "FEISHU")
        #expect(legacyFeeds[0].events.first?.title == "周会")

        // Case B: Older production server returns 40400 "接口不存在或功能已下线" on ALL calendar endpoints.
        // Workspace degrades silently without throwing errors and preserves cached/offline items.
        let root = URL.temporaryDirectory.appending(path: "wao-cal-404-" + String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let all404API = makeClient { _ in
            (404, self.envelope("null", code: 40400, message: "接口不存在或功能已下线"))
        }
        let space = Workspace(profile: demoProfile, api: all404API, root: root, network: NetworkMonitor(initialOnline: true))
        let cachedItem = AgendaItem(
            id: "local1", revision: 1, part: 0, occurrence: "2026-12-19",
            entry: AgendaEntry(title: "缓存日程", start: "2026-12-19T09:00", end: "2026-12-19T10:00",
                               allDay: false, frequency: "NONE")
        )
        space.storeAgenda([cachedItem], for: "2026-12-19")

        let agendaErr = await space.refreshAgendaRange(days: ["2026-12-19"])
        let feedsErr = await space.refreshExternalFeeds(from: "2026-12-19", to: "2026-12-19")
        #expect(agendaErr == nil)
        #expect(feedsErr == nil)
        #expect(space.cachedAgenda("2026-12-19")?.first?.entry.title == "缓存日程")
        #expect(space.cachedExternalFeeds(from: "2026-12-19", to: "2026-12-19").isEmpty)
    }
}
#endif
