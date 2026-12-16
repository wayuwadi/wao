package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

/** Only identifiers are retained. The client resolves them against live authorized lists. */
@Service
public class MaterialRecentService {
    public static final String KEY = "material-recent-v1";
    private static final Pattern ID = Pattern.compile(
        "(?:(?:file|image|page|link|private):[a-zA-Z0-9_.-]{1,128}|chat:[a-zA-Z0-9_-]{1,64}:[0-9]{1,19}:[0-9]{1,2})");
    private final MemberPreferenceMapper preferences;

    public MaterialRecentService(MemberPreferenceMapper preferences) { this.preferences = preferences; }

    private static List<String> parse(String raw) {
        return raw == null ? List.of() : raw.lines().filter(v -> ID.matcher(v).matches()).distinct().limit(50).toList();
    }

    public List<String> list(String owner) { return parse(preferences.find(owner, KEY)); }

    public List<String> visit(String owner, String key) {
        if (key == null || !ID.matcher(key).matches()) throw new BadRequestException("资料标识无效");
        return change(owner, key);
    }

    public void clear(String owner) { change(owner, null); }

    private List<String> change(String owner, String key) {
        for (int attempt = 0; attempt < 4; attempt++) {
            String original = preferences.find(owner, KEY);
            var keys = new LinkedHashSet<String>();
            if (key != null) {
                keys.add(key);
                keys.addAll(parse(original));
            }
            List<String> result = keys.stream().limit(50).toList();
            String next = String.join("\n", result);
            if (next.equals(original) || (original == null && next.isEmpty())) return result;
            int saved = original == null ? preferences.insertIfAbsent(owner, KEY, next)
                : preferences.compareAndSet(owner, KEY, original, next);
            if (saved == 1) return result;
        }
        throw new ConflictException("最近使用已更新，请刷新重试");
    }
}
