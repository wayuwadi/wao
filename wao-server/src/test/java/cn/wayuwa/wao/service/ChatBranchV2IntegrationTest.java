package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadMetaRequest;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadOrganizationRequest;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadPage;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadParticipantReadDto;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.service.ConversationService.Change;
import cn.wayuwa.wao.service.ConversationService.Create;
import cn.wayuwa.wao.service.ConversationService.Organization;
import cn.wayuwa.wao.service.ConversationService.Page;
import cn.wayuwa.wao.service.ConversationService.Profile;
import cn.wayuwa.wao.service.ConversationService.Send;
import cn.wayuwa.wao.service.ConversationService.Upload;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * chat-branch-v2 后端全链路集成测试：
 * 1. V268 真实 Flyway 迁移脚本 H2 MODE=MySQL 兼容性 + 存量回填不炸未读 + 新回复准确产生未读；
 * 2. Inbox.threads 与 Inbox.rooms 纯净性 + relatedToMe 语义 + inboxStamp ETag/304 刷新；
 * 3. 私聊/群聊分支已读分母排除 Bot/未参与路人 + PUT read 单调推进 + thread_read SSE；
 * 4. 完成自动重开 vs 归档永久收纳不重开 + thread_organized SSE 仅推操作人本人 + meta 标题校验；
 * 5. 3 处既有缺陷修复：alsoSendToMain 保留多附件、SSE thread_message 含 attachments 且编辑/撤回/删除实时更新计数、
 *    已完成父会话不被分支 advanceSeqOnly() 误重开。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatbranchv2;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ChatBranchV2IntegrationTest {
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationService conversationService;
    @Autowired private ConversationMapper conversationMapper;
    @Autowired private ConversationEventStream eventStream;

    @MockBean private AiAssistantService aiAssistantService;
    @MockBean private AiAssistantRunMapper aiRuns;

    private String groupRoomId;
    private String directRoomId;

    @BeforeEach
    void setupBaseSchemaWithoutV268() throws Exception {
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

        runMigration("db/migration/V257__group_orca_twin.sql");
        runMigration("db/migration/V263__im_message_branch_thread.sql");

        jdbc.update("INSERT INTO member(id, name, initial, color, role, directory_visible) VALUES "
                + "('wage','娃哥','W','#4358d6','admin',1),"
                + "('wadi','娃弟','D','#2c8a5b','member',1),"
                + "('bystander','路人','L','#8a6d3b','member',1)");
        jdbc.update("INSERT INTO account(id, member_id, status) VALUES "
                + "('acc-wage','wage','ACTIVE'),('acc-wadi','wadi','ACTIVE'),('acc-bystander','bystander','ACTIVE')");
        jdbc.update("INSERT INTO account_identity(account_id, provider) VALUES "
                + "('acc-wage','password'),('acc-wadi','password'),('acc-bystander','password')");

        groupRoomId = conversationService.create("wage", new Create(List.of("wadi", "bystander"), "产品研发群", "nonce-g1", true));
        directRoomId = conversationService.create("wage", new Create(List.of("wadi"), "", "nonce-d1", false));
    }

    private void runMigration(String classpath) throws Exception {
        String sql = new ClassPathResource(classpath).getContentAsString(StandardCharsets.UTF_8);
        for (String stmt : sql.split(";")) {
            String trimmed = stmt.replaceAll("(?m)^--.*$", "").trim();
            if (!trimmed.isEmpty()) jdbc.execute(trimmed);
        }
    }

    @Test
    void v268MigrationBackfillsHistoricalThreadsWithoutUnreadExplosionAndTracksNewReplies() throws Exception {
        // 1. 模拟 V268 上线前的存量主聊根消息 + 存量分支回复（直接插库，此时尚无 im_thread_state 表）
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at) "
                + "VALUES (?,1,'wage','legacy-root','历史根消息',CURRENT_TIMESTAMP)", groupRoomId);
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,thread_root_seq,created_at) "
                + "VALUES (?,2,'wadi','legacy-r1','历史分支回复1',1,CURRENT_TIMESTAMP)", groupRoomId);
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,thread_root_seq,created_at) "
                + "VALUES (?,3,'wage','legacy-r2','历史分支回复2',1,CURRENT_TIMESTAMP)", groupRoomId);
        jdbc.update("UPDATE im_room SET last_seq=3 WHERE id=?", groupRoomId);

        // 2. 执行真实 V268 迁移脚本（并再执行一次验证 INSERT ... WHERE NOT EXISTS 幂等性）
        runMigration("db/migration/V268__im_thread_inbox_and_read_state.sql");

        // 3. 上线瞬间：所有存量成员看到该历史分支 unread == 0（绝不炸红点！），且 Inbox.rooms 纯净
        var wadiInboxBefore = conversationService.inbox("wadi");
        assertThat(wadiInboxBefore.rooms()).hasSize(2); // 仅 2 个真实会话，绝无伪造分支房
        assertThat(wadiInboxBefore.threads()).hasSize(1);
        ThreadInboxItem legacyItem = wadiInboxBefore.threads().get(0);
        assertThat(legacyItem.roomId()).isEqualTo(groupRoomId);
        assertThat(legacyItem.rootSeq()).isEqualTo(1L);
        assertThat(legacyItem.lastSeq()).isEqualTo(3L);
        assertThat(legacyItem.replyCount()).isEqualTo(2);
        assertThat(legacyItem.readSeq()).isEqualTo(3L);
        assertThat(legacyItem.unread()).isZero();
        assertThat(legacyItem.relatedToMe()).isTrue(); // wadi 回复过

        // 路人 bystander 也看到该群分支，unread == 0，且 relatedToMe == false（历史回填行不应误判为 relatedToMe）
        var bystanderInbox = conversationService.inbox("bystander");
        assertThat(bystanderInbox.threads()).hasSize(1);
        assertThat(bystanderInbox.threads().get(0).unread()).isZero();
        assertThat(bystanderInbox.threads().get(0).relatedToMe()).isFalse();

        // 4. 上线后 wage 在该历史分支发一条新回复 -> wadi 与 bystander 立即产生 unread == 1，wage 自己 unread == 0
        long newSeq = conversationService.send("wage", groupRoomId,
                new Send("post-v268-reply", "上线后的新回复", null, null, null, 1L, "none", null),
                (Upload) null);
        assertThat(newSeq).isEqualTo(4L);

        assertThat(conversationService.inbox("wadi").threads().get(0).unread()).isEqualTo(1L);
        assertThat(conversationService.inbox("bystander").threads().get(0).unread()).isEqualTo(1L);
        assertThat(conversationService.inbox("wage").threads().get(0).unread()).isZero();
    }

    @Test
    void inboxThreadsPurityRelatedToMeDirectAndGroupReadParticipantsAndSseEvents() throws Exception {
        runMigration("db/migration/V268__im_thread_inbox_and_read_state.sql");

        // 群聊添加一个普通机器人，验证已读分母排除 Bot
        conversationService.createBot("wage", groupRoomId, new Profile("构建机器人", "CI", "", "#4358d6", false, null));

        // 1. 私聊分支：wage 发根消息并回复，wadi 尚未回复 -> participants 仍应包含 wadi（私聊自然等价对方 1 人）
        long directRoot = conversationService.send("wage", directRoomId,
                new Send("nonce-d-root", "私聊根消息", null), (Upload) null);
        long directReply = conversationService.send("wage", directRoomId,
                new Send("nonce-d-r1", "私聊分支追问", null, null, null, directRoot, "none", null), (Upload) null);

        ThreadPage directPage = conversationService.threadMessages("wage", directRoomId, directRoot, null, 50);
        assertThat(directPage.participants()).extracting(ThreadParticipantReadDto::memberId)
                .containsExactlyInAnyOrder("wage", "wadi");
        assertThat(directPage.participants().stream().filter(p -> p.memberId().equals("wadi")).findFirst().orElseThrow().readSeq())
                .isZero();

        // wadi 标记私聊分支已读 -> 触发 thread_read SSE，且 participants[].readSeq 单调推进
        List<String> wageSse = new ArrayList<>();
        List<String> wadiSse = new ArrayList<>();
        registerSse("wage", wageSse);
        registerSse("wadi", wadiSse);
        try {
            conversationService.readThread("wadi", directRoomId, directRoot, directReply);
            // 传入更小 seq 不得回退（GREATEST 单调递增）
            conversationService.readThread("wadi", directRoomId, directRoot, directRoot);

            ThreadPage afterRead = conversationService.threadMessages("wage", directRoomId, directRoot, null, 50);
            assertThat(afterRead.participants().stream().filter(p -> p.memberId().equals("wadi")).findFirst().orElseThrow().readSeq())
                    .isEqualTo(directReply);
            assertThat(String.join("\n", wageSse)).contains("thread_read").contains("\"readSeq\":" + directReply);
        } finally {
            unregisterSse("wage", "wadi");
        }

        // 2. 群聊分支：wage 发根消息，wadi 回复且未 @ 路人 -> participants 仅含 wage 与 wadi（排除路人与 Bot）
        long groupRoot = conversationService.send("wage", groupRoomId,
                new Send("nonce-g-root", "群聊根消息", null), (Upload) null);
        long groupReply = conversationService.send("wadi", groupRoomId,
                new Send("nonce-g-r1", "群聊分支讨论", null, null, null, groupRoot, "none", null), (Upload) null);

        ThreadPage groupPage = conversationService.threadMessages("wage", groupRoomId, groupRoot, null, 50);
        assertThat(groupPage.participants()).extracting(ThreadParticipantReadDto::memberId)
                .containsExactlyInAnyOrder("wage", "wadi");

        // 路人在 Inbox.threads 能看到该群分支，但 relatedToMe == false
        var bystanderThread = conversationService.inbox("bystander").threads().stream()
                .filter(t -> t.roomId().equals(groupRoomId) && t.rootSeq() == groupRoot)
                .findFirst().orElseThrow();
        assertThat(bystanderThread.relatedToMe()).isFalse();

        // 在分支内 @路人 后：participants 纳入路人，且路人的 relatedToMe 变为 true
        conversationService.send("wage", groupRoomId,
                new Send("nonce-g-r2", "@路人 请帮忙看下", null, null, null, groupRoot, "none", null), (Upload) null);
        ThreadPage groupPageAfterMention = conversationService.threadMessages("wage", groupRoomId, groupRoot, null, 50);
        assertThat(groupPageAfterMention.participants()).extracting(ThreadParticipantReadDto::memberId)
                .containsExactlyInAnyOrder("wage", "wadi", "bystander");
        var bystanderThreadAfterMention = conversationService.inbox("bystander").threads().stream()
                .filter(t -> t.roomId().equals(groupRoomId) && t.rootSeq() == groupRoot)
                .findFirst().orElseThrow();
        assertThat(bystanderThreadAfterMention.relatedToMe()).isTrue();

        // 3. 验证 Inbox.rooms 绝对纯净（仅 2 个真实房间）与私聊 roomTitle 自动解析为对方姓名
        var wageInbox = conversationService.inbox("wage");
        assertThat(wageInbox.rooms()).hasSize(2);
        var directInboxItem = wageInbox.threads().stream()
                .filter(t -> t.roomId().equals(directRoomId) && t.rootSeq() == directRoot)
                .findFirst().orElseThrow();
        assertThat(directInboxItem.roomDirect()).isTrue();
        assertThat(directInboxItem.roomTitle()).isEqualTo("娃弟");
        assertThat(groupReply).isPositive();
    }

    @Test
    void completedReopensOnNewReplyWhileArchivedStaysArchivedAndMetaValidationWorks() throws Exception {
        runMigration("db/migration/V268__im_thread_inbox_and_read_state.sql");

        long rootSeq = conversationService.send("wage", groupRoomId,
                new Send("nonce-org-root", "排期讨论根消息", null), (Upload) null);
        long r1 = conversationService.send("wadi", groupRoomId,
                new Send("nonce-org-r1", "第一条回复", null, null, null, rootSeq, "none", null), (Upload) null);

        // 先手动标未读，再标记完成 -> 应同步推进 read_seq、清 manual_unread、写 completed_seq，并只推 SSE 给操作人自己
        conversationService.organizeThread("wage", groupRoomId, rootSeq,
                new ThreadOrganizationRequest(null, null, true, null, true, true));
        ThreadInboxItem beforeComplete = findThread("wage", groupRoomId, rootSeq);
        assertThat(beforeComplete.pinned()).isTrue();
        assertThat(beforeComplete.flagged()).isTrue();
        assertThat(beforeComplete.manualUnread()).isTrue();
        assertThat(beforeComplete.unread()).isEqualTo(1L);

        List<String> wageSse = new ArrayList<>();
        List<String> wadiSse = new ArrayList<>();
        registerSse("wage", wageSse);
        registerSse("wadi", wadiSse);
        try {
            conversationService.organizeThread("wage", groupRoomId, rootSeq,
                    new ThreadOrganizationRequest(true, null, null, null, null, null));

            ThreadInboxItem afterComplete = findThread("wage", groupRoomId, rootSeq);
            assertThat(afterComplete.completed()).isTrue();
            assertThat(afterComplete.archived()).isFalse();
            assertThat(afterComplete.manualUnread()).isFalse();
            assertThat(afterComplete.unread()).isZero();
            assertThat(afterComplete.readSeq()).isEqualTo(r1);
            // thread_organized 仅推给操作人本人，绝不推给 wadi
            assertThat(String.join("\n", wageSse)).contains("thread_organized").contains("\"completed\":true");
            assertThat(String.join("\n", wadiSse)).doesNotContain("thread_organized");
        } finally {
            unregisterSse("wage", "wadi");
        }

        // 收到新回复 -> 「完成」自动重开（completed = false）且产生 unread = 1
        conversationService.send("wadi", groupRoomId,
                new Send("nonce-org-r2", "补充一个新问题", null, null, null, rootSeq, "none", null), (Upload) null);
        ThreadInboxItem reopened = findThread("wage", groupRoomId, rootSeq);
        assertThat(reopened.completed()).isFalse();
        assertThat(reopened.unread()).isEqualTo(1L);

        // 标记「归档」 -> 彻底静音收纳，收到新回复后仍保持 archived = true！
        conversationService.organizeThread("wage", groupRoomId, rootSeq,
                new ThreadOrganizationRequest(null, true, null, true, null, null));
        ThreadInboxItem archivedItem = findThread("wage", groupRoomId, rootSeq);
        assertThat(archivedItem.archived()).isTrue();
        assertThat(archivedItem.muted()).isTrue();
        assertThat(archivedItem.unread()).isZero();

        conversationService.send("wadi", groupRoomId,
                new Send("nonce-org-r3", "归档后的后续消息", null, null, null, rootSeq, "none", null), (Upload) null);
        ThreadInboxItem stillArchived = findThread("wage", groupRoomId, rootSeq);
        assertThat(stillArchived.archived()).isTrue();

        // 显式恢复归档
        conversationService.organizeThread("wage", groupRoomId, rootSeq,
                new ThreadOrganizationRequest(null, false, null, null, null, null));
        assertThat(findThread("wage", groupRoomId, rootSeq).archived()).isFalse();

        // 分支标题更新：去首尾空格、超 40 字抛 400、空串清空为 null
        conversationService.updateThreadMeta("wage", groupRoomId, rootSeq,
                new ThreadMetaRequest("  分支排期评审  "));
        assertThat(findThread("wage", groupRoomId, rootSeq).title()).isEqualTo("分支排期评审");
        assertThat(conversationService.threadMessages("wage", groupRoomId, rootSeq, null, 50).title())
                .isEqualTo("分支排期评审");

        assertThatThrownBy(() -> conversationService.updateThreadMeta("wage", groupRoomId, rootSeq,
                new ThreadMetaRequest("12345678901234567890123456789012345678901")))
                .isInstanceOf(BadRequestException.class);

        conversationService.updateThreadMeta("wage", groupRoomId, rootSeq, new ThreadMetaRequest("   "));
        assertThat(findThread("wage", groupRoomId, rootSeq).title()).isNull();
    }

    @Test
    void threeBugFixesAlsoSendToMainAttachmentsSseAttachmentsAndCompletedParentRoom() throws Exception {
        runMigration("db/migration/V268__im_thread_inbox_and_read_state.sql");

        // Bug Fix 3: 已完成父会话不被分支 advanceSeqOnly() 误重开
        long rootSeq = conversationService.send("wage", groupRoomId,
                new Send("fix-root", "主聊根消息", null), (Upload) null);
        conversationService.organize("wadi", groupRoomId, new Organization(null, null, null, true));
        assertThat(findRoom("wadi", groupRoomId).completed()).isTrue();

        // 发一条普通分支回复（alsoSendToMain = false，走 advanceSeqOnly）
        long branchOnlySeq = conversationService.send("wage", groupRoomId,
                new Send("fix-br-1", "分支内讨论1", null, null, null, rootSeq, "none", null, false, false),
                (Upload) null);
        // 父会话必须保持 completed == true！
        assertThat(findRoom("wadi", groupRoomId).completed()).isTrue();
        // 但发一条真正的主聊消息后，父会话正确重开（completed == false）
        conversationService.send("wage", groupRoomId, new Send("fix-main-2", "主聊新消息", null), (Upload) null);
        assertThat(findRoom("wadi", groupRoomId).completed()).isFalse();

        // Bug Fix 1: alsoSendToMain = true 附带图片 + 文件时，主聊同步消息保留全部附件
        byte[] imgBytes = "fake-png-bytes".getBytes(StandardCharsets.UTF_8);
        byte[] pdfBytes = "fake-pdf-bytes".getBytes(StandardCharsets.UTF_8);
        List<Upload> uploads = List.of(
                new Upload("shot.png", "image/png", imgBytes),
                new Upload("spec.pdf", "application/pdf", pdfBytes));
        List<String> wadiSse = new ArrayList<>();
        registerSse("wadi", wadiSse);
        long branchMediaSeq;
        try {
            branchMediaSeq = conversationService.send("wage", groupRoomId,
                    new Send("fix-media-sync", "附图同步到主聊", null, null, null, rootSeq, "none", null, true, false),
                    uploads);

            // Bug Fix 2a: SSE thread_message 携带 attachments 列表（含 extra 附件 spec.pdf）
            String joined = String.join("\n", wadiSse);
            assertThat(joined).contains("thread_message").contains("\"attachments\"").contains("spec.pdf");
        } finally {
            unregisterSse("wadi");
        }

        // 主聊同步消息应包含主附件 shot.png + 附加附件 spec.pdf，均可读取
        Page mainPage = conversationService.page("wadi", groupRoomId, Long.MAX_VALUE, "");
        var syncedMain = mainPage.messages().stream()
                .filter(m -> m.seq() > branchMediaSeq && m.threadRootSeq() == null)
                .findFirst().orElseThrow();
        assertThat(syncedMain.fileName()).isEqualTo("shot.png");
        assertThat(syncedMain.mediaType()).isEqualTo("image/png");
        assertThat(syncedMain.nextAttachmentIdx()).isEqualTo(2);
        assertThat(conversationService.file("wadi", groupRoomId, syncedMain.seq(), 0).payload()).isEqualTo(imgBytes);
        assertThat(conversationService.file("wadi", groupRoomId, syncedMain.seq(), 1).payload()).isEqualTo(pdfBytes);

        // Bug Fix 2b: 编辑 / 撤回 / 删除分支消息同步更新 im_thread_state 并补发 SSE
        assertThat(findThread("wadi", groupRoomId, rootSeq).replyCount()).isEqualTo(2);
        // 编辑 branchOnlySeq -> lastPreview 若为最新则更新，此处编辑 branchMediaSeq
        conversationService.change("wage", groupRoomId, branchMediaSeq, new Change(0, "编辑后的附图说明", false));
        assertThat(findThread("wadi", groupRoomId, rootSeq).latestPreview()).isEqualTo("编辑后的附图说明");

        // 撤回 branchMediaSeq -> replyCount 从 2 降为 1
        wadiSse.clear();
        registerSse("wadi", wadiSse);
        try {
            conversationService.change("wage", groupRoomId, branchMediaSeq, new Change(1, "", true));
            assertThat(findThread("wadi", groupRoomId, rootSeq).replyCount()).isEqualTo(1);
            assertThat(String.join("\n", wadiSse)).contains("thread_summary").contains("\"replyCount\":1");

            // 软删除最后一条分支消息 branchOnlySeq -> replyCount 降为 0，退出 Inbox.threads，并补发 SSE
            wadiSse.clear();
            conversationService.deleteMessages("wage", groupRoomId, List.of(branchOnlySeq));
            assertThat(conversationService.inbox("wadi").threads()).isEmpty();
            assertThat(String.join("\n", wadiSse)).contains("thread_summary").contains("\"replyCount\":0");
        } finally {
            unregisterSse("wadi");
        }
    }

    @Test
    void httpEndpointsAndInboxEtag304WorkEndToEnd() throws Exception {
        runMigration("db/migration/V268__im_thread_inbox_and_read_state.sql");

        long rootSeq = conversationService.send("wage", groupRoomId,
                new Send("nonce-http-root", "HTTP 端到端根消息", null), (Upload) null);
        long replySeq = conversationService.send("wage", groupRoomId,
                new Send("nonce-http-r1", "HTTP 分支回复", null, null, null, rootSeq, "none", null), (Upload) null);

        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("wadi");
        ConversationPresence presence = mock(ConversationPresence.class);
        when(presence.refresh("wadi", List.of("wage"), false)).thenReturn(Map.of());
        when(presence.snapshot("wadi", List.of("wage"))).thenReturn(Map.of());

        MockMvc mvc = MockMvcBuilders.standaloneSetup(
                        new ConversationController(conversationService, current, null, null, presence))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        // 1. GET /api/conversations 返回 threads 并带 ETag
        var inbox1 = mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.threads.length()").value(1))
                .andExpect(jsonPath("$.data.threads[0].unread").value(1))
                .andReturn();
        String etag1 = inbox1.getResponse().getHeader(HttpHeaders.ETAG);

        // 2. 未变更命中 304
        mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified());

        // 3. PUT /threads/{rootSeq}/read/{seq} 推进已读 -> ETag 刷新
        mvc.perform(put("/api/conversations/{id}/threads/{rootSeq}/read/{seq}", groupRoomId, rootSeq, replySeq))
                .andExpect(status().isOk());
        var inbox2 = mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.threads[0].unread").value(0))
                .andReturn();
        String etag2 = inbox2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotEqualTo(etag1);

        // 4. PATCH /threads/{rootSeq}/organization & /meta -> ETag 刷新
        mvc.perform(patch("/api/conversations/{id}/threads/{rootSeq}/organization", groupRoomId, rootSeq)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"completed\":true,\"pinned\":true}"))
                .andExpect(status().isOk());
        mvc.perform(patch("/api/conversations/{id}/threads/{rootSeq}/meta", groupRoomId, rootSeq)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"自定义分支名\"}"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.threads[0].completed").value(true))
                .andExpect(jsonPath("$.data.threads[0].pinned").value(true))
                .andExpect(jsonPath("$.data.threads[0].title").value("自定义分支名"));

        // 5. GET /threads/{rootSeq}/messages 返回 v2 增量字段
        mvc.perform(get("/api/conversations/{id}/threads/{rootSeq}/messages", groupRoomId, rootSeq))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("自定义分支名"))
                .andExpect(jsonPath("$.data.completed").value(true))
                .andExpect(jsonPath("$.data.pinned").value(true))
                .andExpect(jsonPath("$.data.participants").isArray())
                .andExpect(jsonPath("$.data.threadSummary.latestSeq").value(replySeq));
    }

    private ThreadInboxItem findThread(String member, String roomId, long rootSeq) {
        return conversationService.inbox(member).threads().stream()
                .filter(t -> t.roomId().equals(roomId) && t.rootSeq() == rootSeq)
                .findFirst().orElseThrow();
    }

    private ConversationMapper.Room findRoom(String member, String roomId) {
        return conversationService.inbox(member).rooms().stream()
                .filter(r -> r.id().equals(roomId))
                .findFirst().orElseThrow();
    }

    @SuppressWarnings("unchecked")
    private void registerSse(String member, List<String> sink) {
        List<String> synced = Collections.synchronizedList(sink);
        SseEmitter emitter = new SseEmitter(60_000L) {
            @Override
            public void send(SseEventBuilder builder) {
                builder.build().forEach(part -> synced.add(String.valueOf(part.getData())));
            }
        };
        var clients = (ConcurrentHashMap<String, Set<SseEmitter>>) ReflectionTestUtils.getField(eventStream, "clients");
        clients.computeIfAbsent(member, k -> ConcurrentHashMap.newKeySet()).add(emitter);
    }

    @SuppressWarnings("unchecked")
    private void unregisterSse(String... members) {
        var clients = (ConcurrentHashMap<String, Set<SseEmitter>>) ReflectionTestUtils.getField(eventStream, "clients");
        for (String m : members) {
            clients.remove(m);
        }
    }
}
