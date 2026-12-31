package cn.wayuwa.wao.service;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * 幂等构建与剥离任务描述底部的「飞书工单同步信息」区块。
 *
 * <p>WAO 前端使用 Tiptap {@code @tiptap/markdown} 编辑任务描述，原始 HTML 注释在编辑保存时会被剥离。
 * 本组件使用标准 Markdown 分隔线与显式粗体标题（{@code **飞书工单同步信息**}）+ 列表项作为锚点，
 * 在多次更新或经 WAO 编辑器重新序列化（{@code ---}/{@code ***}、{@code -}/{@code *}、松散列表）后
 * 仍可稳定识别并原地替换，不会重复叠加，也不吞掉用户在同步块之外手写的正文。
 */
@Component
public class ExternalTaskSyncDescriptionFormatter {

    static final int MAX_DESCRIPTION_CHARS = 20_000;
    static final int MAX_META_VALUE_CHARS = 400;
    static final String ANCHOR_TITLE = "飞书工单同步信息";
    private static final String TRUNCATED_SUFFIX = "\n...(已截断)";

    private static final Pattern ANCHOR_LINE = Pattern.compile(
            "^\\s*(?:#{1,6}\\s+)?(?:\\*{2}|__)?飞书工单同步信息(?:\\*{2}|__)?\\s*$");
    private static final Pattern HORIZONTAL_RULE_LINE = Pattern.compile(
            "^\\s*(?:---+\\s*|\\*\\*\\*+\\s*|___+\\s*)$");
    // 仅吞并已知同步信息块字段前缀的列表项，避免误清用户在同步块下方紧邻手写的无序列表。
    private static final Pattern SYNC_BULLET_LINE = Pattern.compile(
            "^\\s*[-*+]\\s+(?:工单编号|问题类型|提交人|负责人（飞书）|预计工时|提交时间|完成时间（飞书参考）|飞书记录 ID|飞书记录)[：:].*$");

    public record SyncMetadata(
            String ticketNo,
            String issueType,
            String submittedBy,
            String assignee,
            String effortDays,
            String submittedAtDisplay,
            String completedAtDisplay,
            String recordUrl,
            String recordId
    ) {}

    /**
     * 从已有任务描述中剥离底部的飞书同步信息块，保留用户在同步块之外编写的正文。
     */
    public String stripSyncBlock(String description) {
        if (description == null || description.isEmpty()) {
            return "";
        }
        String current = description.replace("\r\n", "\n").replace('\r', '\n');
        // 防御极端历史重复块，最多剥离 5 次。
        for (int pass = 0; pass < 5; pass++) {
            String stripped = stripLastSyncBlockOnce(current);
            if (stripped.equals(current)) {
                break;
            }
            current = stripped;
        }
        return current.trim();
    }

    /**
     * 将正文与最新飞书工单同步信息块合并，严格满足 20000 字符上限（优先完整保留同步块）。
     */
    public String merge(String body, SyncMetadata meta) {
        String cleanBody = stripSyncBlock(body);
        String syncBlock = renderSyncBlock(meta);
        if (syncBlock.isEmpty()) {
            return truncateCharsSafely(cleanBody, MAX_DESCRIPTION_CHARS);
        }
        if (cleanBody.isEmpty()) {
            return truncateCharsSafely(syncBlock, MAX_DESCRIPTION_CHARS);
        }
        String separator = "\n\n---\n\n";
        int combinedLength = cleanBody.length() + separator.length() + syncBlock.length();
        if (combinedLength <= MAX_DESCRIPTION_CHARS) {
            return cleanBody + separator + syncBlock;
        }
        int maxBodyChars = MAX_DESCRIPTION_CHARS - separator.length() - syncBlock.length();
        if (maxBodyChars <= TRUNCATED_SUFFIX.length()) {
            return truncateCharsSafely(syncBlock, MAX_DESCRIPTION_CHARS);
        }
        String truncatedBody = truncateCharsSafely(cleanBody, maxBodyChars - TRUNCATED_SUFFIX.length())
                + TRUNCATED_SUFFIX;
        return truncatedBody + separator + syncBlock;
    }

