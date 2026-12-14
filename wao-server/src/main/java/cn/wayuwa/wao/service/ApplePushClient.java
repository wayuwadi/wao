package cn.wayuwa.wao.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.security.*;
import java.security.spec.PKCS8EncodedKeySpec;
import java.time.*;
import java.util.*;
import org.slf4j.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class ApplePushClient {
    private static final Logger log = LoggerFactory.getLogger(ApplePushClient.class);
    private final ObjectMapper json;
    private final String team, keyId, topic, environment;
    private final PrivateKey key;
    private final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_2)
            .connectTimeout(Duration.ofSeconds(5)).build();
    private String jwt;
    private long issued;

    public ApplePushClient(ObjectMapper json, @Value("${wao.apns.team:}") String team,
            @Value("${wao.apns.key-id:}") String keyId, @Value("${wao.apns.key-file:}") String keyFile,
            @Value("${wao.apns.topic:cn.wayuwa.wao.iphone}") String topic,
            @Value("${wao.apns.environment:}") String environment) {
        this.json = json;
        this.team = team;
        this.keyId = keyId;
        this.topic = topic;
        this.environment = environment;
        PrivateKey loaded = null;
        if (!environment.isBlank()) {
            try {
                if (!Set.of("sandbox", "production").contains(environment) ||
                        !team.matches("[A-Z0-9]{10}") || !keyId.matches("[A-Z0-9]{10}") ||
                        !topic.matches("[a-zA-Z0-9.-]{1,255}")) throw new IllegalArgumentException();
                String pem = Files.readString(Path.of(keyFile)).replace("-----BEGIN PRIVATE KEY-----", "")
                        .replace("-----END PRIVATE KEY-----", "").replaceAll("\\s", "");
                var candidate = KeyFactory.getInstance("EC").generatePrivate(
                        new PKCS8EncodedKeySpec(Base64.getDecoder().decode(pem)));
                if (((java.security.interfaces.ECKey) candidate).getParams().getOrder().bitLength() != 256)
                    throw new IllegalArgumentException();
                loaded = candidate;
            } catch (IOException | GeneralSecurityException | RuntimeException e) {
                log.warn("iPhone 推送未启用，请检查 APNs 配置及密钥文件");
            }
        }
        key = loaded;
    }

    boolean enabled() { return key != null; }
    String topic() { return topic; }
    String environment() { return environment; }

    private static String encode(byte[] data) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(data);
    }

    private synchronized String authorization() throws GeneralSecurityException, IOException {
        long now = Instant.now().getEpochSecond();
        if (jwt == null || now - issued >= 3000 || now < issued) {
            String input = encode(json.writeValueAsBytes(Map.of("alg", "ES256", "kid", keyId))) + "."
                    + encode(json.writeValueAsBytes(Map.of("iss", team, "iat", now)));
            var signer = Signature.getInstance("SHA256withECDSAinP1363Format");
            signer.initSign(key);
            signer.update(input.getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            jwt = input + "." + encode(signer.sign());
            issued = now;
        }
        return "bearer " + jwt;
    }

    HttpRequest request(String token, String binding, String room, long badge)
            throws GeneralSecurityException, IOException {
        String host = environment.equals("sandbox") ? "api.sandbox.push.apple.com" : "api.push.apple.com";
        var payload = Map.of("aps", Map.of("alert", "收到新消息", "sound", "default", "badge", badge),
                "room", room, "binding", binding);
        return HttpRequest.newBuilder(URI.create("https://" + host + "/3/device/" + token))
                .timeout(Duration.ofSeconds(10)).header("authorization", authorization())
                .header("apns-topic", topic).header("apns-push-type", "alert")
                .header("apns-priority", "10").header("apns-collapse-id", room)
                .header("apns-expiration", Long.toString(Instant.now().getEpochSecond() + 300))
                .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(payload))).build();
    }

    // false 仅表示该设备注册已经失效。临时故障和配置错误不能清除其他设备。
    boolean send(String token, String binding, String room, long badge)
            throws GeneralSecurityException, IOException, InterruptedException {
        var response = http.send(request(token, binding, room, badge), HttpResponse.BodyHandlers.ofString());
        int status = response.statusCode();
        if (status == 200) return true;
        if (status == 410 || (status == 400 && "BadDeviceToken".equals(
                json.readTree(response.body()).path("reason").asText()))) return false;
        log.warn("APNs 未接受消息提醒，HTTP {}", status);
        return true;
    }
}
