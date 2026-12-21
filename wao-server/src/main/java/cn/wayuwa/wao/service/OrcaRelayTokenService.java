package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreatedRelayTokenDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.RelayTokenDto;
import cn.wayuwa.wao.mapper.OrcaRelayTokenMapper;
import cn.wayuwa.wao.mapper.OrcaRelayTokenMapper.TokenRow;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/** 签发、校验与吊销独立 Orca 远程接力节点 Bearer 令牌（仅限显式 relay:node 权限，不向旧令牌扩权）。 */
@Service
public class OrcaRelayTokenService {
    public static final String TOKEN_PREFIX = "wao_orca_relay_";
    public static final String SCOPE_RELAY_NODE = "relay:node";
    public static final List<String> DEFAULT_SCOPES = List.of(SCOPE_RELAY_NODE);
    private static final int MAX_ACTIVE_TOKENS = 10;
    private static final TypeReference<List<String>> STRINGS_TYPE = new TypeReference<>() {};

    private final OrcaRelayTokenMapper mapper;
    private final ObjectMapper json;
    private final SecureRandom random = new SecureRandom();

    public OrcaRelayTokenService(OrcaRelayTokenMapper mapper, ObjectMapper json) {
        this.mapper = mapper;
        this.json = json;
    }

    public record AuthenticatedRelay(
            String tokenId,
            String memberId,
            String name,
            String tokenPrefix,
            List<String> scopes) {
        public boolean permits(String scope) {
            return scopes != null && scopes.contains(scope);
        }
    }

    @Transactional
    public CreatedRelayTokenDto createToken(String memberId, String rawName) {
        String name = rawName == null ? "" : rawName.trim();
        if (name.isEmpty() || name.length() > 80) {
            throw new BadRequestException("接力令牌名称长度必须在 1 到 80 字符之间");
        }
        if (mapper.countActiveTokens(memberId) >= MAX_ACTIVE_TOKENS) {
            throw new BadRequestException("最多保留 10 枚接力令牌，请先吊销不再使用的节点令牌");
        }
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String secret = TOKEN_PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        String id = UUID.randomUUID().toString().replace("-", "");
        String prefix = secret.substring(0, Math.min(20, secret.length()));
        LocalDateTime now = LocalDateTime.now();
        String scopesJson = writeJson(DEFAULT_SCOPES);
        mapper.insertToken(id, memberId, name, prefix, sha256Hex(secret), scopesJson, now);
        RelayTokenDto dto = new RelayTokenDto(id, name, prefix, DEFAULT_SCOPES, now, null);
        return new CreatedRelayTokenDto(dto, secret);
    }

    @Transactional(readOnly = true)
    public List<RelayTokenDto> listTokens(String memberId) {
        return mapper.listActiveTokens(memberId).stream().map(this::toTokenDto).toList();
    }

    @Transactional
    public void revokeToken(String memberId, String tokenId) {
        if (mapper.revokeToken(tokenId, memberId, LocalDateTime.now()) != 1) {
            throw new NotFoundException("接力令牌不存在");
        }
    }

    @Transactional
    public AuthenticatedRelay authenticate(String secret) {
        if (secret == null || !secret.startsWith(TOKEN_PREFIX) || secret.length() > 128) {
            return null;
        }
        TokenRow row = mapper.findActiveByHash(sha256Hex(secret));
        if (row == null) return null;
        List<String> scopes = readScopes(row.scopesJson());
        if (!scopes.contains(SCOPE_RELAY_NODE)) {
            return null;
        }
        LocalDateTime now = LocalDateTime.now();
        if (row.lastUsedAt() == null || row.lastUsedAt().isBefore(now.minusMinutes(1))) {
            mapper.touchLastUsed(row.id(), now);
        }
        return new AuthenticatedRelay(row.id(), row.memberId(), row.name(), row.tokenPrefix(), scopes);
    }

    @Transactional
    public AuthenticatedRelay authenticateBearerHeader(String authorization) {
        String secret = extractBearer(authorization);
        if (secret == null) return null;
        return authenticate(secret);
    }

    public static String extractBearer(String authorization) {
        if (!StringUtils.hasText(authorization)) return null;
        String trimmed = authorization.trim();
        if (trimmed.length() <= 7 || !trimmed.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return null;
        }
        String token = trimmed.substring(7).trim();
        return token.isEmpty() ? null : token;
    }

    private RelayTokenDto toTokenDto(TokenRow row) {
        return new RelayTokenDto(
                row.id(),
                row.name(),
                row.tokenPrefix(),
                readScopes(row.scopesJson()),
                row.createdAt(),
                row.lastUsedAt());
    }

    private List<String> readScopes(String raw) {
        if (!StringUtils.hasText(raw)) return List.of();
        try {
            List<String> parsed = json.readValue(raw, STRINGS_TYPE);
            return parsed == null ? List.of() : List.copyOf(parsed);
        } catch (Exception ignored) {
            return List.of();
        }
    }

    private String writeJson(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("序列化接力令牌权限失败", ex);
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
