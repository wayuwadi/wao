package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.dto.OrcaRelayDtos.GroupMentionContextDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.DispatchRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.MessageRow;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;

/** 专项断言：分支场景下 GroupOrcaTwinService 严禁调用 selectRecentGroupContext，100% 仅装载纯净分支上下文。 */
class GroupOrcaTwinBranchIsolationTest {
    private ConversationMapper conversations;
    private MemberOrcaRelayMapper relayMapper;
    private GroupOrcaTwinService service;

    @BeforeEach
    void setUp() {
        conversations = mock(ConversationMapper.class);
        relayMapper = mock(MemberOrcaRelayMapper.class);
        service = new GroupOrcaTwinService(
                conversations, relayMapper, new ObjectMapper(), mock(ApplicationEventPublisher.class));
        when(conversations.memberName("owner")).thenReturn("娃哥");
        when(conversations.access("room1", "owner"))
                .thenReturn(new Access(0L, 20L, "owner", false, false, "group", false));
    }

    @Test
    void branchDispatchNeverCallsSelectRecentGroupContextEvenWhenIncludeRecentContextTrue() {
        LocalDateTime now = LocalDateTime.now();
        // 原提问 Q (seq=2), 分身首答卡 R (seq=3, replySeq=2), 主聊闲聊 (seq=4,5 绝不加载),
        // 分支追问 1 (seq=6), 分支回复 1 (seq=7), 分支追问 2 触发消息 (seq=8)
        MessageRow originQ = msg(2L, "owner", "娃哥", "@娃哥（分身）核查 PR 状态", null, now);
        MessageRow rootR = msg(3L, "bot:twin1", "娃哥（分身）", "全部 2 项改动已收敛", 2L, now);
        MessageRow branch1 = msg(6L, "owner", "娃哥", "Mac 包号确认一下", null, now);
        MessageRow branch2 = msg(7L, "bot:twin1", "娃哥（分身）", "最新包号 2.0.0-alpha.1976", 6L, now);

        when(relayMapper.selectSingleContextMessage("room1", "owner", 3L)).thenReturn(rootR);
        when(relayMapper.selectSingleContextMessage("room1", "owner", 2L)).thenReturn(originQ);
        // DESC order returned by SQL
        when(relayMapper.selectThreadContextMessages("room1", "owner", 3L, 8L, 20))
                .thenReturn(List.of(branch2, branch1));

        DispatchRow dispatch = new DispatchRow(
                "d1", "owner", "gm_1", "mac1", "mac1", "orca-bot-1", "娃哥（分身）",
                "group_mention", "room1", "[8]", true, null, "guardrail",
                "running", "lease", now.plusMinutes(10), 1, 1, null, null,
                now.plusMinutes(30), now, now, null,
                GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION, "chat-prev", null,
                "twin1", "owner", 9L,
                "{\"kind\":\"orca_twin\",\"threadRootSeq\":3,\"autoFollowup\":true,\"includeRecentContext\":true}");

        GroupMentionContextDto ctx = service.buildClaimedContext(dispatch, List.of(8L));

        // 核心铁律断言：分支内即使 includeRecentContext=true 也绝对不能调用 selectRecentGroupContext！
        verify(relayMapper, never()).selectRecentGroupContext(any(), any(), anyLong());
        verify(relayMapper).selectThreadContextMessages(eq("room1"), eq("owner"), eq(3L), eq(8L), anyInt());

        assertThat(ctx).isNotNull();
        assertThat(ctx.recentMessages()).extracting(m -> m.seq()).containsExactly(2L, 3L, 6L, 7L);
        assertThat(ctx.guardrail()).contains("独立分支回复上下文");
    }

    @Test
    void mainChatDispatchDefaultsToZeroRecentContextWhenSwitchOff() {
        LocalDateTime now = LocalDateTime.now();
        when(conversations.messageThreadRootSeq("room1", 5L)).thenReturn(null);

        DispatchRow dispatch = new DispatchRow(
                "d2", "owner", "gm_2", "mac1", "mac1", "orca-bot-1", "娃哥（分身）",
                "group_mention", "room1", "[5]", true, null, "guardrail",
                "running", "lease", now.plusMinutes(10), 1, 1, null, null,
                now.plusMinutes(30), now, now, null,
                GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION, null, null,
                "twin1", "owner", 6L,
                "{\"kind\":\"orca_twin\",\"autoFollowup\":false}");

        GroupMentionContextDto ctx = service.buildClaimedContext(dispatch, List.of(5L));

        verify(relayMapper, never()).selectRecentGroupContext(any(), any(), anyLong());
        verify(relayMapper, never()).selectThreadContextMessages(any(), any(), anyLong(), anyLong(), anyInt());
        assertThat(ctx.recentMessages()).isEmpty();
    }

