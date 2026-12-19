package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.VaultCryptoService;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
public class AgendaFeedService {
    private static final ZoneId ZONE = AgendaCalendarReader.ZONE;
    private static final Pattern HEX_COLOR = Pattern.compile("^#[0-9a-fA-F]{6}$");
    private static final Set<String> BUSY_VALUES = Set.of("BUSY", "FREE", "UNKNOWN");
    private static final int MAX_SNAPSHOT_EVENTS = 5000;
    private static final int MAX_PAYLOAD_BYTES = 2_000_000;

    public enum Provider {
        WECOM("企业微信", "#2C8A5B", "work.weixin.qq.com", "exmail.qq.com"),
        FEISHU("飞书", "#3370FF", "feishu.cn", "larksuite.com"),
        MICROSOFT("微软工作日历 · Teams", "#6957E6", "outlook.office365.com", "outlook.office.com", "outlook.live.com"),
        MAC_EVENTKIT("Mac 系统日历", "#0E8A78");

        private final String defaultName;
        private final String defaultColor;
        private final List<String> domains;

        Provider(String defaultName, String defaultColor, String... domains) {
            this.defaultName = defaultName;
            this.defaultColor = defaultColor;
            this.domains = List.of(domains);
        }

        public String defaultName() { return defaultName; }
        public String defaultColor() { return defaultColor; }

        public static Provider tryLegacy(String value) {
            if (value == null) return null;
            return switch (value) {
                case "WECOM" -> WECOM;
                case "FEISHU" -> FEISHU;
                case "MICROSOFT" -> MICROSOFT;
                default -> null;
            };
        }

