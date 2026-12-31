package cn.wayuwa.wao.service;

import cn.wayuwa.wao.dto.CommentDto;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * 幂等构建与剥离任务描述底部的「飞书工单同步信息」区块，并提供 Markdown → 飞书纯文本投影与主任务评论只读摘要。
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
    static final int MAX_LATEST_COMMENTS_COUNT = 5;
    static final int MAX_LATEST_COMMENTS_CHARS = 2_000;
    static final int MAX_SINGLE_COMMENT_CHARS = 300;
    static final String ANCHOR_TITLE = "飞书工单同步信息";
    private static final String TRUNCATED_SUFFIX = "\n...(已截断)";
    private static final String INLINE_TRUNCATED_SUFFIX = "...";
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter COMMENT_TIME_FORMAT = DateTimeFormatter.ofPattern("MM-dd HH:mm");

    private static final Pattern ANCHOR_LINE = Pattern.compile(
            "^\\s*(?:#{1,6}\\s+)?(?:\\*{2}|__)?飞书工单同步信息(?:\\*{2}|__)?\\s*$");
    private static final Pattern HORIZONTAL_RULE_LINE = Pattern.compile(
            "^\\s*(?:---+\\s*|\\*\\*\\*+\\s*|___+\\s*)$");
    // 仅吞并已知同步信息块字段前缀的列表项，避免误清用户在同步块下方紧邻手写的无序列表。
    private static final Pattern SYNC_BULLET_LINE = Pattern.compile(
            "^\\s*[-*+]\\s+(?:工单编号|问题类型|提交人|负责人（飞书）|预计工时|提交时间|完成时间（飞书参考）|飞书记录 ID|飞书记录)[：:].*$");

    private static final Pattern FENCE_LINE = Pattern.compile("^\\s*(?:```+|~~~+).*$");
    private static final Pattern TABLE_DELIM_LINE = Pattern.compile(
            "^\\s*\\|?(?:\\s*:?-{3,}:?\\s*\\|)+\\s*:?-{3,}:?\\s*\\|?\\s*$");
    private static final Pattern HEADING_LINE = Pattern.compile("^\\s*#{1,6}\\s+(.*?)(?:\\s+#+\\s*)?$");
    private static final Pattern BLOCKQUOTE_PREFIX = Pattern.compile("^\\s*(?:>\\s*)+");
    private static final Pattern TASK_ITEM_PREFIX = Pattern.compile("^(\\s*)[-*+]\\s+\\[([ xX])\\]\\s+");
    private static final Pattern UNORDERED_LIST_PREFIX = Pattern.compile("^(\\s*)[-*+]\\s+");
    private static final Pattern ORDERED_LIST_PREFIX = Pattern.compile("^(\\s*)(\\d+\\.)\\s+");

    private static final Pattern INLINE_CODE = Pattern.compile("`([^`\n]+)`");
    private static final Pattern MARKDOWN_IMAGE = Pattern.compile("!\\[([^\\]\\n]*)\\]\\(([^)\\s]+)(?:\\s+\"[^\"]*\")?\\)");
    private static final Pattern MARKDOWN_LINK = Pattern.compile("\\[([^\\]\\n]+)\\]\\(([^)\\s]+)(?:\\s+\"[^\"]*\")?\\)");
    private static final Pattern BOLD_DOUBLE = Pattern.compile("\\*\\*([^*\\n]+)\\*\\*|__([^_\\n]+)__");
    private static final Pattern STRIKE_DOUBLE = Pattern.compile("~~([^~\\n]+)~~");
    private static final Pattern ITALIC_STAR = Pattern.compile("(?<!\\*)\\*([^*\\s][^*\\n]*?[^*\\s]|[^*\\s])\\*(?!\\*)");
    private static final Pattern ITALIC_UNDERSCORE = Pattern.compile("(?<![\\p{L}\\p{N}_])_([^_\\s][^_\\n]*?[^_\\s]|[^_\\s])_(?![\\p{L}\\p{N}_])");
    private static final Pattern HTML_BR = Pattern.compile("(?i)<br\\s*/?>");
    private static final Pattern HTML_SIMPLE_TAG = Pattern.compile("</?(?:u|s|del|ins|mark|strong|em|b|i|span|sub|sup|p|div)(?:\\s+[^>]*)?>", Pattern.CASE_INSENSITIVE);
    private static final Pattern ESCAPED_MD_CHAR = Pattern.compile("\\\\([\\\\`*_{}\\[\\]()#+\\-.!|~])");
    private static final Pattern COMMENT_IMAGE_PATTERN = Pattern.compile("!\\[[^\\]\\n]*\\]\\([^)\\s]+(?:\\s+\"[^\"]*\")?\\)");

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

    public record CommentSummary(String latestCommentsText, String latestComment) {
        public static final CommentSummary EMPTY = new CommentSummary("", "");
    }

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
     * 提取底部同步信息块中的规范化字段行（统一 {@code - } 前缀），用于忽略 Tiptap 分隔线/列表符重排做语义比对。
     */
    public List<String> extractNormalizedSyncLines(String description) {
        if (description == null || description.isEmpty()) {
            return List.of();
        }
        String normalized = description.replace("\r\n", "\n").replace('\r', '\n');
        String[] lines = normalized.split("\n", -1);
        int anchorIndex = -1;
        for (int i = lines.length - 1; i >= 0; i--) {
            if (ANCHOR_LINE.matcher(lines[i]).matches()) {
                anchorIndex = i;
                break;
            }
        }
        if (anchorIndex < 0) {
            return List.of();
        }
        List<String> result = new ArrayList<>();
        for (int i = anchorIndex + 1; i < lines.length; i++) {
            String line = lines[i];
            if (line.trim().isEmpty()) {
                continue;
            }
            if (SYNC_BULLET_LINE.matcher(line).matches()) {
                String canonical = line.trim().replaceFirst("^[-*+]\\s+", "- ");
                result.add(canonical);
            } else {
                break;
            }
        }
        return result;
    }

    /**
     * 剥离同步块后将 WAO Markdown 任务描述转为干净可读的飞书纯文本。
     */
    public String toFeishuPlainText(String description) {
        String cleanMarkdown = stripSyncBlock(description);
        return markdownToPlainText(cleanMarkdown);
    }

    /**
     * 将标准 Markdown 转为适合飞书多维表格多行文本字段展示的干净纯文本。
     */
    public String markdownToPlainText(String markdown) {
        if (markdown == null || markdown.isEmpty()) {
            return "";
        }
        String normalized = markdown.replace("\r\n", "\n").replace('\r', '\n');
        String[] lines = normalized.split("\n", -1);
        List<String> out = new ArrayList<>(lines.length);
        boolean inCodeBlock = false;
        int i = 0;
        while (i < lines.length) {
            String line = lines[i];
            if (FENCE_LINE.matcher(line).matches()) {
                inCodeBlock = !inCodeBlock;
                i++;
                continue;
            }
            if (inCodeBlock) {
                out.add(stripTrailingSpaces(line));
                i++;
                continue;
            }
            // Markdown 表格：表头行 + 分隔行 + 后续表格行
            if (i + 1 < lines.length && isTableRow(line) && TABLE_DELIM_LINE.matcher(lines[i + 1]).matches()) {
                out.add(formatTableRow(line));
                i += 2;
                while (i < lines.length && isTableRow(lines[i]) && !lines[i].trim().isEmpty()) {
                    out.add(formatTableRow(lines[i]));
                    i++;
                }
                continue;
            }
            if (HORIZONTAL_RULE_LINE.matcher(line).matches()) {
                out.add("");
                i++;
                continue;
            }
            String processed = line;
            processed = BLOCKQUOTE_PREFIX.matcher(processed).replaceFirst("");
            Matcher heading = HEADING_LINE.matcher(processed);
            if (heading.matches()) {
                processed = renderInlineMarkdown(heading.group(1));
                out.add(stripTrailingSpaces(processed));
                i++;
                continue;
            }
            Matcher taskItem = TASK_ITEM_PREFIX.matcher(processed);
            if (taskItem.find()) {
                String indent = taskItem.group(1);
                String check = taskItem.group(2).equalsIgnoreCase("x") ? "x" : " ";
                String rest = processed.substring(taskItem.end());
                out.add(stripTrailingSpaces(indent + "- [" + check + "] " + renderInlineMarkdown(rest)));
                i++;
                continue;
            }
            Matcher ul = UNORDERED_LIST_PREFIX.matcher(processed);
            if (ul.find()) {
                String indent = ul.group(1);
                String rest = processed.substring(ul.end());
                out.add(stripTrailingSpaces(indent + "- " + renderInlineMarkdown(rest)));
                i++;
                continue;
            }
            Matcher ol = ORDERED_LIST_PREFIX.matcher(processed);
            if (ol.find()) {
                String indent = ol.group(1);
                String marker = ol.group(2);
                String rest = processed.substring(ol.end());
                out.add(stripTrailingSpaces(indent + marker + " " + renderInlineMarkdown(rest)));
                i++;
                continue;
            }
            out.add(stripTrailingSpaces(renderInlineMarkdown(processed)));
            i++;
        }
        return normalizePlainText(String.join("\n", out));
    }

    /**
     * 规范化纯文本用于跨端回声等价比对与哈希计算（统一换行、清理行尾空白、折叠多余空行）。
     */
    public String normalizePlainText(String text) {
        if (text == null || text.isEmpty()) {
            return "";
        }
        String unified = text.replace("\r\n", "\n").replace('\r', '\n');
        String[] rawLines = unified.split("\n", -1);
        StringBuilder sb = new StringBuilder(unified.length());
        int blankRun = 0;
        for (String raw : rawLines) {
            String trimmedLine = stripTrailingSpaces(raw);
            if (trimmedLine.trim().isEmpty()) {
                if (sb.length() == 0) {
                    continue;
                }
                blankRun++;
                if (blankRun <= 1) {
                    sb.append('\n');
                }
            } else {
                blankRun = 0;
                if (sb.length() > 0) {
                    sb.append('\n');
                }
                sb.append(trimmedLine);
            }
        }
        return sb.toString().strip();
    }

    /** 计算规范化纯文本的 SHA-256 十六进制摘要。 */
    public String plainTextHash(String text) {
        return sha256Hex(normalizePlainText(text));
    }

    /**
     * 格式化主任务最近 5 条评论为飞书只读纯文本摘要（按时间倒序、最新在前，图片转 {@code [图片]}）。
     */
    public CommentSummary formatLatestComments(List<CommentDto> comments, Function<String, String> memberNameResolver) {
        if (comments == null || comments.isEmpty()) {
            return CommentSummary.EMPTY;
        }
        record IndexedComment(int index, long epochMs, CommentDto dto) {}
        List<IndexedComment> valid = new ArrayList<>(comments.size());
        for (int idx = 0; idx < comments.size(); idx++) {
            CommentDto item = comments.get(idx);
            if (item == null || item.text() == null || item.text().trim().isEmpty()) {
                continue;
            }
            valid.add(new IndexedComment(idx, parseCommentEpochMs(item.time()), item));
        }
        if (valid.isEmpty()) {
            return CommentSummary.EMPTY;
        }
        // 按时间倒序（最新在前），时间戳缺失或相同时按原数组倒序（后追加的在前）。
        valid.sort(Comparator.comparingLong(IndexedComment::epochMs).reversed()
                .thenComparing(Comparator.comparingInt(IndexedComment::index).reversed()));

        int limit = Math.min(MAX_LATEST_COMMENTS_COUNT, valid.size());
        List<String> formattedLines = new ArrayList<>(limit);
        for (int i = 0; i < limit; i++) {
            CommentDto c = valid.get(i).dto();
            String timeLabel = formatCommentTime(c.time());
            String author = resolveAuthorName(c.who(), memberNameResolver);
            String cleanText = formatCommentBody(c.text());
            if (cleanText.isEmpty()) {
                continue;
            }
            String prefix = timeLabel.isEmpty() ? author + "：" : "[" + timeLabel + "] " + author + "：";
            formattedLines.add(prefix + cleanText);
        }
        if (formattedLines.isEmpty()) {
            return CommentSummary.EMPTY;
        }

        String latestComment = truncateInline(formattedLines.get(0), MAX_SINGLE_COMMENT_CHARS);
        String combined = String.join("\n", formattedLines);
        if (combined.length() > MAX_LATEST_COMMENTS_CHARS) {
            combined = truncateCharsSafely(combined, MAX_LATEST_COMMENTS_CHARS - TRUNCATED_SUFFIX.length())
                    + TRUNCATED_SUFFIX;
        }
        return new CommentSummary(combined, latestComment);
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

    private static boolean isTableRow(String line) {
        return line != null && line.contains("|");
    }

    private static String formatTableRow(String line) {
        String trimmed = line.trim();
        if (trimmed.startsWith("|")) {
            trimmed = trimmed.substring(1);
        }
        if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        String[] rawCells = trimmed.split("(?<!\\\\)\\|", -1);
        List<String> cells = new ArrayList<>(rawCells.length);
        for (String cell : rawCells) {
            cells.add(renderInlineMarkdown(cell.replace("\\|", "|").trim()));
        }
        return String.join(" | ", cells);
    }

    private static String renderInlineMarkdown(String text) {
        if (text == null || text.isEmpty()) {
            return "";
        }
        // 先保护行内代码段，避免代码内容里的 * / _ / [] 被误删。
        List<String> codeTokens = new ArrayList<>();
        Matcher codeMatcher = INLINE_CODE.matcher(text);
        StringBuilder protectedText = new StringBuilder();
        while (codeMatcher.find()) {
            String placeholder = "\u0000CODE" + codeTokens.size() + "\u0000";
            codeTokens.add(codeMatcher.group(1));
            codeMatcher.appendReplacement(protectedText, Matcher.quoteReplacement(placeholder));
        }
        codeMatcher.appendTail(protectedText);

        String s = protectedText.toString();
        s = HTML_BR.matcher(s).replaceAll("\n");

        // 图片：![alt](url) -> [图片: alt] 或 [图片]
        Matcher imgMatcher = MARKDOWN_IMAGE.matcher(s);
        StringBuilder afterImg = new StringBuilder();
        while (imgMatcher.find()) {
            String alt = imgMatcher.group(1) == null ? "" : imgMatcher.group(1).trim();
            String replacement = (alt.isEmpty() || "图片".equals(alt)) ? "[图片]" : "[图片: " + alt + "]";
            imgMatcher.appendReplacement(afterImg, Matcher.quoteReplacement(replacement));
        }
        imgMatcher.appendTail(afterImg);
        s = afterImg.toString();

        // 链接：[text](url) -> text (url) 或 text
        Matcher linkMatcher = MARKDOWN_LINK.matcher(s);
        StringBuilder afterLink = new StringBuilder();
        while (linkMatcher.find()) {
            String label = linkMatcher.group(1).trim();
            String url = linkMatcher.group(2).trim();
            String replacement;
            if (label.isEmpty() || label.equals(url)) {
                replacement = url;
            } else if (url.startsWith("http://") || url.startsWith("https://")) {
                replacement = label + " (" + url + ")";
            } else {
                replacement = label;
            }
            linkMatcher.appendReplacement(afterLink, Matcher.quoteReplacement(replacement));
        }
        linkMatcher.appendTail(afterLink);
        s = afterLink.toString();

        s = HTML_SIMPLE_TAG.matcher(s).replaceAll("");
        s = BOLD_DOUBLE.matcher(s).replaceAll(mr -> mr.group(1) != null ? Matcher.quoteReplacement(mr.group(1))
                : Matcher.quoteReplacement(mr.group(2)));
        s = STRIKE_DOUBLE.matcher(s).replaceAll("$1");
        s = ITALIC_STAR.matcher(s).replaceAll("$1");
        s = ITALIC_UNDERSCORE.matcher(s).replaceAll("$1");
        s = ESCAPED_MD_CHAR.matcher(s).replaceAll("$1");

        // 还原行内代码内容（去掉反引号）
        for (int idx = 0; idx < codeTokens.size(); idx++) {
            s = s.replace("\u0000CODE" + idx + "\u0000", codeTokens.get(idx));
        }
        return s;
    }

    private static String formatCommentBody(String raw) {
        if (raw == null || raw.isEmpty()) {
            return "";
        }
        String unified = raw.replace("\r\n", "\n").replace('\r', '\n');
        String replaced = COMMENT_IMAGE_PATTERN.matcher(unified).replaceAll("[图片]");
        String[] lines = replaced.split("\n");
        List<String> parts = new ArrayList<>();
        for (String line : lines) {
            String trimmed = line.trim();
            if (!trimmed.isEmpty()) {
                parts.add(trimmed);
            }
        }
        return String.join(" ", parts);
    }

    private static long parseCommentEpochMs(String raw) {
        if (raw == null || raw.isBlank()) {
            return Long.MIN_VALUE;
        }
        String trimmed = raw.trim();
        try {
            return OffsetDateTime.parse(trimmed).toInstant().toEpochMilli();
        } catch (DateTimeParseException ignored) {
            // try next
        }
        try {
            return Instant.parse(trimmed).toEpochMilli();
        } catch (DateTimeParseException ignored) {
            // try next
        }
        try {
            return LocalDateTime.parse(trimmed).atZone(SHANGHAI).toInstant().toEpochMilli();
        } catch (DateTimeParseException ignored) {
            return Long.MIN_VALUE;
        }
    }

    private static String formatCommentTime(String raw) {
        long epochMs = parseCommentEpochMs(raw);
        if (epochMs == Long.MIN_VALUE) {
            return "";
        }
        return Instant.ofEpochMilli(epochMs).atZone(SHANGHAI).format(COMMENT_TIME_FORMAT);
    }

    private static String resolveAuthorName(String who, Function<String, String> resolver) {
        if (who == null || who.isBlank()) {
            return "未知成员";
        }
        String trimmed = who.trim();
        if (resolver != null) {
            String resolved = resolver.apply(trimmed);
            if (resolved != null && !resolved.isBlank()) {
                return resolved.trim();
            }
        }
        return trimmed;
    }

    private static String truncateInline(String input, int maxChars) {
        if (input == null) return "";
        if (input.length() <= maxChars) return input;
        if (maxChars <= INLINE_TRUNCATED_SUFFIX.length()) {
            return truncateCharsSafely(input, maxChars);
        }
        return truncateCharsSafely(input, maxChars - INLINE_TRUNCATED_SUFFIX.length()) + INLINE_TRUNCATED_SUFFIX;
    }

    private static String stripTrailingSpaces(String line) {
        int end = line.length();
        while (end > 0 && (line.charAt(end - 1) == ' ' || line.charAt(end - 1) == '\t')) {
            end--;
        }
        return line.substring(0, end);
    }

    private static String sha256Hex(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest((value == null ? "" : value).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("JVM 缺少 SHA-256", impossible);
        }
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
