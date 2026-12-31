package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.VoiceRecordingEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 录音纪要 Mapper（全部查询均显式限定 owner_member_id）。 */
@Mapper
public interface VoiceRecordingMapper extends BaseMapper<VoiceRecordingEntity> {

    record FolderCountRow(String folderId, long cnt) { }

    record ListRow(
            String id,
            String folderId,
            String source,
            String externalVoiceId,
            Integer externalVersion,
            String title,
            Long recordedAt,
            Long durationMs,
            String excerpt,
            Boolean hasRawHtml,
            Boolean hasAnalysis,
            Boolean userEdited,
            String waoTemplateId,
            String archivedDocId,
            LocalDateTime createdAt,
            LocalDateTime updatedAt) { }

    @Select("""
            SELECT *
            FROM voice_recording
            WHERE owner_member_id = #{ownerMemberId}
              AND source = #{source}
              AND external_voice_id = #{externalVoiceId}
            """)
    VoiceRecordingEntity findByExternalKey(
            @Param("ownerMemberId") String ownerMemberId,
            @Param("source") String source,
            @Param("externalVoiceId") String externalVoiceId);

    @Select("""
            SELECT *
            FROM voice_recording
            WHERE id = #{id} AND owner_member_id = #{ownerMemberId}
            """)
    VoiceRecordingEntity findOwned(@Param("id") String id, @Param("ownerMemberId") String ownerMemberId);

    @Select("""
            SELECT folder_id AS folderId, COUNT(*) AS cnt
            FROM voice_recording
            WHERE owner_member_id = #{ownerMemberId}
            GROUP BY folder_id
            """)
    List<FolderCountRow> countByFolder(@Param("ownerMemberId") String ownerMemberId);

    @Select("""
            <script>
            SELECT
                id,
                folder_id AS folderId,
                source,
                external_voice_id AS externalVoiceId,
                external_version AS externalVersion,
                title,
                recorded_at AS recordedAt,
                duration_ms AS durationMs,
                SUBSTRING(transcript_text, 1, 180) AS excerpt,
                CASE WHEN raw_html IS NOT NULL AND LENGTH(raw_html) &gt; 0 THEN TRUE ELSE FALSE END AS hasRawHtml,
                CASE WHEN wao_analysis_json IS NOT NULL AND LENGTH(wao_analysis_json) &gt; 0 THEN TRUE ELSE FALSE END AS hasAnalysis,
                user_edited AS userEdited,
                wao_template_id AS waoTemplateId,
                archived_doc_id AS archivedDocId,
                created_at AS createdAt,
                updated_at AS updatedAt
            FROM voice_recording
            WHERE owner_member_id = #{ownerMemberId}
            <if test="uncategorizedOnly">
                AND folder_id IS NULL
            </if>
            <if test="folderId != null and folderId != ''">
                AND folder_id = #{folderId}
            </if>
            <if test="keywordPattern != null and keywordPattern != ''">
                AND (LOWER(title) LIKE #{keywordPattern} OR LOWER(transcript_text) LIKE #{keywordPattern})
            </if>
            ORDER BY recorded_at DESC, created_at DESC
            </script>
            """)
    List<ListRow> listSummaries(
            @Param("ownerMemberId") String ownerMemberId,
            @Param("uncategorizedOnly") boolean uncategorizedOnly,
            @Param("folderId") String folderId,
            @Param("keywordPattern") String keywordPattern);

    /** 轻量可移植（H2 + MySQL）水印行查询，不截取 transcript_text 正文。 */
    @Select("""
            <script>
            SELECT
                id,
                folder_id AS folderId,
                source,
                external_voice_id AS externalVoiceId,
                external_version AS externalVersion,
                title,
                recorded_at AS recordedAt,
                duration_ms AS durationMs,
                CASE WHEN raw_html IS NOT NULL AND LENGTH(raw_html) &gt; 0 THEN TRUE ELSE FALSE END AS hasRawHtml,
                CASE WHEN wao_analysis_json IS NOT NULL AND LENGTH(wao_analysis_json) &gt; 0 THEN TRUE ELSE FALSE END AS hasAnalysis,
                user_edited AS userEdited,
                wao_template_id AS waoTemplateId,
                archived_doc_id AS archivedDocId,
                created_at AS createdAt,
                updated_at AS updatedAt,
                COALESCE(LENGTH(transcript_text), 0) AS transcriptLen
            FROM voice_recording
            WHERE owner_member_id = #{ownerMemberId}
            <if test="uncategorizedOnly">
                AND folder_id IS NULL
            </if>
            <if test="folderId != null and folderId != ''">
                AND folder_id = #{folderId}
            </if>
            <if test="keywordPattern != null and keywordPattern != ''">
                AND (LOWER(title) LIKE #{keywordPattern} OR LOWER(transcript_text) LIKE #{keywordPattern})
            </if>
            ORDER BY recorded_at DESC, created_at DESC
            </script>
            """)
    List<StampRow> listStampRows(
            @Param("ownerMemberId") String ownerMemberId,
            @Param("uncategorizedOnly") boolean uncategorizedOnly,
            @Param("folderId") String folderId,
            @Param("keywordPattern") String keywordPattern);

    record StampRow(
            String id,
            String folderId,
            String source,
            String externalVoiceId,
            Integer externalVersion,
            String title,
            Long recordedAt,
            Long durationMs,
            Boolean hasRawHtml,
            Boolean hasAnalysis,
            Boolean userEdited,
            String waoTemplateId,
            String archivedDocId,
            LocalDateTime createdAt,
            LocalDateTime updatedAt,
            long transcriptLen) { }

    @Update("""
            UPDATE voice_recording
            SET folder_id = NULL, updated_at = #{updatedAt}
            WHERE owner_member_id = #{ownerMemberId} AND folder_id = #{folderId}
            """)
    int clearFolderForOwner(
            @Param("ownerMemberId") String ownerMemberId,
            @Param("folderId") String folderId,
            @Param("updatedAt") LocalDateTime updatedAt);
}
