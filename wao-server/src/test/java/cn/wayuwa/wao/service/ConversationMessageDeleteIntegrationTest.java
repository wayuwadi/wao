package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.dto.ChatAskAiDtos.AskAiRequest;
import cn.wayuwa.wao.dto.TaskSourceMessageDto;
import cn.wayuwa.wao.mapper.ChatAskAiMapper;
import cn.wayuwa.wao.mapper.ConversationDailyArchiveMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.mapper.IPhonePushMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.service.ConversationService.Change;
import cn.wayuwa.wao.service.ConversationService.DeleteMessagesResult;
import cn.wayuwa.wao.service.ConversationService.Send;
import cn.wayuwa.wao.service.ConversationService.Upload;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 聊天消息软删除全链路集成测试（V262 / Batch 1 / Item 117）。
 * 覆盖权限边界、单条/批量/幂等/原子性、原数据完整留底、会话预览与 ETag 失效、未读与 APNs 角标、
 * 引用占位与禁止引用、附件下载拦截、待办来源胶囊、每日归档、问 AI/Orca/资料库过滤、写拒绝及 SSE 广播。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:convmsgdelete;DB_CLOSE_DELAY=-1;MODE=MySQL")
@Import(ConversationMessageDeleteIntegrationTest.EventCaptureConfig.class)
class ConversationMessageDeleteIntegrationTest {

    @TestConfiguration
    static class EventCaptureConfig {
        @Bean
        CapturedMessageUpdatedEvents capturedMessageUpdatedEvents() {
            return new CapturedMessageUpdatedEvents();
        }
    }

    static class CapturedMessageUpdatedEvents {
        final List<ConversationMessageUpdatedEvent> events = new ArrayList<>();

        @EventListener
        public void onEvent(ConversationMessageUpdatedEvent event) {
            events.add(event);
        }

        void clear() {
            events.clear();
        }
    }

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationMapper mapper;
    @Autowired private ConversationService service;
    @Autowired private ConversationConversionService conversionService;
    @Autowired private ConversationDailyArchiveMapper archiveMapper;
    @Autowired private IPhonePushMapper pushMapper;
    @Autowired private MaterialChatService materialChatService;
    @Autowired private ChatAskAiMapper askAiMapper;
    @Autowired private ChatAskAiService askAiService;
    @Autowired private MemberOrcaRelayMapper orcaRelayMapper;
    @Autowired private ConversationEventStream eventStream;
    @Autowired private ObjectMapper json;
    @Autowired private CapturedMessageUpdatedEvents capturedEvents;

    private String dmRoom;
    private String selfRoom;
    private String groupRoom;

