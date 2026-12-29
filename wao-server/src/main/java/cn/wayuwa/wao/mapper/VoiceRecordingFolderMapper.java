package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.VoiceRecordingFolderEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** 录音纪要文件夹 Mapper。 */
@Mapper
public interface VoiceRecordingFolderMapper extends BaseMapper<VoiceRecordingFolderEntity> {

    @Select("""
            SELECT id, owner_member_id, name, sort_order, created_at, updated_at
            FROM voice_recording_folder
            WHERE owner_member_id = #{ownerMemberId}
            ORDER BY sort_order ASC, created_at ASC
            """)
    List<VoiceRecordingFolderEntity> listByOwner(@Param("ownerMemberId") String ownerMemberId);

    @Select("""
            SELECT id, owner_member_id, name, sort_order, created_at, updated_at
            FROM voice_recording_folder
            WHERE id = #{id} AND owner_member_id = #{ownerMemberId}
            """)
    VoiceRecordingFolderEntity findOwned(@Param("id") String id, @Param("ownerMemberId") String ownerMemberId);

    @Select("SELECT COALESCE(MAX(sort_order), -1) FROM voice_recording_folder WHERE owner_member_id = #{ownerMemberId}")
    Integer maxSortOrder(@Param("ownerMemberId") String ownerMemberId);
}
