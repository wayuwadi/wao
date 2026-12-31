package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.TaskExternalOutboundConfigEntity;
import cn.wayuwa.wao.dto.SaveTaskExternalOutboundConfigRequest;
import cn.wayuwa.wao.dto.TaskExternalOutboundConfigDto;
import cn.wayuwa.wao.dto.TestTaskExternalOutboundResultDto;
import cn.wayuwa.wao.mapper.TaskExternalOutboundConfigMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 项目级外部同步出站 Webhook 配置服务（AES-256-GCM 静态加密 URL 与 Bearer 密钥）。
 */
@Service
public class TaskExternalOutboundConfigService {

    static final String DEFAULT_SOURCE_TYPE = "feishu_bitable";
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final Pattern SOURCE_TYPE_PATTERN = Pattern.compile("^[a-z0-9_-]{1,32}$");
    private static final int MAX_TOKEN_LENGTH = 1024;
    private static final int MAX_TABLE_ID_LENGTH = 128;

    public record ResolvedTarget(
            String configId,
            String projectId,
            String sourceType,
            String sourceTableId,
            boolean enabled,
            String webhookUrl,
            String bearerToken,
            int timeoutMs,
            int maxRetries
    ) {}

    private final TaskExternalOutboundConfigMapper mapper;
    private final VaultCryptoService crypto;
    private final TaskExternalOutboundUrlValidator urlValidator;
    private final TaskExternalOutboundHttpClient httpClient;
    private final TaskExternalOutboundProperties properties;
    private final ObjectMapper json;

    public TaskExternalOutboundConfigService(
            TaskExternalOutboundConfigMapper mapper,
            VaultCryptoService crypto,
            TaskExternalOutboundUrlValidator urlValidator,
            TaskExternalOutboundHttpClient httpClient,
            TaskExternalOutboundProperties properties,
            ObjectMapper json) {
        this.mapper = mapper;
        this.crypto = crypto;
        this.urlValidator = urlValidator;
        this.httpClient = httpClient;
        this.properties = properties;
        this.json = json;
    }

    /** 读取指定项目的脱敏出站配置；未配置时返回空状态 DTO。 */
    @Transactional(readOnly = true)
    public TaskExternalOutboundConfigDto get(String projectId, String sourceType) {
        String normalizedSource = normalizeSourceType(sourceType);
        TaskExternalOutboundConfigEntity entity = mapper.findByProjectAndSource(projectId, normalizedSource);
        if (entity == null) {
            return TaskExternalOutboundConfigDto.empty(
                    projectId, normalizedSource, properties.defaultRequestTimeoutMs(), properties.defaultMaxRetries());
        }
        return toDto(entity);
    }

    /**
     * 新增或更新项目出站配置；支持部分更新（省略 {@code webhookUrl} 或 {@code bearerToken} 时保留原有密文）。
     */
    @Transactional
    public TaskExternalOutboundConfigDto save(String projectId, SaveTaskExternalOutboundConfigRequest request) {
        if (request == null) {
            throw new BadRequestException("配置请求不能为空");
        }
        String sourceType = normalizeSourceType(request.sourceType());
        TaskExternalOutboundConfigEntity existing = mapper.findByProjectAndSource(projectId, sourceType);
        LocalDateTime now = LocalDateTime.now(SHANGHAI);

        boolean enabled = request.enabled() != null
                ? request.enabled()
                : (existing == null || Boolean.TRUE.equals(existing.getEnabled()));

        String suppliedUrl = trim(request.webhookUrl());
        byte[] urlCipher;
        byte[] urlNonce;
        if (!suppliedUrl.isEmpty()) {
            urlValidator.validate(suppliedUrl);
            VaultCryptoService.Encrypted encrypted = crypto.encrypt(suppliedUrl);
            urlCipher = encrypted.ciphertext();
            urlNonce = encrypted.nonce();
        } else if (existing != null && hasCipher(existing.getWebhookUrlCiphertext(), existing.getWebhookUrlNonce())) {
            // 仅在目标状态为启用时才对既有地址执行在线 DNS/SSRF 校验；紧急禁用（enabled=false）不因 DNS 抖动失败。
            String currentUrl = decryptRequiredUrl(existing);
            if (enabled) {
                urlValidator.validate(currentUrl);
            }
            urlCipher = existing.getWebhookUrlCiphertext();
            urlNonce = existing.getWebhookUrlNonce();
        } else {
            throw new BadRequestException("首次配置必须提供合法的出站 Webhook 地址");
        }

        byte[] tokenCipher = existing == null ? null : existing.getBearerTokenCiphertext();
        byte[] tokenNonce = existing == null ? null : existing.getBearerTokenNonce();
        if (Boolean.TRUE.equals(request.clearBearerToken())) {
            tokenCipher = null;
            tokenNonce = null;
        } else if (request.bearerToken() != null && !request.bearerToken().trim().isEmpty()) {
            String cleanToken = sanitizeToken(request.bearerToken());
            VaultCryptoService.Encrypted encryptedToken = crypto.encrypt(cleanToken);
            tokenCipher = encryptedToken.ciphertext();
            tokenNonce = encryptedToken.nonce();
        }

        String sourceTableId = request.sourceTableId() == null
                ? (existing == null ? "" : nz(existing.getSourceTableId()))
                : normalizeTableId(request.sourceTableId());
        int timeoutMs = request.timeoutMs() != null
                ? validateTimeoutMs(request.timeoutMs())
                : (existing != null && existing.getTimeoutMs() != null
                        ? existing.getTimeoutMs() : properties.defaultRequestTimeoutMs());
        int maxRetries = request.maxRetries() != null
                ? validateMaxRetries(request.maxRetries())
                : (existing != null && existing.getMaxRetries() != null
                        ? existing.getMaxRetries() : properties.defaultMaxRetries());

        if (existing == null) {
            TaskExternalOutboundConfigEntity entity = new TaskExternalOutboundConfigEntity();
            entity.setId("eos_" + UUID.randomUUID().toString().replace("-", ""));
            entity.setProjectId(projectId);
            entity.setSourceType(sourceType);
            entity.setSourceTableId(sourceTableId);
            entity.setEnabled(enabled);
            entity.setWebhookUrlCiphertext(urlCipher);
            entity.setWebhookUrlNonce(urlNonce);
            entity.setBearerTokenCiphertext(tokenCipher);
            entity.setBearerTokenNonce(tokenNonce);
            entity.setTimeoutMs(timeoutMs);
            entity.setMaxRetries(maxRetries);
            entity.setCreatedAt(now);
            entity.setUpdatedAt(now);
            mapper.insert(entity);
            return toDto(entity);
        }

        existing.setSourceTableId(sourceTableId);
        existing.setEnabled(enabled);
        existing.setWebhookUrlCiphertext(urlCipher);
        existing.setWebhookUrlNonce(urlNonce);
        existing.setBearerTokenCiphertext(tokenCipher);
        existing.setBearerTokenNonce(tokenNonce);
        existing.setTimeoutMs(timeoutMs);
        existing.setMaxRetries(maxRetries);
        existing.setUpdatedAt(now);
        mapper.updateById(existing);
        return toDto(existing);
    }

