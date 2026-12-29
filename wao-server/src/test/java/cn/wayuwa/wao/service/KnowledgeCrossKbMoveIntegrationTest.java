package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.controller.DocController;
import cn.wayuwa.wao.dto.MoveDocRequest;
import cn.wayuwa.wao.dto.MoveDocResponse;
import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:knowledgecrosskbmove;DB_CLOSE_DELAY=-1;MODE=MySQL")
class KnowledgeCrossKbMoveIntegrationTest {

    @Autowired KnowledgeService knowledge;
    @Autowired DocController docController;
    @Autowired DrawingFileService drawings;
    @Autowired com.fasterxml.jackson.databind.ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    MacSync macSync;

    @BeforeEach
    void setUpSchemaAndFixtures() {
        jdbc.execute("SET REFERENTIAL_INTEGRITY FALSE");
        for (String table : List.of(
                "drawing_public_share", "drawing_group_assignment", "drawing_group",
                "drawing_file_version", "drawing_file", "doc_link", "doc_asset_ref",
                "im_message_conversion", "doc", "kb_folder", "kb", "member_preference", "system_setting")) {
            jdbc.execute("DROP TABLE IF EXISTS " + table);
        }
        jdbc.execute("SET REFERENTIAL_INTEGRITY TRUE");

        jdbc.execute("""
                CREATE TABLE system_setting (
                    cfg_key VARCHAR(128) PRIMARY KEY,
                    cfg_value TEXT
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_preference (
                    member_id VARCHAR(32) NOT NULL,
                    pref_key VARCHAR(64) NOT NULL,
                    pref_value TEXT NOT NULL,
                    updated_at TIMESTAMP NOT NULL,
                    PRIMARY KEY (member_id, pref_key)
                )
                """);
        jdbc.execute("""
                CREATE TABLE kb (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(128) NOT NULL,
                    icon VARCHAR(64) NOT NULL DEFAULT 'ri-book-2-line',
                    color CHAR(7) NOT NULL DEFAULT '#4358D6',
                    project_id VARCHAR(32),
                    auto TINYINT(1) NOT NULL DEFAULT 0,
                    description VARCHAR(512),
                    group_id VARCHAR(32),
                    perm VARCHAR(32) NOT NULL DEFAULT '仅自己',
                    owner_id VARCHAR(32),
                    ord INT NOT NULL DEFAULT 0,
                    notes TINYINT(1) NOT NULL DEFAULT 0,
                    directory_json TEXT,
                    deleted_at TIMESTAMP NULL,
                    deleted_by VARCHAR(32) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE kb_folder (
                    id VARCHAR(32) PRIMARY KEY,
                    kb_id VARCHAR(32) NOT NULL,
                    name VARCHAR(128) NOT NULL,
                    ord INT NOT NULL DEFAULT 0,
                    deleted_at TIMESTAMP NULL,
                    cascade_del TINYINT(1) NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc (
                    id VARCHAR(32) PRIMARY KEY,
                    kb_id VARCHAR(32) NOT NULL,
                    folder_id VARCHAR(32) NOT NULL,
                    title VARCHAR(256) NOT NULL DEFAULT '',
                    page_type VARCHAR(32) NOT NULL DEFAULT 'document',
                    drawing_id VARCHAR(32) NULL,
                    author_id VARCHAR(32) NOT NULL,
                    auto TINYINT(1) NOT NULL DEFAULT 0,
                    system_generated TINYINT(1) NOT NULL DEFAULT 0,
                    auto_polish_disabled TINYINT(1) NOT NULL DEFAULT 0,
                    created_label VARCHAR(32),
                    updated_label VARCHAR(32),
                    blocks_json TEXT,
                    content_json TEXT,
                    content_markdown TEXT,
                    content_version INT,
                    tags_json TEXT,
                    links_json TEXT,
                    ord INT NOT NULL DEFAULT 0,
                    created_at TIMESTAMP NULL,
                    updated_at TIMESTAMP NULL,
                    rev INT NOT NULL DEFAULT 1,
                    deleted_at TIMESTAMP NULL,
                    deleted_by VARCHAR(32) NULL,
                    cascade_del TINYINT(1) NOT NULL DEFAULT 0,
                    archived_at TIMESTAMP NULL,
                    archived_by VARCHAR(32) NULL,
                    auto_sync_scope VARCHAR(128) NULL,
                    auto_sync_date DATE NULL,
                    auto_sync_version BIGINT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc_link (
                    source_doc_id VARCHAR(32) NOT NULL,
                    target_doc_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (source_doc_id, target_doc_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE drawing_file (
                    id VARCHAR(32) PRIMARY KEY,
                    owner_member_id VARCHAR(32) NOT NULL,
                    title VARCHAR(128) NOT NULL,
                    engine VARCHAR(16) NOT NULL DEFAULT 'excalidraw',
                    scene_json TEXT,
                    revision INT NOT NULL DEFAULT 1,
                    created_at TIMESTAMP NULL,
                    updated_at TIMESTAMP NULL,
                    knowledge_doc_id VARCHAR(32) NULL,
                    deleted_at TIMESTAMP NULL,
                    FOREIGN KEY (knowledge_doc_id) REFERENCES doc(id) ON DELETE CASCADE
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY,
                    room_id VARCHAR(64) NOT NULL,
                    seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL,
                    creator_id VARCHAR(32) NOT NULL,
                    target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL,
                    meta_json TEXT,
                    created_at TIMESTAMP NULL,
                    updated_at TIMESTAMP NULL
                )
                """);
        macSync = new MacSync(knowledge, drawings, null, null, jdbc, json, null);

        LocalDateTime t0 = LocalDateTime.of(2026, 12, 1, 9, 0);
        // kb-notes (小记)
        jdbc.update("INSERT INTO kb(id,name,perm,owner_id,ord,notes) VALUES('kb-notes','小记','仅自己','m1',0,1)");
        jdbc.update("INSERT INTO kb_folder(id,kb_id,name,ord) VALUES('kb-notes-f','kb-notes','小记',1)");
        jdbc.update("""
                INSERT INTO doc(id,kb_id,folder_id,title,author_id,blocks_json,links_json,ord,created_at,updated_at,rev)
                VALUES('n1','kb-notes','kb-notes-f','随手记','m1','[]','[]',1,?,?,1)
                """, Timestamp.valueOf(t0), Timestamp.valueOf(t0));

        // kb1 (source, owned by m1, 仅自己)
        String kb1Dir = """
                {
                  "f:f1": "",
                  "d:root": "f:f1",
                  "d:child1": "d:root",
                  "d:grand": "d:child1",
                  "f:sub": "d:root",
                  "d:subdoc": "f:sub",
                  "d:drawdoc": "f:f1",
                  "d:stay": "f:f1",
                  "d:archived": "f:f1",
                  "__order": "f:f1,d:root,d:child1,d:grand,f:sub,d:subdoc,d:drawdoc,d:stay,d:archived"
                }
                """;
        jdbc.update("INSERT INTO kb(id,name,perm,owner_id,ord,notes,directory_json) VALUES('kb1','源知识库','仅自己','m1',1,0,?)", kb1Dir);
        jdbc.update("INSERT INTO kb_folder(id,kb_id,name,ord) VALUES('f1','kb1','主目录',1)");
        jdbc.update("INSERT INTO kb_folder(id,kb_id,name,ord) VALUES('sub','kb1','嵌套子分组',2)");

        insertDoc("root", "kb1", "f1", "父文档", "document", null, "m1", 1, t0, 2, null);
        insertDoc("child1", "kb1", "f1", "二级子文档", "document", null, "m1", 2, t0, 3, null);
        insertDoc("grand", "kb1", "f1", "三级孙文档", "document", null, "m1", 3, t0, 1, null);
        insertDoc("subdoc", "kb1", "sub", "嵌套分组内文档", "document", null, "m1", 1, t0, 4, null);
        insertDoc("drawdoc", "kb1", "f1", "系统架构画板", "drawing", "dr1", "m1", 4, t0, 1, null);
        insertDoc("stay", "kb1", "f1", "留守文档", "document", null, "m1", 5, t0, 1, null);
        insertDoc("archived", "kb1", "f1", "归档文档", "document", null, "m1", 6, t0, 1, t0);
        jdbc.update("""
                INSERT INTO drawing_file(id,owner_member_id,title,engine,scene_json,revision,created_at,updated_at,knowledge_doc_id)
                VALUES('dr1','m1','系统架构画板','drawio',?,2,?,?,'drawdoc')
                """, DrawingFileService.EMPTY_DRAWIO_SCENE, Timestamp.valueOf(t0), Timestamp.valueOf(t0));

        // kb2 (target, shared 成员可编辑, owned by m1)
        String kb2Dir = """
                {
                  "f:tf1": "",
                  "d:texist": "f:tf1",
                  "d:tarchived": "f:tf1",
                  "__order": "f:tf1,d:texist,d:tarchived"
                }
                """;
        jdbc.update("INSERT INTO kb(id,name,perm,owner_id,ord,notes,directory_json) VALUES('kb2','目标共享库','成员可编辑','m1',2,0,?)", kb2Dir);
        jdbc.update("INSERT INTO kb_folder(id,kb_id,name,ord) VALUES('tf1','kb2','目标分组',1)");
        insertDoc("texist", "kb2", "tf1", "目标已有文档", "document", null, "m1", 1, t0, 1, null);
        insertDoc("tarchived", "kb2", "tf1", "目标归档文档", "document", null, "m1", 2, t0, 1, t0);

        // kb3 (blank KB owned by m1, ZERO folders)
        jdbc.update("INSERT INTO kb(id,name,perm,owner_id,ord,notes) VALUES('kb3','空白知识库','仅自己','m1',3,0)");

        // kb-private-m2 (private KB owned by m2, inaccessible to m1)
        jdbc.update("INSERT INTO kb(id,name,perm,owner_id,ord,notes) VALUES('kb-m2','他人私有库','仅自己','m2',4,0)");
        jdbc.update("INSERT INTO kb_folder(id,kb_id,name,ord) VALUES('fm2','kb-m2','他人目录',1)");

        // kb-deleted (soft-deleted KB owned by m1)
        jdbc.update("INSERT INTO kb(id,name,perm,owner_id,ord,notes,deleted_at) VALUES('kb-del','已删除库','仅自己','m1',5,0,?)",
                Timestamp.valueOf(t0));
    }

