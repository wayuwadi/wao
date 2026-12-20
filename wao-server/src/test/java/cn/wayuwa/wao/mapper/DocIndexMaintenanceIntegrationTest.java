package cn.wayuwa.wao.mapper;

import static org.assertj.core.api.Assertions.assertThat;

import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.dto.CreateDocRequest;
import cn.wayuwa.wao.dto.DocBlockDto;
import cn.wayuwa.wao.dto.DocLinkDto;
import cn.wayuwa.wao.dto.PatchDocRequest;
import cn.wayuwa.wao.dto.RichDocContentDto;
import cn.wayuwa.wao.service.KnowledgeAccessService;
import cn.wayuwa.wao.service.KnowledgeService;
import cn.wayuwa.wao.service.NoteAiManagedService;
import cn.wayuwa.wao.service.NoteAssetPrivacyService;
import cn.wayuwa.wao.service.NoteDiscoveryChangeService;
import cn.wayuwa.wao.service.NoteOriginalService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.jdbc.core.JdbcTemplate;

/** 用真实 H2 SQL 验证 doc_asset_ref 与 doc_link 在文档创建、编辑、归档、软删、恢复与彻底清理全链路的一致性。 */
@SpringBootTest(properties =
        "spring.datasource.url=jdbc:h2:mem:docindexmaintenance;DB_CLOSE_DELAY=-1;MODE=MySQL")
class DocIndexMaintenanceIntegrationTest {

    @Autowired private KnowledgeService knowledge;
    @Autowired private DocMapper docMapper;
    @Autowired private NoteAssetPrivacyService privacy;
    @Autowired private JdbcTemplate jdbc;
    @MockBean private NoteAiManagedService noteAiManaged;
    @MockBean private NoteOriginalService noteOriginal;
    @MockBean private NoteDiscoveryChangeService discoveryChanges;

    @BeforeEach
    void recreateTables() {
        jdbc.execute("""
                CREATE ALIAS IF NOT EXISTS UTC_TIMESTAMP AS $$
                java.sql.Timestamp utcTimestamp(int precision) { return new java.sql.Timestamp(System.currentTimeMillis()); }
                $$
                """);
        jdbc.execute("DROP TABLE IF EXISTS im_message_conversion");
        jdbc.execute("DROP TABLE IF EXISTS note_public_share");
        jdbc.execute("DROP TABLE IF EXISTS doc_link");
        jdbc.execute("DROP TABLE IF EXISTS doc_asset_ref");
        jdbc.execute("DROP TABLE IF EXISTS member_note_asset");
        jdbc.execute("DROP TABLE IF EXISTS private_note_asset");
        jdbc.execute("DROP TABLE IF EXISTS doc");
        jdbc.execute("DROP TABLE IF EXISTS kb_folder");
        jdbc.execute("DROP TABLE IF EXISTS kb");
        jdbc.execute("""
                CREATE TABLE kb (
                    id VARCHAR(32) PRIMARY KEY, name VARCHAR(128) NOT NULL,
                    icon VARCHAR(64), color CHAR(7), project_id VARCHAR(32),
                    auto BOOLEAN DEFAULT FALSE, description VARCHAR(512),
                    group_id VARCHAR(32), perm VARCHAR(16) DEFAULT '仅自己',
                    owner_id VARCHAR(32), ord INT DEFAULT 0, notes BOOLEAN DEFAULT FALSE,
                    directory_json CLOB, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE kb_folder (
                    id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32) NOT NULL,
                    name VARCHAR(128) NOT NULL, ord INT DEFAULT 0,
                    deleted_at TIMESTAMP NULL, cascade_del BOOLEAN DEFAULT FALSE
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc (
                    id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32) NOT NULL,
                    folder_id VARCHAR(32) NOT NULL, title VARCHAR(256) NOT NULL DEFAULT '',
                    author_id VARCHAR(32) NOT NULL DEFAULT 'wg', auto BOOLEAN DEFAULT FALSE,
                    system_generated BOOLEAN DEFAULT FALSE, auto_polish_disabled BOOLEAN DEFAULT FALSE,
                    created_label VARCHAR(32), updated_label VARCHAR(32),
                    blocks_json CLOB, content_json CLOB, content_markdown CLOB,
                    content_version INT, links_json CLOB, tags_json CLOB,
                    page_type VARCHAR(20) DEFAULT 'document', drawing_id VARCHAR(32),
                    ord INT DEFAULT 0, created_at TIMESTAMP NULL, updated_at TIMESTAMP NULL,
                    rev INT DEFAULT 1, auto_sync_scope VARCHAR(128), auto_sync_date DATE,
                    auto_sync_version BIGINT, archived_at TIMESTAMP NULL, archived_by VARCHAR(32) NULL,
                    deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL, cascade_del BOOLEAN DEFAULT FALSE
                )
                """);
        jdbc.execute("""
                CREATE TABLE private_note_asset (
                    asset_type VARCHAR(8) NOT NULL, asset_id VARCHAR(64) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_note_asset (
                    asset_type VARCHAR(8) NOT NULL, asset_id VARCHAR(64) NOT NULL,
                    member_id VARCHAR(64) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc_asset_ref (
                    asset_type VARCHAR(8) NOT NULL, asset_id VARCHAR(64) NOT NULL,
                    doc_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id, doc_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc_link (
                    source_doc_id VARCHAR(32) NOT NULL, target_doc_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (source_doc_id, target_doc_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE note_public_share (
                    id CHAR(32) PRIMARY KEY, doc_id VARCHAR(32) NOT NULL,
                    revoked_at TIMESTAMP NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(room_id, seq, kind, target_id)
                )
                """);

        jdbc.update("INSERT INTO kb(id,name,perm,owner_id,notes) VALUES ('kb-priv','私有库','仅自己','owner',FALSE),('kb-pub','共享库','成员可编辑','owner',FALSE)");
        jdbc.update("INSERT INTO kb_folder(id,kb_id,name) VALUES ('f-priv','kb-priv','目录1'),('f-pub','kb-pub','目录2')");
    }

