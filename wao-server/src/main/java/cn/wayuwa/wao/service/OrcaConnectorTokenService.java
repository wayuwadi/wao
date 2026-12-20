package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.ConnectorTokenDto;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.ConnectorWebhookDto;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.CreatedConnectorTokenDto;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.UpsertConnectorWebhookRequest;
import cn.wayuwa.wao.mapper.OrcaConnectorMapper;
import cn.wayuwa.wao.mapper.OrcaConnectorMapper.TokenRow;
import cn.wayuwa.wao.mapper.OrcaConnectorMapper.WebhookRow;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/** 签发、校验与吊销独立 Orca 连接器 Bearer 令牌，以及加密管理可选 Webhook 兜底配置。 */
@Service
public class OrcaConnectorTokenService {
    public static final String TOKEN_PREFIX = "wao_orca_";
    public static final List<String> DEFAULT_SCOPES = List.of(
            "topic:read", "topic:reply", "topic:status", "attachment:read");
    private static final int MAX_ACTIVE_TOKENS = 10;
    private static final Pattern BOT_ID_RE = Pattern.compile("^[A-Za-z0-9_-]{1,128}$");
    private static final TypeReference<List<String>> STRINGS_TYPE = new TypeReference<>() {};

    private final OrcaConnectorMapper mapper;
    private final VaultCryptoService crypto;
    private final ObjectMapper json;
    private final SecureRandom random = new SecureRandom();

    public OrcaConnectorTokenService(OrcaConnectorMapper mapper, VaultCryptoService crypto, ObjectMapper json) {
        this.mapper = mapper;
        this.crypto = crypto;
        this.json = json;
    }

    public record AuthenticatedConnector(String tokenId, String memberId, List<String> scopes) {
        public boolean permits(String scope) {
            return scopes != null && scopes.contains(scope);
        }
    }

    @Transactional
    public CreatedConnectorTokenDto createToken(String memberId, String rawName) {
        String name = rawName == null ? "" : rawName.trim();
        if (name.isEmpty() || name.length() > 80) {
            throw new BadRequestException("连接器名称长度必须在 1 到 80 字符之间");
        }
        if (mapper.countActiveTokens(memberId) >= MAX_ACTIVE_TOKENS) {
            throw new BadRequestException("最多保留 10 枚连接器令牌，请先吊销不用的连接");
        }
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String secret = TOKEN_PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        String id = UUID.randomUUID().toString().replace("-", "");
        LocalDateTime now = LocalDateTime.now();
        String scopesJson = writeJson(DEFAULT_SCOPES);
        mapper.insertToken(id, memberId, name, secret.substring(0, 16), sha256Hex(secret), scopesJson, now);
        ConnectorTokenDto dto = new ConnectorTokenDto(id, name, secret.substring(0, 16), DEFAULT_SCOPES, now, null, null);
        return new CreatedConnectorTokenDto(dto, secret);
    }

    @Transactional(readOnly = true)
    public List<ConnectorTokenDto> listTokens(String memberId) {
        return mapper.listActiveTokens(memberId).stream().map(this::toTokenDto).toList();
    }

    @Transactional
    public void revokeToken(String memberId, String tokenId) {
        if (mapper.revokeToken(tokenId, memberId, LocalDateTime.now()) != 1) {
            throw new NotFoundException("连接器令牌不存在");
        }
    }

    @Transactional
    public AuthenticatedConnector authenticate(String secret) {
        if (secret == null || !secret.startsWith(TOKEN_PREFIX) || secret.length() > 128) {
            return null;
        }
        TokenRow row = mapper.findActiveByHash(sha256Hex(secret));
        if (row == null) return null;
        LocalDateTime now = LocalDateTime.now();
        if (row.lastUsedAt() == null || row.lastUsedAt().isBefore(now.minusMinutes(1))) {
            mapper.touchLastUsed(row.id(), now);
        }
        List<String> scopes = readScopes(row.scopesJson());
        return new AuthenticatedConnector(row.id(), row.memberId(), scopes);
    }

    @Transactional
    public void recordVerification(AuthenticatedConnector connector) {
        if (connector == null) return;
        mapper.touchLastVerified(connector.tokenId(), LocalDateTime.now());
    }

