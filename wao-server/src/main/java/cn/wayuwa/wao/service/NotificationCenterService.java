package cn.wayuwa.wao.service;

import cn.wayuwa.wao.domain.MemberLoginUsageRow;
import cn.wayuwa.wao.domain.NotificationEventRow;
import cn.wayuwa.wao.dto.CommentDto;
import cn.wayuwa.wao.dto.MemberLoginUsageDto;
import cn.wayuwa.wao.dto.NotificationCenterDto;
import cn.wayuwa.wao.dto.NotificationEventDto;
import cn.wayuwa.wao.dto.Step;
import cn.wayuwa.wao.dto.TaskDetail;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.NotificationCenterMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.stereotype.Service;

/** 聚合真实系统动态、登录频率并维护成员级已读水位。 */
@Service
public class NotificationCenterService {
    static final String READ_AT_KEY = "notification-center-read-at";
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final int EVENT_LIMIT = 30;
    private static final ObjectMapper JSON = new ObjectMapper();

    private final NotificationCenterMapper center;
    private final MemberPreferenceMapper preferences;
    private final NotificationSettingsService notificationSettings;

    public NotificationCenterService(NotificationCenterMapper center, MemberPreferenceMapper preferences,
            NotificationSettingsService notificationSettings) {
        this.center = center;
        this.preferences = preferences;
        this.notificationSettings = notificationSettings;
    }

