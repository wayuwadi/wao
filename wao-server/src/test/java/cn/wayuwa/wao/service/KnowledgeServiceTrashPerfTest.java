package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.KbFolderEntity;
import cn.wayuwa.wao.dto.TrashEntryDto;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.DocTemplateMapper;
import cn.wayuwa.wao.mapper.KbFolderMapper;
import cn.wayuwa.wao.mapper.KbGroupMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.MemberMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.util.ReflectionTestUtils;

class KnowledgeServiceTrashPerfTest {

    @BeforeAll
    static void initMyBatisLambdaCache() {
        TableInfoHelper.initTableInfo(new MapperBuilderAssistant(new MybatisConfiguration(), "test"), DocEntity.class);
    }

    @Test
    @SuppressWarnings("unchecked")
    void listTrashQueriesKbAndFolderOnceEachFiltersInMemoryAndProjectsLightweightColumns() {
        KbMapper kbMapper = mock(KbMapper.class);
        KbFolderMapper folderMapper = mock(KbFolderMapper.class);
        DocMapper docMapper = mock(DocMapper.class);
        KnowledgeService service = new KnowledgeService(
                mock(KbGroupMapper.class), kbMapper, folderMapper, docMapper,
                mock(DocTemplateMapper.class), mock(MemberMapper.class),
                new ObjectMapper(), mock(FeishuChatArchiveVersionService.class));

        LocalDateTime t1 = LocalDateTime.of(2026, 12, 31, 10, 0);
        LocalDateTime t2 = LocalDateTime.of(2026, 12, 31, 11, 0);
        LocalDateTime t3 = LocalDateTime.of(2026, 12, 31, 12, 0);
        LocalDateTime t4 = LocalDateTime.of(2026, 12, 31, 13, 0);

        KbEntity activeKb = kb("k-active", "活跃库", "m1", "成员可编辑", false, null, null);
        KbEntity trashedKb = kb("k-trashed", "已删库", "m1", "仅自己", false, t2, "m1");

        KbFolderEntity activeFolder = folder("f-active", "k-active", "活跃目录", null, false);
        KbFolderEntity standaloneFolder = folder("f-standalone", "k-active", "独立删目录", t3, false);
        KbFolderEntity nullCascadeFolder = folder("f-null-cascade", "k-active", "空级联目录", t1, null);
        KbFolderEntity cascadedFolder = folder("f-cascade", "k-trashed", "级联删目录", t2, true);

        DocEntity trashedDoc = doc("d-trashed", "k-active", "f-active", "回收文档", "m1", t4, "m1");

        when(kbMapper.selectList(any())).thenReturn(List.of(activeKb, trashedKb));
        when(folderMapper.selectList(any())).thenReturn(List.of(
                activeFolder, standaloneFolder, nullCascadeFolder, cascadedFolder));
        when(docMapper.selectList(any())).thenReturn(List.of(trashedDoc));

        List<TrashEntryDto> entries = service.listTrash();

        assertThat(entries).extracting(TrashEntryDto::id)
                .containsExactly("d-trashed", "f-standalone", "k-trashed", "f-null-cascade");
        assertThat(entries).extracting(TrashEntryDto::type)
                .containsExactly("doc", "folder", "kb", "folder");
        assertThat(entries).extracting(TrashEntryDto::parent)
                .containsExactly("文档 · 活跃库 / 活跃目录", "文件夹 · 活跃库", "知识库", "文件夹 · 活跃库");
        assertThat(entries).allSatisfy(entry -> assertThat(entry.expiresAt()).isNotNull());

        ArgumentCaptor<Wrapper<KbEntity>> kbWrapperCaptor = ArgumentCaptor.forClass(Wrapper.class);
        ArgumentCaptor<Wrapper<KbFolderEntity>> folderWrapperCaptor = ArgumentCaptor.forClass(Wrapper.class);
        verify(kbMapper, times(1)).selectList(kbWrapperCaptor.capture());
        verify(folderMapper, times(1)).selectList(folderWrapperCaptor.capture());
        verify(docMapper, times(1)).selectList(any());

        String kbSelect = kbWrapperCaptor.getValue().getSqlSelect();
        assertThat(kbSelect).isNotBlank()
                .contains("id", "name", "owner_id", "perm", "notes", "deleted_at", "deleted_by")
                .doesNotContain("directory_json", "description");
        String folderSelect = folderWrapperCaptor.getValue().getSqlSelect();
        assertThat(folderSelect).isNotBlank()
                .contains("id", "kb_id", "name", "deleted_at", "cascade_del");
    }

