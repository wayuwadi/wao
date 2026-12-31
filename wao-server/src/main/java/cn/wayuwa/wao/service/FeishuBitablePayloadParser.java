package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import com.fasterxml.jackson.databind.JsonNode;
import java.math.BigDecimal;
import java.net.URI;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * 飞书多维表格自动化入站 JSON 载荷的多态容错解析器。
 *
 * <p>飞书「发送 HTTP 请求」动态引用字段时可能输出字符串、字符串数组、人员对象数组、
 * 富文本段数组、超链接对象、单选对象、秒/毫秒时间戳或格式化日期字符串，本类统一归一化。
 */
@Component
public class FeishuBitablePayloadParser {

    static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    static final String DEFAULT_SOURCE_TYPE = "feishu_bitable";
    static final String DEFAULT_SOURCE_TABLE_ID = "default";
    static final int MAX_TITLE_CODE_POINTS = 200;
    static final int MAX_RECORD_URL_LENGTH = 2048;

    private static final Pattern SOURCE_TYPE_PATTERN = Pattern.compile("^[a-z0-9_-]{1,32}$");
    private static final Pattern PRIORITY_PREFIX_PATTERN = Pattern.compile("^(?i)(P[0-3])(?:$|[^A-Za-z0-9].*)$");
    private static final Pattern DIGITS_PATTERN = Pattern.compile("^\\d+(?:\\.0+)?$");

    private static final Map<String, String> STATUS_MAP = Map.ofEntries(
            Map.entry("待处理", "待办"),
            Map.entry("处理中", "进行中"),
            Map.entry("待确认", "待验证"),
            Map.entry("已完成", "已完成"),
            Map.entry("待办", "待办"),
            Map.entry("收集中", "收集中"),
            Map.entry("进行中", "进行中"),
            Map.entry("AI 进行中", "AI 进行中"),
            Map.entry("待验证", "待验证")
    );

    private static final Map<String, String> LEGACY_PRIORITY_MAP = Map.of(
            "高", "P0",
            "中", "P1",
            "低", "P3"
    );