    private void insertDoc(String id, String kbId, String folderId, String title, String pageType,
            String drawingId, String authorId, int ord, LocalDateTime at, int rev, LocalDateTime archivedAt) {
        jdbc.update("""
                INSERT INTO doc(id,kb_id,folder_id,title,page_type,drawing_id,author_id,blocks_json,links_json,ord,created_at,updated_at,rev,archived_at)
                VALUES(?,?,?,?,?,?,?,'[]','[]',?,?,?,?,?)
                """, id, kbId, folderId, title, pageType, drawingId, authorId, ord,
                Timestamp.valueOf(at), Timestamp.valueOf(at), rev,
                archivedAt == null ? null : Timestamp.valueOf(archivedAt));
    }

    @Test
    void crossKbMoveRecursivelyUpdatesAllDescendantsNestedFoldersDirectoryAndTimestamps() {
        LocalDateTime beforeMove = LocalDateTime.of(2026, 12, 1, 9, 0);

        MoveDocResponse res = KnowledgeAccessService.asMember("m1",
                () -> docController.move("root", new MoveDocRequest("kb2", "f:tf1", "d:texist")).data());

        assertThat(res.doc().id()).isEqualTo("root");
        assertThat(res.doc().kbId()).isEqualTo("kb2");
        assertThat(res.doc().folderId()).isEqualTo("tf1");
        assertThat(res.doc().rev()).isEqualTo(3);
        assertThat(res.movedDocIds()).containsExactly("root", "child1", "grand", "subdoc");

        // All descendant docs updated in DB with new kb_id, folder_id, bumped rev, newer updated_at
        Map<String, Object> rootRow = jdbc.queryForMap("SELECT kb_id,folder_id,rev,updated_at FROM doc WHERE id='root'");
        Map<String, Object> childRow = jdbc.queryForMap("SELECT kb_id,folder_id,rev,updated_at FROM doc WHERE id='child1'");
        Map<String, Object> grandRow = jdbc.queryForMap("SELECT kb_id,folder_id,rev,updated_at FROM doc WHERE id='grand'");
        Map<String, Object> subdocRow = jdbc.queryForMap("SELECT kb_id,folder_id,rev,updated_at FROM doc WHERE id='subdoc'");
        Map<String, Object> stayRow = jdbc.queryForMap("SELECT kb_id,folder_id,rev FROM doc WHERE id='stay'");

        assertThat(rootRow).containsEntry("kb_id", "kb2").containsEntry("folder_id", "tf1").containsEntry("rev", 3);
        assertThat(childRow).containsEntry("kb_id", "kb2").containsEntry("folder_id", "tf1").containsEntry("rev", 4);
        assertThat(grandRow).containsEntry("kb_id", "kb2").containsEntry("folder_id", "tf1").containsEntry("rev", 2);
        assertThat(subdocRow).containsEntry("kb_id", "kb2").containsEntry("folder_id", "sub").containsEntry("rev", 5);
        assertThat(((Timestamp) rootRow.get("updated_at")).toLocalDateTime()).isAfter(beforeMove);
        assertThat(((Timestamp) childRow.get("updated_at")).toLocalDateTime()).isAfter(beforeMove);
        assertThat(((Timestamp) grandRow.get("updated_at")).toLocalDateTime()).isAfter(beforeMove);
        assertThat(((Timestamp) subdocRow.get("updated_at")).toLocalDateTime()).isAfter(beforeMove);

        // Nested folder moved to kb2; unaffected doc stays in kb1
        assertThat(jdbc.queryForObject("SELECT kb_id FROM kb_folder WHERE id='sub'", String.class)).isEqualTo("kb2");
        assertThat(stayRow).containsEntry("kb_id", "kb1").containsEntry("folder_id", "f1").containsEntry("rev", 1);

        // Source KB has no ghost entries
        assertThat(res.sourceKb().id()).isEqualTo("kb1");
        assertThat(res.sourceKb().directory()).doesNotContainKeys("d:root", "d:child1", "d:grand", "f:sub", "d:subdoc");
        assertThat(res.sourceKb().directoryOrder()).doesNotContain("d:root", "d:child1", "d:grand", "f:sub", "d:subdoc");
        assertThat(res.sourceKb().folders()).extracting("id").containsExactly("f1");

        // Target KB places d:root before d:texist and preserves full hierarchy
        assertThat(res.targetKb().id()).isEqualTo("kb2");
        assertThat(res.targetKb().directory())
                .containsEntry("d:root", "f:tf1")
                .containsEntry("d:child1", "d:root")
                .containsEntry("d:grand", "d:child1")
                .containsEntry("f:sub", "d:root")
                .containsEntry("d:subdoc", "f:sub");
        assertThat(res.targetKb().directoryOrder().indexOf("d:root"))
                .isLessThan(res.targetKb().directoryOrder().indexOf("d:texist"));
    }

