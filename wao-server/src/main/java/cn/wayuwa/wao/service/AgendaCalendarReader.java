package cn.wayuwa.wao.service;

import biweekly.Biweekly;
import biweekly.ICalendar;
import biweekly.component.VEvent;
import biweekly.property.ICalProperty;
import biweekly.util.ICalDate;
import cn.wayuwa.wao.common.BadRequestException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.springframework.stereotype.Component;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** A subscription is a complete snapshot. A moved exception suppresses the original even outside the window. */
@Component
public class AgendaCalendarReader {
    static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    public record Meeting(String key, String title, LocalDateTime start, LocalDateTime end, boolean allDay,
                          String location, String url, String busy) {}

    private static LocalDateTime local(Date value, boolean floating) {
        return value.toInstant().atZone(floating ? ZoneId.systemDefault() : ZONE).toLocalDateTime();
    }

    private static boolean floating(ICalendar cal, ICalProperty prop, ICalDate value) {
        return !value.hasTime() || cal.getTimezoneInfo().isFloating(prop);
    }

    private static String key(String uid, LocalDateTime original) {
        try {
            var digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest((uid + "\n" + original).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static String url(VEvent event) {
        if (event.getUrl() == null) return null;
        try {
            URI uri = URI.create(event.getUrl().getValue());
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null
                    ? uri.toASCIIString() : null;
        } catch (IllegalArgumentException ignored) { return null; }
    }

    public List<Meeting> read(String raw, LocalDate from, LocalDate to) {
        if (raw == null || raw.length() > 2_000_000 || !raw.stripLeading().startsWith("BEGIN:VCALENDAR")
                || !raw.stripTrailing().endsWith("END:VCALENDAR")) throw new BadRequestException("需要完整的 iCalendar 文件");
        ICalendar cal = Biweekly.parse(raw).first();
        if (cal == null || cal.getEvents().size() > 5000) throw new BadRequestException("请缩小订阅日历大小");
        Map<String, Meeting> results = new LinkedHashMap<>();
        Set<String> exceptions = new HashSet<>();
        for (VEvent event : cal.getEvents()) {
            var original = event.getRecurrenceId();
            if (original == null || original.getValue() == null || event.getUid() == null) continue;
            exceptions.add(key(event.getUid().getValue(), local(original.getValue(), floating(cal, original, original.getValue()))));
        }
        int remaining = 15000;
        for (VEvent event : cal.getEvents()) {
            if (event.getStatus() != null && event.getStatus().isCancelled()) continue;
            if (event.getDateStart() == null || event.getDateStart().getValue() == null) continue;
            ICalDate first = event.getDateStart().getValue();
            boolean allDay = !first.hasTime();
            boolean floating = floating(cal, event.getDateStart(), first);
            String uid = event.getUid() == null || event.getUid().getValue().isBlank()
                    ? UUID.randomUUID().toString() : event.getUid().getValue();
            long duration = event.getDateEnd() != null ? event.getDateEnd().getValue().getTime() - first.getTime()
                    : event.getDuration() != null ? event.getDuration().getValue().toMillis() : allDay ? 86400000L : 0;
            if (duration < 0 || duration > 366L * 86400000) throw new BadRequestException("外部日程时长无效");
            var assignment = cal.getTimezoneInfo().getTimezone(event.getDateStart());
            TimeZone zone = assignment != null ? assignment.getTimeZone()
                    : floating ? TimeZone.getDefault() : TimeZone.getTimeZone("UTC");
            if (event.getRecurrenceRule() != null) {
                var rule = event.getRecurrenceRule().getValue();
                if (!Set.of("DAILY","WEEKLY","MONTHLY","YEARLY").contains(rule.getFrequency().name())
                        || !rule.getBySecond().isEmpty() || !rule.getByMinute().isEmpty() || !rule.getByHour().isEmpty())
                    throw new BadRequestException("订阅含不支持的高频重复规则");
            }
            var iterator = event.getDateIterator(zone);
            iterator.advanceTo(Date.from(from.minusDays(2 + duration / 86400000L).atStartOfDay(ZONE).toInstant()));
            while (iterator.hasNext()) {
                if (--remaining < 0) throw new BadRequestException("日程过多，请缩小范围");
                Date value = iterator.next();
                LocalDateTime start = local(value, floating);
                if (start.toLocalDate().isAfter(to)) break;
                LocalDateTime end = start.plus(Duration.ofMillis(duration));
                if (duration > 0 ? !end.isAfter(from.atStartOfDay()) : start.isBefore(from.atStartOfDay())) continue;
                var original = event.getRecurrenceId();
                String id = key(uid, original == null ? start :
                        local(original.getValue(), floating(cal, original, original.getValue())));
                if (original == null && exceptions.contains(id)) continue;
                String busy = event.getTransparency() != null && event.getTransparency().isTransparent() ? "FREE"
                        : duration == 0 || allDay || event.getStatus() != null && event.getStatus().isTentative() ? "UNKNOWN" : "BUSY";
                results.put(id, new Meeting(id, event.getSummary() == null ? "外部日程" : event.getSummary().getValue(),
                        start, end, allDay, event.getLocation() == null ? "" : event.getLocation().getValue(), url(event), busy));
            }
        }
        return List.copyOf(results.values());
    }
}
