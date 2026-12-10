package cn.wayuwa.wao.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/** 读取本机桌面发布目录的 latest.json 并比较 SemVer，识别旧版桌面端。 */
@Service
public class DesktopReleaseVersionService {
    private static final Pattern SEMVER = Pattern.compile(
            "^(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?(?:\\+[0-9A-Za-z.-]+)?$");

    private record CachedVersion(long modifiedMillis, String version) {}

    private final Path root;
    private final ObjectMapper json;
    private final Map<Path, CachedVersion> cache = new ConcurrentHashMap<>();

    public DesktopReleaseVersionService(
            ObjectMapper json,
            @Value("${wao.desktop.release-dir:${user.home}/.wao/desktop-releases}") String root) {
        this.json = json;
        this.root = Path.of(root);
    }

    public String latestVersion() {
        return latestVersion(null);
    }

    public String latestVersion(String platform) {
        List<Path> candidates = new ArrayList<>();
        candidates.add(root.resolve("latest.json"));
        String normalized = normalizePlatform(platform);
        if ("mac".equals(normalized) || "windows".equals(normalized)) {
            candidates.add(root.resolve(normalized).resolve("latest.json"));
        } else {
            candidates.add(root.resolve("mac").resolve("latest.json"));
            candidates.add(root.resolve("windows").resolve("latest.json"));
        }
        for (Path candidate : candidates) {
            String version = readVersion(candidate);
            if (version != null) return version;
        }
        return null;
    }

    public static String normalizePlatform(String platform) {
        if (platform == null) return "desktop";
        String lower = platform.trim().toLowerCase();
        if ("mac".equals(lower) || "macos".equals(lower) || "darwin".equals(lower)) return "mac";
        if ("windows".equals(lower) || "win".equals(lower) || "win32".equals(lower)) return "windows";
        return "desktop";
    }

    public static boolean isOutdated(String currentVersion, String latestVersion) {
        if (currentVersion == null || latestVersion == null) return false;
        String current = cleanVersion(currentVersion);
        String latest = cleanVersion(latestVersion);
        if (current == null || latest == null) return false;
        return compareSemver(current, latest) < 0;
    }

    public static int compareSemver(String a, String b) {
        Semver pa = parse(a);
        Semver pb = parse(b);
        if (pa == null || pb == null) {
            throw new IllegalArgumentException("无效版本号");
        }
        int majorCmp = Integer.compare(pa.major, pb.major);
        if (majorCmp != 0) return majorCmp;
        int minorCmp = Integer.compare(pa.minor, pb.minor);
        if (minorCmp != 0) return minorCmp;
        int patchCmp = Integer.compare(pa.patch, pb.patch);
        if (patchCmp != 0) return patchCmp;
        if (pa.pre.isEmpty() && pb.pre.isEmpty()) return 0;
        if (pa.pre.isEmpty()) return 1;
        if (pb.pre.isEmpty()) return -1;
        int len = Math.min(pa.pre.size(), pb.pre.size());
        for (int i = 0; i < len; i++) {
            String left = pa.pre.get(i);
            String right = pb.pre.get(i);
            boolean leftNum = isNumeric(left);
            boolean rightNum = isNumeric(right);
            if (leftNum && rightNum) {
                int cmp = compareDigits(left, right);
                if (cmp != 0) return cmp;
            } else if (leftNum != rightNum) {
                return leftNum ? -1 : 1;
            } else {
                int cmp = left.compareTo(right);
                if (cmp != 0) return cmp;
            }
        }
        return Integer.compare(pa.pre.size(), pb.pre.size());
    }

    private String readVersion(Path file) {
        try {
            Path normalized = file.normalize();
            if (!normalized.startsWith(root.normalize())) return null;
            Path parent = normalized.getParent();
            if (parent != null && Files.isSymbolicLink(parent)) return null;
            if (!Files.isRegularFile(normalized, LinkOption.NOFOLLOW_LINKS)) return null;
            long modified = Files.getLastModifiedTime(normalized, LinkOption.NOFOLLOW_LINKS).toMillis();
            CachedVersion cached = cache.get(normalized);
            if (cached != null && cached.modifiedMillis() == modified) {
                return cached.version();
            }
            JsonNode tree = json.readTree(Files.readAllBytes(normalized));
            String version = cleanVersion(tree.path("version").asText(null));
            if (version != null) {
                cache.put(normalized, new CachedVersion(modified, version));
            }
            return version;
        } catch (IOException | SecurityException ignored) {
            return null;
        }
    }

    private static String cleanVersion(String raw) {
        if (raw == null) return null;
        String value = raw.trim();
        if (value.startsWith("v") || value.startsWith("V")) value = value.substring(1);
        return parse(value) != null ? value : null;
    }

    private record Semver(int major, int minor, int patch, List<String> pre) {}

    private static Semver parse(String version) {
        if (version == null) return null;
        Matcher m = SEMVER.matcher(version.trim());
        if (!m.matches()) return null;
        try {
            int major = Integer.parseInt(m.group(1));
            int minor = Integer.parseInt(m.group(2));
            int patch = Integer.parseInt(m.group(3));
            String prePart = m.group(4);
            List<String> pre = prePart == null ? List.of() : List.of(prePart.split("\\."));
            return new Semver(major, minor, patch, pre);
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private static boolean isNumeric(String s) {
        if (s.isEmpty()) return false;
        for (int i = 0; i < s.length(); i++) {
            if (!Character.isDigit(s.charAt(i))) return false;
        }
        return true;
    }

    private static int compareDigits(String a, String b) {
        String sa = stripLeadingZeros(a);
        String sb = stripLeadingZeros(b);
        if (sa.length() != sb.length()) return Integer.compare(sa.length(), sb.length());
        return sa.compareTo(sb);
    }

    private static String stripLeadingZeros(String s) {
        int i = 0;
        while (i < s.length() - 1 && s.charAt(i) == '0') i++;
        return s.substring(i);
    }
}
