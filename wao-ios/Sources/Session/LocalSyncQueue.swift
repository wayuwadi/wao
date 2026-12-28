import Foundation

struct PendingSyncOp: Codable, Identifiable, Equatable {
    enum Kind: Codable, Equatable {
        case saveTodo(TodoDraft)
        case saveAgenda(AgendaDraft, delete: Bool)
        case saveNote(NoteDraft)
    }

    enum Status: Codable, Equatable {
        case pending
        case syncing
        case failed(String)
        case conflict(String)

        var isIssue: Bool {
            switch self {
            case .failed, .conflict: return true
            case .pending, .syncing: return false
            }
        }

        var isConflict: Bool {
            if case .conflict = self { return true }
            return false
        }

        var message: String? {
            switch self {
            case .failed(let text), .conflict(let text): return text
            case .pending, .syncing: return nil
            }
        }
    }

    let id: String
    var kind: Kind
    var status: Status
    var createdAt: Date
    var updatedAt: Date
    var attempts: Int

    init(kind: Kind, status: Status = .pending, createdAt: Date = .now, updatedAt: Date = .now, attempts: Int = 0) {
        self.id = Self.key(for: kind)
        self.kind = kind
        self.status = status
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.attempts = attempts
    }

    static func key(for kind: Kind) -> String {
        switch kind {
        case .saveTodo(let draft): return "todo:" + draft.id
        case .saveAgenda(let draft, _): return "agenda:" + draft.id
        case .saveNote(let draft): return "note:" + draft.id
        }
    }

    var entityID: String {
        switch kind {
        case .saveTodo(let draft): return draft.id
        case .saveAgenda(let draft, _): return draft.id
        case .saveNote(let draft): return draft.id
        }
    }

    var displayKind: String {
        switch kind {
        case .saveTodo: return "待办"
        case .saveAgenda(_, let delete): return delete ? "取消日程" : "日程"
        case .saveNote: return "小记"
        }
    }

    var displayTitle: String {
        switch kind {
        case .saveTodo(let draft):
            return draft.title.trimmed.isEmpty ? "未命名待办" : draft.title.trimmed
        case .saveAgenda(let draft, _):
            return draft.title.trimmed.isEmpty ? "未命名日程" : draft.title.trimmed
        case .saveNote(let draft):
            return draft.draftHeading
        }
    }

    var isOverlayActive: Bool {
        !status.isConflict
    }

    static func applyTodos(ops: [PendingSyncOp], to server: [PhoneTodo], me: String) -> [PhoneTodo] {
        var result = server
        for op in ops.sorted(by: { $0.createdAt < $1.createdAt }) where op.isOverlayActive {
            guard case .saveTodo(let draft) = op.kind else { continue }
            if let index = result.firstIndex(where: { $0.id == draft.id }) {
                result[index] = PhoneTodo.optimistic(from: draft, existing: result[index], me: me)
            } else {
                result.insert(PhoneTodo.optimistic(from: draft, existing: nil, me: me), at: 0)
            }
        }
        return result
    }

    static func agendaMatches(entry: AgendaEntry, occurrence: String, day: String) -> Bool {
        if occurrence == day { return true }
        let startDay = String(entry.start.prefix(10))
        let endDay = String(entry.end.prefix(10))
        guard startDay.count == 10 else { return false }
        if startDay == day { return true }
        guard endDay.count == 10 else { return false }
        if entry.allDay {
            return startDay <= day && day < endDay
        }
        return startDay <= day && day <= endDay
    }

    static func applyAgenda(ops: [PendingSyncOp], to server: [AgendaItem], day: String) -> [AgendaItem] {
        var result = server
        for op in ops.sorted(by: { $0.createdAt < $1.createdAt }) where op.isOverlayActive {
            guard case .saveAgenda(let draft, let delete) = op.kind else { continue }
            if delete {
                result.removeAll { $0.key == draft.id }
                continue
            }
            let item = AgendaItem.optimistic(from: draft)
            let matches = agendaMatches(entry: item.entry, occurrence: item.occurrence, day: day)
            if let index = result.firstIndex(where: { $0.key == draft.id }) {
                if matches { result[index] = item }
                else { result.remove(at: index) }
            } else if matches {
                result.append(item)
            }
        }
        return result.sorted { $0.entry.start < $1.entry.start }
    }

