package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.time.LocalDate;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.DocTemplateEntity;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.KbFolderEntity;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.dto.CreateDocRequest;
import cn.wayuwa.wao.dto.CreateDocTemplateRequest;
import cn.wayuwa.wao.dto.CreateKbRequest;
import cn.wayuwa.wao.dto.CreateNoteRequest;
import cn.wayuwa.wao.dto.DocBlockDto;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.DocLinkDto;
import cn.wayuwa.wao.dto.DocTemplateDto;
import cn.wayuwa.wao.dto.KbDto;
import cn.wayuwa.wao.dto.IdeaDto;
import cn.wayuwa.wao.dto.PatchDocRequest;
import cn.wayuwa.wao.dto.PatchDocTemplateRequest;
import cn.wayuwa.wao.dto.PatchKbRequest;
import cn.wayuwa.wao.dto.ProjectDto;
import cn.wayuwa.wao.dto.ReorderDocsRequest;
import cn.wayuwa.wao.dto.RichDocContentDto;
import cn.wayuwa.wao.dto.TrashEntryDto;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.DocTemplateMapper;
import cn.wayuwa.wao.mapper.KbFolderMapper;
import cn.wayuwa.wao.mapper.KbGroupMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.MemberMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;

class KnowledgeServiceTest {
    @Test
    void systemNoteKeepsRealOwnerAndAuthorFolder() {
        KbEntity notes = kb("kb-notes"); notes.setNotes(true);
        member("wg", "娃哥");
        when(kbMapper.selectList(any())).thenReturn(List.of(notes));
        when(folderMapper.selectList(any())).thenReturn(List.of());
        when(folderMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());
        DocDto saved = service.createNote("system-story", new CreateNoteRequest("系统功能介绍", List.of(), null,
                List.of("新功能介绍"), false, false, false, null, true, true), "wg");
        assertThat(saved.author()).isEqualTo("wg");
        assertThat(saved.folderId()).isEqualTo("kb-notes-wg");
        assertThat(saved.systemGenerated()).isTrue();
        var inserted = ArgumentCaptor.forClass(DocEntity.class);
        verify(docMapper).insert(inserted.capture());
        assertThat(inserted.getValue().getSystemGenerated()).isTrue();
    }

    @Test
    void systemSourceMetadataUsesRevisionPreservesBodyAndRejectsOtherOwner() {
        DocEntity note = doc("story", "kb-notes", "f");
        note.setAuthorId("wg"); note.setRev(3); note.setTagsJson("[\"工作\"]");
        when(docMapper.selectById("story")).thenReturn(note);
        when(docMapper.updateIfRevision(any(), eq(3))).thenReturn(1);
        String originalBody = note.getBlocksJson();
        var patch = new PatchDocRequest(null, null, null, null, null, 3, null, null, true);
        assertThatThrownBy(() -> NoteAiManagedService.withoutAuto("other", () -> service.updateDoc("story", patch)))
                .hasMessageContaining("本人");
        assertThatThrownBy(() -> service.updateDoc("story", new PatchDocRequest(null, null, null, null, null, null, null, null, true)))
                .hasMessageContaining("expectedRev");
        DocDto saved = NoteAiManagedService.withoutAuto("wg", () -> service.updateDoc("story", patch));
        assertThat(saved.systemGenerated()).isTrue(); assertThat(saved.rev()).isEqualTo(4);
        assertThat(saved.author()).isEqualTo("wg"); assertThat(saved.tags()).containsExactly("工作");
        assertThat(note.getBlocksJson()).isEqualTo(originalBody);
        assertThatThrownBy(() -> service.updateDoc("story", patch)).isInstanceOf(ConflictException.class);
        service.updateDoc("story", new PatchDocRequest("之后人工修改", null, null, null));
        assertThat(note.getSystemGenerated()).isTrue();
        note.setKbId("normal-kb");
        assertThatThrownBy(() -> service.updateDoc("story", patch)).hasMessageContaining("只有小记");
    }

    @Test
    void savingOnlyThePolishSettingPreservesBodyAndCancelsWorkInTheSavePath() {
        DocEntity note = doc("story", "kb-notes", "f");
        note.setAuthorId("wg");
        note.setRev(3);
        when(docMapper.selectById("story")).thenReturn(note);
        when(docMapper.updateIfRevision(any(), eq(3))).thenReturn(1);
        var managed = mock(NoteAiManagedService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "noteAiManaged", managed);
        String original = note.getBlocksJson();
        var patch = new PatchDocRequest(null, null, null, null, null, 3, null, null, null, true);

        assertThatThrownBy(() -> NoteAiManagedService.withoutAuto("other", () -> service.updateDoc("story", patch)))
                .hasMessageContaining("本人");
        DocDto saved = NoteAiManagedService.withoutAuto("wg", () -> service.updateDoc("story", patch));

        assertThat(saved.autoPolishDisabled()).isTrue();
        assertThat(saved.rev()).isEqualTo(4);
        assertThat(note.getBlocksJson()).isEqualTo(original);
        var order = org.mockito.Mockito.inOrder(managed, docMapper);
        order.verify(managed).lockActor("wg");
        order.verify(docMapper).updateIfRevision(note, 3);
        order.verify(docMapper).updateNoteAutoPolish("story", true);
        order.verify(managed).disableAutoPolish("story", "wg");
    }

    @Test
    void catalogOmitsOrdinaryBodiesButKeepsCompleteNotesWithoutPerDocumentQueries() {
        KbEntity notesKb = kb("notes");
        notesKb.setNotes(true);
        DocEntity ordinary = doc("d1", "k1", "f1");
        DocEntity note = doc("n1", "notes", "nf");
        note.setContentMarkdown("完整小记正文，用于全文搜索和编辑");
        note.setContentVersion(1);
        when(kbMapper.selectList(any())).thenReturn(List.of(notesKb));
        when(docMapper.selectList(any())).thenReturn(List.of(ordinary, note), List.of(note));

        List<DocDto> result = service.listDocCatalog();

        assertThat(result).hasSize(2);
        assertThat(result.get(0).bodyLoaded()).isFalse();
        assertThat(result.get(0).content()).isNull();
        assertThat(result.get(0).blocks()).isEmpty();
        assertThat(result.get(0).title()).isEqualTo(ordinary.getTitle());
        assertThat(result.get(1).bodyLoaded()).isTrue();
        assertThat(result.get(1).content().markdown()).isEqualTo(note.getContentMarkdown());
        var queries = ArgumentCaptor.forClass(com.baomidou.mybatisplus.core.conditions.Wrapper.class);
        verify(docMapper, times(2)).selectList(queries.capture());
        assertThat(queries.getAllValues().get(0).getSqlSelect())
                .doesNotContain("blocks_json", "content_json", "content_markdown");
        assertThat(queries.getAllValues().get(0).getSqlSegment()).contains("deleted_at IS NULL", "archived_at IS NULL");
        verify(docMapper, never()).selectBacklinkSources(anyString());
    }

    @org.junit.jupiter.api.BeforeAll
    static void initializeMapperMetadata() {
        var assistant = new org.apache.ibatis.builder.MapperBuilderAssistant(
                new com.baomidou.mybatisplus.core.MybatisConfiguration(), "");
        com.baomidou.mybatisplus.core.metadata.TableInfoHelper.initTableInfo(assistant, DocEntity.class);
    }


    private final KbGroupMapper groupMapper = mock(KbGroupMapper.class);
    private final KbMapper kbMapper = mock(KbMapper.class);
    private final KbFolderMapper folderMapper = mock(KbFolderMapper.class);
    private final DocMapper docMapper = mock(DocMapper.class);
    private final DocTemplateMapper templateMapper = mock(DocTemplateMapper.class);
    private final MemberMapper memberMapper = mock(MemberMapper.class);
    private final FeishuChatArchiveVersionService archiveVersions = mock(FeishuChatArchiveVersionService.class);
    private final KnowledgeService service = new KnowledgeService(groupMapper, kbMapper, folderMapper, docMapper,
            templateMapper, memberMapper, new ObjectMapper(), archiveVersions);

    private MemberEntity member(String id, String name) {
        MemberEntity m = new MemberEntity();
        m.setId(id);
        m.setName(name);
        when(memberMapper.selectById(id)).thenReturn(m);
        return m;
    }

    private KbEntity kb(String id) {
        KbEntity kb = new KbEntity();
        kb.setId(id);
        kb.setName("知识库 " + id);
        return kb;
    }

    private KbFolderEntity folder(String id, String kbId) {
        KbFolderEntity f = new KbFolderEntity();
        f.setId(id);
        f.setKbId(kbId);
        f.setName("文件夹 " + id);
        return f;
    }

    private DocEntity doc(String id, String kbId, String folderId) {
        DocEntity d = new DocEntity();
        d.setId(id);
        d.setKbId(kbId);
        d.setFolderId(folderId);
        d.setTitle("文档 " + id);
        d.setBlocksJson("[]");
        d.setLinksJson("[]");
        d.setRev(1);
        return d;
    }

    @Test
    void listKbsReadsIdentityAccessAndFolderOrderWithoutBodies() {
        KbEntity kb = kb("k1");
        KbFolderEntity folder = folder("f1", kb.getId());
        DocEntity doc = doc("d1", kb.getId(), folder.getId());
        when(kbMapper.selectList(any())).thenReturn(List.of(kb));
        when(folderMapper.selectList(any())).thenReturn(List.of(folder));
        when(docMapper.selectList(any())).thenReturn(List.of(doc));

        assertThat(service.listKbs()).singleElement().satisfies(result ->
                assertThat(result.folders().get(0).docs()).containsExactly("d1"));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<com.baomidou.mybatisplus.core.conditions.query.QueryWrapper<DocEntity>> query =
                ArgumentCaptor.forClass(com.baomidou.mybatisplus.core.conditions.query.QueryWrapper.class);
        verify(docMapper).selectList(query.capture());
        assertThat(query.getValue().getSqlSelect()).isEqualTo("id,folder_id,kb_id,author_id");
        assertThat(query.getValue().getCustomSqlSegment()).contains("archived_at IS NULL");
    }

    @Test
    void archiveKeepsDocumentAndRestoreReturnsItToTheOriginalFolder() {
        DocEntity document = doc("d1", "k1", "f1");
        when(docMapper.selectById("d1")).thenReturn(document);
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.markArchived(eq("d1"), any(LocalDateTime.class), eq("wg"))).thenReturn(1);
        when(docMapper.clearArchived("d1")).thenReturn(1);
        when(docMapper.selectList(any())).thenReturn(List.of(document));

        DocDto archived = service.archiveDoc("d1", "wg");

        assertThat(archived.id()).isEqualTo("d1");
        assertThat(document.getArchivedAt()).isNotNull();
        assertThat(document.getArchivedBy()).isEqualTo("wg");
        assertThat(document.getDeletedAt()).isNull();

        DocDto restored = service.unarchiveDoc("d1");

