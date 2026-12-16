package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.VaultCryptoService;
import java.io.InputStream;
import java.io.IOException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
public class AgendaFeedService {
    public enum Provider {
        WECOM("work.weixin.qq.com", "exmail.qq.com"),
        FEISHU("feishu.cn", "larksuite.com"),
        MICROSOFT("outlook.office365.com", "outlook.office.com", "outlook.live.com");
        private final List<String> domains;
        Provider(String... domains) { this.domains = List.of(domains); }

        URI checkedUri(String value) {
            try {
                URI uri = URI.create(value.replaceFirst("^webcal://", "https://"));
                if ("https".equals(uri.getScheme()) && uri.getRawUserInfo() == null && uri.getFragment() == null
                        && uri.getPort() == -1 && uri.getHost() != null && uri.getHost().equals(uri.getRawAuthority())
                        && domains.stream().anyMatch(d -> uri.getHost().equals(d) || uri.getHost().endsWith("." + d)))
                    return uri;
            } catch (IllegalArgumentException ignored) { }
            throw new BadRequestException("请使用对应平台的 HTTPS 订阅地址，或导入 .ics 文件");
        }
    }
    public record Input(String revision, String source) {}
    public record Snapshot(Provider provider, String revision, boolean file, Instant syncedAt,
                           List<AgendaCalendarReader.Meeting> events, String error) {}
    private final JdbcTemplate jdbc;
    private final VaultCryptoService crypto;
    private final AgendaCalendarReader reader;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3))
            .followRedirects(HttpClient.Redirect.NEVER).build();

    public AgendaFeedService(JdbcTemplate jdbc, VaultCryptoService crypto, AgendaCalendarReader reader) {
        this.jdbc = jdbc;
        this.crypto = crypto;
        this.reader = reader;
    }

    private String download(Provider provider, String source) throws Exception {
        var request = HttpRequest.newBuilder(provider.checkedUri(source)).timeout(Duration.ofSeconds(6))
                .header("Accept", "text/calendar").GET().build();
        var response = client.send(request, HttpResponse.BodyHandlers.ofInputStream());
        try (InputStream in = response.body()) {
            if (response.statusCode() == 401 || response.statusCode() == 403)
                throw new BadRequestException("订阅授权失效，请更新链接");
            if (response.statusCode() != 200) throw new BadRequestException("订阅不可用，请检查链接和共享权限");
            // HttpRequest.timeout stops at response headers with ofInputStream.
            var deadline = new CompletableFuture<Void>();
            deadline.completeOnTimeout(null, 6, TimeUnit.SECONDS).thenRun(() -> {
                try { in.close(); } catch (IOException ignored) { }
            });
            byte[] bytes;
            try {
                bytes = in.readNBytes(2000001);
            } finally {
                deadline.cancel(false);
            }
            if (bytes.length > 2000000) throw new BadRequestException("订阅超过 2 MB");
            return new String(bytes, StandardCharsets.UTF_8).replaceFirst("^\uFEFF", "");
        }
    }

    private Snapshot resolve(Provider provider, String revision, String source, LocalDate from, LocalDate to) {
        boolean file = source.startsWith("BEGIN:VCALENDAR");
        try {
            var events = reader.read(file ? source : download(provider, source), from, to);
            return new Snapshot(provider, revision, file, Instant.now(), events, null);
        } catch (Exception ex) {
            if (ex instanceof InterruptedException) Thread.currentThread().interrupt();
            return new Snapshot(provider, revision, file, null, List.of(),
                    ex instanceof BadRequestException ? ex.getMessage() : "读取日历失败，请检查文件或重新授权");
        }
    }

    public Snapshot read(String member, Provider provider, LocalDate from, LocalDate to) {
        AgendaService.checkRange(member, from, to);
        record Feed(String revision, byte[] ciphertext, byte[] nonce) {}
        Feed feed = jdbc.query("SELECT revision,ciphertext,nonce FROM agenda_feed WHERE member_id=? AND provider=?",
                (rs,i) -> new Feed(rs.getString(1), rs.getBytes(2), rs.getBytes(3)), member, provider.name())
                .stream().findFirst().orElse(null);
        if (feed == null) return null;
        return resolve(provider, feed.revision, crypto.decrypt(feed.ciphertext, feed.nonce), from, to);
    }

    public Snapshot save(String member, Provider provider, Input input, LocalDate from, LocalDate to) {
        AgendaService.checkRange(member, from, to);
        String source = input.source == null ? "" : input.source.strip().replaceFirst("^\uFEFF", "");
        if (source.getBytes(StandardCharsets.UTF_8).length > 2000000 || source.isBlank())
            throw new BadRequestException("请填写订阅地址或选择 2 MB 以内的日历文件");
        String rev = UUID.randomUUID().toString();
        Snapshot snapshot = resolve(provider, rev, source, from, to);
        if (snapshot.error != null) throw new BadRequestException(snapshot.error);
        var secret = crypto.encrypt(source);
        if (input.revision == null) {
            try {
                jdbc.update("INSERT INTO agenda_feed(member_id,provider,revision,ciphertext,nonce) VALUES(?,?,?,?,?)",
                        member, provider.name(), rev, secret.ciphertext(), secret.nonce());
            } catch (org.springframework.dao.DuplicateKeyException duplicate) {
                throw new ConflictException("来源已连接，请刷新");
            }
        } else if (jdbc.update("UPDATE agenda_feed SET revision=?,ciphertext=?,nonce=? WHERE member_id=? AND provider=? AND revision=?",
                rev, secret.ciphertext(), secret.nonce(), member, provider.name(), input.revision) != 1)
            throw new ConflictException("来源已变更，请刷新");
        return snapshot;
    }

    public void remove(String member, Provider provider, String revision) {
        AgendaService.requireMember(member);
        if (jdbc.update("DELETE FROM agenda_feed WHERE member_id=? AND provider=? AND revision=?",
                member, provider.name(), revision) != 1) throw new ConflictException("来源已变更，请刷新");
    }
}
