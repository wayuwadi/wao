package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto;
import cn.wayuwa.wao.dto.ChatAskAiDtos.AskAiRequest;
import cn.wayuwa.wao.dto.ChatAskAiDtos.AskAiResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.GroupMentionReplyRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import cn.wayuwa.wao.mapper.ChatAskAiMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * 聊天「问 AI」切走数字分身中继全链路集成测试：
 * 覆盖私聊/群聊入队、优先本人在线分身→其次会话内已授权在线分身、无在线分身清晰中文报错、
 * orca_relay 认领载荷与回复闭环、旧 model/agent 与自定义 prompt 兼容、历史失败 WAO AI 卡片重试。
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:chataskai;DB_CLOSE_DELAY=-1;MODE=MySQL",
        "wao.orca.group-twin.reconcile-enabled=false"
})
class ChatAskAiServiceTest {
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ChatAskAiMapper askMapper;
    @Autowired private ConversationMapper conversationMapper;
    @Autowired private AiAssistantRunMapper runMapper;
    @Autowired private MemberOrcaRelayMapper relayMapper;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private PlatformTransactionManager txManager;
    @Autowired private ObjectMapper json;

    private AiAssistantService assistant;
    private List<Object> publishedEvents;
    private MockEnvironment env;
    private GroupOrcaTwinService groupOrcaTwinService;
    private ChatAskAiService service;

