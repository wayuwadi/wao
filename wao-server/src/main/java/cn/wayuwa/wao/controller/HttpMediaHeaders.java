package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.common.BadRequestException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.http.MediaType;

/** HTTP 条件请求（ETag / If-None-Match）与字节范围（Range）解析公共工具。 */
final class HttpMediaHeaders {
    private static final Pattern BYTE_RANGE = Pattern.compile("bytes\\s*=\\s*(\\d*)-(\\d*)", Pattern.CASE_INSENSITIVE);
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");

    private HttpMediaHeaders() { }

    /** 由任意字节数组生成稳定强 ETag（SHA-256 前 32 位十六进制）。 */
    static String strongEtagFromBytes(byte[] bytes) {
        byte[] safe = bytes == null ? new byte[0] : bytes;
        try {
            String hex = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(safe));
            return "\"" + hex.substring(0, 32) + "\"";
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    /** 由任意文本生成稳定强 ETag。 */
    static String strongEtagFromText(String text) {
        return strongEtagFromBytes((text == null ? "" : text).getBytes(StandardCharsets.UTF_8));
    }

    /** 将已有摘要标识包裹为带引号的强 ETag；为空时返回 null。 */
    static String quotedEtag(String token) {
        if (token == null || token.isBlank()) return null;
        String trimmed = token.trim();
        if (trimmed.startsWith("\"") && trimmed.endsWith("\"") && trimmed.length() >= 2) {
            return trimmed;
        }
        return "\"" + trimmed + "\"";
    }

    /** 解析可选 ISO-8601 时间参数为上海时区 LocalDateTime（支持带偏移量、UTC Z 与本地 ISO）。 */
    static LocalDateTime parseIsoLocalDateTime(String raw, String paramName) {
        if (raw == null || raw.isBlank()) return null;
        String text = raw.trim();
        try {
            return OffsetDateTime.parse(text).atZoneSameInstant(SHANGHAI).toLocalDateTime();
        } catch (DateTimeParseException ignored) { }
        try {
            return Instant.parse(text).atZone(SHANGHAI).toLocalDateTime();
        } catch (DateTimeParseException ignored) { }
        try {
            return LocalDateTime.parse(text);
        } catch (DateTimeParseException ex) {
            throw new BadRequestException(paramName + " 须为有效的 ISO-8601 时间");
        }
    }

    /** RFC 7232 弱比较匹配 If-None-Match（支持多 ETag 列表、W/ 弱标签及通配符 *）。 */
    static boolean matchesIfNoneMatch(String header, String currentEtag) {
        if (header == null || header.isBlank() || currentEtag == null || currentEtag.isBlank()) return false;
        String normalizedCurrent = stripWeakPrefix(currentEtag.trim());
        for (String token : header.split(",")) {
            String candidate = token.trim();
            if ("*".equals(candidate)) return true;
            if (normalizedCurrent.equals(stripWeakPrefix(candidate))) return true;
        }
        return false;
    }

    private static String stripWeakPrefix(String etag) {
        return etag.startsWith("W/") || etag.startsWith("w/") ? etag.substring(2).trim() : etag;
    }

    /** RFC 7233 单段字节范围解析：支持 bytes=start-end、bytes=start-、bytes=-suffix。 */
    static ByteRange parseByteRange(String header, long total) {
        if (header == null || header.isBlank()) {
            throw new IllegalArgumentException("empty range");
        }
        Matcher matcher = BYTE_RANGE.matcher(header.trim());
        if (!matcher.matches() || total <= 0 || (matcher.group(1).isEmpty() && matcher.group(2).isEmpty())) {
            throw new IllegalArgumentException("invalid range");
        }
        long start;
        long end;
        try {
            if (matcher.group(1).isEmpty()) {
                long suffix = Long.parseLong(matcher.group(2));
                if (suffix <= 0) throw new IllegalArgumentException("invalid suffix range");
                start = Math.max(0, total - suffix);
                end = total - 1;
            } else {
                start = Long.parseLong(matcher.group(1));
                end = matcher.group(2).isEmpty() ? total - 1 : Math.min(Long.parseLong(matcher.group(2)), total - 1);
            }
        } catch (NumberFormatException ex) {
            throw new IllegalArgumentException("range number overflow", ex);
        }
        if (start < 0 || start >= total || end < start) {
            throw new IllegalArgumentException("range out of bounds");
        }
        return new ByteRange(start, end, total);
    }

    /** 解析可流式播放的音频或视频 MediaType；非可播放媒体返回 null。 */
    static MediaType resolvePlayableMediaType(String contentType, String fileName) {
        String type = contentType == null ? "" : contentType.trim().toLowerCase(Locale.ROOT);
        if (type.startsWith("audio/") || type.startsWith("video/")) {
            try {
                return MediaType.parseMediaType(type);
            } catch (IllegalArgumentException ignored) {
                // 上传端给出损坏 MIME 时继续按扩展名推断。
            }
        }
        String name = fileName == null ? "" : fileName.toLowerCase(Locale.ROOT);
        if (name.endsWith(".mp3")) return MediaType.parseMediaType("audio/mpeg");
        if (name.endsWith(".m4a")) return MediaType.parseMediaType("audio/mp4");
        if (name.endsWith(".aac")) return MediaType.parseMediaType("audio/aac");
        if (name.endsWith(".wav")) return MediaType.parseMediaType("audio/wav");
        if (name.endsWith(".ogg") || name.endsWith(".oga") || name.endsWith(".opus")) {
            return MediaType.parseMediaType("audio/ogg");
        }
        if (name.endsWith(".flac")) return MediaType.parseMediaType("audio/flac");
        if (name.endsWith(".mp4") || name.endsWith(".m4v")) return MediaType.parseMediaType("video/mp4");
        if (name.endsWith(".mov")) return MediaType.parseMediaType("video/quicktime");
        if (name.endsWith(".webm")) return MediaType.parseMediaType("video/webm");
        if (name.endsWith(".ogv")) return MediaType.parseMediaType("video/ogg");
        return null;
    }

    /** 判断内容是否为可流式播放的音频或视频。 */
    static boolean isPlayableMedia(String contentType, String fileName) {
        return resolvePlayableMediaType(contentType, fileName) != null;
    }

    record ByteRange(long start, long end, long total) {
        long length() { return end - start + 1; }
        String contentRangeHeader() { return "bytes " + start + "-" + end + "/" + total; }
    }
}
