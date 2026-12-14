package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import java.util.List;
import java.util.Collections;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.mapper.NoteTagMapper;
import org.junit.jupiter.api.Test;

class NoteTagServiceTest {
    private final KnowledgeAccessService access = mock(KnowledgeAccessService.class);
    NoteTagServiceTest() { when(access.actor()).thenReturn("me"); }

    @Test void noDefaultDictionaryWithoutIdentity() {
        NoteTagMapper mapper = mock(NoteTagMapper.class);
        when(access.actor()).thenReturn("");
        NoteTagService service = new NoteTagService(mapper, access);
        assertThatThrownBy(service::list).isInstanceOf(cn.wayuwa.wao.common.ForbiddenException.class);
        assertThatThrownBy(() -> service.create("个人")).isInstanceOf(cn.wayuwa.wao.common.ForbiddenException.class);
        assertThatThrownBy(() -> service.replace("个人", null)).isInstanceOf(cn.wayuwa.wao.common.ForbiddenException.class);
        verifyNoInteractions(mapper);
    }

    @Test
    void mergeDeduplicatesAndDeletePreservesDocuments() {
        NoteTagMapper mapper = mock(NoteTagMapper.class);
        NoteTagService service = new NoteTagService(mapper, access);
        var note = new cn.wayuwa.wao.domain.DocEntity();
        note.setId("note-1");
        note.setTagsJson("[\"旧标签\",\"保留\",\"目标\"]");
        when(mapper.taggedNotes("me", "旧标签")).thenReturn(List.of(note));
        service.replace("旧标签", "目标");
        verify(mapper).updateTags("me", "note-1", "[\"目标\",\"保留\"]");
        verify(mapper).deleteName("me", "旧标签");
        service.replace("旧标签", null);
        verify(mapper).updateTags("me", "note-1", "[\"保留\",\"目标\"]");
        assertThatThrownBy(() -> service.replace("目标", "目标")).isInstanceOf(BadRequestException.class);
    }
    @Test
    void validatesNormalizesAndPersistsNames() {
        NoteTagMapper mapper = mock(NoteTagMapper.class);
        NoteTagService service = new NoteTagService(mapper, access);
        assertThat(service.create(" 灵感 ")).isEqualTo("灵感");
        verify(mapper).ensureName("me", "灵感");
        assertThat(NoteTagService.normalize(List.of("工作", " 工作 ", "灵感"))).containsExactly("工作", "灵感");
        assertThat(NoteTagService.normalize(List.of())).isEmpty();
        assertThatThrownBy(() -> service.create(" ")).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.create("a\nb")).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.create("a".repeat(33))).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> NoteTagService.normalize(Collections.nCopies(21, "工作"))).isInstanceOf(BadRequestException.class);
    }
}
