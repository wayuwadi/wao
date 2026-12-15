package cn.wayuwa.wao.service;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.dto.*;
import cn.wayuwa.wao.mapper.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.any;

class KnowledgeAccessServiceTest {
    final KbMapper kbs = mock(KbMapper.class);
    final DocMapper docs = mock(DocMapper.class);
    final KbFolderMapper folders = mock(KbFolderMapper.class);
    final KnowledgeAccessService access = new KnowledgeAccessService(kbs, mock(CurrentMember.class));
    final KnowledgeService knowledge = new KnowledgeService(mock(KbGroupMapper.class), kbs, folders,
            docs, mock(DocTemplateMapper.class), mock(MemberMapper.class), new ObjectMapper(),
            mock(FeishuChatArchiveVersionService.class));

    KnowledgeAccessServiceTest() {
        com.baomidou.mybatisplus.core.metadata.TableInfoHelper.initTableInfo(
                new org.apache.ibatis.builder.MapperBuilderAssistant(new com.baomidou.mybatisplus.core.MybatisConfiguration(), "test"), DocEntity.class);
        ReflectionTestUtils.setField(knowledge, "access", access);
    }
    KbEntity library() {
        KbEntity kb = new KbEntity(); kb.setId("private-library"); kb.setOwnerId("owner");
        kb.setPerm("仅自己"); kb.setName("Private library");
        when(kbs.selectById(kb.getId())).thenReturn(kb);
        return kb;
    }

    @Test void archiveIsSessionOnlyAndCannotBeOpenedToTheOrganization() {
        var kb = library();
        kb.setOwnerId("wg");
        kb.setPerm("双人:wd");
        when(kbs.conversationArchiveId()).thenReturn(kb.getId());
        assertThat(access.visible(kb, "other")).isFalse();
        for (String id : List.of("wg", "wd")) {
            assertThat(KnowledgeAccessService.asWorkspaceMember(id, () -> access.visible(kb))).isFalse();
            assertThat(KnowledgeAccessService.asMember(id, () -> access.visible(kb))).isTrue();
        }
        when(kbs.selectById("PRIVATE-LIBRARY")).thenReturn(kb);
        assertThatThrownBy(() -> KnowledgeAccessService.asMember("wg", () -> knowledge.updateKb("PRIVATE-LIBRARY",
                new PatchKbRequest(null, null, null, null, null, "成员可编辑")))).hasMessageContaining("双人共享");
        assertThatThrownBy(() -> KnowledgeAccessService.asMember("wg", () ->
                knowledge.setPairPermission(kb.getId(), "wg", "双人:wd", "仅自己"))).hasMessageContaining("双人共享");
    }

    @Test void privateUnknownAndAnonymousAreDeniedWhileOwnerCanRead() {
        KbEntity kb = library();
        assertThat(access.visible(kb, "owner")).isTrue();
        assertThat(access.visible(kb, "other")).isFalse();
        assertThat(access.visible(kb, null)).isFalse();
        kb.setOwnerId(null);
        assertThat(access.visible(kb, "owner")).isFalse();
        assertThatThrownBy(() -> KnowledgeAccessService.asMember(null, () -> knowledge.getKb(kb.getId())))
                .isInstanceOf(NotFoundException.class);
    }

    @Test void sharingAndRevocationApplyOnEveryReadAndOnlyOwnerManages() {
        KbEntity kb = library(); kb.setPerm("成员可编辑");
        when(folders.selectList(any())).thenReturn(List.of()); when(docs.selectList(any())).thenReturn(List.of());
        assertThat(KnowledgeAccessService.asMember("other", () -> knowledge.getKb(kb.getId())).id()).isEqualTo(kb.getId());
        assertThatThrownBy(() -> KnowledgeAccessService.asMember("other", () -> knowledge.updateKb(kb.getId(),
                new PatchKbRequest(null, null, null, null, null, "仅自己")))).isInstanceOf(NotFoundException.class);
        KnowledgeAccessService.asMember("owner", () -> knowledge.updateKb(kb.getId(),
                new PatchKbRequest(null, null, null, null, null, "仅自己")));
        assertThatThrownBy(() -> KnowledgeAccessService.asMember("other", () -> knowledge.getKb(kb.getId())))
                .isInstanceOf(NotFoundException.class);
    }

