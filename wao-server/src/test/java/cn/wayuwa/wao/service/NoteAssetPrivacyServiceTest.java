package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

class NoteAssetPrivacyServiceTest {

    private static JdbcTemplate newH2() {
        return new JdbcTemplate(new DriverManagerDataSource(
                "jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", ""));
    }

    private static void createPrivacyIndexTables(JdbcTemplate db) {
        db.execute("CREATE TABLE private_note_asset(asset_type VARCHAR(8),asset_id VARCHAR(64),PRIMARY KEY(asset_type,asset_id))");
        db.execute("CREATE TABLE member_note_asset(asset_type VARCHAR(8),asset_id VARCHAR(64),member_id VARCHAR(64),PRIMARY KEY(asset_type,asset_id,member_id))");
        db.execute("CREATE TABLE doc_asset_ref(asset_type VARCHAR(8),asset_id VARCHAR(64),doc_id VARCHAR(32),PRIMARY KEY(asset_type,asset_id,doc_id))");
    }

    @Test
    void libraryAttachmentsUseDocAssetRefWithoutScanningDocLongtextColumns() {
        var db = newH2();
        createPrivacyIndexTables(db);
        // Intentionally omit content_markdown/content_json/blocks_json to prove no LONGTEXT scan occurs.
        db.execute("CREATE TABLE doc(id VARCHAR(32) PRIMARY KEY,kb_id VARCHAR(32),folder_id VARCHAR(32),author_id VARCHAR(32),deleted_at TIMESTAMP)");
        db.update("INSERT INTO doc(id,kb_id,folder_id,author_id) VALUES ('d1','private','f1','owner'),('d2','private','f1','owner'),('d3','shared','f2','owner')");
        var mapper = mock(cn.wayuwa.wao.mapper.KbMapper.class);
        var kb = new cn.wayuwa.wao.domain.KbEntity(); kb.setId("private"); kb.setOwnerId("owner"); kb.setPerm("仅自己");
        when(mapper.selectById("private")).thenReturn(kb);
        var publicKb = new cn.wayuwa.wao.domain.KbEntity(); publicKb.setId("shared"); publicKb.setPerm("成员可编辑");
        when(mapper.selectById("shared")).thenReturn(publicKb);
        var access = new KnowledgeAccessService(mapper, mock(cn.wayuwa.wao.auth.CurrentMember.class));
        var privacy = new NoteAssetPrivacyService(db, new ObjectMapper());
        org.springframework.test.util.ReflectionTestUtils.setField(privacy, "knowledgeAccess", access);

        privacy.syncDocAssetRefs("d1", "private", "owner",
                "![image](/api/images/private-pic/raw) [file](/api/files/private-file/download)", null, null);
        privacy.syncDocAssetRefs("d2", "private", "owner",
                "![private](/api/images/private_pic/raw)", null, null);
        privacy.syncDocAssetRefs("d3", "shared", "owner",
                "![different](/api/images/privateXpic/raw)", null, null);

        KnowledgeAccessService.asMember("other", () -> {
            assertThat(privacy.canRead("images", "private-pic")).isFalse();
            assertThat(privacy.canRead("files", "private-file")).isFalse();
            assertThat(privacy.canRead("images", "private_pic")).isFalse();
            assertThatThrownBy(() -> privacy.requireReferencedAccess(Map.of("markdown", "![guessed](/api/images/private_pic/raw)")))
                    .isInstanceOf(cn.wayuwa.wao.common.NotFoundException.class);
            assertThat(privacy.hiddenAssets("images")).containsExactlyInAnyOrder("private-pic", "private_pic");
            kb.setPerm("成员可编辑");
            assertThat(privacy.canRead("images", "private-pic")).isTrue();
            assertThat(privacy.hiddenAssets("images")).isEmpty();
            kb.setPerm("仅自己");
            assertThat(privacy.canRead("images", "private-pic")).isFalse();
            return null;
        });
        assertThat(KnowledgeAccessService.asMember("owner", () -> privacy.canRead("images", "private-pic"))).isTrue();
        assertThat(KnowledgeAccessService.asMember(null, () -> privacy.canRead("images", "private-pic"))).isFalse();

        // Soft-deleted doc keeps doc_asset_ref so attachment stays denied until restored.
        db.update("UPDATE doc SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'd1'");
        assertThat(KnowledgeAccessService.asMember("owner", () -> privacy.canRead("images", "private-pic"))).isFalse();
        assertThat(KnowledgeAccessService.asMember("owner", () -> privacy.hiddenAssets("images"))).contains("private-pic");
        db.update("UPDATE doc SET deleted_at = NULL WHERE id = 'd1'");
        assertThat(KnowledgeAccessService.asMember("owner", () -> privacy.canRead("images", "private-pic"))).isTrue();

        // Updating content removes old ref from doc_asset_ref; purging deletes refs cleanly.
        privacy.syncDocAssetRefs("d1", "private", "owner", "纯文本，无图片", null, null);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM doc_asset_ref WHERE doc_id = 'd1'", Integer.class)).isZero();
        privacy.deleteDocAssetRefsByFolder("f1");
        assertThat(db.queryForObject("SELECT COUNT(*) FROM doc_asset_ref WHERE doc_id = 'd2'", Integer.class)).isZero();
        privacy.deleteDocAssetRefsByKb("shared");
        assertThat(db.queryForObject("SELECT COUNT(*) FROM doc_asset_ref WHERE doc_id = 'd3'", Integer.class)).isZero();
    }

