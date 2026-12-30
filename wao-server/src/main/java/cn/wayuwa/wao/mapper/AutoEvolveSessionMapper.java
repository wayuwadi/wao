package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** WAO 自进化会话持久化 Mapper（兼容 MySQL 8/9 与 H2 MODE=MySQL）。 */
@Mapper
public interface AutoEvolveSessionMapper {

    record SessionRow(
            String id,
            String ownerMemberId,
            String status,
            String scope,
            String focusPrompt,
            boolean autoDecide,
            LocalDateTime stopAt,
            int maxRounds,
            int currentRound,
            int minQuotaPct,
            String dispatchId,
            String stopReason,
            String deliveredPrsJson,
            String eventsJson,
            String summaryMarkdown,
            LocalDateTime startedAt,
            LocalDateTime endedAt,
            LocalDateTime updatedAt) {}

    @Insert("""
            INSERT INTO auto_evolve_session (
                id, owner_member_id, status, scope, focus_prompt, auto_decide,
                stop_at, max_rounds, current_round, min_quota_pct, dispatch_id,
                stop_reason, delivered_prs_json, events_json, summary_markdown,
                started_at, ended_at, updated_at
            ) VALUES (
                #{id}, #{ownerMemberId}, #{status}, #{scope}, #{focusPrompt}, #{autoDecide},
                #{stopAt}, #{maxRounds}, #{currentRound}, #{minQuotaPct}, #{dispatchId},
                #{stopReason}, #{deliveredPrsJson}, #{eventsJson}, #{summaryMarkdown},
                #{startedAt}, #{endedAt}, #{updatedAt}
            )
            """)
    int insert(
            @Param("id") String id,
            @Param("ownerMemberId") String ownerMemberId,
            @Param("status") String status,
            @Param("scope") String scope,
            @Param("focusPrompt") String focusPrompt,
            @Param("autoDecide") boolean autoDecide,
            @Param("stopAt") LocalDateTime stopAt,
            @Param("maxRounds") int maxRounds,
            @Param("currentRound") int currentRound,
            @Param("minQuotaPct") int minQuotaPct,
            @Param("dispatchId") String dispatchId,
            @Param("stopReason") String stopReason,
            @Param("deliveredPrsJson") String deliveredPrsJson,
            @Param("eventsJson") String eventsJson,
            @Param("summaryMarkdown") String summaryMarkdown,
            @Param("startedAt") LocalDateTime startedAt,
            @Param("endedAt") LocalDateTime endedAt,
            @Param("updatedAt") LocalDateTime updatedAt);

    @Select("""
            SELECT id, owner_member_id, status, scope, focus_prompt, auto_decide,
                   stop_at, max_rounds, current_round, min_quota_pct, dispatch_id,
                   stop_reason, delivered_prs_json, events_json, summary_markdown,
                   started_at, ended_at, updated_at
            FROM auto_evolve_session
            WHERE id = #{id}
            """)
    SessionRow findById(@Param("id") String id);

    @Select("""
            SELECT id, owner_member_id, status, scope, focus_prompt, auto_decide,
                   stop_at, max_rounds, current_round, min_quota_pct, dispatch_id,
                   stop_reason, delivered_prs_json, events_json, summary_markdown,
                   started_at, ended_at, updated_at
            FROM auto_evolve_session
            WHERE owner_member_id = #{ownerMemberId}
              AND status IN ('RUNNING', 'STOPPING')
            ORDER BY started_at DESC
            LIMIT 1
            """)
    SessionRow findActiveByOwner(@Param("ownerMemberId") String ownerMemberId);

    @Select("""
            SELECT id, owner_member_id, status, scope, focus_prompt, auto_decide,
                   stop_at, max_rounds, current_round, min_quota_pct, dispatch_id,
                   stop_reason, delivered_prs_json, events_json, summary_markdown,
                   started_at, ended_at, updated_at
            FROM auto_evolve_session
            WHERE owner_member_id = #{ownerMemberId}
            ORDER BY updated_at DESC, started_at DESC
            LIMIT #{limit}
            """)
    List<SessionRow> listRecentByOwner(
            @Param("ownerMemberId") String ownerMemberId,
            @Param("limit") int limit);

    @Update("""
            UPDATE auto_evolve_session
            SET status = #{status},
                current_round = #{currentRound},
                dispatch_id = COALESCE(#{dispatchId}, dispatch_id),
                stop_reason = #{stopReason},
                delivered_prs_json = #{deliveredPrsJson},
                events_json = #{eventsJson},
                summary_markdown = #{summaryMarkdown},
                ended_at = #{endedAt},
                updated_at = #{updatedAt}
            WHERE id = #{id} AND owner_member_id = #{ownerMemberId}
            """)
    int updateState(
            @Param("id") String id,
            @Param("ownerMemberId") String ownerMemberId,
            @Param("status") String status,
            @Param("currentRound") int currentRound,
            @Param("dispatchId") String dispatchId,
            @Param("stopReason") String stopReason,
            @Param("deliveredPrsJson") String deliveredPrsJson,
            @Param("eventsJson") String eventsJson,
            @Param("summaryMarkdown") String summaryMarkdown,
            @Param("endedAt") LocalDateTime endedAt,
            @Param("updatedAt") LocalDateTime updatedAt);
}
