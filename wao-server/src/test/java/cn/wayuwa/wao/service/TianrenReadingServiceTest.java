package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.TianrenDailyReadingEntity;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.AssistantConversationDto;
import cn.wayuwa.wao.mapper.TianrenDailyReadingMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class TianrenReadingServiceTest {
    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, TianrenDailyReadingEntity.class);
    }

    @Test void calendarRejectsInvalidOrExcessiveDateRanges() {
        assertThatThrownBy(() -> service.calendar("wg", LocalDate.of(2026, 1, 1), LocalDate.of(2027, 1, 2))).hasMessageContaining("日期范围");
        assertThatThrownBy(() -> service.calendar("wg", LocalDate.of(2026, 2, 1), LocalDate.of(2026, 1, 1))).hasMessageContaining("日期范围");
    }

    @Test void calendarOnlyReadsSavedRowsWithoutCreatingReading() {
        when(mapper.selectList(any())).thenReturn(java.util.List.of(row()));
        assertThat(service.calendar("wg", LocalDate.of(2026, 1, 1), LocalDate.of(2026, 12, 31))).hasSize(1);
        org.mockito.Mockito.verify(mapper, org.mockito.Mockito.never()).insert(any(TianrenDailyReadingEntity.class));
    }

    private final TianrenDailyReadingMapper mapper = mock(TianrenDailyReadingMapper.class);
    private final AiAssistantConversationService conversations = mock(AiAssistantConversationService.class);
    private final TianrenReadingService service = new TianrenReadingService(
            mapper, new TianrenHexagramEngine(), conversations, new ObjectMapper());

    @Test
    void returnsExistingDailyReadingWithoutRecasting() {
        TianrenDailyReadingEntity row = row();
        when(mapper.selectOne(any())).thenReturn(row);

        var reading = service.createToday("wg");

        assertThat(reading.id()).isEqualTo("tr1");
        assertThat(reading.primary().number()).isEqualTo(11);
        assertThat(reading.relating()).isNull();
    }

    @Test
    void createsPrivateConversationAndTrustedCastContextForInterpretation() {
        TianrenDailyReadingEntity row = row();
        when(mapper.selectOne(any())).thenReturn(row);
        when(conversations.create("wg")).thenReturn(new AssistantConversationDto(
                "cv1", "新对话", null, LocalDateTime.now()));

        var prepared = service.prepareInterpretation("wg", "最近总在赶进度");

        assertThat(row.getConversationId()).isEqualTo("cv1");
        assertThat(prepared.request().conversationId()).isEqualTo("cv1");
        assertThat(prepared.request().message()).contains("最近总在赶进度");
        assertThat(prepared.trustedContext())
                .contains("自初爻到上爻", "第 11 卦「泰」", "无变爻");
        verify(mapper).updateById(row);
    }

    @Test
    void createsStableShareTokenOnlyForOwnedReading() {
        TianrenDailyReadingEntity row = row();
        when(mapper.selectOne(any())).thenReturn(row);
        when(mapper.update(isNull(), any())).thenReturn(1);

        String token = service.createShareToken("wg", "tr1");

        assertThat(token).matches("[0-9a-f]{32}");
        verify(mapper).update(isNull(), any());

        row.setShareToken(token);
        assertThat(service.createShareToken("wg", "tr1")).isEqualTo(token);
    }

    @Test
    void rejectsSharingAnotherMembersReading() {
        when(mapper.selectOne(any())).thenReturn(null);

        assertThatThrownBy(() -> service.createShareToken("wg", "tr-other"))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("卦象不存在");
    }

    @Test
    void publicProjectionKeepsPrivateIdentityAndConversationOutOfItsType() {
        TianrenDailyReadingEntity row = row();
        row.setConversationId("cv-private");
        row.setShareToken("0123456789abcdef0123456789abcdef");
        when(mapper.selectOne(any())).thenReturn(row);
        when(conversations.latestAssistantReply("cv-private", "wg"))
                .thenReturn("## 四时自照\n\n今天给忙碌留一次停顿。");

        var shared = service.shared(row.getShareToken());

        assertThat(shared.date()).isEqualTo(row.getReadingDate());
        assertThat(shared.primary().name()).isEqualTo("泰");
        assertThat(shared.interpretation()).contains("今天给忙碌留一次停顿");
        assertThat(shared.getClass().getRecordComponents())
                .extracting(component -> component.getName())
                .doesNotContain("id", "memberId", "conversationId", "shareToken");
    }

    @Test
    void rejectsMalformedPublicShareTokensBeforeQueryingStorage() {
        assertThatThrownBy(() -> service.shared("tr1"))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("分享链接无效");
    }

    @Test
    @SuppressWarnings("unchecked")
    void listAndDetailQueriesUseExactColumnProjectionsAndKeepDtoEquivalent() {
        TianrenDailyReadingEntity projectedRow = new TianrenDailyReadingEntity();
        projectedRow.setId("tr-proj");
        projectedRow.setReadingDate(LocalDate.of(2026, 5, 10));
        projectedRow.setLinesJson("[7,7,7,8,8,8]");
        projectedRow.setPrimaryNumber(11);
        projectedRow.setConversationId("cv-1");
        projectedRow.setCreatedAt(LocalDateTime.of(2026, 5, 10, 8, 0));

        TianrenDailyReadingEntity sharedRow = new TianrenDailyReadingEntity();
        sharedRow.setId("tr-proj");
        sharedRow.setMemberId("wg");
        sharedRow.setReadingDate(LocalDate.of(2026, 5, 10));
        sharedRow.setLinesJson("[7,7,7,8,8,8]");
        sharedRow.setPrimaryNumber(11);
        sharedRow.setConversationId("cv-1");
        sharedRow.setCreatedAt(LocalDateTime.of(2026, 5, 10, 8, 0));

        TianrenDailyReadingEntity tokenRow = new TianrenDailyReadingEntity();
        tokenRow.setId("tr-proj");
        tokenRow.setShareToken("0123456789abcdef0123456789abcdef");

        when(mapper.selectList(any())).thenReturn(List.of(projectedRow));
        when(mapper.selectOne(any())).thenReturn(projectedRow, projectedRow, sharedRow, tokenRow);
        when(conversations.latestAssistantReply("cv-1", "wg")).thenReturn("自照摘要");

        var history = service.history("wg", 10);
        var calendar = service.calendar("wg", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31));
        var today = service.today("wg");
        var owned = service.getOwned("wg", "tr-proj");
        var shared = service.shared("0123456789abcdef0123456789abcdef");
        var token = service.createShareToken("wg", "tr-proj");

        assertThat(history).singleElement().isEqualTo(owned);
        assertThat(calendar).singleElement().isEqualTo(owned);
        assertThat(today).isEqualTo(owned);
        assertThat(owned.primary().number()).isEqualTo(11);
        assertThat(owned.conversationId()).isEqualTo("cv-1");
        assertThat(shared.interpretation()).isEqualTo("自照摘要");
        assertThat(token).isEqualTo("0123456789abcdef0123456789abcdef");

        String viewSelect = "id,reading_date,lines_json,primary_number,relating_number,conversation_id,created_at";
        ArgumentCaptor<LambdaQueryWrapper<TianrenDailyReadingEntity>> listCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(mapper, org.mockito.Mockito.times(2)).selectList(listCaptor.capture());
        for (LambdaQueryWrapper<TianrenDailyReadingEntity> wrapper : listCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo(viewSelect);
            assertThat(wrapper.getSqlSelect()).doesNotContain("share_token", "updated_at", "member_id");
        }

        ArgumentCaptor<LambdaQueryWrapper<TianrenDailyReadingEntity>> oneCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(mapper, org.mockito.Mockito.times(4)).selectOne(oneCaptor.capture());
        List<String> oneSelects = oneCaptor.getAllValues().stream()
                .map(LambdaQueryWrapper::getSqlSelect).toList();
        assertThat(oneSelects.get(0)).isEqualTo(viewSelect);
        assertThat(oneSelects.get(1)).isEqualTo(viewSelect);
        assertThat(oneSelects.get(2)).isEqualTo(
                "id,member_id,reading_date,lines_json,primary_number,relating_number,conversation_id,created_at");
        assertThat(oneSelects.get(3)).isEqualTo("id,share_token");
    }

    private TianrenDailyReadingEntity row() {
        TianrenDailyReadingEntity row = new TianrenDailyReadingEntity();
        row.setId("tr1");
        row.setMemberId("wg");
        row.setReadingDate(LocalDate.now());
        row.setLinesJson("[7,7,7,8,8,8]");
        row.setPrimaryNumber(11);
        row.setCreatedAt(LocalDateTime.now());
        row.setUpdatedAt(LocalDateTime.now());
        return row;
    }
}
