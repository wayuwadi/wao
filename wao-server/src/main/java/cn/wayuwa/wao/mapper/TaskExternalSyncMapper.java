package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.TaskExternalSyncEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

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
}