    @BeforeEach
    void setup() {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("""
                CREATE TABLE im_room (
                    id VARCHAR(32) PRIMARY KEY, room_kind VARCHAR(16) NOT NULL DEFAULT 'group',
                    direct_key VARCHAR(64) UNIQUE, title VARCHAR(80) NOT NULL,
                    owner_id VARCHAR(32) NOT NULL, last_seq BIGINT NOT NULL DEFAULT 0, updated_at TIMESTAMP NOT NULL,
                    dissolved BOOLEAN NOT NULL DEFAULT FALSE, description VARCHAR(256) DEFAULT '',
                    avatar_text VARCHAR(12) DEFAULT '', avatar_color VARCHAR(7) DEFAULT '#4358d6',
                    avatar_outline BOOLEAN NOT NULL DEFAULT FALSE, avatar_version BIGINT NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_participant (
                    room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL,
                    joined_seq BIGINT NOT NULL, read_seq BIGINT NOT NULL,
                    pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE,
                    flagged BOOLEAN NOT NULL DEFAULT FALSE, label VARCHAR(40) DEFAULT '',
                    manual_unread BOOLEAN NOT NULL DEFAULT FALSE, completed_seq BIGINT NULL,
                    group_admin BOOLEAN NOT NULL DEFAULT FALSE, last_water_at BIGINT NOT NULL DEFAULT 0,
                    last_ready_at BIGINT NULL DEFAULT NULL,
                    last_offline_at BIGINT NULL DEFAULT NULL,
                    last_meditate_at BIGINT NULL DEFAULT NULL,
                    meditate_day VARCHAR(10) NULL DEFAULT NULL,
                    meditate_count INT NOT NULL DEFAULT 0,
                    PRIMARY KEY (room_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_bot (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL,
                    name VARCHAR(60) NOT NULL, token_hash VARCHAR(64) NOT NULL UNIQUE,
                    description VARCHAR(256) NOT NULL DEFAULT '', avatar_color VARCHAR(7) NOT NULL DEFAULT '#7957ed',
                    avatar_png BLOB NULL, avatar_version BIGINT NOT NULL DEFAULT 0,
                    token_cipher VARBINARY(128) NULL, token_nonce BINARY(12) NULL,
                    bot_kind VARCHAR(16) NOT NULL DEFAULT 'webhook',
                    owner_member_id VARCHAR(32) NULL,
                    orca_bot_id VARCHAR(128) NULL,
                    preferred_node_id VARCHAR(64) NULL,
                    invoke_policy VARCHAR(24) NOT NULL DEFAULT 'owner_only',
                    allowed_member_ids_json TEXT NULL,
                    paused BOOLEAN NOT NULL DEFAULT FALSE
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message (
                    room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, sender_id VARCHAR(32) NULL,
                    bot_id VARCHAR(32) NULL, bot_name VARCHAR(64) NULL, nonce VARCHAR(64) NOT NULL,
                    body TEXT NOT NULL, reply_seq BIGINT NULL, file_name VARCHAR(255) NULL,
                    media_type VARCHAR(64) NULL, created_at TIMESTAMP NOT NULL,
                    revision INT NOT NULL DEFAULT 0, recalled BOOLEAN NOT NULL DEFAULT FALSE,
                    rich_body CLOB NULL, task_comment_task_id VARCHAR(32) NULL,
                    task_comment_sub_id VARCHAR(64) NULL, task_comment_id VARCHAR(64) NULL,
                    next_attachment_idx INT NOT NULL DEFAULT 0,
                    meta_json TEXT NULL,
                    deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
                    thread_root_seq BIGINT NULL, PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE (room_id, seq, kind, target_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_ai_ask (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, target_seq BIGINT NOT NULL,
                    answer_seq BIGINT NOT NULL, requester_id VARCHAR(32) NOT NULL, client_request_id VARCHAR(64) NOT NULL,
                    ai_run_id VARCHAR(32) NULL, capability_id VARCHAR(64) NULL, model_label VARCHAR(80) NULL,
                    web_search BOOLEAN NOT NULL DEFAULT TRUE, instruction TEXT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'queued', error_message VARCHAR(500) NULL,
                    attempt_count INT NOT NULL DEFAULT 1,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    finished_at TIMESTAMP NULL,
                    UNIQUE (room_id, requester_id, client_request_id),
                    UNIQUE (room_id, answer_seq)
                )
                """);
        jdbc.execute("""
                CREATE TABLE ai_assistant_run (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(64), ai_capability_id VARCHAR(64),
                    requested_model VARCHAR(64), reasoning_effort VARCHAR(16), usage_purpose VARCHAR(32),
                    web_search_enabled BOOLEAN DEFAULT FALSE, conversation_id VARCHAR(32), user_message_id VARCHAR(32),
                    reference_image_ids VARCHAR(256), runner_id VARCHAR(64), claim_token VARCHAR(64),
                    status VARCHAR(32), prompt_text CLOB, web_context CLOB, response_text CLOB, error_text VARCHAR(2000),
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, claimed_at TIMESTAMP NULL,
                    finished_at TIMESTAMP NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_orca_agent_node (
                    member_id VARCHAR(32) NOT NULL, device_id VARCHAR(64) NOT NULL,
                    device_label VARCHAR(80) NOT NULL, platform VARCHAR(24) NOT NULL DEFAULT 'macos',
                    app_version VARCHAR(40) NOT NULL DEFAULT '', orca_installed BOOLEAN NOT NULL DEFAULT FALSE,
                    orca_running BOOLEAN NOT NULL DEFAULT FALSE, bots_json TEXT NOT NULL,
                    needs_you_snapshot_json CLOB NULL, snapshot_hash VARCHAR(64) NULL,
                    last_seen_at TIMESTAMP NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (member_id, device_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_orca_dispatch (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    client_request_id VARCHAR(64) NOT NULL, target_node_id VARCHAR(64) NULL,
                    claimed_node_id VARCHAR(64) NULL, bot_id VARCHAR(128) NOT NULL,
                    bot_name VARCHAR(120) NOT NULL, mode VARCHAR(16) NOT NULL DEFAULT 'home',
                    room_id VARCHAR(32) NOT NULL, seqs_json TEXT NOT NULL,
                    include_quotes BOOLEAN NOT NULL DEFAULT TRUE, selected_attachments_json TEXT NULL,
                    instruction TEXT NULL, status VARCHAR(16) NOT NULL DEFAULT 'queued',
                    lease_token VARCHAR(32) NULL, lease_until TIMESTAMP NULL,
                    attempts INT NOT NULL DEFAULT 0, max_attempts INT NOT NULL DEFAULT 1,
                    error_code VARCHAR(32) NULL, error_message VARCHAR(240) NULL,
                    expires_at TIMESTAMP NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at TIMESTAMP NULL,
                    dispatch_kind VARCHAR(24) NOT NULL DEFAULT 'handoff',
                    target_chat_id VARCHAR(128) NULL,
                    result_chat_id VARCHAR(128) NULL,
                    group_bot_id CHAR(32) NULL,
                    requester_member_id VARCHAR(32) NULL,
                    status_message_seq BIGINT NULL,
                    reply_card_meta_json TEXT NULL,
                    UNIQUE (member_id, client_request_id)
                )
                """);

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('a','娃哥','哥','#4358d6','管理员'),('b','娃弟','弟','#2c8a5b','管理员'),('c','新人','新','#d9a13b','成员')");
        // 群聊 r1
        jdbc.update("INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r1','group',NULL,'研发群','a',2,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq,group_admin) VALUES ('r1','a',0,2,FALSE),('r1','b',0,2,FALSE),('r1','c',1,2,FALSE)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,recalled) VALUES ('r1',1,'a','n1','背景消息',CURRENT_TIMESTAMP,FALSE)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,reply_seq,created_at,recalled) VALUES ('r1',2,'b','n2','Java 25 虚拟线程最新变化是什么',1,CURRENT_TIMESTAMP,FALSE)");
        // 双人私聊 dm1
        jdbc.update("INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES ('dm1','direct','a:b','','a',1,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq,group_admin) VALUES ('dm1','a',0,1,FALSE),('dm1','b',0,1,FALSE)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,recalled) VALUES ('dm1',1,'b','dm_n1','帮我查下这篇论文的核心结论',CURRENT_TIMESTAMP,FALSE)");

        assistant = mock(AiAssistantService.class);
        publishedEvents = new ArrayList<>();
        ApplicationEventPublisher publisher = publishedEvents::add;
        env = new MockEnvironment();
        groupOrcaTwinService = new GroupOrcaTwinService(conversationMapper, relayMapper, json, publisher);
        service = new ChatAskAiService(askMapper, conversationMapper, assistant, runMapper, publisher, txManager, env);
        service.setGroupOrcaTwins(groupOrcaTwinService);
    }

