package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.MemberOrcaRelayController;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.GroupMentionReplyRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import cn.wayuwa.wao.mapper.ConversationMapper.Bot;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.ConversationService.CreatedBot;
import cn.wayuwa.wao.service.ConversationService.Page;
import cn.wayuwa.wao.service.ConversationService.Profile;
import cn.wayuwa.wao.service.ConversationService.Send;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 群聊原生接入 Orca 数字分身全链路集成测试：
 * 覆盖 V257 迁移兼容、属主权限隔离、白名单拦截零派发、防死循环硬熔断、引用免 @ 续聊、
 * /reply 租约鉴权与脱敏兜底、取消/重试及 30 分钟离线超时保护。
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:grouporcatwin;DB_CLOSE_DELAY=-1;MODE=MySQL",
        "wao.orca.group-twin.reconcile-enabled=false"
})
class GroupOrcaTwinIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationService conversationService;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private GroupOrcaTwinService groupOrcaTwinService;
    @Autowired private OrcaRelayTokenService relayTokenService;
    @Autowired private ObjectMapper json;

    private AtomicReference<String> actor;
    private MockMvc relayMvc;

    @BeforeEach
    void setupSchemaWithRealV257Migration() throws Exception {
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
                    last_ready_at BIGINT NULL DEFAULT NULL, last_offline_at BIGINT NULL DEFAULT NULL,
                    last_meditate_at BIGINT NULL DEFAULT NULL, meditate_day VARCHAR(10) NULL DEFAULT NULL,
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
                    token_cipher VARBINARY(128) NULL, token_nonce BINARY(12) NULL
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
                    deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
                    thread_root_seq BIGINT NULL, PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_message_conversion (id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE (room_id, seq, kind, target_id))");
        jdbc.execute("CREATE TABLE im_ai_ask (id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, target_seq BIGINT NOT NULL, answer_seq BIGINT NOT NULL, requester_id VARCHAR(32) NOT NULL, client_request_id VARCHAR(64) NOT NULL, ai_run_id VARCHAR(32) NULL, capability_id VARCHAR(64) NULL, model_label VARCHAR(80) NULL, web_search BOOLEAN NOT NULL DEFAULT TRUE, instruction TEXT NULL, status VARCHAR(16) NOT NULL DEFAULT 'queued', error_message VARCHAR(500) NULL, attempt_count INT NOT NULL DEFAULT 1, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at TIMESTAMP NULL, UNIQUE (room_id, requester_id, client_request_id), UNIQUE (room_id, answer_seq))");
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
                CREATE TABLE orca_relay_token (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(80) NOT NULL, token_prefix VARCHAR(24) NOT NULL,
                    token_hash VARCHAR(64) NOT NULL UNIQUE, scopes_json TEXT NOT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    last_used_at TIMESTAMP NULL, revoked_at TIMESTAMP NULL
                )
                """);

        // 直接执行真实 V257 Flyway 迁移脚本验证 H2 MODE=MySQL 兼容性
        String migrationSql = new ClassPathResource("db/migration/V257__group_orca_twin.sql")
                .getContentAsString(StandardCharsets.UTF_8);
        for (String stmt : migrationSql.split(";")) {
            String trimmed = stmt.replaceAll("(?m)^--.*$", "").trim();
            if (!trimmed.isEmpty()) jdbc.execute(trimmed);
        }

        // 三位成员：owner=群主(b)，分身主人(a)，普通群友(c)
        jdbc.update("""
                INSERT INTO member(id,name,initial,color,role) VALUES
                ('a','娃哥','哥','#4358d6','成员'),
                ('b','娃弟','弟','#2c8a5b','管理员'),
                ('c','访客','客','#64748b','成员')
                """);
        jdbc.update("INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES ('g1','group',NULL,'灵感群','b',0,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('g1','a',0,0),('g1','b',0,0),('g1','c',0,0)");

        // 娃哥(a) 与 娃弟(b) 各自上线一个 Orca 节点
        relayService.heartbeat("a", new HeartbeatRequest(
                "win_node_a001", "Home-Win32G", "windows", "0.10.0", true, true,
                List.of(new OrcaNodeBotDto("bot_wage_01", "娃哥·分身", "codex", false, "科研检索", true)),
                null, null));
        relayService.heartbeat("b", new HeartbeatRequest(
                "mac_node_b001", "MacBook-Pro", "macos", "0.10.0", true, true,
                List.of(new OrcaNodeBotDto("bot_wadi_01", "娃弟·分身", "codex", false, "产品评审", true)),
                null, null));

        actor = new AtomicReference<>("a");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        MemberOrcaRelayController controller = new MemberOrcaRelayController(
                relayService, relayTokenService, conversationService, current);
        ReflectionTestUtils.setField(controller, "groupOrcaTwins", groupOrcaTwinService);
        relayMvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void ownershipIsolationMaskingAndGroupOwnerOnlyRemove() {
        // 他人不能拉取娃哥(a)的分身进群
        assertThatThrownBy(() -> conversationService.createBot("b", "g1", new Profile(
                "娃哥·分身", null, null, "#14748a", false, null,
                "orca_twin", "bot_wage_01", null, "owner_only", null, false)))
                .isInstanceOf(ForbiddenException.class);

        // 分身主人(a，非群主)成功将自己的分身拉入群，默认 invoke_policy = owner_only
        CreatedBot created = conversationService.createBot("a", "g1", new Profile(
                "娃哥·分身", null, null, "#14748a", false, null,
                "orca_twin", "bot_wage_01", "win_node_a001", null, null, false));
        assertThat(created.token()).isNull();
        assertThat(created.profile().botKind()).isEqualTo("orca_twin");
        assertThat(created.profile().invokePolicy()).isEqualTo("owner_only");
        assertThat(created.profile().ownerMemberId()).isEqualTo("a");
        assertThat(created.profile().preferredNodeId()).isEqualTo("win_node_a001");
        assertThat(created.profile().online()).isTrue();
        assertThat(created.profile().canInvoke()).isTrue();

        // 群主(b，非分身主人)查看列表：可见实时 online 状态，但绝不可读取主人节点 ID/名称或白名单
        List<Bot> groupOwnerView = conversationService.bots("b", "g1");
        assertThat(groupOwnerView).hasSize(1);
        Bot viewedByB = groupOwnerView.get(0);
        assertThat(viewedByB.online()).isTrue();
        assertThat(viewedByB.preferredNodeId()).isNull();
        assertThat(viewedByB.preferredNodeLabel()).isNull();
        assertThat(viewedByB.allowedMemberIds()).isNull();
        assertThat(viewedByB.canInvoke()).isFalse();

        // 群主(b)尝试修改分身白名单或暂停状态 → 403 拒绝
        assertThatThrownBy(() -> conversationService.updateBot("b", "g1", created.id(), new Profile(
                null, null, null, null, false, null,
                "orca_twin", null, null, "all_members", null, true)))
                .isInstanceOf(ForbiddenException.class);

        // 普通群友(c)尝试移出分身 → 403 拒绝
        assertThatThrownBy(() -> conversationService.removeBot("c", "g1", created.id()))
                .isInstanceOf(ForbiddenException.class);

        // 群主(b)可以移出分身
        conversationService.removeBot("b", "g1", created.id());
        assertThat(conversationService.bots("a", "g1")).isEmpty();
    }

    @Test
    void unauthorizedWhitelistPausedAndMultiMentionFirstMatch() {
        CreatedBot twinA = conversationService.createBot("a", "g1", new Profile(
                "娃哥·分身", null, null, "#14748a", false, null,
                "orca_twin", "bot_wage_01", null, "whitelist", List.of("b"), false));
        CreatedBot twinB = conversationService.createBot("b", "g1", new Profile(
                "娃弟·分身", null, null, "#2c8a5b", false, null,
                "orca_twin", "bot_wadi_01", null, "all_members", null, false));

        // 1. 未授权成员 c @娃哥·分身 → 绝对不写入 member_orca_dispatch，仅生成极轻提示
        long seqUnauthorized = conversationService.send("c", "g1",
                new Send("req-unauth-1", "@娃哥·分身 看看主人桌面文件", null), List.of());
        assertThat(seqUnauthorized).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isZero();
        Page pageAfterUnauth = conversationService.page("c", "g1", Long.MAX_VALUE, "");
        assertThat(pageAfterUnauth.messages()).hasSize(2);
        Message notice = pageAfterUnauth.messages().get(1);
        assertThat(notice.body()).contains("仅对主人及授权成员开放");
        assertThat(notice.metaJson()).contains("\"state\":\"unauthorized\"");

        // 2. 暂停后即使主人本人 @ 也不派发
        conversationService.updateBot("a", "g1", twinA.id(), new Profile(
                null, null, null, null, false, null, "orca_twin", null, null, null, null, true));
        conversationService.send("a", "g1", new Send("req-paused-1", "@娃哥·分身 你在吗", null), List.of());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isZero();

        // 恢复娃哥·分身
        conversationService.updateBot("a", "g1", twinA.id(), new Profile(
                null, null, null, null, false, null, "orca_twin", null, null, null, null, false));

        // 3. 单条消息同时 @两个分身 → 确定性取正文最先出现的分身（娃弟·分身），只创建 1 条派发
        conversationService.send("b", "g1",
                new Send("req-multi-1", "@娃弟·分身 和 @娃哥·分身 一起讨论下", null), List.of());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isEqualTo(1);
        String matchedBotId = jdbc.queryForObject("SELECT group_bot_id FROM member_orca_dispatch", String.class);
        assertThat(matchedBotId).isEqualTo(twinB.id());
    }

    @Test
    void fullLoopClaimReplySanitizeAntiLoopAndAutoFollowup() throws Exception {
        CreatedBot twinA = conversationService.createBot("a", "g1", new Profile(
                "娃哥·分身", null, null, "#14748a", false, null,
                "orca_twin", "bot_wage_01", null, "whitelist", List.of("b"), false));
        conversationService.createBot("b", "g1", new Profile(
                "娃弟·分身", null, null, "#2c8a5b", false, null,
                "orca_twin", "bot_wadi_01", null, "all_members", null, false));

        // 插入 8 条历史消息，显式开启 includeRecentContext=true 时最近上下文严格硬夹紧为 <= 5 条
        for (int i = 1; i <= 8; i++) {
            conversationService.send("b", "g1", new Send("hist-msg-" + i, "历史背景消息 " + i, null), List.of());
        }

        // 白名单成员 b @娃哥·分身 提问（显式开启附带近 5 条上下文）
        long questionSeq = conversationService.send("b", "g1",
                new Send("ask-bio-001", "@娃哥·分身 整理四位 AI 人物传记对比", null, null, null,
                        null, null, null, null, true), List.of());
        Page queuedPage = conversationService.page("b", "g1", Long.MAX_VALUE, "");
        Message statusMsg = queuedPage.messages().get(queuedPage.messages().size() - 1);
        assertThat(statusMsg.replySeq()).isEqualTo(questionSeq);
        assertThat(statusMsg.metaJson()).contains("\"state\":\"queued\"");

        // 娃哥(a) 节点的 relay:node 令牌认领派发
        var tokenDto = relayTokenService.createToken("a", "win-relay");
        ClaimedDispatchDto claimed = relayService.claim("a", new ClaimRequest(
                "win_node_a001", true, List.of("bot_wage_01")));
        assertThat(claimed).isNotNull();
        assertThat(claimed.dispatch().dispatchKind()).isEqualTo("group_mention");
        assertThat(claimed.groupMention()).isNotNull();
        assertThat(claimed.groupMention().requesterName()).isEqualTo("娃弟");
        assertThat(claimed.groupMention().isOwner()).isFalse();
        assertThat(claimed.groupMention().visibility()).isEqualTo("group_public");
        assertThat(claimed.groupMention().recentMessages()).hasSize(5);
        assertThat(claimed.groupMention().recentMessages().get(0).body()).isEqualTo("历史背景消息 4");
        assertThat(claimed.groupMention().recentMessages().get(4).body()).isEqualTo("历史背景消息 8");

        // 原地气泡已更新为 running
        Page runningPage = conversationService.page("b", "g1", Long.MAX_VALUE, "");
        assertThat(runningPage.messages().get(runningPage.messages().size() - 1).metaJson())
                .contains("\"state\":\"running\"");

        // 错误的租约令牌调用 /reply 必须被拒绝
        String longReplyWithSecretsAndMention = "# AI 四巨头核心传记与可读书单对比\n"
                + "请 @娃弟·分身 参考以下整理内容（测试绝对不触发二次唤醒）：\n"
                + "1. 李飞飞《我看见的世界》— 兼具移民成长与计算机视觉里程碑，情感细腻，适合首读。\n"
                + "2. 艾萨克森《埃隆·马斯克传》— 贴身跟拍两年还原 SpaceX/Tesla 第一性原理与高压工程推进。\n"
                + "3. 山姆·奥特曼《The Optimist》— 深度梳理 YC 到 OpenAI 的战略转折与组织演化。\n"
                + "4. 吴恩达 — 推荐斯坦福公开课历程访谈与 DeepLearning.AI 周报合集。\n"
                + "调试误带路径：C:\\Users\\wage\\Desktop\\secret.txt 与 /Users/wage/.ssh/id_rsa，密钥 sk-live1234567890abcd、"
                + "ghp_abcdefghij1234567890 与 wao_orca_relay_abcdefghij1234567890。";
        String badReplyJson = json.writeValueAsString(new GroupMentionReplyRequest(
                "win_node_a001", null, true, longReplyWithSecretsAndMention,
                "AI 四巨头核心传记与可读书单对比", null, "chat_bio_001", null, null));
        relayMvc.perform(post("/api/orca/dispatches/{id}/reply", claimed.dispatch().id())
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + tokenDto.secret())
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, "x".repeat(32))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(badReplyJson))
                .andExpect(status().isConflict());

        // 正确 relay:node Bearer + X-Orca-Lease-Token 回调 /reply
        relayMvc.perform(post("/api/orca/dispatches/{id}/reply", claimed.dispatch().id())
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + tokenDto.secret())
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, claimed.leaseToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(badReplyJson))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.status").value("succeeded"))
                .andExpect(jsonPath("$.data.resultChatId").value("chat_bio_001"));

        // 校验：原地更新（消息总数不变）、脱敏生效、>300 字 collapsible=true、且回复中的 @娃弟·分身 绝对未触发二次唤醒！
        Page donePage = conversationService.page("b", "g1", Long.MAX_VALUE, "");
        assertThat(donePage.messages()).hasSize(queuedPage.messages().size());
        Message replyMsg = donePage.messages().get(donePage.messages().size() - 1);
        assertThat(replyMsg.seq()).isEqualTo(statusMsg.seq());
        assertThat(replyMsg.body()).doesNotContain("C:\\Users\\wage");
        assertThat(replyMsg.body()).doesNotContain("/Users/wage/.ssh");
        assertThat(replyMsg.body()).doesNotContain("sk-live1234567890abcd");
        assertThat(replyMsg.body()).doesNotContain("ghp_abcdefghij1234567890");
        assertThat(replyMsg.body()).doesNotContain("wao_orca_relay_");
        assertThat(replyMsg.body()).contains("[已脱敏本机路径]");
        assertThat(replyMsg.body()).contains("[已脱敏密钥]");
        JsonNode metaNode = json.readTree(replyMsg.metaJson());
        assertThat(metaNode.get("state").asText()).isEqualTo("succeeded");
        assertThat(metaNode.get("collapsible").asBoolean()).isTrue();
        assertThat(metaNode.get("charCount").asInt()).isGreaterThan(300);
        assertThat(metaNode.get("resultChatId").asText()).isEqualTo("chat_bio_001");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isEqualTo(1);

        // 引用分身回复自动免 @ 续聊：娃弟(b) 直接引用 replyMsg.seq 追问
        conversationService.send("b", "g1",
                new Send("followup-001", "把李飞飞和马斯克两本展开对比一下", replyMsg.seq()), List.of());
        ClaimedDispatchDto followupClaim = relayService.claim("a", new ClaimRequest(
                "win_node_a001", true, List.of("bot_wage_01")));
        assertThat(followupClaim).isNotNull();
        assertThat(followupClaim.dispatch().groupBotId()).isEqualTo(twinA.id());
        assertThat(followupClaim.groupMention().autoFollowup()).isTrue();
        assertThat(followupClaim.groupMention().previousChatId()).isEqualTo("chat_bio_001");
    }

    @Test
    void cancelRetryAndThirtyMinuteOfflineTimeoutProtection() {
        // 将娃哥节点设为离线（超过 5 分钟未心跳）
        jdbc.update("UPDATE member_orca_agent_node SET last_seen_at = ? WHERE member_id = 'a'",
                Timestamp.valueOf(LocalDateTime.now().minusMinutes(10)));
        CreatedBot twinA = conversationService.createBot("a", "g1", new Profile(
                "娃哥·分身", null, null, "#14748a", false, null,
                "orca_twin", "bot_wage_01", null, "whitelist", List.of("b"), false));

        // 节点离线时触发 → 状态气泡为 offline_queued
        conversationService.send("b", "g1", new Send("offline-ask-1", "@娃哥·分身 汇总本周灵感", null), List.of());
        Page p1 = conversationService.page("b", "g1", Long.MAX_VALUE, "");
        Message statusMsg = p1.messages().get(p1.messages().size() - 1);
        assertThat(statusMsg.metaJson()).contains("\"state\":\"offline_queued\"");
        String dispatchId = jdbc.queryForObject("SELECT id FROM member_orca_dispatch", String.class);

        // 无关第三人 c 不可取消
        assertThatThrownBy(() -> groupOrcaTwinService.cancelGroupDispatch("c", "g1", dispatchId))
                .isInstanceOf(ForbiddenException.class);

        // 提问者 b 取消 → 原地更新为 cancelled
        var cancelled = groupOrcaTwinService.cancelGroupDispatch("b", "g1", dispatchId);
        assertThat(cancelled.status()).isEqualTo("cancelled");
        Page p2 = conversationService.page("b", "g1", Long.MAX_VALUE, "");
        assertThat(p2.messages().get(p2.messages().size() - 1).metaJson()).contains("\"state\":\"cancelled\"");

        // 重试 → 复用同一 status_message_seq 重新入队
        var retried = groupOrcaTwinService.retryGroupDispatch("b", "g1", dispatchId);
        assertThat(retried.status()).isEqualTo("queued");
        assertThat(retried.statusMessageSeq()).isEqualTo(statusMsg.seq());

        // 模拟超过 30 分钟仍未认领 → 超时温和收敛，绝不半夜诈尸
        jdbc.update("UPDATE member_orca_dispatch SET expires_at = ? WHERE id = ?",
                Timestamp.valueOf(LocalDateTime.now().minusMinutes(1)), dispatchId);
        int expiredCount = groupOrcaTwinService.reconcileExpiredGroupMentions(LocalDateTime.now());
        assertThat(expiredCount).isEqualTo(1);

        Page p3 = conversationService.page("b", "g1", Long.MAX_VALUE, "");
        Message timedOutMsg = p3.messages().get(p3.messages().size() - 1);
        assertThat(timedOutMsg.body()).isEqualTo("节点超时未响应，本次已自动结束");
        assertThat(timedOutMsg.metaJson()).contains("\"state\":\"timeout\"");

        // 半夜节点上线后 claim 不会认领已超时的任务
        relayService.heartbeat("a", new HeartbeatRequest(
                "win_node_a001", "Home-Win32G", "windows", "0.10.0", true, true,
                List.of(new OrcaNodeBotDto("bot_wage_01", "娃哥·分身", "codex", false, "科研检索", true)),
                null, null));
        assertThat(relayService.claim("a", new ClaimRequest("win_node_a001", true, List.of("bot_wage_01")))).isNull();

        // 若主人已收回白名单，b 尝试重试该超时任务被拒
        conversationService.updateBot("a", "g1", twinA.id(), new Profile(
                null, null, null, null, false, null, "orca_twin", null, null, "owner_only", List.of(), false));
        assertThatThrownBy(() -> groupOrcaTwinService.retryGroupDispatch("b", "g1", dispatchId))
                .isInstanceOf(ForbiddenException.class);
        // 主人自己无法重试进行中以外冲突？主人自己可以重试已超时任务！
        var ownerRetried = groupOrcaTwinService.retryGroupDispatch("a", "g1", dispatchId);
        assertThat(ownerRetried.status()).isEqualTo("queued");
        // 已排队中再次重试返回 409
        assertThatThrownBy(() -> groupOrcaTwinService.retryGroupDispatch("a", "g1", dispatchId))
                .isInstanceOf(ConflictException.class);
    }
}
