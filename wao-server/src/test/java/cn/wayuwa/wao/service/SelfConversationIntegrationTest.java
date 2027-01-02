package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 自我对话空间真实 SQL / MyBatis / MockMvc 全链路回归测试：
 * 覆盖 POST /api/conversations/self 幂等建房、Room/Access @AutomapConstructor 映射、
 * /api/conversations 与 /bots /messages /water 边界及 405 规范异常映射。
 */
@SpringBootTest(properties =
        "spring.datasource.url=jdbc:h2:mem:selfchatint;DB_CLOSE_DELAY=-1;MODE=MySQL")
class SelfConversationIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationMapper mapper;
    @Autowired private ConversationService service;
    @Autowired private ObjectMapper json;

    private MockMvc mvc;

    @BeforeEach
    void setupSchema() {
        jdbc.execute("DROP TABLE IF EXISTS im_call_peer");
        jdbc.execute("DROP TABLE IF EXISTS im_ai_ask");
        jdbc.execute("DROP TABLE IF EXISTS im_message_conversion");
        jdbc.execute("DROP TABLE IF EXISTS im_urgent_recipient");
        jdbc.execute("DROP TABLE IF EXISTS im_message_attachment");
        jdbc.execute("DROP TABLE IF EXISTS im_reaction");
        jdbc.execute("DROP TABLE IF EXISTS im_attachment");
        jdbc.execute("DROP TABLE IF EXISTS im_message");
        jdbc.execute("DROP TABLE IF EXISTS im_bot");
        jdbc.execute("DROP TABLE IF EXISTS im_member_client");
        jdbc.execute("DROP TABLE IF EXISTS im_avatar");
        jdbc.execute("DROP TABLE IF EXISTS im_participant");
        jdbc.execute("DROP TABLE IF EXISTS im_room");
        jdbc.execute("DROP TABLE IF EXISTS member");

        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("""
                CREATE TABLE im_room (
                    id CHAR(32) PRIMARY KEY,
                    room_kind VARCHAR(16) NOT NULL DEFAULT 'group',
                    direct_key CHAR(64) UNIQUE,
                    title VARCHAR(80) NOT NULL,
                    owner_id VARCHAR(32) NOT NULL,
                    last_seq BIGINT NOT NULL DEFAULT 0,
                    updated_at TIMESTAMP NOT NULL,
                    dissolved BOOLEAN NOT NULL DEFAULT FALSE,
                    announcement TEXT NULL,
                    description VARCHAR(256) NOT NULL DEFAULT '',
                    avatar_text VARCHAR(12) NOT NULL DEFAULT '',
                    avatar_color CHAR(7) NOT NULL DEFAULT '#4989ff',
                    avatar_outline BOOLEAN NOT NULL DEFAULT FALSE,
                    avatar_png BLOB NULL,
                    avatar_version BIGINT NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_participant (
                    room_id CHAR(32) NOT NULL,
                    member_id VARCHAR(32) NOT NULL,
                    joined_seq BIGINT NOT NULL,
                    read_seq BIGINT NOT NULL,
                    pinned BOOLEAN NOT NULL DEFAULT FALSE,
                    muted BOOLEAN NOT NULL DEFAULT FALSE,
                    flagged BOOLEAN NOT NULL DEFAULT FALSE,
                    label VARCHAR(40) NOT NULL DEFAULT '',
                    manual_unread BOOLEAN NOT NULL DEFAULT FALSE,
                    completed_seq BIGINT NULL,
                    group_admin BOOLEAN NOT NULL DEFAULT FALSE,
                    last_water_at BIGINT NOT NULL DEFAULT 0,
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
                    id CHAR(32) PRIMARY KEY,
                    room_id CHAR(32) NOT NULL,
                    name VARCHAR(60) NOT NULL,
                    token_hash CHAR(64) NOT NULL UNIQUE,
                    description VARCHAR(256) NOT NULL DEFAULT '',
                    avatar_color CHAR(7) NOT NULL DEFAULT '#7957ed',
                    avatar_png BLOB NULL,
                    avatar_version BIGINT NOT NULL DEFAULT 0,
                    token_cipher VARBINARY(128) NULL,
                    token_nonce BINARY(12) NULL,
                    bot_kind VARCHAR(24) NOT NULL DEFAULT 'webhook',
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
                    room_id CHAR(32) NOT NULL,
                    seq BIGINT NOT NULL,
                    sender_id VARCHAR(32) NULL,
                    bot_id CHAR(32) NULL,
                    bot_name VARCHAR(60) NULL,
                    nonce VARCHAR(64) NOT NULL,
                    body TEXT NOT NULL,
                    reply_seq BIGINT NULL,
                    file_name VARCHAR(255) NULL,
                    media_type VARCHAR(64) NULL,
                    created_at TIMESTAMP NOT NULL,
                    revision INT NOT NULL DEFAULT 0,
                    recalled BOOLEAN NOT NULL DEFAULT FALSE,
                    rich_body CLOB NULL,
                    task_comment_task_id VARCHAR(32) NULL,
                    task_comment_sub_id VARCHAR(64) NULL,
                    task_comment_id VARCHAR(64) NULL,
                    next_attachment_idx INT NOT NULL DEFAULT 0,
                    meta_json TEXT NULL,
                    deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
                    thread_root_seq BIGINT NULL, PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id CHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id CHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id CHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id CHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_thread_state (room_id CHAR(32) NOT NULL, root_seq BIGINT NOT NULL, title VARCHAR(80) NULL, last_seq BIGINT NOT NULL DEFAULT 0, reply_count INT NOT NULL DEFAULT 0, last_sender_id VARCHAR(64) NULL, last_preview VARCHAR(160) NOT NULL DEFAULT '', updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq))");
        jdbc.execute("CREATE TABLE im_thread_participant (room_id CHAR(32) NOT NULL, root_seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, read_seq BIGINT NOT NULL DEFAULT 0, completed_seq BIGINT NULL, archived BOOLEAN NOT NULL DEFAULT FALSE, pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE, flagged BOOLEAN NOT NULL DEFAULT FALSE, manual_unread BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq, member_id))");
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY, room_id CHAR(32) NOT NULL, seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE (room_id, seq, kind, target_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_ai_ask (
                    id VARCHAR(32) PRIMARY KEY, room_id CHAR(32) NOT NULL, target_seq BIGINT NOT NULL,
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
        jdbc.execute("CREATE TABLE im_call_peer (room_id CHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('wg','娃哥','哥','#4358d6','管理员'),('wd','娃弟','弟','#2c8a5b','管理员')");
        jdbc.update("""
                INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES
                ('pair0000000000000000000000000001','direct','pairkey000000000000000000000000000000000000000000000000000000001','','wg',0,CURRENT_TIMESTAMP),
                ('grp00000000000000000000000000001','group',NULL,'研发群','wg',0,CURRENT_TIMESTAMP)
                """);
        jdbc.update("""
                INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES
                ('pair0000000000000000000000000001','wg',0,0),
                ('pair0000000000000000000000000001','wd',0,0),
                ('grp00000000000000000000000000001','wg',0,0),
                ('grp00000000000000000000000000001','wd',0,0)
                """);

        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("wg");
        ConversationPresence presence = mock(ConversationPresence.class);
        when(presence.refresh(any(), any(List.class), any(Boolean.class))).thenReturn(Map.of());
        mvc = MockMvcBuilders.standaloneSetup(new ConversationController(service, current, null, null, presence))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void ensureSelfChatWorksEndToEndAcrossMyBatisRoomsAccessBotsMessagesAndGuards() throws Exception {
        // 1. POST /api/conversations/self 首次建房与二次幂等返回同一 32 位房间 ID
        String firstBody = mvc.perform(post("/api/conversations/self"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andReturn().getResponse().getContentAsString();
        String selfId = json.readTree(firstBody).path("data").asText();
        assertThat(selfId).hasSize(32);

        String secondBody = mvc.perform(post("/api/conversations/self"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(json.readTree(secondBody).path("data").asText()).isEqualTo(selfId);

        Integer participantCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_participant WHERE room_id=?", Integer.class, selfId);
        assertThat(participantCount).isEqualTo(1);

        // 2. 真实 SQL 验证 ConversationMapper.access 与 rooms 的 @AutomapConstructor 布尔映射
        Access selfAccess = mapper.access(selfId, "wg");
        assertThat(selfAccess).isNotNull();
        assertThat(selfAccess.direct()).isTrue();
        assertThat(selfAccess.selfChat()).isTrue();
        assertThat(selfAccess.roomKind()).isEqualTo("direct");

        Access pairAccess = mapper.access("pair0000000000000000000000000001", "wg");
        assertThat(pairAccess).isNotNull();
        assertThat(pairAccess.direct()).isTrue();
        assertThat(pairAccess.selfChat()).isFalse();

        List<Room> rooms = mapper.rooms("wg");
        Room selfRoom = rooms.stream().filter(r -> r.id().equals(selfId)).findFirst().orElseThrow();
        Room pairRoom = rooms.stream().filter(r -> r.id().equals("pair0000000000000000000000000001")).findFirst().orElseThrow();
        Room groupRoom = rooms.stream().filter(r -> r.id().equals("grp00000000000000000000000000001")).findFirst().orElseThrow();
        assertThat(selfRoom.direct()).isTrue();
        assertThat(selfRoom.isSelfChat()).isTrue();
        assertThat(pairRoom.direct()).isTrue();
        assertThat(pairRoom.isSelfChat()).isFalse();
        assertThat(groupRoom.direct()).isFalse();
        assertThat(groupRoom.isSelfChat()).isFalse();

        // 3. GET /api/conversations 序列化 isSelfChat=true，且允许读取分身列表与发送消息
        String inboxBody = mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        JsonNode inboxRooms = json.readTree(inboxBody).path("data").path("rooms");
        boolean foundSelfJson = false;
        for (JsonNode node : inboxRooms) {
            if (selfId.equals(node.path("id").asText())) {
                foundSelfJson = true;
                assertThat(node.path("isSelfChat").asBoolean()).isTrue();
                assertThat(node.path("direct").asBoolean()).isTrue();
            }
        }
        assertThat(foundSelfJson).isTrue();

        mvc.perform(get("/api/conversations/{id}/bots", selfId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data").isArray());

        mvc.perform(post("/api/conversations/{id}/messages", selfId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"nonce\":\"self-msg-0001\",\"body\":\"随手记一条灵感\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(1));

        mvc.perform(get("/api/conversations/{id}/messages", selfId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.messages[0].body").value("随手记一条灵感"));

        // 4. 自我空间拦截双人节奏接口（400），且不支持的方法返回 405 而非 500
        mvc.perform(post("/api/conversations/{id}/water", selfId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"member\":\"wg\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(40000));

        mvc.perform(put("/api/conversations/self"))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value(40500));

        // 5. 仅剩单成员的普通双人私聊（direct_key 非本人单人哈希）不得误判为 selfChat
        jdbc.update("""
                INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES
                ('lone0000000000000000000000000001','direct','pairkey000000000000000000000000000000000000000000000000000000002','','wg',0,CURRENT_TIMESTAMP)
                """);
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('lone0000000000000000000000000001','wg',0,0)");
        Access lonePairAccess = mapper.access("lone0000000000000000000000000001", "wg");
        assertThat(lonePairAccess).isNotNull();
        assertThat(lonePairAccess.direct()).isTrue();
        assertThat(lonePairAccess.selfChat()).isFalse();
        Room lonePairRoom = mapper.rooms("wg").stream()
                .filter(r -> r.id().equals("lone0000000000000000000000000001"))
                .findFirst().orElseThrow();
        assertThat(lonePairRoom.direct()).isTrue();
        assertThat(lonePairRoom.isSelfChat()).isFalse();
    }
}
