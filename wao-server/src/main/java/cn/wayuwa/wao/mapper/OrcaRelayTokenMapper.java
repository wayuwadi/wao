package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 属主个人 Orca 远程接力节点 Bearer 令牌 Mapper（兼容 MySQL 9 与 H2 MODE=MySQL）。 */
@Mapper
public interface OrcaRelayTokenMapper {
    record TokenRow(
            String id,
            String memberId,
            String name,
            String tokenPrefix,
            String tokenHash,
            String scopesJson,
            LocalDateTime createdAt,
            LocalDateTime lastUsedAt,
            LocalDateTime revokedAt) {}

    @Select("""
            SELECT COUNT(*) FROM orca_relay_token
            WHERE member_id = #{memberId} AND revoked_at IS NULL
            """)
    long countActiveTokens(@Param("memberId") String memberId);

    @Insert("""
            INSERT INTO orca_relay_token (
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
                   created_at, last_used_at, revoked_at
            FROM orca_relay_token
            WHERE member_id = #{memberId} AND revoked_at IS NULL
            ORDER BY created_at DESC, id DESC
            """)
    List<TokenRow> listActiveTokens(@Param("memberId") String memberId);

    @Select("""
            SELECT id, member_id, name, token_prefix, token_hash, scopes_json,
                   created_at, last_used_at, revoked_at
            FROM orca_relay_token
            WHERE token_hash = #{tokenHash} AND revoked_at IS NULL
            LIMIT 1
            """)
    TokenRow findActiveByHash(@Param("tokenHash") String tokenHash);

    @Update("""
            UPDATE orca_relay_token
            SET revoked_at = #{now}
            WHERE id = #{id} AND member_id = #{memberId} AND revoked_at IS NULL
            """)
    int revokeToken(
            @Param("id") String id, @Param("memberId") String memberId, @Param("now") LocalDateTime now);

    @Update("""
            UPDATE orca_relay_token
            SET last_used_at = #{now}
            WHERE id = #{id} AND revoked_at IS NULL
            """)
    int touchLastUsed(@Param("id") String id, @Param("now") LocalDateTime now);
}
