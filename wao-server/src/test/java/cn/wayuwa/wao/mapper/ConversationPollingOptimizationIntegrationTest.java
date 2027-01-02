package cn.wayuwa.wao.mapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** 用真实 H2 SQL 验证 ConversationMapper.rooms() 合并查询与 /api/conversations、/messages ETag/304 链路。 */
@SpringBootTest(properties =
        "spring.datasource.url=jdbc:h2:mem:convpollingopt;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationPollingOptimizationIntegrationTest {

    @Autowired private ConversationMapper mapper;
    @Autowired private ConversationService service;
    @Autowired private JdbcTemplate jdbc;

    @BeforeEach
    void setupSchema() {
        jdbc.execute("DROP TABLE IF EXISTS im_thread_participant");
        jdbc.execute("DROP TABLE IF EXISTS im_thread_state");
        jdbc.execute("DROP TABLE IF EXISTS im_call_peer");
        jdbc.execute("DROP TABLE IF EXISTS im_ai_ask");
        jdbc.execute("DROP TABLE IF EXISTS im_message_conversion");
        jdbc.execute("DROP TABLE IF EXISTS im_urgent_recipient");
        jdbc.execute("DROP TABLE IF EXISTS im_message_attachment");
        jdbc.execute("DROP TABLE IF EXISTS im_reaction");
        jdbc.execute("DROP TABLE IF EXISTS im_attachment");
        jdbc.execute("DROP TABLE IF EXISTS im_message");
        jdbc.execute("DROP TABLE IF EXISTS im_member_client");
        jdbc.execute("DROP TABLE IF EXISTS im_avatar");
        jdbc.execute("DROP TABLE IF EXISTS im_topic_meta");
        jdbc.execute("DROP TABLE IF EXISTS im_participant");
        jdbc.execute("DROP TABLE IF EXISTS im_room");
        jdbc.execute("DROP TABLE IF EXISTS member");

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
                    UNIQUE (room_id, requester_id, client_request_id), UNIQUE (room_id, answer_seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
        jdbc.execute("""
                CREATE TABLE im_thread_state (
                    room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, title VARCHAR(80) NULL,
                    last_seq BIGINT NOT NULL DEFAULT 0, reply_count INT NOT NULL DEFAULT 0,
                    last_sender_id VARCHAR(64) NULL, last_preview VARCHAR(160) NOT NULL DEFAULT '',
                    updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_thread_participant (
                    room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL,
                    read_seq BIGINT NOT NULL DEFAULT 0, completed_seq BIGINT NULL,
                    archived BOOLEAN NOT NULL DEFAULT FALSE, pinned BOOLEAN NOT NULL DEFAULT FALSE,
                    muted BOOLEAN NOT NULL DEFAULT FALSE, flagged BOOLEAN NOT NULL DEFAULT FALSE,
                    manual_unread BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMP NOT NULL,
                    PRIMARY KEY (room_id, root_seq, member_id)
                )
                """);

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('me','我','我','#4358d6','成员'),('peer','同伴','同','#2c8a5b','成员')");
        jdbc.update("INSERT INTO im_room(id,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r-read','dk1','', 'me', 2, CURRENT_TIMESTAMP),('r-unread',NULL,'研发群','me', 5, CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq,pinned) VALUES ('r-read','me',0,2,FALSE),('r-read','peer',0,2,FALSE),('r-unread','me',0,1,TRUE),('r-unread','peer',0,5,FALSE)");
        // r-read: 已全部已读
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at) VALUES ('r-read',1,'peer','n1','旧消息1',CURRENT_TIMESTAMP),('r-read',2,'peer','n2','已读消息2',CURRENT_TIMESTAMP)");
        // r-unread: seq=1 已读，seq=2 自己发送(不计未读)，seq=3 对方发送(计未读)，seq=4 撤回(不计未读)，seq=5 机器人消息(sender_id=NULL 计未读)
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,recalled) VALUES ('r-unread',1,'peer','u1','已读',CURRENT_TIMESTAMP,FALSE)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,recalled) VALUES ('r-unread',2,'me','u2','我发的',CURRENT_TIMESTAMP,FALSE)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,recalled) VALUES ('r-unread',3,'peer','u3','同伴未读',CURRENT_TIMESTAMP,FALSE)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,recalled) VALUES ('r-unread',4,'peer','u4','已撤回',CURRENT_TIMESTAMP,TRUE)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,bot_id,bot_name,nonce,body,created_at,recalled) VALUES ('r-unread',5,NULL,'b1','通知机器人','u5','构建完成',CURRENT_TIMESTAMP,FALSE)");
    }

    @Test
    void roomsAggregatesUnreadOnlyForUnreadRoomsWithExactBounds() {
        List<ConversationMapper.Room> rooms = mapper.rooms("me");
        assertThat(rooms).hasSize(2);

        ConversationMapper.Room unreadRoom = rooms.get(0);
        assertThat(unreadRoom.id()).isEqualTo("r-unread");
        assertThat(unreadRoom.unread()).isEqualTo(2L);
        assertThat(unreadRoom.firstUnreadSeq()).isEqualTo(3L);
        assertThat(unreadRoom.latestUnreadSeq()).isEqualTo(5L);
        assertThat(unreadRoom.preview()).isEqualTo("构建完成");

        ConversationMapper.Room readRoom = rooms.get(1);
        assertThat(readRoom.id()).isEqualTo("r-read");
        assertThat(readRoom.unread()).isZero();
        assertThat(readRoom.firstUnreadSeq()).isNull();
        assertThat(readRoom.latestUnreadSeq()).isNull();
        assertThat(readRoom.preview()).isEqualTo("已读消息2");
    }

    @Test
    void inboxAndMessagesEndpointsSupportEtag304AndInvalidateOnMutations() throws Exception {
        var current = mock(CurrentMember.class);
        when(current.id(org.mockito.ArgumentMatchers.any())).thenReturn("me");
        var presence = mock(ConversationPresence.class);
        when(presence.refresh("me", List.of("peer"), false))
                .thenReturn(Map.of("peer", ConversationPresence.Activity.ONLINE));

        var mvc = MockMvcBuilders.standaloneSetup(
                new ConversationController(service, current, null, null, presence)).build();

        // 1. Inbox 首次 200 带 ETag 与 private, no-cache
        var inbox1 = mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.rooms[0].unread").value(2))
                .andReturn();
        String inboxEtag = inbox1.getResponse().getHeader(HttpHeaders.ETAG);

        // 2. Inbox 未变更命中 304
        mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, inboxEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, inboxEtag));

        // 3. 标记已读后 Inbox ETag 刷新并返回 200
        service.read("me", "r-unread", 5);
        var inbox2 = mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, inboxEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.rooms[0].unread").value(0))
                .andReturn();
        assertThat(inbox2.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(inboxEtag);

        // 4. 房间消息首次 200 -> 未变更 304 -> 新增表情回应后回到 200
        var page1 = mvc.perform(get("/api/conversations/r-unread/messages"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.messages.length()").value(5))
                .andReturn();
        String pageEtag = page1.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/conversations/r-unread/messages").header(HttpHeaders.IF_NONE_MATCH, pageEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, pageEtag));

        service.react("me", "r-unread", 3, "👍", true);
        var page2 = mvc.perform(get("/api/conversations/r-unread/messages").header(HttpHeaders.IF_NONE_MATCH, pageEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reactions.length()").value(1))
                .andReturn();
        assertThat(page2.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(pageEtag);

        // 5. 记录就位打卡后 Inbox ETag 刷新并返回 updated lastReadyAt
        String inboxEtag2 = inbox2.getResponse().getHeader(HttpHeaders.ETAG);
        long readyAt = service.recordReady("me", "r-read", new ConversationService.ReadyRecord("me"));
        var inbox3 = mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, inboxEtag2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r-read' && @.memberId=='me')].lastReadyAt").value(org.hamcrest.Matchers.contains(readyAt)))
                .andReturn();
        assertThat(inbox3.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(inboxEtag2);

        // 6. 记录下线打卡后 Inbox ETag 刷新并返回 updated lastOfflineAt，且保留原 lastReadyAt
        String inboxEtag3 = inbox3.getResponse().getHeader(HttpHeaders.ETAG);
        long offlineAt = service.recordOffline("me", "r-read", new ConversationService.OfflineRecord("me"));
        var inbox4 = mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, inboxEtag3))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r-read' && @.memberId=='me')].lastOfflineAt").value(org.hamcrest.Matchers.contains(offlineAt)))
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r-read' && @.memberId=='me')].lastReadyAt").value(org.hamcrest.Matchers.contains(readyAt)))
                .andReturn();
        assertThat(inbox4.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(inboxEtag3);
    }
}