    @Test
    void notesProtectDraftsSavedImagesAndFilesAndRespectSharedLibraryReferences() {
        var db = newH2();
        createPrivacyIndexTables(db);
        db.execute("CREATE TABLE doc(id VARCHAR(32) PRIMARY KEY,kb_id VARCHAR(32),author_id VARCHAR(32),deleted_at TIMESTAMP)");
        var mapper = mock(cn.wayuwa.wao.mapper.KbMapper.class);
        var notes = new cn.wayuwa.wao.domain.KbEntity(); notes.setId("kb-notes"); notes.setNotes(true);
        var shared = new cn.wayuwa.wao.domain.KbEntity(); shared.setId("shared"); shared.setPerm("成员可编辑");
        when(mapper.selectById("kb-notes")).thenReturn(notes);
        when(mapper.selectById("shared")).thenReturn(shared);
        var service = new NoteAssetPrivacyService(db, new ObjectMapper());
        var access = new KnowledgeAccessService(mapper, null);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "knowledgeAccess", access);

        service.personalUpload("images", "draft", "a");
        service.personalUpload("files", "attachment", "a");
        db.update("INSERT INTO doc(id,kb_id,author_id) VALUES ('na','kb-notes','a'),('nb','kb-notes','b')");
        service.syncDocAssetRefs("na", "kb-notes", "a", "/api/images/a/raw /api/files/attachment/download", null, null);
        service.syncDocAssetRefs("nb", "kb-notes", "b", "/api/images/b/raw", null, null);