    private void registerOnlineNode(String memberId, String deviceId, String label, String botId, String botName) throws Exception {
        registerNode(memberId, deviceId, label, botId, botName, true, LocalDateTime.now());
    }

    private void registerNode(
            String memberId, String deviceId, String label, String botId, String botName,
            boolean orcaRunning, LocalDateTime lastSeenAt) throws Exception {
        String botsJson = json.writeValueAsString(List.of(
                new OrcaNodeBotDto(botId, botName, "codex", false, "问答查证", true)));
        relayMapper.upsertNode(
                memberId, deviceId, label, "macos", "0.10.0",
                true, orcaRunning, botsJson, null, null, lastSeenAt);
    }

    private void bindRoomTwin(
            String id, String roomId, String name, String ownerMemberId,
            String orcaBotId, String preferredNodeId, String invokePolicy, boolean paused) {
        jdbc.update("""
                INSERT INTO im_bot(id, room_id, name, token_hash, description, avatar_color,
                    bot_kind, owner_member_id, orca_bot_id, preferred_node_id, invoke_policy, paused)
                VALUES (?, ?, ?, ?, 'Orca 数字分身', '#4358d6', 'orca_twin', ?, ?, ?, ?, ?)
                """, id, roomId, name, "hash_" + id, ownerMemberId, orcaBotId, preferredNodeId, invokePolicy, paused);
    }

