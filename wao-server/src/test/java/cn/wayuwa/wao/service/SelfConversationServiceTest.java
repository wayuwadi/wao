package cn.wayuwa.wao.service;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationMapper.Bot;
import cn.wayuwa.wao.mapper.ConversationMapper.BotRow;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.service.ConversationService.Create;
import cn.wayuwa.wao.service.ConversationService.MeditateRecord;
import cn.wayuwa.wao.service.ConversationService.OfflineRecord;
import cn.wayuwa.wao.service.ConversationService.Profile;
import cn.wayuwa.wao.service.ConversationService.ReadyRecord;
import cn.wayuwa.wao.service.ConversationService.Send;
import cn.wayuwa.wao.service.ConversationService.WaterRecord;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SelfConversationServiceTest {
    private ConversationMapper db;
    private CallMapper calls;
    private VaultCryptoService crypto;
    private GroupOrcaTwinService groupOrcaTwins;
    private ConversationService service;

    @BeforeEach
    void setUp() {
        db = mock(ConversationMapper.class);
        calls = mock(CallMapper.class);
        crypto = new VaultCryptoService(Base64.getEncoder().encodeToString(new byte[32]));
        groupOrcaTwins = mock(GroupOrcaTwinService.class);
        service = new ConversationService(db, calls, crypto);
        ReflectionTestUtils.setField(service, "groupOrcaTwins", groupOrcaTwins);
    }

    @Test
    void ensureSelfConversationIsIdempotentAndUsesSingleMemberDirectKey() {
        String expectedKey = ConversationService.directKey(Set.of("me"));
        AtomicBoolean joined = new AtomicBoolean(false);
        when(db.access(anyString(), eq("me"))).thenAnswer(inv ->
                joined.get() ? new Access(0, 0, "me", true, false, "direct", true) : null);
        doAnswer(inv -> {
            joined.set(true);
            return null;
        }).when(db).join(anyString(), eq("me"), eq(0L));

        String first = service.ensureSelfConversation("me");
        String second = service.ensureSelfConversation("me");

        assertThat(first).isNotBlank().hasSize(32);
        assertThat(second).isEqualTo(first);
        verify(db, times(2)).create(first, expectedKey, "", "me");
        verify(db, times(2)).lock(first);
        verify(db, times(1)).join(first, "me", 0L);
    }

    @Test
    void concurrentEnsureSelfConversationReturnsSameRoomWithoutDuplicateJoins() throws Exception {
        Object roomLock = new Object();
        AtomicBoolean joined = new AtomicBoolean(false);
        AtomicInteger joinCount = new AtomicInteger(0);

        when(db.access(anyString(), eq("me"))).thenAnswer(inv -> {
            synchronized (roomLock) {
                return joined.get() ? new Access(0, 0, "me", true, false, "direct", true) : null;
            }
        });
        doAnswer(inv -> {
            synchronized (roomLock) {
                if (joined.compareAndSet(false, true)) {
                    joinCount.incrementAndGet();
                }
            }
            return null;
        }).when(db).join(anyString(), eq("me"), eq(0L));

        int threads = 8;
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            List<Future<String>> futures = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                futures.add(pool.submit((Callable<String>) () -> {
                    ready.countDown();
                    start.await();
                    synchronized (roomLock) {
                        return service.ensureSelfConversation("me");
                    }
                }));
            }
            ready.await();
            start.countDown();

            Set<String> roomIds = new java.util.HashSet<>();
            for (Future<String> future : futures) {
                roomIds.add(future.get());
            }
            assertThat(roomIds).hasSize(1);
            assertThat(joinCount.get()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void normalDirectCreateStillRejectsSingleMemberSelection() {
        when(db.contacts()).thenReturn(List.of(
                new MemberDto("me", "我", "我", "#4358d6", ""),
                new MemberDto("peer", "伙伴", "伙", "#2c8a5b", "")));

        assertThatThrownBy(() -> service.create("me", new Create(List.of("me"), null, "nonce-123456")))
                .isInstanceOf(BadRequestException.class)
                .hasMessage("请选择其他成员");

        String directRoom = service.create("me", new Create(List.of("peer"), null, "nonce-123456"));
        String selfRoom = service.ensureSelfConversation("me");
        assertThat(directRoom).isNotEqualTo(selfRoom);
    }

    @Test
    void selfChatAllowsSendingAndSummoningOwnOrcaTwinButRejectsRhythmEndpoints() {
        String roomId = "self-room-id";
        when(db.access(roomId, "me")).thenReturn(new Access(0, 3, "me", true, false, "direct", true));
        when(db.sent(roomId, "me", "self-nonce-1")).thenReturn(null);

        long seq = service.send("me", roomId, new Send("self-nonce-1", "@小助手 帮我总结今天灵感", null), List.of());
        assertThat(seq).isEqualTo(4L);
        verify(db).insert(roomId, 4L, "me", "self-nonce-1", "@小助手 帮我总结今天灵感", null, null, null);
        verify(db).advance(roomId, 4L);
        verify(groupOrcaTwins).onHumanGroupMessage("me", roomId, 4L, "@小助手 帮我总结今天灵感", null, 0L, false);

        assertThatThrownBy(() -> service.recordWater("me", roomId, new WaterRecord("me")))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.recordMeditate("me", roomId, new MeditateRecord("me")))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.recordReady("me", roomId, new ReadyRecord("me")))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.recordOffline("me", roomId, new OfflineRecord("me")))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void selfChatAndNormalDirectSupportOrcaTwinBotsOnlyAndRejectWebhook() {
        String selfRoom = "self-room-id";
        String normalDirectRoom = "pair-room-id";
        when(db.access(selfRoom, "me")).thenReturn(new Access(0, 1, "me", true, false, "direct", true));
        when(db.access(normalDirectRoom, "me")).thenReturn(new Access(0, 1, "me", true, false, "direct", false));

        Bot twinDto = new Bot("bot-1", "我的分身", "个人分身", "#14748a", 0,
                GroupOrcaTwinService.BOT_KIND_ORCA_TWIN, "me", "我", "orca-bot-1",
                null, null, GroupOrcaTwinService.POLICY_OWNER_ONLY, List.of(), false, true, "online", true);
        BotRow twinRow = new BotRow("bot-1", "我的分身", "个人分身", "#14748a", 0,
                GroupOrcaTwinService.BOT_KIND_ORCA_TWIN, "me", "我", "orca-bot-1",
                null, GroupOrcaTwinService.POLICY_OWNER_ONLY, null, false);
        BotRow legacyWebhookRow = new BotRow("hook-1", "遗留通知", "Webhook", "#7957ed", 0,
                GroupOrcaTwinService.BOT_KIND_WEBHOOK, null, null, null,
                null, null, null, false);
        when(db.botRows(selfRoom)).thenReturn(List.of(twinRow));
        when(db.botRows(normalDirectRoom)).thenReturn(List.of(twinRow, legacyWebhookRow));
        when(groupOrcaTwins.hydrateBots("me", List.of(twinRow))).thenReturn(List.of(twinDto));

        assertThat(service.bots("me", selfRoom)).containsExactly(twinDto);
        // 双人私聊放开 bots() 但只返回 orca_twin，绝不暴露普通 webhook
        assertThat(service.bots("me", normalDirectRoom)).containsExactly(twinDto);

        when(groupOrcaTwins.validateOwnedOrcaBot("me", "orca-bot-2", null))
                .thenReturn(new GroupOrcaTwinService.OwnedOrcaBotMatch("orca-bot-2", "分身二号", null, "Mac"));
        when(db.orcaTwinBotRows(selfRoom)).thenReturn(List.of());
        var created = service.createBot("me", selfRoom, new Profile(
                "分身二号", "自我空间分身", "", "#14748a", false, null,
                GroupOrcaTwinService.BOT_KIND_ORCA_TWIN, "orca-bot-2", null,
                GroupOrcaTwinService.POLICY_OWNER_ONLY, List.of(), false));
        assertThat(created.id()).isNotBlank();
        verify(db).addOrcaTwinBot(eq(selfRoom), eq(created.id()), eq("分身二号"), eq("自我空间分身"),
                eq("#14748a"), eq(0L), isNull(), anyString(), eq("me"), eq("orca-bot-2"), isNull(),
                eq(GroupOrcaTwinService.POLICY_OWNER_ONLY), isNull(), eq(false));

        // 自我空间与双人私聊均不允许添加普通 Webhook 机器人
        assertThatThrownBy(() -> service.createBot("me", selfRoom,
                new Profile("通知机器人", "", "", "#7957ed", false, null)))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.createBot("me", normalDirectRoom,
                new Profile("通知机器人", "", "", "#7957ed", false, null)))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("双人私聊不支持普通 Webhook 机器人");

        // 自我空间允许移除自己的数字分身
        when(db.botRow(selfRoom, "bot-1")).thenReturn(twinRow);
        service.removeBot("me", selfRoom, "bot-1");
        verify(groupOrcaTwins).cancelActiveDispatchesForBot(selfRoom, "bot-1");
        verify(db).removeBot(selfRoom, "bot-1");
    }

    @Test
    void roomDtoSerializesIsSelfChatAndControllerExposesPostSelf() throws Exception {
        Room room = new Room("self-1", true, "", "me", 2, LocalDateTime.of(2026, 12, 25, 15, 0),
                0, 2, false, false, "随手记一条灵感", 0, null, null, false, null, false, false,
                null, null, null, false, 0, "direct", true);
        ObjectMapper mapper = new ObjectMapper().registerModule(new JavaTimeModule());
        String json = mapper.writeValueAsString(room);
        assertThat(json).contains("\"isSelfChat\":true");

        CurrentMember current = mock(CurrentMember.class);
        ConversationService roomsService = mock(ConversationService.class);
        HttpServletRequest request = mock(HttpServletRequest.class);
        ConversationController controller = new ConversationController(
                roomsService, current, mock(AiAssistantService.class),
                mock(ConversationCallService.class), mock(ConversationPresence.class));

        assertThatThrownBy(() -> controller.ensureSelf(request)).isInstanceOf(UnauthorizedException.class);

        when(current.id(request)).thenReturn("me");
        when(roomsService.ensureSelfConversation("me")).thenReturn("self-1");
        var res = controller.ensureSelf(request);
        assertThat(res.data()).isEqualTo("self-1");
        verify(roomsService).ensureSelfConversation("me");
    }
}
