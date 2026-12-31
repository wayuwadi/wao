package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.List;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.AiAssistantConversationEntity;
import cn.wayuwa.wao.domain.AiAssistantMessageEntity;
import cn.wayuwa.wao.domain.AiAssistantRunEntity;
import cn.wayuwa.wao.dto.AssistantChatRequest.ChatMessage;
import cn.wayuwa.wao.dto.AssistantConversationDetailDto;
import cn.wayuwa.wao.dto.AssistantConversationDto;
import cn.wayuwa.wao.mapper.AiAssistantConversationMapper;
import cn.wayuwa.wao.mapper.AiAssistantMessageMapper;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

class AiAssistantConversationServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, AiAssistantConversationEntity.class);
        TableInfoHelper.initTableInfo(assistant, AiAssistantMessageEntity.class);
    }

    private final AiAssistantConversationMapper conversationMapper = mock(AiAssistantConversationMapper.class);
    private final AiAssistantMessageMapper messageMapper = mock(AiAssistantMessageMapper.class);
    private final AiAssistantRunMapper runMapper = mock(AiAssistantRunMapper.class);
    private final AiAssistantConversationService service = new AiAssistantConversationService(
            conversationMapper, messageMapper, runMapper);

    @Test
    void enqueuePersistsUserMessageAndGeneratesConversationTitle() {
        AiAssistantConversationEntity conversation = conversation("cv1", "member-1");
        when(conversationMapper.selectById("cv1")).thenReturn(conversation);
        AiAssistantRunEntity run = new AiAssistantRunEntity();
        run.setId("ac1");

        service.enqueue(run, "cv1", "member-1", "帮我整理这周的工作计划");

        ArgumentCaptor<AiAssistantMessageEntity> message = ArgumentCaptor.forClass(AiAssistantMessageEntity.class);
        verify(messageMapper).insert(message.capture());
        verify(runMapper).insert(run);
        InOrder foreignKeyOrder = inOrder(messageMapper, runMapper);
        foreignKeyOrder.verify(messageMapper).insert(any(AiAssistantMessageEntity.class));
        foreignKeyOrder.verify(runMapper).insert(run);
        assertThat(message.getValue().getRole()).isEqualTo("user");
        assertThat(message.getValue().getContent()).isEqualTo("帮我整理这周的工作计划");
        assertThat(run.getConversationId()).isEqualTo("cv1");
        assertThat(run.getUserMessageId()).isEqualTo(message.getValue().getId());
        assertThat(conversation.getTitle()).isEqualTo("帮我整理这周的工作计划");
        assertThat(conversation.getLastMessagePreview()).isEqualTo("帮我整理这周的工作计划");
        verify(conversationMapper).updateById(conversation);
    }

    @Test
    void detailRejectsConversationOwnedByAnotherMember() {
        when(conversationMapper.selectById("cv1")).thenReturn(conversation("cv1", "member-2"));

        assertThatThrownBy(() -> service.detail("cv1", "member-1"))
                .isInstanceOf(NotFoundException.class)
                .hasMessageContaining("会话不存在");
    }

    @Test
    void returnsOnlyLatestAssistantReplyForOwnedConversation() {
        when(conversationMapper.selectOne(any())).thenReturn(conversation("cv1", "member-1"));
        AiAssistantMessageEntity reply = new AiAssistantMessageEntity();
        reply.setRole("assistant");
        reply.setContent("## 今日卦意\n\n先放慢一步。");
        when(messageMapper.selectOne(any())).thenReturn(reply);

        assertThat(service.latestAssistantReply("cv1", "member-1"))
                .isEqualTo("## 今日卦意\n\n先放慢一步。");
    }

    @Test
    void doesNotReadMessagesWhenConversationOwnershipDoesNotMatch() {
        when(conversationMapper.selectOne(any())).thenReturn(null);

        assertThat(service.latestAssistantReply("cv1", "member-2")).isNull();
        verify(messageMapper, org.mockito.Mockito.never()).selectOne(any());
    }

    @Test
    void deleteRejectsConversationWithActiveRun() {
        when(conversationMapper.selectById("cv1")).thenReturn(conversation("cv1", "member-1"));
        when(runMapper.selectCount(any())).thenReturn(1L);

        assertThatThrownBy(() -> service.delete("cv1", "member-1"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("回答中");
    }

    @Test
    void listProjectsMinimalConversationColumnsAndMapsDto() {
        AiAssistantConversationEntity row = conversation("cv1", "member-1");
        row.setTitle("周计划");
        row.setLastMessagePreview("先完成性能改造");
        when(conversationMapper.selectList(any())).thenReturn(List.of(row));

        List<AssistantConversationDto> result = service.list("member-1");

        assertThat(result).singleElement().satisfies(dto -> {
            assertThat(dto.id()).isEqualTo("cv1");
            assertThat(dto.title()).isEqualTo("周计划");
            assertThat(dto.preview()).isEqualTo("先完成性能改造");
            assertThat(dto.updatedAt()).isEqualTo(row.getUpdatedAt());
        });
        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<AiAssistantConversationEntity>> query =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(conversationMapper).selectList(query.capture());
        assertThat(query.getValue().getSqlSelect())
                .contains("id", "title", "last_message_preview", "updated_at")
                .doesNotContain("member_id", "created_at");
    }

    @Test
    void detailProjectsMinimalMessageColumnsAndReversesToChronologicalOrder() {
        AiAssistantConversationEntity conv = conversation("cv1", "member-1");
        when(conversationMapper.selectById("cv1")).thenReturn(conv);
        LocalDateTime t1 = LocalDateTime.of(2026, 12, 31, 10, 0);
        LocalDateTime t2 = LocalDateTime.of(2026, 12, 31, 10, 1);
        AiAssistantMessageEntity newer = message("am2", "assistant", "收到", t2);
        AiAssistantMessageEntity older = message("am1", "user", "你好", t1);
        when(messageMapper.selectList(any())).thenReturn(List.of(newer, older));

        AssistantConversationDetailDto detail = service.detail("cv1", "member-1");

        assertThat(detail.conversation().id()).isEqualTo("cv1");
        assertThat(detail.messages()).extracting(m -> m.id()).containsExactly("am1", "am2");
        assertThat(detail.messages()).extracting(m -> m.content()).containsExactly("你好", "收到");
        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<AiAssistantMessageEntity>> query =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(messageMapper).selectList(query.capture());
        assertThat(query.getValue().getSqlSelect())
                .contains("id", "role", "content", "created_at")
                .doesNotContain("conversation_id");
    }

    @Test
    void recentHistoryProjectsOnlyRoleAndContentAndTruncatesLongContent() {
        when(conversationMapper.selectById("cv1")).thenReturn(conversation("cv1", "member-1"));
        String longText = "a".repeat(4500);
        AiAssistantMessageEntity newer = message("am2", "assistant", longText, LocalDateTime.now());
        AiAssistantMessageEntity older = message("am1", "user", "问题", LocalDateTime.now().minusMinutes(1));
        when(messageMapper.selectList(any())).thenReturn(List.of(newer, older));

        List<ChatMessage> history = service.recentHistory("cv1", "member-1");

        assertThat(history).hasSize(2);
        assertThat(history.get(0)).isEqualTo(new ChatMessage("user", "问题"));
        assertThat(history.get(1).role()).isEqualTo("assistant");
        assertThat(history.get(1).content()).hasSize(4000);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<AiAssistantMessageEntity>> query =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(messageMapper).selectList(query.capture());
        assertThat(query.getValue().getSqlSelect())
                .contains("role", "content")
                .doesNotContain("id", "conversation_id", "created_at");
    }

    @Test
    void latestAssistantReplyProjectsMinimalColumns() {
        when(conversationMapper.selectOne(any())).thenReturn(conversation("cv1", "member-1"));
        AiAssistantMessageEntity reply = new AiAssistantMessageEntity();
        reply.setContent("最新回复");
        when(messageMapper.selectOne(any())).thenReturn(reply);

        assertThat(service.latestAssistantReply("cv1", "member-1")).isEqualTo("最新回复");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<AiAssistantConversationEntity>> convQuery =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(conversationMapper).selectOne(convQuery.capture());
        assertThat(convQuery.getValue().getSqlSelect()).isEqualTo("id");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<AiAssistantMessageEntity>> msgQuery =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(messageMapper).selectOne(msgQuery.capture());
        assertThat(msgQuery.getValue().getSqlSelect()).isEqualTo("content");
    }

    private AiAssistantMessageEntity message(String id, String role, String content, LocalDateTime createdAt) {
        AiAssistantMessageEntity row = new AiAssistantMessageEntity();
        row.setId(id);
        row.setRole(role);
        row.setContent(content);
        row.setCreatedAt(createdAt);
        return row;
    }

    private AiAssistantConversationEntity conversation(String id, String memberId) {
        AiAssistantConversationEntity conversation = new AiAssistantConversationEntity();
        conversation.setId(id);
        conversation.setMemberId(memberId);
        conversation.setTitle("新对话");
        conversation.setCreatedAt(LocalDateTime.now());
        conversation.setUpdatedAt(LocalDateTime.now());
        return conversation;
    }
}
