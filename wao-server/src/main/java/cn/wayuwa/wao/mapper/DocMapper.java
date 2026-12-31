package cn.wayuwa.wao.mapper;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;

import cn.wayuwa.wao.domain.DocEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 文档表 Mapper。 */
@Mapper
public interface DocMapper extends BaseMapper<DocEntity> {

    /** 保存前固定文档锁顺序；成员发现信号随后在同一事务更新。 */
    @Select("SELECT * FROM doc WHERE id=#{id} FOR UPDATE")
    DocEntity selectByIdForUpdate(@Param("id") String id);

    @Update("UPDATE doc SET auto_polish_disabled=#{disabled} WHERE id=#{id}")
    void updateNoteAutoPolish(@Param("id") String id, @Param("disabled") boolean disabled);

    /** 按主键只读有效文档的版本；不存在或已删除时返回 null，历史空版本视为 1。 */
    @Select("SELECT COALESCE(rev, 1) FROM doc WHERE id = #{id} AND deleted_at IS NULL")
    Integer selectAliveRevision(@Param("id") String id);

    @Select("SELECT kb_id, author_id, COALESCE(rev, 1) AS rev FROM doc WHERE id=#{id} AND deleted_at IS NULL")
    DocEntity selectAliveAccess(@Param("id") String id);

    /** 通过 doc_link 反链索引表查询引用目标文档的来源及摘要字段，避免全表 JSON_CONTAINS 扫描。 */
    @Select("""
            SELECT d.id, d.kb_id, d.author_id, d.title, d.blocks_json, d.content_markdown
            FROM doc_link dl
            JOIN doc d ON d.id = dl.source_doc_id
            WHERE dl.target_doc_id = #{id}
              AND d.deleted_at IS NULL
              AND d.id != #{id}
            """)
    List<DocEntity> selectBacklinkSources(@Param("id") String id);

    record BacklinkSourceRow(String targetDocId, String id, String kbId, String authorId,
            String title, String blocksJson, String contentMarkdown) {}

    /** 批量按目标文档 ID 集合通过 doc_link 反链索引查询引用来源及摘要字段，避免归档列表全表正文加载。 */
    @Select("""
            <script>
            SELECT dl.target_doc_id AS targetDocId,
                   d.id AS id,
                   d.kb_id AS kbId,
                   d.author_id AS authorId,
                   d.title AS title,
                   d.blocks_json AS blocksJson,
                   d.content_markdown AS contentMarkdown
            FROM doc_link dl
            JOIN doc d ON d.id = dl.source_doc_id
            WHERE dl.target_doc_id IN
            <foreach collection='targetIds' item='targetId' open='(' separator=',' close=')'>
              #{targetId}
            </foreach>
              AND d.deleted_at IS NULL
              AND d.id &lt;&gt; dl.target_doc_id
            ORDER BY dl.target_doc_id, d.id
            </script>
            """)
    List<BacklinkSourceRow> selectBacklinkSourcesForTargets(@Param("targetIds") Collection<String> targetIds);

    record BacklinkStampRow(String id, String kbId, String authorId, String title, Integer rev, LocalDateTime updatedAt) {}

    /** 单篇文档反链来源的轻量标量水印（不读取正文 LOB 列）。 */
    @Select("""
            SELECT d.id AS id,
                   d.kb_id AS kbId,
                   d.author_id AS authorId,
                   d.title AS title,
                   COALESCE(d.rev, 1) AS rev,
                   d.updated_at AS updatedAt
            FROM doc_link dl
            JOIN doc d ON d.id = dl.source_doc_id
            WHERE dl.target_doc_id = #{id}
              AND d.deleted_at IS NULL
              AND d.id != #{id}
            ORDER BY d.id
            """)
    List<BacklinkStampRow> selectBacklinkSourceStamps(@Param("id") String id);

    record DocLinkPair(String sourceDocId, String targetDocId) {}

    /** 覆盖索引读取全部 doc_link 边，供文档列表与目录 ETag 精确感知 [[wikilink]] 变动。 */
    @Select("SELECT source_doc_id AS sourceDocId, target_doc_id AS targetDocId FROM doc_link ORDER BY source_doc_id, target_doc_id")
    List<DocLinkPair> selectAllDocLinks();