    /** 删除指定项目的出站配置（幂等）。 */
    @Transactional
    public void delete(String projectId, String sourceType) {
        String normalizedSource = normalizeSourceType(sourceType);
        TaskExternalOutboundConfigEntity existing = mapper.findByProjectAndSource(projectId, normalizedSource);
        if (existing != null) {
            mapper.deleteById(existing.getId());
        }
    }

    /** 发送非破坏性测试探测请求，验证已保存的出站 Webhook 地址与 Bearer 鉴权连通性。 */
    public TestTaskExternalOutboundResultDto sendTest(String projectId, String sourceType) {
        String normalizedSource = normalizeSourceType(sourceType);
        TaskExternalOutboundConfigEntity entity = mapper.findByProjectAndSource(projectId, normalizedSource);
        if (entity == null) {
            throw new BadRequestException("该项目尚未配置外部同步出站 Webhook");
        }
        String url = decryptRequiredUrl(entity);
        String token = decryptOptionalToken(entity);
        ObjectNode body = json.createObjectNode();
        body.put("event_id", "evt_test_" + UUID.randomUUID().toString().replace("-", ""));
        body.put("event_type", "outbound_test");
        body.put("project_id", projectId);
        body.put("source_table_id", nz(entity.getSourceTableId()));
        body.put("record_id", "");
        body.put("ticket_no", "");
        body.put("wao_task_id", "");
        body.put("title", "WAO 外部同步出站连通性测试");
        body.put("description", "");
        body.put("status", "");
        body.put("has_feishu_status", false);
        body.put("priority", "");
        body.put("due", "");
        body.put("completed_at", "");
        body.put("latest_comments_text", "");
        body.put("latest_comment", "");
        body.put("updated_at", OffsetDateTime.now(SHANGHAI).toString());

        String serialized;
        try {
            serialized = json.writeValueAsString(body);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("测试载荷序列化失败", ex);
        }
        int timeoutMs = entity.getTimeoutMs() != null ? entity.getTimeoutMs() : properties.defaultRequestTimeoutMs();
        TaskExternalOutboundHttpClient.SendResult result = httpClient.postJson(url, token, serialized, timeoutMs, 0);
        if (result.success()) {
            return new TestTaskExternalOutboundResultDto(true, result.httpStatus(), "出站 Webhook 连通性测试成功");
        }
        return new TestTaskExternalOutboundResultDto(false, result.httpStatus(),
                result.errorSummary() == null ? "出站 Webhook 请求失败" : result.errorSummary());
    }

