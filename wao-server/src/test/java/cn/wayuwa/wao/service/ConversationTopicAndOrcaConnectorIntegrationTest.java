package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.controller.ConversationTopicController;
import cn.wayuwa.wao.controller.MemberOrcaRelayController;
import cn.wayuwa.wao.controller.OrcaConnectorController;
import cn.wayuwa.wao.controller.OrcaConnectorMcpController;
import cn.wayuwa.wao.dto.ConversationTopicDtos.CreateTopicRequest;
import cn.wayuwa.wao.dto.ConversationTopicDtos.SyncTopicOrcaRequest;
import cn.wayuwa.wao.dto.ConversationTopicDtos.TopicDetailDto;
import cn.wayuwa.wao.dto.ConversationTopicDtos.UpdateTopicRequest;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.CreatedConnectorTokenDto;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.UpsertConnectorWebhookRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CompleteRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import cn.wayuwa.wao.service.ConversationService.ReadyRecord;
import cn.wayuwa.wao.service.ConversationService.Send;
import cn.wayuwa.wao.service.ConversationService.Settings;
import cn.wayuwa.wao.service.ConversationService.WaterRecord;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 端到端集成测试：话题 CRUD、私密/共享与 V247 回链隔离、owner_only/mention_only 唤醒边界、
 * 增量游标打包、持久 Orca Chat 绑定、独立 Connector Token 404 硬隔离、MCP 5 工具、防自触发死循环、
 * 幂等/连发熔断、ETag 失效及加密 Webhook 配置。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:topicOrcaConnector;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationTopicAndOrcaConnectorIntegrationTest {

    private static final byte[] SAMPLE_PNG = new byte[]{(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4};

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationService conversationService;
    @Autowired private ConversationTopicService topicService;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private OrcaConnectorTokenService connectorTokenService;
    @Autowired private OrcaConnectorTools connectorTools;
    @Autowired private ObjectMapper json;

    private AtomicReference<String> actor;
    private MockMvc mvc;

    @BeforeEach
    void setupSchema() {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE kb (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), icon VARCHAR(64), color VARCHAR(16), project_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, notes BOOLEAN DEFAULT FALSE, description VARCHAR(256), group_id VARCHAR(32), perm VARCHAR(64), ord INT DEFAULT 0, directory_json TEXT, owner_id VARCHAR(32), deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32))");
        jdbc.execute("CREATE TABLE doc (id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32), folder_id VARCHAR(32), title VARCHAR(256), author_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, system_generated BOOLEAN DEFAULT FALSE, auto_polish_disabled BOOLEAN DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32), cascade_del BOOLEAN DEFAULT FALSE, archived_at TIMESTAMP NULL, archived_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, rev INT DEFAULT 1, ord INT DEFAULT 0)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32))");
        jdbc.execute("""
                CREATE TABLE im_room (
                    id VARCHAR(32) PRIMARY KEY, room_kind VARCHAR(16) NOT NULL DEFAULT 'group',
                    direct_key VARCHAR(64) UNIQUE, title VARCHAR(80) NOT NULL,
                    owner_id VARCHAR(32) NOT NULL, last_seq BIGINT NOT NULL DEFAULT 0, updated_at TIMESTAMP NOT NULL,
                    dissolved BOOLEAN NOT NULL DEFAULT FALSE, description VARCHAR(256) DEFAULT '',
                    avatar_text VARCHAR(12) DEFAULT '', avatar_color VARCHAR(7) DEFAULT '#4358d6',
                    avatar_outline BOOLEAN NOT NULL DEFAULT FALSE, avatar_version BIGINT NOT NULL DEFAULT 0,
                    announcement TEXT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_topic_meta (
                    room_id VARCHAR(32) PRIMARY KEY, parent_room_id VARCHAR(32) NULL,
                    parent_room_title VARCHAR(80) NOT NULL DEFAULT '', source_seqs_json TEXT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'open', visibility VARCHAR(16) NOT NULL DEFAULT 'private',
                    created_by VARCHAR(32) NOT NULL, orca_owner_member_id VARCHAR(32) NULL,
                    orca_bot_id VARCHAR(128) NULL, orca_bot_name VARCHAR(80) NULL,
                    orca_node_id VARCHAR(64) NULL, orca_chat_id VARCHAR(128) NULL,
                    orca_auto_dispatch BOOLEAN NOT NULL DEFAULT TRUE,
                    orca_trigger_policy VARCHAR(24) NOT NULL DEFAULT 'owner_only',
                    last_dispatched_seq BIGINT NOT NULL DEFAULT 0,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    resolved_at TIMESTAMP NULL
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
                    PRIMARY KEY (room_id, member_id)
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
                    PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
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
                    UNIQUE (room_id, requester_id, client_request_id), UNIQUE (room_id, answer_seq)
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
                    UNIQUE (member_id, client_request_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE orca_connector_token (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(80) NOT NULL, token_prefix VARCHAR(24) NOT NULL,
                    token_hash VARCHAR(64) NOT NULL UNIQUE, scopes_json TEXT NOT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    last_used_at TIMESTAMP NULL, last_verified_at TIMESTAMP NULL,
                    revoked_at TIMESTAMP NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE orca_connector_webhook (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    bot_id VARCHAR(128) NOT NULL, bot_name VARCHAR(80) NOT NULL,
                    url_cipher VARBINARY(2048) NOT NULL, url_nonce BINARY(12) NOT NULL,
                    url_hint VARCHAR(32) NOT NULL DEFAULT '', enabled BOOLEAN NOT NULL DEFAULT TRUE,
                    last_delivered_at TIMESTAMP NULL, last_error VARCHAR(240) NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE (member_id, bot_id)
                )
                """);

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('wd','娃弟','弟','#2c8a5b','管理员'),('wg','娃哥','哥','#4358d6','管理员')");
        jdbc.update("INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r1','direct','wd:wg','','wd',2,CURRENT_TIMESTAMP),('g1','group',NULL,'研发群','wd',1,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('r1','wd',0,2),('r1','wg',0,2),('g1','wd',0,1),('g1','wg',0,1)");
        jdbc.update("""
                INSERT INTO im_message(room_id,seq,sender_id,nonce,body,file_name,media_type,created_at,revision,recalled) VALUES
                ('r1',1,'wg','n1','排查线上性能抖动',NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),
                ('r1',2,'wd','n2','附上截图，麻烦 Orca 查下','shot.png','image/png',CURRENT_TIMESTAMP,0,FALSE),
                ('g1',1,'wd','gn1','群里普通消息',NULL,NULL,CURRENT_TIMESTAMP,0,FALSE)
                """);
        jdbc.update("INSERT INTO im_attachment(room_id,seq,payload) VALUES ('r1',2,?)", new Object[]{SAMPLE_PNG});

        actor = new AtomicReference<>("wd");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        ConversationPresence presence = mock(ConversationPresence.class);
        when(presence.refresh(any(), any(List.class), any(Boolean.class))).thenReturn(Map.of());
        mvc = MockMvcBuilders.standaloneSetup(
                        new ConversationController(conversationService, current, null, null, presence),
                        new ConversationTopicController(topicService, current),
                        new MemberOrcaRelayController(relayService, null, conversationService, current),
                        new OrcaConnectorController(connectorTokenService, topicService, conversationService, current),
                        new OrcaConnectorMcpController(connectorTokenService, connectorTools, json))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void sharedAndPrivateTopicsRespectVisibilityBacklinksAndRoomKindBoundaries() {
        // 1. 默认从私聊开启 -> shared 话题 + 绑定 Orca Bot 自动入队首轮 + 拷贝原附件 + V247 回链
        TopicDetailDto shared = topicService.createTopic("wd", new CreateTopicRequest(
                "nonce_shared_1", "排查性能抖动", "r1", List.of(2L), null,
                "优先定位慢 SQL", "bot_wao", "WAO负责人", null, true, null, true, null));
        assertThat(shared.topic().visibility()).isEqualTo("shared");
        assertThat(shared.topic().status()).isEqualTo("open");
        assertThat(shared.topic().orcaTriggerPolicy()).isEqualTo("owner_only");
        assertThat(shared.anchorSeq()).isEqualTo(1L);
        assertThat(shared.dispatch()).isNotNull();
        assertThat(shared.dispatch().dispatchKind()).isEqualTo("topic_turn");

        // 双方都能在消息列表与「话题」筛选中看到共享话题
        assertThat(conversationService.inbox("wd").rooms())
                .anySatisfy(r -> {
                    assertThat(r.id()).isEqualTo(shared.roomId());
                    assertThat(r.roomKind()).isEqualTo("topic");
                    assertThat(r.topic()).isNotNull();
                    assertThat(r.topic().orcaBotName()).isEqualTo("WAO负责人");
                });
        assertThat(conversationService.inbox("wg").rooms()).anyMatch(r -> r.id().equals(shared.roomId()));
        assertThat(conversationService.filteredRooms("wd", "discussions")).containsExactly(shared.roomId());
        assertThat(conversationService.filteredRooms("wg", "topics")).containsExactly(shared.roomId());

        // 原消息 #2 上双方都能看到 kind=topic 回链胶囊
        assertThat(conversationService.page("wg", "r1", 10, "").conversions())
                .anySatisfy(c -> {
                    assertThat(c.kind()).isEqualTo("topic");
                    assertThat(c.targetId()).isEqualTo(shared.roomId());
                    assertThat(c.targetTitle()).isEqualTo("排查性能抖动");
                    assertThat(c.targetStatus()).isEqualTo("open");
                    assertThat(c.targetRoute()).isEqualTo("/communication?room=" + shared.roomId());
                });

        // 2. 私密话题：仅创建者可见，原消息回链对对方彻底隐藏
        TopicDetailDto priv = topicService.createTopic("wd", new CreateTopicRequest(
                "nonce_private_1", "我的私下调研", "r1", List.of(1L), "private",
                null, "bot_wd", "娃弟", null, true, null, true, null));
        assertThat(priv.topic().visibility()).isEqualTo("private");
        assertThat(conversationService.inbox("wd").rooms()).anyMatch(r -> r.id().equals(priv.roomId()));
        assertThat(conversationService.inbox("wg").rooms()).noneMatch(r -> r.id().equals(priv.roomId()));
        assertThat(conversationService.page("wd", "r1", 10, "").conversions())
                .anyMatch(c -> "topic".equals(c.kind()) && priv.roomId().equals(c.targetId()));
        assertThat(conversationService.page("wg", "r1", 10, "").conversions())
                .noneMatch(c -> priv.roomId().equals(c.targetId()));

        // 3. room_kind 边界防护：私聊专属与群管专属接口拒绝话题，但 bots() 返回空列表兼容旧 iOS
        assertThatThrownBy(() -> conversationService.recordWater("wd", shared.roomId(), new WaterRecord("wd")))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> conversationService.recordReady("wd", shared.roomId(), new ReadyRecord("wd")))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> conversationService.groupInfo("wd", shared.roomId()))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> conversationService.settings("wd", shared.roomId(),
                new Settings(null, null, "非法改名", null, null)))
                .isInstanceOf(BadRequestException.class);
        assertThat(conversationService.bots("wd", shared.roomId())).isEmpty();
    }

    @Test
    void ownerOnlyTriggerPacksIncrementalPeerMessagesAndPersistsOrcaChatId() {
        relayService.heartbeat("wd", new HeartbeatRequest(
                "mac_wd_0001", "娃弟 Mac", "macos", "1.1.10", true, true,
                List.of(new OrcaNodeBotDto("bot_wao", "WAO负责人", "antigravity", false, "WAO", true)),
                null, null));

        TopicDetailDto created = topicService.createTopic("wd", new CreateTopicRequest(
                "nonce_trigger_1", "双向持久对话测试", "r1", List.of(2L), "shared",
                "先看下问题", "bot_wao", "WAO负责人", "mac_wd_0001", true, "owner_only", true, null));
        String topicId = created.roomId();

        // 首轮认领并回报新建的持久化 orcaChatId
        ClaimedDispatchDto turn1 = relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao")));
        assertThat(turn1).isNotNull();
        assertThat(turn1.dispatch().dispatchKind()).isEqualTo("topic_turn");
        assertThat(turn1.dispatch().targetChatId()).isNull();
        assertThat(turn1.topic()).isNotNull();
        assertThat(turn1.topic().topicId()).isEqualTo(topicId);

        String persistentChatId = "640f5d34-70da-42ad-9ddb-f0c4e1d61911";
        relayService.complete("wd", turn1.dispatch().id(),
                new CompleteRequest("mac_wd_0001", turn1.leaseToken(), true, null, null, persistentChatId));
        assertThat(topicService.getTopic("wd", topicId).orcaChatId()).isEqualTo(persistentChatId);

        // 非属主 wg 发言：默认 owner_only 绝不直接唤醒 wd 的本机 Orca
        long peerSeq = conversationService.send("wg", topicId, new Send("wg_msg_0001", "我觉得按钮换柔和蓝色", null), (ConversationService.Upload) null);
        assertThat(peerSeq).isEqualTo(2L);
        assertThat(relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao")))).isNull();
        assertThatThrownBy(() -> topicService.syncToOrca("wg", topicId, new SyncTopicOrcaRequest(null, null)))
                .isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> topicService.updateTopic("wg", topicId,
                new UpdateTopicRequest(null, null, null, null, null, null, "all_participants", null)))
                .isInstanceOf(ForbiddenException.class);

        // 属主 wd 发言确认：自动打包 (last_dispatched_seq=1, 3] 即 [2, 3]（含 wg 的补充）直投原 persistentChatId！
        long ownerSeq = conversationService.send("wd", topicId, new Send("wd_msg_0002", "按娃哥意见改一下", null), (ConversationService.Upload) null);
        assertThat(ownerSeq).isEqualTo(3L);
        ClaimedDispatchDto turn2 = relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao")));
        assertThat(turn2).isNotNull();
        assertThat(turn2.dispatch().targetChatId()).isEqualTo(persistentChatId);
        assertThat(turn2.dispatch().seqs()).containsExactly(2L, 3L);
        assertThat(turn2.messages()).extracting(m -> m.author() + ":" + m.body())
                .containsExactly("娃哥:我觉得按钮换柔和蓝色", "娃弟:按娃哥意见改一下");
        relayService.complete("wd", turn2.dispatch().id(),
                new CompleteRequest("mac_wd_0001", turn2.leaseToken(), true, null, null, persistentChatId));

        // 切换到 mention_only：不 @Bot 不触发，@WAO负责人 触发
        topicService.updateTopic("wd", topicId,
                new UpdateTopicRequest(null, null, null, null, null, null, "mention_only", null));
        conversationService.send("wg", topicId, new Send("wg_msg_0003", "顺便记一下背景", null), (ConversationService.Upload) null);
        assertThat(relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao")))).isNull();
        conversationService.send("wg", topicId, new Send("wg_msg_0004", "@WAO负责人 请看下上面背景", null), (ConversationService.Upload) null);
        ClaimedDispatchDto turn3 = relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao")));
        assertThat(turn3).isNotNull();
        assertThat(turn3.dispatch().seqs()).containsExactly(4L, 5L);
    }

    @Test
    void connectorMcpEnforcesHardIsolationRepliesWithoutLoopDeduplicatesAndInvalidatesEtag() throws Exception {
        TopicDetailDto wdTopic = topicService.createTopic("wd", new CreateTopicRequest(
                "nonce_mcp_wd1", "连接器联调话题", "r1", List.of(2L), "shared",
                "查一下截图报错", "bot_wao", "WAO负责人", null, true, "owner_only", true, null));
        TopicDetailDto wgTopic = topicService.createTopic("wg", new CreateTopicRequest(
                "nonce_mcp_wg1", "娃哥自己的话题", null, null, "private",
                "娃哥私密问题", "bot_wg", "娃哥Bot", null, false, "owner_only", false, null));
        String topicId = wdTopic.roomId();

        // 签发独立 Connector 令牌（明文仅创建时返回，列表不泄漏）
        CreatedConnectorTokenDto createdToken = connectorTokenService.createToken("wd", "Mac Orca");
        String secret = createdToken.secret();
        assertThat(secret).startsWith("wao_orca_");
        mvc.perform(get("/api/orca/connector/tokens"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].name").value("Mac Orca"))
                .andExpect(jsonPath("$.data[0].secret").doesNotExist());

        // 未授权 / 伪造令牌 -> 401
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer wao_workspace_fake")
                        .content("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}"))
                .andExpect(status().isUnauthorized());

        // tools/list 返回 5 个核心工具
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.tools.length()").value(5));

        // 硬隔离：访问普通私聊 r1、普通群聊 g1 或他人话题 wgTopic 一律拒绝 / 404！
        for (String forbiddenId : List.of("r1", "g1", wgTopic.roomId())) {
            String readBody = json.writeValueAsString(Map.of(
                    "jsonrpc", "2.0", "id", 2, "method", "tools/call",
                    "params", Map.of("name", "wao_read_topic", "arguments", Map.of("topic_id", forbiddenId))));
            mvc.perform(post("/api/mcp/orca-connector")
                            .contentType(MediaType.APPLICATION_JSON)
                            .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                            .content(readBody))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.result.isError").value(true));

            mvc.perform(get("/api/orca-connector/topics/" + forbiddenId + "/files/1")
                            .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret))
                    .andExpect(status().isNotFound());
        }

        // wao_list_topics & wao_read_topic & wao_get_attachment + 二进制下载
        String listBody = json.writeValueAsString(Map.of(
                "jsonrpc", "2.0", "id", 3, "method", "tools/call",
                "params", Map.of("name", "wao_list_topics", "arguments", Map.of("status", "open"))));
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content(listBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.isError").value(false))
                .andExpect(jsonPath("$.result.structuredContent.data.topics[0].topicId").value(topicId));

        String attBody = json.writeValueAsString(Map.of(
                "jsonrpc", "2.0", "id", 4, "method", "tools/call",
                "params", Map.of("name", "wao_get_attachment", "arguments", Map.of("topic_id", topicId, "seq", 1))));
        String attResp = mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content(attBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.isError").value(false))
                .andReturn().getResponse().getContentAsString();
        String downloadPath = json.readTree(attResp).at("/result/structuredContent/data/downloadPath").asText();
        assertThat(downloadPath).isEqualTo("/api/orca-connector/topics/" + topicId + "/files/1");
        mvc.perform(get(downloadPath).header(HttpHeaders.AUTHORIZATION, "Bearer " + secret))
                .andExpect(status().isOk())
                .andExpect(content().bytes(SAMPLE_PNG));

        // 记录回帖前的 inbox ETag 与 dispatch 数量
        String etagBefore = mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        int dispatchesBefore = relayService.listDispatches("wd", topicId, 20).size();

        // wao_reply_topic 回帖 + 状态切为 needs_user + 幂等去重 + 绝不自触发新 dispatch！
        String replyBody = json.writeValueAsString(Map.of(
                "jsonrpc", "2.0", "id", 5, "method", "tools/call",
                "params", Map.of("name", "wao_reply_topic", "arguments", Map.of(
                        "topic_id", topicId,
                        "body", "已定位慢 SQL，请确认是否直接加组合索引。",
                        "status", "needs_user",
                        "idempotency_key", "reply-turn-1"))));
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content(replyBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.isError").value(false))
                .andExpect(jsonPath("$.result.structuredContent.data.seq").value(2))
                .andExpect(jsonPath("$.result.structuredContent.data.status").value("needs_user"))
                .andExpect(jsonPath("$.result.structuredContent.data.deduplicated").value(false));

        // 幂等重放返回相同 seq 且不重复写库
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content(replyBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.structuredContent.data.seq").value(2))
                .andExpect(jsonPath("$.result.structuredContent.data.deduplicated").value(true));

        // 防自触发断言：dispatch 数量严格不变！
        assertThat(relayService.listDispatches("wd", topicId, 20)).hasSize(dispatchesBefore);
        // ETag 已失效（带旧 ETag 请求必须返回 200 而非 304）
        mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, etagBefore))
                .andExpect(status().isOk());
        // 消息流展示为 bot 身份
        var page = conversationService.page("wg", topicId, 10, "");
        assertThat(page.messages()).anySatisfy(m -> {
            assertThat(m.seq()).isEqualTo(2L);
            assertThat(m.senderId()).startsWith("bot:orca_");
            assertThat(m.author()).isEqualTo("WAO负责人");
        });

        // 连续 Bot 回复熔断：再发 4 条（总连续 5 条）成功，第 6 条无人工介入被拦截
        for (int i = 2; i <= 5; i++) {
            String nextReply = json.writeValueAsString(Map.of(
                    "jsonrpc", "2.0", "id", 10 + i, "method", "tools/call",
                    "params", Map.of("name", "wao_reply_topic", "arguments", Map.of(
                            "topic_id", topicId, "body", "补充进展 #" + i, "idempotency_key", "k-" + i))));
            mvc.perform(post("/api/mcp/orca-connector")
                            .contentType(MediaType.APPLICATION_JSON)
                            .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                            .content(nextReply))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.result.isError").value(false));
        }
        String sixthReply = json.writeValueAsString(Map.of(
                "jsonrpc", "2.0", "id", 16, "method", "tools/call",
                "params", Map.of("name", "wao_reply_topic", "arguments", Map.of(
                        "topic_id", topicId, "body", "第 6 条循环刷屏", "idempotency_key", "k-6"))));
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content(sixthReply))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.isError").value(true));

        // wao_set_topic_status 设为 resolved -> 归入「已完成」；人类再发消息自动重开为 open
        String resolveBody = json.writeValueAsString(Map.of(
                "jsonrpc", "2.0", "id", 20, "method", "tools/call",
                "params", Map.of("name", "wao_set_topic_status", "arguments", Map.of(
                        "topic_id", topicId, "status", "resolved"))));
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content(resolveBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.isError").value(false));
        assertThat(conversationService.inbox("wd").rooms())
                .anySatisfy(r -> {
                    assertThat(r.id()).isEqualTo(topicId);
                    assertThat(r.completed()).isTrue();
                    assertThat(r.topic().status()).isEqualTo("resolved");
                });
        conversationService.send("wd", topicId, new Send("reopen_0001", "还有一个小尾巴帮再查下", null), (ConversationService.Upload) null);
        assertThat(topicService.getTopic("wd", topicId).status()).isEqualTo("open");

        // 加密 Webhook CRUD：落库密文、列表脱敏、不暴露明文 URL
        String secretWebhookUrl = "https://hooks.orca.example/orcawh_secret_demo_998877";
        mvc.perform(put("/api/orca/connector/webhooks/bot_wao")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new UpsertConnectorWebhookRequest("WAO负责人", secretWebhookUrl, true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.botId").value("bot_wao"))
                .andExpect(jsonPath("$.data.urlHint").value("hooks.orca.example/.../998877"));
        String webhooksJson = mvc.perform(get("/api/orca/connector/webhooks"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(webhooksJson).doesNotContain("orcawh_secret_demo_998877");
        assertThat(connectorTokenService.decryptEnabledWebhookUrl("wd", "bot_wao")).isEqualTo(secretWebhookUrl);
        mvc.perform(delete("/api/orca/connector/webhooks/bot_wao")).andExpect(status().isOk());

        // 吊销 Connector 令牌立即返回 401
        mvc.perform(delete("/api/orca/connector/tokens/" + createdToken.token().id()))
                .andExpect(status().isOk());
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .content("{\"jsonrpc\":\"2.0\",\"id\":99,\"method\":\"tools/list\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void topicMentionAutoBindsSwitchesEnforcesPoliciesAndPreservesRoomKindAndIsolation() throws Exception {
        // 注册 wd 的两个 Bot 与 wg 的独立 Bot（含多节点聚合去重）
        relayService.heartbeat("wd", new HeartbeatRequest(
                "mac_wd_0001", "娃弟 Mac", "macos", "1.1.10", true, true,
                List.of(
                        new OrcaNodeBotDto("bot_wao", "WAO负责人", "antigravity", false, "WAO 全栈", true),
                        new OrcaNodeBotDto("bot_wd", "娃弟", "codex", false, "个人助理", true),
                        new OrcaNodeBotDto("bot_paused", "暂停Bot", "codex", true, "已暂停", false)),
                null, null));
        relayService.heartbeat("wg", new HeartbeatRequest(
                "win_wg_0001", "娃哥 Win", "windows", "1.1.10", true, true,
                List.of(new OrcaNodeBotDto("bot_wg", "娃哥Bot", "claude", false, "设计", true)),
                null, null));

        // 1. GET /api/orca/bots 严格按登录成员隔离返回可用 Bot 目录
        actor.set("wd");
        mvc.perform(get("/api/orca/bots"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(3))
                .andExpect(jsonPath("$.data[0].botId").value("bot_wao"))
                .andExpect(jsonPath("$.data[0].botName").value("WAO负责人"))
                .andExpect(jsonPath("$.data[0].nodeId").value("mac_wd_0001"))
                .andExpect(jsonPath("$.data[0].onlineState").value("online"));
        actor.set("wg");
        mvc.perform(get("/api/orca/bots"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].botId").value("bot_wg"));
        actor.set("wd");

        // 2. 创建未绑定 Orca 的共享话题，并验证 GET /api/conversations 完整保留 roomKind='topic' 与 topic
        TopicDetailDto unbound = topicService.createTopic("wd", new CreateTopicRequest(
                "nonce_unbound_1", "我的Orca邮件：wadi@wayuwa.cn", "r1", List.of(1L), "shared",
                null, null, null, null, false, null, true, null));
        String topicId = unbound.roomId();
        assertThat(unbound.topic().orcaBotId()).isNull();
        assertThat(unbound.topic().orcaBotName()).isNull();
        assertThat(unbound.dispatch()).isNull();

        mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.rooms[?(@.id=='" + topicId + "')].roomKind").value(org.hamcrest.Matchers.contains("topic")))
                .andExpect(jsonPath("$.data.rooms[?(@.id=='" + topicId + "')].topic.roomId").value(org.hamcrest.Matchers.contains(topicId)));

        // 未绑定前：MCP wao_list_topics 查不到该话题
        String wdSecret = connectorTokenService.createToken("wd", "Mac Orca").secret();
        String listOpenReq = json.writeValueAsString(Map.of(
                "jsonrpc", "2.0", "id", 101, "method", "tools/call",
                "params", Map.of("name", "wao_list_topics", "arguments", Map.of("status", "open"))));
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + wdSecret)
                        .content(listOpenReq))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.structuredContent.data.topics.length()").value(0));

        // 非属主 wg 在未绑定话题中 @WAO负责人（仅 wd 拥有）：严禁绑定 wd 的节点！
        conversationService.send("wg", topicId,
                new Send("wg_try_bind_1", "@WAO负责人 帮我看一下", null), (ConversationService.Upload) null);
        assertThat(topicService.getTopic("wd", topicId).orcaBotId()).isNull();
        assertThat(relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao", "bot_wd")))).isNull();

        // 邮箱字符串中的 @ 不应误触发
        assertThat(ConversationTopicService.findMentionPosition("我的邮件是 wadi@wayuwa.cn", "wayuwa")).isEqualTo(-1);

        // 记录自动绑定前的 inbox ETag
        String etagBeforeBind = mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);

        // 3. wd 在未绑定话题中发送 @WAO负责人：自动绑定 + 覆盖话题已有上下文 [1, 2, 3] 入队 + MCP 立即可见 + ETag 失效
        long bindSeq = conversationService.send("wd", topicId,
                new Send("wd_auto_bind_1", "@WAO负责人 请排查下这个问题", null), (ConversationService.Upload) null);
        assertThat(bindSeq).isEqualTo(3L);
        var boundMeta = topicService.getTopic("wd", topicId);
        assertThat(boundMeta.orcaOwnerMemberId()).isEqualTo("wd");
        assertThat(boundMeta.orcaBotId()).isEqualTo("bot_wao");
        assertThat(boundMeta.orcaBotName()).isEqualTo("WAO负责人");
        assertThat(boundMeta.orcaNodeId()).isEqualTo("mac_wd_0001");
        assertThat(boundMeta.orcaAutoDispatch()).isTrue();
        assertThat(boundMeta.orcaTriggerPolicy()).isEqualTo("owner_only");
        assertThat(boundMeta.lastDispatchedSeq()).isEqualTo(3L);

        // ETag 立即失效且 GET /api/conversations 返回更新后的 topic 绑定
        mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, etagBeforeBind))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.rooms[?(@.id=='" + topicId + "')].topic.orcaBotName")
                        .value(org.hamcrest.Matchers.contains("WAO负责人")));

        // MCP wao_list_topics 立即可见
        mvc.perform(post("/api/mcp/orca-connector")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + wdSecret)
                        .content(listOpenReq))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.structuredContent.data.topics[0].topicId").value(topicId))
                .andExpect(jsonPath("$.result.structuredContent.data.topics[0].botName").value("WAO负责人"));

        // 派发队列覆盖全量上下文 [1, 2, 3]，并模拟完成绑定 orca_chat_id
        ClaimedDispatchDto firstTurn = relayService.claim("wd",
                new ClaimRequest("mac_wd_0001", true, List.of("bot_wao", "bot_wd")));
        assertThat(firstTurn).isNotNull();
        assertThat(firstTurn.dispatch().botId()).isEqualTo("bot_wao");
        assertThat(firstTurn.dispatch().seqs()).containsExactly(1L, 2L, 3L);
        relayService.complete("wd", firstTurn.dispatch().id(),
                new CompleteRequest("mac_wd_0001", firstTurn.leaseToken(), true, null, null, "chat_old_wao_001"));
        assertThat(topicService.getTopic("wd", topicId).orcaChatId()).isEqualTo("chat_old_wao_001");

        // 4. 已绑定话题（owner_only）：非属主 wg 即使 @WAO负责人 或 @娃哥Bot，都不得触发或劫持绑定
        conversationService.send("wg", topicId,
                new Send("wg_owner_only_1", "@WAO负责人 @娃哥Bot 我也催一下", null), (ConversationService.Upload) null);
        assertThat(relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao", "bot_wd")))).isNull();
        assertThat(relayService.claim("wg", new ClaimRequest("win_wg_0001", true, List.of("bot_wg")))).isNull();
        assertThat(topicService.getTopic("wd", topicId).orcaBotId()).isEqualTo("bot_wao");

        // 5. 属主 wd 明确 @娃弟（本人名下另一个已注册 Bot）：切换绑定、清空旧 orca_chat_id 并入队全量上下文
        long switchSeq = conversationService.send("wd", topicId,
                new Send("wd_switch_bot_1", "@娃弟 改由你接手跟进", null), (ConversationService.Upload) null);
        assertThat(switchSeq).isEqualTo(5L);
        var switchedMeta = topicService.getTopic("wd", topicId);
        assertThat(switchedMeta.orcaBotId()).isEqualTo("bot_wd");
        assertThat(switchedMeta.orcaBotName()).isEqualTo("娃弟");
        assertThat(switchedMeta.orcaChatId()).isNull();

        ClaimedDispatchDto switchedTurn = relayService.claim("wd",
                new ClaimRequest("mac_wd_0001", true, List.of("bot_wao", "bot_wd")));
        assertThat(switchedTurn).isNotNull();
        assertThat(switchedTurn.dispatch().botId()).isEqualTo("bot_wd");
        assertThat(switchedTurn.dispatch().targetChatId()).isNull();
        assertThat(switchedTurn.dispatch().seqs()).containsExactly(1L, 2L, 3L, 4L, 5L);
        relayService.complete("wd", switchedTurn.dispatch().id(),
                new CompleteRequest("mac_wd_0001", switchedTurn.leaseToken(), true, null, null, "chat_new_wd_002"));

        // 6. 防循环硬边界：bot: 发送者严禁触发或切换任何 Bot
        topicService.onHumanMessageSent("bot:orca_fake", topicId, 99L, "@WAO负责人 自触发测试", "bot_wao", "WAO负责人");
        assertThat(topicService.getTopic("wd", topicId).orcaBotId()).isEqualTo("bot_wd");
        assertThat(relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao", "bot_wd")))).isNull();

        // 7. 普通私聊 r1 与普通群聊 g1 发 @WAO负责人 100% 隔离，绝不自动绑定且绝不入队
        conversationService.send("wd", "r1",
                new Send("dm_iso_0001", "@WAO负责人 私聊里不该唤醒", null), (ConversationService.Upload) null);
        conversationService.send("wd", "g1",
                new Send("grp_iso_0001", "@WAO负责人 群聊里不该唤醒", null), (ConversationService.Upload) null);
        assertThat(relayService.claim("wd", new ClaimRequest("mac_wd_0001", true, List.of("bot_wao", "bot_wd")))).isNull();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_topic_meta WHERE room_id=?", Integer.class, "r1")).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_topic_meta WHERE room_id=?", Integer.class, "g1")).isZero();

        // 8. 非属主 wg 在自己的未绑定话题里 @娃哥Bot，只绑定 wg 自己的节点
        TopicDetailDto wgUnbound = topicService.createTopic("wg", new CreateTopicRequest(
                "nonce_wg_unbound", "娃哥讨论", "r1", List.of(1L), "shared",
                null, null, null, null, false, null, true, null));
        conversationService.send("wg", wgUnbound.roomId(),
                new Send("wg_bind_own_1", "@娃哥Bot 帮我出个草图", null), (ConversationService.Upload) null);
        assertThat(topicService.getTopic("wg", wgUnbound.roomId()).orcaOwnerMemberId()).isEqualTo("wg");
        assertThat(topicService.getTopic("wg", wgUnbound.roomId()).orcaBotId()).isEqualTo("bot_wg");
        ClaimedDispatchDto wgTurn = relayService.claim("wg", new ClaimRequest("win_wg_0001", true, List.of("bot_wg")));
        assertThat(wgTurn).isNotNull();
        assertThat(wgTurn.dispatch().roomId()).isEqualTo(wgUnbound.roomId());
    }
}
