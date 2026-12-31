package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 按成员保存和读取小记润色对照，读取时排除已删除小记。 */
@Mapper
public interface NotePolishVersionMapper {
    @Select("SELECT id FROM doc WHERE id = #{docId} FOR UPDATE")
    String lockDoc(@Param("docId") String docId);

    @Select("SELECT v.doc_id, v.member_id, v.source_markdown, v.polished_markdown "
            + "FROM note_polish_version v JOIN doc d ON d.id = v.doc_id "
            + "WHERE v.member_id = #{memberId} AND v.member_id = d.author_id AND d.kb_id = 'kb-notes' AND d.deleted_at IS NULL")
    List<Version> listOwned(@Param("memberId") String memberId);

    /** 单条 JOIN doc SQL 读取阅读版对照，避免循环逐条调用 knowledge.getDoc() 造成 2N+1 查询。 */
    @Select("""
            SELECT v.doc_id,
                   v.source_markdown,
                   v.polished_markdown,
                   d.rev,
                   CASE WHEN d.content_version IS NOT NULL OR d.content_json IS NOT NULL OR d.content_markdown IS NOT NULL
                        THEN TRUE ELSE FALSE END AS has_content,
                   d.content_markdown
              FROM note_polish_version v
              JOIN doc d ON d.id = v.doc_id
             WHERE v.member_id = #{memberId}
               AND v.member_id = d.author_id
               AND d.kb_id = 'kb-notes'
               AND d.deleted_at IS NULL
            """)
    List<ReadingRow> listOwnedForReading(@Param("memberId") String memberId);

    /** 轻量可移植（H2 + MySQL）ETag 水印查询：不读取正文 LOB，纳入润色行更新与关联 doc.rev/updated_at/deleted_at。 */
    @Select("""
            SELECT v.doc_id,
                   v.updated_at AS polish_updated_at,
                   COALESCE(CHAR_LENGTH(v.source_markdown), 0) AS source_len,
                   COALESCE(CHAR_LENGTH(v.polished_markdown), 0) AS polished_len,
                   d.kb_id,
                   d.author_id,
                   d.rev AS doc_rev,
                   d.updated_at AS doc_updated_at,
                   d.deleted_at AS doc_deleted_at,
                   CASE WHEN d.content_version IS NOT NULL OR d.content_json IS NOT NULL OR d.content_markdown IS NOT NULL
                        THEN TRUE ELSE FALSE END AS has_content,
                   COALESCE(CHAR_LENGTH(d.content_markdown), 0) AS doc_markdown_len
              FROM note_polish_version v
              LEFT JOIN doc d ON d.id = v.doc_id
             WHERE v.member_id = #{memberId}
             ORDER BY v.doc_id
            """)
    List<StampRow> listStampRows(@Param("memberId") String memberId);

    /** 公开分享只读取仍属于文档作者的阅读结果；来源有效性由分享服务再次核对。 */
    @Select("SELECT v.doc_id, v.member_id, v.source_markdown, v.polished_markdown "
            + "FROM note_polish_version v JOIN doc d ON d.id = v.doc_id "
            + "WHERE v.doc_id = #{docId} AND v.member_id = d.author_id "
            + "AND d.kb_id = 'kb-notes' AND d.deleted_at IS NULL")
    Version findShareVersion(@Param("docId") String docId);

    @Insert("INSERT INTO note_polish_version (doc_id, member_id, source_markdown, polished_markdown) "
            + "VALUES (#{docId}, #{memberId}, #{sourceMarkdown}, #{polishedMarkdown}) "
            + "ON DUPLICATE KEY UPDATE source_markdown = VALUES(source_markdown), "
            + "polished_markdown = VALUES(polished_markdown), updated_at = CURRENT_TIMESTAMP(6)")
    void upsert(Version version);

    /** 只有服务端核实实际润色运行后才记录来源，旧客户端写入不继承旧验证标识。 */
    @Update("UPDATE note_polish_version SET verified_ai_job_id=#{jobId},source_body_fingerprint=#{sourceHash},verified_output_fingerprint=#{outputHash},source_rev=#{rev},verified_at=IF(#{jobId} IS NULL,NULL,CURRENT_TIMESTAMP(6)) WHERE doc_id=#{docId} AND member_id=#{memberId}")
    void markVerified(@Param("docId") String docId,@Param("memberId") String memberId,@Param("jobId") String jobId,
            @Param("sourceHash") String sourceHash,@Param("outputHash") String outputHash,@Param("rev") Integer rev);

    record Version(String docId, String memberId, String sourceMarkdown, String polishedMarkdown) { }

    record ReadingRow(String docId, String sourceMarkdown, String polishedMarkdown,
                      Integer rev, Boolean hasContent, String contentMarkdown) { }

    record StampRow(String docId, LocalDateTime polishUpdatedAt, int sourceLen, int polishedLen,
                    String kbId, String authorId, Integer docRev, LocalDateTime docUpdatedAt,
                    LocalDateTime docDeletedAt, Boolean hasContent, int docMarkdownLen) { }
}