    private static final List<DateTimeFormatter> LOCAL_DATE_TIME_FORMATTERS = List.of(
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"),
            DateTimeFormatter.ofPattern("yyyy/MM/dd HH:mm:ss"),
            DateTimeFormatter.ofPattern("yyyy/MM/dd HH:mm"),
            DateTimeFormatter.ofPattern("yyyy-M-d H:mm:ss"),
            DateTimeFormatter.ofPattern("yyyy-M-d H:mm"),
            DateTimeFormatter.ofPattern("yyyy/M/d H:mm:ss"),
            DateTimeFormatter.ofPattern("yyyy/M/d H:mm"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS")
    );

    private static final List<DateTimeFormatter> LOCAL_DATE_FORMATTERS = List.of(
            DateTimeFormatter.ofPattern("yyyy-MM-dd"),
            DateTimeFormatter.ofPattern("yyyy/MM/dd"),
            DateTimeFormatter.ofPattern("yyyy-M-d"),
            DateTimeFormatter.ofPattern("yyyy/M/d")
    );

    private static final DateTimeFormatter DISPLAY_DATE_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final DateTimeFormatter DISPLAY_DATE_ONLY = DateTimeFormatter.ofPattern("yyyy-MM-dd");

    private static final Set<String> ALLOWED_URL_SCHEMES = Set.of("http", "https");

    public record ParsedPayload(
            String projectId,
            String sourceType,
            String sourceTableId,
            boolean sourceTableIdExplicit,
            String recordId,
            String ticketNo,
            String title,
            boolean descriptionProvided,
            String description,
            String status,
            String priority,
            boolean dueProvided,
            String due,
            String issueType,
            String submittedBy,
            String assignee,
            String effortDays,
            String submittedAtDisplay,
            String completedAtDisplay,
            String recordUrl,
            Long updatedAtMs
    ) {}

    public ParsedPayload parse(JsonNode body) {
        if (body == null || !body.isObject()) {
            throw new BadRequestException("请求体必须是合法的 JSON 对象");
        }

        String projectId = normalizeIdentifier(extractScalar(field(body, "project_id", "projectId")), 64, "project_id");

        String rawSourceType = extractScalar(field(body, "source_type", "sourceType"));
        String sourceType = rawSourceType == null ? DEFAULT_SOURCE_TYPE : rawSourceType.toLowerCase(Locale.ROOT);
        if (!SOURCE_TYPE_PATTERN.matcher(sourceType).matches()) {
            throw new BadRequestException("source_type 仅允许 1-32 位小写字母、数字、下划线或连字符");
        }

        String rawTableId = extractScalar(field(body, "source_table_id", "sourceTableId"));
        boolean sourceTableIdExplicit = rawTableId != null;
        String sourceTableId = rawTableId == null ? DEFAULT_SOURCE_TABLE_ID
                : normalizeIdentifier(rawTableId, 128, "source_table_id");

        String recordId = normalizeIdentifier(extractScalar(field(body, "record_id", "recordId")), 128, "record_id");
        String ticketNo = normalizeIdentifier(extractScalar(field(body, "ticket_no", "ticketNo")), 128, "ticket_no");
        if (recordId == null && ticketNo == null) {
            throw new BadRequestException("record_id 与 ticket_no 至少需要提供一个非空值");
        }

        String rawTitle = extractTitle(body.get("title"));
        String title = rawTitle == null ? null : truncateCodePoints(rawTitle, MAX_TITLE_CODE_POINTS);

        JsonNode descNode = field(body, "description", "desc");
        boolean descriptionProvided = descNode != null && !descNode.isNull();
        String description = descriptionProvided ? extractDescription(descNode) : null;

        String status = parseStatus(extractScalar(body.get("status")));
        String priority = parsePriority(extractScalar(body.get("priority")));

        boolean dueProvided = hasField(body, "due", "due_date", "dueDate");
        String due = dueProvided ? parseDueDate(field(body, "due", "due_date", "dueDate")) : null;

        String issueType = extractMultiValue(field(body, "issue_type", "issueType"));
        String submittedBy = extractMultiValue(field(body, "submitted_by", "submittedBy"));
        String assignee = extractMultiValue(field(body, "assignee", "owner_name", "ownerName"));
        String effortDays = extractEffortDays(field(body, "effort_days", "effortDays"));
        String submittedAtDisplay = formatDisplayTimestamp(field(body, "submitted_at", "submittedAt"));
        String completedAtDisplay = formatDisplayTimestamp(field(body, "completed_at", "completedAt"));
        String recordUrl = sanitizeHttpUrl(extractUrl(field(body, "record_url", "recordUrl")));
        Long updatedAtMs = parseUpdatedAt(field(body, "updated_at", "updatedAt"));

        return new ParsedPayload(
                projectId,
                sourceType,
                sourceTableId,
                sourceTableIdExplicit,
                recordId,
                ticketNo,
                title,
                descriptionProvided,
                description,
                status,
                priority,
                dueProvided,
                due,
                issueType,
                submittedBy,
                assignee,
                effortDays,
                submittedAtDisplay,
                completedAtDisplay,
                recordUrl,
                updatedAtMs
        );
    }

    private static boolean hasField(JsonNode body, String... names) {
        for (String name : names) {
            if (body.has(name)) {
                return true;
            }
        }
        return false;
    }

    static String parseDueDate(JsonNode node) {
        if (node == null || node.isNull()) {
            return "";
        }
        if (node.isArray() && node.isEmpty()) {
            return "";
        }
        ParsedTimestamp ts = parseTimestamp(node);
        if (ts != null) {
            return Instant.ofEpochMilli(ts.epochMillis()).atZone(SHANGHAI).format(DISPLAY_DATE_ONLY);
        }
        String raw = extractScalar(node);
        if (raw == null || raw.isBlank()) {
            return "";
        }
        throw new BadRequestException("due 日期格式无效：" + raw + "（支持 yyyy-MM-dd、时间戳或空值清空）");
    }

    private static JsonNode field(JsonNode body, String... names) {
        JsonNode fallbackNull = null;
        for (String name : names) {
            if (body.has(name)) {
                JsonNode node = body.get(name);
                if (node != null && !node.isNull()) {
                    return node;
                }
                if (fallbackNull == null) {
                    fallbackNull = node;
                }
            }
        }
        return fallbackNull;
    }

    private static String normalizeIdentifier(String value, int maxLength, String fieldName) {
        if (value == null) return null;
        String trimmed = value.trim();
        if (trimmed.isEmpty()) return null;
        if (trimmed.length() > maxLength) {
            throw new BadRequestException(fieldName + " 长度不能超过 " + maxLength + " 字符");
        }
        for (int i = 0; i < trimmed.length(); i++) {
            if (Character.isISOControl(trimmed.charAt(i))) {
                throw new BadRequestException(fieldName + " 不能包含控制字符");
            }
        }
        return trimmed;
    }

    static String parseStatus(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        String mapped = STATUS_MAP.get(trimmed);
        if (mapped != null) return mapped;
        throw new BadRequestException("不支持的 status 值：" + trimmed
                + "（支持：待处理、处理中、待确认、已完成，或 WAO 状态 待办、收集中、进行中、AI 进行中、待验证、已完成）");
    }

    static String parsePriority(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        Matcher matcher = PRIORITY_PREFIX_PATTERN.matcher(trimmed);
        if (matcher.matches()) {
            return matcher.group(1).toUpperCase(Locale.ROOT);
        }
        String legacy = LEGACY_PRIORITY_MAP.get(trimmed);
        if (legacy != null) return legacy;
        throw new BadRequestException("不支持的 priority 值：" + trimmed
                + "（支持：P0、P1、P2、P3 及带说明前缀，或兼容值 高、中、低）");
    }

    static String sanitizeHttpUrl(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > MAX_RECORD_URL_LENGTH) return null;
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (Character.isWhitespace(c) || Character.isISOControl(c)) {
                return null;
            }
        }
        try {
            URI uri = URI.create(trimmed);
            String scheme = uri.getScheme();
            if (scheme == null || !ALLOWED_URL_SCHEMES.contains(scheme.toLowerCase(Locale.ROOT))) {
                return null;
            }
            if (uri.getHost() == null || uri.getHost().isBlank()) {
                return null;
            }
            return trimmed;
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }

