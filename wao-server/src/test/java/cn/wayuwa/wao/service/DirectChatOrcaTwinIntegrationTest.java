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
import cn.wayuwa.wao.common.BadRequestException;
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
import java.util.List;
import java.util.Set;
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
 * 双人私聊原生支持 @数字分身（L2 快车道 · 0 新表、0 独立话题房、0 中继改动）全链路集成测试：
 * 覆盖 AC-1（默认 owner_only、切换 all_members、对方越权修改/移出被拒、禁建/禁改/禁删/禁露普通 webhook、
 * 当前会话文案）、AC-2（主人触发也标「此回复对私聊双方可见」+ 强制脱敏 + 双方可见折叠成果卡）与
 * AC-3（未授权 @ 静默拦截、未授权引用 !match.autoFollowup() 静默放行、授权引用免 @ 续聊、防死循环硬熔断）。
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:directchatorcatwin;DB_CLOSE_DELAY=-1;MODE=MySQL",
        "wao.orca.group-twin.reconcile-enabled=false"
})
class DirectChatOrcaTwinIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationService conversationService;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private GroupOrcaTwinService groupOrcaTwinService;
    @Autowired private OrcaRelayTokenService relayTokenService;
    @Autowired private ObjectMapper json;

    private AtomicReference<String> actor;
    private MockMvc relayMvc;
    private String dmRoomId;

    @BeforeEach
    void setupDirectChatWithV257Schema() throws Exception {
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

        String migrationSql = new ClassPathResource("db/migration/V257__group_orca_twin.sql")
                .getContentAsString(StandardCharsets.UTF_8);
        for (String stmt : migrationSql.split(";")) {
            String trimmed = stmt.replaceAll("(?m)^--.*$", "").trim();
            if (!trimmed.isEmpty()) jdbc.execute(trimmed);
        }

        // 两位私聊成员：lin（分身主人之一）与 chen（私聊房间创建者 owner_id=chen，测试即使房间创建者也无权越权操作对方分身）
        jdbc.update("""
                INSERT INTO member(id,name,initial,color,role) VALUES
                ('lin','林晨','林','#4358d6','成员'),
                ('chen','陈远','陈','#2c8a5b','管理员')
                """);
        dmRoomId = "dm000000000000000000000000000001";
        String pairKey = ConversationService.directKey(Set.of("lin", "chen"));
        jdbc.update(
                "INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES (?,'direct',?,'','chen',0,CURRENT_TIMESTAMP)",
                dmRoomId, pairKey);
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES (?,'lin',0,0),(?,'chen',0,0)",
                dmRoomId, dmRoomId);

        relayService.heartbeat("lin", new HeartbeatRequest(
                "win_lin_0001", "Office-Win", "windows", "0.10.0", true, true,
                List.of(new OrcaNodeBotDto("bot_lin_01", "林晨分身", "codex", false, "研发整理", true)),
                null, null));
        relayService.heartbeat("chen", new HeartbeatRequest(
                "mac_chen_001", "MacBook-Air", "macos", "0.10.0", true, true,
                List.of(new OrcaNodeBotDto("bot_chen_01", "陈远分身", "codex", false, "方案评审", true)),
                null, null));

        actor = new AtomicReference<>("lin");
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
    void directChatTwinPermissionIsolationAndStrictWebhookExclusion() {
        // 1. 双人私聊严禁创建普通 Webhook 机器人（即使由私聊创建者 chen 发起也必须明确报错）
        assertThatThrownBy(() -> conversationService.createBot("chen", dmRoomId,
                new Profile("通知机器人", "Webhook", "", "#7957ed", false, null)))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("双人私聊不支持普通 Webhook 机器人");

        // 2. 即使数据库里存在历史遗留的 webhook 记录，双人私聊 bots() 绝不暴露，且严禁修改或删除
        jdbc.update("""
                INSERT INTO im_bot(id,room_id,name,token_hash,description,avatar_color,bot_kind)
                VALUES ('legacy_hook_01', ?, '历史通知', 'hash_legacy_hook_0001', 'hook', '#7957ed', 'webhook')
                """, dmRoomId);
        assertThat(conversationService.bots("lin", dmRoomId)).isEmpty();
        assertThat(conversationService.bots("chen", dmRoomId)).isEmpty();
        assertThatThrownBy(() -> conversationService.updateBot("chen", dmRoomId, "legacy_hook_01",
                new Profile("改名", "", "", "#7957ed", false, null)))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("双人私聊不支持普通 Webhook 机器人");
        assertThatThrownBy(() -> conversationService.removeBot("chen", dmRoomId, "legacy_hook_01"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("双人私聊不支持普通 Webhook 机器人");

        // 3. 双方各自可将自己的在线分身加入双人私聊，默认 owner_only
        CreatedBot linTwin = conversationService.createBot("lin", dmRoomId, new Profile(
                "林晨分身", null, null, "#14748a", false, null,
                "orca_twin", "bot_lin_01", "win_lin_0001", null, null, false));
        assertThat(linTwin.token()).isNull();
        assertThat(linTwin.profile().botKind()).isEqualTo("orca_twin");
        assertThat(linTwin.profile().invokePolicy()).isEqualTo("owner_only");
        assertThat(linTwin.profile().canInvoke()).isTrue();

        CreatedBot chenTwin = conversationService.createBot("chen", dmRoomId, new Profile(
                "陈远分身", null, null, "#2c8a5b", false, null,
                "orca_twin", "bot_chen_01", "mac_chen_001", null, null, false));
        assertThat(chenTwin.profile().invokePolicy()).isEqualTo("owner_only");

        // 重复加入与同名冲突文案均自然使用「当前会话」（而非硬编码「本群」）
        assertThatThrownBy(() -> conversationService.createBot("lin", dmRoomId, new Profile(
                "林晨分身二号", null, null, "#14748a", false, null,
                "orca_twin", "bot_lin_01", null, null, null, false)))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("当前会话")
                .hasMessageNotContaining("本群");
        assertThatThrownBy(() -> conversationService.updateBot("chen", dmRoomId, chenTwin.id(), new Profile(
                "林晨分身", null, null, null, false, null,
                "orca_twin", null, null, null, null, null)))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("当前会话")
                .hasMessageNotContaining("本群");

        // 4. 对方 chen（即使是 im_room.owner_id）读取列表仅见 orca_twin，不可读 lin 的节点信息，不可修改/暂停/移出 lin 的分身
        List<Bot> chenView = conversationService.bots("chen", dmRoomId);
        assertThat(chenView).hasSize(2);
        assertThat(chenView).allMatch(b -> "orca_twin".equals(b.botKind()));
        Bot linTwinForChen = chenView.stream().filter(b -> b.id().equals(linTwin.id())).findFirst().orElseThrow();
        assertThat(linTwinForChen.preferredNodeId()).isNull();
        assertThat(linTwinForChen.preferredNodeLabel()).isNull();
        assertThat(linTwinForChen.allowedMemberIds()).isNull();
        assertThat(linTwinForChen.canInvoke()).isFalse();

        assertThatThrownBy(() -> conversationService.updateBot("chen", dmRoomId, linTwin.id(), new Profile(
                null, null, null, null, false, null,
                "orca_twin", null, null, "all_members", null, true)))
                .isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> conversationService.removeBot("chen", dmRoomId, linTwin.id()))
                .isInstanceOf(ForbiddenException.class)
                .hasMessageContaining("仅分身主人可移出该数字分身");

        // 5. 主人 lin 可以切换 owner_only <-> all_members、暂停/恢复、以及移出自己的分身
        Bot opened = conversationService.updateBot("lin", dmRoomId, linTwin.id(), new Profile(
                null, null, null, null, false, null,
                "orca_twin", null, null, "all_members", null, false));
        assertThat(opened.invokePolicy()).isEqualTo("all_members");
        assertThat(conversationService.bots("chen", dmRoomId).stream()
                .filter(b -> b.id().equals(linTwin.id())).findFirst().orElseThrow().canInvoke()).isTrue();

        Bot paused = conversationService.updateBot("lin", dmRoomId, linTwin.id(), new Profile(
                null, null, null, null, false, null,
                "orca_twin", null, null, "owner_only", null, true));
        assertThat(paused.paused()).isTrue();
        assertThat(paused.invokePolicy()).isEqualTo("owner_only");

        conversationService.removeBot("lin", dmRoomId, linTwin.id());
        assertThat(conversationService.bots("lin", dmRoomId)).extracting(Bot::id).containsExactly(chenTwin.id());
    }

    @Test
    void directChatOwnerTriggerSharedGuardrailSanitizationAndUnauthorizedQuoteSilenceAndAuthorizedFollowup() throws Exception {
        CreatedBot linTwin = conversationService.createBot("lin", dmRoomId, new Profile(
                "林晨分身", null, null, "#14748a", false, null,
                "orca_twin", "bot_lin_01", "win_lin_0001", "owner_only", null, false));
        conversationService.createBot("chen", dmRoomId, new Profile(
                "陈远分身", null, null, "#2c8a5b", false, null,
                "orca_twin", "bot_chen_01", "mac_chen_001", "all_members", null, false));

        // 1. 主人 lin 在双人私聊 @ 自己的分身 -> 即使是主人本人触发，也必须标明「此回复对私聊双方可见」+ 强制共享脱敏护栏
        long ownerAskSeq = conversationService.send("lin", dmRoomId,
                new Send("dm-owner-ask-1", "@林晨分身 整理一份双人私聊本周计划要点", null), List.of());
        assertThat(ownerAskSeq).isEqualTo(1L);

        ClaimedDispatchDto ownerClaim = relayService.claim("lin", new ClaimRequest(
                "win_lin_0001", true, List.of("bot_lin_01")));
        assertThat(ownerClaim).isNotNull();
        assertThat(ownerClaim.direct()).isTrue();
        assertThat(ownerClaim.groupMention()).isNotNull();
        assertThat(ownerClaim.groupMention().isOwner()).isTrue();
        assertThat(ownerClaim.groupMention().visibility()).isEqualTo(GroupOrcaTwinService.VISIBILITY_DIRECT_SHARED);
        assertThat(ownerClaim.groupMention().guardrail()).contains("此回复对私聊双方可见");
        assertThat(ownerClaim.instruction()).contains("此回复对私聊双方可见");

        // 2. /reply 回写强制走 OrcaTwinContentSanitizer 二次脱敏，且回复里包含 @陈远分身 绝不触发二次唤醒（防死循环硬熔断）
        var linRelayToken = relayTokenService.createToken("lin", "lin-win-relay");
        String replyBodyWithSensitiveDataAndOtherMention = "# 双人私聊本周计划要点\n"
                + "抄送 @陈远分身 参考（严禁触发二次唤醒）：\n"
                + "1. 周二前完成需求评审，聚焦双人协同与隐私边界。\n"
                + "2. 周四完成前后端联调，确认 390px 窄屏与三套主题视觉一致。\n"
                + "3. 附误带本地路径 C:\\Users\\demo\\private\\notes.md 与 /Users/demo/.env，以及密钥 sk-test1234567890abcdef。\n"
                + "补充说明：".repeat(35);
        relayMvc.perform(post("/api/orca/dispatches/{id}/reply", ownerClaim.dispatch().id())
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + linRelayToken.secret())
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, ownerClaim.leaseToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new GroupMentionReplyRequest(
                                "win_lin_0001", null, true, replyBodyWithSensitiveDataAndOtherMention,
                                "双人私聊本周计划要点", null, "chat_dm_001", null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.status").value("succeeded"));

        // 双方均能看到原地演化后的脱敏折叠成果卡，且总派发数仍为 1（未触发陈远分身）
        Page chenPage = conversationService.page("chen", dmRoomId, Long.MAX_VALUE, "");
        assertThat(chenPage.messages()).hasSize(2);
        Message twinReplyMsg = chenPage.messages().get(1);
        assertThat(twinReplyMsg.body()).doesNotContain("C:\\Users\\demo");
        assertThat(twinReplyMsg.body()).doesNotContain("/Users/demo/.env");
        assertThat(twinReplyMsg.body()).doesNotContain("sk-test1234567890abcdef");
        assertThat(twinReplyMsg.body()).contains("[已脱敏本机路径]");
        assertThat(twinReplyMsg.body()).contains("[已脱敏密钥]");
        JsonNode meta = json.readTree(twinReplyMsg.metaJson());
        assertThat(meta.get("state").asText()).isEqualTo("succeeded");
        assertThat(meta.get("collapsible").asBoolean()).isTrue();
        assertThat(meta.get("resultChatId").asText()).isEqualTo("chat_dm_001");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isEqualTo(1);

        // 3. 未授权方 chen 引用林晨分身消息与主人讨论（不带 @）-> 沿用 !match.autoFollowup() 静默放行：0 新派发、0 打扰提示
        int msgCountBeforeQuote = chenPage.messages().size();
        conversationService.send("chen", dmRoomId,
                new Send("dm-unauth-quote-1", "第 2 条节奏安排得很稳妥，我们周三先对一下", twinReplyMsg.seq()), List.of());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isEqualTo(1);
        Page pageAfterUnauthQuote = conversationService.page("chen", dmRoomId, Long.MAX_VALUE, "");
        assertThat(pageAfterUnauthQuote.messages()).hasSize(msgCountBeforeQuote + 1);
        assertThat(pageAfterUnauthQuote.messages().get(msgCountBeforeQuote).metaJson()).isNull();

        // 4. 未授权方 chen 显式 @林晨分身 -> 静默拦截不入队列，返回轻提示
        conversationService.send("chen", dmRoomId,
                new Send("dm-unauth-at-1", "@林晨分身 帮我查一下今天的日程", null), List.of());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM member_orca_dispatch", Integer.class)).isEqualTo(1);
        Page pageAfterUnauthAt = conversationService.page("chen", dmRoomId, Long.MAX_VALUE, "");
        Message denyNotice = pageAfterUnauthAt.messages().get(pageAfterUnauthAt.messages().size() - 1);
        assertThat(denyNotice.body()).contains("仅对主人及授权成员开放");
        assertThat(denyNotice.metaJson()).contains("\"state\":\"unauthorized\"");

        // 5. 主人切换为 all_members 后，授权方 chen 显式 @ 与引用免 @ 续聊均正常触发，且信封标明双人可见 + 共享脱敏护栏
        conversationService.updateBot("lin", dmRoomId, linTwin.id(), new Profile(
                null, null, null, null, false, null,
                "orca_twin", null, null, "all_members", null, false));

        conversationService.send("chen", dmRoomId,
                new Send("dm-auth-followup-1", "把第 2 条拆成每日检查清单", twinReplyMsg.seq()), List.of());
        ClaimedDispatchDto followupClaim = relayService.claim("lin", new ClaimRequest(
                "win_lin_0001", true, List.of("bot_lin_01")));
        assertThat(followupClaim).isNotNull();
        assertThat(followupClaim.direct()).isTrue();
        assertThat(followupClaim.groupMention().isOwner()).isFalse();
        assertThat(followupClaim.groupMention().autoFollowup()).isTrue();
        assertThat(followupClaim.groupMention().previousChatId()).isEqualTo("chat_dm_001");
        assertThat(followupClaim.groupMention().visibility()).isEqualTo(GroupOrcaTwinService.VISIBILITY_DIRECT_SHARED);
        assertThat(followupClaim.groupMention().guardrail()).contains("此回复对私聊双方可见");
        assertThat(followupClaim.instruction()).contains("此回复对私聊双方可见");
    }
}