    /** 仅供服务端出站投递器内部调用：解密并返回当前已启用的出站目标，绝不暴露给外部接口。 */
    @Transactional(readOnly = true)
    public ResolvedTarget resolveEnabledTarget(String projectId, String sourceType) {
        String normalizedSource = normalizeSourceType(sourceType);
        TaskExternalOutboundConfigEntity entity = mapper.findByProjectAndSource(projectId, normalizedSource);
        if (entity == null || !Boolean.TRUE.equals(entity.getEnabled())) {
            return null;
        }
        String url = decryptRequiredUrl(entity);
        String token = decryptOptionalToken(entity);
        int timeoutMs = entity.getTimeoutMs() != null ? entity.getTimeoutMs() : properties.defaultRequestTimeoutMs();
        int maxRetries = entity.getMaxRetries() != null ? entity.getMaxRetries() : properties.defaultMaxRetries();
        return new ResolvedTarget(
                entity.getId(),
                entity.getProjectId(),
                entity.getSourceType(),
                nz(entity.getSourceTableId()),
                true,
                url,
                token,
                timeoutMs,
                maxRetries);
    }

    private TaskExternalOutboundConfigDto toDto(TaskExternalOutboundConfigEntity entity) {
        String preview;
        try {
            preview = urlValidator.maskUrl(decryptRequiredUrl(entity));
        } catch (RuntimeException ex) {
            preview = "无法读取（请重新填写地址）";
        }
        boolean hasToken = hasCipher(entity.getBearerTokenCiphertext(), entity.getBearerTokenNonce());
        return new TaskExternalOutboundConfigDto(
                true,
                entity.getId(),
                entity.getProjectId(),
                entity.getSourceType(),
                nz(entity.getSourceTableId()),
                Boolean.TRUE.equals(entity.getEnabled()),
                preview,
                hasToken,
                entity.getTimeoutMs() != null ? entity.getTimeoutMs() : properties.defaultRequestTimeoutMs(),
                entity.getMaxRetries() != null ? entity.getMaxRetries() : properties.defaultMaxRetries(),
                entity.getCreatedAt() == null ? null : entity.getCreatedAt().toString(),
                entity.getUpdatedAt() == null ? null : entity.getUpdatedAt().toString());
    }

    private String decryptRequiredUrl(TaskExternalOutboundConfigEntity entity) {
        if (!hasCipher(entity.getWebhookUrlCiphertext(), entity.getWebhookUrlNonce())) {
            throw new IllegalStateException("出站 Webhook 密文不完整");
        }
        return crypto.decrypt(entity.getWebhookUrlCiphertext(), entity.getWebhookUrlNonce());
    }

    private String decryptOptionalToken(TaskExternalOutboundConfigEntity entity) {
        if (!hasCipher(entity.getBearerTokenCiphertext(), entity.getBearerTokenNonce())) {
            return null;
        }
        return crypto.decrypt(entity.getBearerTokenCiphertext(), entity.getBearerTokenNonce());
    }

    private static boolean hasCipher(byte[] ciphertext, byte[] nonce) {
        return ciphertext != null && ciphertext.length > 0 && nonce != null && nonce.length > 0;
    }

    static String normalizeSourceType(String raw) {
        String value = trim(raw);
        if (value.isEmpty()) {
            return DEFAULT_SOURCE_TYPE;
        }
        String lower = value.toLowerCase(Locale.ROOT);
        if (!SOURCE_TYPE_PATTERN.matcher(lower).matches()) {
            throw new BadRequestException("sourceType 仅允许 1-32 位小写字母、数字、下划线或连字符");
        }
        return lower;
    }

    private static String normalizeTableId(String raw) {
        String trimmed = trim(raw);
        if (trimmed.length() > MAX_TABLE_ID_LENGTH) {
            throw new BadRequestException("sourceTableId 长度不能超过 128 字符");
        }
        for (int i = 0; i < trimmed.length(); i++) {
            if (Character.isISOControl(trimmed.charAt(i))) {
                throw new BadRequestException("sourceTableId 不能包含控制字符");
            }
        }
        return trimmed;
    }

    private static String sanitizeToken(String raw) {
        String trimmed = raw.trim();
        if (trimmed.length() > MAX_TOKEN_LENGTH) {
            throw new BadRequestException("bearerToken 长度不能超过 1024 字符");
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (Character.isISOControl(c)) {
                throw new BadRequestException("bearerToken 不能包含控制字符");
            }
        }
        return trimmed;
    }

    private static int validateTimeoutMs(int timeoutMs) {
        if (timeoutMs < 1000 || timeoutMs > 30_000) {
            throw new BadRequestException("timeoutMs 必须在 1000 到 30000 毫秒之间");
        }
        return timeoutMs;
    }

    private static int validateMaxRetries(int maxRetries) {
        if (maxRetries < 0 || maxRetries > 5) {
            throw new BadRequestException("maxRetries 必须在 0 到 5 之间");
        }
        return maxRetries;
    }

    private static String trim(String value) {
        return value == null ? "" : value.trim();
    }

    private static String nz(String value) {
        return value == null ? "" : value;
    }
}