    @Test
    void mainChatDispatchWithIncludeRecentContextTrueHardClampsToFive() {
        LocalDateTime now = LocalDateTime.now();
        // SQL returns DESC order (seq 8 down to seq 1)
        List<MessageRow> rawDesc = List.of(
                msg(8L, "peer", "娃弟", "消息 8", null, now),
                msg(7L, "peer", "娃弟", "消息 7", null, now),
                msg(6L, "peer", "娃弟", "消息 6", null, now),
                msg(5L, "peer", "娃弟", "消息 5", null, now),
                msg(4L, "peer", "娃弟", "消息 4", null, now),
                msg(3L, "peer", "娃弟", "消息 3", null, now),
                msg(2L, "peer", "娃弟", "消息 2", null, now),
                msg(1L, "peer", "娃弟", "消息 1", null, now));
        when(conversations.messageThreadRootSeq("room1", 9L)).thenReturn(null);
        when(relayMapper.selectRecentGroupContext("room1", "owner", 9L)).thenReturn(rawDesc);

        DispatchRow dispatch = new DispatchRow(
                "d2-ctx", "owner", "gm_2_ctx", "mac1", "mac1", "orca-bot-1", "娃哥（分身）",
                "group_mention", "room1", "[9]", true, null, "guardrail",
                "running", "lease", now.plusMinutes(10), 1, 1, null, null,
                now.plusMinutes(30), now, now, null,
                GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION, null, null,
                "twin1", "owner", 10L,
                "{\"kind\":\"orca_twin\",\"autoFollowup\":false,\"includeRecentContext\":true}");

        GroupMentionContextDto ctx = service.buildClaimedContext(dispatch, List.of(9L));

        verify(relayMapper).selectRecentGroupContext("room1", "owner", 9L);
        verify(relayMapper, never()).selectThreadContextMessages(any(), any(), anyLong(), anyLong(), anyInt());
        assertThat(ctx.recentMessages()).hasSize(5);
        assertThat(ctx.recentMessages()).extracting(m -> m.seq()).containsExactly(4L, 5L, 6L, 7L, 8L);
    }

    @Test
    void branchChatAskRelayNeverCallsSelectRecentGroupContext() {
        LocalDateTime now = LocalDateTime.now();
        MessageRow originQ = msg(10L, "owner", "娃哥", "问 AI：如何保持分支纯净", null, now);
        MessageRow rootAi = msg(11L, "bot:wao-ai", "WAO AI", "只喂本分支消息", 10L, now);
        MessageRow branchQ = msg(15L, "owner", "娃哥", "会建新表吗？", null, now);

        when(relayMapper.selectSingleContextMessage("room1", "owner", 11L)).thenReturn(rootAi);
        when(relayMapper.selectSingleContextMessage("room1", "owner", 10L)).thenReturn(originQ);
        when(relayMapper.selectThreadContextMessages("room1", "owner", 11L, 15L, 20))
                .thenReturn(List.of());

        DispatchRow chatAskBranchDispatch = new DispatchRow(
                "d3", "owner", "ask_branch_1", "mac1", "mac1", "orca-bot-1", "娃哥（分身）",
                "group_mention", "room1", "[15]", true, null, "guardrail",
                "running", "lease", now.plusMinutes(10), 1, 1, null, null,
                now.plusMinutes(30), now, now, null,
                GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION, null, null,
                "twin1", "owner", 16L,
                "{\"kind\":\"orca_twin\",\"source\":\"chat_ask_ai\",\"threadRootSeq\":11,\"branchContextIsolated\":true}");

        GroupMentionContextDto ctx = service.buildClaimedContext(chatAskBranchDispatch, List.of(15L));

        verify(relayMapper, never()).selectRecentGroupContext(any(), any(), anyLong());
        verify(relayMapper).selectThreadContextMessages(eq("room1"), eq("owner"), eq(11L), eq(15L), anyInt());
        assertThat(ctx).isNotNull();
        assertThat(ctx.recentMessages()).extracting(m -> m.seq()).containsExactly(10L, 11L);
        assertThat(branchQ.body()).contains("会建新表吗");
    }

    private static MessageRow msg(long seq, String senderId, String author, String body, Long replySeq, LocalDateTime at) {
        return new MessageRow(seq, senderId, author, body, null, replySeq,
                null, null, null, null, null, null, null, at);
    }
}