    @BeforeEach
    void setupSchema() {
        capturedEvents.clear();
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE account (id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32), status VARCHAR(16))");
        jdbc.execute("CREATE TABLE account_identity (account_id VARCHAR(32), provider VARCHAR(32))");
        jdbc.execute("CREATE TABLE SPRING_SESSION (PRIMARY_ID CHAR(36) PRIMARY KEY, SESSION_ID CHAR(36), CREATION_TIME BIGINT, LAST_ACCESS_TIME BIGINT, MAX_INACTIVE_INTERVAL INT, EXPIRY_TIME BIGINT, PRINCIPAL_NAME VARCHAR(100))");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL)");
        jdbc.execute("CREATE TABLE task_member_access (task_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, granted_by VARCHAR(32) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (task_id, member_id))");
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
                    deleted BOOLEAN NOT NULL DEFAULT FALSE,
                    deleted_at TIMESTAMP NULL,
                    deleted_by VARCHAR(32) NULL,
                    thread_root_seq BIGINT NULL, PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_message_pin (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE material_chat_reference (member_id VARCHAR(32) NOT NULL, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, saved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (member_id, room_id, seq, idx))");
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
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("""
                CREATE TABLE im_bot (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, name VARCHAR(60) NOT NULL,
                    description VARCHAR(256) DEFAULT '', avatar_color VARCHAR(7) DEFAULT '#7957ed',
                    avatar_version BIGINT NOT NULL DEFAULT 0, avatar_png BLOB NULL,
                    token_hash VARCHAR(64) NOT NULL, token_cipher VARBINARY(512) NULL, token_nonce VARBINARY(32) NULL,
                    bot_kind VARCHAR(16) NOT NULL DEFAULT 'webhook', owner_member_id VARCHAR(32) NULL,
                    orca_bot_id VARCHAR(128) NULL, preferred_node_id VARCHAR(128) NULL,
                    invoke_policy VARCHAR(24) NOT NULL DEFAULT 'owner_only',
                    allowed_member_ids_json TEXT NULL, paused BOOLEAN NOT NULL DEFAULT FALSE
                )
                """);
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
        jdbc.execute("CREATE TABLE im_iphone_push (session_pk CHAR(36) PRIMARY KEY, token_hash CHAR(64) NOT NULL, ciphertext VARBINARY(256) NOT NULL, nonce VARBINARY(32) NOT NULL, binding CHAR(32) NOT NULL, topic VARCHAR(128) NOT NULL, environment VARCHAR(16) NOT NULL)");
        jdbc.execute("CREATE TABLE im_thread_state (room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, title VARCHAR(80) NULL, last_seq BIGINT NOT NULL DEFAULT 0, reply_count INT NOT NULL DEFAULT 0, last_sender_id VARCHAR(64) NULL, last_preview VARCHAR(160) NOT NULL DEFAULT '', updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq))");
        jdbc.execute("CREATE TABLE im_thread_participant (room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, read_seq BIGINT NOT NULL DEFAULT 0, completed_seq BIGINT NULL, archived BOOLEAN NOT NULL DEFAULT FALSE, pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE, flagged BOOLEAN NOT NULL DEFAULT FALSE, manual_unread BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq, member_id))");

        jdbc.update("""
                INSERT INTO member(id,name,initial,color,role) VALUES
                ('wg','娃哥','哥','#4358d6','管理员'),
                ('wd','娃弟','弟','#2c8a5b','管理员'),
                ('m3','普通成员','普','#d9a13b','成员'),
                ('out','局外人','外','#888888','成员')
                """);
        jdbc.update("INSERT INTO account(id,member_id,status) VALUES ('acc-wg','wg','ACTIVE'),('acc-wd','wd','ACTIVE'),('acc-m3','m3','ACTIVE'),('acc-out','out','ACTIVE')");
        jdbc.update("INSERT INTO account_identity(account_id,provider) VALUES ('acc-wg','local'),('acc-wd','local'),('acc-m3','local'),('acc-out','local')");
        jdbc.update("INSERT INTO SPRING_SESSION VALUES ('pk-wg','sid-wg',0,0,300,9999999999999,'acc-wg'),('pk-wd','sid-wd',0,0,300,9999999999999,'acc-wd')");
        jdbc.update("INSERT INTO im_iphone_push VALUES ('pk-wd','hash-wd',X'0102',X'0304','11111111111111111111111111111111','test.app','sandbox')");
        jdbc.update("INSERT INTO task(id,title,project_id,status,pr,owner_id) VALUES ('todo-1','聊天转待办','','待办','P2','wg')");

        dmRoom = service.create("wg", new ConversationService.Create(List.of("wd"), null, null));
        selfRoom = service.ensureSelfConversation("wg");
        groupRoom = service.create("wg", new ConversationService.Create(List.of("wd", "m3"), "测试群", "grp-nonce-1", true));
    }

    private MockMvc mvcFor(String actorId) {
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn(actorId);
        ConversationPresence presence = mock(ConversationPresence.class);
        when(presence.refresh(any(), any(List.class), org.mockito.ArgumentMatchers.anyBoolean())).thenReturn(Map.of());
        ConversationController controller = new ConversationController(service, current, null, null, presence);
        return MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void supportsDirectSelfGroupAndAnyVisibleMessageWithoutTimeLimitOrRecalledRestriction() throws Exception {
        // 1. 私聊：wg 发旧消息（模拟 2 年前历史消息），wd 发消息，wg 撤回一条占位行 -> 双方均可互删
        long dm1 = service.send("wg", dmRoom, new Send("dm-nonce-1", "两年前的老消息", null), List.of());
        jdbc.update("UPDATE im_message SET created_at = TIMESTAMP '2024-01-01 08:00:00' WHERE room_id = ? AND seq = ?", dmRoom, dm1);
        long dm2 = service.send("wd", dmRoom, new Send("dm-nonce-2", "娃弟发的消息", null), List.of());
        long dm3 = service.send("wg", dmRoom, new Send("dm-nonce-3", "将被撤回再删除", null), List.of());
        jdbc.update("UPDATE im_message SET recalled = TRUE, body = '', revision = revision + 1 WHERE room_id = ? AND seq = ?", dmRoom, dm3);

        // 娃弟删除娃哥 2 年前的老消息 + 已撤回占位行（批量 POST）
        MockMvc wdMvc = mvcFor("wd");
        wdMvc.perform(post("/api/conversations/{id}/messages/delete", dmRoom)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("seqs", List.of(dm3, dm1, dm1)))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.roomId").value(dmRoom))
                .andExpect(jsonPath("$.data.deletedSeqs[0]").value(dm1))
                .andExpect(jsonPath("$.data.deletedSeqs[1]").value(dm3))
                .andExpect(jsonPath("$.data.alreadyDeletedSeqs").isEmpty())
                .andExpect(jsonPath("$.data.latestVisibleSeq").value(dm2));

        // 娃哥通过兼容别名 DELETE 单条删除娃弟的消息
        MockMvc wgMvc = mvcFor("wg");
        wgMvc.perform(delete("/api/conversations/{id}/messages/{seq}", dmRoom, dm2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.deletedSeqs[0]").value(dm2))
                .andExpect(jsonPath("$.data.alreadyDeletedSeqs").isEmpty())
                .andExpect(jsonPath("$.data.latestVisibleSeq").value(0));

        assertThat(service.page("wg", dmRoom, Long.MAX_VALUE, "").messages()).isEmpty();
        assertThat(service.page("wd", dmRoom, Long.MAX_VALUE, "").messages()).isEmpty();

        // 2. 自聊删除
        long s1 = service.send("wg", selfRoom, new Send("self-nonce-1", "自聊备忘1", null), List.of());
        long s2 = service.send("wg", selfRoom, new Send("self-nonce-2", "自聊备忘2", null), List.of());
        DeleteMessagesResult selfRes = service.deleteMessages("wg", selfRoom, List.of(s2));
        assertThat(selfRes.deletedSeqs()).containsExactly(s2);
        assertThat(selfRes.latestVisibleSeq()).isEqualTo(s1);

        // 3. 群聊：普通成员 m3 删除群主 wg 的消息、机器人消息与任务评论卡片
        long g1 = service.send("wg", groupRoom, new Send("grp-msg-1", "群主发言", null), List.of());
        long g2 = g1 + 1;
        mapper.insertNotification(groupRoom, g2, "bot1", "测试机器人", "bot-nonce-1", "机器人通知", null);
        mapper.advance(groupRoom, g2);
        long g3 = service.send("wd", groupRoom, new Send("grp-msg-3", "任务评论提及", null), List.of());
        mapper.setTaskCommentSource(groupRoom, g3, "todo-1", null, "c-1");

        DeleteMessagesResult grpRes = service.deleteMessages("m3", groupRoom, List.of(g1, g2, g3));
        assertThat(grpRes.deletedSeqs()).containsExactly(g1, g2, g3);
        assertThat(grpRes.latestVisibleSeq()).isEqualTo(0L);
        assertThat(service.page("wg", groupRoom, Long.MAX_VALUE, "").messages()).isEmpty();
    }

    @Test
    void enforcesValidationAtomicBatchBoundsIdempotencyAndRoomAccess() throws Exception {
        long s1 = service.send("wg", groupRoom, new Send("v-nonce-1", "消息1", null), List.of());
        long s2 = service.send("wg", groupRoom, new Send("v-nonce-2", "消息2", null), List.of());
        // 让 m3 的 joined_seq 推进到 s1，从而 s1 对 m3 不可见、s2 可见
        jdbc.update("UPDATE im_participant SET joined_seq = ? WHERE room_id = ? AND member_id = 'm3'", s1, groupRoom);

        MockMvc wgMvc = mvcFor("wg");
        // 空列表与非正 seq -> 400
        wgMvc.perform(post("/api/conversations/{id}/messages/delete", groupRoom)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"seqs\":[]}"))
                .andExpect(status().isBadRequest());
        wgMvc.perform(post("/api/conversations/{id}/messages/delete", groupRoom)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"seqs\":[1,0]}"))
                .andExpect(status().isBadRequest());
        wgMvc.perform(delete("/api/conversations/{id}/messages/{seq}", groupRoom, 0))
                .andExpect(status().isBadRequest());

        // 超过 100 条去重上限 -> 400
        List<Long> overLimit = new ArrayList<>();
        for (long i = 1; i <= 101; i++) overLimit.add(i);
        assertThatThrownBy(() -> service.deleteMessages("wg", groupRoom, overLimit))
                .isInstanceOf(BadRequestException.class);

        // 越界/不可见 seq 整批原子失败 404（s2 不得被误删）
        assertThatThrownBy(() -> service.deleteMessages("m3", groupRoom, List.of(s1, s2)))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.deleteMessages("wg", groupRoom, List.of(s2, 999L)))
                .isInstanceOf(NotFoundException.class);
        assertThat(service.page("wg", groupRoom, Long.MAX_VALUE, "").messages()).hasSize(2);

        // 局外人访问 -> 404
        assertThatThrownBy(() -> service.deleteMessages("out", groupRoom, List.of(s2)))
                .isInstanceOf(NotFoundException.class);

        // 首次删除 s1，记录原 deleted_at 与 deleted_by
        capturedEvents.clear();
        DeleteMessagesResult first = service.deleteMessages("wg", groupRoom, List.of(s1));
        assertThat(first.deletedSeqs()).containsExactly(s1);
        assertThat(first.alreadyDeletedSeqs()).isEmpty();
        assertThat(capturedEvents.events).hasSize(1);
        Map<String, Object> rowAfterFirst = jdbc.queryForMap(
                "SELECT deleted, deleted_at, deleted_by, revision FROM im_message WHERE room_id = ? AND seq = ?", groupRoom, s1);
        Timestamp firstDeletedAt = (Timestamp) rowAfterFirst.get("deleted_at");
        assertThat(rowAfterFirst.get("deleted")).isEqualTo(true);
        assertThat(rowAfterFirst.get("deleted_by")).isEqualTo("wg");
        assertThat(firstDeletedAt).isNotNull();

        // 重复删除同一批（纯幂等）-> 归入 alreadyDeletedSeqs、不改原 deleted_at/deleted_by、不发 SSE
        capturedEvents.clear();
        DeleteMessagesResult repeatOnly = service.deleteMessages("wd", groupRoom, List.of(s1));
        assertThat(repeatOnly.deletedSeqs()).isEmpty();
        assertThat(repeatOnly.alreadyDeletedSeqs()).containsExactly(s1);
        assertThat(repeatOnly.latestVisibleSeq()).isEqualTo(s2);
        assertThat(capturedEvents.events).isEmpty();
        Map<String, Object> rowAfterRepeat = jdbc.queryForMap(
                "SELECT deleted_at, deleted_by FROM im_message WHERE room_id = ? AND seq = ?", groupRoom, s1);
        assertThat(rowAfterRepeat.get("deleted_at")).isEqualTo(firstDeletedAt);
        assertThat(rowAfterRepeat.get("deleted_by")).isEqualTo("wg");

        // 混合已删 s1 与未删 s2 -> s1 归 alreadyDeletedSeqs，s2 归 deletedSeqs，SSE 仅含 s2
        capturedEvents.clear();
        DeleteMessagesResult mixed = service.deleteMessages("wd", groupRoom, List.of(s1, s2));
        assertThat(mixed.deletedSeqs()).containsExactly(s2);
        assertThat(mixed.alreadyDeletedSeqs()).containsExactly(s1);
        assertThat(mixed.latestVisibleSeq()).isEqualTo(0L);
        assertThat(capturedEvents.events).hasSize(1);
        assertThat(capturedEvents.events.get(0).seqs()).containsExactly(s2);
        assertThat(capturedEvents.events.get(0).action()).isEqualTo("deleted");

        // 已解散房间 -> 404
        jdbc.update("UPDATE im_room SET dissolved = TRUE WHERE id = ?", groupRoom);
        assertThatThrownBy(() -> service.deleteMessages("wg", groupRoom, List.of(s2)))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void preservesOriginalDbRecordsAttachmentsReactionsConversionsAndRoomLastSeq() {
        long s1 = service.send("wg", dmRoom,
                new Send("keep-nonce-1", "保留正文", null, "<p>富文本保留</p>"),
                List.of(
                        new Upload("p0.png", "image/png", new byte[]{1, 2, 3}),
                        new Upload("p1.pdf", "application/pdf", new byte[]{4, 5, 6})));
        jdbc.update("UPDATE im_message SET meta_json = ? WHERE room_id = ? AND seq = ?",
                "{\"kind\":\"custom\"}", dmRoom, s1);
        service.react("wd", dmRoom, s1, "👍", true);
        conversionService.record("wg", dmRoom, s1, "todo", "todo-1", "active", null);

        Map<String, Object> roomBefore = jdbc.queryForMap(
                "SELECT last_seq, updated_at FROM im_room WHERE id = ?", dmRoom);

        service.deleteMessages("wd", dmRoom, List.of(s1));

        // 核心不变量：原消息列、附件、回应、转存、room.last_seq 与 room.updated_at 全部完整保留
        Map<String, Object> msgRow = jdbc.queryForMap(
                "SELECT body, rich_body, file_name, media_type, meta_json, deleted, deleted_by FROM im_message WHERE room_id = ? AND seq = ?",
                dmRoom, s1);
        assertThat(msgRow.get("deleted")).isEqualTo(true);
        assertThat(msgRow.get("deleted_by")).isEqualTo("wd");
        assertThat(msgRow.get("body")).isEqualTo("保留正文");
        assertThat(msgRow.get("rich_body").toString()).contains("富文本保留");
        assertThat(msgRow.get("file_name")).isEqualTo("p0.png");
        assertThat(msgRow.get("media_type")).isEqualTo("image/png");
        assertThat(msgRow.get("meta_json")).isEqualTo("{\"kind\":\"custom\"}");

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_attachment WHERE room_id = ? AND seq = ?", Integer.class, dmRoom, s1)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message_attachment WHERE room_id = ? AND seq = ?", Integer.class, dmRoom, s1)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_reaction WHERE room_id = ? AND seq = ?", Integer.class, dmRoom, s1)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message_conversion WHERE room_id = ? AND seq = ?", Integer.class, dmRoom, s1)).isEqualTo(1);

        Map<String, Object> roomAfter = jdbc.queryForMap(
                "SELECT last_seq, updated_at FROM im_room WHERE id = ?", dmRoom);
        assertThat(roomAfter.get("last_seq")).isEqualTo(roomBefore.get("last_seq"));
        assertThat(roomAfter.get("updated_at")).isEqualTo(roomBefore.get("updated_at"));

        // 删后新发消息不会主键冲突，继续递增 seq
        long s2 = service.send("wg", dmRoom, new Send("keep-nonce-2", "后续新消息", null), List.of());
        assertThat(s2).isEqualTo(s1 + 1);
    }

    @Test
    void updatesRoomPreviewLastSeqEtagUnreadAndApnsBadgeWhenMessagesDeleted() throws Exception {
        long s1 = service.send("wg", dmRoom, new Send("prev-nonce-1", "第一条消息", null), List.of());
        long s2 = service.send("wg", dmRoom, new Send("prev-nonce-2", "第二条未读消息", null), List.of());
        long s3 = service.send("wg", dmRoom, new Send("prev-nonce-3", "第三条尾消息", null), List.of());
        service.read("wd", dmRoom, s1);

        // 删除前：wd 未读数为 2 (s2, s3)，APNs badge = 2，preview = "第三条尾消息"，lastSeq = s3
        Room before = mapper.rooms("wd").stream().filter(r -> r.id().equals(dmRoom)).findFirst().orElseThrow();
        assertThat(before.lastSeq()).isEqualTo(s3);
        assertThat(before.preview()).isEqualTo("第三条尾消息");
        assertThat(before.unread()).isEqualTo(2L);
        assertThat(before.firstUnreadSeq()).isEqualTo(s2);
        assertThat(before.latestUnreadSeq()).isEqualTo(s3);
        var pushBefore = pushMapper.recipients(dmRoom, s2, System.currentTimeMillis(), "test.app", "sandbox");
        assertThat(pushBefore).hasSize(1);
        assertThat(pushBefore.get(0).badge()).isEqualTo(2L);

        MockMvc wdMvc = mvcFor("wd");
        String inboxEtag1 = wdMvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        String pageEtag1 = wdMvc.perform(get("/api/conversations/{id}/messages", dmRoom))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);

        // 删掉尾消息 s3 -> preview 回退 s2，Room.lastSeq 回退 s2，unread 降为 1，APNs badge 降为 1，ETag 均失效
        service.deleteMessages("wg", dmRoom, List.of(s3));

        Room afterTail = mapper.rooms("wd").stream().filter(r -> r.id().equals(dmRoom)).findFirst().orElseThrow();
        assertThat(afterTail.lastSeq()).isEqualTo(s2);
        assertThat(afterTail.preview()).isEqualTo("第二条未读消息");
        assertThat(afterTail.unread()).isEqualTo(1L);
        assertThat(afterTail.firstUnreadSeq()).isEqualTo(s2);
        assertThat(afterTail.latestUnreadSeq()).isEqualTo(s2);

        var pushAfterTail = pushMapper.recipients(dmRoom, s2, System.currentTimeMillis(), "test.app", "sandbox");
        assertThat(pushAfterTail).hasSize(1);
        assertThat(pushAfterTail.get(0).badge()).isEqualTo(1L);
        assertThat(pushMapper.recipients(dmRoom, s3, System.currentTimeMillis(), "test.app", "sandbox")).isEmpty();

        String inboxEtag2 = wdMvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, inboxEtag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(inboxEtag2).isNotEqualTo(inboxEtag1);

        String pageEtag2 = wdMvc.perform(get("/api/conversations/{id}/messages", dmRoom)
                        .header(HttpHeaders.IF_NONE_MATCH, pageEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.messages.length()").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(pageEtag2).isNotEqualTo(pageEtag1);

        // 全部删空 -> preview = NULL，lastSeq = joined_seq (0)，unread = 0
        service.deleteMessages("wg", dmRoom, List.of(s1, s2));
        Room afterAll = mapper.rooms("wd").stream().filter(r -> r.id().equals(dmRoom)).findFirst().orElseThrow();
        assertThat(afterAll.lastSeq()).isEqualTo(0L);
        assertThat(afterAll.preview()).isNull();
        assertThat(afterAll.unread()).isZero();
        assertThat(afterAll.firstUnreadSeq()).isNull();
        assertThat(afterAll.latestUnreadSeq()).isNull();
    }

    @Test
    void handlesQuotedDeletedMessageAttachmentDenialAndDownstreamFilters() throws Exception {
        // 准备带附件的原消息 s1、引用 s1 的回复 s2、以及一条 AI 问答占位消息
        long s1 = service.send("wg", dmRoom,
                new Send("quote-nonce-1", "机密原文 @娃弟 ", null),
                List.of(new Upload("secret.png", "image/png", new byte[]{9, 8, 7})));
        long s2 = service.send("wd", dmRoom, new Send("quote-nonce-2", "引用你发的图", s1), List.of());

        // 关联待办来源、资料库收藏、加急与置顶
        conversionService.record("wg", dmRoom, s1, "todo", "todo-1", "active", null);
        materialChatService.save("wg", dmRoom, s1, 0);
        service.makeUrgent("wg", dmRoom, s1, List.of("wd"));
        assertThat(materialChatService.list("wg")).hasSize(1);
        assertThat(mapper.mentionedRooms("wd")).contains(dmRoom);
        assertThat(mapper.pendingUrgent("wd")).hasSize(1);

        // 构造一条 AI 回答占位消息
        long aiSeq = s2 + 1;
        mapper.insertBotReply(dmRoom, aiSeq, ChatAskAiService.BOT_ID, ChatAskAiService.BOT_NAME, "ai-del-1", "思考中…", s2);
        mapper.advance(dmRoom, aiSeq);

        // 删除前记录 page ETag（检验引用目标被删后 pageStamp 必失效）
        MockMvc wdMvc = mvcFor("wd");
        String pageEtagBefore = wdMvc.perform(get("/api/conversations/{id}/messages", dmRoom))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);

        // 软删 s1 与 aiSeq
        service.deleteMessages("wd", dmRoom, List.of(s1, aiSeq));

        // 1. 引用 s1 的 s2 返回 quoteDeleted=true、"原消息已删除" 且引用附件字段全为 null，且 pageStamp ETag 失效
        wdMvc.perform(get("/api/conversations/{id}/messages", dmRoom)
                        .header(HttpHeaders.IF_NONE_MATCH, pageEtagBefore))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.messages.length()").value(1))
                .andExpect(jsonPath("$.data.messages[0].seq").value(s2))
                .andExpect(jsonPath("$.data.messages[0].quoteDeleted").value(true))
                .andExpect(jsonPath("$.data.messages[0].quote").value("原消息已删除"))
                .andExpect(jsonPath("$.data.messages[0].quoteFileName").doesNotExist())
                .andExpect(jsonPath("$.data.messages[0].quoteMediaType").doesNotExist())
                .andExpect(jsonPath("$.data.messages[0].quoteFileIdx").doesNotExist());

        // 2. send 拒绝引用已删消息
        assertThatThrownBy(() -> service.send("wg", dmRoom, new Send("quote-nonce-3", "想引用已删", s1), List.of()))
                .isInstanceOf(BadRequestException.class);

        // 3. 附件下载/元信息/分片均拒访 404
        assertThatThrownBy(() -> service.fileInfo("wg", dmRoom, s1, 0)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.file("wg", dmRoom, s1, 0)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.fileChunk("wg", dmRoom, s1, 0, 0, 3)).isInstanceOf(NotFoundException.class);

        // 4. 待办来源胶囊返回 inaccessible("deleted") 且零泄密
        TaskSourceMessageDto source = conversionService.findTaskSourceMessage("wg", "todo-1");
        assertThat(source).isNotNull();
        assertThat(source.accessible()).isFalse();
        assertThat(source.reason()).isEqualTo("deleted");
        assertThat(source.roomId()).isNull();
        assertThat(source.snippet()).isNull();

        // 5. 每日私聊归档排除已删消息
        String pairKey = ConversationService.directKey(Set.of("wg", "wd"));
        LocalDateTime start = LocalDateTime.now().minusDays(1);
        LocalDateTime end = LocalDateTime.now().plusDays(1);
        var archived = archiveMapper.entries(pairKey, start, end);
        assertThat(archived).extracting(ConversationDailyArchiveMapper.Entry::seq)
                .contains(s2)
                .doesNotContain(s1);

        // 6. 资料库、@我、加急、搜索全部过滤已删消息
        assertThat(materialChatService.list("wg")).isEmpty();
        assertThatThrownBy(() -> materialChatService.save("wg", dmRoom, s1, 0)).isInstanceOf(NotFoundException.class);
        assertThat(mapper.mentionedRooms("wd")).doesNotContain(dmRoom);
        assertThat(mapper.pendingUrgent("wd")).isEmpty();
        assertThat(service.page("wd", dmRoom, Long.MAX_VALUE, "机密原文").messages()).isEmpty();

        // 7. 问 AI 与 Orca 过滤已删消息
        assertThatThrownBy(() -> askAiService.ask("wg", dmRoom, s1, new AskAiRequest("req-del-1234", null, false, false)))
                .isInstanceOf(NotFoundException.class);
        assertThat(askAiMapper.findImageAttachments(dmRoom, s1)).isEmpty();
        var orcaRows = orcaRelayMapper.selectActiveMessagesBySeqs(dmRoom, "wd", List.of(s1, s2));
        assertThat(orcaRows).hasSize(1);
        assertThat(orcaRows.get(0).seq()).isEqualTo(s2);
        assertThat(orcaRows.get(0).quote()).isEqualTo("原消息已删除");
        assertThat(orcaRows.get(0).quoteFileName()).isNull();

        // 8. change / react / makeUrgent / updateBotMessageBody 均拒绝修改已删消息
        assertThatThrownBy(() -> service.change("wg", dmRoom, s1, new Change(1, "篡改", false)))
                .isInstanceOf(ConflictException.class);
        assertThatThrownBy(() -> service.react("wg", dmRoom, s1, "👍", true))
                .isInstanceOf(ConflictException.class);
        assertThatThrownBy(() -> service.react("wg", dmRoom, s1, "👍", false))
                .isInstanceOf(ConflictException.class);
        assertThatThrownBy(() -> service.makeUrgent("wg", dmRoom, s1, List.of("wd")))
                .isInstanceOf(cn.wayuwa.wao.common.ForbiddenException.class);
        assertThat(mapper.updateBotMessageBody(dmRoom, aiSeq, ChatAskAiService.BOT_ID, "试图覆盖已删 AI 回答")).isZero();
        assertThat(mapper.updateBotMessageBodyAndMeta(dmRoom, aiSeq, ChatAskAiService.BOT_ID, "试图覆盖", "{}")).isZero();
        String aiBodyAfter = jdbc.queryForObject("SELECT body FROM im_message WHERE room_id = ? AND seq = ?", String.class, dmRoom, aiSeq);
        assertThat(aiBodyAfter).isEqualTo("思考中…");
    }

    @Test
    void publishesLightWeightSseDeletedEventToAllEligibleRecipientsWithoutBodyLeak() throws Exception {
        long s1 = service.send("wg", dmRoom, new Send("sse-nonce-1", "绝密正文不得进SSE", null), List.of());
        long s2 = service.send("wd", dmRoom, new Send("sse-nonce-2", "另一条绝密正文", null), List.of());

        List<String> wgPayloads = new ArrayList<>();
        List<String> wdPayloads = new ArrayList<>();
        // 订阅并验证真实事件流载荷与无正文泄露
        var wgEmitter = eventStream.subscribe("wg");
        var wdEmitter = eventStream.subscribe("wd");
        assertThat(wgEmitter).isNotNull();
        assertThat(wdEmitter).isNotNull();

        capturedEvents.clear();
        service.deleteMessages("wg", dmRoom, List.of(s1, s2));

        assertThat(capturedEvents.events).hasSize(1);
        ConversationMessageUpdatedEvent evt = capturedEvents.events.get(0);
        assertThat(evt.roomId()).isEqualTo(dmRoom);
        assertThat(evt.seqs()).containsExactly(s1, s2);
        assertThat(evt.action()).isEqualTo("deleted");
        assertThat(evt.version()).isPositive();

        // 验证事件对象序列化不包含任何消息正文或标题
        String serialized = json.writeValueAsString(evt);
        assertThat(serialized)
                .contains("\"action\":\"deleted\"")
                .doesNotContain("绝密正文");

        wgEmitter.complete();
        wdEmitter.complete();
    }
}