        KnowledgeAccessService.asMember("b", () -> {
            assertThat(service.canRead("images", "draft")).isFalse();
            assertThat(service.canRead("files", "attachment")).isFalse();
            assertThat(service.canRead("images", "a")).isFalse();
            assertThat(service.canRead("images", "b")).isTrue();
            assertThat(service.hiddenAssets("images")).containsExactlyInAnyOrder("a", "draft");
            assertThatThrownBy(() -> service.requireReferencedAccess("/api/images/a/raw"))
                    .isInstanceOf(cn.wayuwa.wao.common.NotFoundException.class);
            db.update("INSERT INTO doc(id,kb_id,author_id) VALUES ('s1','shared','a')");
            service.syncDocAssetRefs("s1", "shared", "a", "/api/images/a/raw", null, null);
            assertThat(service.canRead("images", "a")).isTrue();
            assertThat(service.hiddenAssets("images")).containsExactly("draft");
            service.deleteDocAssetRefs("na");
            service.deleteDocAssetRefs("nb");
            service.deleteDocAssetRefs("s1");
            db.update("DELETE FROM doc");
            assertThat(service.canRead("files", "attachment")).isFalse();
            return null;
        });
        assertThat(KnowledgeAccessService.asMember("a", () -> service.canRead("images", "draft"))).isTrue();
    }

    @Test
    void draftUploadsOriginalsAndSavedReferencesStayPrivateAfterRemoval() {
        var db = newH2();
        createPrivacyIndexTables(db);
        db.execute("CREATE TABLE image_blob(id VARCHAR(64),source VARCHAR(160))");
        db.execute("CREATE TABLE note_source_asset_ref(asset_type VARCHAR(8),asset_id VARCHAR(64))");
        db.execute("CREATE TABLE note_ai_workflow(image_run_id VARCHAR(32))");
        db.execute("CREATE TABLE note_ai_transformation(task_id VARCHAR(32))");
        db.update("INSERT INTO image_blob VALUES ('draft','小记 · 草稿'),('doc-draft','文档 · 草稿'),('task','任务 · 可公开')");
        db.update("INSERT INTO note_source_asset_ref VALUES ('files','original-file')");
        db.update("INSERT INTO doc_asset_ref(asset_type,asset_id,doc_id) VALUES ('images','saved','n1'),('images','doc-image','d1'),('files','doc-file','d1')");
        var privacy = new NoteAssetPrivacyService(db, new ObjectMapper());
        assertThat(privacy.isPrivate("images", "draft")).isTrue();
        assertThat(privacy.isPrivate("files", "original-file")).isTrue();
        assertThat(privacy.isPrivate("images", "saved")).isTrue();
        assertThat(privacy.isPrivate("images", "task")).isFalse();
        assertThat(privacy.isPrivate("images", "doc-draft")).isTrue();
        assertThat(privacy.isPrivate("images", "doc-image")).isTrue();
        assertThat(privacy.isPrivate("files", "doc-file")).isTrue();
        db.update("DELETE FROM doc_asset_ref");
        db.update("DELETE FROM note_source_asset_ref");
        db.update("DELETE FROM image_blob WHERE id='draft'");
        assertThat(privacy.isPrivate("images", "draft")).isTrue();
        assertThat(privacy.isPrivate("files", "original-file")).isTrue();
        assertThat(privacy.isPrivate("images", "saved")).isTrue();
        assertThat(privacy.isPrivate("images", "doc-image")).isTrue();
        assertThat(privacy.isPrivate("files", "doc-file")).isTrue();
    }

    @Test
    void requestScopedVerifiedAssetReusesAuthInSameRequestButNotAcrossExplicitActorSwitch() {
        var request = new MockHttpServletRequest("GET", "/api/images/pic1/raw");
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
        try {
            assertThat(NoteAssetPrivacyService.isRequestAssetVerified("images", "pic1")).isFalse();
            NoteAssetPrivacyService.markRequestAssetVerified(request, "images", "pic1");
            assertThat(NoteAssetPrivacyService.isRequestAssetVerified("images", "pic1")).isTrue();
            assertThat(NoteAssetPrivacyService.isRequestAssetVerified("images", "pic2")).isFalse();
            assertThat(NoteAssetPrivacyService.isRequestAssetVerified("files", "pic1")).isFalse();
            // Switching actor via KnowledgeAccessService.asMember must never trust HTTP-session verification.
            assertThat(KnowledgeAccessService.asMember("other",
                    () -> NoteAssetPrivacyService.isRequestAssetVerified("images", "pic1"))).isFalse();
        } finally {
            RequestContextHolder.resetRequestAttributes();
        }
    }
}
