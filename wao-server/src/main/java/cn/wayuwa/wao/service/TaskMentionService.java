package cn.wayuwa.wao.service;

import cn.wayuwa.wao.dto.CommentDto;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.dto.Step;
import cn.wayuwa.wao.dto.TaskDetail;
import cn.wayuwa.wao.mapper.TaskMentionMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.List;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

/** 维护 task_mention 物化索引，供通知中心免 JSON_TABLE 高效检索评论 @提及。 */
@Service
public class TaskMentionService {
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter SQL_DATETIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    private final TaskMentionMapper mapper;
    private final MemberService members;
    private final ObjectMapper json;

    public TaskMentionService(TaskMentionMapper mapper, MemberService members, ObjectMapper json) {
        this.mapper = mapper;
        this.members = members;
        this.json = json;
    }

    /** 同步某条任务的全部评论与子任务评论 @提及索引。 */
    public void sync(String taskId, TaskDetail detail) {
        if (!StringUtils.hasText(taskId)) return;
        mapper.deleteByTaskId(taskId);
        if (detail == null || !hasPotentialMention(detail)) return;
        List<MemberDto> directory = members.list().stream()
                .filter(member -> member != null && StringUtils.hasText(member.id()) && StringUtils.hasText(member.name()))
                .toList();
        if (directory.isEmpty()) return;

        List<CommentDto> comments = detail.comments() == null ? List.of() : detail.comments();
        for (int i = 0; i < comments.size(); i++) {
            indexComment(taskId, "", i + 1, comments.get(i), directory);
        }
        List<Step> subs = detail.subs() == null ? List.of() : detail.subs();
        for (Step sub : subs) {
            if (sub == null || !StringUtils.hasText(sub.id()) || sub.comments() == null || sub.comments().isEmpty()) {
                continue;
            }
            List<CommentDto> subComments = sub.comments();
            for (int i = 0; i < subComments.size(); i++) {
                indexComment(taskId, sub.id(), i + 1, subComments.get(i), directory);
            }
        }
    }

    /** 从持久化 detail_json 解析并同步 @提及索引（用于子任务迁移/提升等路径）。 */
    public void syncFromJson(String taskId, String detailJson) {
        if (!StringUtils.hasText(taskId)) return;
        if (!StringUtils.hasText(detailJson)) {
            mapper.deleteByTaskId(taskId);
            return;
        }
        try {
            sync(taskId, json.readValue(detailJson, TaskDetail.class));
        } catch (JsonProcessingException ignored) {
            mapper.deleteByTaskId(taskId);
        }
    }

    /** 任务删除时清理对应 @提及索引。 */
    public void delete(String taskId) {
        if (StringUtils.hasText(taskId)) {
            mapper.deleteByTaskId(taskId);
        }
    }

    private void indexComment(String taskId, String subId, int ordinal, CommentDto comment, List<MemberDto> directory) {
        if (comment == null || !StringUtils.hasText(comment.who()) || !StringUtils.hasText(comment.text())
                || !comment.text().contains("@")) {
            return;
        }
        LocalDateTime occurredAt = parseCommentTime(comment.time());
        String eventId = subId.isEmpty()
                ? "mention-comment:" + taskId + ":" + ordinal
                : "mention-sub-comment:" + taskId + ":" + subId + ":" + ordinal;
        for (MemberDto recipient : directory) {
            if (recipient.id().equals(comment.who())) continue;
            if (containsMention(comment.text(), recipient.name())) {
                mapper.insert(new TaskMentionMapper.Row(
                        recipient.id(),
                        eventId,
                        taskId,
                        subId,
                        ordinal,
                        comment.who(),
                        comment.text(),
                        occurredAt));
            }
        }
    }

    private static boolean hasPotentialMention(TaskDetail detail) {
        if (detail.comments() != null) {
            for (CommentDto comment : detail.comments()) {
                if (comment != null && comment.text() != null && comment.text().contains("@")) return true;
            }
        }
        if (detail.subs() != null) {
            for (Step sub : detail.subs()) {
                if (sub != null && sub.comments() != null) {
                    for (CommentDto comment : sub.comments()) {
                        if (comment != null && comment.text() != null && comment.text().contains("@")) return true;
                    }
                }
            }
        }
        return false;
    }

    /** 与原 SQL 的 LOCATE('@name', text) + 空白/标点/结尾边界判定保持一致。 */
    static boolean containsMention(String text, String memberName) {
        if (!StringUtils.hasText(text) || !StringUtils.hasText(memberName)) return false;
        String token = "@" + memberName;
        int from = 0;
        while (true) {
            int pos = text.indexOf(token, from);
            if (pos < 0) return false;
            int end = pos + token.length();
            if (end >= text.length() || isMentionBoundary(text.charAt(end))) {
                return true;
            }
            from = pos + 1;
        }
    }

    private static boolean isMentionBoundary(char ch) {
        if (Character.isWhitespace(ch)) return true;
        int type = Character.getType(ch);
        return type == Character.CONNECTOR_PUNCTUATION
                || type == Character.DASH_PUNCTUATION
                || type == Character.START_PUNCTUATION
                || type == Character.END_PUNCTUATION
                || type == Character.INITIAL_QUOTE_PUNCTUATION
                || type == Character.FINAL_QUOTE_PUNCTUATION
                || type == Character.OTHER_PUNCTUATION
                || type == Character.MATH_SYMBOL
                || type == Character.CURRENCY_SYMBOL
                || type == Character.MODIFIER_SYMBOL
                || type == Character.OTHER_SYMBOL;
    }

    static LocalDateTime parseCommentTime(String raw) {
        if (!StringUtils.hasText(raw)) return null;
        String trimmed = raw.trim();
        try {
            if (trimmed.length() >= 19) {
                String normalized = trimmed.substring(0, 19).replace('T', ' ');
                return LocalDateTime.parse(normalized, SQL_DATETIME);
            }
        } catch (DateTimeParseException ignored) {
            // Fall through to ISO OffsetDateTime parser.
        }
        try {
            return OffsetDateTime.parse(trimmed).atZoneSameInstant(ZONE).toLocalDateTime();
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }
}
