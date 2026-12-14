package cn.wayuwa.wao.mapper;

import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** 小记个人标签字典，不依赖是否已有记录使用。 */
@Mapper
public interface NoteTagMapper {
    @Select("SELECT id, tags_json FROM doc WHERE kb_id = 'kb-notes' AND author_id = #{member} AND JSON_CONTAINS(COALESCE(tags_json, JSON_ARRAY()), JSON_QUOTE(#{name})) FOR UPDATE")
    List<cn.wayuwa.wao.domain.DocEntity> taggedNotes(@Param("member") String member, @Param("name") String name);

    @org.apache.ibatis.annotations.Update("UPDATE doc SET tags_json = #{tags}, rev = COALESCE(rev, 0) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = #{id} AND kb_id = 'kb-notes' AND author_id = #{member}")
    int updateTags(@Param("member") String member, @Param("id") String id, @Param("tags") String tags);

    @org.apache.ibatis.annotations.Delete("DELETE FROM member_note_tag WHERE member_id = #{member} AND name = #{name}")
    int deleteName(@Param("member") String member, @Param("name") String name);
    @Select("SELECT name FROM member_note_tag WHERE member_id = #{member} ORDER BY name")
    List<String> listNames(@Param("member") String member);
    @Select("SELECT name FROM member_note_tag WHERE member_id = #{member} ORDER BY name FOR UPDATE")
    List<String> lockNames(@Param("member") String member);

    @Insert("INSERT INTO member_note_tag (member_id, name) VALUES (#{member}, #{name}) ON DUPLICATE KEY UPDATE name = name")
    int ensureName(@Param("member") String member, @Param("name") String name);
}