    /** 读取单篇文档的出链目标 ID 列表。 */
    @Select("SELECT target_doc_id FROM doc_link WHERE source_doc_id = #{id} ORDER BY target_doc_id")
    List<String> selectOutgoingDocLinkTargets(@Param("id") String id);

    record DocAggregateStamp(long totalCount, long activeCount, long revSum,
            LocalDateTime maxUpdatedAt, LocalDateTime maxCreatedAt,
            LocalDateTime maxDeletedAt, LocalDateTime maxArchivedAt) {}

    /** 文档表轻量聚合水印（标准可移植 SQL，兼容 H2 与 MySQL，不读取任何正文/JSON LOB 列）。 */
    @Select("""
            SELECT COUNT(*) AS totalCount,
                   COALESCE(SUM(CASE WHEN deleted_at IS NULL AND archived_at IS NULL THEN 1 ELSE 0 END), 0) AS activeCount,
                   COALESCE(SUM(COALESCE(rev, 1)), 0) AS revSum,
                   MAX(updated_at) AS maxUpdatedAt,
                   MAX(created_at) AS maxCreatedAt,
                   MAX(deleted_at) AS maxDeletedAt,
                   MAX(archived_at) AS maxArchivedAt
            FROM doc
            """)
    DocAggregateStamp selectAggregateStamp();

    @Delete("DELETE FROM doc_link WHERE source_doc_id = #{sourceDocId}")
    int deleteDocLinks(@Param("sourceDocId") String sourceDocId);

    @Insert({
            "<script>",
            "INSERT IGNORE INTO doc_link (source_doc_id, target_doc_id) VALUES",
            "<foreach collection='targetDocIds' item='targetId' separator=','>",
            "(#{sourceDocId}, #{targetId})",
            "</foreach>",
            "</script>"
    })
    int insertDocLinks(@Param("sourceDocId") String sourceDocId, @Param("targetDocIds") Collection<String> targetDocIds);

    @Delete("DELETE FROM doc_link WHERE source_doc_id IN (SELECT id FROM doc WHERE kb_id = #{kbId})")
    int deleteDocLinksByKb(@Param("kbId") String kbId);

    @Delete("DELETE FROM doc_link WHERE source_doc_id IN (SELECT id FROM doc WHERE folder_id = #{folderId})")
    int deleteDocLinksByFolder(@Param("folderId") String folderId);

    /**
     * 用一条语句保存完整文档树顺序，只改文件夹和序号，不回写可能已被同步刷新的正文快照。
     *
     * @param kbId 知识库 id
     * @param docs 已完成完整性校验且带有目标文件夹和序号的文档
     * @return 匹配并更新的文档数
     */
    @Update({
            "<script>",
            "UPDATE doc",
            "SET folder_id = CASE id",
            "<foreach collection='docs' item='doc'>",
            "WHEN #{doc.id} THEN #{doc.folderId}",
            "</foreach>",
            "END,",
            "ord = CASE id",
            "<foreach collection='docs' item='doc'>",
            "WHEN #{doc.id} THEN #{doc.ord}",
            "</foreach>",
            "END",
            "WHERE kb_id = #{kbId} AND deleted_at IS NULL AND archived_at IS NULL",
            "AND id IN",
            "<foreach collection='docs' item='doc' open='(' separator=',' close=')'>",
            "#{doc.id}",
            "</foreach>",
            "</script>"
    })
    int updateTreeOrders(@Param("kbId") String kbId, @Param("docs") List<DocEntity> docs);

    /** 目录移动仅改归属并递增版本，阻止旧正文快照恢复原文件夹；包含已归档文档。 */
    @Update("UPDATE doc SET folder_id = #{folderId}, rev = COALESCE(rev, 0) + 1 WHERE id = #{id} AND kb_id = #{kbId} AND deleted_at IS NULL")
    int moveDirectoryFolder(@Param("kbId") String kbId, @Param("id") String id, @Param("folderId") String folderId);