    private String renderSyncBlock(SyncMetadata meta) {
        if (meta == null) return "";
        List<String> lines = new ArrayList<>();
        addLine(lines, "工单编号", meta.ticketNo());
        addLine(lines, "问题类型", meta.issueType());
        addLine(lines, "提交人", meta.submittedBy());
        addLine(lines, "负责人（飞书）", meta.assignee());
        if (hasText(meta.effortDays())) {
            String effort = sanitizeSingleLine(meta.effortDays());
            if (!effort.isEmpty()) {
                boolean numericOnly = effort.matches("^\\d+(?:\\.\\d+)?$");
                lines.add("- 预计工时：" + (numericOnly ? effort + " 天" : effort));
            }
        }
        addLine(lines, "提交时间", meta.submittedAtDisplay());
        addLine(lines, "完成时间（飞书参考）", meta.completedAtDisplay());
        if (hasText(meta.recordUrl())) {
            String url = sanitizeUrlForMarkdown(meta.recordUrl());
            if (!url.isEmpty()) {
                lines.add("- 飞书记录：[查看原工单](" + url + ")");
            }
        }
        addLine(lines, "飞书记录 ID", meta.recordId());
        if (lines.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        sb.append("**").append(ANCHOR_TITLE).append("**\n\n");
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) sb.append('\n');
            sb.append(lines.get(i));
        }
        return sb.toString();
    }

    private static void addLine(List<String> lines, String label, String value) {
        if (!hasText(value)) return;
        String clean = sanitizeSingleLine(value);
        if (!clean.isEmpty()) {
            lines.add("- " + label + "：" + clean);
        }
    }

    private static String sanitizeSingleLine(String raw) {
        String collapsed = raw.replace('\r', ' ').replace('\n', ' ').replace('\t', ' ').trim();
        return truncateCharsSafely(collapsed, MAX_META_VALUE_CHARS);
    }

    private static String sanitizeUrlForMarkdown(String raw) {
        String trimmed = raw.trim();
        if (trimmed.contains(")") || trimmed.contains("(") || trimmed.contains("\n") || trimmed.contains("\r")) {
            trimmed = trimmed.replace("(", "%28").replace(")", "%29")
                    .replace("\r", "").replace("\n", "");
        }
        return trimmed;
    }

    private static String stripLastSyncBlockOnce(String text) {
        String[] lines = text.split("\n", -1);
        int anchorIndex = -1;
        for (int i = lines.length - 1; i >= 0; i--) {
            if (ANCHOR_LINE.matcher(lines[i]).matches()) {
                anchorIndex = i;
                break;
            }
        }
        if (anchorIndex < 0) {
            return text;
        }

        int start = anchorIndex;
        int cursor = anchorIndex - 1;
        while (cursor >= 0 && lines[cursor].trim().isEmpty()) {
            cursor--;
        }
        if (cursor >= 0 && HORIZONTAL_RULE_LINE.matcher(lines[cursor]).matches()) {
            start = cursor;
            cursor--;
            while (cursor >= 0 && lines[cursor].trim().isEmpty()) {
                start = cursor;
                cursor--;
            }
        } else {
            while (start > 0 && lines[start - 1].trim().isEmpty()) {
                start--;
            }
        }

        int end = anchorIndex + 1;
        while (end < lines.length) {
            String line = lines[end];
            if (line.trim().isEmpty()) {
                end++;
                continue;
            }
            if (SYNC_BULLET_LINE.matcher(line).matches()) {
                end++;
                continue;
            }
            break;
        }

        String prefix = joinLines(lines, 0, start).stripTrailing();
        String suffix = joinLines(lines, end, lines.length).stripLeading();
        if (prefix.isEmpty()) return suffix;
        if (suffix.isEmpty()) return prefix;
        return prefix + "\n\n" + suffix;
    }

    private static String joinLines(String[] lines, int from, int to) {
        if (from >= to) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = from; i < to; i++) {
            if (i > from) sb.append('\n');
            sb.append(lines[i]);
        }
        return sb.toString();
    }

    private static boolean hasText(String value) {
        return value != null && !value.trim().isEmpty();
    }

    private static String truncateCharsSafely(String input, int maxChars) {
        if (input == null) return "";
        if (input.length() <= maxChars) return input;
        if (maxChars <= 0) return "";
        int end = maxChars;
        if (Character.isHighSurrogate(input.charAt(end - 1))) {
            end--;
        }
        return input.substring(0, end);
    }
}