    @Test
    void crossKbMoveToBlankKbRootAutoCreatesDefaultFolder() {
        MoveDocResponse res = KnowledgeAccessService.asMember("m1",
                () -> knowledge.moveDoc("stay", new MoveDocRequest("kb3", null)));

        assertThat(res.doc().kbId()).isEqualTo("kb3");
        assertThat(res.doc().folderId()).isNotBlank();
        assertThat(res.targetKb().folders()).hasSize(1);
        assertThat(res.targetKb().folders().get(0).name()).isEqualTo("文档");
        assertThat(res.targetKb().folders().get(0).docs()).containsExactly("stay");
        assertThat(res.targetKb().directory()).containsEntry("d:stay", "f:" + res.doc().folderId());
    }

    @Test
    void crossKbMoveOfDrawingDocPreservesDrawingLinkAndUpdatesMacSync() {
        Map<String, String> fpBefore = KnowledgeAccessService.asMember("m1", () -> macSync.fingerprints("m1"));
        var kbPageBefore = KnowledgeAccessService.asMember("m1", () -> macSync.pull("m1", "kb", Map.of()));
        var docPageBefore = KnowledgeAccessService.asMember("m1", () -> macSync.pull("m1", "doc", Map.of()));
        var drawingPageBefore = KnowledgeAccessService.asMember("m1", () -> macSync.pull("m1", "drawing", Map.of()));

        Map<String, String> knownKbs = kbPageBefore.items().stream()
                .collect(java.util.stream.Collectors.toMap(MacSync.Item::id, MacSync.Item::version));
        Map<String, String> knownDocs = docPageBefore.items().stream()
                .collect(java.util.stream.Collectors.toMap(MacSync.Item::id, MacSync.Item::version));
        Map<String, String> knownDrawings = drawingPageBefore.items().stream()
                .collect(java.util.stream.Collectors.toMap(MacSync.Item::id, MacSync.Item::version));

        // Move drawing doc and parent doc subtree from kb1 -> kb2
        MoveDocResponse drawMove = KnowledgeAccessService.asMember("m1",
                () -> knowledge.moveDoc("drawdoc", new MoveDocRequest("kb2", "d:texist")));
        KnowledgeAccessService.asMember("m1",
                () -> knowledge.moveDoc("root", new MoveDocRequest("kb2", "f:tf1")));

        assertThat(drawMove.doc().kbId()).isEqualTo("kb2");
        assertThat(drawMove.doc().pageType()).isEqualTo("drawing");
        assertThat(drawMove.doc().drawingId()).isEqualTo("dr1");
        assertThat(drawMove.targetKb().directory()).containsEntry("d:drawdoc", "d:texist");

        // DrawingFileService immediately reflects new kbId and grants collaborator m2 access
        var drawingForOwner = KnowledgeAccessService.asMember("m1", () -> drawings.get("dr1", "m1"));
        assertThat(drawingForOwner.kbId()).isEqualTo("kb2");
        assertThat(drawingForOwner.docId()).isEqualTo("drawdoc");
        var drawingForCollab = KnowledgeAccessService.asMember("m2", () -> drawings.get("dr1", "m2"));
        assertThat(drawingForCollab.kbId()).isEqualTo("kb2");

        // MacSync detects changes across kb, doc, and drawing
        Map<String, String> fpAfter = KnowledgeAccessService.asMember("m1", () -> macSync.fingerprints("m1"));
        assertThat(fpAfter.get("kb")).isNotEqualTo(fpBefore.get("kb"));
        assertThat(fpAfter.get("doc")).isNotEqualTo(fpBefore.get("doc"));
        assertThat(fpAfter.get("drawing")).isNotEqualTo(fpBefore.get("drawing"));

        var kbPull = KnowledgeAccessService.asMember("m1", () -> macSync.pull("m1", "kb", knownKbs));
        assertThat(kbPull.items()).extracting(MacSync.Item::id).containsExactlyInAnyOrder("kb1", "kb2");

        var docPull = KnowledgeAccessService.asMember("m1", () -> macSync.pull("m1", "doc", knownDocs));
        assertThat(docPull.items()).extracting(MacSync.Item::id)
                .containsExactlyInAnyOrder("root", "child1", "grand", "subdoc");
        assertThat(docPull.items()).allSatisfy(item -> assertThat(item.parent()).isEqualTo("kb2"));

        var drawingPull = KnowledgeAccessService.asMember("m1", () -> macSync.pull("m1", "drawing", knownDrawings));
        assertThat(drawingPull.items()).singleElement().satisfies(item -> {
            assertThat(item.id()).isEqualTo("dr1");
            assertThat(item.parent()).isEqualTo("kb2");
        });
        @SuppressWarnings("unchecked")
        Map<String, Object> drawWeb = (Map<String, Object>) drawingPull.web().get("dr1");
        assertThat(drawWeb).containsEntry("kbId", "kb2").containsEntry("docId", "drawdoc");
    }