    @Test
    void listTrashEnforcesVisibilityIsolationForUnauthorizedKbFoldersAndDocs() {
        KbMapper kbMapper = mock(KbMapper.class);
        KbFolderMapper folderMapper = mock(KbFolderMapper.class);
        DocMapper docMapper = mock(DocMapper.class);
        KnowledgeAccessService access = new KnowledgeAccessService(kbMapper, mock(CurrentMember.class));
        KnowledgeService service = new KnowledgeService(
                mock(KbGroupMapper.class), kbMapper, folderMapper, docMapper,
                mock(DocTemplateMapper.class), mock(MemberMapper.class),
                new ObjectMapper(), mock(FeishuChatArchiveVersionService.class));
        ReflectionTestUtils.setField(service, "access", access);

        LocalDateTime t1 = LocalDateTime.of(2026, 12, 31, 9, 0);
        LocalDateTime t2 = LocalDateTime.of(2026, 12, 31, 10, 0);
        LocalDateTime t3 = LocalDateTime.of(2026, 12, 31, 11, 0);
        LocalDateTime t4 = LocalDateTime.of(2026, 12, 31, 12, 0);

        KbEntity myTrashedKb = kb("kb-mine", "我的私库", "viewer", "仅自己", false, t1, "viewer");
        KbEntity foreignTrashedKb = kb("kb-foreign", "他人私库", "other", "仅自己", false, t4, "other");
        KbEntity sharedKb = kb("kb-shared", "共享库", "other", "成员可编辑", false, null, null);
        KbEntity notesKb = kb(KnowledgeService.NOTES_KB_ID, "小记", null, "成员可编辑", true, null, null);

        KbFolderEntity sharedFolder = folder("f-shared", "kb-shared", "共享目录", t2, false);
        KbFolderEntity foreignFolder = folder("f-foreign", "kb-foreign", "他人目录", t4, false);
        KbFolderEntity notesFolder = folder("f-notes", KnowledgeService.NOTES_KB_ID, "小记目录", t4, false);
        KbFolderEntity cascadedFolder = folder("f-cascade", "kb-shared", "级联目录", t4, true);

        DocEntity sharedDoc = doc("d-shared", "kb-shared", "f-shared", "共享文档", "other", t3, "other");
        DocEntity foreignKbDoc = doc("d-foreign-kb", "kb-foreign", "f-foreign", "他人库文档", "other", t4, "other");
        DocEntity myNoteDoc = doc("d-my-note", KnowledgeService.NOTES_KB_ID, "f-notes", "我的小记", "viewer", t4, "viewer");
        DocEntity otherNoteDoc = doc("d-other-note", KnowledgeService.NOTES_KB_ID, "f-notes", "他人小记", "other", t4, "other");

        when(kbMapper.selectList(any())).thenReturn(List.of(myTrashedKb, foreignTrashedKb, sharedKb, notesKb));
        when(folderMapper.selectList(any())).thenReturn(List.of(
                sharedFolder, foreignFolder, notesFolder, cascadedFolder));
        when(docMapper.selectList(any())).thenReturn(List.of(
                sharedDoc, foreignKbDoc, myNoteDoc, otherNoteDoc));

        List<TrashEntryDto> entries = KnowledgeAccessService.asMember("viewer", service::listTrash);

        assertThat(entries).extracting(TrashEntryDto::id)
                .containsExactly("d-my-note", "d-shared", "f-shared", "kb-mine");
        assertThat(entries.get(0).parent()).isEqualTo("文档 · 小记");
        assertThat(entries.get(1).parent()).isEqualTo("文档 · 共享库 / 共享目录");
        assertThat(entries.get(2).parent()).isEqualTo("文件夹 · 共享库");
        assertThat(entries.get(3).parent()).isEqualTo("知识库");

        verify(kbMapper, times(1)).selectList(any());
        verify(folderMapper, times(1)).selectList(any());
        verify(docMapper, times(1)).selectList(any());
    }

    private static KbEntity kb(String id, String name, String ownerId, String perm, boolean notes,
                               LocalDateTime deletedAt, String deletedBy) {
        KbEntity kb = new KbEntity();
        kb.setId(id);
        kb.setName(name);
        kb.setOwnerId(ownerId);
        kb.setPerm(perm);
        kb.setNotes(notes);
        kb.setDeletedAt(deletedAt);
        kb.setDeletedBy(deletedBy);
        return kb;
    }

    private static KbFolderEntity folder(String id, String kbId, String name,
                                         LocalDateTime deletedAt, Boolean cascadeDel) {
        KbFolderEntity f = new KbFolderEntity();
        f.setId(id);
        f.setKbId(kbId);
        f.setName(name);
        f.setDeletedAt(deletedAt);
        f.setCascadeDel(cascadeDel);
        return f;
    }

    private static DocEntity doc(String id, String kbId, String folderId, String title, String authorId,
                                 LocalDateTime deletedAt, String deletedBy) {
        DocEntity d = new DocEntity();
        d.setId(id);
        d.setKbId(kbId);
        d.setFolderId(folderId);
        d.setTitle(title);
        d.setAuthorId(authorId);
        d.setDeletedAt(deletedAt);
        d.setDeletedBy(deletedBy);
        d.setCascadeDel(false);
        return d;
    }
}
