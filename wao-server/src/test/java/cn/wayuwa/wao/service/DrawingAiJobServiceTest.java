package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.AiAssistantRunEntity;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DuplicateKeyException;

class DrawingAiJobServiceTest {
    @BeforeAll
    static void initTableInfo() {
        TableInfoHelper.initTableInfo(
                new MapperBuilderAssistant(new MybatisConfiguration(), ""), AiAssistantRunEntity.class);
    }

    private final LocalNoteAiService runner = mock(LocalNoteAiService.class);
    private final AiAssistantRunMapper runs = mock(AiAssistantRunMapper.class);
    private final DrawingAiJobService service = new DrawingAiJobService(runner, runs, new ObjectMapper());

    @Test
    void layoutDoesNotReadPhotosOrOtherMembersJobs() {
        var job = new AiAssistantRunEntity();
        job.setId("job");
        job.setUsagePurpose("DRAWING_LAYOUT");
        job.setMemberId("owner");
        job.setStatus("provider_running");
        when(runs.selectOne(any())).thenReturn(job);

        assertThat(service.getLayout("owner", "job").status()).isEqualTo("running");
        assertThatThrownBy(() -> service.getLayout("other", "job")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.getPhoto("owner", "job")).isInstanceOf(NotFoundException.class);
        verifyNoInteractions(runner);
    }

    @Test
    @SuppressWarnings("unchecked")
    void queuesOnlyValidatedLayoutSnapshotsWithoutAnImageReference() {
        assertThatThrownBy(() -> service.startLayout("owner", "{\"nodes\":[],\"links\":[]}", "b".repeat(32)))
                .isInstanceOf(BadRequestException.class);
        verifyNoInteractions(runner, runs);

        var job = new AiAssistantRunEntity();
        job.setId("ac-layout");
        job.setUsagePurpose("DRAWING_LAYOUT");
        job.setMemberId("owner");
        job.setStatus("secure_queued");
        when(runs.selectOne(any())).thenReturn(null, job);
        assertThat(service.startLayout("owner", "{\"nodes\":[{},{}],\"links\":[]}", "a".repeat(32)).status())
                .isEqualTo("queued");
        verify(runner).enqueueDrawingJob(anyString(), eq("owner"), anyString(), eq("DRAWING_LAYOUT"), isNull());
        verify(runs, never()).selectById(any());
        ArgumentCaptor<LambdaQueryWrapper<AiAssistantRunEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(runs, times(2)).selectOne(captor.capture());
        assertThat(captor.getAllValues().get(0).getSqlSelect())
                .isEqualTo("id,member_id,usage_purpose,status,response_text,reference_image_ids");
        assertThat(captor.getAllValues().get(1).getSqlSelect())
                .isEqualTo("id,member_id,usage_purpose,status,response_text");
        for (LambdaQueryWrapper<AiAssistantRunEntity> wrapper : captor.getAllValues()) {
            assertThat(List.of(wrapper.getSqlSelect().split(",")))
                    .doesNotContain("prompt_text", "web_context", "error_text");
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    void startPhotoReplaysIdempotentlyOnDuplicateKeyAndRejectsMismatchedReference() {
        var existing = new AiAssistantRunEntity();
        existing.setId("ac-photo");
        existing.setMemberId("owner");
        existing.setUsagePurpose("DRAWING_PHOTO");
        existing.setStatus("succeeded");
        existing.setResponseText("{\"title\":\"草图\"}");
        existing.setReferenceImageIds("img-1");
        when(runs.selectOne(any())).thenReturn(null, existing);
        doThrow(new DuplicateKeyException("dup"))
                .when(runner).enqueueDrawingJob(anyString(), eq("owner"), anyString(), eq("DRAWING_PHOTO"), eq("img-1"));

        var view = service.startPhoto("owner", "img-1", "req-dup");
        assertThat(view.status()).isEqualTo("succeeded");
        assertThat(view.result()).isEqualTo("{\"title\":\"草图\"}");

        when(runs.selectOne(any())).thenReturn(existing);
        assertThatThrownBy(() -> service.startPhoto("owner", "img-other", "req-dup"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("识别请求与原照片不一致");

        ArgumentCaptor<LambdaQueryWrapper<AiAssistantRunEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(runs, times(3)).selectOne(captor.capture());
        for (LambdaQueryWrapper<AiAssistantRunEntity> wrapper : captor.getAllValues()) {
            assertThat(wrapper.getSqlSelect())
                    .isEqualTo("id,member_id,usage_purpose,status,response_text,reference_image_ids");
        }
    }

    @Test
    void blankRunIdThrowsNotFoundWithoutQueryingDatabase() {
        assertThatThrownBy(() -> service.getPhoto("owner", " "))
                .isInstanceOf(NotFoundException.class);
        verifyNoInteractions(runs);
    }
}
