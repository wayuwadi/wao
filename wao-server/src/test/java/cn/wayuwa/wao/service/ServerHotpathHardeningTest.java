package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchRequest;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.Row;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.TaskMeta;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.UpsertRow;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationMapper.Bot;
import cn.wayuwa.wao.mapper.ConversationMapper.BotRow;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.DispatchRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.NodeRow;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.time.LocalDateTime;
import java.util.Base64;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.LongStream;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** 定向回归测试：验证热路径 N+1 批查、预编译正则与流式行扫描、超时收敛单条异常隔离以及 SSE 断流清理。 */
class ServerHotpathHardeningTest {

    private final ObjectMapper json = new ObjectMapper();

    @Test
    void hydrateBotsBatchesNodeLookupAcrossMultipleOwners() throws Exception {
        ConversationMapper conversations = mock(ConversationMapper.class);
        MemberOrcaRelayMapper relayMapper = mock(MemberOrcaRelayMapper.class);
        GroupOrcaTwinService service = new GroupOrcaTwinService(
                conversations, relayMapper, json, event -> {});

        LocalDateTime recent = LocalDateTime.now().minusSeconds(10);
        String aliceBotsJson = "[{\"id\":\"bot-a1\",\"name\":\"A1\",\"agent\":\"codex\",\"paused\":false},"
                + "{\"id\":\"bot-a2\",\"name\":\"A2\",\"agent\":\"codex\",\"paused\":false}]";
        String bobBotsJson = "[{\"id\":\"bot-b1\",\"name\":\"B1\",\"agent\":\"codex\",\"paused\":false}]";

        when(relayMapper.findNodesByMembers(anyCollection())).thenReturn(List.of(
                new NodeRow("alice", "dev-a", "Alice Mac", "macos", "1.0", true, true, aliceBotsJson, null, null, recent, recent),
                new NodeRow("bob", "dev-b", "Bob Mac", "macos", "1.0", true, true, bobBotsJson, null, null, recent, recent)));

        List<BotRow> rows = List.of(
                new BotRow("gb1", "A1", "desc", "#14748a", 0, "orca_twin", "alice", "Alice", "bot-a1", "dev-a", "all_members", null, false),
                new BotRow("gb2", "A2", "desc", "#14748a", 0, "orca_twin", "alice", "Alice", "bot-a2", "dev-a", "owner_only", null, false),
                new BotRow("gb3", "B1", "desc", "#14748a", 0, "orca_twin", "bob", "Bob", "bot-b1", "dev-b", "all_members", null, false),
                new BotRow("wh1", "Webhook", "desc", "#7957ed", 0, "webhook", null, null, null, null, null, null, false));

        List<Bot> hydrated = service.hydrateBots("alice", rows);
        assertThat(hydrated).hasSize(4);
        assertThat(hydrated.get(0).online()).isTrue();
        assertThat(hydrated.get(0).preferredNodeLabel()).isEqualTo("Alice Mac");
        assertThat(hydrated.get(1).online()).isTrue();
        assertThat(hydrated.get(2).online()).isTrue();
        assertThat(hydrated.get(2).preferredNodeLabel()).isNull(); // non-owner sees redacted node label
        assertThat(hydrated.get(3).botKind()).isEqualTo("webhook");

        verify(relayMapper, times(1)).findNodesByMembers(anyCollection());
        verify(relayMapper, never()).findNodesByMember(anyString());
    }