        URI checkedUri(String value) {
            if (domains.isEmpty()) {
                throw new BadRequestException("该来源类型不支持远程订阅链接");
            }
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

    public enum SourceType {
        ICS_URL,
        ICS_FILE,
        MAC_EVENTKIT
    }

    public record Input(String revision, String source) {}

    public record Snapshot(Provider provider, String revision, boolean file, Instant syncedAt,
                           List<AgendaCalendarReader.Meeting> events, String error) {}

    public record FeedSnapshot(
            String id,
            Provider provider,
            SourceType sourceType,
            String name,
            String color,
            String externalKey,
            String accountName,
            boolean enabled,
            int sortOrder,
            boolean hideTitle,
            String revision,
            boolean file,
            Instant syncedAt,
            List<AgendaCalendarReader.Meeting> events,
            String error) {
        public Snapshot toLegacySnapshot() {
            return new Snapshot(provider, revision, file, syncedAt, events, error);
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record CreateFeedRequest(
            Provider provider,
            SourceType sourceType,
            String name,
            String color,
            String source,
            String externalKey,
            String accountName,
            Boolean enabled,
            Integer sortOrder,
            Boolean hideTitle) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record UpdateFeedRequest(
            String revision,
            Provider provider,
            SourceType sourceType,
            String name,
            String color,
            String source,
            String accountName,
            Boolean enabled,
            Integer sortOrder,
            Boolean hideTitle) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record SnapshotEventInput(
            String uid,
            String key,
            String title,
            String start,
            String end,
            boolean allDay,
            String location,
            String url,
            String busy) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record SnapshotUploadRequest(
            String revision,
            String windowFrom,
            String windowTo,
            List<SnapshotEventInput> events) {}

    private record FeedRow(
            String id,
            String memberId,
            Provider provider,
            SourceType sourceType,
            String name,
            String color,
            String externalKey,
            String accountName,
            boolean enabled,
            int sortOrder,
            boolean hideTitle,
            String revision,
            byte[] ciphertext,
            byte[] nonce,
            Instant syncedAt) {}

    private static final String SELECT_COLS =
            "SELECT id, member_id, provider, source_type, name, color, external_key, account_name, "
                    + "enabled, sort_order, hide_title, revision, ciphertext, nonce, synced_at FROM agenda_feed";

    private final JdbcTemplate jdbc;
    private final VaultCryptoService crypto;
    private final AgendaCalendarReader reader;
    private final ObjectMapper mapper;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3))
            .followRedirects(HttpClient.Redirect.NEVER).build();

    public AgendaFeedService(JdbcTemplate jdbc, VaultCryptoService crypto, AgendaCalendarReader reader,
                             ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.crypto = crypto;
        this.reader = reader;
        this.mapper = mapper;
    }

    private FeedRow mapRow(java.sql.ResultSet rs, int rowNum) throws java.sql.SQLException {
        Provider provider = parseProvider(rs.getString("provider"));
        SourceType sourceType = parseSourceType(rs.getString("source_type"));
        Timestamp syncedTs = rs.getTimestamp("synced_at");
        String rawName = rs.getString("name");
        String rawColor = rs.getString("color");
        return new FeedRow(
                rs.getString("id"),
                rs.getString("member_id"),
                provider,
                sourceType,
                rawName == null || rawName.isBlank() ? provider.defaultName() : rawName,
                rawColor == null || rawColor.isBlank() ? provider.defaultColor() : rawColor,
                rs.getString("external_key"),
                rs.getString("account_name") == null ? "" : rs.getString("account_name"),
                rs.getBoolean("enabled"),
                rs.getInt("sort_order"),
                rs.getBoolean("hide_title"),
                rs.getString("revision"),
                rs.getBytes("ciphertext"),
                rs.getBytes("nonce"),
                syncedTs == null ? null : syncedTs.toInstant());
    }

    private static Provider parseProvider(String value) {
        if (value == null || value.isBlank()) return Provider.MAC_EVENTKIT;
        try {
            return Provider.valueOf(value);
        } catch (IllegalArgumentException ignored) {
            return Provider.MAC_EVENTKIT;
        }
    }

    private static SourceType parseSourceType(String value) {
        if (value == null || value.isBlank()) return SourceType.ICS_URL;
        try {
            return SourceType.valueOf(value);
        } catch (IllegalArgumentException ignored) {
            return SourceType.ICS_URL;
        }
    }

    private static String cleanName(String name, Provider provider) {
        String trimmed = name == null ? "" : name.strip();
        if (trimmed.isEmpty()) return provider.defaultName();
        if (trimmed.length() > 120) throw new BadRequestException("来源名称不能超过 120 个字符");
        return trimmed;
    }

    private static String cleanColor(String color, Provider provider) {
        String trimmed = color == null ? "" : color.strip();
        if (trimmed.isEmpty()) return provider.defaultColor();
        if (!HEX_COLOR.matcher(trimmed).matches()) throw new BadRequestException("请使用合法的十六进制颜色值");
        return trimmed;
    }

    private static String cleanExternalKey(String externalKey) {
        if (externalKey == null) return null;
        String trimmed = externalKey.strip();
        if (trimmed.isEmpty()) return null;
        if (trimmed.length() > 255) throw new BadRequestException("外部日历标识过长");
        return trimmed;
    }

    private static String cleanAccountName(String accountName) {
        if (accountName == null) return "";
        String trimmed = accountName.strip();
        return trimmed.length() > 120 ? trimmed.substring(0, 120) : trimmed;
    }

    private static String sanitizeIcsSource(String raw) {
        String source = raw == null ? "" : raw.strip().replaceFirst("^\uFEFF", "");
        if (source.getBytes(StandardCharsets.UTF_8).length > MAX_PAYLOAD_BYTES || source.isBlank()) {
            throw new BadRequestException("请填写订阅地址或选择 2 MB 以内的日历文件");
        }
        return source;
    }

    private static String sanitizeUrl(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try {
            URI uri = URI.create(raw.strip());
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null
                    ? uri.toASCIIString() : null;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private static LocalDateTime parseLocalDateTime(String raw) {
        if (raw == null || raw.isBlank()) throw new BadRequestException("日程起止时间不能为空");
        String trimmed = raw.strip();
        try {
            if (trimmed.endsWith("Z") || trimmed.matches(".*[+-]\\d{2}:?\\d{2}$")) {
                return OffsetDateTime.parse(trimmed).atZoneSameInstant(ZONE).toLocalDateTime();
            }
            if (trimmed.length() == 10) {
                return LocalDate.parse(trimmed).atStartOfDay();
            }
            return LocalDateTime.parse(trimmed);
        } catch (DateTimeParseException ex) {
            throw new BadRequestException("日程时间格式无效：" + trimmed);
        }
    }

    private static String deterministicKey(String seed, LocalDateTime start) {
        try {
            var digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest((seed + "\n" + start).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static String maskedTitle(String busy) {
        if ("FREE".equals(busy)) return "空闲";
        if ("BUSY".equals(busy)) return "忙碌";
        return "已有日程";
    }

    private static List<AgendaCalendarReader.Meeting> applyPrivacy(
            List<AgendaCalendarReader.Meeting> events, boolean hideTitle) {
        if (!hideTitle || events.isEmpty()) return events;
        return events.stream()
                .map(m -> new AgendaCalendarReader.Meeting(
                        m.key(), maskedTitle(m.busy()), m.start(), m.end(), m.allDay(), "", null, m.busy()))
                .toList();
    }

    private static List<AgendaCalendarReader.Meeting> filterRange(
            List<AgendaCalendarReader.Meeting> events, LocalDate from, LocalDate to) {
        LocalDateTime fromStart = from.atStartOfDay();
        LocalDateTime toEndExclusive = to.plusDays(1).atStartOfDay();
        return events.stream()
                .filter(m -> !m.start().isAfter(toEndExclusive)
                        && (m.end().isAfter(m.start()) ? m.end().isAfter(fromStart) : !m.start().isBefore(fromStart))
                        && !m.start().toLocalDate().isAfter(to))
                .toList();
    }

    private String download(Provider provider, String source) throws Exception {
        var request = HttpRequest.newBuilder(provider.checkedUri(source)).timeout(Duration.ofSeconds(6))
                .header("Accept", "text/calendar").GET().build();
        var response = client.send(request, HttpResponse.BodyHandlers.ofInputStream());
        try (InputStream in = response.body()) {
            if (response.statusCode() == 401 || response.statusCode() == 403)
                throw new BadRequestException("订阅授权失效，请更新链接");
            if (response.statusCode() != 200) throw new BadRequestException("订阅不可用，请检查链接和共享权限");
            var deadline = new CompletableFuture<Void>();
            deadline.completeOnTimeout(null, 6, TimeUnit.SECONDS).thenRun(() -> {
                try { in.close(); } catch (IOException ignored) { }
            });
            byte[] bytes;
            try {
                bytes = in.readNBytes(MAX_PAYLOAD_BYTES + 1);
            } finally {
                deadline.cancel(false);
            }
            if (bytes.length > MAX_PAYLOAD_BYTES) throw new BadRequestException("订阅超过 2 MB");
            return new String(bytes, StandardCharsets.UTF_8).replaceFirst("^\uFEFF", "");
        }
    }

    private FeedSnapshot resolveRow(FeedRow row, LocalDate from, LocalDate to) {
        if (!row.enabled()) {
            return new FeedSnapshot(
                    row.id(), row.provider(), row.sourceType(), row.name(), row.color(),
                    row.externalKey(), row.accountName(), false, row.sortOrder(), row.hideTitle(),
                    row.revision(), row.sourceType() == SourceType.ICS_FILE, row.syncedAt(),
                    List.of(), null);
        }
        String decrypted;
        try {
            decrypted = crypto.decrypt(row.ciphertext(), row.nonce());
        } catch (Exception ex) {
            return new FeedSnapshot(
                    row.id(), row.provider(), row.sourceType(), row.name(), row.color(),
                    row.externalKey(), row.accountName(), true, row.sortOrder(), row.hideTitle(),
                    row.revision(), row.sourceType() == SourceType.ICS_FILE, row.syncedAt(),
                    List.of(), "日历凭据解密失败，请重新连接");
        }
        if (row.sourceType() == SourceType.MAC_EVENTKIT) {
            try {
                List<AgendaCalendarReader.Meeting> all = decrypted.isBlank()
                        ? List.of()
                        : mapper.readValue(decrypted, new TypeReference<>() {});
                List<AgendaCalendarReader.Meeting> visible = applyPrivacy(filterRange(all, from, to), row.hideTitle());
                return new FeedSnapshot(
                        row.id(), row.provider(), SourceType.MAC_EVENTKIT, row.name(), row.color(),
                        row.externalKey(), row.accountName(), true, row.sortOrder(), row.hideTitle(),
                        row.revision(), false, row.syncedAt(), visible, null);
            } catch (Exception ex) {
                return new FeedSnapshot(
                        row.id(), row.provider(), SourceType.MAC_EVENTKIT, row.name(), row.color(),
                        row.externalKey(), row.accountName(), true, row.sortOrder(), row.hideTitle(),
                        row.revision(), false, row.syncedAt(), List.of(), "系统日历快照解析失败，请在 Mac 端重新同步");
            }
        }
        boolean file = decrypted.startsWith("BEGIN:VCALENDAR");
        SourceType effectiveType = file ? SourceType.ICS_FILE : SourceType.ICS_URL;
        try {
            var events = applyPrivacy(
                    reader.read(file ? decrypted : download(row.provider(), decrypted), from, to),
                    row.hideTitle());
            return new FeedSnapshot(
                    row.id(), row.provider(), effectiveType, row.name(), row.color(),
                    row.externalKey(), row.accountName(), true, row.sortOrder(), row.hideTitle(),
                    row.revision(), file, Instant.now(), events, null);
        } catch (Exception ex) {
            if (ex instanceof InterruptedException) Thread.currentThread().interrupt();
            return new FeedSnapshot(
                    row.id(), row.provider(), effectiveType, row.name(), row.color(),
                    row.externalKey(), row.accountName(), true, row.sortOrder(), row.hideTitle(),
                    row.revision(), file, row.syncedAt(), List.of(),
                    ex instanceof BadRequestException ? ex.getMessage() : "读取日历失败，请检查文件或重新授权");
        }
    }

    private List<AgendaCalendarReader.Meeting> sanitizeSnapshotEvents(
            List<SnapshotEventInput> rawEvents, boolean hideTitle) {
        if (rawEvents == null || rawEvents.isEmpty()) return List.of();
        if (rawEvents.size() > MAX_SNAPSHOT_EVENTS) {
            throw new BadRequestException("单次同步日程数量不能超过 " + MAX_SNAPSHOT_EVENTS + " 条");
        }
        List<AgendaCalendarReader.Meeting> clean = new ArrayList<>(rawEvents.size());
        for (SnapshotEventInput item : rawEvents) {
            if (item == null) continue;
            LocalDateTime start = parseLocalDateTime(item.start());
            LocalDateTime end = parseLocalDateTime(item.end());
            if (end.isBefore(start) || end.isAfter(start.plusDays(366))) {
                throw new BadRequestException("外部日程时长无效");
            }
            String busy = item.busy() != null && BUSY_VALUES.contains(item.busy())
                    ? item.busy()
                    : (item.allDay() || end.equals(start) ? "UNKNOWN" : "BUSY");
            String seed = item.key() != null && !item.key().isBlank()
                    ? item.key().strip()
                    : (item.uid() != null && !item.uid().isBlank() ? item.uid().strip() : UUID.randomUUID().toString());
            String key = seed.length() <= 128 && !seed.contains("\n") ? seed : deterministicKey(seed, start);
            String rawTitle = item.title() == null || item.title().isBlank() ? "外部日程" : item.title().strip();
            if (rawTitle.length() > 200) rawTitle = rawTitle.substring(0, 200);
            String rawLoc = item.location() == null ? "" : item.location().strip();
            if (rawLoc.length() > 300) rawLoc = rawLoc.substring(0, 300);
            String title = hideTitle ? maskedTitle(busy) : rawTitle;
            String location = hideTitle ? "" : rawLoc;
            String url = hideTitle ? null : sanitizeUrl(item.url());
            clean.add(new AgendaCalendarReader.Meeting(key, title, start, end, item.allDay(), location, url, busy));
        }
        return List.copyOf(clean);
    }

    private LocalDate defaultFrom(LocalDate from) {
        return from != null ? from : LocalDate.now(ZONE).minusDays(7);
    }

    private LocalDate defaultTo(LocalDate to, LocalDate resolvedFrom) {
        return to != null ? to : resolvedFrom.plusDays(37);
    }

    private FeedRow findById(String member, String id) {
        return jdbc.query(SELECT_COLS + " WHERE id=? AND member_id=?", this::mapRow, id, member)
                .stream().findFirst().orElse(null);
    }

    private FeedRow findByExternalKey(String member, SourceType sourceType, String externalKey) {
        if (externalKey == null) return null;
        return jdbc.query(SELECT_COLS + " WHERE member_id=? AND source_type=? AND external_key=?",
                        this::mapRow, member, sourceType.name(), externalKey)
                .stream().findFirst().orElse(null);
    }

    public List<FeedSnapshot> listFeeds(String member, LocalDate from, LocalDate to) {
        AgendaService.checkRange(member, from, to);
        List<FeedRow> rows = jdbc.query(
                SELECT_COLS + " WHERE member_id=? ORDER BY sort_order ASC, created_at ASC, id ASC",
                this::mapRow, member);
        return rows.stream().map(row -> resolveRow(row, from, to)).toList();
    }

    public FeedSnapshot createFeed(String member, CreateFeedRequest req, LocalDate from, LocalDate to) {
        LocalDate effectiveFrom = defaultFrom(from);
        LocalDate effectiveTo = defaultTo(to, effectiveFrom);
        AgendaService.checkRange(member, effectiveFrom, effectiveTo);
        if (req == null) throw new BadRequestException("缺少来源参数");
        Provider provider = req.provider() != null ? req.provider() : Provider.MAC_EVENTKIT;
        SourceType sourceType = req.sourceType();
        String name = cleanName(req.name(), provider);
        String color = cleanColor(req.color(), provider);
        String externalKey = cleanExternalKey(req.externalKey());
        String accountName = cleanAccountName(req.accountName());
        boolean enabled = req.enabled() == null || req.enabled();
        int sortOrder = req.sortOrder() == null ? 0 : req.sortOrder();
        boolean hideTitle = Boolean.TRUE.equals(req.hideTitle());

        if (sourceType == null) {
            if (provider == Provider.MAC_EVENTKIT) {
                sourceType = SourceType.MAC_EVENTKIT;
            } else {
                String s = req.source() == null ? "" : req.source().strip().replaceFirst("^\uFEFF", "");
                sourceType = s.startsWith("BEGIN:VCALENDAR") ? SourceType.ICS_FILE : SourceType.ICS_URL;
            }
        }

        if (sourceType == SourceType.MAC_EVENTKIT) {
            if (externalKey == null) throw new BadRequestException("Mac 系统日历缺少外部标识");
            FeedRow existing = findByExternalKey(member, SourceType.MAC_EVENTKIT, externalKey);
            if (existing != null) {
                return updateFeed(member, existing.id(), new UpdateFeedRequest(
                        null, provider, SourceType.MAC_EVENTKIT, name, color, null,
                        accountName, enabled, sortOrder, hideTitle), effectiveFrom, effectiveTo);
            }
            String id = "feed_" + UUID.randomUUID().toString().replace("-", "");
            String rev = UUID.randomUUID().toString();
            var secret = crypto.encrypt("[]");
            Timestamp now = Timestamp.from(Instant.now());
            try {
                jdbc.update(
                        "INSERT INTO agenda_feed(id,member_id,provider,source_type,name,color,external_key,"
                                + "account_name,enabled,sort_order,hide_title,revision,ciphertext,nonce,synced_at,created_at,updated_at) "
                                + "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        id, member, provider.name(), SourceType.MAC_EVENTKIT.name(), name, color, externalKey,
                        accountName, enabled, sortOrder, hideTitle, rev, secret.ciphertext(), secret.nonce(),
                        null, now, now);
            } catch (DuplicateKeyException dup) {
                FeedRow race = findByExternalKey(member, SourceType.MAC_EVENTKIT, externalKey);
                if (race != null) return resolveRow(race, effectiveFrom, effectiveTo);
                throw new ConflictException("来源已连接，请刷新");
            }
            return resolveRow(findById(member, id), effectiveFrom, effectiveTo);
        }

        if (provider == Provider.MAC_EVENTKIT) {
            throw new BadRequestException("ICS 来源请选择具体平台（飞书、企微或微软）");
        }
        String source = sanitizeIcsSource(req.source());
        boolean file = source.startsWith("BEGIN:VCALENDAR");
        SourceType effectiveType = file ? SourceType.ICS_FILE : SourceType.ICS_URL;
        String id = "feed_" + UUID.randomUUID().toString().replace("-", "");
        String rev = UUID.randomUUID().toString();
        var secret = crypto.encrypt(source);
        Timestamp now = Timestamp.from(Instant.now());
        FeedRow candidate = new FeedRow(
                id, member, provider, effectiveType, name, color, null, accountName,
                enabled, sortOrder, hideTitle, rev, secret.ciphertext(), secret.nonce(), now.toInstant());
        FeedSnapshot resolved = resolveRow(candidate, effectiveFrom, effectiveTo);
        if (resolved.error() != null) throw new BadRequestException(resolved.error());
        jdbc.update(
                "INSERT INTO agenda_feed(id,member_id,provider,source_type,name,color,external_key,"
                        + "account_name,enabled,sort_order,hide_title,revision,ciphertext,nonce,synced_at,created_at,updated_at) "
                        + "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                id, member, provider.name(), effectiveType.name(), name, color, null,
                accountName, enabled, sortOrder, hideTitle, rev, secret.ciphertext(), secret.nonce(),
                now, now, now);
        return resolved;
    }

    public FeedSnapshot updateFeed(String member, String id, UpdateFeedRequest req, LocalDate from, LocalDate to) {
        LocalDate effectiveFrom = defaultFrom(from);
        LocalDate effectiveTo = defaultTo(to, effectiveFrom);
        AgendaService.checkRange(member, effectiveFrom, effectiveTo);
        if (req == null) throw new BadRequestException("缺少更新参数");
        FeedRow current = findById(member, id);
        if (current == null) throw new NotFoundException("外部日程来源不存在");
        if (req.revision() != null && !req.revision().isBlank() && !req.revision().equals(current.revision())) {
            throw new ConflictException("来源已变更，请刷新");
        }

        Provider provider = req.provider() != null ? req.provider() : current.provider();
        String name = req.name() != null ? cleanName(req.name(), provider) : current.name();
        String color = req.color() != null ? cleanColor(req.color(), provider) : current.color();
        String accountName = req.accountName() != null ? cleanAccountName(req.accountName()) : current.accountName();
        boolean enabled = req.enabled() != null ? req.enabled() : current.enabled();
        int sortOrder = req.sortOrder() != null ? req.sortOrder() : current.sortOrder();
        boolean hideTitle = req.hideTitle() != null ? req.hideTitle() : current.hideTitle();
        SourceType sourceType = current.sourceType();
        byte[] ciphertext = current.ciphertext();
        byte[] nonce = current.nonce();
        Instant syncedAt = current.syncedAt();
        String rev = UUID.randomUUID().toString();

        if (req.source() != null && !req.source().isBlank()) {
            if (current.sourceType() == SourceType.MAC_EVENTKIT) {
                throw new BadRequestException("Mac 系统日历请通过快照接口同步事件");
            }
            String source = sanitizeIcsSource(req.source());
            boolean file = source.startsWith("BEGIN:VCALENDAR");
            sourceType = file ? SourceType.ICS_FILE : SourceType.ICS_URL;
            var secret = crypto.encrypt(source);
            ciphertext = secret.ciphertext();
            nonce = secret.nonce();
            syncedAt = Instant.now();
            FeedRow checkRow = new FeedRow(
                    id, member, provider, sourceType, name, color, current.externalKey(), accountName,
                    true, sortOrder, hideTitle, rev, ciphertext, nonce, syncedAt);
            FeedSnapshot validated = resolveRow(checkRow, effectiveFrom, effectiveTo);
            if (validated.error() != null) throw new BadRequestException(validated.error());
        }

        Timestamp now = Timestamp.from(Instant.now());
        int updated;
        if (req.revision() != null && !req.revision().isBlank()) {
            updated = jdbc.update(
                    "UPDATE agenda_feed SET provider=?,source_type=?,name=?,color=?,account_name=?,"
                            + "enabled=?,sort_order=?,hide_title=?,revision=?,ciphertext=?,nonce=?,synced_at=?,updated_at=? "
                            + "WHERE id=? AND member_id=? AND revision=?",
                    provider.name(), sourceType.name(), name, color, accountName,
                    enabled, sortOrder, hideTitle, rev, ciphertext, nonce,
                    syncedAt == null ? null : Timestamp.from(syncedAt), now,
                    id, member, req.revision());
        } else {
            updated = jdbc.update(
                    "UPDATE agenda_feed SET provider=?,source_type=?,name=?,color=?,account_name=?,"
                            + "enabled=?,sort_order=?,hide_title=?,revision=?,ciphertext=?,nonce=?,synced_at=?,updated_at=? "
                            + "WHERE id=? AND member_id=?",
                    provider.name(), sourceType.name(), name, color, accountName,
                    enabled, sortOrder, hideTitle, rev, ciphertext, nonce,
                    syncedAt == null ? null : Timestamp.from(syncedAt), now,
                    id, member);
        }
        if (updated != 1) throw new ConflictException("来源已变更，请刷新");
        return resolveRow(findById(member, id), effectiveFrom, effectiveTo);
    }

    public FeedSnapshot saveSnapshot(String member, String id, SnapshotUploadRequest req, LocalDate from, LocalDate to) {
        LocalDate effectiveFrom = defaultFrom(from);
        LocalDate effectiveTo = defaultTo(to, effectiveFrom);
        AgendaService.checkRange(member, effectiveFrom, effectiveTo);
        if (req == null) throw new BadRequestException("缺少日程快照数据");
        FeedRow current = findById(member, id);
        if (current == null) throw new NotFoundException("外部日程来源不存在");
        if (current.sourceType() != SourceType.MAC_EVENTKIT) {
            throw new BadRequestException("仅 Mac 系统日历来源支持上传只读快照");
        }
        if (req.revision() != null && !req.revision().isBlank() && !req.revision().equals(current.revision())) {
            throw new ConflictException("来源已变更，请刷新");
        }

        List<AgendaCalendarReader.Meeting> clean = sanitizeSnapshotEvents(req.events(), current.hideTitle());
        String serialized;
        try {
            serialized = mapper.writeValueAsString(clean);
        } catch (Exception ex) {
            throw new BadRequestException("日程快照序列化失败");
        }
        if (serialized.getBytes(StandardCharsets.UTF_8).length > MAX_PAYLOAD_BYTES) {
            throw new BadRequestException("日程快照超过 2 MB 上限，请缩小同步范围");
        }
        var secret = crypto.encrypt(serialized);
        String rev = UUID.randomUUID().toString();
        Instant nowInstant = Instant.now();
        Timestamp now = Timestamp.from(nowInstant);
        int updated;
        if (req.revision() != null && !req.revision().isBlank()) {
            updated = jdbc.update(
                    "UPDATE agenda_feed SET revision=?,ciphertext=?,nonce=?,synced_at=?,updated_at=? "
                            + "WHERE id=? AND member_id=? AND revision=?",
                    rev, secret.ciphertext(), secret.nonce(), now, now, id, member, req.revision());
        } else {
            updated = jdbc.update(
                    "UPDATE agenda_feed SET revision=?,ciphertext=?,nonce=?,synced_at=?,updated_at=? "
                            + "WHERE id=? AND member_id=?",
                    rev, secret.ciphertext(), secret.nonce(), now, now, id, member);
        }
        if (updated != 1) throw new ConflictException("来源已变更，请刷新");
        return resolveRow(findById(member, id), effectiveFrom, effectiveTo);
    }

    public void deleteFeed(String member, String id, String revision) {
        AgendaService.requireMember(member);
        int deleted;
        if (revision != null && !revision.isBlank()) {
            deleted = jdbc.update("DELETE FROM agenda_feed WHERE id=? AND member_id=? AND revision=?",
                    id, member, revision);
            if (deleted != 1) throw new ConflictException("来源已变更，请刷新");
        } else {
            deleted = jdbc.update("DELETE FROM agenda_feed WHERE id=? AND member_id=?", id, member);
            if (deleted != 1) throw new NotFoundException("外部日程来源不存在");
        }
    }

    // ---- 向下兼容旧版 /api/calendar/agenda/feeds/{provider} 路由（iOS 旧版等） ----

    private FeedRow findFirstLegacy(String member, Provider provider) {
        return jdbc.query(
                        SELECT_COLS + " WHERE member_id=? AND provider=? ORDER BY sort_order ASC, created_at ASC, id ASC",
                        this::mapRow, member, provider.name())
                .stream().findFirst().orElse(null);
    }

    public Snapshot read(String member, Provider provider, LocalDate from, LocalDate to) {
        AgendaService.checkRange(member, from, to);
        FeedRow feed = findFirstLegacy(member, provider);
        if (feed == null) return null;
        return resolveRow(feed, from, to).toLegacySnapshot();
    }

    public Snapshot save(String member, Provider provider, Input input, LocalDate from, LocalDate to) {
        AgendaService.checkRange(member, from, to);
        String source = sanitizeIcsSource(input == null ? null : input.source());
        FeedRow existing = findFirstLegacy(member, provider);
        if (input == null || input.revision() == null) {
            if (existing != null) throw new ConflictException("来源已连接，请刷新");
            return createFeed(member, new CreateFeedRequest(
                    provider, null, provider.defaultName(), provider.defaultColor(), source,
                    null, "", true, 0, false), from, to).toLegacySnapshot();
        }
        if (existing == null || !input.revision().equals(existing.revision())) {
            throw new ConflictException("来源已变更，请刷新");
        }
        return updateFeed(member, existing.id(), new UpdateFeedRequest(
                input.revision(), provider, null, null, null, source, null, null, null, null),
                from, to).toLegacySnapshot();
    }

    public void remove(String member, Provider provider, String revision) {
        AgendaService.requireMember(member);
        FeedRow existing = findFirstLegacy(member, provider);
        if (existing == null || revision == null || !revision.equals(existing.revision())) {
            throw new ConflictException("来源已变更，请刷新");
        }
        deleteFeed(member, existing.id(), revision);
    }
}
