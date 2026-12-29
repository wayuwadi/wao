package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.controller.KbController;
import cn.wayuwa.wao.controller.MemberPreferenceController;
import cn.wayuwa.wao.dto.CreateKbRequest;
import cn.wayuwa.wao.dto.KbDto;
import cn.wayuwa.wao.dto.ReorderKbsRequest;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:kborderintegration;DB_CLOSE_DELAY=-1;MODE=MySQL")
class KbOrderIntegrationTest {

    @Autowired KnowledgeService knowledge;
    @Autowired KbController kbController;
    @Autowired MemberPreferenceController preferenceController;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void setUpSchemaAndFixtures() {
        jdbc.execute("SET REFERENTIAL_INTEGRITY FALSE");
        for (String table : List.of("doc", "kb_folder", "kb", "member_preference", "system_setting")) {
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

        // Shared and private spaces matching production mix
        jdbc.update("""
                INSERT INTO kb (id, name, perm, owner_id, ord, notes) VALUES
                ('kb-notes', '小记', '成员可编辑', 'wg', 0, 1),
                ('kb-shared-1', '娃哥工作', '成员可编辑', 'wg', 1, 0),
                ('kb-shared-2', '群聊沉淀', '成员可编辑', 'wg', 2, 0),
                ('kb-wg-priv', '我的工作', '仅自己', 'wg', 3, 0),
                ('kb-wd-priv', '娃弟私密', '仅自己', 'wd', 4, 0),
                ('kb-deleted', '已删除库', '成员可编辑', 'wg', 5, 0)
                """);
        jdbc.update("UPDATE kb SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'kb-deleted'");
    }

    private List<String> nonNoteKbIds(String memberId) {
        return KnowledgeAccessService.asMember(memberId, () -> knowledge.listKbs()).stream()
                .filter(kb -> !kb.notes())
                .map(KbDto::id)
                .toList();
    }

    @Test
    void multiUserOrdersAreStrictlyIsolatedAndPersistAcrossReads() {
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-shared-1", "kb-shared-2", "kb-wg-priv");
        assertThat(nonNoteKbIds("wd")).containsExactly("kb-shared-1", "kb-shared-2", "kb-wd-priv");

        // wg reorders spaces: 我的工作 -> 娃哥工作 -> 群聊沉淀
        List<String> wgSaved = knowledge.reorderKbs(
                new ReorderKbsRequest(List.of("kb-wg-priv", "kb-shared-1", "kb-shared-2")), "wg");
        assertThat(wgSaved).containsExactly("kb-wg-priv", "kb-shared-1", "kb-shared-2");

        // wg sees new order; wd is completely unaffected
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-wg-priv", "kb-shared-1", "kb-shared-2");
        assertThat(nonNoteKbIds("wd")).containsExactly("kb-shared-1", "kb-shared-2", "kb-wd-priv");

        // wd independently reorders: 群聊沉淀 -> 娃弟私密 -> 娃哥工作
        List<String> wdSaved = knowledge.reorderKbs(
                new ReorderKbsRequest(List.of("kb-shared-2", "kb-wd-priv", "kb-shared-1")), "wd");
        assertThat(wdSaved).containsExactly("kb-shared-2", "kb-wd-priv", "kb-shared-1");

        // Both members retain their own distinct persisted orders
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-wg-priv", "kb-shared-1", "kb-shared-2");
        assertThat(nonNoteKbIds("wd")).containsExactly("kb-shared-2", "kb-wd-priv", "kb-shared-1");
    }

    @Test
    void newKnowledgeBasesAppendToEndInDefaultOrderAndDeletedOrUnauthorizedIdsAreIgnored() {
        // Save preference containing duplicates, deleted KB, another member's private KB, kb-notes, blank & unknown IDs
        List<String> dirtyInput = Arrays.asList(
                null, "  ", "kb-wd-priv", "kb-deleted", "kb-notes", "kb-nonexistent",
                "kb-wg-priv", "kb-wg-priv", "kb-shared-2");
        List<String> saved = knowledge.reorderKbs(new ReorderKbsRequest(dirtyInput), "wg");

        // Sanitized persisted preference keeps only valid visible non-note KBs; unmentioned kb-shared-1 appends at end
        assertThat(saved).containsExactly("kb-wg-priv", "kb-shared-2", "kb-shared-1");
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-wg-priv", "kb-shared-2", "kb-shared-1");

        String storedRaw = jdbc.queryForObject(
                "SELECT pref_value FROM member_preference WHERE member_id = 'wg' AND pref_key = ?",
                String.class, KnowledgeService.KB_ORDER_PREFERENCE_KEY);
        assertThat(storedRaw).isEqualTo("[\"kb-wg-priv\",\"kb-shared-2\"]");

        // Newly created KB appends to the end in default ord order
        KbDto created = KnowledgeAccessService.asMember("wg",
                () -> knowledge.createKb(new CreateKbRequest("新项目知识库", null, null, null, null, null, null)));
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-wg-priv", "kb-shared-2", "kb-shared-1", created.id());

        // If a previously ordered KB is later soft-deleted or loses permission, listKbs ignores it cleanly
        jdbc.update("UPDATE kb SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'kb-shared-2'");
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-wg-priv", "kb-shared-1", created.id());

        // Even if preference table contains a revoked/foreign ID directly, read-time merge strips it safely
        jdbc.update("""
                UPDATE member_preference SET pref_value = '["kb-wd-priv","kb-nonexistent","kb-shared-1","kb-shared-1"]'
                WHERE member_id = 'wg' AND pref_key = ?
                """, KnowledgeService.KB_ORDER_PREFERENCE_KEY);
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-shared-1", "kb-wg-priv", created.id());
    }

    @Test
    void enforcesAuthValidationAndPreferenceGuard() {
        // Unauthenticated controller call rejected with 401
        assertThatThrownBy(() -> kbController.reorder(
                new ReorderKbsRequest(List.of("kb-shared-1")), new MockHttpServletRequest()))
                .isInstanceOf(UnauthorizedException.class);

        // Null body / null ids rejected with 400
        assertThatThrownBy(() -> knowledge.reorderKbs(null, "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> knowledge.reorderKbs(new ReorderKbsRequest(null), "wg"))
                .isInstanceOf(BadRequestException.class);

        // Excessively large list rejected with 400
        assertThatThrownBy(() -> knowledge.reorderKbs(
                new ReorderKbsRequest(Collections.nCopies(501, "kb-shared-1")), "wg"))
                .isInstanceOf(BadRequestException.class);

        // Direct raw preference overwrite blocked so unauthenticated fallback cannot corrupt order
        assertThatThrownBy(() -> preferenceController.put(
                KnowledgeService.KB_ORDER_PREFERENCE_KEY,
                Map.of("value", "[\"kb-shared-2\"]"),
                new MockHttpServletRequest()))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("知识库排序接口");

        // Corrupted preference JSON degrades gracefully to default order without failing listKbs
        jdbc.update("""
                INSERT INTO member_preference (member_id, pref_key, pref_value, updated_at)
                VALUES ('wg', ?, '{broken-json', CURRENT_TIMESTAMP)
                """, KnowledgeService.KB_ORDER_PREFERENCE_KEY);
        assertThat(nonNoteKbIds("wg")).containsExactly("kb-shared-1", "kb-shared-2", "kb-wg-priv");
    }
}