    @Test
    void resolveShareableParticipantsUsesSingleBatchActiveMessageCheck() {
        ConversationMapper db = mock(ConversationMapper.class);
        CallMapper calls = mock(CallMapper.class);
        VaultCryptoService crypto = new VaultCryptoService(Base64.getEncoder().encodeToString(new byte[32]));
        ConversationService service = new ConversationService(db, calls, crypto);

        when(db.access("r1", "alice")).thenReturn(new Access(0, 10, "alice", false, false));
        when(db.dissolved("r1")).thenReturn(false);
        when(db.countActiveMessages("r1", List.of(2L, 5L, 8L))).thenReturn(3);
        when(db.roomActiveParticipantsForSeq("r1", 2L)).thenReturn(List.of("alice", "bob"));

        List<String> participants = service.resolveShareableParticipants("alice", "r1", List.of(8L, 2L, 5L, 5L));
        assertThat(participants).containsExactly("alice", "bob");
        verify(db, times(1)).countActiveMessages("r1", List.of(2L, 5L, 8L));
        verify(db, never()).isActiveMessage(anyString(), anyLong());

        when(db.countActiveMessages("r1", List.of(2L, 5L))).thenReturn(1);
        assertThatThrownBy(() -> service.resolveShareableParticipants("alice", "r1", List.of(2L, 5L)))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void relayCreateDispatchUsesSingleBatchActiveMessageCheck() {
        MemberOrcaRelayMapper relayMapper = mock(MemberOrcaRelayMapper.class);
        ConversationMapper conversations = mock(ConversationMapper.class);
        ConversationConversionMapper conversionMapper = mock(ConversationConversionMapper.class);
        OrcaMessageStatusSink sink = mock(OrcaMessageStatusSink.class);
        MemberOrcaRelayService service = new MemberOrcaRelayService(
                relayMapper, conversations, conversionMapper, sink, json);

        when(relayMapper.findExpiredQueued(anyString(), any())).thenReturn(List.of());
        when(relayMapper.findExpiredLeases(anyString(), any())).thenReturn(List.of());
        when(relayMapper.findByClientRequestId("alice", "req_12345678")).thenReturn(null);
        when(conversations.access("room1", "alice")).thenReturn(new Access(0, 10, "alice", false, false));
        when(conversionMapper.countActiveMessages("room1", List.of(1L, 2L, 3L))).thenReturn(2);

        CreateDispatchRequest req = new CreateDispatchRequest(
                "req_12345678", null, "bot-1", "Bot", "home",
                "room1", List.of(3L, 1L, 2L, 2L), true, null, null);

        assertThatThrownBy(() -> service.createDispatch("alice", req))
                .isInstanceOf(NotFoundException.class);

        verify(conversionMapper, times(1)).countActiveMessages("room1", List.of(1L, 2L, 3L));
        verify(conversionMapper, never()).isMessageActive(anyString(), anyLong());
    }

    @Test
    @SuppressWarnings("unchecked")
    void conversionRecordBatchUsesThreeBatchSqlCallsFor26MessagesAndGuardsOwnership() {
        ConversationMapper conversations = mock(ConversationMapper.class);
        ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
        KbMapper kbs = mock(KbMapper.class);
        KnowledgeAccessService knowledgeAccess = mock(KnowledgeAccessService.class);
        ProjectService projects = mock(ProjectService.class);
        ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
        ConversationConversionService service = new ConversationConversionService(
                conversations, conversions, kbs, knowledgeAccess, projects, json, events);

        List<Long> seqs = LongStream.rangeClosed(1, 26).boxed().toList();
        when(conversations.access("room26", "alice")).thenReturn(new Access(0, 30, "alice", false, false));
        when(conversions.countActiveMessages("room26", seqs)).thenReturn(26);
        LocalDateTime now = LocalDateTime.now();
        when(conversions.findByRoomSeqsKindsAndTarget("room26", seqs, List.of("orca"), "wao_batch26"))
                .thenReturn(List.of(
                        new Row("existing-1", "room26", 1L, "orca", "alice", "Alice", "wao_batch26", "queued", "{\"label\":\"Bot\"}", now, now)));
        when(conversions.findByRoomAndSeqs("room26", seqs)).thenReturn(List.of());

        service.recordBatch("alice", "room26", seqs, "orca", "wao_batch26", "succeeded", Map.of("label", "Bot"));

        verify(conversions, times(1)).countActiveMessages("room26", seqs);
        verify(conversions, times(1)).findByRoomSeqsKindsAndTarget("room26", seqs, List.of("orca"), "wao_batch26");
        ArgumentCaptor<Collection<UpsertRow>> captor = ArgumentCaptor.forClass(Collection.class);
        verify(conversions, times(1)).upsertBatch(captor.capture());
        List<UpsertRow> saved = List.copyOf(captor.getValue());
        assertThat(saved).hasSize(26);
        assertThat(saved.get(0).id()).isEqualTo("existing-1");
        verify(conversions, never()).isMessageActive(anyString(), anyLong());
        verify(conversions, never()).findByUnique(anyString(), anyLong(), anyString(), anyString());
        verify(conversions, never()).upsert(any(), any(), anyLong(), any(), any(), any(), any(), any());

        // Cross-member modification of active record must be blocked.
        when(conversions.findByRoomSeqsKindsAndTarget("room26", List.of(2L), List.of("orca"), "wao_other"))
                .thenReturn(List.of(
                        new Row("other-2", "room26", 2L, "orca", "bob", "Bob", "wao_other", "queued", "{\"label\":\"Bot\"}", now, now)));
        when(conversions.countActiveMessages("room26", List.of(2L))).thenReturn(1);
        assertThatThrownBy(() -> service.recordBatch("alice", "room26", List.of(2L), "orca", "wao_other", "succeeded", Map.of("label", "Bot")))
                .isInstanceOf(ForbiddenException.class);

        // todo <-> task legacy kind reuses existing ID when migrating.
        when(conversions.selectTaskMeta(List.of("task-1")))
                .thenReturn(List.of(new TaskMeta("task-1", "proj-1", "alice", "Demo", "待办")));
        when(projects.visibleProjectIds("alice")).thenReturn(Set.of("proj-1"));
        when(conversions.countActiveMessages("room26", List.of(5L))).thenReturn(1);
        when(conversions.findByRoomSeqsKindsAndTarget("room26", List.of(5L), Set.of("todo", "task"), "task-1"))
                .thenReturn(List.of(
                        new Row("legacy-todo-5", "room26", 5L, "todo", "alice", "Alice", "task-1", "active", null, now, now)));
        when(conversions.findByRoomAndSeqs("room26", List.of(5L))).thenReturn(List.of());

        service.recordBatch("alice", "room26", List.of(5L), "todo", "task-1", "active", null);
        ArgumentCaptor<Collection<UpsertRow>> migratedCaptor = ArgumentCaptor.forClass(Collection.class);
        verify(conversions, times(2)).upsertBatch(migratedCaptor.capture());
        List<UpsertRow> migrated = List.copyOf(migratedCaptor.getAllValues().get(1));
        assertThat(migrated).hasSize(1);
        assertThat(migrated.get(0).id()).isEqualTo("legacy-todo-5");
        assertThat(migrated.get(0).kind()).isEqualTo("task");
    }

    @Test
    void relayReconcileExpiredIsolatesGroupTwinAndSingleRowErrors() {
        MemberOrcaRelayMapper relayMapper = mock(MemberOrcaRelayMapper.class);
        ConversationMapper conversations = mock(ConversationMapper.class);
        ConversationConversionMapper conversionMapper = mock(ConversationConversionMapper.class);
        OrcaMessageStatusSink sink = mock(OrcaMessageStatusSink.class);
        GroupOrcaTwinService groupOrcaTwins = mock(GroupOrcaTwinService.class);
        MemberOrcaRelayService service = new MemberOrcaRelayService(
                relayMapper, conversations, conversionMapper, sink, json);
        ReflectionTestUtils.setField(service, "groupOrcaTwins", groupOrcaTwins);

        doThrow(new RuntimeException("group reconcile boom"))
                .when(groupOrcaTwins).reconcileExpiredGroupMentions(any());

        LocalDateTime now = LocalDateTime.now();
        DispatchRow badQueued = new DispatchRow(
                "q-bad", "alice", "req_bad", null, null, "bot-1", "Bot",
                "home", "room1", "[1]", true, null, null, "queued", null, null, 0, 1, null, null,
                now.minusHours(1), now.minusHours(13), now.minusHours(13), null,
                "handoff", null, null, null, null, null, null);
        DispatchRow okQueued = new DispatchRow(
                "q-ok", "alice", "req_ok", null, null, "bot-1", "Bot",
                "home", "room1", "[2]", true, null, null, "queued", null, null, 0, 1, null, null,
                now.minusHours(1), now.minusHours(13), now.minusHours(13), null,
                "handoff", null, null, null, null, null, null);

        when(relayMapper.findExpiredQueued(eq("alice"), any())).thenReturn(List.of(badQueued, okQueued));
        when(relayMapper.markExpiredQueued(eq("q-bad"), eq("alice"), any()))
                .thenThrow(new RuntimeException("row lock timeout"));
        when(relayMapper.markExpiredQueued(eq("q-ok"), eq("alice"), any())).thenReturn(1);
        when(relayMapper.findExpiredLeases(eq("alice"), any())).thenReturn(List.of());
        when(relayMapper.listByMember("alice", null, 20)).thenReturn(List.of());

        assertThatCode(() -> service.listDispatches("alice", null, 20)).doesNotThrowAnyException();
        verify(sink, times(1)).onStatusChanged("q-ok", "expired", "Bot", "EXPIRED");
    }

    @Test
    void reconcileExpiredGroupMentionsAndSchedulerIsolateSingleRowFailures() {
        ConversationMapper conversations = mock(ConversationMapper.class);
        MemberOrcaRelayMapper relayMapper = mock(MemberOrcaRelayMapper.class);
        ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
        GroupOrcaTwinService service = new GroupOrcaTwinService(conversations, relayMapper, json, events);

        LocalDateTime now = LocalDateTime.now();
        DispatchRow poison = sampleGroupDispatch("d-poison", "room1", "gb1", 11L);
        DispatchRow healthy = sampleGroupDispatch("d-healthy", "room1", "gb1", 12L);

        when(relayMapper.findExpiredGroupMentions(now)).thenReturn(List.of(poison, healthy));
        when(relayMapper.markGroupMentionExpired(eq("d-poison"), anyString(), anyString(), eq(now)))
                .thenThrow(new RuntimeException("db glitch on poison row"));
        when(relayMapper.markGroupMentionExpired(eq("d-healthy"), anyString(), anyString(), eq(now)))
                .thenReturn(1);

        int count = service.reconcileExpiredGroupMentions(now);
        assertThat(count).isEqualTo(1);
        verify(conversations).updateBotMessageBodyAndMeta(
                eq("room1"), eq(12L), eq("gb1"), eq(GroupOrcaTwinService.STATUS_TIMEOUT_BODY), anyString());
        verify(events, times(1)).publishEvent(any(ConversationMessageUpdatedEvent.class));

        // Scheduler must also catch unexpected exceptions without propagating.
        GroupOrcaTwinService failingService = mock(GroupOrcaTwinService.class);
        doThrow(new RuntimeException("transient db failure"))
                .when(failingService).reconcileExpiredGroupMentions(any());
        GroupOrcaTwinTimeoutScheduler scheduler = new GroupOrcaTwinTimeoutScheduler(failingService);
        assertThatCode(scheduler::reconcile).doesNotThrowAnyException();
    }

    @Test
    void cancelActiveDispatchesForBotIsolatesSingleRowFailures() {
        ConversationMapper conversations = mock(ConversationMapper.class);
        MemberOrcaRelayMapper relayMapper = mock(MemberOrcaRelayMapper.class);
        ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
        GroupOrcaTwinService service = new GroupOrcaTwinService(conversations, relayMapper, json, events);

        DispatchRow poison = sampleGroupDispatch("d-bad", "room1", "gb1", 21L);
        DispatchRow healthy = sampleGroupDispatch("d-ok", "room1", "gb1", 22L);
        when(relayMapper.findActiveByGroupBot("room1", "gb1")).thenReturn(List.of(poison, healthy));
        when(relayMapper.cancelGroupMention(eq("d-bad"), anyString(), any()))
                .thenThrow(new RuntimeException("lock error"));
        when(relayMapper.cancelGroupMention(eq("d-ok"), anyString(), any())).thenReturn(1);

        assertThatCode(() -> service.cancelActiveDispatchesForBot("room1", "gb1")).doesNotThrowAnyException();
        verify(conversations).updateBotMessageBodyAndMeta(
                eq("room1"), eq(22L), eq("gb1"), anyString(), anyString());
        verify(events, times(1)).publishEvent(any(ConversationMessageUpdatedEvent.class));
    }

    @Test
    void sanitizerDerivesTitleAndSummaryAcrossLineEndingsWithoutFullSplit() {
        String mixed = "\r\n   \n### **核心结论**\r\n> 第二行 __重点__ 摘要\r\n第三行不应出现在摘要中\n";
        assertThat(OrcaTwinContentSanitizer.deriveTitle(null, mixed, "Bot")).isEqualTo("核心结论");
        assertThat(OrcaTwinContentSanitizer.deriveSummary(null, mixed)).isEqualTo("核心结论 · 第二行 重点 摘要");
        assertThat(OrcaTwinContentSanitizer.deriveTitle(null, "   \r\n  ", "小助手")).isEqualTo("小助手 · 回复");
        assertThat(OrcaTwinContentSanitizer.deriveSummary(null, "")).isEmpty();
    }

    @Test
    void conversationServicePrecompiledPatternsValidateNonceAndCustomReactions() {
        ConversationMapper db = mock(ConversationMapper.class);
        CallMapper calls = mock(CallMapper.class);
        VaultCryptoService crypto = new VaultCryptoService(Base64.getEncoder().encodeToString(new byte[32]));
        ConversationService service = new ConversationService(db, calls, crypto);

        when(db.access("r", "alice")).thenReturn(new Access(0, 5, "alice", true, false));
        assertThatThrownBy(() -> service.send("alice", "r", new ConversationService.Send("bad", "hi", null), List.of()))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.react("alice", "r", 3, "fs|bad|ctrl\u0007", true))
                .isInstanceOf(BadRequestException.class);

        when(db.hasReaction("r", 3, "alice", "fs|smile_1|微笑")).thenReturn(false);
        when(db.countOwnReactions("r", 3, "alice")).thenReturn(0);
        when(db.react("r", 3, "alice", "fs|smile_1|微笑")).thenReturn(1);
        assertThatCode(() -> service.react("alice", "r", 3, "fs|smile_1|微笑", true)).doesNotThrowAnyException();
    }

