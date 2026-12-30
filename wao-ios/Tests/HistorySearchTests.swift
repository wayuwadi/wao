#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct HistorySearchTests {
    private func row(_ seq: Int, _ text: String = "", sender: String = "a", day: String = "2026-12-02") -> Message {
        Message(seq: seq, senderId: sender, author: sender, body: text, createdAt: day + "T13:00:00",
                recalled: false, revision: 1)
    }

    @Test func visibleMessagesAndAllAttachments() throws {
        var mixed = row(4, String(repeating: "旧内容", count: 90))
        mixed.fileName = "first.jpg"
        mixed.mediaType = "image/jpeg"
        var link = row(5, "链接", sender: "b")
        link.richBody = #"<a href="https://example.test">链接</a>"#
        var recalled = row(6, "已撤回")
        recalled.recalled = true
        let page = MessagePage(reactions: nil, messages: [row(1), row(2, "HTTPS://example.test"),
            row(3, day: "2026-12-01"), mixed, link, recalled],
            attachments: [.init(seq: 4, idx: 1, fileName: "会议记录.PDF", mediaType: "application/pdf")])
        let all = HistoryFilter().hits(page, joined: 1)
        #expect(all.map(\.id) == [5, 4, 3, 2])
        #expect(HistoryFilter(kind: .links).hits(page, joined: 1).map(\.id) == [5, 2])
        #expect(HistoryFilter(kind: .media).hits(page, joined: 1).map(\.id) == [4])
        let files = HistoryFilter(kind: .files, sender: "a", day: "2026-12-02").hits(page, joined: 1)
        #expect(files.map(\.id) == [4])
        let hit = try #require(files.first)
        #expect(hit.files.count == 2)
        #expect(hit.excerpt("记录.pdf").contains("会议记录.PDF"))
        #expect(hit.excerpt("记录.pdf").hasPrefix("…"))
        #expect(HistoryFilter(sender: "a", day: "2026-12-02").hits(page, joined: 1, before: 4).map(\.id) == [2])
    }

    @Test func voiceIsSeparateFromVideoAndFiles() {
        let page = MessagePage(reactions: nil, messages: [row(1), row(2)], attachments: [
            .init(seq: 1, idx: 0, fileName: "voice.mp4", mediaType: "audio/mp4"),
            .init(seq: 2, idx: 0, fileName: "movie.mp4", mediaType: "video/mp4")
        ])
        #expect(HistoryFilter(kind: .voice).hits(page, joined: 0).map(\.id) == [1])
        #expect(HistoryFilter(kind: .media).hits(page, joined: 0).map(\.id) == [2])
        #expect(HistoryFilter(kind: .files).hits(page, joined: 0).isEmpty)
    }

    @Test func sparsePagesAdvanceEvenWithoutMatches() async throws {
        let filter = HistoryFilter(sender: "b")
        var cursors: [Int] = []
        func fetch(_ before: Int?, _ term: String) async throws -> MessagePage {
            let end = before ?? 241
            cursors.append(end)
            let messages = (end-60..<end).map { row($0, sender: $0 == 7 ? "b" : "a") }
            return MessagePage(reactions: nil, messages: messages, attachments: nil)
        }
        let first = try await filter.load(before: nil, joined: 0, last: 240, fetch: fetch)
        #expect(first.hits.isEmpty && first.before == 61)
        let next = try await filter.load(before: first.before, joined: 0, last: 240, fetch: fetch)
        #expect(next.hits.map(\.id) == [7])
        #expect(next.before == nil)
        #expect(cursors == [241, 181, 121, 61])
    }

    @Test func seekOldDayWithKeywordAndMembershipBoundary() async throws {
        let filter = HistoryFilter(term: "书店", day: "2026-12-02")
        var calls = 0
        let batch = try await filter.load(before: nil, joined: 31, last: 30_000) { before, term in
            calls += 1
            let end = try #require(before)
            #expect(end > 31)
            if !term.isEmpty {
                #expect(term == "书店")
                #expect(end == 103)
                return MessagePage(reactions: nil, messages: [row(98, "书店")], attachments: nil)
            }
            return MessagePage(reactions: nil, messages: (max(32, end-60)..<end).map {
                row($0, day: $0 <= 102 ? "2026-12-02" : "2026-12-03")
            }, attachments: nil)
        }
        #expect(batch.hits.map(\.id) == [98])
        #expect(batch.before == nil)
        #expect(calls < 16)
    }

    @Test func dayEndHandlesDeletedSeqHolesWithoutAbortOrLoop() async throws {
        // 1) Deleted holes at binary-search midpoints and right across the day boundary [103...260]
        let deleted = Set((103...260)).union([500, 1500, 7500, 15015, 15016, 15017])
        let filter = HistoryFilter(term: "书店", day: "2026-12-02")
        var calls = 0
        let batch = try await filter.load(before: nil, joined: 31, last: 30_000) { before, term in
            calls += 1
            #expect(calls <= 24)
            let end = try #require(before)
            if !term.isEmpty {
                #expect(term == "书店")
                #expect(end >= 103 && end <= 261)
                return MessagePage(reactions: nil, messages: [row(98, "书店")], attachments: nil)
            }
            var pageMessages: [Message] = []
            var seq = end - 1
            while seq > 31 && pageMessages.count < 60 {
                if !deleted.contains(seq) {
                    pageMessages.append(row(seq, day: seq <= 102 ? "2026-12-02" : "2026-12-03"))
                }
                seq -= 1
            }
            pageMessages.reverse()
            return MessagePage(reactions: nil, messages: pageMessages, attachments: nil)
        }
        #expect(batch.hits.map(\.id) == [98])
        #expect(batch.before == nil)
        #expect(calls < 20)

        // 2) All messages before 500 deleted (empty early pages during binary search)
        var emptyProbeCalls = 0
        let emptyPrefixBatch = try await HistoryFilter(term: "目标", day: "2026-12-02").load(before: nil, joined: 0, last: 1000) { before, term in
            emptyProbeCalls += 1
            #expect(emptyProbeCalls <= 20)
            let end = before ?? 1001
            if !term.isEmpty {
                let upper = min(end, 651)
                let hits = upper > 601 ? (601..<upper).filter { $0 == 620 }.map { row($0, "目标", day: "2026-12-02") } : []
                return MessagePage(reactions: nil, messages: hits, attachments: nil)
            }
            let visible = end > 601 ? (601..<end).suffix(60).map { seq in
                row(seq, day: seq <= 650 ? "2026-12-02" : "2026-12-03")
            } : []
            return MessagePage(reactions: nil, messages: Array(visible), attachments: nil)
        }
        #expect(emptyPrefixBatch.hits.map(\.id) == [620])
        #expect(emptyPrefixBatch.before == nil)
    }
}
#endif
