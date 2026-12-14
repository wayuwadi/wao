package cn.wayuwa.wao.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import static org.assertj.core.api.Assertions.assertThat;

class ApplePushClientTest {
    @Test void buildsSignedHttp2NotificationWithoutRealKeys(@TempDir Path tmp) throws Exception {
        var generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        var pair = generator.generateKeyPair();
        var file = tmp.resolve("test.p8");
        Files.writeString(file, "-----BEGIN PRIVATE KEY-----\n" +
                Base64.getEncoder().encodeToString(pair.getPrivate().getEncoded()) + "\n-----END PRIVATE KEY-----");
        var json = new ObjectMapper();
        var client = new ApplePushClient(json, "ABCDEFGHIJ", "1234567890", file.toString(), "test.app", "sandbox");
        assertThat(client.enabled()).isTrue();
        var request = client.request("ab".repeat(32), "binding", "room", 2);
        assertThat(request.uri().getHost()).isEqualTo("api.sandbox.push.apple.com");
        assertThat(request.headers().firstValue("apns-topic")).contains("test.app");
        assertThat(request.headers().firstValue("apns-push-type")).contains("alert");
        var header = request.headers().firstValue("authorization").orElseThrow();
        var parts = header.substring("bearer ".length()).split("\\.");
        var signature = Signature.getInstance("SHA256withECDSAinP1363Format");
        signature.initVerify(pair.getPublic());
        signature.update((parts[0] + "." + parts[1]).getBytes(StandardCharsets.US_ASCII));
        assertThat(signature.verify(Base64.getUrlDecoder().decode(parts[2]))).isTrue();
        assertThat(client.request("cd".repeat(32), "binding", "room", 3).headers().firstValue("authorization"))
                .contains(header);
        assertThat(new ApplePushClient(json, "", "", "", "test.app", "").enabled()).isFalse();
    }
}