    @Test
    void conversationEventStreamIsolatesBrokenEmittersAndEvictsEmptyMembers() throws Exception {
        ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
        ConversationEventStream stream = new ConversationEventStream(conversions, json);
        try {
            AtomicInteger healthyDeliveries = new AtomicInteger();
            SseEmitter brokenEmitter = new SseEmitter(60_000L) {
                @Override
                public void send(SseEventBuilder builder) throws IOException {
                    throw new IOException("broken pipe");
                }

                @Override
                public synchronized void complete() {
                    throw new IllegalStateException("already completed");
                }
            };
            SseEmitter healthyEmitter = new SseEmitter(60_000L) {
                @Override
                public void send(SseEventBuilder builder) {
                    healthyDeliveries.incrementAndGet();
                }
            };

            @SuppressWarnings("unchecked")
            var clients = (java.util.concurrent.ConcurrentHashMap<String, Set<SseEmitter>>)
                    ReflectionTestUtils.getField(stream, "clients");
            Set<SseEmitter> aliceSet = java.util.concurrent.ConcurrentHashMap.newKeySet();
            aliceSet.add(brokenEmitter);
            clients.put("alice", aliceSet);
            Set<SseEmitter> bobSet = java.util.concurrent.ConcurrentHashMap.newKeySet();
            bobSet.add(healthyEmitter);
            clients.put("bob", bobSet);

            when(conversions.eligibleRecipients("room1", 5L)).thenReturn(List.of("alice", "bob"));

            // Broadcast must survive brokenEmitter's IOException + complete() IllegalStateException and deliver to bob.
            assertThatCode(() -> stream.onMessageUpdated(
                    new ConversationMessageUpdatedEvent("room1", List.of(5L), "updated", 1L)))
                    .doesNotThrowAnyException();
            assertThat(healthyDeliveries.get()).isEqualTo(1);
            // alice had only brokenEmitter, so her empty map entry must be evicted immediately.
            assertThat(stream.activeMemberCount()).isEqualTo(1);

            // Heartbeat must survive and deliver to bob.
            assertThatCode(stream::heartbeat).doesNotThrowAnyException();
            assertThat(healthyDeliveries.get()).isEqualTo(2);

            // Once bob disconnects too, activeMemberCount becomes 0 and DB query is skipped.
            SseEmitter bobBroken = new SseEmitter(60_000L) {
                @Override
                public void send(SseEventBuilder builder) throws IOException {
                    throw new IOException("closed");
                }
            };
            bobSet.clear();
            bobSet.add(bobBroken);
            stream.heartbeat();
            assertThat(stream.activeMemberCount()).isEqualTo(0);

            stream.onMessageUpdated(new ConversationMessageUpdatedEvent("room1", List.of(6L), "updated", 2L));
            verify(conversions, never()).eligibleRecipients("room1", 6L);
        } finally {
            stream.close();
        }
    }

    private static DispatchRow sampleGroupDispatch(String id, String roomId, String groupBotId, Long statusSeq) {
        LocalDateTime now = LocalDateTime.now();
        return new DispatchRow(
                id, "alice", "gm_" + id, null, null, "bot-1", "Bot",
                GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION, roomId, "[10]",
                true, null, null, "queued", null, null, 0, 1, null, null,
                now.minusMinutes(1), now.minusMinutes(31), now.minusMinutes(31), null,
                GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION, null, null,
                groupBotId, "bob", statusSeq, "{\"kind\":\"orca_twin\",\"state\":\"queued\"}");
    }
}