    @Test
    void movingSharedDocIntoPrivateKbRemovesItFromCollaboratorMacSync() {
        var collabBefore = KnowledgeAccessService.asMember("m2", () -> macSync.pull("m2", "doc", Map.of()));
        Map<String, String> collabKnown = collabBefore.items().stream()
                .collect(java.util.stream.Collectors.toMap(MacSync.Item::id, MacSync.Item::version));
        assertThat(collabKnown).containsKey("texist");

        // Owner m1 moves texist from shared kb2 into private kb1
        KnowledgeAccessService.asMember("m1", () -> knowledge.moveDoc("texist", new MoveDocRequest("kb1", "f:f1")));

        var collabAfter = KnowledgeAccessService.asMember("m2", () -> macSync.pull("m2", "doc", collabKnown));
        assertThat(collabAfter.removed()).contains("texist");
        assertThat(collabAfter.items()).isEmpty();
    }

    @Test
    void sameKbMoveReturnsBothSourceAndTargetKbAsLatestAndSupportsSortOrder() {
        MoveDocResponse res = KnowledgeAccessService.asMember("m1",
                () -> knowledge.moveDoc("stay", new MoveDocRequest(null, "f:f1", null, null, 0)));

        assertThat(res.doc().kbId()).isEqualTo("kb1");
        assertThat(res.sourceKb()).isEqualTo(res.targetKb());
        assertThat(res.targetKb().directoryOrder().indexOf("d:stay"))
                .isLessThan(res.targetKb().directoryOrder().indexOf("d:root"));
    }

