package cn.wayuwa.wao.service;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** 外部任务同步出站推送运行参数（默认值满足生产安全边界，测试可通过 Spring 属性覆盖）。 */
@Component
public class TaskExternalOutboundProperties {

    private final boolean enabled;
    private final long debounceMs;
    private final int connectTimeoutMs;
    private final int defaultRequestTimeoutMs;
    private final int defaultMaxRetries;
    private final long retryBaseDelayMs;
    private final List<String> allowedHostSuffixes;
    private final boolean allowUnsafeLocalForTest;

    public TaskExternalOutboundProperties(
            @Value("${wao.external-sync.outbound.enabled:true}") boolean enabled,
            @Value("${wao.external-sync.outbound.debounce-ms:500}") long debounceMs,
            @Value("${wao.external-sync.outbound.connect-timeout-ms:3000}") int connectTimeoutMs,
            @Value("${wao.external-sync.outbound.default-request-timeout-ms:8000}") int defaultRequestTimeoutMs,
            @Value("${wao.external-sync.outbound.default-max-retries:3}") int defaultMaxRetries,
            @Value("${wao.external-sync.outbound.retry-base-delay-ms:2000}") long retryBaseDelayMs,
            @Value("${wao.external-sync.outbound.allowed-host-suffixes:feishu.cn,larksuite.com}") String allowedHostSuffixes,
            @Value("${wao.external-sync.outbound.allow-unsafe-local-for-test:false}") boolean allowUnsafeLocalForTest) {
        this.enabled = enabled;
        this.debounceMs = Math.max(0L, debounceMs);
        this.connectTimeoutMs = Math.max(500, connectTimeoutMs);
        this.defaultRequestTimeoutMs = Math.max(1000, defaultRequestTimeoutMs);
        this.defaultMaxRetries = Math.max(0, Math.min(5, defaultMaxRetries));
        this.retryBaseDelayMs = Math.max(0L, retryBaseDelayMs);
        this.allowedHostSuffixes = parseSuffixes(allowedHostSuffixes);
        this.allowUnsafeLocalForTest = allowUnsafeLocalForTest;
    }

    public boolean enabled() { return enabled; }
    public long debounceMs() { return debounceMs; }
    public int connectTimeoutMs() { return connectTimeoutMs; }
    public int defaultRequestTimeoutMs() { return defaultRequestTimeoutMs; }
    public int defaultMaxRetries() { return defaultMaxRetries; }
    public long retryBaseDelayMs() { return retryBaseDelayMs; }
    public List<String> allowedHostSuffixes() { return allowedHostSuffixes; }
    public boolean allowUnsafeLocalForTest() { return allowUnsafeLocalForTest; }

    private static List<String> parseSuffixes(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of("feishu.cn", "larksuite.com");
        }
        return Arrays.stream(raw.split(","))
                .map(s -> s.trim().toLowerCase(Locale.ROOT))
                .map(s -> s.startsWith("*.") ? s.substring(2) : (s.startsWith(".") ? s.substring(1) : s))
                .filter(s -> !s.isEmpty())
                .distinct()
                .toList();
    }
}
