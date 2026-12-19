package cn.wayuwa.wao.controller;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** HTTP 条件请求（ETag / If-None-Match）与字节范围（Range）解析公共工具。 */
final class HttpMediaHeaders {
    private static final Pattern BYTE_RANGE = Pattern.compile("bytes=(\\d*)-(\\d*)");

    private HttpMediaHeaders() { }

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

    /** 判断内容是否为可流式播放的音频或视频。 */
    static boolean isPlayableMedia(String contentType, String fileName) {
        String type = contentType == null ? "" : contentType.trim().toLowerCase(Locale.ROOT);
        if (type.startsWith("audio/") || type.startsWith("video/")) {
            return true;
        }
        String name = fileName == null ? "" : fileName.toLowerCase(Locale.ROOT);
        return name.endsWith(".mp3") || name.endsWith(".m4a") || name.endsWith(".aac")
                || name.endsWith(".wav") || name.endsWith(".ogg") || name.endsWith(".oga")
                || name.endsWith(".opus") || name.endsWith(".flac") || name.endsWith(".mp4")
                || name.endsWith(".m4v") || name.endsWith(".mov") || name.endsWith(".webm");
    }

    record ByteRange(long start, long end, long total) {
        long length() { return end - start + 1; }
        String contentRangeHeader() { return "bytes " + start + "-" + end + "/" + total; }
    }
}
