#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class TimeAnchorStubURLProtocol: URLProtocol {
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
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

@Suite(.serialized) struct CalendarTimeAnchorsTests {
    private func makeClient(handler: @escaping (URLRequest) throws -> (Int, Data)) -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        TimeAnchorStubURLProtocol.handler = handler
        config.protocolClasses = [TimeAnchorStubURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    private func envelope(_ data: String, code: Int = 0, message: String = "ok") -> Data {
        Data(#"{"code":\#(code),"message":"\#(message)","data":\#(data)}"#.utf8)
    }

    private func requestBodyData(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }

    private func jsonStringEnvelope(_ value: String) -> Data {
        let escaped = String(data: try! JSONEncoder().encode(value), encoding: .utf8)!
        return envelope(#"{"value":\#(escaped)}"#)
    }

    private func makeProfile(account: String = "acct-a", member: String = "m-1") -> AuthSession {
        AuthSession(
            accountId: account,
            member: Member(id: member, name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
    }

    private func shanghaiDate(_ iso: String) throws -> Date {
        try #require(WorkDate.date(iso))
    }

    // MARK: - 1. Schema, Defaults & Templates

    @Test func schemaDefaultsTemplatesAndMalformedFallback() throws {
        // Default disabled
        let def = CalendarTimeAnchorConfig.defaultDisabled
        #expect(def.version == 1)
        #expect(!def.enabled)
        #expect(def.respectHolidayAndWorkWeek)
        #expect(def.silenceOnLeave)
        #expect(def.anchors.isEmpty)
        #expect(def.dismissed.isEmpty)

        // Two recommended templates match exact PRD contract
        let templates = CalendarTimeAnchor.recommendedTemplates
        #expect(templates.count == 2)
        #expect(templates[0].id == "leave-home")
        #expect(templates[0].title == "最晚出门")
        #expect(templates[0].time == "09:30")
        #expect(templates[0].kind == .node)
        #expect(templates[0].tone == .indigo)
        #expect(templates[0].schedule == .workday)
        #expect(templates[0].customDays == [1, 2, 3, 4, 5])
        #expect(templates[1].id == "off-work-ddl")
        #expect(templates[1].title == "下班 DDL")
        #expect(templates[1].time == "22:00")
        #expect(templates[1].kind == .deadline)
        #expect(templates[1].tone == .amber)
        #expect(templates[1].schedule == .workday)
        #expect(templates[1].customDays == [1, 2, 3, 4, 5])

        // Round-trip JSON schema
        let cfg = CalendarTimeAnchorConfig(
            version: 1,
            enabled: true,
            respectHolidayAndWorkWeek: false,
            silenceOnLeave: true,
            anchors: templates,
            dismissed: ["off-work-ddl": "2026-12-23"]
        )
        let encoded = try cfg.encodedJSONString()
        let decoded = CalendarTimeAnchorConfig.decode(from: encoded)
        #expect(decoded == cfg)

        // Empty / malformed JSON falls back safely to defaultDisabled
        #expect(CalendarTimeAnchorConfig.decode(from: "") == .defaultDisabled)
        #expect(CalendarTimeAnchorConfig.decode(from: "{broken-json") == .defaultDisabled)
        #expect(CalendarTimeAnchorConfig.decode(from: "   ") == .defaultDisabled)
    }

    // MARK: - 2. Validation Rules, Sorting & 7-Day Dismissed Cleanup

    @Test func validationRulesSortingAndDismissedCleanup() throws {
        // Title validation
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(title: "   ", time: "09:00", kind: .node), against: []
        ) == .emptyTitle)
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(title: "一二三四五六七八九十甲乙", time: "09:00", kind: .node), against: []
        ) == nil)
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(title: "一二三四五六七八九十甲乙丙", time: "09:00", kind: .node), against: []
        ) == .titleTooLong)