    @Test
    void docAssetRefTracksCreateUpdateSoftDeleteRestoreAndPurge() {
        var created = KnowledgeAccessService.asMember("owner", () -> knowledge.createDoc(
                new CreateDocRequest("kb-priv", "f-priv", "私有文档", null,
                        List.of(new DocBlockDto(null, null, "配图 /api/images/imgA/raw 附件 /api/files/fileA/download", null, null)),
                        new RichDocContentDto(1, null, "![图](/api/images/imgA/raw) [件](/api/files/fileA/download)"),
                        "document"),
                "owner"));

        assertThat(jdbc.queryForList(
                "SELECT asset_type, asset_id FROM doc_asset_ref WHERE doc_id = ? ORDER BY asset_type, asset_id",
                created.id()))
                .extracting(row -> row.get("ASSET_TYPE") + ":" + row.get("ASSET_ID"))
                .containsExactly("files:fileA", "images:imgA");
        assertThat(KnowledgeAccessService.asMember("other", () -> privacy.canRead("images", "imgA"))).isFalse();
        assertThat(KnowledgeAccessService.asMember("owner", () -> privacy.canRead("images", "imgA"))).isTrue();

        // 更新正文：替换为 imgB，移除 imgA 和 fileA 的引用
        KnowledgeAccessService.asMember("owner", () -> knowledge.updateDoc(created.id(),
                new PatchDocRequest("私有文档", List.of(),
                        new RichDocContentDto(1, null, "![新图](/api/images/imgB/raw)"),
                        null, null, created.rev())));
        assertThat(jdbc.queryForList("SELECT asset_id FROM doc_asset_ref WHERE doc_id = ?", String.class, created.id()))
                .containsExactly("imgB");
        assertThat(KnowledgeAccessService.asMember("other", () -> privacy.canRead("images", "imgB"))).isFalse();

        // 软删除保留 doc_asset_ref，但 deleted_at 非空阻止读取；恢复后立即重新可读
        KnowledgeAccessService.asMember("owner", () -> {
            knowledge.deleteDoc(created.id(), "owner");
            return null;
        });
        assertThat(KnowledgeAccessService.asMember("owner", () -> privacy.canRead("images", "imgB"))).isFalse();
        KnowledgeAccessService.asMember("owner", () -> {
            knowledge.restore("doc", created.id());
            return null;
        });
        assertThat(KnowledgeAccessService.asMember("owner", () -> privacy.canRead("images", "imgB"))).isTrue();

        // 彻底删除清理 doc_asset_ref
        KnowledgeAccessService.asMember("owner", () -> {
            knowledge.deleteDoc(created.id(), "owner");
            knowledge.purge("doc", created.id());
            return null;
        });
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM doc_asset_ref WHERE doc_id = ?",
                Integer.class, created.id())).isZero();
    }

    @Test
    void docLinkMaintainsBacklinksAcrossUpdateArchiveSoftDeleteRestoreAndPurge() {
        var target = KnowledgeAccessService.asMember("owner", () -> knowledge.createDoc(
                new CreateDocRequest("kb-pub", "f-pub", "目标文档", null, List.of(), null, "document"), "owner"));
        var source = KnowledgeAccessService.asMember("owner", () -> knowledge.createDoc(
                new CreateDocRequest("kb-pub", "f-pub", "来源文档", null, List.of(), null, "document"), "owner"));
        var archived = KnowledgeAccessService.asMember("owner", () -> knowledge.createDoc(
                new CreateDocRequest("kb-pub", "f-pub", "归档来源", null, List.of(), null, "document"), "owner"));

        // 更新出链（含重复 doc 链、自链、非 doc 链）
        KnowledgeAccessService.asMember("owner", () -> knowledge.updateDoc(source.id(),
                new PatchDocRequest(null, null, null, List.of(
                        new DocLinkDto("doc", target.id()),
                        new DocLinkDto("doc", target.id()),
                        new DocLinkDto("doc", source.id()),
                        new DocLinkDto("task", "t1")),
                        null, source.rev())));
        KnowledgeAccessService.asMember("owner", () -> knowledge.updateDoc(archived.id(),
                new PatchDocRequest(null, null, null, List.of(new DocLinkDto("doc", target.id())),
                        null, archived.rev())));
        docMapper.markArchived(archived.id(), LocalDateTime.now(), "owner");

        assertThat(docMapper.selectBacklinkSources(target.id()))
                .extracting(DocEntity::getId)
                .containsExactlyInAnyOrder(source.id(), archived.id());

        // 软删来源后自动从反链消失；恢复后重新出现
        KnowledgeAccessService.asMember("owner", () -> {
            knowledge.deleteDoc(source.id(), "owner");
            return null;
        });
        assertThat(docMapper.selectBacklinkSources(target.id()))
                .extracting(DocEntity::getId)
                .containsExactly(archived.id());
        KnowledgeAccessService.asMember("owner", () -> {
            knowledge.restore("doc", source.id());
            return null;
        });
        assertThat(docMapper.selectBacklinkSources(target.id()))
                .extracting(DocEntity::getId)
                .containsExactlyInAnyOrder(source.id(), archived.id());

        // 更新来源移出目标出链后，doc_link 同步清除
        int latestRev = KnowledgeAccessService.asMember("owner", () -> knowledge.getDocRevision(source.id()));
        KnowledgeAccessService.asMember("owner", () -> knowledge.updateDoc(source.id(),
                new PatchDocRequest(null, null, null, List.of(), null, latestRev)));
        assertThat(docMapper.selectBacklinkSources(target.id()))
                .extracting(DocEntity::getId)
                .containsExactly(archived.id());

        // 彻底删除文件夹/知识库时清理 doc_link
        KnowledgeAccessService.asMember("owner", () -> {
            knowledge.deleteDoc(archived.id(), "owner");
            knowledge.purge("folder", "f-pub");
            return null;
        });
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM doc_link", Integer.class)).isZero();
    }
}