    @Test
    void groupAskRoutesViaTwinRelayWithClaimPayloadAndReplyLifecycle() throws Exception {
        registerOnlineNode("a", "mac_device_a01", "娃哥的 Mac", "bot_a", "娃哥·分身");
        bindRoomTwin("gbot_a", "r1", "娃哥·分身", "a", "bot_a", "mac_device_a01", "all_members", false);

        // 传入旧版 model/agent 参数时安全忽略，绝不触发本机 AiAssistantService / 模型池
        AskAiResponse res = service.ask("a", "r1", 2,
                new AskAiRequest("req_group_0001", null, true, false, "codex:gpt-6-luna", "codex"));

        verifyNoInteractions(assistant);
        assertThat(res.alreadyExists()).isFalse();
        assertThat(res.answerSeq()).isEqualTo(3L);
        assertThat(res.status()).isEqualTo("queued");
        assertThat(res.ask().modelLabel()).isEqualTo("娃哥·分身");
        // 占位消息禁止触发 APNs
        assertThat(publishedEvents).noneMatch(IPhonePushService.Message.class::isInstance);
        assertThat(publishedEvents).anyMatch(OrcaDispatchQueuedEvent.class::isInstance);

        // 消息表必须是标准 ✨分身 卡片（bot_id = gbot_a, meta.kind = orca_twin, reply_seq = 2）
        var messages = conversationMapper.messages("r1", "a", Long.MAX_VALUE, "");
        var card = messages.stream().filter(m -> m.seq() == 3L).findFirst().orElseThrow();
        assertThat(card.senderId()).isEqualTo("bot:gbot_a");
        assertThat(card.author()).isEqualTo("娃哥·分身");
        assertThat(card.replySeq()).isEqualTo(2L);
        JsonNode meta = json.readTree(card.metaJson());
        assertThat(meta.path("kind").asText()).isEqualTo("orca_twin");
        assertThat(meta.path("source").asText()).isEqualTo("chat_ask_ai");
        assertThat(meta.path("state").asText()).isEqualTo("queued");
        assertThat(meta.path("dispatchId").asText()).isEqualTo(res.askId());

        // 幂等重放不重复创建
        AskAiResponse replay = service.ask("a", "r1", 2,
                new AskAiRequest("req_group_0001", null, true, false, "auto", null));
        assertThat(replay.alreadyExists()).isTrue();
        assertThat(replay.askId()).isEqualTo(res.askId());
        assertThat(replay.answerSeq()).isEqualTo(3L);

        // wao-client orca_relay.rs 认领载荷 100% 兼容
        ClaimedDispatchDto claimed = relayService.claim("a", new ClaimRequest("mac_device_a01", true, List.of("bot_a")));
        assertThat(claimed).isNotNull();
        assertThat(claimed.dispatch().id()).isEqualTo(res.askId());
        assertThat(claimed.dispatch().dispatchKind()).isEqualTo(GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION);
        assertThat(claimed.dispatch().seqs()).containsExactly(2L);
        assertThat(claimed.instruction()).isEqualTo(GroupOrcaTwinService.DEFAULT_CHAT_ASK_INSTRUCTION);
        assertThat(claimed.messages()).hasSize(1);
        assertThat(claimed.messages().get(0).seq()).isEqualTo(2L);
        assertThat(claimed.messages().get(0).body()).contains("Java 25 虚拟线程");
        assertThat(claimed.groupMention()).isNotNull();
        assertThat(claimed.groupMention().visibility()).isEqualTo(GroupOrcaTwinService.VISIBILITY_GROUP_PUBLIC);
        assertThat(claimed.groupMention().statusMessageSeq()).isEqualTo(3L);
        assertThat(claimed.groupMention().guardrail()).isEqualTo(GroupOrcaTwinService.GROUP_PRIVACY_GUARDRAIL);

        // 分身回写答案 → 原地更新 ✨分身 卡片并触发一次 APNs
        publishedEvents.clear();
        groupOrcaTwinService.submitReply("a", claimed.dispatch().id(), claimed.leaseToken(),
                new GroupMentionReplyRequest("mac_device_a01", claimed.leaseToken(), true, "## 结论\n虚拟线程取消了 synchronized pin 阻塞。", null, null, "chat_gm_1", null, null));

        assertThat(publishedEvents.stream().filter(IPhonePushService.Message.class::isInstance).count()).isEqualTo(1L);
        var updated = conversationMapper.messages("r1", "b", Long.MAX_VALUE, "").stream()
                .filter(m -> m.seq() == 3L).findFirst().orElseThrow();
        assertThat(updated.body()).contains("虚拟线程取消了 synchronized pin 阻塞");
        assertThat(json.readTree(updated.metaJson()).path("state").asText()).isEqualTo("succeeded");
    }

