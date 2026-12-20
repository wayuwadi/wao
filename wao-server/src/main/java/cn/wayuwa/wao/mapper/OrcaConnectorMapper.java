package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** Orca 双向连接器令牌与可选 Webhook 兜底配置 Mapper（兼容 MySQL 9 与 H2 MODE=MySQL）。 */
@Mapper
public interface OrcaConnectorMapper {
    record TokenRow(
            String id,
            String memberId,
            String name,
            String tokenPrefix,
            String tokenHash,
            String scopesJson,
            LocalDateTime createdAt,
            LocalDateTime lastUsedAt,
            LocalDateTime lastVerifiedAt,
            LocalDateTime revokedAt) {}

    record WebhookRow(
            String id,
            String memberId,
            String botId,
            String botName,
            byte[] urlCipher,
            byte[] urlNonce,
            String urlHint,
            boolean enabled,
            LocalDateTime lastDeliveredAt,
            String lastError,
            LocalDateTime createdAt,
            LocalDateTime updatedAt) {}

    @Select("""
            SELECT COUNT(*) FROM orca_connector_token
            WHERE member_id = #{memberId} AND revoked_at IS NULL
            """)
    long countActiveTokens(@Param("memberId") String memberId);

    @Insert("""
            INSERT INTO orca_connector_token (
                id, member_id, name, token_prefix, token_hash, scopes_json, created_at
            ) VALUES (
                #{id}, #{memberId}, #{name}, #{tokenPrefix}, #{tokenHash}, #{scopesJson}, #{now}
            )
            """)
    int insertToken(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("name") String name,
            @Param("tokenPrefix") String tokenPrefix,
            @Param("tokenHash") String tokenHash,
            @Param("scopesJson") String scopesJson,
            @Param("now") LocalDateTime now);

    @Select("""
            SELECT id, member_id, name, token_prefix, token_hash, scopes_json,
                   created_at, last_used_at, last_verified_at, revoked_at
            FROM orca_connector_token
            WHERE member_id = #{memberId} AND revoked_at IS NULL
            ORDER BY created_at DESC, id DESC
            """)
    List<TokenRow> listActiveTokens(@Param("memberId") String memberId);

    @Select("""
            SELECT id, member_id, name, token_prefix, token_hash, scopes_json,
                   created_at, last_used_at, last_verified_at, revoked_at
            FROM orca_connector_token
            WHERE token_hash = #{tokenHash} AND revoked_at IS NULL
            LIMIT 1
            """)
    TokenRow findActiveByHash(@Param("tokenHash") String tokenHash);

    @Update("""
            UPDATE orca_connector_token
            SET revoked_at = #{now}
            WHERE id = #{id} AND member_id = #{memberId} AND revoked_at IS NULL
            """)
    int revokeToken(
            @Param("id") String id, @Param("memberId") String memberId, @Param("now") LocalDateTime now);

    @Update("""
            UPDATE orca_connector_token
            SET last_used_at = #{now}
            WHERE id = #{id} AND revoked_at IS NULL
            """)
    int touchLastUsed(@Param("id") String id, @Param("now") LocalDateTime now);

    @Update("""
            UPDATE orca_connector_token
            SET last_verified_at = #{now}
            WHERE id = #{id} AND revoked_at IS NULL
            """)
    int touchLastVerified(@Param("id") String id, @Param("now") LocalDateTime now);

    @Insert("""
            INSERT INTO orca_connector_webhook (
                id, member_id, bot_id, bot_name, url_cipher, url_nonce, url_hint, enabled,
                created_at, updated_at
            ) VALUES (
                #{id}, #{memberId}, #{botId}, #{botName}, #{urlCipher}, #{urlNonce}, #{urlHint}, #{enabled},
                #{now}, #{now}
            )
            ON DUPLICATE KEY UPDATE
                bot_name = #{botName},
                url_cipher = #{urlCipher},
                url_nonce = #{urlNonce},
                url_hint = #{urlHint},
                enabled = #{enabled},
                last_error = NULL,
                updated_at = #{now}
            """)
    int upsertWebhook(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("botId") String botId,
            @Param("botName") String botName,
            @Param("urlCipher") byte[] urlCipher,
            @Param("urlNonce") byte[] urlNonce,
            @Param("urlHint") String urlHint,
            @Param("enabled") boolean enabled,
            @Param("now") LocalDateTime now);

    @Select("""
            SELECT id, member_id, bot_id, bot_name, url_cipher, url_nonce, url_hint, enabled,
                   last_delivered_at, last_error, created_at, updated_at
            FROM orca_connector_webhook
            WHERE member_id = #{memberId}
            ORDER BY updated_at DESC, bot_id ASC
            """)
    List<WebhookRow> listWebhooks(@Param("memberId") String memberId);

    @Select("""
            SELECT id, member_id, bot_id, bot_name, url_cipher, url_nonce, url_hint, enabled,
                   last_delivered_at, last_error, created_at, updated_at
            FROM orca_connector_webhook
            WHERE member_id = #{memberId} AND bot_id = #{botId}
            LIMIT 1
            """)
    WebhookRow findWebhook(@Param("memberId") String memberId, @Param("botId") String botId);

    @Delete("DELETE FROM orca_connector_webhook WHERE member_id = #{memberId} AND bot_id = #{botId}")
    int deleteWebhook(@Param("memberId") String memberId, @Param("botId") String botId);

    @Update("""
            UPDATE orca_connector_webhook
            SET last_delivered_at = #{deliveredAt}, last_error = #{error}, updated_at = #{now}
            WHERE member_id = #{memberId} AND bot_id = #{botId}
            """)
    int recordWebhookDelivery(
            @Param("memberId") String memberId,
            @Param("botId") String botId,
            @Param("deliveredAt") LocalDateTime deliveredAt,
            @Param("error") String error,
            @Param("now") LocalDateTime now);
}