    @Transactional
    public ConnectorWebhookDto upsertWebhook(String memberId, String rawBotId, UpsertConnectorWebhookRequest req) {
        String botId = rawBotId == null ? "" : rawBotId.trim();
        if (!BOT_ID_RE.matcher(botId).matches() || "access-request".equals(botId)) {
            throw new BadRequestException("Bot 标识无效");
        }
        if (req == null) throw new BadRequestException("请提供 Webhook 配置");
        String botName = req.botName() == null ? "" : req.botName().trim();
        if (botName.isEmpty() || botName.length() > 80) {
            throw new BadRequestException("Bot 名称长度必须在 1 到 80 字符之间");
        }
        String url = validateWebhookUrl(req.webhookUrl());
        boolean enabled = req.enabled() == null || req.enabled();
        var encrypted = crypto.encrypt(url);
        String hint = maskUrlHint(url);
        LocalDateTime now = LocalDateTime.now();
        String id = UUID.randomUUID().toString().replace("-", "");
        mapper.upsertWebhook(id, memberId, botId, botName, encrypted.ciphertext(), encrypted.nonce(), hint, enabled, now);
        return toWebhookDto(mapper.findWebhook(memberId, botId));
    }

    @Transactional(readOnly = true)
    public List<ConnectorWebhookDto> listWebhooks(String memberId) {
        return mapper.listWebhooks(memberId).stream().map(this::toWebhookDto).toList();
    }

    @Transactional
    public void deleteWebhook(String memberId, String botId) {
        if (mapper.deleteWebhook(memberId, botId == null ? "" : botId.trim()) == 0) {
            throw new NotFoundException("Webhook 配置不存在");
        }
    }

    @Transactional(readOnly = true)
    public String decryptEnabledWebhookUrl(String memberId, String botId) {
        WebhookRow row = mapper.findWebhook(memberId, botId);
        if (row == null || !row.enabled() || row.urlCipher() == null || row.urlNonce() == null) {
            return null;
        }
        return crypto.decrypt(row.urlCipher(), row.urlNonce());
    }

    @Transactional
    public void recordWebhookDelivery(String memberId, String botId, boolean ok, String safeError) {
        LocalDateTime now = LocalDateTime.now();
        String err = ok ? null : (safeError == null ? "投递失败" : safeError.substring(0, Math.min(safeError.length(), 240)));
        mapper.recordWebhookDelivery(memberId, botId, ok ? now : null, err, now);
    }

    public static String validateWebhookUrl(String rawUrl) {
        String url = rawUrl == null ? "" : rawUrl.trim();
        if (url.isEmpty() || url.length() > 1024) {
            throw new BadRequestException("Webhook 地址无效");
        }
        URI uri;
        try {
            uri = URI.create(url);
        } catch (IllegalArgumentException ex) {
            throw new BadRequestException("Webhook 地址格式无效");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase();
        boolean isLocalHttp = "http".equals(scheme) && Set.of("127.0.0.1", "localhost").contains(host);
        if ((!"https".equals(scheme) && !isLocalHttp) || host.isEmpty() || uri.getUserInfo() != null) {
            throw new BadRequestException("Webhook 地址必须为有效的 HTTPS 地址");
        }
        return url;
    }

    private static String maskUrlHint(String url) {
        try {
            URI uri = URI.create(url);
            String host = uri.getHost() == null ? "webhook" : uri.getHost();
            String tail = url.length() > 6 ? url.substring(url.length() - 6) : "***";
            String hint = host + "/.../" + tail;
            return hint.length() <= 32 ? hint : hint.substring(0, 32);
        } catch (Exception ignored) {
            return "configured";
        }
    }

    private ConnectorTokenDto toTokenDto(TokenRow row) {
        return new ConnectorTokenDto(
                row.id(),
                row.name(),
                row.tokenPrefix(),
                readScopes(row.scopesJson()),
                row.createdAt(),
                row.lastUsedAt(),
                row.lastVerifiedAt());
    }

    private ConnectorWebhookDto toWebhookDto(WebhookRow row) {
        if (row == null) return null;
        return new ConnectorWebhookDto(
                row.id(),
                row.botId(),
                row.botName(),
                row.urlHint(),
                row.enabled(),
                row.lastDeliveredAt(),
                row.lastError(),
                row.updatedAt());
    }

    private List<String> readScopes(String raw) {
        if (!StringUtils.hasText(raw)) return DEFAULT_SCOPES;
        try {
            List<String> parsed = json.readValue(raw, STRINGS_TYPE);
            return parsed == null || parsed.isEmpty() ? DEFAULT_SCOPES : parsed;
        } catch (Exception ignored) {
            return DEFAULT_SCOPES;
        }
    }

    private String writeJson(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("序列化连接器权限失败", ex);
        }
    }

    private static String sha256Hex(String value) {
        try {
            return HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("JVM 缺少 SHA-256", impossible);
        }
    }
}
