package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.TaskExternalSyncEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 外部任务幂等同步映射表 Mapper。 */
@Mapper
public interface TaskExternalSyncMapper extends BaseMapper<TaskExternalSyncEntity> {

    @Select("""
            SELECT * FROM task_external_sync
            WHERE project_id = #{projectId}
              AND source_type = #{sourceType}
              AND source_table_id = #{sourceTableId}
              AND record_id = #{recordId}
            LIMIT 1
            """)
    TaskExternalSyncEntity findByRecord(@Param("projectId") String projectId,
            @Param("sourceType") String sourceType,
            @Param("sourceTableId") String sourceTableId,
            @Param("recordId") String recordId);

    @Select("""
            SELECT * FROM task_external_sync
            WHERE project_id = #{projectId}
              AND source_type = #{sourceType}
              AND source_table_id = #{sourceTableId}
              AND record_id = #{recordId}
            FOR UPDATE
            """)
    TaskExternalSyncEntity findByRecordForUpdate(@Param("projectId") String projectId,
            @Param("sourceType") String sourceType,
            @Param("sourceTableId") String sourceTableId,
            @Param("recordId") String recordId);

    @Select("""
            SELECT * FROM task_external_sync
            WHERE project_id = #{projectId}
              AND source_type = #{sourceType}
              AND ticket_no = #{ticketNo}
            LIMIT 1
            """)
    TaskExternalSyncEntity findByTicket(@Param("projectId") String projectId,
            @Param("sourceType") String sourceType,
            @Param("ticketNo") String ticketNo);

    @Select("""
            SELECT * FROM task_external_sync
            WHERE project_id = #{projectId}
              AND source_type = #{sourceType}
              AND ticket_no = #{ticketNo}
            FOR UPDATE
            """)
    TaskExternalSyncEntity findByTicketForUpdate(@Param("projectId") String projectId,
            @Param("sourceType") String sourceType,
            @Param("ticketNo") String ticketNo);

    @Select("""
            SELECT * FROM task_external_sync
            WHERE task_id = #{taskId}
            ORDER BY updated_at DESC, id ASC
            """)
    List<TaskExternalSyncEntity> findByTaskId(@Param("taskId") String taskId);

    /** 在真正发出 HTTP 请求前落盘本次出站业务与正文指纹，消除极短回调窗口竞态。 */
    @Update("""
            UPDATE task_external_sync
            SET last_outbound_hash = #{outboundHash},
                last_outbound_plain_desc_hash = #{plainDescHash},
                updated_at = #{updatedAt}
            WHERE id = #{id}
            """)
    int updateOutboundFingerprints(@Param("id") String id,
            @Param("outboundHash") String outboundHash,
            @Param("plainDescHash") String plainDescHash,
            @Param("updatedAt") LocalDateTime updatedAt);

    /** 出站成功时窄更新投递留痕；当推送了双射飞书状态时同步刷新 last_source_status 避免后续回声误覆写 WAO 特有状态。 */
    @Update("""
            UPDATE task_external_sync
            SET last_outbound_at = #{outboundAt},
                last_outbound_status = #{status},
                last_outbound_http_status = #{httpStatus},
                last_outbound_error = #{error},
                last_source_status = CASE
                    WHEN #{confirmedSourceStatus} IS NOT NULL THEN #{confirmedSourceStatus}
                    ELSE last_source_status
                END,
                updated_at = #{updatedAt}
            WHERE id = #{id}
            """)
    int updateOutboundSuccessOutcome(@Param("id") String id,
            @Param("outboundAt") LocalDateTime outboundAt,
            @Param("status") String status,
            @Param("httpStatus") Integer httpStatus,
            @Param("error") String error,
            @Param("confirmedSourceStatus") String confirmedSourceStatus,
            @Param("updatedAt") LocalDateTime updatedAt);

    /** 出站失败时原子记录失败留痕，并仅当指纹仍为本次预写值时回滚 last_outbound_hash 与 last_outbound_plain_desc_hash。 */
    @Update("""
            UPDATE task_external_sync
            SET last_outbound_hash = CASE
                    WHEN last_outbound_hash = #{sentOutboundHash} THEN #{prevOutboundHash}
                    ELSE last_outbound_hash
                END,
                last_outbound_plain_desc_hash = CASE
                    WHEN last_outbound_hash = #{sentOutboundHash} THEN #{prevPlainDescHash}
                    ELSE last_outbound_plain_desc_hash
                END,
                last_outbound_at = #{outboundAt},
                last_outbound_status = #{status},
                last_outbound_http_status = #{httpStatus},
                last_outbound_error = #{error},
                updated_at = #{updatedAt}
            WHERE id = #{id}
            """)
    int updateOutboundFailureAndRollback(@Param("id") String id,
            @Param("sentOutboundHash") String sentOutboundHash,
            @Param("prevOutboundHash") String prevOutboundHash,
            @Param("prevPlainDescHash") String prevPlainDescHash,
            @Param("outboundAt") LocalDateTime outboundAt,
            @Param("status") String status,
            @Param("httpStatus") Integer httpStatus,
            @Param("error") String error,
            @Param("updatedAt") LocalDateTime updatedAt);
}
