package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.TaskExternalOutboundConfigEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** 项目级外部同步出站 Webhook 配置 Mapper。 */
@Mapper
public interface TaskExternalOutboundConfigMapper extends BaseMapper<TaskExternalOutboundConfigEntity> {

    @Select("""
            SELECT * FROM task_external_outbound_config
            WHERE project_id = #{projectId}
              AND source_type = #{sourceType}
            LIMIT 1
            """)
    TaskExternalOutboundConfigEntity findByProjectAndSource(
            @Param("projectId") String projectId,
            @Param("sourceType") String sourceType);
}
