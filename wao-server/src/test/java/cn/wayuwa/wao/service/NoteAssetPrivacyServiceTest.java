package cn.wayuwa.wao.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;

class NoteAssetPrivacyServiceTest {
    @Test void libraryAttachmentsUseTheSameOwnerSharingAndRevocationBoundary() {
        var db = new JdbcTemplate(new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", ""));
        db.execute("CREATE TABLE member_note_asset(asset_type VARCHAR(8),asset_id VARCHAR(64),member_id VARCHAR(64))");
        db.execute("CREATE TABLE doc(kb_id VARCHAR(32),author_id VARCHAR(32),deleted_at TIMESTAMP,content_markdown LONGTEXT,content_json LONGTEXT,blocks_json LONGTEXT)");
        db.update("INSERT INTO doc(kb_id,content_markdown) VALUES ('private','![image](/api/images/private-pic/raw) [file](/api/files/private-file/download)')");
        var mapper = org.mockito.Mockito.mock(cn.wayuwa.wao.mapper.KbMapper.class);
        var kb = new cn.wayuwa.wao.domain.KbEntity(); kb.setId("private"); kb.setOwnerId("owner"); kb.setPerm("仅自己");
        org.mockito.Mockito.when(mapper.selectById("private")).thenReturn(kb);
        var publicKb = new cn.wayuwa.wao.domain.KbEntity(); publicKb.setId("shared"); publicKb.setPerm("成员可编辑");
        org.mockito.Mockito.when(mapper.selectById("shared")).thenReturn(publicKb);
        db.update("INSERT INTO doc(kb_id,content_markdown) VALUES ('private','![private](/api/images/private_pic/raw)'),('shared','![different](/api/images/privateXpic/raw)')");
        var access = new KnowledgeAccessService(mapper, org.mockito.Mockito.mock(cn.wayuwa.wao.auth.CurrentMember.class));
        var privacy = new NoteAssetPrivacyService(db, new ObjectMapper());
        org.springframework.test.util.ReflectionTestUtils.setField(privacy, "knowledgeAccess", access);
        KnowledgeAccessService.asMember("other", () -> {
            assertThat(privacy.canRead("images", "private-pic")).isFalse();
            assertThat(privacy.canRead("files", "private-file")).isFalse();
            assertThat(privacy.canRead("images", "private_pic")).isFalse();
            assertThatThrownBy(() -> privacy.requireReferencedAccess(java.util.Map.of("markdown", "![guessed](/api/images/private_pic/raw)")))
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
    }
    @Test void notesProtectDraftsSavedImagesAndFilesAndRespectSharedLibraryReferences() {
        var db = new JdbcTemplate(new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", ""));
        db.execute("CREATE TABLE doc(kb_id VARCHAR(32),author_id VARCHAR(32),deleted_at TIMESTAMP,content_markdown LONGTEXT,content_json LONGTEXT,blocks_json LONGTEXT)");
        db.execute("CREATE TABLE private_note_asset(asset_type VARCHAR(8),asset_id VARCHAR(64),PRIMARY KEY(asset_type,asset_id))");
        db.execute("CREATE TABLE member_note_asset(asset_type VARCHAR(8),asset_id VARCHAR(64),member_id VARCHAR(64))");
        var mapper = org.mockito.Mockito.mock(cn.wayuwa.wao.mapper.KbMapper.class);
        var notes = new cn.wayuwa.wao.domain.KbEntity(); notes.setId("kb-notes"); notes.setNotes(true);
        var shared = new cn.wayuwa.wao.domain.KbEntity(); shared.setId("shared"); shared.setPerm("成员可编辑");
        org.mockito.Mockito.when(mapper.selectById("kb-notes")).thenReturn(notes);
        org.mockito.Mockito.when(mapper.selectById("shared")).thenReturn(shared);
        var service = new NoteAssetPrivacyService(db, new ObjectMapper());
        var access = new KnowledgeAccessService(mapper, null);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "knowledgeAccess", access);
        service.personalUpload("images", "draft", "a");
        service.personalUpload("files", "attachment", "a");
        db.update("INSERT INTO doc(kb_id,author_id,content_markdown) VALUES ('kb-notes','a','/api/images/a/raw /api/files/attachment/download'), ('kb-notes','b','/api/images/b/raw')");
        KnowledgeAccessService.asMember("b", () -> {
            assertThat(service.canRead("images", "draft")).isFalse();
            assertThat(service.canRead("files", "attachment")).isFalse();
            assertThat(service.canRead("images", "a")).isFalse();
            assertThat(service.canRead("images", "b")).isTrue();
            assertThat(service.hiddenAssets("images")).containsExactlyInAnyOrder("a", "draft");
            assertThatThrownBy(() -> service.requireReferencedAccess("/api/images/a/raw")).isInstanceOf(cn.wayuwa.wao.common.NotFoundException.class);
            db.update("INSERT INTO doc(kb_id,author_id,content_markdown) VALUES ('shared','a','/api/images/a/raw')");
            assertThat(service.canRead("images", "a")).isTrue();
            assertThat(service.hiddenAssets("images")).containsExactly("draft");
            db.update("DELETE FROM doc");
            assertThat(service.canRead("files", "attachment")).isFalse();
            return null;
        });
        assertThat(KnowledgeAccessService.asMember("a", () -> service.canRead("images", "draft"))).isTrue();
    }

    @Test void draftUploadsOriginalsAndSavedReferencesStayPrivateAfterRemoval() {
        var db=new JdbcTemplate(new DriverManagerDataSource("jdbc:h2:mem:"+UUID.randomUUID()+";MODE=MySQL;DB_CLOSE_DELAY=-1","sa",""));
        db.execute("CREATE TABLE private_note_asset(asset_type VARCHAR(8),asset_id VARCHAR(64),PRIMARY KEY(asset_type,asset_id))");
        db.execute("CREATE TABLE image_blob(id VARCHAR(64),source VARCHAR(160))");
        db.execute("CREATE TABLE note_source_asset_ref(asset_type VARCHAR(8),asset_id VARCHAR(64))");
        db.execute("CREATE TABLE note_ai_workflow(image_run_id VARCHAR(32))");
        db.execute("CREATE TABLE note_ai_transformation(task_id VARCHAR(32))");
        db.execute("CREATE TABLE doc(kb_id VARCHAR(32),content_markdown LONGTEXT,content_json LONGTEXT,blocks_json LONGTEXT)");
        db.update("INSERT INTO image_blob VALUES ('draft','小记 · 草稿'),('doc-draft','文档 · 草稿'),('task','任务 · 可公开')");
        db.update("INSERT INTO note_source_asset_ref VALUES ('files','original-file')");
        db.update("INSERT INTO doc(kb_id,content_markdown) VALUES ('kb-notes','![配图](/api/images/saved/raw)')");
        db.update("INSERT INTO doc(kb_id,content_markdown) VALUES ('knowledge','![配图](/api/images/doc-image/raw) [附件](/api/files/doc-file/download)')");
        var privacy=new NoteAssetPrivacyService(db,new ObjectMapper());
        assertThat(privacy.isPrivate("images","draft")).isTrue();
        assertThat(privacy.isPrivate("files","original-file")).isTrue();
        assertThat(privacy.isPrivate("images","saved")).isTrue();
        assertThat(privacy.isPrivate("images","task")).isFalse();
        assertThat(privacy.isPrivate("images","doc-draft")).isTrue();
        assertThat(privacy.isPrivate("images","doc-image")).isTrue();
        assertThat(privacy.isPrivate("files","doc-file")).isTrue();
        db.update("DELETE FROM doc");db.update("DELETE FROM note_source_asset_ref");db.update("DELETE FROM image_blob WHERE id='draft'");
        assertThat(privacy.isPrivate("images","draft")).isTrue();
        assertThat(privacy.isPrivate("files","original-file")).isTrue();
        assertThat(privacy.isPrivate("images","saved")).isTrue();
        assertThat(privacy.isPrivate("images","doc-image")).isTrue();
        assertThat(privacy.isPrivate("files","doc-file")).isTrue();
    }
}