        // Time validation
        #expect(CalendarTimeAnchorEngine.parseMinute(hhmm: "00:00") == 0)
        #expect(CalendarTimeAnchorEngine.parseMinute(hhmm: "23:59") == 1439)
        #expect(CalendarTimeAnchorEngine.parseMinute(hhmm: "24:00") == nil)
        #expect(CalendarTimeAnchorEngine.parseMinute(hhmm: "9:30") == nil)
        #expect(CalendarTimeAnchorEngine.parseMinute(hhmm: "12:60") == nil)
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(title: "测试", time: "25:00", kind: .node), against: []
        ) == .invalidTime)

        // Custom days validation
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(title: "自定义", time: "10:00", kind: .node, schedule: .custom, customDays: []), against: []
        ) == .emptyCustomDays)

        // Same minute overlap vs disjoint schedule allowance
        let workdayNine = CalendarTimeAnchor(id: "w1", title: "工作日出门", time: "09:30", kind: .node, schedule: .workday)
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(id: "d1", title: "每日重叠", time: "09:30", kind: .node, schedule: .daily),
            against: [workdayNine]
        ) == .timeOverlap("09:30"))
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(id: "wk1", title: "周末出门", time: "09:30", kind: .node, schedule: .custom, customDays: [6, 7]),
            against: [workdayNine]
        ) == nil)

        // Max 5 limit
        let five = [
            CalendarTimeAnchor(id: "a1", title: "A1", time: "08:00", kind: .node),
            CalendarTimeAnchor(id: "a2", title: "A2", time: "09:00", kind: .node),
            CalendarTimeAnchor(id: "a3", title: "A3", time: "12:00", kind: .node),
            CalendarTimeAnchor(id: "a4", title: "A4", time: "18:00", kind: .node),
            CalendarTimeAnchor(id: "a5", title: "A5", time: "22:00", kind: .deadline)
        ]
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(id: "a6", title: "A6", time: "23:00", kind: .deadline), against: five
        ) == .maxAnchorsExceeded)
        // Updating existing item within 5 items is allowed
        #expect(CalendarTimeAnchorEngine.validateAnchor(
            CalendarTimeAnchor(id: "a5", title: "下班", time: "22:30", kind: .deadline), against: five
        ) == nil)

        // Normalized sorts ascending by time and cleans expired (>7d) and orphan dismissed entries
        let unsorted = CalendarTimeAnchorConfig(
            enabled: true,
            anchors: [
                CalendarTimeAnchor(id: "late", title: " 晚间 ", time: "22:00", kind: .deadline, customDays: [5, 1, 9, 1]),
                CalendarTimeAnchor(id: "early", title: "晨间", time: "08:30", kind: .node)
            ],
            dismissed: [
                "late": "2026-12-16",   // exactly 7 days before 2026-12-23 -> kept
                "early": "2026-12-15",  // 8 days before -> pruned
                "ghost": "2026-12-23"   // deleted anchor id -> pruned
            ]
        )
        let norm = CalendarTimeAnchorEngine.normalized(unsorted, today: "2026-12-23")
        #expect(norm.anchors.map(\.id) == ["early", "late"])
        #expect(norm.anchors[1].title == "晚间")
        #expect(norm.anchors[1].customDays == [1, 5])
        #expect(norm.dismissed == ["late": "2026-12-16"])
    }

    // MARK: - 3. Seven-Level Exemption Priority & Shanghai Midnight Rollover

    @Test func sevenLevelExemptionPriorityAndCrossDayRollover() throws {
        let workdayNode = CalendarTimeAnchor.leaveHomeTemplate
        let workdayDDL = CalendarTimeAnchor.offWorkDDLTemplate
        let dailySleep = CalendarTimeAnchor(
            id: "daily-sleep", title: "睡觉", time: "23:30", kind: .deadline, tone: .violet, schedule: .daily
        )
        let weekendRun = CalendarTimeAnchor(
            id: "weekend-run", title: "晨跑", time: "08:00", kind: .node, tone: .mint, schedule: .custom, customDays: [6, 7]
        )
        let baseConfig = CalendarTimeAnchorConfig(
            enabled: true,
            respectHolidayAndWorkWeek: true,
            silenceOnLeave: true,
            anchors: [weekendRun, workdayNode, workdayDDL, dailySleep],
            dismissed: [:]
        )

        // Alternate work week anchored on Mon 2026-12-14 as BIG week -> Sun 2026-12-20 works;
        // week of Mon 2026-12-21 is SMALL week -> Sat 2026-12-26 & Sun 2026-12-27 rest;
        // week of Mon 2026-12-28 is BIG week -> Sun 2027-01-03 works.
        let bigSmall = AlternateWorkWeekSchedule(enabled: true, anchorWeek: "2026-12-14", anchorType: .big)

        // Priority 1: dismissed overrides even adjusted workday & daily anchors
        var dismissedCfg = baseConfig
        dismissedCfg.dismissed = ["off-work-ddl": "2026-12-20", "daily-sleep": "2026-12-20"]
        let p1 = CalendarTimeAnchorEngine.evaluateDay(
            config: dismissedCfg,
            localVisible: true,
            day: "2026-12-20", // Big-week Sunday
            now: try shanghaiDate("2026-12-20T10:00"),
            context: CalendarExemptionContext(
                holidayTypesByDay: ["2026-12-20": .adjustedWorkday],
                alternateWorkWeek: bigSmall
            )
        )
        #expect(p1.activeItems.map(\.id) == ["weekend-run", "leave-home"])
        #expect(p1.dismissedTodayIDs == ["off-work-ddl", "daily-sleep"])

        // Priority 2: Moka leave silences workday anchors ONLY (daily/custom remain visible)
        let p2 = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig,
            localVisible: true,
            day: "2026-12-23", // Wednesday
            now: try shanghaiDate("2026-12-23T14:00"),
            context: CalendarExemptionContext(leaveDays: ["2026-12-23"])
        )
        #expect(p2.activeItems.map(\.id) == ["daily-sleep"])
        // Turning off silenceOnLeave brings workday anchors back
        var noLeaveSilence = baseConfig
        noLeaveSilence.silenceOnLeave = false
        let p2Off = CalendarTimeAnchorEngine.evaluateDay(
            config: noLeaveSilence,
            localVisible: true,
            day: "2026-12-23",
            now: try shanghaiDate("2026-12-23T14:00"),
            context: CalendarExemptionContext(leaveDays: ["2026-12-23"])
        )
        #expect(p2Off.activeItems.map(\.id) == ["leave-home", "off-work-ddl", "daily-sleep"])

        // Priority 3: Statutory holiday DAY_OFF hides workday anchors; ADJUSTED_WORKDAY forces them on even on small-week Saturday
        let p3Off = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig,
            localVisible: true,
            day: "2026-12-23",
            now: try shanghaiDate("2026-12-23T10:00"),
            context: CalendarExemptionContext(holidayTypesByDay: ["2026-12-23": .dayOff], alternateWorkWeek: bigSmall)
        )
        #expect(p3Off.activeItems.map(\.id) == ["daily-sleep"])

        let p3Adj = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig,
            localVisible: true,
            day: "2026-12-26", // Small-week Saturday, forced adjusted workday
            now: try shanghaiDate("2026-12-26T10:00"),
            context: CalendarExemptionContext(holidayTypesByDay: ["2026-12-26": .adjustedWorkday], alternateWorkWeek: bigSmall)
        )
        #expect(p3Adj.activeItems.map(\.id) == ["weekend-run", "leave-home", "off-work-ddl", "daily-sleep"])

        // Priority 4: Big-week Sunday works; big-week Saturday & small-week Sunday rest
        let p4BigSun = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig, localVisible: true, day: "2027-01-03",
            now: try shanghaiDate("2027-01-03T10:00"),
            context: CalendarExemptionContext(alternateWorkWeek: bigSmall)
        )
        #expect(p4BigSun.activeItems.map(\.id) == ["weekend-run", "leave-home", "off-work-ddl", "daily-sleep"])

        let p4SmallSun = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig, localVisible: true, day: "2026-12-27",
            now: try shanghaiDate("2026-12-27T10:00"),
            context: CalendarExemptionContext(alternateWorkWeek: bigSmall)
        )
        #expect(p4SmallSun.activeItems.map(\.id) == ["weekend-run", "daily-sleep"])

        let p4BigSat = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig, localVisible: true, day: "2027-01-02",
            now: try shanghaiDate("2027-01-02T10:00"),
            context: CalendarExemptionContext(alternateWorkWeek: bigSmall)
        )
        #expect(p4BigSat.activeItems.map(\.id) == ["weekend-run", "daily-sleep"])

        // Priority 5: Ordinary weekend without alternate work week
        let p5Sat = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig, localVisible: true, day: "2026-12-26",
            now: try shanghaiDate("2026-12-26T10:00")
        )
        #expect(p5Sat.activeItems.map(\.id) == ["weekend-run", "daily-sleep"])

        // Priority 6 & 7: Asia/Shanghai midnight rollover resets overtime & applies next day's rules
        let beforeMidnight = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig, localVisible: true, day: "2026-12-23",
            now: try shanghaiDate("2026-12-23T23:59")
        )
        #expect(beforeMidnight.isToday)
        #expect(beforeMidnight.activeItems.first { $0.id == "off-work-ddl" }?.phase == .overtime(minutesOver: 119))

        let afterMidnight = CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig, localVisible: true, day: "2026-12-24",
            now: try shanghaiDate("2026-12-24T00:00")
        )
        #expect(afterMidnight.isToday)
        #expect(afterMidnight.activeItems.first { $0.id == "off-work-ddl" }?.phase == .calm)

        // Strict boundary suppression: disabled / local hidden / viewing other member
        #expect(CalendarTimeAnchorEngine.evaluateDay(
            config: CalendarTimeAnchorConfig(enabled: false, anchors: [workdayDDL]),
            localVisible: true, day: "2026-12-23", now: try shanghaiDate("2026-12-23T21:42")
        ).activeItems.isEmpty)
        #expect(CalendarTimeAnchorEngine.evaluateDay(
            config: baseConfig, localVisible: false, day: "2026-12-23", now: try shanghaiDate("2026-12-23T21:42")
        ).activeItems.isEmpty)
        let otherMember = CalendarTimeAnchorEngine.evaluateDay(
            config: dismissedCfg, localVisible: true, day: "2026-12-20",
            now: try shanghaiDate("2026-12-20T10:00"), isViewingOtherMember: true
        )
        #expect(otherMember.activeItems.isEmpty)
        #expect(otherMember.dismissedTodayIDs.isEmpty)
    }

    // MARK: - 4. Four-Phase State Machine & Earliest Single-Layer Twilight

    @Test func fourPhaseStateMachineAndSingleLayerTwilight() throws {
        let node = CalendarTimeAnchor.leaveHomeTemplate // 09:30
        let ddl = CalendarTimeAnchor.offWorkDDLTemplate // 22:00
        let lateDDL = CalendarTimeAnchor(id: "late-ddl", title: "停工", time: "23:15", kind: .deadline, tone: .violet)

        // Non-today always staticReference
        #expect(CalendarTimeAnchorEngine.evaluatePhase(anchor: ddl, nowMinute: 22 * 60 + 5, isToday: false) == .staticReference)

        // Node phases
        #expect(CalendarTimeAnchorEngine.evaluatePhase(anchor: node, nowMinute: 8 * 60 + 59, isToday: true) == .calm)
        let nodeApp = CalendarTimeAnchorEngine.evaluatePhase(anchor: node, nowMinute: 9 * 60, isToday: true)
        #expect(nodeApp == .approaching(minutesLeft: 30))
        #expect(nodeApp.suffix(for: node) == "· 30m")
        let nodeArr = CalendarTimeAnchorEngine.evaluatePhase(anchor: node, nowMinute: 9 * 60 + 15 + 30, isToday: true)
        #expect(nodeArr == .arrived)
        #expect(nodeArr.isSolid && nodeArr.lineWidth == 1.5)
        #expect(nodeArr.suffix(for: node) == "· 该出发了")
        let otherNode = CalendarTimeAnchor(id: "other-node", title: "午休结束", time: "13:30", kind: .node)
        #expect(nodeArr.suffix(for: otherNode) == "· 已到点")
        let nodePassed = CalendarTimeAnchorEngine.evaluatePhase(anchor: node, nowMinute: 9 * 60 + 46, isToday: true)
        #expect(nodePassed == .passedNode)
        #expect(nodePassed.lineOpacity < 0.35 && nodePassed.suffix(for: node) == nil)

        // Deadline phases
        let ddlApp = CalendarTimeAnchorEngine.evaluatePhase(anchor: ddl, nowMinute: 21 * 60 + 59, isToday: true)
        #expect(ddlApp == .approaching(minutesLeft: 1))
        #expect(ddlApp.suffix(for: ddl) == "· 1m")
        let ddlArr = CalendarTimeAnchorEngine.evaluatePhase(anchor: ddl, nowMinute: 22 * 60, isToday: true)
        #expect(ddlArr == .arrived && ddlArr.isSolid && ddlArr.lineWidth == 1.5)
        #expect(ddlArr.suffix(for: ddl) == "· 已到达")
        let ddlOver24 = CalendarTimeAnchorEngine.evaluatePhase(anchor: ddl, nowMinute: 22 * 60 + 24, isToday: true)
        #expect(ddlOver24 == .overtime(minutesOver: 24))
        #expect(ddlOver24.suffix(for: ddl) == "· +24m")
        let ddlOver2h = CalendarTimeAnchorEngine.evaluatePhase(anchor: ddl, nowMinute: 24 * 60, isToday: true)
        #expect(ddlOver2h == .overtime(minutesOver: 120))
        #expect(ddlOver2h.suffix(for: ddl) == "· +2h")

        // Multiple deadlines yield strictly ONE earliest twilight zone
        let multiCfg = CalendarTimeAnchorConfig(enabled: true, anchors: [node, lateDDL, ddl])
        let evalMulti = CalendarTimeAnchorEngine.evaluateDay(
            config: multiCfg, localVisible: true, day: "2026-12-23", now: try shanghaiDate("2026-12-23T22:02")
        )
        #expect(evalMulti.earliestDeadlineMinute == 22 * 60)
        #expect(evalMulti.activeItems.filter(\.isEarliestDeadline).map(\.id) == ["off-work-ddl"])

        // Dismissing earliest deadline falls back twilight zone to the next active deadline
        var dismissedFirst = multiCfg
        dismissedFirst.dismissed = ["off-work-ddl": "2026-12-23"]
        let evalFallback = CalendarTimeAnchorEngine.evaluateDay(
            config: dismissedFirst, localVisible: true, day: "2026-12-23", now: try shanghaiDate("2026-12-23T22:02")
        )
        #expect(evalFallback.earliestDeadlineMinute == 23 * 60 + 15)
        #expect(evalFallback.earliestDeadlineTone == .violet)
    }

    // MARK: - 5. Layout Avoidance (±12m now-line, <25m stagger, bottom edge)

    @Test func layoutAvoidanceNowLineAndCloseNeighbors() throws {
        let a = RenderedCalendarTimeAnchor(anchor: CalendarTimeAnchor(id: "a", title: "下班", time: "22:00", kind: .deadline),
                                           minuteOfDay: 22 * 60, phase: .arrived, isEarliestDeadline: true)
        let b = RenderedCalendarTimeAnchor(anchor: CalendarTimeAnchor(id: "b", title: "停工", time: "22:15", kind: .deadline),
                                           minuteOfDay: 22 * 60 + 15, phase: .approaching(minutesLeft: 13), isEarliestDeadline: false)

        // ±12m triggers avoidance & <25m triggers stagger
        let crowded = CalendarTimeAnchorLayout.compute(items: [a, b], hourHeight: 64, isToday: true, nowMinute: 22 * 60 + 2)
        let pA = try #require(crowded["a"])
        let pB = try #require(crowded["b"])
        let nowY = (Double(22 * 60 + 2) / 60.0) * 64.0
        #expect(pA.avoidedNowLine && pA.trailingOffset >= 10)
        #expect(abs(pA.pillCenterY - nowY) >= 15.9)
        #expect(pB.staggeredFromNeighbor)
        #expect(pB.pillCenterY - pA.pillCenterY >= 25.9)

        // 13 min away does NOT trigger now-line avoidance
        let clear = CalendarTimeAnchorLayout.compute(items: [a], hourHeight: 64, isToday: true, nowMinute: 22 * 60 + 13)
        #expect(try #require(clear["a"]).avoidedNowLine == false)

        // Bottom edge push-back keeps separation & stays within [12, 24*64 - 12]
        let z1 = RenderedCalendarTimeAnchor(anchor: CalendarTimeAnchor(id: "z1", title: "A", time: "23:45", kind: .node),
                                            minuteOfDay: 23 * 60 + 45, phase: .calm, isEarliestDeadline: false)
        let z2 = RenderedCalendarTimeAnchor(anchor: CalendarTimeAnchor(id: "z2", title: "B", time: "23:58", kind: .deadline),
                                            minuteOfDay: 23 * 60 + 58, phase: .calm, isEarliestDeadline: true)
        let edge = CalendarTimeAnchorLayout.compute(items: [z1, z2], hourHeight: 64, isToday: false, nowMinute: 0)
        let pz1 = try #require(edge["z1"])
        let pz2 = try #require(edge["z2"])
        #expect(pz2.pillCenterY <= 24.0 * 64.0 - 12.0 + 0.01)
        #expect(pz2.pillCenterY - pz1.pillCenterY >= 25.9)
    }

    // MARK: - 6. Day List Merge & WCAG Contrast

    @Test func dayListMergeOrderAndWCAGContrastRatios() {
        let ev1 = AgendaTimedEntry(
            id: "e1", title: "晨会", startMinute: 9 * 60 + 30, endMinute: 10 * 60,
            timeRangeLabel: "09:30 – 10:00", location: nil, sourceLabel: "我的日程",
            colorHex: "#0EA5E9", isReadOnly: false, isPendingSync: false, isDone: false,
            kind: .personal(AgendaItem(
                id: "p1", revision: 1, part: 0, occurrence: "2026-12-23",
                entry: AgendaEntry(title: "晨会", start: "2026-12-23T09:30", end: "2026-12-23T10:00", allDay: false, frequency: "NONE")
            ), pendingSync: false)
        )
        let anchor = RenderedCalendarTimeAnchor(
            anchor: CalendarTimeAnchor.leaveHomeTemplate,
            minuteOfDay: 9 * 60 + 30, phase: .calm, isEarliestDeadline: false
        )
        let merged = CalendarDayListEngine.merge(timedItems: [ev1], anchors: [anchor])
        #expect(merged.map(\.id) == ["anchor-row:leave-home", "timed-row:e1"])

        let ev2 = AgendaTimedEntry(
            id: "e2", title: "设计评审", startMinute: 14 * 60, endMinute: 15 * 60,
            timeRangeLabel: "14:00 – 15:00", location: nil, sourceLabel: "我的日程",
            colorHex: "#0EA5E9", isReadOnly: false, isPendingSync: false, isDone: false,
            kind: .personal(AgendaItem(
                id: "p2", revision: 1, part: 0, occurrence: "2026-12-23",
                entry: AgendaEntry(title: "设计评审", start: "2026-12-23T14:00", end: "2026-12-23T15:00", allDay: false, frequency: "NONE")
            ), pendingSync: false)
        )
        let ddlAnchor = RenderedCalendarTimeAnchor(
            anchor: CalendarTimeAnchor.offWorkDDLTemplate,
            minuteOfDay: 22 * 60, phase: .approaching(minutesLeft: 10), isEarliestDeadline: true
        )
        let segments = CalendarDayListEngine.segments(timedItems: [ev1, ev2], anchors: [anchor, ddlAnchor])
        #expect(segments.map(\.id) == ["anchor-seg:leave-home", "events-seg:e1", "anchor-seg:off-work-ddl"])
        if case .events(_, let items) = segments[1] {
            #expect(items.map(\.id) == ["e1", "e2"])
        } else {
            Issue.record("Expected grouped events segment between anchors")
        }

        // Verify all 4 tones in both Light and Dark modes meet WCAG AA (>= 4.5:1)
        for tone in CalendarTimeAnchorTone.allCases {
            let light = tone.hexPalette(dark: false)
            let dark = tone.hexPalette(dark: true)
            #expect(CalendarTimeAnchorTone.wcagContrastRatio(foregroundHex: light.text, backgroundHex: light.pillBg) >= 4.5)
            #expect(CalendarTimeAnchorTone.wcagContrastRatio(foregroundHex: light.text, backgroundHex: "#FFFFFF") >= 4.5)
            #expect(CalendarTimeAnchorTone.wcagContrastRatio(foregroundHex: dark.text, backgroundHex: dark.pillBg) >= 4.5)
            #expect(CalendarTimeAnchorTone.wcagContrastRatio(foregroundHex: dark.text, backgroundHex: "#191919") >= 4.5)
        }
    }

    // MARK: - 7. Store CAS 409 / Offline Read-Only / 404 Smooth Fallback / Account Switch

    @MainActor @Test func storeCASSaveConflictOffline404AndAccountSwitch() async throws {
        let root = URL.temporaryDirectory.appending(path: "wao-anchors-" + String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }

        var remoteRaw = ""
        var force409Once = false
        var lastPutExpected: String?

        let api = makeClient { req in
            switch (req.httpMethod, req.url?.path) {
            case ("GET", "/api/preferences/calendar-time-anchors-v1"):
                return (200, self.jsonStringEnvelope(remoteRaw))
            case ("PUT", "/api/preferences/calendar-time-anchors-v1"):
                let body = self.requestBodyData(req)
                let obj = (try? JSONSerialization.jsonObject(with: body) as? [String: String]) ?? [:]
                let value = obj["value"] ?? ""
                let expected = obj["expected"] ?? ""
                lastPutExpected = expected
                if force409Once || expected != remoteRaw {
                    force409Once = false
                    return (409, self.envelope("null", code: 40900, message: "账号配置已被其他窗口修改，请保留草稿并重新读取"))
                }
                remoteRaw = value
                return (200, self.envelope("null"))
            default:
                return (404, self.envelope("null", code: 40400, message: "接口不存在"))
            }
        }

        let network = NetworkMonitor(initialOnline: true)
        let draftsA = DraftStore(profile: makeProfile(account: "a", member: "m1"), root: root)
        let store = CalendarTimeAnchorStore(api: api, drafts: draftsA, network: network)

        // Initial load (empty -> default disabled)
        await store.load()
        #expect(!store.config.enabled)
        #expect(store.loadError == nil)

        // Apply recommended templates (CAS expected == "")
        await store.applyRecommendedTemplates(today: "2026-12-23")
        #expect(lastPutExpected == "")
        #expect(store.config.enabled)
        #expect(store.config.anchors.count == 2)
        #expect(!store.hasUnsyncedDraft)
        let savedRemoteV1 = remoteRaw

        // Simulate remote edit on another device -> local save hits 409 conflict
        var otherDevice = CalendarTimeAnchorConfig.decode(from: savedRemoteV1)
        otherDevice.anchors[0].title = "远程出门"
        remoteRaw = try otherDevice.encodedJSONString()
        force409Once = true

        await store.dismissToday(anchorID: "off-work-ddl", today: "2026-12-23")
        let conflict = try #require(store.conflict)
        #expect(conflict.localDraft.dismissed["off-work-ddl"] == "2026-12-23")
        #expect(conflict.remoteConfig.anchors[0].title == "远程出门")
        #expect(store.hasUnsyncedDraft)

        // Choose keep local -> rebases expected to remoteRaw and succeeds
        await store.resolveConflictKeepLocal(today: "2026-12-23")
        #expect(store.conflict == nil)
        #expect(!store.hasUnsyncedDraft)
        #expect(CalendarTimeAnchorConfig.decode(from: remoteRaw).dismissed["off-work-ddl"] == "2026-12-23")

        // Offline load degrades to read-only cached snapshot without overwriting remote
        let snapshotBeforeOffline = remoteRaw
        let offlineNet = NetworkMonitor(initialOnline: false)
        let offlineStore = CalendarTimeAnchorStore(api: api, drafts: draftsA, network: offlineNet)
        await offlineStore.load()
        #expect(offlineStore.isReadOnlyDegraded)
        #expect(offlineStore.config.anchors.count == 2)
        #expect(remoteRaw == snapshotBeforeOffline)

        // Account switch clears previous in-memory state cleanly
        let draftsB = DraftStore(profile: makeProfile(account: "b", member: "m2"), root: root)
        store.resetForAccountSwitch(api: api, drafts: draftsB, network: network)
        #expect(!store.config.enabled)
        #expect(store.config.anchors.isEmpty)
        #expect(store.conflict == nil)
        #expect(store.loadError == nil)

        // 404 server unsupported degrades smoothly without error text
        let api404 = makeClient { _ in
            (404, self.envelope("null", code: 40400, message: "接口不存在或功能已下线"))
        }
        let store404 = CalendarTimeAnchorStore(api: api404, drafts: draftsB, network: network)
        await store404.load()
        #expect(store404.serverUnsupported)
        #expect(store404.loadError == nil)
        #expect(store404.saveError == nil)
        await store404.applyRecommendedTemplates(today: "2026-12-23")
        #expect(store404.config.enabled)
        #expect(store404.saveError == nil)
    }
}
#endif
