package cn.wayuwa.wao.service;

import java.util.regex.Pattern;
import org.springframework.util.StringUtils;

/** 群聊数字分身回写正文脱敏与成果卡摘要派生工具。 */
public final class OrcaTwinContentSanitizer {
    public static final int COLLAPSIBLE_CHAR_THRESHOLD = 300;
    public static final int MAX_REPLY_CHARS = 12_000;
    public static final String REDACTED_PATH = "[已脱敏本机路径]";
    public static final String REDACTED_SECRET = "[已脱敏密钥]";

    private static final Pattern WINDOWS_PATH_RE = Pattern.compile(
            "(?i)(?<![A-Za-z0-9_])[A-Z]:\\\\(?:Users|Windows|Program Files(?: \\(x86\\))?|ProgramData|AppData|Documents and Settings)[^\\s`'\"\\])）>]*");
    private static final Pattern WINDOWS_GENERIC_PATH_RE = Pattern.compile(
            "(?<![A-Za-z0-9_])[A-Za-z]:\\\\[^\\s`'\"\\])）>\\\\]+\\\\[^\\s`'\"\\])）>]*");
    private static final Pattern UNIX_PATH_RE = Pattern.compile(
            "(?<![A-Za-z0-9_:/.-])/(?:Users|home|var|tmp|etc|root|opt|private|Library)/[^\\s`'\"\\])）>]+");
    private static final Pattern SECRET_TOKEN_RE = Pattern.compile(
            "(?i)(?:\\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|gho_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{12,}|wao_orca_relay_[A-Za-z0-9_-]{8,}|wao_workspace_[A-Za-z0-9_-]{8,}|wao_orca_[A-Za-z0-9_-]{8,}|orcawh_[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{16,})\\b|\\bBearer\\s+[A-Za-z0-9._-]{16,})");
    private static final Pattern MARKDOWN_PREFIX_RE = Pattern.compile("^[#>*`\\-\\s]+");
    private static final Pattern LINE_BREAK_RE = Pattern.compile("\\R");

    private OrcaTwinContentSanitizer() {}

    public record SanitizedResult(String text, boolean redacted, int charCount, boolean collapsible) {}

    public static SanitizedResult sanitize(String raw) {
        String base = raw == null ? "" : raw.strip();
        if (base.codePointCount(0, base.length()) > MAX_REPLY_CHARS) {
            base = base.substring(0, base.offsetByCodePoints(0, MAX_REPLY_CHARS));
        }
        String step1 = SECRET_TOKEN_RE.matcher(base).replaceAll(REDACTED_SECRET);
        String step2 = WINDOWS_PATH_RE.matcher(step1).replaceAll(REDACTED_PATH);
        String step3 = WINDOWS_GENERIC_PATH_RE.matcher(step2).replaceAll(REDACTED_PATH);
        String step4 = UNIX_PATH_RE.matcher(step3).replaceAll(REDACTED_PATH);
        boolean redacted = !step4.equals(base);
        int charCount = step4.codePointCount(0, step4.length());
        return new SanitizedResult(step4, redacted, charCount, charCount > COLLAPSIBLE_CHAR_THRESHOLD);
    }

    public static String deriveTitle(String explicitTitle, String sanitizedBody, String fallbackBotName) {
        if (StringUtils.hasText(explicitTitle)) {
            return truncate(explicitTitle.trim(), 48);
        }
        if (StringUtils.hasText(sanitizedBody)) {
            var matcher = LINE_BREAK_RE.matcher(sanitizedBody);
            int start = 0;
            while (start <= sanitizedBody.length()) {
                boolean found = matcher.find(start);
                int end = found ? matcher.start() : sanitizedBody.length();
                String clean = cleanHeadingLine(sanitizedBody.substring(start, end));
                if (!clean.isEmpty()) {
                    return truncate(clean, 48);
                }
                if (!found) break;
                start = matcher.end();
            }
        }
        return StringUtils.hasText(fallbackBotName) ? truncate(fallbackBotName + " · 回复", 48) : "数字分身回复";
    }

    public static String deriveSummary(String explicitSummary, String sanitizedBody) {
        if (StringUtils.hasText(explicitSummary)) {
            return truncate(explicitSummary.trim(), 120);
        }
        if (!StringUtils.hasText(sanitizedBody)) return "";
        StringBuilder sb = new StringBuilder();
        int lines = 0;
        var matcher = LINE_BREAK_RE.matcher(sanitizedBody);
        int start = 0;
        while (start <= sanitizedBody.length()) {
            boolean found = matcher.find(start);
            int end = found ? matcher.start() : sanitizedBody.length();
            String clean = cleanHeadingLine(sanitizedBody.substring(start, end));
            if (!clean.isEmpty()) {
                if (lines > 0) sb.append(" · ");
                sb.append(clean);
                lines++;
                if (lines >= 2 || sb.length() >= 100) break;
            }
            if (!found) break;
            start = matcher.end();
        }
        return truncate(sb.toString(), 120);
    }

    private static String cleanHeadingLine(String line) {
        return MARKDOWN_PREFIX_RE.matcher(line.trim()).replaceFirst("")
                .replace("**", "")
                .replace("__", "")
                .trim();
    }

    private static String truncate(String raw, int maxCodePoints) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        int count = trimmed.codePointCount(0, trimmed.length());
        if (count <= maxCodePoints) return trimmed;
        return trimmed.substring(0, trimmed.offsetByCodePoints(0, maxCodePoints - 1)) + "…";
    }
}
