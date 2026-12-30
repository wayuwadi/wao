package cn.wayuwa.wao.service;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 聊天富文本白名单安全清洗器（锁定协议 {@code chat-richtext-md-v1}）。
 *
 * <p>仅放行约定标签与安全语义属性，严格剥离任意 {@code style}、{@code script}、{@code iframe}、
 * {@code on*} 事件处理器、危险协议（{@code javascript:} / {@code data:} / {@code vbscript:} 等）、
 * 非法枚举值及白名单外标签/属性；同时零破坏保留 {@code #1} 内联图片芯片与自定义表情标记。
 */
public final class ChatRichBodySanitizer {

    private static final int MAX_RAW_CHARS = 96_000;

    private static final Set<String> ALLOWED_TAGS = Set.of(
            "p", "br", "span", "strong", "b", "em", "i", "u", "s",
            "h1", "h2", "h3", "ol", "ul", "li", "blockquote", "code", "pre", "hr", "a"
    );

    private static final Set<String> VOID_TAGS = Set.of("br", "hr");

    /** 连同内部文本与子树一并剥离的高危容器标签。 */
    private static final Set<String> DROP_CONTENT_TAGS = Set.of(
            "script", "style", "iframe", "object", "embed", "svg", "math",
            "noscript", "template", "textarea", "title", "xmp", "noframes", "noembed"
    );

    private static final Set<String> ALLOWED_SIZES = Set.of("sm", "md", "lg");
    private static final Set<String> ALLOWED_COLORS = Set.of("gray", "red", "orange", "green", "blue", "purple");

    private static final Pattern HTTP_URL = Pattern.compile("(?i)^https?://[^\\s\\u0000-\\u001F\\u007F]+$");
    private static final Pattern DIGITS_ONLY = Pattern.compile("^[0-9]{1,6}$");
    private static final Pattern SAFE_ATTACHMENT_KEY = Pattern.compile("^[A-Za-z0-9_-]{1,128}$");
    private static final Pattern SAFE_EMOJI_KEY = Pattern.compile("^[A-Za-z0-9_|:.-]{1,128}$");
    private static final Pattern NUMERIC_ENTITY = Pattern.compile("&#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}));?");
    private static final Pattern CONTROL_CHARS = Pattern.compile("[\\u0000-\\u001F\\u007F]+");

    private ChatRichBodySanitizer() {}

    /**
     * 按 {@code chat-richtext-md-v1} 白名单清洗富文本 HTML。
     *
     * @param raw 原始提交 HTML，可为 {@code null}
     * @return 清洗后的安全 HTML；若为空或清洗后无任何有效内容则返回空字符串 {@code ""}
     */
    public static String sanitize(String raw) {
        if (raw == null || raw.isBlank()) return "";
        String input = raw.strip();
        if (input.length() > MAX_RAW_CHARS) {
            input = input.substring(0, MAX_RAW_CHARS);
        }

        StringBuilder out = new StringBuilder(Math.min(input.length(), 4096));
        Deque<String> openStack = new ArrayDeque<>();
        String dropUntilTag = null;
        int dropDepth = 0;

        int len = input.length();
        int i = 0;
        while (i < len) {
            char ch = input.charAt(i);
            if (ch != '<') {
                int nextLt = input.indexOf('<', i);
                if (nextLt < 0) nextLt = len;
                if (dropUntilTag == null) {
                    appendEscapedText(out, input, i, nextLt);
                }
                i = nextLt;
                continue;
            }

            // HTML 注释 <!-- ... --> 直接剥离
            if (input.startsWith("<!--", i)) {
                int commentEnd = input.indexOf("-->", i + 4);
                i = commentEnd < 0 ? len : commentEnd + 3;
                continue;
            }

            // DOCTYPE / XML 声明 / CDATA 直接剥离
            if (i + 1 < len && (input.charAt(i + 1) == '!' || input.charAt(i + 1) == '?')) {
                int end = input.indexOf('>', i + 2);
                i = end < 0 ? len : end + 1;
                continue;
            }

            int tagEnd = findTagEnd(input, i + 1);
            if (tagEnd < 0) {
                // 未闭合的孤立 '<' 当普通文本转义
                if (dropUntilTag == null) {
                    out.append("&lt;");
                }
                i++;
                continue;
            }

            String inside = input.substring(i + 1, tagEnd).trim();
            i = tagEnd + 1;
            if (inside.isEmpty()) continue;

            boolean closing = inside.charAt(0) == '/';
            int pos = closing ? 1 : 0;
            while (pos < inside.length() && Character.isWhitespace(inside.charAt(pos))) pos++;
            int nameStart = pos;
            while (pos < inside.length() && isTagNameChar(inside.charAt(pos))) pos++;
            if (pos == nameStart) continue;

            String tag = inside.substring(nameStart, pos).toLowerCase(Locale.ROOT);
            boolean selfClosing = !closing && inside.endsWith("/");

            if (dropUntilTag != null) {
                if (tag.equals(dropUntilTag)) {
                    if (closing) {
                        dropDepth--;
                        if (dropDepth <= 0) {
                            dropUntilTag = null;
                            dropDepth = 0;
                        }
                    } else if (!selfClosing) {
                        dropDepth++;
                    }
                }
                continue;
            }

            if (!closing && DROP_CONTENT_TAGS.contains(tag)) {
                if (!selfClosing) {
                    dropUntilTag = tag;
                    dropDepth = 1;
                }
                continue;
            }

            if (!ALLOWED_TAGS.contains(tag)) {
                continue;
            }

            if (closing) {
                if (VOID_TAGS.contains(tag)) continue;
                closeMatchingTag(out, openStack, tag);
                continue;
            }

            if (VOID_TAGS.contains(tag)) {
                out.append('<').append(tag).append('>');
                continue;
            }

            String attrPart = inside.substring(pos, selfClosing ? inside.length() - 1 : inside.length());
            Map<String, String> safeAttrs = parseAndFilterAttributes(tag, attrPart);

            out.append('<').append(tag);
            for (Map.Entry<String, String> entry : safeAttrs.entrySet()) {
                out.append(' ')
                        .append(entry.getKey())
                        .append("=\"")
                        .append(escapeAttrValue(entry.getValue()))
                        .append('"');
            }
            out.append('>');
            if (selfClosing) {
                out.append("</").append(tag).append('>');
            } else {
                openStack.push(tag);
            }
        }

        while (!openStack.isEmpty()) {
            out.append("</").append(openStack.pop()).append('>');
        }

        String result = out.toString().strip();
        if (result.length() > MAX_RAW_CHARS) {
            result = result.substring(0, MAX_RAW_CHARS);
        }
        return result;
    }

    private static boolean isTagNameChar(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == ':';
    }

    private static int findTagEnd(String s, int from) {
        char quote = 0;
        for (int i = from; i < s.length(); i++) {
            char c = s.charAt(i);
            if (quote != 0) {
                if (c == quote) quote = 0;
            } else if (c == '"' || c == '\'') {
                quote = c;
            } else if (c == '>') {
                return i;
            }
        }
        return -1;
    }

    private static void closeMatchingTag(StringBuilder out, Deque<String> stack, String tag) {
        if (!stack.contains(tag)) return;
        while (!stack.isEmpty()) {
            String top = stack.pop();
            out.append("</").append(top).append('>');
            if (top.equals(tag)) break;
        }
    }

    private static Map<String, String> parseAndFilterAttributes(String tag, String raw) {
        Map<String, String> attrs = new LinkedHashMap<>();
        int len = raw.length();
        int i = 0;
        while (i < len) {
            while (i < len && (Character.isWhitespace(raw.charAt(i)) || raw.charAt(i) == '/')) i++;
            if (i >= len) break;

            int nameStart = i;
            while (i < len) {
                char c = raw.charAt(i);
                if (Character.isWhitespace(c) || c == '=' || c == '/' || c == '>') break;
                i++;
            }
            if (i == nameStart) {
                i++;
                continue;
            }
            String name = raw.substring(nameStart, i).toLowerCase(Locale.ROOT);

            while (i < len && Character.isWhitespace(raw.charAt(i))) i++;
            String value = "";
            if (i < len && raw.charAt(i) == '=') {
                i++;
                while (i < len && Character.isWhitespace(raw.charAt(i))) i++;
                if (i < len) {
                    char q = raw.charAt(i);
                    if (q == '"' || q == '\'') {
                        i++;
                        int valStart = i;
                        int valEnd = raw.indexOf(q, i);
                        if (valEnd < 0) {
                            value = raw.substring(valStart);
                            i = len;
                        } else {
                            value = raw.substring(valStart, valEnd);
                            i = valEnd + 1;
                        }
                    } else {
                        int valStart = i;
                        while (i < len && !Character.isWhitespace(raw.charAt(i)) && raw.charAt(i) != '>') i++;
                        value = raw.substring(valStart, i);
                    }
                }
            }

            String sanitized = sanitizeAttributeValue(tag, name, value);
            if (sanitized != null && !attrs.containsKey(name)) {
                attrs.put(name, sanitized);
            }
        }
        return attrs;
    }

    private static String sanitizeAttributeValue(String tag, String name, String rawValue) {
        String decoded = decodeHtmlEntities(rawValue);
        switch (name) {
            case "href": {
                if (!"a".equals(tag)) return null;
                // 去除所有控制字符与空白后再校验协议，防御 java&#x09;script: 等混淆
                String normalized = CONTROL_CHARS.matcher(decoded).replaceAll("").strip();
                if (!HTTP_URL.matcher(normalized).matches()) return null;
                return normalized;
            }
            case "data-chat-size": {
                String normalized = CONTROL_CHARS.matcher(decoded).replaceAll("").strip().toLowerCase(Locale.ROOT);
                return ALLOWED_SIZES.contains(normalized) ? normalized : null;
            }
            case "data-chat-color": {
                String normalized = CONTROL_CHARS.matcher(decoded).replaceAll("").strip().toLowerCase(Locale.ROOT);
                return ALLOWED_COLORS.contains(normalized) ? normalized : null;
            }
            case "data-chat-attachment": {
                if (!"span".equals(tag)) return null;
                String normalized = decoded.strip();
                return DIGITS_ONLY.matcher(normalized).matches() ? normalized : null;
            }
            case "data-chat-attachment-key": {
                if (!"span".equals(tag)) return null;
                String normalized = decoded.strip();
                return SAFE_ATTACHMENT_KEY.matcher(normalized).matches() ? normalized : null;
            }
            case "data-chat-emoji": {
                if (!"span".equals(tag)) return null;
                String normalized = decoded.strip();
                return SAFE_EMOJI_KEY.matcher(normalized).matches() ? normalized : null;
            }
            case "aria-label": {
                String normalized = CONTROL_CHARS.matcher(decoded).replaceAll(" ").strip();
                if (normalized.isEmpty()) return null;
                return normalized.length() > 256 ? normalized.substring(0, 256) : normalized;
            }
            default:
                return null;
        }
    }

    private static String decodeHtmlEntities(String input) {
        if (input == null || input.indexOf('&') < 0) return input == null ? "" : input;
        Matcher m = NUMERIC_ENTITY.matcher(input);
        StringBuilder sb = new StringBuilder(input.length());
        int last = 0;
        while (m.find()) {
            sb.append(input, last, m.start());
            String hex = m.group(1);
            String dec = m.group(2);
            try {
                int cp = hex != null ? Integer.parseInt(hex, 16) : Integer.parseInt(dec, 10);
                if (Character.isValidCodePoint(cp) && cp != 0) {
                    sb.appendCodePoint(cp);
                }
            } catch (NumberFormatException ignored) {
                // 跳过非法实体
            }
            last = m.end();
        }
        sb.append(input, last, input.length());
        return sb.toString()
                .replace("&quot;", "\"")
                .replace("&apos;", "'")
                .replace("&#39;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&amp;", "&");
    }

    private static String escapeAttrValue(String value) {
        StringBuilder sb = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '&' -> sb.append("&amp;");
                case '"' -> sb.append("&quot;");
                case '<' -> sb.append("&lt;");
                case '>' -> sb.append("&gt;");
                default -> sb.append(c);
            }
        }
        return sb.toString();
    }

    private static void appendEscapedText(StringBuilder out, String input, int start, int end) {
        for (int i = start; i < end; i++) {
            char c = input.charAt(i);
            if (c == '<') {
                out.append("&lt;");
            } else if (c == '>') {
                out.append("&gt;");
            } else {
                out.append(c);
            }
        }
    }
}