    /** 同库或跨库移动文档（含后代子文档）时原子更新归属、序号、版本号与更新时间。 */
    @Update("""
            UPDATE doc
               SET kb_id = #{targetKbId},
                   folder_id = #{folderId},
                   ord = #{ord},
                   rev = COALESCE(rev, 0) + 1,
                   updated_at = #{updatedAt}
             WHERE id = #{id} AND kb_id = #{sourceKbId} AND deleted_at IS NULL
            """)
    int moveToKb(@Param("id") String id, @Param("sourceKbId") String sourceKbId,
            @Param("targetKbId") String targetKbId, @Param("folderId") String folderId,
            @Param("ord") int ord, @Param("updatedAt") LocalDateTime updatedAt);

    /** 新客户端按正文 revision 原子保存；显式写 NULL，避免高级正文与旧块投影发生漂移。 */
    @Update("""
            UPDATE doc
               SET folder_id = #{doc.folderId}, title = #{doc.title}, blocks_json = #{doc.blocksJson},
                   content_json = #{doc.contentJson}, content_markdown = #{doc.contentMarkdown},
                   content_version = #{doc.contentVersion}, links_json = #{doc.linksJson}, tags_json = #{doc.tagsJson},
                   system_generated = #{doc.systemGenerated}, rev = #{doc.rev}, updated_at = #{doc.updatedAt}
             WHERE id = #{doc.id} AND deleted_at IS NULL AND rev = #{expectedRev}
            """)
    int updateIfRevision(@Param("doc") DocEntity doc, @Param("expectedRev") int expectedRev);

    /** 兼容无 expectedRev 的旧客户端与自动生成入口，同时显式写 NULL 清理过期高级快照。 */
    @Update("""
            UPDATE doc
               SET folder_id = #{doc.folderId}, title = #{doc.title}, author_id = #{doc.authorId}, auto = #{doc.auto},
                   blocks_json = #{doc.blocksJson}, content_json = #{doc.contentJson},
                   content_markdown = #{doc.contentMarkdown}, content_version = #{doc.contentVersion},
                   links_json = #{doc.linksJson}, tags_json = #{doc.tagsJson}, system_generated = #{doc.systemGenerated}, rev = #{doc.rev}, updated_at = #{doc.updatedAt},
                   deleted_at = #{doc.deletedAt}, deleted_by = #{doc.deletedBy}, cascade_del = #{doc.cascadeDel}
             WHERE id = #{doc.id}
            """)
    int updateContentSnapshot(@Param("doc") DocEntity doc);

    /** 软删除只改回收站元数据，不覆盖文档正文与归档版本。 */
    @Update("""
            UPDATE doc SET deleted_at = #{deletedAt}, deleted_by = #{deletedBy}, cascade_del = #{cascade}
             WHERE id = #{id}
            """)
    int markDeleted(@Param("id") String id, @Param("deletedAt") LocalDateTime deletedAt,
            @Param("deletedBy") String deletedBy, @Param("cascade") boolean cascade);

    /** 恢复只清除回收站元数据，不回写删除前读取的旧正文。 */
    @Update("""
            UPDATE doc SET deleted_at = NULL, deleted_by = NULL, cascade_del = 0
             WHERE id = #{id}
            """)
    int clearDeleted(@Param("id") String id);

    /** 归档只写生命周期元数据，正文、目录位置与回收站状态都保持不变。 */
    @Update("""
            UPDATE doc SET archived_at = #{archivedAt}, archived_by = #{archivedBy}
             WHERE id = #{id} AND deleted_at IS NULL AND archived_at IS NULL
            """)
    int markArchived(@Param("id") String id, @Param("archivedAt") LocalDateTime archivedAt,
            @Param("archivedBy") String archivedBy);

    /** 取消归档时显式清空元数据，避免 ORM 的 NULL 更新策略漏写。 */
    @Update("""
            UPDATE doc SET archived_at = NULL, archived_by = NULL
             WHERE id = #{id} AND deleted_at IS NULL AND archived_at IS NOT NULL
            """)
    int clearArchived(@Param("id") String id);

