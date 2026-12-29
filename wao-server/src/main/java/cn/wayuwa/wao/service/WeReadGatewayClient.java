package cn.wayuwa.wao.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 微信读书官方 Agent API Gateway 客户端（weread-skills v1.0.7）。
 *
 * <p>安全与协议铁律：
 * 1. 纯官方 HTTPS POST 网关，绝不使用非官方 Cookie 逆向；
 * 2. 业务参数严格平铺在 JSON 顶层，且每次必带 {@code skill_version: "1.0.7"}；
 * 3. 日志与异常中严格脱敏，永不输出明文 API Key 或 Authorization 头。
 */
@Component
public class WeReadGatewayClient {

    public static final String DEFAULT_GATEWAY_URL = "https://i.weread.qq.com/api/agent/gateway";
    public static final String SKILL_VERSION = "1.0.7";

    private static final Logger log = LoggerFactory.getLogger(WeReadGatewayClient.class);
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(10);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(15);
    private static final Pattern SECRET_PATTERN =
            Pattern.compile("(?i)(Bearer\\s+[A-Za-z0-9._-]+|wrk[-_][A-Za-z0-9._-]+)");

    private final URI gatewayUri;
    private final HttpClient httpClient;
    private final ObjectMapper json;

    @Autowired
    public WeReadGatewayClient(
            @Value("${wao.weread.gateway-url:" + DEFAULT_GATEWAY_URL + "}") String gatewayUrl,
            ObjectMapper json) {
        this(gatewayUrl, HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).build(), json);
    }

    public WeReadGatewayClient(String gatewayUrl, HttpClient httpClient, ObjectMapper json) {
        this.gatewayUri = URI.create((gatewayUrl == null || gatewayUrl.isBlank()) ? DEFAULT_GATEWAY_URL : gatewayUrl.trim());
        this.httpClient = httpClient;
        this.json = json;
    }

    /**
     * 调用微信读书官方 Agent Gateway，参数平铺在 JSON 顶层并自动附加 {@code skill_version: "1.0.7"}。
     */
    public JsonNode call(String apiKey, String apiName, Map<String, Object> flatParams) {
        if (apiKey == null || apiKey.isBlank()) {
            throw new WeReadGatewayException(401, -1, "微信读书 API Key 不能为空");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("api_name", apiName);
        if (flatParams != null) {
            for (Map.Entry<String, Object> entry : flatParams.entrySet()) {
                if (entry.getKey() != null && entry.getValue() != null) {
                    payload.put(entry.getKey(), entry.getValue());
                }
            }
        }
        payload.put("skill_version", SKILL_VERSION);

        String body;
        try {
            body = json.writeValueAsString(payload);
        } catch (IOException ex) {
            throw new WeReadGatewayException(500, -1, "序列化微信读书请求失败");
        }

        HttpRequest request = HttpRequest.newBuilder(gatewayUri)
                .timeout(REQUEST_TIMEOUT)
                .header("Authorization", "Bearer " + apiKey.trim())
                .header("Content-Type", "application/json; charset=utf-8")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                .build();

        HttpResponse<String> response;
        try {
            response = httpClient.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            log.warn("微信读书网关请求被中断: api={}", apiName);
            throw new WeReadGatewayException(504, -1, "微信读书服务请求被中断，请稍后重试");
        } catch (IOException ex) {
            log.warn("微信读书网关请求失败: api={}, reason={}", apiName, sanitize(ex.getMessage()));
            throw new WeReadGatewayException(502, -1, "微信读书服务暂时无法连接，请稍后重试");
        }

        int status = response.statusCode();
        String raw = response.body() == null ? "" : response.body();
        if (status == 401 || status == 403) {
            log.warn("微信读书网关鉴权失败: api={}, httpStatus={}", apiName, status);
            throw new WeReadGatewayException(status, 401, "微信读书 API Key 无效或已失效，请更新 Key");
        }
        if (status == 429) {
            log.warn("微信读书网关触发限流: api={}", apiName);
            throw new WeReadGatewayException(429, 429, "微信读书接口请求过于频繁，请稍后再试");
        }
        if (status < 200 || status >= 300) {
            log.warn("微信读书网关返回异常状态: api={}, httpStatus={}", apiName, status);
            throw new WeReadGatewayException(status, -1, "微信读书服务返回异常（HTTP " + status + "）");
        }

        JsonNode root;
        try {
            root = json.readTree(raw);
        } catch (IOException ex) {
            log.warn("微信读书网关回包解析失败: api={}", apiName);
            throw new WeReadGatewayException(502, -1, "微信读书返回数据格式异常");
        }

        if (root == null || !root.isObject()) {
            throw new WeReadGatewayException(502, -1, "微信读书返回数据格式异常");
        }
        int errcode = root.path("errcode").asInt(0);
        if (errcode != 0) {
            String errmsg = sanitize(root.path("errmsg").asText(""));
            if (errmsg.isBlank()) {
                errmsg = "微信读书接口返回错误（errcode=" + errcode + "）";
            }
            log.warn("微信读书业务错误: api={}, errcode={}, errmsg={}", apiName, errcode, errmsg);
            throw new WeReadGatewayException(200, errcode, errmsg);
        }
        return root;
    }

    public static String sanitize(String input) {
        if (input == null || input.isEmpty()) return "";
        return SECRET_PATTERN.matcher(input).replaceAll("[REDACTED]");
    }

    public static final class WeReadGatewayException extends RuntimeException {
        private final int httpStatus;
        private final int errcode;

        public WeReadGatewayException(int httpStatus, int errcode, String message) {
            super(sanitize(message));
            this.httpStatus = httpStatus;
            this.errcode = errcode;
        }

        public int httpStatus() { return httpStatus; }
        public int errcode() { return errcode; }
    }
}