    static func applyNotes(ops: [PendingSyncOp], to server: [Note], me: String) -> [Note] {
        var result = server
        for op in ops.sorted(by: { $0.createdAt < $1.createdAt }) where op.isOverlayActive {
            guard case .saveNote(let draft) = op.kind else { continue }
            if let index = result.firstIndex(where: { $0.id == draft.id }) {
                result[index] = Note.optimistic(from: draft, existing: result[index], me: me)
            } else {
                result.insert(Note.optimistic(from: draft, existing: nil, me: me), at: 0)
            }
        }
        return result.sorted { ($0.updated ?? "") > ($1.updated ?? "") }
    }
}

extension PhoneTodo {
    static func optimistic(from draft: TodoDraft, existing: PhoneTodo?, me: String, now: Date = .now) -> PhoneTodo {
        let isDone = draft.status == "已完成"
        let completed: String?
        if isDone {
            completed = existing?.completedAt ?? WorkDate.time(now)
        } else {
            completed = nil
        }
        return PhoneTodo(
            id: draft.id,
            title: draft.title.trimmed,
            status: draft.status,
            owner: existing?.owner ?? me,
            project: draft.project ?? existing?.project ?? "",
            due: draft.due,
            start: draft.scheduleModified ? draft.start : (draft.start ?? existing?.start),
            startAt: draft.scheduleModified ? draft.startAt : (draft.startAt ?? existing?.startAt),
            endAt: draft.scheduleModified ? draft.endAt : (draft.endAt ?? existing?.endAt),
            desc: draft.desc,
            completedAt: completed,
            workItemType: existing?.workItemType ?? "task",
            editVersion: existing?.editVersion ?? draft.version,
            pr: draft.pr ?? existing?.pr,
            subs: draft.subsModified ? draft.subs : (existing?.subs ?? draft.subs),
            comments: existing?.comments,
            schedulePeriod: draft.scheduleModified ? nil : existing?.schedulePeriod,
            createdAt: existing?.createdAt,
            updatedAt: existing?.updatedAt,
            parentTaskId: existing?.parentTaskId,
            sharedMembers: existing?.sharedMembers
        )
    }
}

extension AgendaItem {
    static func optimistic(from draft: AgendaDraft) -> AgendaItem {
        let from = draft.allDay ? WorkDate.calendar.startOfDay(for: draft.start) : draft.start
        let to = draft.allDay ? WorkDate.calendar.startOfDay(for: draft.end) : draft.end
        let entry = AgendaEntry(
            title: draft.title.trimmed,
            start: WorkDate.time(from),
            end: WorkDate.time(to),
            allDay: draft.allDay,
            location: draft.location,
            notes: draft.notes,
            frequency: draft.frequency,
            until: draft.until,
            remind: draft.remind
        )
        return AgendaItem(
            id: draft.series,
            revision: draft.revision,
            part: draft.part,
            occurrence: draft.occurrence,
            entry: entry
        )
    }
}

extension Note {
    static func optimistic(from draft: NoteDraft, existing: Note?, me: String, now: Date = .now) -> Note {
        let stamp = WorkDate.time(now) + ":00"
        return Note(
            id: draft.id,
            title: NoteWrite.derivedTitle(from: draft),
            author: existing?.author ?? me,
            updated: stamp,
            created: existing?.created ?? stamp,
            kbId: "kb-notes",
            rev: draft.revision ?? existing?.rev,
            tags: draft.tags,
            content: Content(markdown: draft.text, document: nil),
            blocks: [Block(p: draft.text)],
            bodyLoaded: true
        )
    }
}
