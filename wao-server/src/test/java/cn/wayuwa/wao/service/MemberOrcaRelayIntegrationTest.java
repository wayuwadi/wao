package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.controller.MemberOrcaRelayController;
import cn.wayuwa.wao.dto.MessageConversionDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CompleteRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateRelayTokenRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ReceiptRequest;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationListener;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** 验证属主个人 Orca 接力队列：跨成员隔离、幂等、并发原子抢占、租约过期不重放、取消与 409、撤回拦截及共享气泡零泄漏。 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:orcarelay;DB_CLOSE_DELAY=-1;MODE=MySQL")
class MemberOrcaRelayIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private OrcaRelayTokenService relayTokenService;
    @Autowired private ConversationService conversationService;
    @Autowired private ConversationConversionService conversionService;
    @Autowired private ConfigurableApplicationContext appContext;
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
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL)");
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
                    group_bot_id VARCHAR(32) NULL,
                    requester_member_id VARCHAR(32) NULL,
                    status_message_seq BIGINT NULL,
                    reply_card_meta_json TEXT NULL,
                    UNIQUE (member_id, client_request_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE orca_relay_token (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(80) NOT NULL, token_prefix VARCHAR(24) NOT NULL,
                    token_hash VARCHAR(64) NOT NULL UNIQUE, scopes_json TEXT NOT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    last_used_at TIMESTAMP NULL, revoked_at TIMESTAMP NULL
                )
                """);
        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('a','娃哥','哥','#4358d6','管理员'),('b','娃弟','弟','#2c8a5b','管理员')");
        jdbc.update("INSERT INTO im_room(id,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r1','a:b','私聊','a',4,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('r1','a',0,4),('r1','b',0,4)");
        jdbc.update("""
                INSERT INTO im_message(room_id,seq,sender_id,nonce,body,reply_seq,file_name,media_type,created_at,revision,recalled) VALUES
                ('r1',1,'b','n1','原始引用需求',NULL,'ref.png','image/png',CURRENT_TIMESTAMP,0,FALSE),
                ('r1',2,'a','n2','实现多选打包',1,'shot1.png','image/png',CURRENT_TIMESTAMP,0,FALSE),
                ('r1',3,'b','n3','补充截图二',NULL,NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),
                ('r1',4,'b','n4','无关消息附件',NULL,'outside.png','image/png',CURRENT_TIMESTAMP,0,FALSE)
                """);
        jdbc.update("INSERT INTO im_attachment(room_id,seq,payload) VALUES ('r1',1,X'89504E4701'),('r1',2,X'89504E4702'),('r1',4,X'89504E4704')");
        jdbc.update("INSERT INTO im_message_attachment(room_id,seq,idx,file_name,media_type,payload) VALUES ('r1',2,0,'shot1.png','image/png',X'89504E4702'),('r1',3,1,'shot2.png','image/png',X'89504E4703')");

        actor = new AtomicReference<>("a");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        mvc = MockMvcBuilders.standaloneSetup(
                        new MemberOrcaRelayController(relayService, relayTokenService, conversationService, current))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    private HeartbeatRequest sampleHeartbeat(String deviceId, boolean running) {
        return new HeartbeatRequest(
                deviceId,
                "MacBook Pro",
                "macos",
                "1.1.10",
                true,
                running,
                List.of(new OrcaNodeBotDto("bot_dev_1", "研发负责人", "antigravity", false, "负责开发", true)),
                null,
                null);
    }

    @Test
    void enforcesMemberIsolationAndIdempotencyAndZeroLeak() throws Exception {
        relayService.heartbeat("a", sampleHeartbeat("mac_home_1111", true));
        var req = new CreateDispatchRequest(
                "req_00000001", "mac_home_1111", "bot_dev_1",
                "https://hook.test /Users/a/code 研发负责人", "home", "r1",
                List.of(3L, 2L, 2L), true, List.of("2:0", "3:1"),
                "先查 /Users/a/secret/config.yml 不要泄露");
        var first = relayService.createDispatch("a", req);
        var replay = relayService.createDispatch("a", req);
        assertThat(replay.dispatch().id()).isEqualTo(first.dispatch().id());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isEqualTo(1);
        assertThat(first.dispatch().seqs()).containsExactly(2L, 3L);
        assertThat(first.conversions()).hasSize(2);

        // 跨成员严格隔离；本机所有 Bot 均暂停（availableBotIds=[]）时不得认领
        assertThat(relayService.listNodes("b").nodes()).isEmpty();
        assertThat(relayService.listDispatches("b", "r1", 20)).isEmpty();
        assertThat(relayService.claim("b", new ClaimRequest("mac_other_9999", true, List.of("bot_dev_1")))).isNull();
        assertThat(relayService.claim("a", new ClaimRequest("mac_home_1111", true, List.of()))).isNull();
        assertThatThrownBy(() -> relayService.createDispatch("b",
                new CreateDispatchRequest("req_00000002", "mac_home_1111", "bot_dev_1", "Bot", "home", "r1", List.of(2L), true, null, null)))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> relayService.cancel("b", first.dispatch().id()))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> relayService.complete("b", first.dispatch().id(),
                new CompleteRequest("mac_other_9999", "a".repeat(32), true, null, null)))
                .isInstanceOf(NotFoundException.class);

        // 认领后失败携带私有 errorMessage，但共享气泡严禁泄漏指令/路径/URL/errorMessage
        var claimed = relayService.claim("a", new ClaimRequest("mac_home_1111", true, List.of("bot_dev_1")));
        assertThat(claimed).isNotNull();
        assertThat(claimed.messages()).extracting(m -> m.seq()).containsExactly(2L, 3L);
        assertThat(claimed.messages().get(0).senderId()).isEqualTo("a");
        assertThat(claimed.quotedMessages()).extracting(m -> m.seq()).containsExactly(1L);
        assertThat(claimed.attachments()).hasSize(2);
        relayService.complete("a", first.dispatch().id(),
                new CompleteRequest("mac_home_1111", claimed.leaseToken(), false, "CLI_TIMEOUT", "失败详情 /Users/a/private"));

        List<MessageConversionDto> peerView = conversationService.page("b", "r1", Long.MAX_VALUE, "").conversions();
        assertThat(peerView).hasSize(2).allSatisfy(item -> {
            assertThat(item.mine()).isFalse();
            assertThat(item.targetId()).isNull();
            assertThat(item.status()).isEqualTo("failed");
            assertThat(item.meta()).containsEntry("errorCode", "CLI_TIMEOUT");
            String metaStr = String.valueOf(item.meta());
            assertThat(metaStr).doesNotContain("secret", "/Users/", "https://", "orcawh_", "private");
        });

        // 未登录访问必须 401；b 取消 a 的任务返回 404
        actor.set(null);
        mvc.perform(get("/api/orca/nodes")).andExpect(status().isUnauthorized());
        actor.set("b");
        mvc.perform(post("/api/orca/dispatches/" + first.dispatch().id() + "/cancel"))
                .andExpect(status().isNotFound());
    }

    @Test
    void concurrentClaimAllowsOnlyOneWinnerAndExpiredLeaseDoesNotReplay() throws Exception {
        relayService.heartbeat("a", sampleHeartbeat("mac_home_1111", true));
        relayService.heartbeat("a", sampleHeartbeat("mac_office_2222", true));
        var created = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_conc_0001", null, "bot_dev_1", "研发负责人", "new_chat", "r1",
                List.of(2L), true, null, "并发测试"));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch go = new CountDownLatch(1);
        try {
            Future<ClaimedDispatchDto> f1 = pool.submit(() -> {
                ready.countDown();
                go.await();
                return relayService.claim("a", new ClaimRequest("mac_home_1111", true, List.of("bot_dev_1")));
            });
            Future<ClaimedDispatchDto> f2 = pool.submit(() -> {
                ready.countDown();
                go.await();
                return relayService.claim("a", new ClaimRequest("mac_office_2222", true, List.of("bot_dev_1")));
            });
            ready.await();
            go.countDown();
            List<ClaimedDispatchDto> winners = java.util.stream.Stream.of(f1.get(), f2.get())
                    .filter(Objects::nonNull)
                    .toList();
            assertThat(winners).hasSize(1);
        } finally {
            pool.shutdownNow();
        }

        // 伪造租约凭证必须 409
        assertThatThrownBy(() -> relayService.complete("a", created.dispatch().id(),
                new CompleteRequest("mac_home_1111", "0".repeat(32), true, null, null)))
                .isInstanceOf(ConflictException.class);

        // running 状态取消必须 409 且文案不含「家中 Mac」
        actor.set("a");
        var cancelConflict = mvc.perform(post("/api/orca/dispatches/" + created.dispatch().id() + "/cancel"))
                .andExpect(status().isConflict())
                .andReturn();
        assertThat(cancelConflict.getResponse().getContentAsString()).doesNotContain("家中 Mac");

        // 回拨 lease_until 模拟崩溃，再次 claim 必须转 LEASE_EXPIRED 且不重放，文案不含「家中 Mac」
        jdbc.update("UPDATE member_orca_dispatch SET lease_until = ? WHERE id = ?",
                Timestamp.valueOf(LocalDateTime.now().minusMinutes(5)), created.dispatch().id());
        assertThat(relayService.claim("a", new ClaimRequest("mac_home_1111", true, List.of("bot_dev_1")))).isNull();
        var after = relayService.listDispatches("a", "r1", 10).get(0);
        assertThat(after.status()).isEqualTo("failed");
        assertThat(after.errorCode()).isEqualTo("LEASE_EXPIRED");
        assertThat(after.errorMessage()).isNotBlank().doesNotContain("家中 Mac");
        assertThat(jdbc.queryForObject("SELECT attempts FROM member_orca_dispatch WHERE id = ?",
                Integer.class, created.dispatch().id())).isEqualTo(1);
        assertThat(conversationService.page("b", "r1", Long.MAX_VALUE, "").conversions().get(0).meta())
                .containsEntry("errorCode", "LEASE_EXPIRED");
    }

    @Test
    void handlesCancelRecallExpiryNodeStatesAndRestEndpoints() throws Exception {
        // 节点在线态：online / sleeping_or_stale / offline（含 orcaRunning=false）
        relayService.heartbeat("a", sampleHeartbeat("mac_online_11", true));
        relayService.heartbeat("a", sampleHeartbeat("mac_sleep_222", true));
        relayService.heartbeat("a", sampleHeartbeat("mac_stopped_3", false));
        jdbc.update("UPDATE member_orca_agent_node SET last_seen_at = ? WHERE device_id = 'mac_sleep_222'",
                Timestamp.valueOf(LocalDateTime.now().minusMinutes(2)));
        var nodes = relayService.listNodes("a").nodes();
        assertThat(nodes).filteredOn(n -> "mac_online_11".equals(n.deviceId())).first().extracting("onlineState").isEqualTo("online");
        assertThat(nodes).filteredOn(n -> "mac_sleep_222".equals(n.deviceId())).first().extracting("onlineState").isEqualTo("sleeping_or_stale");
        assertThat(nodes).filteredOn(n -> "mac_stopped_3".equals(n.deviceId())).first().extracting("onlineState").isEqualTo("offline");

        // 排队取消与幂等重复取消
        var toCancel = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_cancel_01", null, "bot_dev_1", "研发负责人", "home", "r1", List.of(2L), false, null, null));
        var cancelled = relayService.cancel("a", toCancel.dispatch().id());
        assertThat(cancelled.status()).isEqualTo("cancelled");
        assertThat(relayService.cancel("a", toCancel.dispatch().id()).status()).isEqualTo("cancelled");
        assertThat(conversationService.page("a", "r1", Long.MAX_VALUE, "").conversions()).isEmpty();

        // 排队期间原消息被撤回 → claim 自动置 MSG_RECALLED
        var recalledJob = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_recall_01", null, "bot_dev_1", "研发负责人", "home", "r1", List.of(3L), false, null, null));
        jdbc.update("UPDATE im_message SET recalled = TRUE WHERE room_id = 'r1' AND seq = 3");
        assertThat(relayService.claim("a", new ClaimRequest("mac_online_11", true, List.of("bot_dev_1")))).isNull();
        assertThat(relayService.listDispatches("a", "r1", 10))
                .filteredOn(d -> recalledJob.dispatch().id().equals(d.id()))
                .first()
                .satisfies(d -> {
                    assertThat(d.status()).isEqualTo("failed");
                    assertThat(d.errorCode()).isEqualTo("MSG_RECALLED");
                });

        // TTL 过期转 expired
        var expiredJob = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_expire_01", null, "bot_dev_1", "研发负责人", "home", "r1", List.of(2L), false, null, null));
        jdbc.update("UPDATE member_orca_dispatch SET expires_at = ? WHERE id = ?",
                Timestamp.valueOf(LocalDateTime.now().minusMinutes(1)), expiredJob.dispatch().id());
        assertThat(relayService.listDispatches("a", "r1", 10))
                .filteredOn(d -> expiredJob.dispatch().id().equals(d.id()))
                .first()
                .extracting("status")
                .isEqualTo("expired");

        // 快照含路径/密钥被拒
        assertThatThrownBy(() -> relayService.heartbeat("a", new HeartbeatRequest(
                "mac_online_11", "Mac", "macos", "1.1.10", true, true, List.of(),
                "{\"path\":\"/Users/a/secret\"}", null)))
                .isInstanceOf(BadRequestException.class);

        // REST 全 7 个端点冒烟
        actor.set("a");
        mvc.perform(put("/api/orca/nodes/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(sampleHeartbeat("mac_rest_1111", true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.pendingDispatchCount").value(0));
        mvc.perform(get("/api/orca/nodes"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.nodes").isArray());
        var posted = mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_rest_0001", "mac_rest_1111", "bot_dev_1", "研发负责人", "home", "r1", List.of(2L), true, null, "rest"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.status").value("queued"))
                .andReturn();
        String dispatchId = json.readTree(posted.getResponse().getContentAsString()).path("data").path("dispatch").path("id").asText();
        mvc.perform(get("/api/orca/dispatches").param("roomId", "r1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value(dispatchId));
        var claimedMvc = mvc.perform(post("/api/orca/dispatches/claim")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ClaimRequest("mac_rest_1111", true, List.of("bot_dev_1")))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.status").value("running"))
                .andReturn();
        String lease = json.readTree(claimedMvc.getResponse().getContentAsString()).path("data").path("leaseToken").asText();
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/complete")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CompleteRequest("mac_rest_1111", lease, true, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("succeeded"));
    }

    @Test
    void scopedRelayBearerTokenRunsFullLifecycleAndRejectsLegacyRevokedAndOutOfScopeAccess() throws Exception {
        // 1. 仅主站会话可签发/列出接力令牌
        actor.set("a");
        var issuedMvc = mvc.perform(post("/api/orca/relay-tokens")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateRelayTokenRequest("Home-Win32G 24h"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.token.name").value("Home-Win32G 24h"))
                .andExpect(jsonPath("$.data.token.scopes[0]").value("relay:node"))
                .andReturn();
        var issuedTree = json.readTree(issuedMvc.getResponse().getContentAsString()).path("data");
        String tokenId = issuedTree.path("token").path("id").asText();
        String relaySecret = issuedTree.path("secret").asText();
        assertThat(relaySecret).startsWith(OrcaRelayTokenService.TOKEN_PREFIX);

        mvc.perform(get("/api/orca/relay-tokens"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value(tokenId))
                .andExpect(jsonPath("$.data[0].secret").doesNotExist());

        // 生成成员 b 的接力令牌、以及伪造的旧连接器令牌（wao_orca_）和工作区令牌（wao_workspace_）
        String otherMemberRelaySecret = relayTokenService.createToken("b", "Other Win").secret();
        String connectorSecret = "wao_orca_" + "Y".repeat(43);
        String workspaceSecret = "wao_workspace_" + "X".repeat(43);

        // 2. 脱离主站会话，仅用合法 relay:node Bearer 跑通 verify -> heartbeat -> claim -> attachment download -> complete
        actor.set(null);

        mvc.perform(get("/api/orca/relay/verify")
                        .header("Authorization", "Bearer " + relaySecret))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ok").value(true))
                .andExpect(jsonPath("$.data.tokenId").value(tokenId))
                .andExpect(jsonPath("$.data.scopes[0]").value("relay:node"));

        // 负向鉴权：无令牌、连接器令牌、工作区令牌、错误令牌全部 401
        mvc.perform(put("/api/orca/nodes/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(sampleHeartbeat("win_home_24h1", true))))
                .andExpect(status().isUnauthorized());
        for (String rejected : List.of(connectorSecret, workspaceSecret, "wao_orca_relay_invalid")) {
            mvc.perform(put("/api/orca/nodes/heartbeat")
                            .header("Authorization", "Bearer " + rejected)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(sampleHeartbeat("win_home_24h1", true))))
                    .andExpect(status().isUnauthorized());
            mvc.perform(get("/api/orca/relay/verify")
                            .header("Authorization", "Bearer " + rejected))
                    .andExpect(status().isUnauthorized());
        }

        // Windows 24h 节点用合法 Relay Bearer 上报心跳
        var winHeartbeat = new HeartbeatRequest(
                "win_home_24h1",
                "Home-Win32G",
                "windows",
                "wao-cli/0.10.0",
                true,
                true,
                List.of(new OrcaNodeBotDto("bot_win_24h", "WAO-研发负责人（24h）", "antigravity", false, "Home-Win32G", true)),
                null,
                null);
        mvc.perform(put("/api/orca/nodes/heartbeat")
                        .header("Authorization", "Bearer " + relaySecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(winHeartbeat)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.pendingDispatchCount").value(0));

        // 成员 a 通过主站会话创建派发（包含主消息 2:0、额外附件 3:1 与引用消息 1:0；排除 3:2；不含消息 4）
        jdbc.update("INSERT INTO im_message_attachment(room_id,seq,idx,file_name,media_type,payload) VALUES ('r1',3,2,'excluded.png','image/png',X'89504E4705')");
        actor.set("a");
        var created = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_win_bearer_1", "win_home_24h1", "bot_win_24h", "WAO-研发负责人（24h）",
                "home", "r1", List.of(2L, 3L), true, List.of("1:0", "2:0", "3:1"), "Windows 接力测试"));
        String dispatchId = created.dispatch().id();

        // 脱离会话：用 Relay Bearer 认领任务
        actor.set(null);
        var claimMvc = mvc.perform(post("/api/orca/dispatches/claim")
                        .header("Authorization", "Bearer " + relaySecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ClaimRequest("win_home_24h1", true, List.of("bot_win_24h")))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.id").value(dispatchId))
                .andExpect(jsonPath("$.data.dispatch.status").value("running"))
                .andReturn();
        String leaseToken = json.readTree(claimMvc.getResponse().getContentAsString()).path("data").path("leaseToken").asText();

        // 合法下载：引用附件 1:0、主附件 2:0、多附件 3:1
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/1")
                        .header("Authorization", "Bearer " + relaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isOk())
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(content().bytes(new byte[] {(byte) 0x89, 0x50, 0x4E, 0x47, 0x01}));
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/2")
                        .header("Authorization", "Bearer " + relaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isOk())
                .andExpect(content().bytes(new byte[] {(byte) 0x89, 0x50, 0x4E, 0x47, 0x02}));
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/3/1")
                        .header("Authorization", "Bearer " + relaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isOk())
                .andExpect(content().bytes(new byte[] {(byte) 0x89, 0x50, 0x4E, 0x47, 0x03}));

        // 安全负向下载校验：
        // a) 缺失或错误 leaseToken -> 403
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/2")
                        .header("Authorization", "Bearer " + relaySecret))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/2")
                        .header("Authorization", "Bearer " + relaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, "0".repeat(32)))
                .andExpect(status().isForbidden());
        // b) 越权读取同会话但不在本次派发中的消息 seq=4 -> 404
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/4")
                        .header("Authorization", "Bearer " + relaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isNotFound());
        // c) 读取同消息但未被勾选在 selectedAttachments 中的附件 3:2 -> 404
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/3/2")
                        .header("Authorization", "Bearer " + relaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isNotFound());
        // d) 跨成员 Bearer 令牌访问 a 的 dispatchId -> 404
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/2")
                        .header("Authorization", "Bearer " + otherMemberRelaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isNotFound());

        // 完成派发后租约失效，再次下载同一附件必须被拒 (403)
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/complete")
                        .header("Authorization", "Bearer " + relaySecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CompleteRequest("win_home_24h1", leaseToken, true, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("succeeded"));

        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/2")
                        .header("Authorization", "Bearer " + relaySecret)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isForbidden());

        // 3. 令牌缺少 relay:node 范围或被吊销后全部立即失效 (401)
        jdbc.update("UPDATE orca_relay_token SET scopes_json = ? WHERE id = ?", "[\"other:scope\"]", tokenId);
        mvc.perform(get("/api/orca/relay/verify")
                        .header("Authorization", "Bearer " + relaySecret))
                .andExpect(status().isUnauthorized());
        jdbc.update("UPDATE orca_relay_token SET scopes_json = ? WHERE id = ?", "[\"relay:node\"]", tokenId);

        actor.set("a");
        mvc.perform(delete("/api/orca/relay-tokens/" + tokenId)).andExpect(status().isOk());
        actor.set(null);
        mvc.perform(put("/api/orca/nodes/heartbeat")
                        .header("Authorization", "Bearer " + relaySecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(winHeartbeat)))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void supportsOwnerOnlyNodeDeletionAndMultiNodeAutoRoutingByBotId() throws Exception {
        // 注册两个跨平台在线节点：Windows 持有 bot_win_24h，macOS 持有 bot_mac_only
        relayService.heartbeat("a", new HeartbeatRequest(
                "win_home_24h1", "Home-Win32G", "windows", "wao-cli/0.10.0", true, true,
                List.of(new OrcaNodeBotDto("bot_win_24h", "WAO-研发负责人（24h）", "antigravity", false, "Windows 24h", true)),
                null, null));
        relayService.heartbeat("a", new HeartbeatRequest(
                "mac_pro_2222", "wagedeMacBook-Pro", "macos", "1.1.12", true, true,
                List.of(new OrcaNodeBotDto("bot_mac_only", "Mac 本机助手", "codex", false, "macOS 本机", true)),
                null, null));

        // 1. 构造 22 条发给 bot_mac_only 的待认领排队任务，再建 1 条 targetNodeId=null 发给 bot_win_24h 的任务
        for (int i = 0; i < 22; i++) {
            relayService.createDispatch("a", new CreateDispatchRequest(
                    "req_mac_pad_" + String.format("%02d", i), null, "bot_mac_only", "Mac 本机助手",
                    "home", "r1", List.of(2L), false, null, null));
        }
        var winDispatch = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_auto_win_1", null, "bot_win_24h", "WAO-研发负责人（24h）",
                "home", "r1", List.of(2L), true, null, "按 Bot 自动路由测试"));
        assertThat(winDispatch.dispatch().targetNodeId()).isNull();

        // Windows 节点按 availableBotIds=[bot_win_24h] 认领：越过前方 22 条其他 Bot 排队，精准认领 bot_win_24h
        var claimedByWin = relayService.claim("a", new ClaimRequest("win_home_24h1", true, List.of("bot_win_24h")));
        assertThat(claimedByWin).isNotNull();
        assertThat(claimedByWin.dispatch().id()).isEqualTo(winDispatch.dispatch().id());
        assertThat(claimedByWin.dispatch().claimedNodeId()).isEqualTo("win_home_24h1");

        // Windows 节点再次认领：不得误领 bot_mac_only 的排队任务
        assertThat(relayService.claim("a", new ClaimRequest("win_home_24h1", true, List.of("bot_win_24h")))).isNull();

        // macOS 节点仅能认领属于自己的 bot_mac_only 任务
        var claimedByMac = relayService.claim("a", new ClaimRequest("mac_pro_2222", true, List.of("bot_mac_only")));
        assertThat(claimedByMac).isNotNull();
        assertThat(claimedByMac.dispatch().botId()).isEqualTo("bot_mac_only");
        assertThat(claimedByMac.dispatch().claimedNodeId()).isEqualTo("mac_pro_2222");

        // 2. 节点删除鉴权与隔离校验
        // 未登录 -> 401
        actor.set(null);
        mvc.perform(delete("/api/orca/nodes/mac_pro_2222")).andExpect(status().isUnauthorized());

        // 跨成员 b 删除 a 的节点 -> 404 且不删除
        actor.set("b");
        mvc.perform(delete("/api/orca/nodes/mac_pro_2222")).andExpect(status().isNotFound());
        assertThat(relayService.listNodes("a").nodes()).hasSize(2);

        // 非法 deviceId -> 404
        actor.set("a");
        mvc.perform(delete("/api/orca/nodes/bad")).andExpect(status().isNotFound());

        // 属主删除本人旧节点 -> 200，节点列表中移除，再次删除 -> 404
        mvc.perform(delete("/api/orca/nodes/mac_pro_2222")).andExpect(status().isOk());
        assertThat(relayService.listNodes("a").nodes())
                .extracting(n -> n.deviceId())
                .containsExactly("win_home_24h1");
        mvc.perform(delete("/api/orca/nodes/mac_pro_2222")).andExpect(status().isNotFound());
    }

    @Test
    void supportsMultiImage25MessagesAndReturnsStructuredErrorCodesOnLimits() throws Exception {
        relayService.heartbeat("a", sampleHeartbeat("win_home_24h1", true));
        // 在 r1 中追加 25 条带 PNG 附件的消息（seq 10..34，共 25 条消息 + 25 张 PNG）
        jdbc.update("UPDATE im_room SET last_seq = 100 WHERE id = 'r1'");
        List<Long> seqs25 = new java.util.ArrayList<>();
        List<String> atts25 = new java.util.ArrayList<>();
        for (int i = 0; i < 25; i++) {
            long seq = 10L + i;
            seqs25.add(seq);
            atts25.add(seq + ":0");
            jdbc.update(
                    "INSERT INTO im_message(room_id,seq,sender_id,nonce,body,file_name,media_type,created_at,revision,recalled) "
                            + "VALUES ('r1',?,'a',?,?,?,'image/png',CURRENT_TIMESTAMP,0,FALSE)",
                    seq, "multi_n_" + seq, "截图消息 " + seq, "shot_" + seq + ".png");
            jdbc.update(
                    "INSERT INTO im_attachment(room_id,seq,payload) VALUES ('r1',?,X'89504E470D0A1A0A')",
                    seq);
        }

        // 1. 25 条消息 + 25 张 PNG 成功入队、认领并可按租约下载第 21~25 张图
        actor.set("a");
        var createdMvc = mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_multi_25_png", "win_home_24h1", "bot_dev_1", "研发负责人",
                                "home", "r1", seqs25, true, atts25, "25 图批量转交"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.status").value("queued"))
                .andExpect(jsonPath("$.data.dispatch.seqs.length()").value(25))
                .andExpect(jsonPath("$.data.dispatch.selectedAttachments.length()").value(25))
                .andReturn();
        String dispatchId = json.readTree(createdMvc.getResponse().getContentAsString())
                .path("data").path("dispatch").path("id").asText();

        var claimed = relayService.claim("a", new ClaimRequest("win_home_24h1", true, List.of("bot_dev_1")));
        assertThat(claimed).isNotNull();
        assertThat(claimed.dispatch().id()).isEqualTo(dispatchId);
        assertThat(claimed.messages()).hasSize(25);
        assertThat(claimed.dispatch().selectedAttachments()).hasSize(25);

        // 第 21 张与第 25 张图均通过派发作用域租约鉴权成功下载
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/30")
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, claimed.leaseToken()))
                .andExpect(status().isOk());
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/34")
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, claimed.leaseToken()))
                .andExpect(status().isOk());

        // 2. 超过 60 个附件返回 400 + 结构化错误码 ORCA_ATTACHMENTS_LIMIT_EXCEEDED 及上限/当前数
        List<String> overAtts = new java.util.ArrayList<>();
        for (int i = 1; i <= MemberOrcaRelayService.MAX_ATTACHMENTS + 1; i++) {
            overAtts.add("10:" + i);
        }
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_over_atts_61", "win_home_24h1", "bot_dev_1", "研发负责人",
                                "home", "r1", List.of(10L), true, overAtts, null))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(40000))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("最多 60 个")))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("当前 61 个")))
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_ATTACHMENTS_LIMIT_EXCEEDED"))
                .andExpect(jsonPath("$.data.max").value(60))
                .andExpect(jsonPath("$.data.current").value(61));

        // 3. 超过 60 条消息返回 400 + 结构化错误码 ORCA_MESSAGES_LIMIT_EXCEEDED
        List<Long> overSeqs = new java.util.ArrayList<>();
        for (long i = 1; i <= MemberOrcaRelayService.MAX_SEQS + 1; i++) {
            overSeqs.add(i);
        }
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_over_seqs_61", "win_home_24h1", "bot_dev_1", "研发负责人",
                                "home", "r1", overSeqs, true, null, null))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_MESSAGES_LIMIT_EXCEEDED"))
                .andExpect(jsonPath("$.data.max").value(60))
                .andExpect(jsonPath("$.data.current").value(61));

        // 4. 目标节点不存在返回 404 + 结构化错误码 ORCA_NODE_NOT_FOUND
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_missing_node", "win_missing_9999", "bot_dev_1", "研发负责人",
                                "home", "r1", List.of(10L), true, List.of("10:0"), null))))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_NODE_NOT_FOUND"));

        // 5. 附件总字节数超限返回结构化错误码 ORCA_ATTACHMENTS_SIZE_EXCEEDED
        assertThatThrownBy(() -> MemberOrcaRelayService.checkTotalAttachmentBytes(
                MemberOrcaRelayService.MAX_TOTAL_ATTACHMENT_BYTES + 1,
                MemberOrcaRelayService.MAX_TOTAL_ATTACHMENT_BYTES))
                .isInstanceOf(BadRequestException.class)
                .satisfies(ex -> {
                    BadRequestException bre = (BadRequestException) ex;
                    assertThat(bre.errorCode()).isEqualTo("ORCA_ATTACHMENTS_SIZE_EXCEEDED");
                    assertThat(bre.getMessage()).contains("200 MB");
                    assertThat(bre.details()).containsEntry("maxMb", 200L);
                });
    }

    @Test
    void receiptLifecycleCoversDeliveredNoFinishedAtBatchSseBearerAuthPrivacyAndConversionReceipt() throws Exception {
        List<ConversationConversionChangedEvent> published = new CopyOnWriteArrayList<>();
        appContext.addApplicationListener(
                (ApplicationListener<org.springframework.context.PayloadApplicationEvent<?>>) event -> {
                    if (event.getPayload() instanceof ConversationConversionChangedEvent changed) {
                        published.add(changed);
                    }
                });

        relayService.heartbeat("a", sampleHeartbeat("win_rcpt_1111", true));
        String relaySecretA = relayTokenService.createToken("a", "Win Receipt A").secret();
        String relaySecretB = relayTokenService.createToken("b", "Win Receipt B").secret();

        // 1. 多选 2 条消息（seq 2, 3）打包派发 -> 认领 -> complete(nextStatus=delivered) 不写 finished_at
        var batch = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_rcpt_batch_1", "win_rcpt_1111", "bot_dev_1", "研发负责人",
                "home", "r1", List.of(2L, 3L), true, null, "多选回执测试"));
        String dispatchId = batch.dispatch().id();
        var claimed = relayService.claim("a", new ClaimRequest("win_rcpt_1111", true, List.of("bot_dev_1")));
        assertThat(claimed).isNotNull();

        actor.set(null);
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/complete")
                        .header("Authorization", "Bearer " + relaySecretA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CompleteRequest(
                                "win_rcpt_1111", claimed.leaseToken(), true, null, null, "chat_rcpt_1", "delivered"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("delivered"))
                .andExpect(jsonPath("$.data.finishedAt").doesNotExist());

        assertThat(conversationService.page("a", "r1", Long.MAX_VALUE, "").conversions())
                .hasSize(2)
                .allSatisfy(item -> {
                    assertThat(item.status()).isEqualTo("delivered");
                    assertThat(item.targetId()).isNull();
                });

        // 2. 跨成员 relay Bearer 调 /receipt 必须被拒绝（404）
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/receipt")
                        .header("Authorization", "Bearer " + relaySecretB)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ReceiptRequest("done", "越权回执", null))))
                .andExpect(status().isNotFound());

        // 3. relay:node Bearer 上报 needs_you -> 整批同步更新，finishedAt 仍为 null
        published.clear();
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/receipt")
                        .header("Authorization", "Bearer " + relaySecretA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ReceiptRequest(
                                "needs_you", "方案 A/B 等老板确认 orca://bot/1 sk-secret123", null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("needs_you"))
                .andExpect(jsonPath("$.data.finishedAt").doesNotExist());

        assertThat(published).anySatisfy(evt -> {
            assertThat(evt.roomId()).isEqualTo("r1");
            assertThat(evt.seqs()).containsExactly(2L, 3L);
            assertThat(evt.kind()).isEqualTo("orca");
        });

        // 4. relay:node Bearer 上报 done（幂等可重放）-> 写 finishedAt + doneAt，清洗并截断 summary，mine==false 剥离 summary
        published.clear();
        String dirtySummary = "PR 已合入并验证通过 https://a.test/x /Users/wage/wao C:\\key\\a.pem wao_orca_relay_xyz orca_session_id:999";
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/receipt")
                        .header("Authorization", "Bearer " + relaySecretA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ReceiptRequest("done", dirtySummary, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("done"))
                .andExpect(jsonPath("$.data.finishedAt").isNotEmpty());

        // 幂等重复上报 done 依然 200
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/receipt")
                        .header("Authorization", "Bearer " + relaySecretA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ReceiptRequest("done", dirtySummary, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("done"));

        assertThat(published).anySatisfy(evt -> {
            assertThat(evt.roomId()).isEqualTo("r1");
            assertThat(evt.seqs()).containsExactly(2L, 3L);
        });

        var ownerConvs = conversationService.page("a", "r1", Long.MAX_VALUE, "").conversions();
        assertThat(ownerConvs).hasSize(2).allSatisfy(item -> {
            assertThat(item.mine()).isTrue();
            assertThat(item.targetId()).isNull();
            assertThat(item.status()).isEqualTo("done");
            assertThat(item.meta()).containsEntry("summary", "PR 已合入并验证通过").containsKey("doneAt");
        });

        var peerConvs = conversationService.page("b", "r1", Long.MAX_VALUE, "").conversions();
        assertThat(peerConvs).hasSize(2).allSatisfy(item -> {
            assertThat(item.mine()).isFalse();
            assertThat(item.targetId()).isNull();
            assertThat(item.status()).isEqualTo("done");
            assertThat(item.meta()).containsKey("doneAt").doesNotContainKey("summary");
        });

        // 5. cancelled 态派发写回执必须返回 409
        var cancelledJob = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_rcpt_cancel_1", "win_rcpt_1111", "bot_dev_1", "研发负责人",
                "home", "r1", List.of(4L), false, null, null));
        relayService.cancel("a", cancelledJob.dispatch().id());
        mvc.perform(post("/api/orca/dispatches/" + cancelledJob.dispatch().id() + "/receipt")
                        .header("Authorization", "Bearer " + relaySecretA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ReceiptRequest("done", "不应写入", null))))
                .andExpect(status().isConflict());

        // 6. 历史无 nextStatus 的 complete 仍兼容写为 succeeded 且写 finishedAt
        var legacyJob = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_rcpt_legacy_1", "win_rcpt_1111", "bot_dev_1", "研发负责人",
                "home", "r1", List.of(4L), false, null, null));
        var legacyClaimed = relayService.claim("a", new ClaimRequest("win_rcpt_1111", true, List.of("bot_dev_1")));
        assertThat(legacyClaimed).isNotNull();
        mvc.perform(post("/api/orca/dispatches/" + legacyJob.dispatch().id() + "/complete")
                        .header("Authorization", "Bearer " + relaySecretA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CompleteRequest(
                                "win_rcpt_1111", legacyClaimed.leaseToken(), true, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("succeeded"))
                .andExpect(jsonPath("$.data.finishedAt").isNotEmpty());

        // 7. 端点 2：POST /api/conversations/{roomId}/messages/{seq}/conversions/{conversionId}/receipt
        //    同步更新关联 member_orca_dispatch 与整批 targetId 消息并广播 SSE
        var manualBatch = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_rcpt_manual_1", "win_rcpt_1111", "bot_dev_1", "研发负责人",
                "home", "r1", List.of(1L, 4L), false, null, null));
        Set<String> manualConvIds = manualBatch.conversions().stream()
                .filter(c -> "queued".equals(c.status()))
                .map(MessageConversionDto::id)
                .collect(java.util.stream.Collectors.toSet());
        assertThat(manualConvIds).hasSize(2);
        String manualConvId = manualBatch.conversions().stream()
                .filter(c -> c.seq() == 1L && manualConvIds.contains(c.id()))
                .findFirst()
                .orElseThrow()
                .id();

        CurrentMember convCurrent = mock(CurrentMember.class);
        when(convCurrent.id(any())).thenAnswer(inv -> actor.get());
        ConversationController convController = new ConversationController(conversationService, convCurrent, null, null, null);
        ReflectionTestUtils.setField(convController, "conversions", conversionService);
        MockMvc convMvc = MockMvcBuilders.standaloneSetup(convController)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        // 非本人 b 拒绝 403
        actor.set("b");
        convMvc.perform(post("/api/conversations/r1/messages/1/conversions/" + manualConvId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("status", "done"))))
                .andExpect(status().isForbidden());

        // 本人 a 手动标 done -> dispatch 同步变为 done 且写 finishedAt，整批 seq=1 & seq=4 同步变为 done
        actor.set("a");
        published.clear();
        convMvc.perform(post("/api/conversations/r1/messages/1/conversions/" + manualConvId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("status", "done"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("done"))
                .andExpect(jsonPath("$.data.targetId").doesNotExist())
                .andExpect(jsonPath("$.data.meta.doneAt").isNotEmpty());

        var syncedDispatch = relayService.getDispatch("a", manualBatch.dispatch().id());
        assertThat(syncedDispatch.status()).isEqualTo("done");
        assertThat(syncedDispatch.finishedAt()).isNotNull();
        assertThat(published).anySatisfy(evt -> {
            assertThat(evt.roomId()).isEqualTo("r1");
            assertThat(evt.seqs()).containsExactly(1L, 4L);
        });
        assertThat(conversionService.listForSeqs("a", "r1", List.of(1L, 4L)))
                .filteredOn(c -> manualConvIds.contains(c.id()))
                .hasSize(2)
                .allSatisfy(c -> assertThat(c.status()).isEqualTo("done"));

        // 关联 dispatch 为 cancelled 时，通过端点 2 写入回执必须返回 409
        jdbc.update("UPDATE member_orca_dispatch SET status = 'cancelled' WHERE id = ?", manualBatch.dispatch().id());
        convMvc.perform(post("/api/conversations/r1/messages/1/conversions/" + manualConvId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("status", "done"))))
                .andExpect(status().isConflict());
    }

    @Test
    void dualChannelAutoReportBetweenRelayAndConversionEndpointStrictlyEmitsOnce() throws Exception {
        relayService.heartbeat("a", sampleHeartbeat("win_dual_1111", true));
        String relaySecretA = relayTokenService.createToken("a", "Win Dual A").secret();

        // 创建多选 2 条消息的远程派发（r1 在 MemberOrcaRelayIntegrationTest 中为群聊/讨论房）
        var batch = relayService.createDispatch("a", new CreateDispatchRequest(
                "req_dual_auto_1", "win_dual_1111", "bot_dev_1", "研发负责人",
                "home", "r1", List.of(2L, 3L), true, null, "双通道防重测试"));
        String dispatchId = batch.dispatch().id();
        String anchorConvId = batch.conversions().stream()
                .filter(c -> c.seq() == 2L && "queued".equals(c.status()))
                .findFirst()
                .orElseThrow()
                .id();
        String secondConvId = batch.conversions().stream()
                .filter(c -> c.seq() == 3L && "queued".equals(c.status()))
                .findFirst()
                .orElseThrow()
                .id();

        CurrentMember convCurrent = mock(CurrentMember.class);
        when(convCurrent.id(any())).thenAnswer(inv -> actor.get());
        ConversationController convController = new ConversationController(conversationService, convCurrent, null, null, null);
        ReflectionTestUtils.setField(convController, "conversions", conversionService);
        MockMvc convMvc = MockMvcBuilders.standaloneSetup(convController)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        int msgsBefore = jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class);

        // 通道 1（wao relay）先到达：done + autoNotify=true -> 发出 1 条汇报，nonce 绑定锚点 anchorConvId
        actor.set(null);
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/receipt")
                        .header("Authorization", "Bearer " + relaySecretA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ReceiptRequest(
                                "done", "Relay 通道先到达完成汇报", null, true,
                                "https://github.com/wayuwadi/wao/pull/490", 193, "relay"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("done"));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class))
                .isEqualTo(msgsBefore + 1);
        String expectedNonce = "orca_report_" + anchorConvId + "_done";
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_message WHERE room_id = 'r1' AND nonce = ?", Integer.class, expectedNonce))
                .isEqualTo(1);

        // 通道 2（/conversions/{secondConvId}/receipt）后到达，即使传第 2 条消息的 conversionId 也严格防重不发第 2 条
        actor.set("a");
        convMvc.perform(post("/api/conversations/r1/messages/3/conversions/" + secondConvId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "status", "done",
                                "summary", "桌面通道后到达重复汇报",
                                "autoNotify", true,
                                "source", "auto"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("done"));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class))
                .isEqualTo(msgsBefore + 1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_message WHERE room_id = 'r1' AND nonce = ?", Integer.class, expectedNonce))
                .isEqualTo(1);
    }
}
