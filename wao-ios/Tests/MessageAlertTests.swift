#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct MessageAlertTests {
    private func inbox(last: Int = 4, latest: Int? = 4, read: Int = 1, joined: Int = 0,
                       muted: Bool = false, unread: Int = 2) -> Inbox {
        let room = Room(id: "chat", title: "", updatedAt: "", direct: true, pinned: false,
                        muted: muted, unread: unread, lastSeq: last, readSeq: read, joinedSeq: joined,
                        latestUnreadSeq: latest, preview: "private", manualUnread: nil, avatarVersion: nil)
        let peer = Inbox.Person(roomId: "chat", memberId: "p", name: "小雨", avatarVersion: nil,
                                joinedSeq: 0, readSeq: 0)
        return Inbox(rooms: [room], people: [peer])
    }

    @Test func unreadSequenceNotCount() {
        var alerts = MessageAlerts()
        #expect(alerts.update(inbox(), me: "m", visible: nil) == nil)
        let next = inbox(last: 6, latest: 5)
        #expect(alerts.update(next, me: "m", visible: nil) == MessageAlert(room: "chat", seq: 5, title: "小雨"))
        #expect(alerts.update(next, me: "m", visible: nil) == nil)
        #expect(alerts.update(inbox(last: 7, latest: 5), me: "m", visible: nil) == nil)
        #expect(alerts.update(inbox(last: 8, latest: 8), me: "m", visible: "chat") == nil)
        #expect(alerts.update(inbox(last: 8, latest: 8), me: "m", visible: nil) == nil)
    }

    @Test func noHistoryRecallOrMutedReplay() {
        for sample in [inbox(latest: nil), inbox(read: 4), inbox(joined: 4), inbox(muted: true), inbox(unread: 0)] {
            var alerts = MessageAlerts()
            _ = alerts.update(Inbox(rooms: [], people: []), me: "m", visible: nil)
            #expect(alerts.update(sample, me: "m", visible: nil) == nil)
            #expect(alerts.update(inbox(), me: "m", visible: nil) == nil)
        }
        #expect(inbox(muted: true).badge == 0)
        #expect(inbox().badge == 2)
    }

    @Test func tapRequiresCurrentBindingAndMembership() throws {
        let tap = try #require(PushDestination(["room":"chat", "binding":"current"]))
        #expect(tap.resolve(in: inbox(), me: "m", binding: "other") == nil)
        #expect(tap.resolve(in: Inbox(rooms: [], people: []), me: "m", binding: "current") == nil)
        #expect(tap.resolve(in: inbox(), me: "m", binding: "current")?.name == "小雨")
        #expect(PushDestination(["room":"chat"]) == nil)
    }
}
#endif