    private static String extractTitle(JsonNode node) {
        if (node == null || node.isNull()) return null;
        String raw;
        if (node.isArray()) {
            if (node.isEmpty()) return null;
            raw = isRichTextSegmentArray(node)
                    ? joinRichTextSegments(node)
                    : joinArrayParts(node, " ");
        } else {
            raw = extractNodeText(node, false);
        }
        if (raw == null) return null;
        String collapsed = raw.replace('\r', ' ').replace('\n', ' ').trim();
        return collapsed.isEmpty() ? null : collapsed;
    }

    private static String extractDescription(JsonNode node) {
        if (node == null || node.isNull()) return "";
        String raw;
        if (node.isArray()) {
            if (node.isEmpty()) return "";
            raw = isRichTextSegmentArray(node)
                    ? joinRichTextSegments(node)
                    : joinArrayParts(node, "\n");
        } else {
            raw = extractNodeText(node, false);
        }
        if (raw == null) return "";
        return raw.replace("\r\n", "\n").replace('\r', '\n');
    }

    private static String extractScalar(JsonNode node) {
        if (node == null || node.isNull()) return null;
        if (node.isArray()) {
            if (node.isEmpty()) return null;
            if (isRichTextSegmentArray(node)) {
                String text = joinRichTextSegments(node).trim();
                return text.isEmpty() ? null : text;
            }
            for (JsonNode item : node) {
                String extracted = extractScalar(item);
                if (extracted != null) return extracted;
            }
            return null;
        }
        String text = extractNodeText(node, false);
        if (text == null) return null;
        String trimmed = text.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String extractUrl(JsonNode node) {
        if (node == null || node.isNull()) return null;
        if (node.isArray()) {
            for (JsonNode item : node) {
                String extracted = extractUrl(item);
                if (extracted != null) return extracted;
            }
            return null;
        }
        String text = extractNodeText(node, true);
        if (text == null) return null;
        String trimmed = text.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String extractMultiValue(JsonNode node) {
        if (node == null || node.isNull()) return null;
        if (node.isArray()) {
            if (node.isEmpty()) return null;
            if (isRichTextSegmentArray(node)) {
                String text = joinRichTextSegments(node).trim();
                return text.isEmpty() ? null : text;
            }
            List<String> parts = new ArrayList<>();
            for (JsonNode item : node) {
                String val = extractMultiValue(item);
                if (val != null && !parts.contains(val)) {
                    parts.add(val);
                }
            }
            return parts.isEmpty() ? null : String.join(", ", parts);
        }
        String text = extractNodeText(node, false);
        if (text == null) return null;
        String trimmed = text.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String extractEffortDays(JsonNode node) {
        if (node == null || node.isNull()) return null;
        if (node.isNumber()) {
            return formatDecimal(node.decimalValue());
        }
        String raw = extractScalar(node);
        if (raw == null) return null;
        try {
            return formatDecimal(new BigDecimal(raw));
        } catch (NumberFormatException ignored) {
            return raw;
        }
    }

    private static String formatDecimal(BigDecimal value) {
        BigDecimal normalized = value.stripTrailingZeros();
        return normalized.scale() < 0
                ? normalized.setScale(0).toPlainString()
                : normalized.toPlainString();
    }

    private static boolean isRichTextSegmentArray(JsonNode array) {
        if (!array.isArray() || array.isEmpty()) return false;
        boolean sawTextObject = false;
        for (JsonNode item : array) {
            if (!item.isObject()) return false;
            // 飞书多选选项对象通常带 id 字段（如 {"id":"opt1","text":"A"}），应按多值逗号分隔而非富文本直接拼接。
            if (item.has("id")) return false;
            if (item.has("text") && item.get("text").isTextual()) {
                sawTextObject = true;
            } else if (!item.has("link") && !item.has("mention")) {
                return false;
            }
        }
        return sawTextObject;
    }

    private static String joinRichTextSegments(JsonNode array) {
        StringBuilder sb = new StringBuilder();
        for (JsonNode item : array) {
            if (item.has("text") && item.get("text").isTextual()) {
                sb.append(item.get("text").asText());
            } else if (item.has("link") && item.get("link").isTextual()) {
                sb.append(item.get("link").asText());
            }
        }
        return sb.toString();
    }

    private static String joinArrayParts(JsonNode array, String delimiter) {
        List<String> parts = new ArrayList<>();
        for (JsonNode item : array) {
            String value = extractNodeText(item, false);
            if (value != null && !value.isBlank()) {
                parts.add(value.trim());
            }
        }
        return String.join(delimiter, parts);
    }

    private static String extractNodeText(JsonNode node, boolean preferUrl) {
        if (node == null || node.isNull()) return null;
        if (node.isTextual()) return node.asText();
        if (node.isNumber() || node.isBoolean()) return node.asText();
        if (node.isObject()) {
            String[] keys = preferUrl
                    ? new String[]{"link", "url", "href", "text", "value"}
                    : new String[]{"name", "text", "en_name", "display_name", "nickname", "label", "title", "value", "link", "url", "email", "id"};
            for (String key : keys) {
                JsonNode child = node.get(key);
                if (child != null && child.isTextual() && !child.asText().isBlank()) {
                    return child.asText();
                }
            }
            // 兼容空 text 的富文本节点或嵌套单值
            for (String key : keys) {
                JsonNode child = node.get(key);
                if (child != null && (child.isNumber() || child.isBoolean())) {
                    return child.asText();
                }
            }
        }
        return null;
    }

    private static Long parseUpdatedAt(JsonNode node) {
        if (node == null || node.isNull()) return null;
        ParsedTimestamp ts = parseTimestamp(node);
        if (ts == null) {
            String raw = extractScalar(node);
            if (raw == null) return null;
            throw new BadRequestException("updated_at 时间格式无效：" + raw);
        }
        return ts.epochMillis();
    }

    private static String formatDisplayTimestamp(JsonNode node) {
        if (node == null || node.isNull()) return null;
        ParsedTimestamp ts = parseTimestamp(node);
        if (ts != null) {
            ZonedDateTime zoned = Instant.ofEpochMilli(ts.epochMillis()).atZone(SHANGHAI);
            return ts.dateOnly() ? zoned.format(DISPLAY_DATE_ONLY) : zoned.format(DISPLAY_DATE_TIME);
        }
        return extractScalar(node);
    }

    private record ParsedTimestamp(long epochMillis, boolean dateOnly) {}

    private static ParsedTimestamp parseTimestamp(JsonNode node) {
        if (node == null || node.isNull()) return null;
        if (node.isArray()) {
            for (JsonNode item : node) {
                ParsedTimestamp parsed = parseTimestamp(item);
                if (parsed != null) return parsed;
            }
            return null;
        }
        if (node.isNumber()) {
            return parseNumericEpoch(node.longValue());
        }
        String raw = extractNodeText(node, false);
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;

        if (DIGITS_PATTERN.matcher(trimmed).matches()) {
            try {
                long value = new BigDecimal(trimmed).longValueExact();
                return parseNumericEpoch(value);
            } catch (ArithmeticException | NumberFormatException ignored) {
                return null;
            }
        }

        try {
            return new ParsedTimestamp(Instant.parse(trimmed).toEpochMilli(), false);
        } catch (DateTimeParseException ignored) {
            // fall through
        }
        try {
            return new ParsedTimestamp(OffsetDateTime.parse(trimmed).toInstant().toEpochMilli(), false);
        } catch (DateTimeParseException ignored) {
            // fall through
        }
        for (DateTimeFormatter formatter : LOCAL_DATE_TIME_FORMATTERS) {
            try {
                LocalDateTime dt = LocalDateTime.parse(trimmed, formatter);
                return new ParsedTimestamp(dt.atZone(SHANGHAI).toInstant().toEpochMilli(), false);
            } catch (DateTimeParseException ignored) {
                // try next
            }
        }
        for (DateTimeFormatter formatter : LOCAL_DATE_FORMATTERS) {
            try {
                LocalDate d = LocalDate.parse(trimmed, formatter);
                return new ParsedTimestamp(d.atStartOfDay(SHANGHAI).toInstant().toEpochMilli(), true);
            } catch (DateTimeParseException ignored) {
                // try next
            }
        }
        return null;
    }

    private static ParsedTimestamp parseNumericEpoch(long value) {
        if (value <= 0) return null;
        long millis = value < 100_000_000_000L ? value * 1000L : value;
        return new ParsedTimestamp(millis, false);
    }

    static String truncateCodePoints(String input, int maxCodePoints) {
        if (input == null) return null;
        if (input.codePointCount(0, input.length()) <= maxCodePoints) {
            return input;
        }
        int endIndex = input.offsetByCodePoints(0, maxCodePoints);
        return input.substring(0, endIndex);
    }
}