    /** 新建自动文档后在同一事务中初始化稳定归档身份与版本。 */
    @Update("""
            UPDATE doc
               SET auto = 1, auto_sync_scope = #{syncScope}, auto_sync_date = #{syncDate},
                   auto_sync_version = #{syncVersion}
             WHERE id = #{id}
               AND auto_sync_scope IS NULL
               AND auto_sync_date IS NULL
            """)
    int initializeAutoArchive(@Param("id") String id, @Param("syncScope") String syncScope,
            @Param("syncDate") LocalDate syncDate, @Param("syncVersion") long syncVersion);

    /** 只有同一归档身份的更高版本能覆盖正文。 */
    @Update("""
            UPDATE doc
               SET folder_id = #{folderId}, title = #{title}, blocks_json = #{blocksJson}, auto = 1,
                   content_json = NULL, content_markdown = NULL, content_version = NULL,
                   rev = rev + 1, auto_sync_scope = #{syncScope}, auto_sync_date = #{syncDate},
                   deleted_at = NULL, deleted_by = NULL, cascade_del = 0,
                   updated_at = CURRENT_TIMESTAMP(6), auto_sync_version = #{syncVersion}
             WHERE id = #{id} AND kb_id = #{kbId}
               AND auto_sync_scope = #{syncScope} AND auto_sync_date = #{syncDate}
               AND (auto_sync_version IS NULL OR auto_sync_version < #{syncVersion})
            """)
    int updateAutoArchive(@Param("id") String id, @Param("kbId") String kbId,
            @Param("folderId") String folderId,
            @Param("title") String title, @Param("blocksJson") String blocksJson,
            @Param("syncScope") String syncScope, @Param("syncDate") LocalDate syncDate,
            @Param("syncVersion") long syncVersion);

    /** 旧块客户端编辑已绑定归档时清掉高级快照，并提升同一全局版本。 */
    @Update("""
            UPDATE doc
               SET folder_id = #{folderId}, title = #{title}, blocks_json = #{blocksJson},
                   content_json = NULL, content_markdown = NULL, content_version = NULL,
                   links_json = #{linksJson}, rev = #{rev}, updated_at = CURRENT_TIMESTAMP(6),
                   auto_sync_version = #{nextVersion}
             WHERE id = #{id} AND deleted_at IS NULL
               AND auto_sync_scope = #{syncScope} AND auto_sync_date = #{syncDate}
               AND auto_sync_version = #{expectedVersion}
            """)
    int updateAutoArchiveManually(@Param("id") String id,
            @Param("folderId") String folderId, @Param("title") String title,
            @Param("blocksJson") String blocksJson, @Param("linksJson") String linksJson,
            @Param("rev") int rev, @Param("syncScope") String syncScope,
            @Param("syncDate") LocalDate syncDate, @Param("expectedVersion") long expectedVersion,
            @Param("nextVersion") long nextVersion);

    /** 高级正文客户端手动编辑已绑定归档，完整 JSON 与 Markdown 在同一条 CAS 中写入。 */
    @Update("""
            UPDATE doc
               SET folder_id = #{folderId}, title = #{title}, blocks_json = #{blocksJson},
                   content_json = #{contentJson}, content_markdown = #{contentMarkdown},
                   content_version = #{contentVersion},
                   links_json = #{linksJson}, rev = #{rev}, updated_at = CURRENT_TIMESTAMP(6),
                   auto_sync_version = #{nextVersion}
             WHERE id = #{id} AND deleted_at IS NULL
               AND auto_sync_scope = #{syncScope} AND auto_sync_date = #{syncDate}
               AND auto_sync_version = #{expectedVersion}
            """)
    int updateAutoArchiveManuallyRich(@Param("id") String id,
            @Param("folderId") String folderId, @Param("title") String title,
            @Param("blocksJson") String blocksJson, @Param("linksJson") String linksJson,
            @Param("contentJson") String contentJson, @Param("contentMarkdown") String contentMarkdown,
            @Param("contentVersion") Integer contentVersion,
            @Param("rev") int rev, @Param("syncScope") String syncScope,
            @Param("syncDate") LocalDate syncDate, @Param("expectedVersion") long expectedVersion,
            @Param("nextVersion") long nextVersion);
}
