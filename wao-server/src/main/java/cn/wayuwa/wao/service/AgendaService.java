package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.feishu.FeishuWebhookNotifier.Card;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AgendaService {
    public enum Frequency { NONE, DAILY, WORKDAY, WEEKLY }
    public enum Action { SAVE, DELETE, UNDO }
    public record Entry(String title, LocalDateTime start, LocalDateTime end, boolean allDay,
                        String location, String notes, Frequency repeat, LocalDate until, Integer remind) {}
    public record Change(String changeId, long revision, Action action, int part, LocalDate occurrence,
                         boolean future, Entry entry) {}
    public record Instance(String id, long revision, int part, LocalDate occurrence, Entry entry) {}
    public record Receipt(String id, long revision) {}
    // An exception keeps its original day as the key, even when moved outside the visible range.
    record Part(Entry base, LocalDate stop, Map<LocalDate, Entry> exceptions) {}
    record State(List<Part> parts) {}
    record Row(String member, String id, long revision, String change, String state, String previous) {}
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final HolidayService holidays;
    private final InternalNotificationService notifications;

    public AgendaService(JdbcTemplate jdbc, ObjectMapper json, HolidayService holidays,
                         InternalNotificationService notifications) {
        this.jdbc = jdbc;
        this.json = json;
        this.holidays = holidays;
        this.notifications = notifications;
    }

    public static void checkRange(String member, LocalDate from, LocalDate to) {
        requireMember(member);
        if (from == null || to == null || from.getYear() < 1900 || to.getYear() > 2200
                || to.isBefore(from) || ChronoUnit.DAYS.between(from, to) > 366)
            throw new BadRequestException("请选择一年以内的日期范围");
    }

    static void requireMember(String member) {
        if (member == null || member.isBlank()) throw new UnauthorizedException("请先登录");
    }

    private static void validate(Entry e) {
        if (e == null || e.title == null || e.title.isBlank() || e.title.length() > 200
                || e.location != null && e.location.length() > 300 || e.notes != null && e.notes.length() > 5000)
            throw new BadRequestException("请填写标题并检查地点、备注长度");
        if (e.start == null || e.end == null || !e.start.isBefore(e.end) || e.start.getYear() < 1900
                || e.end.getYear() > 2200 || e.end.isAfter(e.start.plusDays(366))
                || !e.start.equals(e.start.truncatedTo(ChronoUnit.MINUTES))
                || !e.end.equals(e.end.truncatedTo(ChronoUnit.MINUTES))
                || e.allDay && (!e.start.toLocalTime().equals(LocalTime.MIDNIGHT)
                    || !e.end.toLocalTime().equals(LocalTime.MIDNIGHT)))
            throw new BadRequestException("请检查起止时间，全天以次日零点为结束");
        if (e.repeat == null || e.until != null && (e.until.getYear() > 2200 || e.until.isBefore(e.start.toLocalDate()))
                || e.remind != null && (e.remind < 0 || e.remind > 10080))
            throw new BadRequestException("请检查重复结束日期和提醒时间");
    }

    private void validateSeries(Entry entry) {
        if (entry.repeat != Frequency.WORKDAY || entry.until == null) return;
        for (LocalDate date = entry.start.toLocalDate(); !date.isAfter(entry.until); date = date.plusDays(1)) {
            if (holidays.isWorkday(date)) return;
        }
        throw new BadRequestException("重复范围内没有工作日，请调整日期");
    }

    public List<Instance> list(String member, LocalDate from, LocalDate to) {
        checkRange(member, from, to);
        List<Instance> result = new ArrayList<>();
        jdbc.query("SELECT id, revision, state_json FROM agenda_series WHERE member_id=?", rs -> {
            expand(rs.getString(1), rs.getLong(2), read(rs.getString(3)), from, to, result);
        }, member);
        result.sort(Comparator.comparing(i -> i.entry.start));
        return result;
    }

    private boolean occurs(Part p, LocalDate day) {
        Entry e = p.base;
        LocalDate first = e.start.toLocalDate();
        if (day.isBefore(first) || p.stop != null && !day.isBefore(p.stop)
                || e.until != null && day.isAfter(e.until)) return false;
        return switch (e.repeat) {
            case NONE -> day.equals(first);
            case DAILY -> true;
            case WORKDAY -> holidays.isWorkday(day);
            case WEEKLY -> first.getDayOfWeek() == day.getDayOfWeek();
        };
    }

    private void expand(String id, long rev, State state, LocalDate from, LocalDate to, List<Instance> out) {
        for (int i = 0; i < state.parts.size(); i++) {
            Part p = state.parts.get(i);
            Entry base = p.base;
            for (var ex : p.exceptions.entrySet()) {
                Entry e = ex.getValue();
                if (e != null && e.start.isBefore(to.plusDays(1).atStartOfDay()) && e.end.isAfter(from.atStartOfDay()))
                    out.add(new Instance(id, rev, i, ex.getKey(), e));
            }
            LocalDate first = base.start.toLocalDate();
            LocalDate day = from.minusDays(ChronoUnit.DAYS.between(first, base.end.toLocalDate()));
            if (day.isBefore(first)) day = first;
            if (p.stop != null && !day.isBefore(p.stop)) continue;
            for (; !day.isAfter(to); day = day.plusDays(1)) {
                if (base.repeat == Frequency.NONE && day.isAfter(first)) break;
                if (!occurs(p, day) || p.exceptions.containsKey(day)) continue;
                long shift = ChronoUnit.DAYS.between(first, day);
                if (!base.end.plusDays(shift).isAfter(from.atStartOfDay())) continue;
                Entry instance = new Entry(base.title, base.start.plusDays(shift), base.end.plusDays(shift),
                    base.allDay, base.location, base.notes, base.repeat, base.until, base.remind);
                out.add(new Instance(id, rev, i, day, instance));
            }
        }
    }

    private Row lock(String member, String id) {
        return jdbc.query("SELECT revision,change_id,state_json,previous_json FROM agenda_series WHERE member_id=? AND id=? FOR UPDATE",
            (rs, i) -> new Row(member, id, rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4)),
            member, id).stream().findFirst().orElse(null);
    }

    @Transactional
    public Receipt change(String member, String id, Change c) {
        requireMember(member);
        if (!id.matches("[a-zA-Z0-9_-]{8,64}") || c.changeId == null || !c.changeId.matches("[a-zA-Z0-9_-]{8,64}")
                || c.action == null) throw new BadRequestException("日程标识无效");
        if (c.action == Action.SAVE) validate(c.entry);
        if (c.revision == 0 && c.action == Action.SAVE) {
            validateSeries(c.entry);
            State initial = new State(List.of(new Part(c.entry, null, Map.of())));
            try {
                jdbc.update("INSERT INTO agenda_series(member_id,id,revision,change_id,state_json,previous_json,has_reminder) VALUES(?,?,1,?,?,?,?)",
                    member, id, c.changeId, write(initial), write(new State(List.of())), c.entry.remind != null);
                return new Receipt(id, 1);
            } catch (DuplicateKeyException duplicate) {
                // Retry after the first response was lost. Check the mutation id under the row lock.
            }
        }
        Row row = lock(member, id);
        if (row != null && row.change.equals(c.changeId) && c.revision + 1 == row.revision)
            return new Receipt(id, row.revision);
        if (row == null || row.revision != c.revision)
            throw new ConflictException("日程已在其他窗口修改，请重新读取后再操作");
        State next;
        if (c.action == Action.UNDO) {
            if (row.previous == null) throw new ConflictException("此操作已撤销");
            next = read(row.previous);
        } else {
            next = revise(read(row.state), c);
        }
        boolean reminders = next.parts.stream().anyMatch(p -> p.base.remind != null
                || p.exceptions.values().stream().anyMatch(e -> e != null && e.remind != null));
        jdbc.update("UPDATE agenda_series SET revision=revision+1,change_id=?,state_json=?,previous_json=?,has_reminder=? WHERE member_id=? AND id=?",
                c.changeId, write(next), c.action == Action.UNDO ? null : row.state, reminders, member, id);
        return new Receipt(id, row.revision + 1);
    }

    private State revise(State state, Change c) {
        if (c.part < 0 || c.part >= state.parts.size() || c.occurrence == null)
            throw new BadRequestException("请选择日程实例");
        List<Part> parts = new ArrayList<>(state.parts);
        Part p = parts.get(c.part);
        if (!occurs(p, c.occurrence) || p.exceptions.containsKey(c.occurrence) && p.exceptions.get(c.occurrence) == null)
            throw new ConflictException("该次日程已取消或变更");
        Entry replacement = c.action == Action.DELETE ? null : c.entry;
        Map<LocalDate, Entry> overrides = new HashMap<>(p.exceptions);
        if (p.base.repeat != Frequency.NONE && !c.future) {
            if (replacement != null) replacement = new Entry(replacement.title, replacement.start, replacement.end,
                    replacement.allDay, replacement.location, replacement.notes, p.base.repeat, p.base.until, replacement.remind);
            overrides.put(c.occurrence, replacement);
            parts.set(c.part, new Part(p.base, p.stop, overrides));
        } else {
            parts.subList(c.part, parts.size()).clear();
            if (c.occurrence.isAfter(p.base.start.toLocalDate())) {
                overrides.keySet().removeIf(d -> !d.isBefore(c.occurrence));
                parts.add(new Part(p.base, c.occurrence, overrides));
            }
            if (replacement != null) {
                validateSeries(replacement);
                parts.add(new Part(replacement, null, Map.of()));
            }
        }
        return new State(parts);
    }

    private State read(String raw) {
        try { return json.readValue(raw, State.class); }
        catch (JsonProcessingException e) { throw new IllegalStateException("日程读取失败", e); }
    }

    private String write(State state) {
        try { return json.writeValueAsString(state); }
        catch (JsonProcessingException e) { throw new IllegalStateException("日程保存失败", e); }
    }

    record Key(String member, String id) {}
    List<Key> reminderKeys() {
        return jdbc.query("SELECT member_id,id FROM agenda_series WHERE has_reminder=true",
                (rs, i) -> new Key(rs.getString(1), rs.getString(2)));
    }

    @Transactional
    public void deliver(Key key, LocalDateTime now) {
        Row row = lock(key.member, key.id);
        if (row == null) return;
        List<Instance> upcoming = new ArrayList<>();
        expand(row.id, row.revision, read(row.state), now.toLocalDate().minusDays(1), now.toLocalDate().plusDays(7), upcoming);
        for (Instance instance : upcoming) {
            Entry e = instance.entry;
            if (e.remind == null) continue;
            LocalDateTime due = e.start.minusMinutes(e.remind);
            if (due.isAfter(now) || due.isBefore(now.minusMinutes(10)) || !e.end.isAfter(now)) continue;
            int count = jdbc.queryForObject("SELECT COUNT(*) FROM agenda_delivery WHERE member_id=? AND series_id=? AND starts_at=?",
                    Integer.class, row.member, row.id, e.start);
            if (count != 0) continue;
            jdbc.update("INSERT INTO agenda_delivery(member_id,series_id,starts_at) VALUES(?,?,?)", row.member, row.id, e.start);
            notifications.publishToMember(row.member, new Card("日程提醒 · " + e.title, "blue", List.of(),
                e.start.toLocalDate() + (e.allDay ? " 全天" : " " + e.start.toLocalTime()), "查看日程",
                "/calendar?date=" + e.start.toLocalDate()));
        }
    }
}
