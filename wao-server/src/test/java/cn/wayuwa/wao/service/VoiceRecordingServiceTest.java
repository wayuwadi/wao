package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.KbFolderEntity;
import cn.wayuwa.wao.domain.VoiceRecordingEntity;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ArchiveVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ArchiveVoiceRecordingResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingDetailDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingSummaryDto;
import cn.wayuwa.wao.mapper.KbFolderMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingFolderMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class VoiceRecordingServiceTest {

    private VoiceRecordingMapper recordingMapper;
    private VoiceRecordingFolderMapper folderMapper;
    private AiAssistantService aiAssistant;
    private TaskService taskService;
    private KnowledgeService knowledgeService;
    private KnowledgeAccessService knowledgeAccess;
    private KbMapper kbMapper;
    private KbFolderMapper kbFolderMapper;
    private VoiceRecordingService service;

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, KbFolderEntity.class);
    }

    @BeforeEach
    void setUp() {
        recordingMapper = mock(VoiceRecordingMapper.class);
        folderMapper = mock(VoiceRecordingFolderMapper.class);
        aiAssistant = mock(AiAssistantService.class);
        taskService = mock(TaskService.class);
        knowledgeService = mock(KnowledgeService.class);
        knowledgeAccess = mock(KnowledgeAccessService.class);
        kbMapper = mock(KbMapper.class);
        kbFolderMapper = mock(KbFolderMapper.class);
        service = new VoiceRecordingService(
                recordingMapper, folderMapper, aiAssistant, taskService,
                knowledgeService, knowledgeAccess, kbMapper, kbFolderMapper,
                new ObjectMapper().findAndRegisterModules());
    }

    @Test
    @SuppressWarnings("unchecked")
    void archiveWithoutFolderIdProjectsOnlyIdWithLimitOne() {
        VoiceRecordingEntity rec = sampleRecording("vr_1", "m1");
        when(recordingMapper.findOwned("vr_1", "m1")).thenReturn(rec);
        KbEntity kb = new KbEntity();
        kb.setId("kb-1");
        when(kbMapper.selectById("kb-1")).thenReturn(kb);
        when(knowledgeAccess.canEdit(kb, "m1")).thenReturn(true);

        KbFolderEntity firstFolder = new KbFolderEntity();
        firstFolder.setId("folder-first");
        when(kbFolderMapper.selectList(any())).thenReturn(List.of(firstFolder));

        DocDto doc = mock(DocDto.class);
        when(doc.id()).thenReturn("doc-1");
        when(doc.title()).thenReturn("架构评审录音");
        when(knowledgeService.createDoc(any(), eq("m1"))).thenReturn(doc);

        ArchiveVoiceRecordingResponse resp = service.archiveToKnowledgeBase(
                "m1", "vr_1", new ArchiveVoiceRecordingRequest("kb-1", null, null, "editable"));

        assertThat(resp.folderId()).isEqualTo("folder-first");
        assertThat(resp.docId()).isEqualTo("doc-1");
        verify(kbFolderMapper, never()).selectById(any());

        ArgumentCaptor<LambdaQueryWrapper<KbFolderEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(kbFolderMapper).selectList(captor.capture());
        assertThat(captor.getValue().getSqlSelect()).isEqualTo("id");
        assertThat(captor.getValue().getCustomSqlSegment()).contains("LIMIT 1");
    }

    @Test
    void archiveWithoutFolderIdThrowsWhenKnowledgeBaseHasNoFolders() {
        VoiceRecordingEntity rec = sampleRecording("vr_1", "m1");
        when(recordingMapper.findOwned("vr_1", "m1")).thenReturn(rec);
        KbEntity kb = new KbEntity();
        kb.setId("kb-empty");
        when(kbMapper.selectById("kb-empty")).thenReturn(kb);
        when(knowledgeAccess.canEdit(kb, "m1")).thenReturn(true);
        when(kbFolderMapper.selectList(any())).thenReturn(List.of());

        assertThatThrownBy(() -> service.archiveToKnowledgeBase(
                "m1", "vr_1", new ArchiveVoiceRecordingRequest("kb-empty", null, null, "editable")))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("暂无可用目录");
    }

    @Test
    void listRecordingsUsesSummaryQueryAndSupportsOptionalPagination() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 10, 0);
        VoiceRecordingMapper.ListRow r1 = new VoiceRecordingMapper.ListRow(
                "vr_1", null, "wetype_mac", "ext-1", 2, "录音一",
                1735450000000L, 60000L, "第一行\n  第二行", true, true, false,
                "review", null, now, now);
        VoiceRecordingMapper.ListRow r2 = new VoiceRecordingMapper.ListRow(
                "vr_2", null, "wetype_mac", "ext-2", 1, "录音二",
                1735440000000L, 30000L, null, false, false, true,
                null, "doc-2", now, now);
        when(recordingMapper.listSummaries("m1", false, null, null)).thenReturn(List.of(r1, r2));

        List<VoiceRecordingSummaryDto> page = service.listRecordings("m1", "all", null, 1, 0);

        assertThat(page).hasSize(1);
        assertThat(page.get(0).id()).isEqualTo("vr_1");
        assertThat(page.get(0).excerpt()).isEqualTo("第一行 第二行");
        assertThat(page.get(0).hasRawHtml()).isTrue();
        assertThat(page.get(0).hasAnalysis()).isTrue();
        verify(recordingMapper, never()).selectList(any());
    }

    @Test
    void getRecordingPreservesFullDetailLobColumns() {
        VoiceRecordingEntity rec = sampleRecording("vr_1", "m1");
        rec.setRawHtml("<html>full-html</html>");
        rec.setEditableMarkdown("# editable");
        rec.setWaoAnalysisJson("{\"summary\":\"ok\"}");
        when(recordingMapper.findOwned("vr_1", "m1")).thenReturn(rec);

        VoiceRecordingDetailDto detail = service.getRecording("m1", "vr_1");

        assertThat(detail.id()).isEqualTo("vr_1");
        assertThat(detail.transcriptText()).isEqualTo("完整转写文本");
        assertThat(detail.rawHtml()).isEqualTo("<html>full-html</html>");
        assertThat(detail.editableMarkdown()).isEqualTo("# editable");
        assertThat(detail.waoAnalysisJson()).isEqualTo("{\"summary\":\"ok\"}");
    }

    private static VoiceRecordingEntity sampleRecording(String id, String owner) {
        VoiceRecordingEntity e = new VoiceRecordingEntity();
        e.setId(id);
        e.setOwnerMemberId(owner);
        e.setSource("wetype_mac");
        e.setExternalVoiceId("ext-" + id);
        e.setExternalVersion(1);
        e.setTitle("架构评审录音");
        e.setRecordedAt(1735450000000L);
        e.setDurationMs(120000L);
        e.setTranscriptText("完整转写文本");
        e.setUserEdited(false);
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 10, 0);
        e.setCreatedAt(now);
        e.setUpdatedAt(now);
        return e;
    }
}