    /** 计算通知中心轻量 ETag；未变化时可直接返回 304，跳过完整聚合查询与 DTO 组装。 */
    public String etag(String memberId, boolean includeInternal) {
        NotificationCenterMapper.FeedStamp stamp = center.feedStamp(memberId);
        if (stamp == null) return null;
        OffsetDateTime readAt = readAt(memberId);
        var policy = notificationSettings.personalPolicy(memberId);
        String raw = "nc:" + memberId + ":" + includeInternal + ":" + LocalDate.now(ZONE)
                + ":" + Objects.toString(readAt, "") + ":" + policy + ":" + stamp;
        try {
            String hex = HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(raw.getBytes(StandardCharsets.UTF_8)));
            return "\"" + hex.substring(0, 32) + "\"";
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 unavailable", impossible);
        }
    }

    /** 返回当前成员的最近事件、团队登录频率与未读数量。 */
    public NotificationCenterDto get(String memberId) { return get(memberId, true); }

    /** 旧前端未声明支持 INTERNAL 时只返回原事件类型，避免滚动发布期间旧页面崩溃。 */
    public NotificationCenterDto get(String memberId, boolean includeInternal) {
        OffsetDateTime now = OffsetDateTime.now(ZONE);
        OffsetDateTime readAt = readAt(memberId);
        LocalDateTime unreadSince = (readAt == null ? now.minusDays(7) : readAt)
                .atZoneSameInstant(ZONE).toLocalDateTime();
        var policy = notificationSettings.personalPolicy(memberId);
        List<NotificationEventRow> events = policy.enabled()
                ? center.recentEvents(EVENT_LIMIT * 4, memberId).stream().filter(row -> visible(row, policy) && (includeInternal || !"INTERNAL".equals(row.getEventType())))
                        .limit(EVENT_LIMIT).toList()
                : List.of();
        long unread = policy.enabled()
                ? center.eventsSince(unreadSince, memberId).stream().filter(row -> visible(row, policy) && (includeInternal || !"INTERNAL".equals(row.getEventType()))).count() : 0;
        Map<String, TaskDetail> taskDetails = loadTaskDetailsForCommentMentions(events);
        return new NotificationCenterDto(
                events.stream().map(row -> eventDto(row, taskDetails)).toList(),
                center.loginUsage(now.minusDays(7).toLocalDateTime(), now.minusDays(30).toLocalDateTime())
                        .stream().map(this::usageDto).toList(),
                unread, readAt);
    }

    /** 将当前成员的已读水位推进到服务端当前时刻，并返回该水位。 */
    public OffsetDateTime markRead(String memberId) {
        OffsetDateTime now = OffsetDateTime.now(ZONE);
        preferences.upsert(memberId, READ_AT_KEY, now.toString());
        return now;
    }

    private OffsetDateTime readAt(String memberId) {
        String value = preferences.find(memberId, READ_AT_KEY);
        if (value == null || value.isBlank()) return null;
        try {
            return OffsetDateTime.parse(value);
        } catch (DateTimeException ignored) {
            return null;
        }
    }

    private NotificationEventDto eventDto(NotificationEventRow row, Map<String, TaskDetail> taskDetails) {
        String targetPath = resolveTargetPath(row, taskDetails);
        return new NotificationEventDto(
                row.getEventId(),
                row.getEventType(),
                row.getTitle(),
                row.getDetail(),
                row.getActorName(),
                offset(row.getOccurredAt()),
                targetPath,
                row.getSeverity(),
                parseThreadMentionDeepLink(targetPath));
    }

    private Map<String, TaskDetail> loadTaskDetailsForCommentMentions(List<NotificationEventRow> events) {
        List<String> taskIds = events.stream()
                .map(NotificationCenterService::parseTaskCommentRef)
                .filter(Objects::nonNull)
                .map(TaskCommentRef::taskId)
                .distinct()
                .toList();
        if (taskIds.isEmpty()) return Map.of();
        List<NotificationCenterMapper.TaskDetailRow> rows = center.taskDetailsByIds(taskIds);
        if (rows == null || rows.isEmpty()) return Map.of();
        Map<String, TaskDetail> details = new HashMap<>();
        for (NotificationCenterMapper.TaskDetailRow detailRow : rows) {
            if (detailRow == null || detailRow.id() == null || detailRow.detailJson() == null
                    || detailRow.detailJson().isBlank()) {
                continue;
            }
            try {
                details.put(detailRow.id(), JSON.readValue(detailRow.detailJson(), TaskDetail.class));
            } catch (JsonProcessingException ignored) {
                // Skip malformed legacy JSON gracefully and fall back to task-level deep link.
            }
        }
        return details;
    }

    public static String resolveTargetPath(NotificationEventRow row, Map<String, TaskDetail> taskDetails) {
        String targetPath = normalizeLegacyChatTarget(row.getTargetPath());
        if (targetPath == null || targetPath.isBlank() || targetPath.contains("comment=")) {
            return targetPath;
        }
        TaskCommentRef ref = parseTaskCommentRef(row);
        if (ref == null) return targetPath;
        TaskDetail detail = taskDetails.get(ref.taskId());
        if (detail == null) return targetPath;
        String commentId = resolveCommentId(detail, ref.subId(), ref.ordinal());
        if (commentId == null || commentId.isBlank()) return targetPath;
        String sep = targetPath.contains("?") ? "&" : "?";
        return targetPath + sep + "comment=" + URLEncoder.encode(commentId.trim(), StandardCharsets.UTF_8);
    }

    static String normalizeLegacyChatTarget(String targetPath) {
        if (targetPath == null || !targetPath.startsWith("/?")) return targetPath;
        try {
            URI uri = URI.create(targetPath);
            String rawQuery = uri.getRawQuery();
            if (rawQuery == null || rawQuery.isBlank()) return targetPath;
            boolean legacyChat = false;
            String roomId = null;
            Long messageSeq = null;
            for (String pair : rawQuery.split("&")) {
                int eq = pair.indexOf('=');
                if (eq <= 0) continue;
                String key = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                String val = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                switch (key) {
                    case "chat" -> {
                        if ("1".equals(val)) legacyChat = true;
                    }
                    case "review" -> {
                        if (!val.isBlank()) return targetPath;
                    }
                    case "room" -> {
                        if (!val.isBlank()) roomId = val;
                    }
                    case "message" -> messageSeq = parsePositiveLong(val);
                    default -> {}
                }
            }
            if (!legacyChat) return targetPath;
            if (roomId == null) return "/communication";
            String encodedRoom = URLEncoder.encode(roomId, StandardCharsets.UTF_8);
            return messageSeq != null
                    ? "/communication?room=" + encodedRoom + "&message=" + messageSeq
                    : "/communication?room=" + encodedRoom;
        } catch (IllegalArgumentException ignored) {
            return targetPath;
        }
    }

    private record TaskCommentRef(String taskId, String subId, int ordinal) {}

    private static TaskCommentRef parseTaskCommentRef(NotificationEventRow row) {
        if (row == null || row.getEventId() == null) return null;
        String eventId = row.getEventId();
        boolean isSub;
        String prefix;
        if (eventId.startsWith("mention-comment:")) {
            isSub = false;
            prefix = "mention-comment:";
        } else if (eventId.startsWith("mention-sub-comment:")) {
            isSub = true;
            prefix = "mention-sub-comment:";
        } else {
            return null;
        }
        int lastColon = eventId.lastIndexOf(':');
        if (lastColon <= prefix.length()) return null;
        Long parsedOrdinal = parsePositiveLong(eventId.substring(lastColon + 1));
        if (parsedOrdinal == null || parsedOrdinal > Integer.MAX_VALUE) return null;
        int ordinal = parsedOrdinal.intValue();
        String body = eventId.substring(prefix.length(), lastColon);
        if (!isSub) {
            return body.isBlank() ? null : new TaskCommentRef(body, "", ordinal);
        }
        String taskId = queryParam(row.getTargetPath(), "task");
        String subId = queryParam(row.getTargetPath(), "sub");
        if (taskId == null || taskId.isBlank() || subId == null || subId.isBlank()) {
            int sep = body.indexOf(':');
            if (sep <= 0 || sep >= body.length() - 1) return null;
            taskId = body.substring(0, sep);
            subId = body.substring(sep + 1);
        }
        return new TaskCommentRef(taskId, subId, ordinal);
    }

    private static String resolveCommentId(TaskDetail detail, String subId, int ordinal) {
        List<CommentDto> comments;
        if (subId == null || subId.isBlank()) {
            comments = detail.comments();
        } else {
            if (detail.subs() == null) return null;
            comments = detail.subs().stream()
                    .filter(step -> step != null && subId.equals(step.id()))
                    .map(Step::comments)
                    .findFirst()
                    .orElse(null);
        }
        if (comments == null || ordinal < 1 || ordinal > comments.size()) return null;
        CommentDto comment = comments.get(ordinal - 1);
        return comment == null ? null : comment.id();
    }

    private static String queryParam(String targetPath, String name) {
        if (targetPath == null || targetPath.isBlank()) return null;
        try {
            String rawQuery = URI.create(targetPath).getRawQuery();
            if (rawQuery == null || rawQuery.isBlank()) return null;
            for (String pair : rawQuery.split("&")) {
                int eq = pair.indexOf('=');
                if (eq <= 0) continue;
                String key = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                if (name.equals(key)) {
                    return URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                }
            }
            return null;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    static NotificationEventDto.ThreadMentionDeepLink parseThreadMentionDeepLink(String targetPath) {
        if (targetPath == null || !targetPath.startsWith("/communication?")) return null;
        try {
            URI uri = URI.create(targetPath);
            String rawQuery = uri.getRawQuery();
            if (rawQuery == null || rawQuery.isBlank()) return null;
            String roomId = null;
            Long threadRootSeq = null;
            Long rootSeq = null;
            Long messageSeq = null;
            for (String pair : rawQuery.split("&")) {
                int eq = pair.indexOf('=');
                if (eq <= 0) continue;
                String key = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                String val = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                switch (key) {
                    case "room" -> {
                        if (!val.isBlank()) roomId = val;
                    }
                    case "threadRootSeq" -> threadRootSeq = parsePositiveLong(val);
                    case "rootSeq" -> rootSeq = parsePositiveLong(val);
                    case "messageSeq" -> messageSeq = parsePositiveLong(val);
                    default -> {}
                }
            }
            Long effectiveRoot = threadRootSeq != null ? threadRootSeq : rootSeq;
            if (roomId == null || effectiveRoot == null) return null;
            return new NotificationEventDto.ThreadMentionDeepLink(roomId, effectiveRoot, effectiveRoot, messageSeq);
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private static Long parsePositiveLong(String value) {
        if (value == null || !value.matches("[1-9]\\d*")) return null;
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private static boolean visible(NotificationEventRow row,
            cn.wayuwa.wao.dto.NotificationSettingsDto.PersonalPolicy policy) {
        return switch (row.getEventType()) {
            case "TASK_CREATED" -> false;
            case "TASK_COMPLETED" -> false;
            case "AI_RUN" -> "SUCCESS".equals(row.getSeverity())
                    ? policy.aiRunSuccess() : policy.aiRunFailure();
            case "LOGIN" -> false;
            case "INTERNAL" -> row.getEventId() != null && (row.getEventId().startsWith("mention-") || row.getEventId().startsWith("routine:"));
            default -> false;
        };
    }

    private MemberLoginUsageDto usageDto(MemberLoginUsageRow row) {
        return new MemberLoginUsageDto(row.getMemberId(), row.getMemberName(), row.getColor(),
                row.getCount7Days(), row.getCount30Days(), offset(row.getLastLoginAt()));
    }

    private static OffsetDateTime offset(LocalDateTime value) {
        return value == null ? null : value.atZone(ZONE).toOffsetDateTime();
    }
}