        assertThat(restored.folderId()).isEqualTo("f1");
        assertThat(document.getArchivedAt()).isNull();
        assertThat(document.getArchivedBy()).isNull();
        verify(docMapper).clearArchived("d1");
        verify(docMapper, never()).markDeleted(anyString(), any(LocalDateTime.class), anyString(), anyBoolean());
    }

    @Test
    void archivedListRequiresAnExistingKnowledgeBaseAndReturnsItsDocuments() {
        KbEntity knowledgeBase = kb("k1");
        DocEntity archived = doc("d-old", "k1", "f1");
        archived.setArchivedAt(LocalDateTime.of(2026, 9, 3, 10, 0));
        when(kbMapper.selectById("k1")).thenReturn(knowledgeBase);
        when(docMapper.selectList(any())).thenReturn(List.of(archived));
        when(docMapper.selectBacklinkSourcesForTargets(List.of("d-old"))).thenReturn(List.of());

        assertThat(service.listArchivedDocs("k1")).extracting(DocDto::id).containsExactly("d-old");
        verify(kbMapper).selectById("k1");
        verify(docMapper, times(1)).selectList(any());
        verify(docMapper).selectBacklinkSourcesForTargets(List.of("d-old"));
    }

    @Test
    void archivedCatalogUsesOneScopedMetadataQueryWithoutBodiesOrGlobalBacklinks() {
        DocEntity archived = doc("d-old", "k1", "f1");
        archived.setPageType("spreadsheet");
        archived.setBlocksJson("not parsed by a metadata-only request");
        archived.setContentJson("not parsed either");
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(docMapper.selectList(any())).thenReturn(List.of(archived));

        assertThat(service.listArchivedDocCatalog("k1")).singleElement().satisfies(item -> {
            assertThat(item.id()).isEqualTo("d-old");
            assertThat(item.pageType()).isEqualTo("spreadsheet");
            assertThat(item.bodyLoaded()).isFalse();
            assertThat(item.blocks()).isEmpty();
            assertThat(item.content()).isNull();
            assertThat(item.backlinks()).isEmpty();
        });
        var query = ArgumentCaptor.forClass(com.baomidou.mybatisplus.core.conditions.Wrapper.class);
        verify(docMapper).selectList(query.capture());
        assertThat(query.getValue().getSqlSelect()).doesNotContain("blocks_json", "content_json", "content_markdown");
        assertThat(query.getValue().getSqlSegment()).contains("kb_id", "deleted_at IS NULL", "archived_at IS NOT NULL", "ORDER BY archived_at DESC");
        verify(docMapper, never()).selectBacklinkSources(anyString());
    }

    @Test
    void olderChatSnapshotCannotOverwriteOrMasqueradeAsTheLatestArchive() {
        KbEntity kb = kb("kb-chat");
        KbFolderEntity folder = folder("f-chat", kb.getId());
        DocEntity latest = doc("d-chat", kb.getId(), folder.getId());
        latest.setTitle("飞书群聊 · 2026-08-19");
        latest.setAutoSyncScope("oc_chat");
        latest.setAutoSyncDate(LocalDate.of(2026, 8, 19));
        latest.setAutoSyncVersion(12L);
        when(kbMapper.selectByIdForUpdate(kb.getId())).thenReturn(kb);
        when(folderMapper.selectById(folder.getId())).thenReturn(folder);
        when(docMapper.selectList(any())).thenReturn(List.of(latest));
        when(docMapper.updateAutoArchive(latest.getId(), kb.getId(), folder.getId(), latest.getTitle(), "[]",
                "oc_chat", LocalDate.of(2026, 8, 19), 11L)).thenReturn(0);

        assertThatThrownBy(() -> service.upsertAutoDoc(
                kb.getId(), folder.getId(), latest.getTitle(), List.of(),
                "oc_chat", LocalDate.of(2026, 8, 19), 11L))
                .isInstanceOf(StaleChatArchiveException.class)
                .hasMessageContaining("旧快照");

        verify(docMapper, never()).updateById(any(DocEntity.class));
    }

    @Test
    void manualArchiveEditSignsANewerVersionAndUsesTheDedicatedCas() {
        LocalDate day = LocalDate.of(2026, 8, 19);
        DocEntity archive = doc("d-chat", "kb-chat", "f-chat");
        archive.setTitle("飞书群聊 · 2026-08-19");
        archive.setAuto(true);
        archive.setAutoSyncScope("oc_chat");
        archive.setAutoSyncDate(day);
        archive.setAutoSyncVersion(12L);
        when(docMapper.selectById(archive.getId())).thenReturn(archive);
        when(docMapper.selectList(any())).thenReturn(List.of(archive));
        when(archiveVersions.nextVersion()).thenReturn(13L);
        when(docMapper.updateAutoArchiveManually(eq(archive.getId()), eq("f-chat"),
                eq(archive.getTitle()), anyString(), anyString(), eq(2), eq("oc_chat"), eq(day),
                eq(12L), eq(13L))).thenAnswer(invocation -> {
                    archive.setBlocksJson(invocation.getArgument(3));
                    archive.setRev(invocation.getArgument(5));
                    archive.setAutoSyncVersion(invocation.getArgument(9));
                    return 1;
                });

        DocDto edited = service.updateDoc(archive.getId(), new PatchDocRequest(
                null, List.of(new DocBlockDto(null, null, "手工修订", null, null)), null, null));

        assertThat(edited.blocks()).extracting(DocBlockDto::p).containsExactly("手工修订");
        assertThat(archive.getAutoSyncVersion()).isEqualTo(13L);
        verify(docMapper, never()).updateById(any(DocEntity.class));
    }

    @Test
    void createDocAssociatesWithGivenKbAndFolder() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createDoc(new CreateDocRequest("k1", "f1", "新文档"), "m-wadi");

        assertThat(dto.id()).startsWith("d");
        assertThat(dto.title()).isEqualTo("新文档");
        assertThat(dto.blocks()).isEmpty();
        assertThat(dto.kbId()).isEqualTo("k1");
        assertThat(dto.rev()).isEqualTo(1);
    }

    @Test
    void createDocImportsSuppliedArticleBlocksAtomically() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());
        List<DocBlockDto> blocks = List.of(
                new DocBlockDto(null, "我的 WAO", null, null, null, 1),
                new DocBlockDto(null, null, "这是一篇已经完成的图文成稿。", null, null));

        DocDto dto = service.createDoc(new CreateDocRequest("k1", "f1", "我的 WAO", null, blocks), "m-wadi");

        assertThat(dto.blocks()).containsExactlyElementsOf(blocks);
        assertThat(dto.rev()).isEqualTo(1);
    }

    @Test
    void richDocumentPersistsJsonAndMarkdownAsOneVersionedSnapshot() throws Exception {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());
        RichDocContentDto rich = new RichDocContentDto(1, new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"callout","attrs":{"kind":"warning","uid":"c1"},
                "content":[{"type":"paragraph","content":[{"type":"text","text":"当心"}]}]}]}
                """), "> [!WARNING]\n> 当心");

        DocDto dto = service.createDoc(new CreateDocRequest("k1", "f1", "高级文档", null,
                List.of(new DocBlockDto(null, null, "当心", null, null)), rich), "m1");

        ArgumentCaptor<DocEntity> inserted = ArgumentCaptor.forClass(DocEntity.class);
        verify(docMapper).insert(inserted.capture());
        assertThat(inserted.getValue().getContentVersion()).isEqualTo(1);
        assertThat(inserted.getValue().getContentJson()).contains("callout");
        assertThat(inserted.getValue().getContentMarkdown()).isEqualTo("> [!WARNING]\n> 当心");
        assertThat(dto.content()).isEqualTo(rich);

        RichDocContentDto card = new RichDocContentDto(1, new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"linkCard","attrs":{"uid":"l1","id":"","name":"示例",
                "size":"","mime":"","url":"http://example.com","title":"兼容链接","snapshot":""}}]}
                """), "[兼容链接](http://example.com)");
        assertThatCode(() -> service.createDoc(new CreateDocRequest("k1", "f1", "链接卡片", null,
                List.of(new DocBlockDto(null, null, "兼容链接", null, null)), card), "m1"))
                .doesNotThrowAnyException();
    }

    @ParameterizedTest
    @ValueSource(strings = {"null", "\"1\"", "\"a\"", "\"A\"", "\"i\"", "\"I\""})
    void orderedListFromEditorSavesAndReloadsWithNumberingStyle(String style) throws Exception {
        DocEntity existing = doc("d-list", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        when(docMapper.selectList(any())).thenReturn(List.of(existing));
        when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
        RichDocContentDto content = orderedListContent(style);

        DocDto saved = service.updateDoc(existing.getId(),
                new PatchDocRequest(null, List.of(), content, null, null, 1));

        assertThat(saved.rev()).isEqualTo(2);
        assertThat(saved.content()).isEqualTo(content);
        assertThat(new ObjectMapper().readTree(existing.getContentJson())).isEqualTo(content.document());
        assertThat(existing.getContentMarkdown()).isEqualTo("今日完成：\n\n1. 完成方案\n\n2. ");
        verify(docMapper).updateIfRevision(existing, 1);

        var template = service.createTemplate(new CreateDocTemplateRequest(
                "列表模板", "", existing.getId(), List.of(), content), "m1");
        assertThat(template.content()).isEqualTo(content);
    }

    @ParameterizedTest
    @ValueSource(strings = {"\"disc\"", "\"javascript:alert(1)\"", "1", "true", "{}", "[]"})
    void orderedListRejectsUnknownOrMalformedNumberingStyle(String style) throws Exception {
        DocEntity existing = doc("d-list", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);

        assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                new PatchDocRequest(null, null, orderedListContent(style), null, null, 1)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("编号样式不受支持");
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    @ParameterizedTest
    @ValueSource(strings = {"\"borderWidth\":9", "\"borderWidth\":1.5", "\"borderWidth\":null", "\"borderStyle\":\"double\"", "\"borderColor\":\"red;position:fixed\""})
    void invalidImageBorderCannotBeSaved(String attribute) throws Exception {
        DocEntity existing = doc("d-border-invalid", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        var content = new RichDocContentDto(1, new ObjectMapper().readTree(
                "{\"type\":\"doc\",\"content\":[{\"type\":\"image\",\"attrs\":{\"src\":\"/api/images/test/raw\"," + attribute + "}}]}"), "");
        assertThatThrownBy(() -> service.updateDoc(existing.getId(), new PatchDocRequest(null, null, content, null, null, 1)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("图片边框");
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    @ParameterizedTest
    @ValueSource(strings = {"0", "1", "8"})
    void imageIndentSavesAndReloads(String indent) throws Exception {
        DocEntity existing = doc("d-image", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
        var content = imageIndentContent("image", indent);
        var saved = service.updateDoc(existing.getId(), new PatchDocRequest(null, List.of(), content, null, null, 1));
        assertThat(saved.content()).isEqualTo(content);
        assertThat(new ObjectMapper().readTree(existing.getContentJson())).isEqualTo(content.document());
    }

    @ParameterizedTest
    @ValueSource(strings = {"-1", "9", "1.5", "null", "true", "{}", "[]", "2147483648", "\"1\""})
    void imageIndentRejectsInvalidValue(String indent) throws Exception {
        DocEntity existing = doc("d-image", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                new PatchDocRequest(null, null, imageIndentContent("image", indent), null, null, 1)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("图片缩进");
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    @Test
    void imageIndentDoesNotBroadenOtherNodes() throws Exception {
        DocEntity existing = doc("d-image", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                new PatchDocRequest(null, null, imageIndentContent("paragraph", "1"), null, null, 1)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("不支持的节点属性");
    }

    private RichDocContentDto imageIndentContent(String type, String indent) throws Exception {
        return new RichDocContentDto(1, new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"%s","attrs":{"indent":%s,"src":"/api/images/test/raw"}}]}
                """.formatted(type, indent)), "![验收图](/api/images/test/raw)");
    }

    @Test
    void imageBorderPersistsThroughDocumentSave() throws Exception {
        DocEntity existing = doc("d-border", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
        var content = new RichDocContentDto(1, new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"image","attrs":{"src":"/api/images/test/raw","width":240,"height":120,"borderWidth":3,"borderStyle":"dashed","borderColor":"#245bdb"}}]}
                """), "![示例](/api/images/test/raw \"wao-image-size:240x120;border=3,dashed,245bdb\")");
        var saved = service.updateDoc(existing.getId(), new PatchDocRequest(null, List.of(), content, null, null, 1));
        assertThat(saved.content()).isEqualTo(content);
        assertThat(new ObjectMapper().readTree(existing.getContentJson())).isEqualTo(content.document());
    }

    @ParameterizedTest
    @ValueSource(strings = {"0", "1", "8"})
    void listIndentSavesAndReloadsWithoutChangingItemsOrMarkdown(String indent) throws Exception {
        for (String type : List.of("bulletList", "orderedList", "taskList")) {
            DocEntity existing = doc("d-list-" + type, "k1", "f1");
            when(docMapper.selectById(existing.getId())).thenReturn(existing);
            when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
            var content = listIndentContent(type, indent);
            var saved = service.updateDoc(existing.getId(), new PatchDocRequest(null, List.of(), content, null, null, 1));
            assertThat(saved.content()).isEqualTo(content);
            assertThat(new ObjectMapper().readTree(existing.getContentJson())).isEqualTo(content.document());
            assertThat(existing.getContentMarkdown()).isEqualTo(content.markdown());
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"-1", "9", "1.5", "null", "true", "{}", "[]", "2147483648", "\"1\""})
    void listIndentRejectsInvalidValueForEveryListKind(String indent) throws Exception {
        DocEntity existing = doc("d-list", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        for (String type : List.of("bulletList", "orderedList", "taskList")) {
            assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                    new PatchDocRequest(null, null, listIndentContent(type, indent), null, null, 1)))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("列表缩进");
        }
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    @Test
    void listIndentDoesNotAllowMarkAttributesOrArbitraryStyles() throws Exception {
        DocEntity existing = doc("d-list", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        for (String node : List.of(
                "{\"type\":\"text\",\"text\":\"正文\",\"marks\":[{\"type\":\"bold\",\"attrs\":{\"indent\":1}}]}",
                "{\"type\":\"bulletList\",\"attrs\":{\"indent\":1,\"style\":\"position:fixed\"}}")) {
            var content = new RichDocContentDto(1, new ObjectMapper().readTree(
                    "{\"type\":\"doc\",\"content\":[" + node + "]}"), "正文");
            assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                    new PatchDocRequest(null, null, content, null, null, 1)))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("不支持的节点属性");
        }
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    private RichDocContentDto listIndentContent(String type, String indent) throws Exception {
        String itemType = "taskList".equals(type) ? "taskItem" : "listItem";
        return new RichDocContentDto(1, new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"%s","attrs":{"indent":%s},"content":[
                  {"type":"%s","content":[{"type":"paragraph","content":[{"type":"text","text":"保留正文"}]}]}
                ]}]}
                """.formatted(type, indent, itemType)), "[wao-list-indent]: # \"" + indent + "\"\n\n- 保留正文");
    }

    @Test
    void listTypeAttributeDoesNotBroadenOtherNodesOrMarks() throws Exception {
        DocEntity existing = doc("d-list", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        for (String node : List.of(
                "{\"type\":\"paragraph\",\"attrs\":{\"type\":null}}",
                "{\"type\":\"text\",\"text\":\"正文\",\"marks\":[{\"type\":\"bold\",\"attrs\":{\"type\":\"1\"}}]}",
                "{\"type\":\"orderedList\",\"attrs\":{\"onclick\":null}}")) {
            var content = new RichDocContentDto(1, new ObjectMapper().readTree(
                    "{\"type\":\"doc\",\"content\":[" + node + "]}"), "正文");
            assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                    new PatchDocRequest(null, null, content, null, null, 1)))
                    .isInstanceOf(BadRequestException.class).hasMessageContaining("不支持的节点属性");
        }
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    private RichDocContentDto orderedListContent(String style) throws Exception {
        return new RichDocContentDto(1, new ObjectMapper().readTree("""
                {"type":"doc","content":[
                  {"type":"paragraph","attrs":{"uid":"heading","textAlign":null},
                   "content":[{"type":"text","text":"今日完成："}]},
                  {"type":"orderedList","attrs":{"start":1,"type":%s},"content":[
                    {"type":"listItem","content":[{"type":"paragraph","attrs":{"textAlign":null},
                     "content":[{"type":"text","text":"完成方案"}]}]},
                    {"type":"listItem","content":[{"type":"paragraph","attrs":{"textAlign":null}}]}
                  ]}
                ]}
                """.formatted(style)), "今日完成：\n\n1. 完成方案\n\n2. ");
    }

    @ParameterizedTest
    @ValueSource(strings = {"<br>", "<br/>", "<br />", "<BR>"})
    void noteTablePreservesMultilineMarkdownAndStructuredContent(String lineBreak) throws Exception {
        DocEntity existing = doc("note-table", KnowledgeService.NOTES_KB_ID, "kb-notes-wg");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        when(docMapper.selectList(any())).thenReturn(List.of(existing));
        when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
        String markdown = "| 细节 |\n| --- |\n| 梳理清单" + lineBreak + lineBreak + "然后执行 |";
        var document = new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"table","content":[
                  {"type":"tableRow","content":[{"type":"tableHeader","content":[
                    {"type":"paragraph","content":[{"type":"text","text":"细节"}]}]}]},
                  {"type":"tableRow","content":[{"type":"tableCell","content":[
                    {"type":"paragraph","content":[{"type":"text","text":"梳理清单"}]},
                    {"type":"paragraph","content":[{"type":"text","text":"然后执行"}]}]}]}
                ]}]}
                """);
        DocDto saved = service.updateDoc(existing.getId(), new PatchDocRequest(
                null, null, new RichDocContentDto(1, document, markdown), null, null, 1));
        assertThat(saved.content().markdown()).isEqualTo(markdown);
        assertThat(saved.content().document()).isEqualTo(document);
        verify(docMapper).updateIfRevision(existing, 1);
    }

    @ParameterizedTest
    @ValueSource(strings = {"<br onclick='alert(1)'>", "<br style='color:red'>", "<br data-x='1'/>",
            "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "<br><iframe src=x></iframe>"})
    void tableLineBreakExceptionDoesNotAllowRawHtml(String html) {
        DocEntity existing = doc("note-table", KnowledgeService.NOTES_KB_ID, "kb-notes-wg");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        assertThatThrownBy(() -> service.updateDoc(existing.getId(), new PatchDocRequest(
                null, null, new RichDocContentDto(1, null, "| 细节 |\n| --- |\n| " + html + " |"), null, null, 1)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("原始 HTML");
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    @ParameterizedTest
    @ValueSource(strings = {"k1", "kb-notes"})
    void codexThreadLinksPersistInKnowledgeAndNoteRichContent(String kbId) throws Exception {
        DocEntity existing = doc("codex-link", kbId, "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        when(docMapper.selectList(any())).thenReturn(List.of(existing));
        when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
        String href = "codex://threads/01a13855-11d0-7e33-90d9-23496e743d0d";
        var document = new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"聊天",
                  "marks":[{"type":"link","attrs":{"href":"%s","target":"_blank","rel":"noopener noreferrer"}}]}]}]}
                """.formatted(href));
        DocDto saved = service.updateDoc(existing.getId(), new PatchDocRequest(null, null,
                new RichDocContentDto(1, document, "[聊天](" + href + ")"), null, null, 1));
        assertThat(saved.content().document()).isEqualTo(document);
        assertThat(saved.content().markdown()).contains(href);
        verify(docMapper).updateIfRevision(existing, 1);
    }

    @ParameterizedTest
    @ValueSource(strings = {"codex://settings", "codex://threads/not-a-uuid",
            "codex://threads/01a13855-11d0-7e33-90d9-23496e743d0d?command=run",
            "codex://threads/01a13855-11d0-7e33-90d9-23496e743d0d/extra",
            "codex://threads@evil.example/01a13855-11d0-7e33-90d9-23496e743d0d",
            "codex://threads/01a13855-11d0-7e33-90d9-23496e743d0d\n", "file:///C:/secret"})
    void codexThreadAllowanceRejectsOtherCommandsAndMalformedLinks(String href) throws Exception {
        var document = new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"链接",
                  "marks":[{"type":"link","attrs":{}}]}]}]}
                """);
        ((com.fasterxml.jackson.databind.node.ObjectNode) document.at("/content/0/content/0/marks/0/attrs")).put("href", href);
        assertThatThrownBy(() -> service.validateNoteSource(new RichDocContentDto(1, document, "链接")))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("不安全");
    }

    @ParameterizedTest
    @ValueSource(strings = {"href", "src", "url", "snapshot"})
    void codexThreadAllowanceDoesNotApplyToResourceAttributes(String attribute) throws Exception {
        var document = new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"image","attrs":{}}]}
                """);
        ((com.fasterxml.jackson.databind.node.ObjectNode) document.at("/content/0/attrs"))
                .put(attribute, "codex://threads/01a13855-11d0-7e33-90d9-23496e743d0d");
        assertThatThrownBy(() -> service.validateNoteSource(new RichDocContentDto(1, document, "图片")))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("不安全");
    }

    @Test
    void richDocumentRejectsExecutableUrlsAndStaleRevision() throws Exception {
        DocEntity existing = doc("d-rich", "k1", "f1");
        when(docMapper.selectById(existing.getId())).thenReturn(existing);
        when(docMapper.selectList(any())).thenReturn(List.of(existing));
        RichDocContentDto unsafe = new RichDocContentDto(1, new ObjectMapper().readTree("""
                {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"危险",
                "marks":[{"type":"link","attrs":{"href":"javascript:alert(1)"}}]}]}]}
                """), "[危险](javascript:alert(1))");

        assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                new PatchDocRequest(null, List.of(), unsafe, null, null, 1)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("不安全");
        RichDocContentDto rawHtml = new RichDocContentDto(1,
                new ObjectMapper().readTree("{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}"),
                "<script>alert(1)</script>");
        assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                new PatchDocRequest(null, List.of(), rawHtml, null, null, 1)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("原始 HTML");
        assertThatThrownBy(() -> service.updateDoc(existing.getId(),
                new PatchDocRequest(null, null, null, null, null, 0)))
                .isInstanceOf(ConflictException.class).hasMessageContaining("其他窗口");
        verify(docMapper, never()).updateIfRevision(any(), anyInt());
    }

    @Test
    void retiredProjectBriefDoesNotCreateKnowledgeContent() {
        assertThatThrownBy(() -> service.ensureProjectBrief(mock(ProjectDto.class), "wg"))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("具体任务");
        verify(kbMapper, never()).insert(any(KbEntity.class));
        verify(docMapper, never()).insert(any(DocEntity.class));
    }

    @Test
    void ideaArchiveUsesIndependentAssetLibraryAndKeepsStableDocumentIdentity() {
        IdeaDto idea = mock(IdeaDto.class);
        when(idea.id()).thenReturn("idea1");
        when(idea.title()).thenReturn("测试点子");
        when(idea.detail()).thenReturn(mock(IdeaDto.Detail.class));
        when(docMapper.selectList(any())).thenReturn(List.of());
        AtomicReference<DocEntity> inserted = new AtomicReference<>();
        when(docMapper.selectById(anyString())).thenAnswer(invocation -> inserted.get());
        when(docMapper.insert(any(DocEntity.class))).thenAnswer(invocation -> {
            inserted.set(invocation.getArgument(0)); return 1;
        });
        DocDto first = service.ensureIdeaArchive(mock(ProjectDto.class), idea, "wg");
        DocDto second = service.ensureIdeaArchive(mock(ProjectDto.class), idea, "wg");
        assertThat(first.kbId()).isEqualTo(KnowledgeService.IDEA_ASSET_KB_ID);
        assertThat(first.links()).isEmpty();
        assertThat(second.id()).isEqualTo(first.id());
        verify(docMapper, times(1)).insert(any(DocEntity.class));
        verify(kbMapper, times(1)).insert(any(KbEntity.class));
    }

    @Test
    void createDocInLegacyProjectKbDoesNotInheritProject() {
        KbEntity projectKb = kb("k1");
        projectKb.setProjectId("p1");
        when(kbMapper.selectById("k1")).thenReturn(projectKb);
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createDoc(new CreateDocRequest("k1", "f1", "项目文档"), "m-wadi");

        assertThat(dto.links()).isEmpty();
    }

    @Test
    void createDocSignsTheCurrentMemberNotAHardCodedOne() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createDoc(new CreateDocRequest("k1", "f1", "新文档"), "m-someone-else");

        assertThat(dto.author()).isEqualTo("m-someone-else");
    }

    @Test
    void createDocStampsRealTimestampsInsteadOfLabels() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createDoc(new CreateDocRequest("k1", "f1", "新文档"), "m1");

        assertThat(dto.created()).matches("\\d{4}-\\d{2}-\\d{2}T.*");
        assertThat(dto.updated()).matches("\\d{4}-\\d{2}-\\d{2}T.*");
    }

    @Test
    void createTemplateCopiesCurrentBlocksAndCreatesDocFromIt() {
        DocEntity source = doc("d-source", "k1", "f1");
        source.setBlocksJson("[{\"h\":\"每日计划\",\"hLevel\":1},{\"p\":\"今日重点\"}]");
        when(docMapper.selectById("d-source")).thenReturn(source);
        when(templateMapper.selectCount(any())).thenReturn(0L);

        var template = service.createTemplate(new CreateDocTemplateRequest(
                "每日计划", "每天复用", "d-source", null), "m1");

        var captor = org.mockito.ArgumentCaptor.forClass(DocTemplateEntity.class);
        verify(templateMapper).insert(captor.capture());
        DocTemplateEntity savedTemplate = captor.getValue();
        assertThat(template.blocks()).hasSize(2);
        assertThat(template.blocks().get(0).hLevel()).isEqualTo(1);

        when(templateMapper.selectById(savedTemplate.getId())).thenReturn(savedTemplate);
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto created = service.createDoc(new CreateDocRequest("k1", "f1", "", savedTemplate.getId()), "m1");
        assertThat(created.blocks()).extracting(DocBlockDto::h, DocBlockDto::p)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("每日计划", null),
                        org.assertj.core.groups.Tuple.tuple(null, "今日重点"));
    }

    @Test
    void createTemplateAppliesTheSameMetadataAndRequestBodyLimitsAsUpdate() {
        DocEntity source = doc("d-source", "k1", "f1");
        source.setBlocksJson("[]");
        when(docMapper.selectById("d-source")).thenReturn(source);
        DocBlockDto emptyBlock = new DocBlockDto(null, null, "", null, null);

        assertThatThrownBy(() -> service.createTemplate(new CreateDocTemplateRequest(
                "名".repeat(129), "", "d-source", null), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("128");
        assertThatThrownBy(() -> service.createTemplate(new CreateDocTemplateRequest(
                "模板", "说明".repeat(257), "d-source", null), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("512");
        assertThatThrownBy(() -> service.createTemplate(new CreateDocTemplateRequest(
                "模板", "", "d-source", java.util.Collections.nCopies(5_001, emptyBlock)), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("5000 个块");
        assertThatThrownBy(() -> service.createTemplate(new CreateDocTemplateRequest(
                "模板", "", "d-source", List.of(
                        new DocBlockDto(null, null, "正".repeat(1_000_001), null, null))), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("1000000 个字符");
        verify(templateMapper, never()).insert(any(DocTemplateEntity.class));
    }

    @Test
    void createTemplateRejectsAnOversizedSourceDocumentSnapshot() {
        DocEntity source = doc("d-source", "k1", "f1");
        source.setBlocksJson("[\"" + "正".repeat(1_000_001) + "\"]");
        when(docMapper.selectById("d-source")).thenReturn(source);

        assertThatThrownBy(() -> service.createTemplate(new CreateDocTemplateRequest(
                "模板", "", "d-source", null), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("1000000 个字符");
        verify(templateMapper, never()).insert(any(DocTemplateEntity.class));
    }

    @Test
    void templateCannotBeReadAcrossMembers() {
        DocTemplateEntity template = new DocTemplateEntity();
        template.setId("dt1");
        template.setCreatedBy("m1");
        when(templateMapper.selectById("dt1")).thenReturn(template);
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));

        assertThatThrownBy(() -> service.createDoc(new CreateDocRequest("k1", "f1", "", "dt1"), "m2"))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void updateTemplatePersistsEditableContentWithMetadata() {
        DocTemplateEntity template = new DocTemplateEntity();
        template.setId("dt1");
        template.setName("旧模板");
        template.setDescription("旧说明");
        template.setBlocksJson("[{\"p\":\"旧正文\"}]");
        template.setCreatedBy("m1");
        template.setCreatedAt(java.time.LocalDateTime.now().minusDays(1));
        template.setUpdatedAt(java.time.LocalDateTime.now().minusDays(1));
        when(templateMapper.selectById("dt1")).thenReturn(template);

        List<DocBlockDto> blocks = List.of(
                new DocBlockDto(null, "模板标题", null, null, null, 1),
                new DocBlockDto(null, null, "修改后的正文", null, null));
        when(templateMapper.updateIfUnchanged(eq(template), any(LocalDateTime.class))).thenReturn(1);
        DocTemplateDto updated = service.updateTemplate("dt1",
                new PatchDocTemplateRequest("新模板", "新说明", blocks,
                        template.getUpdatedAt().atZone(java.time.ZoneId.of("Asia/Shanghai"))
                                .format(java.time.format.DateTimeFormatter.ISO_OFFSET_DATE_TIME)), "m1");

        assertThat(updated.name()).isEqualTo("新模板");
        assertThat(updated.description()).isEqualTo("新说明");
        assertThat(updated.blocks()).extracting(DocBlockDto::h, DocBlockDto::p)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("模板标题", null),
                        org.assertj.core.groups.Tuple.tuple(null, "修改后的正文"));
        verify(templateMapper).updateIfUnchanged(eq(template), any(LocalDateTime.class));
    }

    @Test
    void updateTemplateRejectsMetadataBeyondDatabaseLimits() {
        DocTemplateEntity template = editableTemplate();
        when(templateMapper.selectById("dt1")).thenReturn(template);

        assertThatThrownBy(() -> service.updateTemplate("dt1",
                new PatchDocTemplateRequest("名".repeat(129), null, null,
                        template.getUpdatedAt().toString()), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("128");
        assertThatThrownBy(() -> service.updateTemplate("dt1",
                new PatchDocTemplateRequest(null, "说明".repeat(257), null,
                        template.getUpdatedAt().toString()), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("512");
        verify(templateMapper, never()).updateIfUnchanged(any(DocTemplateEntity.class), any(LocalDateTime.class));
    }

    @Test
    void updateTemplateRejectsUnboundedBlockCountAndSerializedContent() {
        DocTemplateEntity template = editableTemplate();
        when(templateMapper.selectById("dt1")).thenReturn(template);
        DocBlockDto emptyBlock = new DocBlockDto(null, null, "", null, null);

        assertThatThrownBy(() -> service.updateTemplate("dt1",
                new PatchDocTemplateRequest(null, null, java.util.Collections.nCopies(5_001, emptyBlock),
                        template.getUpdatedAt().toString()), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("5000 个块");
        assertThatThrownBy(() -> service.updateTemplate("dt1",
                new PatchDocTemplateRequest(null, null, List.of(
                        new DocBlockDto(null, null, "正".repeat(1_000_001), null, null)),
                        template.getUpdatedAt().toString()), "m1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("1000000 个字符");
        verify(templateMapper, never()).updateIfUnchanged(any(DocTemplateEntity.class), any(LocalDateTime.class));
    }

    @Test
    void updateTemplateKeepsNullFieldsUnchanged() {
        DocTemplateEntity template = editableTemplate();
        when(templateMapper.selectById("dt1")).thenReturn(template);

        when(templateMapper.updateIfUnchanged(eq(template), any(LocalDateTime.class))).thenReturn(1);
        DocTemplateDto updated = service.updateTemplate("dt1", new PatchDocTemplateRequest(
                null, null, null, template.getUpdatedAt().toString()), "m1");

        assertThat(updated.name()).isEqualTo("旧模板");
        assertThat(updated.description()).isEqualTo("旧说明");
        assertThat(updated.blocks()).extracting(DocBlockDto::p).containsExactly("旧正文");
        verify(templateMapper).updateIfUnchanged(eq(template), any(LocalDateTime.class));
    }

    @Test
    void updateTemplateRejectsAStaleVersionAndPreservesTheStoredTemplate() {
        DocTemplateEntity template = editableTemplate();
        when(templateMapper.selectById("dt1")).thenReturn(template);

        assertThatThrownBy(() -> service.updateTemplate("dt1", new PatchDocTemplateRequest(
                "旧窗口的名称", null, null, template.getUpdatedAt().minusSeconds(1).toString()), "m1"))
                .isInstanceOf(cn.wayuwa.wao.common.ConflictException.class)
                .hasMessageContaining("其他窗口更新");

        assertThat(template.getName()).isEqualTo("旧模板");
        verify(templateMapper, never()).updateIfUnchanged(any(DocTemplateEntity.class), any(LocalDateTime.class));
    }

    @Test
    void updateTemplateReturnsConflictWhenAnotherWriteWinsAfterTheRead() {
        DocTemplateEntity template = editableTemplate();
        LocalDateTime expected = template.getUpdatedAt();
        when(templateMapper.selectById("dt1")).thenReturn(template);
        when(templateMapper.updateIfUnchanged(eq(template), eq(expected))).thenReturn(0);

        assertThatThrownBy(() -> service.updateTemplate("dt1", new PatchDocTemplateRequest(
                "竞争保存", null, null, expected.toString()), "m1"))
                .isInstanceOf(cn.wayuwa.wao.common.ConflictException.class)
                .hasMessageContaining("其他窗口更新");
    }

    private DocTemplateEntity editableTemplate() {
        DocTemplateEntity template = new DocTemplateEntity();
        template.setId("dt1");
        template.setName("旧模板");
        template.setDescription("旧说明");
        template.setBlocksJson("[{\"p\":\"旧正文\"}]");
        template.setCreatedBy("m1");
        template.setCreatedAt(java.time.LocalDateTime.now().minusDays(1));
        template.setUpdatedAt(java.time.LocalDateTime.now().minusDays(1));
        return template;
    }

    @Test
    void reorderDocsPersistsOrderAndCrossFolderMove() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        KbFolderEntity f1 = folder("f1", "k1");
        KbFolderEntity f2 = folder("f2", "k1");
        DocEntity d1 = doc("d1", "k1", "f1");
        DocEntity d2 = doc("d2", "k1", "f1");
        when(folderMapper.selectList(any())).thenReturn(List.of(f1, f2));
        when(docMapper.selectList(any())).thenReturn(List.of(d1, d2));
        when(docMapper.updateTreeOrders(eq("k1"), any())).thenReturn(2);

        service.reorderDocs("k1", new ReorderDocsRequest(List.of(
                new ReorderDocsRequest.FolderOrder("f1", List.of("d2")),
                new ReorderDocsRequest.FolderOrder("f2", List.of("d1")))));

        assertThat(d2.getFolderId()).isEqualTo("f1");
        assertThat(d2.getOrd()).isEqualTo(1);
        assertThat(d1.getFolderId()).isEqualTo("f2");
        assertThat(d1.getOrd()).isEqualTo(1);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<DocEntity>> ordered = ArgumentCaptor.forClass(List.class);
        verify(docMapper).updateTreeOrders(eq("k1"), ordered.capture());
        assertThat(ordered.getValue()).extracting(DocEntity::getId).containsExactly("d2", "d1");
    }

    @Test
    void reorderDocsReturnsConflictWhenBatchCannotMatchEveryValidatedDocument() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectList(any())).thenReturn(List.of(folder("f1", "k1")));
        when(docMapper.selectList(any())).thenReturn(List.of(doc("d1", "k1", "f1"), doc("d2", "k1", "f1")));
        when(docMapper.updateTreeOrders(eq("k1"), any())).thenReturn(1);

        assertThatThrownBy(() -> service.reorderDocs("k1", new ReorderDocsRequest(List.of(
                new ReorderDocsRequest.FolderOrder("f1", List.of("d2", "d1"))))))
                .isInstanceOf(cn.wayuwa.wao.common.ConflictException.class)
                .hasMessageContaining("其他页面更新");
    }

    @Test
    void reorderDocsRejectsMissingDocuments() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectList(any())).thenReturn(List.of(folder("f1", "k1")));
        when(docMapper.selectList(any())).thenReturn(List.of(doc("d1", "k1", "f1")));

        assertThatThrownBy(() -> service.reorderDocs("k1", new ReorderDocsRequest(List.of(
                new ReorderDocsRequest.FolderOrder("f1", List.of())))))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("全部");
    }

    @Test
    void createDocThrowsWhenKbMissing() {
        when(kbMapper.selectById("missing")).thenReturn(null);

        assertThatThrownBy(() -> service.createDoc(new CreateDocRequest("missing", "f1", "标题"), "m1"))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void createDocThrowsWhenKbIsInTrash() {
        KbEntity trashed = kb("k1");
        trashed.setDeletedAt(LocalDateTime.now());
        when(kbMapper.selectById("k1")).thenReturn(trashed);

        assertThatThrownBy(() -> service.createDoc(new CreateDocRequest("k1", "f1", "标题"), "m1"))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void createDocThrowsWhenFolderBelongsToAnotherKb() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "other-kb"));

        assertThatThrownBy(() -> service.createDoc(new CreateDocRequest("k1", "f1", "标题"), "m1"))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void revisionReadUsesOnlyTheVersionLookupAndKeepsMissingDocumentsUnavailable() {
        when(docMapper.selectAliveRevision("d1")).thenReturn(7);
        when(docMapper.selectAliveRevision("deleted")).thenReturn(null);
        assertThat(service.getDocRevision("d1")).isEqualTo(7);
        assertThatThrownBy(() -> service.getDocRevision("deleted")).isInstanceOf(NotFoundException.class);
        verify(docMapper, never()).selectById(anyString());
        verify(docMapper, never()).selectList(any());
        verify(docMapper, never()).selectBacklinkSources(anyString());
    }

    @Test
    void idempotentDailyDocumentKeepsDeletedTargetsWithoutBacklinks() {
        DocEntity deleted = doc("d1", "k1", "f1");
        deleted.setAuthorId("m1");
        deleted.setDeletedAt(LocalDateTime.now());
        when(docMapper.selectById("d1")).thenReturn(deleted);
        var result = service.createDailyRhythmDoc("d1", "k1", "f1", null, "日常", List.of(), "m1");
        assertThat(result.backlinks()).isEmpty();
        verify(docMapper, never()).selectBacklinkSources(anyString());
    }

    @Test
    void getDocComputesBacklinksFromOtherDocsLinks() {
        DocEntity target = doc("d1", "k1", "f1");
        DocEntity source = doc("d2", "k1", "f1");
        source.setBlocksJson("[{\"p\":\"引用了目标文档\"}]");
        source.setLinksJson("[{\"type\":\"doc\",\"id\":\"d1\"}]");
        when(docMapper.selectById("d1")).thenReturn(target);
        when(docMapper.selectBacklinkSources("d1")).thenReturn(List.of(source));

        DocDto dto = service.getDoc("d1");

        assertThat(dto.backlinks()).hasSize(1);
        assertThat(dto.backlinks().get(0).id()).isEqualTo("d2");
        assertThat(dto.backlinks().get(0).snippet()).contains("引用了目标文档");
        verify(docMapper, never()).selectList(any());
    }

    @Test
    void listDocsBuildsAllBacklinksFromOneDocumentQuery() {
        DocEntity first = doc("d1", "k1", "f1");
        DocEntity second = doc("d2", "k1", "f1");
        DocEntity source = doc("d3", "k1", "f1");
        source.setBlocksJson("[{\"p\":\"同时引用两篇文档\"}]");
        source.setLinksJson("[{\"type\":\"doc\",\"id\":\"d1\"},{\"type\":\"doc\",\"id\":\"d2\"}]");
        when(docMapper.selectList(any())).thenReturn(List.of(first, second, source));

        List<DocDto> docs = service.listDocs();

        assertThat(docs).extracting(DocDto::id).containsExactly("d1", "d2", "d3");
        assertThat(docs.get(0).backlinks()).extracting(cn.wayuwa.wao.dto.BacklinkDto::id)
                .containsExactly("d3");
        assertThat(docs.get(1).backlinks()).extracting(cn.wayuwa.wao.dto.BacklinkDto::id)
                .containsExactly("d3");
        assertThat(docs.get(2).backlinks()).isEmpty();
        verify(docMapper, times(1)).selectList(any());
    }

    @Test
    void listDocsParsesEachDocumentsBlocksAndLinksOnlyOnce() {
        DocEntity first = doc("d1", "k1", "f1");
        DocEntity source = doc("d2", "k1", "f1");
        source.setBlocksJson("[{\"p\":\"引用了目标文档\"}]");
        source.setLinksJson("[{\"type\":\"doc\",\"id\":\"d1\"}]");
        when(docMapper.selectList(any())).thenReturn(List.of(first, source));
        CountingObjectMapper json = new CountingObjectMapper();
        KnowledgeService measured = new KnowledgeService(groupMapper, kbMapper, folderMapper, docMapper,
                templateMapper, memberMapper, json, archiveVersions);

        List<DocDto> docs = measured.listDocs();

        assertThat(json.readCount).isEqualTo(4);
        assertThat(docs.get(0).backlinks()).extracting(cn.wayuwa.wao.dto.BacklinkDto::id)
                .containsExactly("d2");
        assertThat(docs.get(1).blocks()).containsExactly(new DocBlockDto(
                null, null, "引用了目标文档", null, null, null));
    }

    private static final class CountingObjectMapper extends ObjectMapper {
        private int readCount;

        @Override
        public <T> T readValue(String content, TypeReference<T> valueTypeRef) throws JsonProcessingException {
            readCount++;
            return super.readValue(content, valueTypeRef);
        }
    }

    @Test
    void getDocThrowsWhenAlreadyInTrash() {
        DocEntity trashed = doc("d1", "k1", "f1");
        trashed.setDeletedAt(LocalDateTime.now());
        when(docMapper.selectById("d1")).thenReturn(trashed);

        assertThatThrownBy(() -> service.getDoc("d1")).isInstanceOf(NotFoundException.class);
    }

    @Test
    void updateDocBumpsRevisionOnlyWhenContentChanges() {
        DocEntity d = doc("d1", "k1", "f1");
        when(docMapper.selectById("d1")).thenReturn(d);
        when(docMapper.selectList(any())).thenReturn(List.of(d));

        DocDto untouched = service.updateDoc("d1", new PatchDocRequest(null, null, List.of(), null));
        assertThat(untouched.rev()).isEqualTo(1);

        DocDto edited = service.updateDoc("d1", new PatchDocRequest(null, List.of(new DocBlockDto(null, null, "正文", null, null)), null, null));
        assertThat(edited.rev()).isEqualTo(2);
        assertThat(edited.updated()).matches("\\d{4}-\\d{2}-\\d{2}T.*");
    }

    @Test
    void clearingNoteTitleDerivesPlaceholderButPassesEmptyUserIntentToAi() {
        DocEntity note = doc("clear-title", "kb-notes", "f");
        note.setAuthorId("wg");note.setTitle("旧手动标题");
        when(docMapper.selectById("clear-title")).thenReturn(note);
        when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
        var managed = mock(NoteAiManagedService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service,"noteAiManaged",managed);
        var content = new RichDocContentDto(1,null,"新的正文首句，系统可以使用临时标题。");
        DocDto saved = NoteAiManagedService.withoutAuto("wg", () -> service.updateDoc("clear-title",
                new PatchDocRequest("",null,content,null,null,1)));
        assertThat(saved.title()).isEqualTo(content.markdown());
        assertThat(saved.content().markdown()).isEqualTo(content.markdown());
        verify(managed).saved(eq(saved),eq("wg"),eq(""),eq(null));
    }

    @Test
    void createKbLeavesDirectoryEmpty() {
        when(kbMapper.selectCount(null)).thenReturn(0L);

        KbDto dto = service.createKb(new CreateKbRequest("新知识库", "简介", null, null, null, null, null));

        assertThat(dto.id()).startsWith("kb");
        assertThat(dto.folders()).isEmpty();
        verify(folderMapper, never()).insert(any(KbFolderEntity.class));
        assertThat(dto.notes()).isFalse();
    }

    @Test
    void legacyProjectKbCanBeRenamedIndependently() {
        KbEntity kb = kb("k1");
        kb.setName("项目知识库");
        kb.setProjectId("p1");
        kb.setAuto(false);
        kb.setIcon("ri-book-2-line");
        when(kbMapper.selectById("k1")).thenReturn(kb);
        when(folderMapper.selectList(any())).thenReturn(List.of());
        when(docMapper.selectList(any())).thenReturn(List.of());

        KbDto dto = service.updateKb("k1", new PatchKbRequest("改名", "改简介", "ri-star-line", null, "g-custom", null));

        assertThat(dto.name()).isEqualTo("改名");
        assertThat(dto.desc()).isEqualTo("改简介");
        assertThat(dto.project()).isNull();
        assertThat(dto.icon()).isEqualTo("ri-star-line");
        assertThat(kb.getGroupId()).isEqualTo("g-custom");
    }

    @Test
    void legacyProjectLinksAreHiddenButTaskAndDocumentLinksRemain() {
        DocEntity d = doc("d1", "k1", "f1");
        d.setLinksJson("[{\"type\":\"project\",\"id\":\"p1\"},{\"type\":\"task\",\"id\":\"t1\"},{\"type\":\"doc\",\"id\":\"d2\"}]");
        when(docMapper.selectById("d1")).thenReturn(d);
        when(docMapper.selectList(any())).thenReturn(List.of(d));
        assertThat(service.getDoc("d1").links()).containsExactly(
                new DocLinkDto("task", "t1"), new DocLinkDto("doc", "d2"));
        verify(docMapper, never()).updateById(any(DocEntity.class));
    }

    @Test
    void getKbThrowsWhenMissing() {
        when(kbMapper.selectById("nope")).thenReturn(null);
        assertThatThrownBy(() -> service.getKb("nope")).isInstanceOf(NotFoundException.class);
    }

    @Test
    void moveDirectoryFolderUnderDocumentPersistsMixedHierarchy() {
        KbEntity library = kb("k1");
        KbFolderEntity first = new KbFolderEntity(); first.setId("f1"); first.setKbId("k1");
        KbFolderEntity second = new KbFolderEntity(); second.setId("f2"); second.setKbId("k1");
        when(kbMapper.selectById("k1")).thenReturn(library);
        when(kbMapper.selectByIdForUpdate("k1")).thenReturn(library);
        when(kbMapper.updateDirectory(eq("k1"), any())).thenReturn(1);
        when(folderMapper.selectList(any())).thenReturn(List.of(first, second));
        when(docMapper.selectList(any())).thenReturn(List.of(doc("d1", "k1", "f1"), doc("d2", "k1", "f2")));
        var saved = service.moveDirectoryNode("k1", new cn.wayuwa.wao.dto.MoveKnowledgeNodeRequest("f:f2", "d:d1", ""));
        assertThat(saved.directory()).containsEntry("f:f2", "d:d1").containsEntry("d:d2", "f:f2");
        assertThatThrownBy(() -> service.moveDirectoryNode("k1", new cn.wayuwa.wao.dto.MoveKnowledgeNodeRequest("f:f1", "d:d2", "")))
            .isInstanceOf(cn.wayuwa.wao.common.BadRequestException.class);
        assertThatThrownBy(() -> service.moveDirectoryNode("k1", new cn.wayuwa.wao.dto.MoveKnowledgeNodeRequest("f:f2", "f:f1", "")))
            .isInstanceOf(cn.wayuwa.wao.common.ConflictException.class);
    }

    @Test
    void reorderDirectorySiblingsPersistsOrderAndRejectsAnotherLevelAsAnchor() {
        KbEntity library = kb("k1");
        KbFolderEntity folder = new KbFolderEntity(); folder.setId("f1"); folder.setKbId("k1");
        when(kbMapper.selectById("k1")).thenReturn(library);
        when(kbMapper.selectByIdForUpdate("k1")).thenReturn(library);
        when(kbMapper.updateDirectory(eq("k1"), any())).thenReturn(1);
        when(folderMapper.selectList(any())).thenReturn(List.of(folder));
        when(docMapper.selectList(any())).thenReturn(List.of(doc("d1", "k1", "f1"), doc("d2", "k1", "f1")));
        service.moveDirectoryNode("k1", new cn.wayuwa.wao.dto.MoveKnowledgeNodeRequest("d:d2", "f:f1", "f:f1", "d:d1"));
        assertThat(service.getKb("k1").directoryOrder()).containsExactly("f:f1", "d:d2", "d:d1");
        assertThatThrownBy(() -> service.moveDirectoryNode("k1",
                new cn.wayuwa.wao.dto.MoveKnowledgeNodeRequest("d:d2", "f:f1", "f:f1", "f:f1")))
                .isInstanceOf(cn.wayuwa.wao.common.BadRequestException.class);
    }

    // ---------------- 回收站 ----------------

    @Test
    void deleteDocMovesItToTrashInsteadOfDroppingTheRow() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        DocEntity d = doc("d1", "k1", "f1");
        when(docMapper.selectById("d1")).thenReturn(d);

        service.deleteDoc("d1", "m1");

        assertThat(d.getDeletedAt()).isNotNull();
        assertThat(d.getDeletedBy()).isEqualTo("m1");
        assertThat(d.getCascadeDel()).isFalse();
        verify(docMapper).markDeleted(eq("d1"), any(LocalDateTime.class), eq("m1"), eq(false));
        verify(docMapper, never()).deleteById(any(java.io.Serializable.class));
    }

    @Test
    void sendsLinkedDrawingSharesToRevocationWhenTrashingTheDocument() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        DocEntity d = doc("d1", "k1", "f1");
        d.setDrawingId("dr1");
        when(docMapper.selectById("d1")).thenReturn(d);
        DrawingFileService drawings = mock(DrawingFileService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "drawingFiles", drawings);

        service.deleteDoc("d1", "m1");

        verify(drawings).revokeShares("dr1", d.getDeletedAt());
    }

    @Test
    void chatRecallDeletesOnlyNotesAndRecordsTheirAuthor() {
        DocEntity note = doc("fn123", KnowledgeService.NOTES_KB_ID, "f1");
        note.setAuthorId("wd");
        when(docMapper.selectById("fn123")).thenReturn(note);
        when(kbMapper.selectById(KnowledgeService.NOTES_KB_ID))
                .thenReturn(kb(KnowledgeService.NOTES_KB_ID));

        service.deleteNoteFromChat("fn123");

        verify(docMapper).markDeleted(eq("fn123"), any(LocalDateTime.class), eq("wd"), eq(false));

        DocEntity other = doc("d1", "k1", "f1");
        when(docMapper.selectById("d1")).thenReturn(other);
        assertThatThrownBy(() -> service.deleteNoteFromChat("d1"))
                .isInstanceOf(BadRequestException.class);
        verify(docMapper, never()).markDeleted(eq("d1"), any(), any(), anyBoolean());
    }

    @Test
    void deleteKbCascadesToFoldersAndDocsWithoutDroppingRows() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        KbFolderEntity f = folder("f1", "k1");
        DocEntity d = doc("d1", "k1", "f1");
        when(folderMapper.selectList(any())).thenReturn(List.of(f));
        when(docMapper.selectList(any())).thenReturn(List.of(d));

        service.deleteKb("k1", "m1");

        assertThat(f.getDeletedAt()).isNotNull();
        assertThat(f.getCascadeDel()).isTrue();
        assertThat(d.getDeletedAt()).isNotNull();
        assertThat(d.getCascadeDel()).isTrue();
        verify(kbMapper, never()).deleteById(any(java.io.Serializable.class));
    }

    @Test
    void deleteKbRefusesTheNotesKb() {
        KbEntity notes = kb("kb-notes");
        notes.setNotes(true);
        when(kbMapper.selectById("kb-notes")).thenReturn(notes);

        assertThatThrownBy(() -> service.deleteKb("kb-notes", "m1")).isInstanceOf(BadRequestException.class);
    }

    @Test
    void trashListHidesEntriesDeletedAlongWithTheirParent() {
        KbEntity trashedKb = kb("k1");
        trashedKb.setDeletedAt(LocalDateTime.now());
        KbFolderEntity cascaded = folder("f1", "k1");
        cascaded.setDeletedAt(LocalDateTime.now());
        cascaded.setCascadeDel(true);
        DocEntity ownDelete = doc("d1", "k2", "f2");
        ownDelete.setDeletedAt(LocalDateTime.now());
        ownDelete.setCascadeDel(false);

        when(kbMapper.selectList(any())).thenReturn(List.of(trashedKb));
        // cascade 条目由 ne(cascadeDel, true) 过滤掉，这里模拟已过滤的结果
        when(folderMapper.selectList(any())).thenReturn(List.of());
        when(docMapper.selectList(any())).thenReturn(List.of(ownDelete));

        List<TrashEntryDto> entries = service.listTrash();

        assertThat(entries).extracting(TrashEntryDto::type).containsExactlyInAnyOrder("kb", "doc");
        assertThat(entries).extracting(TrashEntryDto::id).doesNotContain("f1");
        assertThat(entries).allSatisfy(e -> assertThat(e.expiresAt()).isNotNull());
    }

    @Test
    void restoringADocAlsoRevivesItsTrashedKbSoItHasSomewhereToLive() {
        DocEntity d = doc("d1", "k1", "f1");
        d.setDeletedAt(LocalDateTime.now());
        KbFolderEntity f = folder("f1", "k1");
        f.setDeletedAt(LocalDateTime.now());
        f.setCascadeDel(true);
        KbEntity k = kb("k1");
        k.setDeletedAt(LocalDateTime.now());
        when(docMapper.selectById("d1")).thenReturn(d);
        when(folderMapper.selectById("f1")).thenReturn(f);
        when(kbMapper.selectById("k1")).thenReturn(k);

        service.restore("doc", "d1");

        assertThat(d.getDeletedAt()).isNull();
        assertThat(f.getDeletedAt()).isNull();
        assertThat(k.getDeletedAt()).isNull();
        verify(docMapper).clearDeleted("d1");
        verify(folderMapper).clearDeleted("f1");
        verify(kbMapper).clearDeleted("k1");
    }

    @Test
    void restoringAProjectKnowledgeBaseRevivesItsTreeWithoutChangingTheProjectLink() {
        KbEntity k = kb("k-project");
        k.setProjectId("p1");
        k.setDeletedAt(LocalDateTime.now());
        k.setDeletedBy("m1");
        KbFolderEntity f = folder("f-project", k.getId());
        f.setDeletedAt(k.getDeletedAt());
        f.setCascadeDel(true);
        DocEntity d = doc("d-project", k.getId(), f.getId());
        d.setDeletedAt(k.getDeletedAt());
        d.setDeletedBy("m1");
        d.setCascadeDel(true);
        when(kbMapper.selectById(k.getId())).thenReturn(k);
        when(folderMapper.selectList(any())).thenReturn(List.of(f));
        when(docMapper.selectList(any())).thenReturn(List.of(d));

        service.restore("kb", k.getId());

        assertThat(k.getProjectId()).isEqualTo("p1");
        assertThat(k.getDeletedAt()).isNull();
        assertThat(f.getDeletedAt()).isNull();
        assertThat(d.getDeletedAt()).isNull();
        verify(kbMapper).clearDeleted(k.getId());
        verify(folderMapper).clearDeleted(f.getId());
        verify(docMapper).clearDeleted(d.getId());
    }

    @Test
    void restoreThrowsWhenEntryIsNotInTrash() {
        when(docMapper.selectById("d1")).thenReturn(doc("d1", "k1", "f1"));
        assertThatThrownBy(() -> service.restore("doc", "d1")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.restore("banana", "x")).isInstanceOf(BadRequestException.class);
    }

    @Test
    void purgeExpiredDropsOnlyEntriesPastTheRetentionWindow() {
        LocalDateTime now = LocalDateTime.of(2026, 7, 25, 10, 0);
        DocEntity expired = doc("d-old", "k1", "f1");
        expired.setDeletedAt(now.minusDays(KnowledgeService.TRASH_DAYS).minusMinutes(1));
        when(kbMapper.selectList(any())).thenReturn(List.of());
        when(folderMapper.selectList(any())).thenReturn(List.of());
        when(docMapper.selectList(any())).thenReturn(List.of(expired));

        int removed = service.purgeExpired(now);

        assertThat(removed).isEqualTo(1);
        verify(docMapper).deleteById("d-old");
    }

    // ---------------- 小记 ----------------

    @Test
    void createNoteLandsInTheNotesKbAndTakesItsTitleFromTheFirstLine() {
        KbEntity notes = kb("kb-notes");
        notes.setNotes(true);
        KbFolderEntity folder = folder("kb-notes-f", "kb-notes");
        when(kbMapper.selectList(any())).thenReturn(List.of(notes));
        when(folderMapper.selectList(any())).thenReturn(List.of(folder));
        when(docMapper.selectCount(any())).thenReturn(3L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createNote(
                new CreateNoteRequest(null, List.of(new DocBlockDto(null, null, "记一下：周四要交社保材料", null, null))),
                "m1");

        assertThat(dto.kbId()).isEqualTo("kb-notes");
        assertThat(dto.folderId()).isEqualTo("kb-notes-f");
        assertThat(dto.title()).isEqualTo("记一下：周四要交社保材料");
        assertThat(dto.author()).isEqualTo("m1");
    }

    @Test
    void createNoteSkipsOverviewImageWhenDerivingTitle() {
        KbEntity notes = kb("kb-notes");
        notes.setNotes(true);
        KbFolderEntity folder = folder("kb-notes-f", "kb-notes");
        when(kbMapper.selectList(any())).thenReturn(List.of(notes));
        when(folderMapper.selectList(any())).thenReturn(List.of(folder));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createNote(new CreateNoteRequest(null, List.of(),
                new RichDocContentDto(1, null,
                        "![文章总览图](/api/images/overview.png)\n\n# 早起与写作\n记录想法")), "m1");

        assertThat(dto.title()).startsWith("早起与写作");
        assertThat(dto.title()).doesNotContain("/api/images");
    }

    @Test
    void noteFallbackTitleAndBacklinkSnippetSkipListMetadataWithoutChangingSavedMarkdown() {
        KbEntity notes = kb("kb-notes");
        notes.setNotes(true);
        when(kbMapper.selectList(any())).thenReturn(List.of(notes));
        when(folderMapper.selectList(any())).thenReturn(List.of(folder("kb-notes-f", "kb-notes")));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());
        String markdown = "真正正文\n\n[wao-list-indent]: # \"1\"\n\n- 子项\n\n[wao-list-indent]: # \"0\"\n\n后文";
        DocDto note = service.createNote(new CreateNoteRequest(null, List.of(), new RichDocContentDto(1, null, markdown)), "m1");
        assertThat(note.title()).contains("真正正文", "子项", "后文").doesNotContain("wao-list-indent");
        assertThat(note.content().markdown()).isEqualTo(markdown);

        DocEntity target = doc("target", "k1", "f1");
        DocEntity source = doc("source", "k1", "f1");
        source.setContentMarkdown(markdown);
        source.setLinksJson("[{\"type\":\"doc\",\"id\":\"target\"}]");
        when(docMapper.selectById("target")).thenReturn(target);
        when(docMapper.selectBacklinkSources("target")).thenReturn(List.of(source));
        assertThat(service.getDoc("target").backlinks().get(0).snippet())
                .contains("真正正文", "子项", "后文").doesNotContain("wao-list-indent");
        assertThat(source.getContentMarkdown()).isEqualTo(markdown);
    }

    @Test
    void createNoteReusesTheFolderNamedAfterTheAuthor() {
        KbEntity notes = kb("kb-notes");
        notes.setNotes(true);
        member("wd", "娃弟");
        KbFolderEntity mine = folder("kb-notes-wd", "kb-notes");
        mine.setName("娃弟");
        when(kbMapper.selectList(any())).thenReturn(List.of(notes));
        when(folderMapper.selectList(any())).thenReturn(List.of(mine));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createNote(new CreateNoteRequest("随手一记", List.of()), "wd");

        assertThat(dto.folderId()).isEqualTo("kb-notes-wd");
        verify(folderMapper, never()).insert(any(KbFolderEntity.class));
    }

    @Test
    void createNoteCreatesTheAuthorFolderOnFirstNote() {
        KbEntity notes = kb("kb-notes");
        notes.setNotes(true);
        member("wg", "娃哥");
        when(kbMapper.selectList(any())).thenReturn(List.of(notes));
        when(folderMapper.selectList(any())).thenReturn(List.of());
        when(folderMapper.selectById("kb-notes-wg")).thenReturn(null);
        when(folderMapper.selectCount(any())).thenReturn(1L);
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createNote(new CreateNoteRequest("随手一记", List.of()), "wg");

        var captor = org.mockito.ArgumentCaptor.forClass(KbFolderEntity.class);
        verify(folderMapper).insert(captor.capture());
        assertThat(captor.getValue().getName()).isEqualTo("娃哥");
        assertThat(dto.folderId()).isEqualTo("kb-notes-wg");
    }

    @Test
    void createNoteRejectsMissingMemberInsteadOfAssigningDefaultAuthor() {
        assertThatThrownBy(() -> service.createNote(new CreateNoteRequest("随手一记", List.of()), null))
                .isInstanceOf(cn.wayuwa.wao.common.ForbiddenException.class);
        verify(docMapper, never()).insert(any(DocEntity.class));
    }

    @Test
    void createNoteRebuildsTheNotesKbWhenItIsMissing() {
        when(kbMapper.selectList(any())).thenReturn(List.of());
        when(kbMapper.selectById("kb-notes")).thenReturn(null);
        when(folderMapper.selectList(any())).thenReturn(List.of());
        when(folderMapper.selectById("kb-notes-f")).thenReturn(null);
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());

        DocDto dto = service.createNote(new CreateNoteRequest(null, List.of()), "m1");

        verify(kbMapper, times(1)).insert(any(KbEntity.class));
        verify(folderMapper, times(1)).insert(any(KbFolderEntity.class));
        assertThat(dto.title()).isEqualTo("未命名小记");
    }

    @Test
    void createNoteWithStableIdDoesNotInsertTwiceOnRetry() throws Exception {
        String id = "0123456789abcdef0123456789abcdef";
        DocEntity existing = doc(id, KnowledgeService.NOTES_KB_ID, "kb-notes-wg");
        existing.setAuthorId("wg");
        existing.setTitle("网络抖动前已经存好");
        List<DocBlockDto> blocks = List.of(new DocBlockDto(null, null, "网络抖动前已经存好", null, null));
        existing.setBlocksJson(new ObjectMapper().writeValueAsString(blocks));
        when(docMapper.selectById(id)).thenReturn(existing);
        when(docMapper.selectList(any())).thenReturn(List.of(existing));

        DocDto dto = service.createNote(id, new CreateNoteRequest("网络抖动前已经存好", blocks), "wg");

        assertThat(dto.id()).isEqualTo(id);
        verify(docMapper, never()).insert(any(DocEntity.class));
        verify(docMapper, never()).updateById(any(DocEntity.class));
        verify(docMapper, never()).updateContentSnapshot(any());
    }

    @Test
    void replayOfOriginalCreationKeepsLaterAiImageBodyAndRevision() {
        String id = "created-note";
        DocEntity existing = doc(id, "kb-notes", "f");
        existing.setAuthorId("wg"); existing.setTitle("整理后的标题"); existing.setRev(6);
        existing.setContentVersion(1);
        existing.setContentMarkdown("![总览图](/api/images/first/raw)\n\n整理后的第一篇正文");
        when(docMapper.selectById(id)).thenReturn(existing);
        NoteOriginalService originals = mock(NoteOriginalService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "noteOriginal", originals);
        var request = new CreateNoteRequest("原始标题", List.of(), new RichDocContentDto(1, null, "第一篇原始正文"));
        when(originals.matchesCreation("wg", id, request)).thenReturn(true);

        DocDto replay = service.createNote(id, request, "wg");
        assertThat(replay.rev()).isEqualTo(6);
        assertThat(replay.content().markdown()).isEqualTo(existing.getContentMarkdown());
        assertThat(replay.title()).isEqualTo("整理后的标题");
        verify(docMapper, never()).updateContentSnapshot(any());
        verify(originals, never()).saved(any(), any(), anyBoolean(), any());
        verify(originals, never()).recordCreation(any(), any(), any());

        var different = new CreateNoteRequest("第二篇标题", List.of(), new RichDocContentDto(1, null, "第二篇正文"));
        when(originals.matchesCreation("wg", id, different)).thenReturn(false);
        assertThatThrownBy(() -> service.createNote(id, different, "wg"))
                .hasMessage("小记文档 id 已被占用");
        assertThat(existing.getContentMarkdown()).contains("/api/images/first/raw", "第一篇正文");
        assertThat(existing.getRev()).isEqualTo(6);
    }

    @Test
    void firstCreationRecordsReceiptBeforeSchedulingAi() {
        when(kbMapper.selectById("kb-notes")).thenReturn(kb("kb-notes"));
        when(folderMapper.selectList(any())).thenReturn(List.of(folder("f", "kb-notes")));
        var originals = mock(NoteOriginalService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "noteOriginal", originals);
        var request = new CreateNoteRequest("第一篇", List.of());
        service.createNote("new-note", request, "wg");
        var order = org.mockito.Mockito.inOrder(docMapper, originals);
        order.verify(docMapper).insert(any(DocEntity.class));
        order.verify(originals).recordCreation("wg", "new-note", request);
        order.verify(originals).saved(any(), eq("wg"), eq(true), eq("第一篇"));
    }

    @Test
    void createNoteRejectsDifferentDraftWithoutOverwritingSameAuthorsNote() {
        String id = "fedcba9876543210fedcba9876543210";
        DocEntity existing = doc(id, KnowledgeService.NOTES_KB_ID, "kb-notes-wg");
        existing.setAuthorId("wg");
        existing.setTitle("旧草稿");
        existing.setBlocksJson("[{\"p\":\"旧草稿\"}]");
        when(docMapper.selectById(id)).thenReturn(existing);
        when(docMapper.selectList(any())).thenReturn(List.of(existing));

        assertThatThrownBy(() -> service.createNote(id, new CreateNoteRequest("另一篇小记",
                List.of(new DocBlockDto(null, null, "完全不同的正文", null, null))), "wg"))
                .isInstanceOf(BadRequestException.class).hasMessage("小记文档 id 已被占用");

        assertThat(existing.getTitle()).isEqualTo("旧草稿");
        assertThat(existing.getBlocksJson()).isEqualTo("[{\"p\":\"旧草稿\"}]");
        assertThat(existing.getRev()).isEqualTo(1);
        verify(docMapper, never()).updateContentSnapshot(any());
        verify(docMapper, never()).insert(any(DocEntity.class));
    }

    @Test
    void createOnlyRetryKeepsLaterCloudContentRevision() {
        String id = "m-mobile-create-only";
        DocEntity existing = doc(id, KnowledgeService.NOTES_KB_ID, "kb-notes-wg");
        existing.setAuthorId("wg"); existing.setTitle("电脑整理后的标题");
        existing.setContentVersion(1); existing.setContentMarkdown("电脑上继续写的正文"); existing.setRev(9);
        when(docMapper.selectById(id)).thenReturn(existing);
        when(docMapper.selectList(any())).thenReturn(List.of(existing));
        DocDto dto = service.createNote(id, new CreateNoteRequest("原始标题", List.of(),
                new RichDocContentDto(1, null, "手机重试的旧正文"), null, null, null, null, null, true), "wg");
        assertThat(dto.title()).isEqualTo("电脑整理后的标题");
        assertThat(dto.content().markdown()).isEqualTo("电脑上继续写的正文");
        assertThat(dto.rev()).isEqualTo(9);
        verify(docMapper, never()).updateContentSnapshot(any());
        verify(docMapper, never()).insert(any(DocEntity.class));
    }

    @Test
    void createNoteWithStableIdRejectsCollisionsAndInvalidIds() {
        String occupiedId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        DocEntity occupied = doc(occupiedId, "another-kb", "another-folder");
        occupied.setAuthorId("someone-else");
        when(docMapper.selectById(occupiedId)).thenReturn(occupied);

        assertThatThrownBy(() -> service.createNote(occupiedId,
                new CreateNoteRequest("不能覆盖", List.of()), "wg"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("已被占用");
        assertThatThrownBy(() -> service.createNote("../bad-id",
                new CreateNoteRequest("不能创建", List.of()), "wg"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("不合法");
        verify(docMapper, never()).insert(any(DocEntity.class));
    }
    @Test
    void noteTagsParticipateInRevisionAndLegacyUpdatesPreserveThem() {
        DocEntity note = doc("tagged", "kb-notes", "f");
        note.setRev(3);
        note.setTagsJson("[\"工作\"]");
        when(docMapper.selectById("tagged")).thenReturn(note);
        when(docMapper.updateIfRevision(any(), eq(3))).thenReturn(1);
        DocDto updated = service.updateDoc("tagged", new PatchDocRequest(null, null, null, null, null, 3,
                List.of(" 灵感 ", "灵感")));
        assertThat(updated.tags()).containsExactly("灵感");
        assertThat(updated.rev()).isEqualTo(4);
        verify(docMapper).updateIfRevision(any(), eq(3));
        service.updateDoc("tagged", new PatchDocRequest("旧端修改正文", null, null, null));
        assertThat(note.getTagsJson()).isEqualTo("[\"灵感\"]");
        assertThatThrownBy(() -> service.updateDoc("tagged",
                new PatchDocRequest(null, null, null, null, null, 3, List.of())))
                .isInstanceOf(ConflictException.class);
        service.updateDoc("tagged", new PatchDocRequest(null, null, null, null, null, null, List.of()));
        assertThat(note.getTagsJson()).isEqualTo("[]");
    }

    @Test
    void legacyNoteRetryPreservesOmittedTagsAndRejectsDifferentExplicitTags() {
        DocEntity note = doc("tag-retry", "kb-notes", "f");
        note.setTagsJson("[\"工作\"]");
        note.setAuthorId("wg");
        note.setTitle("重试");
        when(docMapper.selectById("tag-retry")).thenReturn(note);
        DocDto legacy = service.createNote("tag-retry", new CreateNoteRequest("重试", List.of()), "wg");
        assertThat(legacy.tags()).containsExactly("工作");
        assertThatThrownBy(() -> service.createNote("tag-retry", new CreateNoteRequest("重试", List.of(), null, List.of("灵感")), "wg"))
                .hasMessage("小记文档 id 已被占用");
        assertThat(note.getTagsJson()).isEqualTo("[\"工作\"]");
        verify(docMapper, never()).updateContentSnapshot(any());
        verify(docMapper, never()).insert(any(DocEntity.class));
    }

    @Test
    void createsTypedSheetWithPersistentBodyAndRejectsUnknownTypes() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());
        java.util.concurrent.atomic.AtomicReference<DocEntity> inserted = new java.util.concurrent.atomic.AtomicReference<>();
        org.mockito.Mockito.doAnswer(call -> { inserted.set(call.getArgument(0)); return 1; }).when(docMapper).insert(any(DocEntity.class));
        when(docMapper.selectById(org.mockito.ArgumentMatchers.anyString())).thenAnswer(call -> inserted.get());
        when(docMapper.updateById(any(DocEntity.class))).thenReturn(1);
        var result = service.createDoc(new CreateDocRequest("k1", "f1", "", null, null, null, "spreadsheet"), "m1");
        assertThat(result.pageType()).isEqualTo("spreadsheet");
        assertThat(result.content().document().path("content").get(0).path("content").size()).isEqualTo(20);
        assertThat(inserted.get().getPageType()).isEqualTo("spreadsheet");
        assertThatThrownBy(() -> service.createDoc(new CreateDocRequest("k1", "f1", "", null, null, null, "invalid"), "m1"))
            .isInstanceOf(BadRequestException.class);
    }

    @Test
    void workbookSavePreservesFormulaStyleAndRejectsOrdinaryDocument() throws Exception {
        var root = new ObjectMapper().readTree("""
            {"type":"waoWorkbook","attrs":{"snapshot":{"id":"book","sheetOrder":["s1"],
            "sheets":{"s1":{"id":"s1","name":"Sheet1","rowCount":1000,"columnCount":26,
            "cellData":{"0":{"0":{"v":30,"f":"=SUM(10,20)","s":"bold"}}}}},"styles":{"bold":{"bl":1}}}}}
            """);
        var content = new RichDocContentDto(1, root, "30");
        var existing = doc("sheet", "k1", "f1");
        existing.setPageType("spreadsheet");
        when(docMapper.selectById("sheet")).thenReturn(existing);
        when(docMapper.updateIfRevision(any(), eq(1))).thenReturn(1);
        var saved = service.updateDoc("sheet", new PatchDocRequest(null, null, content, null, null, 1));
        assertThat(saved.content().document()).isEqualTo(root);
        assertThat(saved.rev()).isEqualTo(2);
        assertThatThrownBy(() -> service.updateDoc("sheet", new PatchDocRequest(null, null, content, null, null, 1)))
            .isInstanceOf(ConflictException.class);
        existing.setPageType("document");
        assertThatThrownBy(() -> service.updateDoc("sheet", new PatchDocRequest(null, null, content, null, null, 2)))
            .isInstanceOf(BadRequestException.class);
    }

    @Test
    void createsDrawingAndKnowledgePageWithOneIdentity() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(docMapper.selectCount(any())).thenReturn(0L);
        when(docMapper.selectList(any())).thenReturn(List.of());
        java.util.concurrent.atomic.AtomicReference<DocEntity> inserted = new java.util.concurrent.atomic.AtomicReference<>();
        org.mockito.Mockito.doAnswer(call -> { inserted.set(call.getArgument(0)); return 1; }).when(docMapper).insert(any(DocEntity.class));
        when(docMapper.selectById(org.mockito.ArgumentMatchers.anyString())).thenAnswer(call -> inserted.get());
        when(docMapper.updateById(any(DocEntity.class))).thenReturn(1);
        DrawingFileService drawings = mock(DrawingFileService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "drawingFiles", drawings);
        when(drawings.create(any(), eq("m1"))).thenReturn(new cn.wayuwa.wao.dto.DrawingFileDto("dr1", "画板", "drawio", DrawingFileService.EMPTY_DRAWIO_SCENE, 1, null, null, null, null, true));
        var result = service.createDoc(new CreateDocRequest("k1", "f1", "画板", null, null, null, "drawing", "drawio"), "m1");
        assertThat(result.drawingId()).isEqualTo("dr1");
        assertThat(result.pageType()).isEqualTo("drawing");
        var createCaptor = ArgumentCaptor.forClass(cn.wayuwa.wao.dto.CreateDrawingFileRequest.class);
        verify(drawings).create(createCaptor.capture(), eq("m1"));
        assertThat(createCaptor.getValue().engine()).isEqualTo("drawio");
        verify(drawings).linkDocument("dr1", result.id(), "m1");
    }


    @Test
    void collectsOriginalDrawingOnlyOnceAndChecksRevisionAndDestination() {
        when(kbMapper.selectById("k1")).thenReturn(kb("k1"));
        when(folderMapper.selectById("f1")).thenReturn(folder("f1", "k1"));
        when(folderMapper.selectById("foreign")).thenReturn(folder("foreign", "k2"));
        when(kbMapper.selectById("kb-notes")).thenReturn(kb("kb-notes"));
        var inserted = new AtomicReference<DocEntity>();
        org.mockito.Mockito.doAnswer(call -> { inserted.set(call.getArgument(0)); return 1; }).when(docMapper).insert(any(DocEntity.class));
        when(docMapper.selectById(anyString())).thenAnswer(call -> inserted.get());
        when(docMapper.updateById(any(DocEntity.class))).thenReturn(1);
        var drawings = mock(DrawingFileService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "drawingFiles", drawings);
        var file = new cn.wayuwa.wao.domain.DrawingFileEntity();
        file.setId("dr1"); file.setTitle("设计"); file.setRevision(4);
        assertThatThrownBy(() -> service.collectDrawing(file,"m1","k1","f1",3)).isInstanceOf(ConflictException.class);
        assertThatThrownBy(() -> service.collectDrawing(file,"m1","k1","foreign",4)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.collectDrawing(file,"m1","kb-notes","f1",4)).isInstanceOf(NotFoundException.class);
        var result = service.collectDrawing(file,"m1","k1","f1",4);
        assertThat(result.drawingId()).isEqualTo("dr1");
        assertThat(result.title()).isEqualTo("设计");
        file.setDocId(result.id());
        assertThat(service.collectDrawing(file,"m1","k1","f1",4).id()).isEqualTo(result.id());
        assertThatThrownBy(() -> service.collectDrawing(file,"m1","k1","other",4)).isInstanceOf(ConflictException.class);
        verify(docMapper).insert(any(DocEntity.class));
        verify(drawings).linkDocument("dr1", result.id(), "m1");
        verify(drawings, never()).create(any(), any());
    }

    @Test
    void idempotentChatNoteReplayInvokesNoteAiManagedOnlyOnce() {
        KbEntity notesKb = kb("kb-notes");
        notesKb.setNotes(true);
        KbFolderEntity authorFolder = folder("kb-notes-wg", "kb-notes");
        authorFolder.setName("娃哥");
        member("wg", "娃哥");
        when(kbMapper.selectList(any())).thenReturn(List.of(notesKb));
        when(folderMapper.selectList(any())).thenReturn(List.of(authorFolder));
        when(docMapper.selectCount(any())).thenReturn(0L);
        var inserted = new AtomicReference<DocEntity>();
        org.mockito.Mockito.doAnswer(call -> { inserted.set(call.getArgument(0)); return 1; })
                .when(docMapper).insert(any(DocEntity.class));
        when(docMapper.selectById("chatnote01")).thenAnswer(call -> inserted.get());
        var managed = mock(NoteAiManagedService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "noteAiManaged", managed);

        String body = "关于聊天转小记自动总结生图的完整讨论记录。".repeat(5);
        var source = new CreateNoteRequest.SourceConversation("room-1", List.of(10L, 11L));
        var req = new CreateNoteRequest("讨论记录", List.of(new DocBlockDto(null, null, body, null, null)),
                new RichDocContentDto(1, null, body), null, false, null, false, null, null, null, null, true, source);

        DocDto first = service.createNote("chatnote01", req, "wg");
        DocDto replay = service.createNote("chatnote01", req, "wg");

        assertThat(replay.id()).isEqualTo(first.id());
        verify(docMapper, times(1)).insert(any(DocEntity.class));
        verify(managed, times(1)).saved(any(DocDto.class), eq("wg"), eq("讨论记录"), eq(req));
    }
}
