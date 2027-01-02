package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.AiAssistantRunEntity;
import cn.wayuwa.wao.dto.ChatAskAiDtos.AskAiRequest;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadPage;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.GroupMentionReplyRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import cn.wayuwa.wao.mapper.ChatAskAiMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.ConversationService.Create;
import cn.wayuwa.wao.service.ConversationService.Page;
import cn.wayuwa.wao.service.ConversationService.Profile;
import cn.wayuwa.wao.service.ConversationService.Send;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * chat-branch-v1 全链路集成测试：
 * 1. V262 真实 Flyway 迁移脚本 H2 MODE=MySQL 兼容性校验；
 * 2. 主聊零串流（messages / inbox preview / unread / pageStamp / 0 新房间）；
 * 3. threadSummary 聚合（replyCount / participantNames / boundTwin / boundAi / generating 切换）；
 * 4. 分支分页读取与单层扁平红线（二级子分支抛 BadRequestException / HTTP 400）；
 * 5. autoContinueTarget = twin / ai / none 路由 + 100% 纯净上下文隔离（零主聊闲聊）；
 * 6. SSE thread_message 与 thread_summary 实时推送验证。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatbranchv1;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ChatBranchThreadIntegrationTest {
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationService conversationService;
    @Autowired private ConversationMapper conversationMapper;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private GroupOrcaTwinService groupOrcaTwinService;
    @Autowired private ChatAskAiService chatAskAiService;
    @Autowired private ChatAskAiMapper chatAskAiMapper;
    @Autowired private ConversationEventStream eventStream;
    @Autowired private ObjectMapper json;

    @MockBean private AiAssistantService aiAssistantService;
    @MockBean private AiAssistantRunMapper aiRuns;

    private String roomId;
    private String twinBotId;

    @BeforeEach
    void setupWithRealV257AndV262Migrations() throws Exception {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE account (id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE')");
        jdbc.execute("CREATE TABLE account_identity (account_id VARCHAR(32) PRIMARY KEY, provider VARCHAR(32))");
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
                    deleted BOOLEAN NOT NULL DEFAULT FALSE,
                    deleted_at TIMESTAMP NULL,
                    deleted_by VARCHAR(32) NULL,
                    PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_message_conversion (id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE (room_id, seq, kind, target_id))");
        jdbc.execute("CREATE TABLE im_ai_ask (id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, target_seq BIGINT NOT NULL, answer_seq BIGINT NOT NULL, requester_id VARCHAR(32) NOT NULL, client_request_id VARCHAR(64) NOT NULL, ai_run_id VARCHAR(32) NULL, capability_id VARCHAR(64) NULL, model_label VARCHAR(80) NULL, web_search BOOLEAN NOT NULL DEFAULT TRUE, instruction TEXT NULL, status VARCHAR(16) NOT NULL DEFAULT 'queued', error_message VARCHAR(500) NULL, attempt_count INT NOT NULL DEFAULT 1, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at TIMESTAMP NULL, UNIQUE (room_id, requester_id, client_request_id), UNIQUE (room_id, answer_seq))");
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
        jdbc.execute("""
                CREATE TABLE internal_notification (
                    id VARCHAR(64) NOT NULL PRIMARY KEY,
                    member_id VARCHAR(64) NULL,
                    title VARCHAR(255) NOT NULL,
                    body TEXT NOT NULL,
                    target_path VARCHAR(2048) NULL,
                    created_at TIMESTAMP NOT NULL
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

        // 执行真实 V257、V263 与 V268 Flyway 脚本（im_message 已包含 V262 软删除列）
        for (String path : List.of(
                "db/migration/V257__group_orca_twin.sql",
                "db/migration/V263__im_message_branch_thread.sql",
                "db/migration/V268__im_thread_inbox_and_read_state.sql")) {
            String sql = new ClassPathResource(path).getContentAsString(StandardCharsets.UTF_8);
            for (String stmt : sql.split(";")) {
                String trimmed = stmt.replaceAll("(?m)^--.*$", "").trim();
                if (!trimmed.isEmpty()) jdbc.execute(trimmed);
            }
        }

        jdbc.update("INSERT INTO member(id, name, initial, color, role, directory_visible) VALUES ('wage','娃哥','W','#4358d6','admin',1)");
        jdbc.update("INSERT INTO member(id, name, initial, color, role, directory_visible) VALUES ('wadi','娃弟','D','#2c8a5b','member',1)");
        jdbc.update("INSERT INTO account(id, member_id, status) VALUES ('acc-wage','wage','ACTIVE'),('acc-wadi','wadi','ACTIVE')");
        jdbc.update("INSERT INTO account_identity(account_id, provider) VALUES ('acc-wage','password'),('acc-wadi','password')");

        // 模拟娃哥的在线 Orca 节点和数字分身
        relayService.heartbeat("wage", new HeartbeatRequest(
                "mac-wage", "Wage Mac", "macos", "2.0.0", true, true,
                List.of(new OrcaNodeBotDto("orca-twin-1", "娃哥（分身）", "codex", false, "研发助手", true)),
                null, null));

        roomId = conversationService.create("wage", new Create(List.of("wadi"), "研发群", "nonce-room-1", true));
        var createdBot = conversationService.createBot("wage", roomId, new Profile(
                "娃哥（分身）", "娃哥数字分身", "", "#14748a", false, null,
                GroupOrcaTwinService.BOT_KIND_ORCA_TWIN, "orca-twin-1", "mac-wage",
                GroupOrcaTwinService.POLICY_ALL_MEMBERS, null, false));
        twinBotId = createdBot.id();
    }

    @Test
    void fullBranchLifecycleMainZeroPollutionPureContextAndFlatRedline() {
        int roomCountBefore = jdbc.queryForObject("SELECT COUNT(*) FROM im_room", Integer.class);

        // 1. 主聊发 1 条普通消息 + 1 条 @分身 提问（生成首答卡）+ 1 条主聊闲聊
        long seqPlain = conversationService.send("wadi", roomId,
                new Send("nonce-main-1", "普通主聊根消息", null), (ConversationService.Upload) null);
        long seqAskTwin = conversationService.send("wage", roomId,
                new Send("nonce-main-2", "@娃哥（分身） 核查今天合入的 PR 状态", null), (ConversationService.Upload) null);
        // 分身首答卡自动插入在 seqAskTwin + 1
        Page afterTwinAsk = conversationService.page("wage", roomId, Long.MAX_VALUE, "");
        Message firstTwinCard = afterTwinAsk.messages().stream()
                .filter(m -> m.senderId().startsWith("bot:"))
                .findFirst().orElseThrow();
        long rootTwinCardSeq = firstTwinCard.seq();

        // 节点认领并完成首答卡
        ClaimedDispatchDto firstClaim = relayService.claim("wage",
                new ClaimRequest("mac-wage", true, List.of("orca-twin-1")));
        assertThat(firstClaim).isNotNull();
        groupOrcaTwinService.submitReply("wage", firstClaim.dispatch().id(),
                firstClaim.leaseToken(),
                new GroupMentionReplyRequest("mac-wage", firstClaim.leaseToken(), true,
                        "已完成核验，2 项核心改动均已收敛。", "核验结论", "2项收敛", "orca-chat-1", null, null));

        // 随后在主聊发无关闲聊（绝不可污染分支上下文！）
        long seqChatter = conversationService.send("wadi", roomId,
                new Send("nonce-chatter-1", "主聊无关闲聊：中午吃麻辣烫还是拉面？", null), (ConversationService.Upload) null);
        conversationService.read("wadi", roomId, seqChatter);

        String stampBeforeBranch = conversationService.pageStamp("wage", roomId, Long.MAX_VALUE, "");

        // 2. 在首答卡下开启分支，使用 autoContinueTarget='twin' 免 @ 自动续聊
        long branchFollowupSeq = conversationService.send("wage", roomId,
                new Send("nonce-br-1", "Mac 端构建包号顺便确认一下", null, null, null,
                        rootTwinCardSeq, "twin", twinBotId),
                (ConversationService.Upload) null);

        // 验证：0 新建房间！
        int roomCountAfter = jdbc.queryForObject("SELECT COUNT(*) FROM im_room", Integer.class);
        assertThat(roomCountAfter).isEqualTo(roomCountBefore);

        // 验证：主聊绝对零串流（messages 不含分支消息、inbox preview 仍为主聊闲聊、unread=0、pageStamp 发生变化）
        Page mainPage = conversationService.page("wage", roomId, Long.MAX_VALUE, "");
        assertThat(mainPage.messages()).extracting(Message::seq)
                .containsExactly(seqPlain, seqAskTwin, rootTwinCardSeq, seqChatter);
        assertThat(mainPage.messages()).allMatch(m -> m.threadRootSeq() == null);

        // 普通无分支消息 threadSummary == null；首答卡 threadSummary 非空且 generating == true（分身排队中）
        Message plainMsg = mainPage.messages().stream().filter(m -> m.seq() == seqPlain).findFirst().orElseThrow();
        assertThat(plainMsg.threadSummary()).isNull();
        Message twinRootInMain = mainPage.messages().stream().filter(m -> m.seq() == rootTwinCardSeq).findFirst().orElseThrow();
        ThreadSummary summaryWhileRunning = twinRootInMain.threadSummary();
        assertThat(summaryWhileRunning).isNotNull();
        assertThat(summaryWhileRunning.rootSeq()).isEqualTo(rootTwinCardSeq);
        assertThat(summaryWhileRunning.replyCount()).isEqualTo(2); // 追问 + 分身排队占位卡
        assertThat(summaryWhileRunning.boundTwinBotId()).isEqualTo(twinBotId);
        assertThat(summaryWhileRunning.boundTwinName()).isEqualTo("娃哥（分身）");
        assertThat(summaryWhileRunning.generating()).isTrue();

        var wadiInbox = conversationService.inbox("wadi");
        var wadiRoom = wadiInbox.rooms().stream().filter(r -> r.id().equals(roomId)).findFirst().orElseThrow();
        assertThat(wadiRoom.preview()).contains("麻辣烫");
        assertThat(wadiRoom.unread()).isZero();

        String stampAfterBranch = conversationService.pageStamp("wage", roomId, Long.MAX_VALUE, "");
        assertThat(stampAfterBranch).isNotEqualTo(stampBeforeBranch);

        // 3. 验证单层扁平红线：试图在分支消息下再开二级子分支 -> HTTP 400 (BadRequestException)
        assertThatThrownBy(() -> conversationService.send("wage", roomId,
                new Send("nonce-nested-1", "尝试二级分支", null, null, null, branchFollowupSeq, "none", null),
                (ConversationService.Upload) null))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> conversationService.threadMessages("wage", roomId, branchFollowupSeq, null, 50))
                .isInstanceOf(BadRequestException.class);

        // 4. 节点认领分支派发 -> 验证 100% 纯净上下文（仅含原提问 Q + 首答卡 R，0 主聊麻辣烫闲聊！）
        ClaimedDispatchDto branchClaim = relayService.claim("wage",
                new ClaimRequest("mac-wage", true, List.of("orca-twin-1")));
        assertThat(branchClaim).isNotNull();
        assertThat(branchClaim.groupMention().recentMessages())
                .extracting(m -> m.seq())
                .containsExactly(seqAskTwin, rootTwinCardSeq);
        assertThat(branchClaim.groupMention().recentMessages())
                .noneMatch(m -> m.body().contains("麻辣烫"));
        assertThat(branchClaim.groupMention().previousChatId()).isEqualTo("orca-chat-1");

        // 完成分支回答 -> generating 转为 false
        groupOrcaTwinService.submitReply("wage", branchClaim.dispatch().id(), branchClaim.leaseToken(),
                new GroupMentionReplyRequest("mac-wage", branchClaim.leaseToken(), true,
                        "Mac 包号为 2.0.0-alpha.1976。", "包号确认", "2.0.0-alpha.1976", "orca-chat-1", null, null));

        // 5. 切换 autoContinueTarget='none'：普通人工讨论不唤起分身
        long manualSeq = conversationService.send("wadi", roomId,
                new Send("nonce-br-manual", "收到，我先去回归测试一下", null, null, null,
                        rootTwinCardSeq, "none", null),
                (ConversationService.Upload) null);
        assertThat(relayService.claim("wage", new ClaimRequest("mac-wage", true, List.of("orca-twin-1")))).isNull();

        // 即使 autoContinueTarget='none'，手敲 @娃哥（分身） 仍可唤醒
        conversationService.send("wadi", roomId,
                new Send("nonce-br-explicit-at", "@娃哥（分身） 顺便看下日志", null, null, null,
                        rootTwinCardSeq, "none", null),
                (ConversationService.Upload) null);
        ClaimedDispatchDto explicitClaim = relayService.claim("wage",
                new ClaimRequest("mac-wage", true, List.of("orca-twin-1")));
        assertThat(explicitClaim).isNotNull();
        assertThat(explicitClaim.groupMention().recentMessages())
                .noneMatch(m -> m.body().contains("麻辣烫"));

        // 完成这次回答
        groupOrcaTwinService.submitReply("wage", explicitClaim.dispatch().id(), explicitClaim.leaseToken(),
                new GroupMentionReplyRequest("mac-wage", explicitClaim.leaseToken(), true,
                        "日志无异常。", "日志确认", "无异常", "orca-chat-1", null, null));

        // 6. 读取分支详情接口 GET /threads/{rootSeq}/messages
        ThreadPage threadPage = conversationService.threadMessages("wage", roomId, rootTwinCardSeq, null, 50);
        assertThat(threadPage.rootMessage().seq()).isEqualTo(rootTwinCardSeq);
        assertThat(threadPage.originQuestion()).isNotNull();
        assertThat(threadPage.originQuestion().seq()).isEqualTo(seqAskTwin);
        assertThat(threadPage.messages()).hasSize(5); // 追问1 + 分身答1 + 人工 + @分身 + 分身答2
        assertThat(threadPage.messages()).allMatch(m -> Long.valueOf(rootTwinCardSeq).equals(m.threadRootSeq()));
        assertThat(threadPage.messages()).extracting(Message::seq).contains(branchFollowupSeq, manualSeq);
        assertThat(threadPage.hasMore()).isFalse();
        assertThat(threadPage.threadSummary().generating()).isFalse();
        assertThat(threadPage.threadSummary().replyCount()).isEqualTo(5);
        assertThat(threadPage.threadSummary().participantNames()).contains("娃哥（分身）", "娃弟", "娃哥");
    }

    @Test
    void aiAutoContinueInBranchIsolatesContextAndWritesBackToSameBranch() {
        long qSeq = conversationService.send("wage", roomId,
                new Send("nonce-ai-q", "为什么分支回复比新建话题群更克制？", null), (ConversationService.Upload) null);
        // PR #408：主聊「问 AI」统一路由至数字分身中继
        var firstAsk = chatAskAiService.ask("wage", roomId, qSeq,
                new AskAiRequest("req-ai-main-1", null, true, false));
        long aiRootSeq = firstAsk.answerSeq();

        ClaimedDispatchDto mainClaim = relayService.claim("wage",
                new ClaimRequest("mac-wage", true, List.of("orca-twin-1")));
        assertThat(mainClaim).isNotNull();
        groupOrcaTwinService.submitReply("wage", mainClaim.dispatch().id(),
                mainClaim.leaseToken(),
                new GroupMentionReplyRequest("mac-wage", mainClaim.leaseToken(), true,
                        "核心优势：0 新建房间 + 上下文隔离。", "核心优势", "0新建房间", "chat-ai-main-1", null, null));

        // 主聊无关闲聊
        conversationService.send("wadi", roomId,
                new Send("nonce-ai-chatter", "无关闲聊：今晚去看电影吗？", null), (ConversationService.Upload) null);

        // 在首答卡下开启分支，autoContinueTarget='ai' 走 PR #408 分身中继且严格隔离本分支上下文
        long brQSeq = conversationService.send("wage", roomId,
                new Send("nonce-ai-br-1", "数据库需要新建表吗？", null, null, null, aiRootSeq, "ai", null),
                (ConversationService.Upload) null);

        ClaimedDispatchDto branchClaim = relayService.claim("wage",
                new ClaimRequest("mac-wage", true, List.of("orca-twin-1")));
        assertThat(branchClaim).isNotNull();
        assertThat(branchClaim.groupMention()).isNotNull();
        List<Long> branchCtxSeqs = branchClaim.groupMention().recentMessages().stream()
                .map(m -> m.seq()).toList();
        // 严格仅装载 [原提问 Q, 首答卡 R]，绝不含主聊闲聊“看电影”
        assertThat(branchCtxSeqs).containsExactly(qSeq, aiRootSeq);
        assertThat(branchClaim.messages()).extracting(m -> m.body()).anyMatch(b -> b.contains("数据库需要新建表吗"));
        assertThat(branchClaim.groupMention().recentMessages())
                .noneMatch(m -> m.body() != null && m.body().contains("看电影"));

        // 完成分支中继回答
        groupOrcaTwinService.submitReply("wage", branchClaim.dispatch().id(),
                branchClaim.leaseToken(),
                new GroupMentionReplyRequest("mac-wage", branchClaim.leaseToken(), true,
                        "0 新建表，仅扩展 thread_root_seq 一列。", "结论", "仅扩展1列", "chat-ai-br-1", null, null));

        // 主聊不含分支消息，回答卡完整落入同一分支
        Page mainPage = conversationService.page("wage", roomId, Long.MAX_VALUE, "");
        assertThat(mainPage.messages()).noneMatch(m -> m.body().contains("0 新建表"));
        Message aiRootInMain = mainPage.messages().stream().filter(m -> m.seq() == aiRootSeq).findFirst().orElseThrow();
        assertThat(aiRootInMain.threadSummary()).isNotNull();
        assertThat(aiRootInMain.threadSummary().generating()).isFalse();
        assertThat(aiRootInMain.threadSummary().replyCount()).isEqualTo(2);

        ThreadPage threadPage = conversationService.threadMessages("wage", roomId, aiRootSeq, null, 50);
        assertThat(threadPage.messages()).hasSize(2);
        assertThat(threadPage.messages().get(0).seq()).isEqualTo(brQSeq);
        assertThat(threadPage.messages().get(1).body()).contains("0 新建表");
        assertThat(threadPage.messages().get(1).threadRootSeq()).isEqualTo(aiRootSeq);

        // 二级子分支 askAi 同样拒绝 400
        assertThatThrownBy(() -> chatAskAiService.ask("wage", roomId, brQSeq,
                new AskAiRequest("req-ai-nested", null, true, true, null, null, brQSeq)))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void threadChangedEventEmitsThreadMessageAndThreadSummarySse() throws Exception {
        long rootSeq = conversationService.send("wage", roomId,
                new Send("nonce-sse-root", "SSE 根消息", null), (ConversationService.Upload) null);
        long replySeq = conversationService.send("wadi", roomId,
                new Send("nonce-sse-reply", "SSE 分支回复", null, null, null, rootSeq, "none", null),
                (ConversationService.Upload) null);

        List<String> sentEvents = new ArrayList<>();
        SseEmitter spyEmitter = new SseEmitter(60_000L) {
            @Override
            public void send(SseEventBuilder builder) {
                builder.build().forEach(part -> sentEvents.add(String.valueOf(part.getData())));
            }
        };

        // 直接注册到 eventStream 的 clients 中验证推送载荷
        @SuppressWarnings("unchecked")
        var clients = (java.util.concurrent.ConcurrentHashMap<String, java.util.Set<SseEmitter>>)
                ReflectionTestUtils.getField(eventStream, "clients");
        clients.computeIfAbsent("wage", k -> java.util.concurrent.ConcurrentHashMap.newKeySet()).add(spyEmitter);
        try {
            eventStream.onThreadChanged(new ConversationThreadChangedEvent(
                    roomId, rootSeq, replySeq, "created", System.nanoTime()));
        } finally {
            clients.remove("wage");
        }

        String joined = String.join("\n", sentEvents);
        assertThat(joined).contains("thread_message");
        assertThat(joined).contains("SSE 分支回复");
        assertThat(joined).contains("\"threadRootSeq\":" + rootSeq);
        assertThat(joined).contains("thread_summary");
        assertThat(joined).contains("\"replyCount\":1");
    }

    @Test
    void alsoSendToMainWritesSyncedQuoteMessageInSameTransactionWithZeroNewRooms() {
        int roomCountBefore = jdbc.queryForObject("SELECT COUNT(*) FROM im_room", Integer.class);
        long rootSeq = conversationService.send("wage", roomId,
                new Send("nonce-sync-root", "分支根消息：讨论 Wave 2A 方案", null),
                (ConversationService.Upload) null);

        long branchSeq = conversationService.send("wadi", roomId,
                new Send("nonce-sync-reply", "同步结论：确认今日合入 main", null, null, null,
                        rootSeq, "none", null, true, false),
                (ConversationService.Upload) null);

        // 0 新建话题房
        int roomCountAfter = jdbc.queryForObject("SELECT COUNT(*) FROM im_room", Integer.class);
        assertThat(roomCountAfter).isEqualTo(roomCountBefore);

        // 分支流包含分支消息
        ThreadPage threadPage = conversationService.threadMessages("wage", roomId, rootSeq, null, 50);
        assertThat(threadPage.messages()).hasSize(1);
        assertThat(threadPage.messages().get(0).seq()).isEqualTo(branchSeq);
        assertThat(threadPage.messages().get(0).body()).isEqualTo("同步结论：确认今日合入 main");
        assertThat(threadPage.messages().get(0).threadRootSeq()).isEqualTo(rootSeq);

        // 主聊流同步写入一条 thread_root_seq = NULL 且 reply_seq(quote) = threadRootSeq 的消息
        Page mainPage = conversationService.page("wage", roomId, Long.MAX_VALUE, "");
        assertThat(mainPage.messages()).hasSize(2);
        Message syncedMain = mainPage.messages().get(1);
        assertThat(syncedMain.seq()).isGreaterThan(branchSeq);
        assertThat(syncedMain.threadRootSeq()).isNull();
        assertThat(syncedMain.replySeq()).isEqualTo(rootSeq);
        assertThat(syncedMain.body()).isEqualTo("同步结论：确认今日合入 main");
        assertThat(syncedMain.quote()).contains("分支根消息：讨论 Wave 2A 方案");
    }

    @Test
    void branchMentionNotifiesRealMemberWithDeepLinkAndDoesNotFalselyNotifyOwnerWhenMentioningTwin() {
        long rootSeq = conversationService.send("wage", roomId,
                new Send("nonce-bm-root", "分支根消息：评审 Slot 4 方案", null),
                (ConversationService.Upload) null);

        // 1. 仅 @娃哥（分身） 不应误触发真实成员 娃哥 的通知
        conversationService.send("wadi", roomId,
                new Send("nonce-bm-twin-only", "@娃哥（分身） 帮忙总结一下", null, null, null,
                        rootSeq, "none", null, false, false),
                (ConversationService.Upload) null);
        Integer wageCountAfterTwinOnly = jdbc.queryForObject(
                "SELECT COUNT(*) FROM internal_notification WHERE member_id = 'wage'", Integer.class);
        assertThat(wageCountAfterTwinOnly).isZero();

        // 2. 分支内 @娃弟 写入标准站内 @ 提及通知，携带 roomId + rootSeq + threadRootSeq + messageSeq 深链
        long mentionSeq = conversationService.send("wage", roomId,
                new Send("nonce-bm-real", "@娃弟 请确认分支回复深链效果，顺便抄送 @娃哥", null, null, null,
                        rootSeq, "none", null, false, false),
                (ConversationService.Upload) null);

        // 不通知发送人自己（wage），仅通知被 @ 的真实成员（wadi）
        Integer wageSelfCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM internal_notification WHERE member_id = 'wage'", Integer.class);
        assertThat(wageSelfCount).isZero();

        var rows = jdbc.queryForList(
                "SELECT id, member_id, title, body, target_path FROM internal_notification WHERE member_id = 'wadi'");
        assertThat(rows).hasSize(1);
        var row = rows.get(0);
        assertThat(String.valueOf(row.get("ID"))).startsWith("mention-thread:");
        assertThat(String.valueOf(row.get("TITLE"))).contains("娃哥").contains("分支回复");
        assertThat(String.valueOf(row.get("BODY"))).contains("@娃弟");
        String targetPath = String.valueOf(row.get("TARGET_PATH"));
        assertThat(targetPath).isEqualTo(
                "/communication?room=" + roomId
                        + "&message=" + rootSeq
                        + "&threadRootSeq=" + rootSeq
                        + "&rootSeq=" + rootSeq
                        + "&messageSeq=" + mentionSeq);

        var deepLink = NotificationCenterService.parseThreadMentionDeepLink(targetPath);
        assertThat(deepLink).isNotNull();
        assertThat(deepLink.roomId()).isEqualTo(roomId);
        assertThat(deepLink.rootSeq()).isEqualTo(rootSeq);
        assertThat(deepLink.threadRootSeq()).isEqualTo(rootSeq);
        assertThat(deepLink.messageSeq()).isEqualTo(mentionSeq);
    }
}