    @Test
    void rejectsMovingIntoSelfOrAnyDescendant() {
        KnowledgeAccessService.asMember("m1", () -> {
            assertThatThrownBy(() -> knowledge.moveDoc("root", new MoveDocRequest("kb1", "d:root")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("后代");
            assertThatThrownBy(() -> knowledge.moveDoc("root", new MoveDocRequest("kb1", "d:child1")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("后代");
            assertThatThrownBy(() -> knowledge.moveDoc("root", new MoveDocRequest("kb1", "d:grand")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("后代");
            assertThatThrownBy(() -> knowledge.moveDoc("root", new MoveDocRequest("kb1", "f:sub")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("后代");
            return null;
        });
    }

    @Test
    void enforcesPermissionsAndExposesCanCreateDocInKbList() {
        // m1 cannot move into m2's private KB
        assertThatThrownBy(() -> KnowledgeAccessService.asMember("m1",
                () -> knowledge.moveDoc("stay", new MoveDocRequest("kb-m2", "f:fm2"))))
                .isInstanceOf(NotFoundException.class);
        // m2 cannot move m1's private doc out of kb1
        assertThatThrownBy(() -> KnowledgeAccessService.asMember("m2",
                () -> knowledge.moveDoc("stay", new MoveDocRequest("kb-m2", "f:fm2"))))
                .isInstanceOf(NotFoundException.class);
        // Confirm DB untouched
        assertThat(jdbc.queryForObject("SELECT kb_id FROM doc WHERE id='stay'", String.class)).isEqualTo("kb1");

        // listKbs exposes canCreateDoc=true for ordinary editable KBs and false for kb-notes
        var kbsForM1 = KnowledgeAccessService.asMember("m1", () -> knowledge.listKbs());
        assertThat(kbsForM1).filteredOn(k -> k.id().equals("kb-notes")).singleElement()
                .satisfies(k -> assertThat(k.canCreateDoc()).isFalse());
        assertThat(kbsForM1).filteredOn(k -> k.id().equals("kb1")).singleElement()
                .satisfies(k -> assertThat(k.canCreateDoc()).isTrue());
        assertThat(kbsForM1).filteredOn(k -> k.id().equals("kb2")).singleElement()
                .satisfies(k -> assertThat(k.canCreateDoc()).isTrue());
        assertThat(kbsForM1).noneMatch(k -> k.id().equals("kb-m2") || k.id().equals("kb-del"));
    }

    @Test
    void rejectsNotesKbArchivedDocsAndMissingOrDeletedTargets() {
        KnowledgeAccessService.asMember("m1", () -> {
            // Move out of kb-notes -> 400
            assertThatThrownBy(() -> knowledge.moveDoc("n1", new MoveDocRequest("kb1", "f:f1")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("小记");
            // Move into kb-notes -> 400
            assertThatThrownBy(() -> knowledge.moveDoc("stay", new MoveDocRequest("kb-notes", "f:kb-notes-f")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("小记");
            // Move archived doc -> 400
            assertThatThrownBy(() -> knowledge.moveDoc("archived", new MoveDocRequest("kb2", "f:tf1")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("归档");
            // Move into archived target parent doc -> 400
            assertThatThrownBy(() -> knowledge.moveDoc("stay", new MoveDocRequest("kb2", "d:tarchived")))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("归档");
            // Target KB missing or soft-deleted -> 404
            assertThatThrownBy(() -> knowledge.moveDoc("stay", new MoveDocRequest("kb-nonexistent", null)))
                    .isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.moveDoc("stay", new MoveDocRequest("kb-del", null)))
                    .isInstanceOf(NotFoundException.class);
            // Target parent missing or in wrong KB -> 404
            assertThatThrownBy(() -> knowledge.moveDoc("stay", new MoveDocRequest("kb2", "f:f1")))
                    .isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.moveDoc("stay", new MoveDocRequest("kb2", "d:no-such-doc")))
                    .isInstanceOf(NotFoundException.class);
            return null;
        });
    }
}