    @Test
    void directChatAskSupportsPersonalOnlineNodeBotWithoutRoomBindingAndPreservesCustomPrompt() throws Exception {
        // 成员 a 未在私聊 dm1 绑定 im_bot，但本人电脑端 WAO 在线并挂载了个人分身
        registerOnlineNode("a", "mac_device_a01", "娃哥的 Mac", "bot_personal_a", "娃哥个人分身");

        AskAiResponse res = service.ask("a", "dm1", 1,
                new AskAiRequest("req_dm_0001", "请用三句话总结这篇论文的核心方法", true, false, "antigravity:gemini-4-neon", null));

        verifyNoInteractions(assistant);
        assertThat(res.answerSeq()).isEqualTo(2L);
        assertThat(res.status()).isEqualTo("queued");
        assertThat(res.ask().modelLabel()).isEqualTo("娃哥个人分身");

        ClaimedDispatchDto claimed = relayService.claim("a", new ClaimRequest("mac_device_a01", true, List.of("bot_personal_a")));
        assertThat(claimed).isNotNull();
        assertThat(claimed.direct()).isTrue();
        assertThat(claimed.instruction()).isEqualTo("请用三句话总结这篇论文的核心方法");
        assertThat(claimed.groupMention().visibility()).isEqualTo(GroupOrcaTwinService.VISIBILITY_DIRECT_SHARED);
        assertThat(claimed.groupMention().guardrail()).isEqualTo(GroupOrcaTwinService.DIRECT_PRIVACY_GUARDRAIL);

        // 取消后可经标准 group_mention 重试链路重新入队（即便没有 im_bot 行）
        groupOrcaTwinService.cancelGroupDispatch("a", "dm1", claimed.dispatch().id());
        var retried = groupOrcaTwinService.retryGroupDispatch("a", "dm1", claimed.dispatch().id());
        assertThat(retried.status()).isEqualTo("queued");
    }

    @Test
    void prioritizesRequesterOwnOnlineTwinThenAuthorizedRoomOnlineTwin() throws Exception {
        // 房间内同时存在 b 的公开在线分身与 a 的在线分身：a 触发时优先用 a 本人分身
        registerOnlineNode("a", "mac_device_a01", "娃哥的 Mac", "bot_a", "娃哥·分身");
        registerOnlineNode("b", "mac_device_b01", "娃弟的 Mac", "bot_b", "娃弟·分身");
        bindRoomTwin("gbot_b", "r1", "娃弟·分身", "b", "bot_b", "mac_device_b01", "all_members", false);
        bindRoomTwin("gbot_a", "r1", "娃哥·分身", "a", "bot_a", "mac_device_a01", "owner_only", false);

        AskAiResponse byA = service.ask("a", "r1", 2, new AskAiRequest("req_prio_a01", null, true, false));
        assertThat(byA.ask().modelLabel()).isEqualTo("娃哥·分身");
        var dispatchA = relayMapper.findGroupMentionByIdAndRoom(byA.askId(), "r1");
        assertThat(dispatchA.memberId()).isEqualTo("a");
        assertThat(dispatchA.botId()).isEqualTo("bot_a");

        // 新人 c 本人无在线分身 → 自动回落使用房间内已授权的 b 的在线分身（绝不越权使用 a 的 owner_only 分身）
        AskAiResponse byC = service.ask("c", "r1", 2, new AskAiRequest("req_prio_c01", null, true, false));
        assertThat(byC.ask().modelLabel()).isEqualTo("娃弟·分身");
        var dispatchC = relayMapper.findGroupMentionByIdAndRoom(byC.askId(), "r1");
        assertThat(dispatchC.memberId()).isEqualTo("b");
        assertThat(dispatchC.botId()).isEqualTo("bot_b");
        assertThat(dispatchC.requesterMemberId()).isEqualTo("c");
    }

    @Test
    void throwsClearChineseErrorWhenNoOnlineTwinAvailableAndNeverFallsBackToModelPool() throws Exception {
        // 1. 完全未绑定任何节点
        assertThatThrownBy(() -> service.ask("a", "r1", 2, new AskAiRequest("req_off_0001", null, true, false)))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(GroupOrcaTwinService.NO_ONLINE_TWIN_MESSAGE);

        // 2. 节点离线（心跳超时 > 5 分钟）且他人分身为 owner_only 不可用
        registerNode("a", "mac_device_a01", "娃哥的 Mac", "bot_a", "娃哥·分身", true, LocalDateTime.now().minusMinutes(10));
        registerOnlineNode("b", "mac_device_b01", "娃弟的 Mac", "bot_b", "娃弟·分身");
        bindRoomTwin("gbot_b", "r1", "娃弟·分身", "b", "bot_b", "mac_device_b01", "owner_only", false);

        assertThatThrownBy(() -> service.ask("a", "r1", 2, new AskAiRequest("req_off_0002", null, true, false)))
                .isInstanceOf(BadRequestException.class)
                .hasMessage("当前没有在线数字分身，请保持电脑端 WAO 在线并绑定分身后再使用");
        verifyNoInteractions(assistant);
    }