    @Test void listsDirectDocumentPresenceAndTrashCannotBypassLibrary() {
        KbEntity kb = library();
        DocEntity doc = new DocEntity(); doc.setId("secret"); doc.setKbId(kb.getId()); doc.setFolderId("folder");
        when(kbs.selectList(any())).thenReturn(List.of(kb));
        when(folders.selectList(any())).thenReturn(List.of());
        when(docs.selectList(any())).thenReturn(List.of(doc)); when(docs.selectById("secret")).thenReturn(doc);
        when(docs.selectAliveAccess("secret")).thenReturn(doc);
        KnowledgeAccessService.asMember("other", () -> {
            assertThat(knowledge.listKbs()).isEmpty(); assertThat(knowledge.listDocs()).isEmpty();
            assertThat(knowledge.listDocCatalog()).isEmpty(); assertThat(knowledge.listTrash()).isEmpty();
            assertThatThrownBy(() -> knowledge.listArchivedDocCatalog(kb.getId())).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.getDoc("secret")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.getDocRevision("secret")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.restore("doc", "secret")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.purge("doc", "secret")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.createFolder(kb.getId(), new CreateFolderRequest("injected"))).isInstanceOf(NotFoundException.class);
            return null;
        });
        verify(docs, never()).deleteById("secret");
    }

    @Test void newLibraryIgnoresClientSharedDefaultAndUsesDelegatedActor() {
        when(kbs.selectCount(any())).thenReturn(0L);
        KbDto result = KnowledgeAccessService.asMember("creator", () -> knowledge.createKb(
                new CreateKbRequest("New library", null, null, null, null, null, "成员可编辑")));
        assertThat(result.ownerId()).isEqualTo("creator"); assertThat(result.perm()).isEqualTo("仅自己");
    }

    @Test void collaboratorCannotRestoreDeletedLibraryThroughItsChild() {
        KbEntity kb = library(); kb.setPerm("成员可编辑"); kb.setDeletedAt(java.time.LocalDateTime.now());
        DocEntity doc = new DocEntity(); doc.setId("child"); doc.setKbId(kb.getId()); doc.setDeletedAt(kb.getDeletedAt());
        when(docs.selectById("child")).thenReturn(doc);
        assertThatThrownBy(() -> KnowledgeAccessService.asMember("other", () -> { knowledge.restore("doc", "child"); return null; }))
                .isInstanceOf(NotFoundException.class);
        verify(docs, never()).clearDeleted("child");
    }

    @Test void anonymousHttpNeverFallsBackToInternalJobAndContextIsRestored() {
        library();
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(new MockHttpServletRequest()));
        try {
            assertThat(access.systemCall()).isFalse();
            assertThatThrownBy(() -> access.require("private-library")).isInstanceOf(NotFoundException.class);
            KnowledgeAccessService.asMember("owner", () -> {
                access.require("private-library");
                assertThatThrownBy(() -> KnowledgeAccessService.asMember("other", () -> { access.require("private-library"); return null; }))
                        .isInstanceOf(NotFoundException.class);
                assertThat(access.actor()).isEqualTo("owner"); return null;
            });
            assertThat(access.actor()).isNull();
        } finally { RequestContextHolder.resetRequestAttributes(); }
    }

    @Test void personalNotesAreFilteredPerDocumentIncludingSystemArticlesAndOldSharedFolders() {
        KbEntity notes = new KbEntity();
        notes.setId("kb-notes"); notes.setNotes(true); notes.setPerm("成员可编辑");
        notes.setDirectoryJson("{\"d:foreign\":\"f:old\"}");
        when(kbs.selectById("kb-notes")).thenReturn(notes);
        when(kbs.selectList(any())).thenReturn(List.of(notes));
        var folder = new cn.wayuwa.wao.domain.KbFolderEntity();
        folder.setId("old"); folder.setKbId("kb-notes"); folder.setName("历史成员");
        when(folders.selectList(any())).thenReturn(List.of(folder));
        when(folders.selectById("old")).thenReturn(folder);
        DocEntity mine = new DocEntity(), foreign = new DocEntity();
        mine.setId("mine"); mine.setAuthorId("a"); foreign.setId("foreign"); foreign.setAuthorId("b");
        for (var doc : List.of(mine, foreign)) {
            doc.setKbId("kb-notes"); doc.setFolderId("old"); doc.setSystemGenerated(true);
            doc.setTitle(doc.getId()); doc.setRev(2);
            when(docs.selectById(doc.getId())).thenReturn(doc);
            when(docs.selectAliveAccess(doc.getId())).thenReturn(doc);
        }
        when(docs.selectList(any())).thenReturn(List.of(foreign, mine));
        when(docs.selectBacklinkSources("mine")).thenReturn(List.of(foreign));
        KnowledgeAccessService.asMember("a", () -> {
            assertThat(knowledge.listDocs()).extracting(DocDto::id).containsExactly("mine");
            assertThat(knowledge.listDocCatalog()).extracting(DocDto::id).containsExactly("mine");
            assertThat(knowledge.listArchivedDocs("kb-notes")).extracting(DocDto::id).containsExactly("mine");
            assertThat(knowledge.listArchivedDocCatalog("kb-notes")).extracting(DocDto::id).containsExactly("mine");
            assertThat(knowledge.getDoc("mine").backlinks()).isEmpty();
            for (var kb : List.of(knowledge.getKb("kb-notes"), knowledge.listKbs().get(0))) {
                assertThat(kb.folders()).containsExactly(new FolderDto("old", "小记", List.of("mine")));
                assertThat(kb.directory()).isEmpty();
            }
            assertThatThrownBy(() -> knowledge.getDoc("foreign")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.getDocRevision("foreign")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.updateDoc("foreign", new PatchDocRequest("改写", null, null, null, null, 2)))
                    .isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.deleteDoc("foreign", "a")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.archiveDoc("foreign", "a")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.unarchiveDoc("foreign")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.deleteFolder("kb-notes", "old", "a")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.moveDirectoryNode("kb-notes", null)).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.reorderDocs("kb-notes", null)).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.purge("folder", "old")).isInstanceOf(NotFoundException.class);
            return null;
        });
        assertThat(KnowledgeAccessService.asMember("b", knowledge::listDocs)).extracting(DocDto::id).containsExactly("foreign");
        assertThat(KnowledgeAccessService.asMember(null, knowledge::listDocs)).isEmpty();
        mine.setDeletedAt(java.time.LocalDateTime.now()); foreign.setDeletedAt(mine.getDeletedAt());
        when(kbs.selectList(any())).thenReturn(List.of(notes), List.of());
        KnowledgeAccessService.asMember("a", () -> {
            assertThat(knowledge.listTrash()).extracting(TrashEntryDto::id).containsExactly("mine");
            assertThatThrownBy(() -> knowledge.restore("doc", "foreign")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.purge("doc", "foreign")).isInstanceOf(NotFoundException.class);
            return null;
        });
        verify(docs, never()).deleteById("foreign");
    }

    @Test void collaboratorsCanStillAccessAnOrdinaryDocumentByAnotherAuthor() {
        KbEntity kb = library(); kb.setPerm("双人:editor");
        DocEntity doc = new DocEntity(); doc.setKbId(kb.getId()); doc.setAuthorId("owner");
        assertThat(access.documentVisible(doc, "editor")).isTrue();
        assertThat(access.documentVisible(doc, "other")).isFalse();
        kb.setPerm("仅自己");
        assertThat(access.documentVisible(doc, "editor")).isFalse();
    }
}