    @Test
    void legacyFailedWaoAiCardRetryRoutesViaTwinRelayAndControllerExposesErrorMessage() throws Exception {
        // 准备一条历史已失败的 WAO AI 卡片（im_message + im_ai_ask）
        jdbc.update("""
                INSERT INTO im_message(room_id, seq, bot_id, bot_name, nonce, body, reply_seq, created_at)
                VALUES ('r1', 3, 'wao-ai', 'WAO AI', 'ai-legacy-1', 'AI 暂时未能回答：Orca 模型池当前无可用模型', 2, CURRENT_TIMESTAMP)
                """);
        jdbc.update("UPDATE im_room SET last_seq = 3 WHERE id = 'r1'");
        jdbc.update("""
                INSERT INTO im_ai_ask(id, room_id, target_seq, answer_seq, requester_id, client_request_id,
                    web_search, instruction, status, error_message, attempt_count)
                VALUES ('legacy_ask_1', 'r1', 2, 3, 'a', 'req_legacy_1', TRUE, '请给简洁结论', 'failed', 'Orca 模型池当前无可用模型', 1)
                """);

        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("a");
        ConversationController controller = new ConversationController(
                mock(ConversationService.class),
                current,
                mock(AiAssistantService.class),
                mock(ConversationCallService.class),
                mock(ConversationPresence.class));
        ReflectionTestUtils.setField(controller, "chatAskAi", service);
        var mvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        // 无在线分身时重试返回清晰中文提示，严禁出现「Orca 模型池当前无可用模型」
        mvc.perform(post("/api/conversations/r1/ai-asks/legacy_ask_1/retry")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"codex:gpt-6-luna\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value(GroupOrcaTwinService.NO_ONLINE_TWIN_MESSAGE));

        // 节点上线后重试历史失败卡片 → 路由至数字分身中继并保留原自定义 instruction
        registerOnlineNode("a", "mac_device_a01", "娃哥的 Mac", "bot_a", "娃哥·分身");
        mvc.perform(post("/api/conversations/r1/ai-asks/legacy_ask_1/retry")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"codex:gpt-6-luna\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.answerSeq").value(4))
                .andExpect(jsonPath("$.data.status").value("queued"))
                .andExpect(jsonPath("$.data.ask.modelLabel").value("娃哥·分身"));

        ClaimedDispatchDto claimed = relayService.claim("a", new ClaimRequest("mac_device_a01", true, List.of("bot_a")));
        assertThat(claimed).isNotNull();
        assertThat(claimed.dispatch().seqs()).containsExactly(2L);
        assertThat(claimed.instruction()).isEqualTo("请给简洁结论");
        verifyNoInteractions(assistant);
    }

    @Test
    void enforcesVisibilityAclAndLegacyCancelCompatibility() {
        // 新人 c 在 joined_seq=1，无法看到 seq=1
        assertThatThrownBy(() -> service.ask("c", "r1", 1, new AskAiRequest("req_acl_0001", null, true, false)))
                .isInstanceOf(NotFoundException.class);

        // 历史进行中 im_ai_ask 仍允许发起人取消、拒绝非发起人取消
        jdbc.update("""
                INSERT INTO im_message(room_id, seq, bot_id, bot_name, nonce, body, reply_seq, created_at)
                VALUES ('r1', 3, 'wao-ai', 'WAO AI', 'ai-legacy-2', '正在思考…', 2, CURRENT_TIMESTAMP)
                """);
        jdbc.update("UPDATE im_room SET last_seq = 3 WHERE id = 'r1'");
        jdbc.update("""
                INSERT INTO im_ai_ask(id, room_id, target_seq, answer_seq, requester_id, client_request_id,
                    web_search, status, attempt_count)
                VALUES ('legacy_active_1', 'r1', 2, 3, 'a', 'req_legacy_2', TRUE, 'running', 1)
                """);

        assertThatThrownBy(() -> service.cancel("b", "r1", "legacy_active_1"))
                .isInstanceOf(ForbiddenException.class);
        AiAskDto cancelled = service.cancel("a", "r1", "legacy_active_1");
        assertThat(cancelled.status()).isEqualTo("cancelled");
        assertThat(cancelled.canRetry()).isTrue();
    }
}
