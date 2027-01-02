package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.OfflineRecord;
import cn.wayuwa.wao.service.ConversationService.ReadyRecord;
import cn.wayuwa.wao.service.ConversationService.Send;
import cn.wayuwa.wao.service.IPhonePushService;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatOffline;DB_CLOSE_DELAY=-1;MODE=MySQL")
@RecordApplicationEvents
class ConversationOfflineIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired ConversationService service;
    @Autowired ConversationMapper mapper;
    @Autowired ApplicationEvents events;

    @Test void recordOfflineIndependentlyAndSendPushMessage() throws Exception {
        sql.execute("DROP ALL OBJECTS");
        sql.execute("""
            CREATE TABLE im_room(
              id VARCHAR PRIMARY KEY, room_kind VARCHAR(16) NOT NULL DEFAULT 'group',
              last_seq BIGINT, owner_id VARCHAR, direct_key VARCHAR,
              title VARCHAR DEFAULT '', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              dissolved BOOLEAN DEFAULT FALSE, description VARCHAR DEFAULT '',
              avatar_text VARCHAR DEFAULT '', avatar_color VARCHAR DEFAULT '#4358d6',
              avatar_outline BOOLEAN DEFAULT FALSE, avatar_version BIGINT DEFAULT 0
            )
            """);
        sql.execute("""
            CREATE TABLE im_participant(
              room_id VARCHAR, member_id VARCHAR, joined_seq BIGINT, read_seq BIGINT,
              pinned BOOLEAN DEFAULT FALSE, muted BOOLEAN DEFAULT FALSE,
              flagged BOOLEAN DEFAULT FALSE, label VARCHAR DEFAULT '',
              manual_unread BOOLEAN DEFAULT FALSE, completed_seq BIGINT NULL,
              group_admin BOOLEAN DEFAULT FALSE
            )
            """);
        sql.execute("""
            CREATE TABLE im_message(
              room_id VARCHAR, seq BIGINT, sender_id VARCHAR, bot_id VARCHAR, bot_name VARCHAR,
              nonce VARCHAR, body VARCHAR, reply_seq BIGINT, file_name VARCHAR, media_type VARCHAR,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, revision INT DEFAULT 0,
              recalled BOOLEAN DEFAULT FALSE, rich_body CLOB NULL,
              task_comment_task_id VARCHAR(32) NULL, task_comment_sub_id VARCHAR(64) NULL,
              task_comment_id VARCHAR(64) NULL, next_attachment_idx INT DEFAULT 0, meta_json TEXT NULL,
              deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
              thread_root_seq BIGINT NULL, PRIMARY KEY(room_id, seq)
            )
            """);
        sql.execute("CREATE TABLE im_message_attachment(room_id VARCHAR, seq BIGINT, idx INT, file_name VARCHAR, media_type VARCHAR)");
        sql.execute("CREATE TABLE im_attachment(room_id VARCHAR, seq BIGINT, payload BLOB)");
        sql.execute("CREATE TABLE im_reaction(room_id VARCHAR, seq BIGINT, member_id VARCHAR, emoji VARCHAR, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
        sql.execute("CREATE TABLE im_urgent_recipient(room_id VARCHAR, seq BIGINT, member_id VARCHAR, acknowledged_at TIMESTAMP NULL)");
        sql.execute("CREATE TABLE im_call_peer(room_id VARCHAR, member_id VARCHAR, endpoint VARCHAR, video BOOLEAN, expires_at TIMESTAMP)");
        sql.execute("CREATE TABLE member(id VARCHAR, name VARCHAR)");
        sql.execute("CREATE TABLE im_avatar(member_id VARCHAR, version BIGINT)");
        sql.execute("CREATE TABLE im_member_client(member_id VARCHAR, client_version VARCHAR, client_platform VARCHAR, updated_at TIMESTAMP)");
        sql.execute("CREATE TABLE im_thread_state(room_id VARCHAR NOT NULL, root_seq BIGINT NOT NULL, title VARCHAR(80) NULL, last_seq BIGINT NOT NULL DEFAULT 0, reply_count INT NOT NULL DEFAULT 0, last_sender_id VARCHAR(64) NULL, last_preview VARCHAR(160) NOT NULL DEFAULT '', updated_at TIMESTAMP NOT NULL, PRIMARY KEY(room_id, root_seq))");
        sql.execute("CREATE TABLE im_thread_participant(room_id VARCHAR NOT NULL, root_seq BIGINT NOT NULL, member_id VARCHAR NOT NULL, read_seq BIGINT NOT NULL DEFAULT 0, completed_seq BIGINT NULL, archived BOOLEAN NOT NULL DEFAULT FALSE, pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE, flagged BOOLEAN NOT NULL DEFAULT FALSE, manual_unread BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMP NOT NULL, PRIMARY KEY(room_id, root_seq, member_id))");
        sql.execute("INSERT INTO member VALUES ('a','甲'),('b','乙'),('c','丙')");
        sql.execute("INSERT INTO im_room(id,last_seq,owner_id,direct_key) VALUES ('r',0,'a','ab'),('g',0,'a',NULL),('s',0,'a','ac')");
        sql.execute("INSERT INTO im_room(id,last_seq,owner_id,direct_key,dissolved) VALUES ('d',0,'a','ad',TRUE)");
        sql.execute("""
            INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq,group_admin) VALUES
              ('r','a',0,0,false),('r','b',0,0,false),
              ('g','a',0,0,false),('g','b',0,0,false),
              ('s','a',0,0,false),('s','c',0,0,false),
              ('d','a',0,0,false)
            """);
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V238__direct_chat_water.sql"),
                new ClassPathResource("db/migration/V249__direct_chat_ready.sql"),
                new ClassPathResource("db/migration/V253__direct_chat_offline.sql"),
                new ClassPathResource("db/migration/V256__direct_chat_meditate.sql"))
                .execute(sql.getDataSource());

        var current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("a");
        var presence = mock(ConversationPresence.class);
        when(presence.refresh(anyString(), anyList(), anyBoolean())).thenReturn(Map.of());
        var mvc = MockMvcBuilders.standaloneSetup(new ConversationController(service, current, null, null, presence)).build();

        assertThat(mapper.people("b")).allMatch(p -> p.lastOfflineAt() == null);
        mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r' && @.memberId=='a')].lastOfflineAt")
                        .value(org.hamcrest.Matchers.contains((Object) null)));

        // 未就位态下不能直接下线
        assertThatThrownBy(() -> service.recordOffline("a", "r", new OfflineRecord("a")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("尚未就位");

        // 先就位，再下线，记录保留 lastReadyAt 且更新 lastOfflineAt
        long before = System.currentTimeMillis();
        mvc.perform(post("/api/conversations/r/ready").contentType("application/json").content("{\"member\":\"a\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isNumber());
        mvc.perform(post("/api/conversations/r/offline").contentType("application/json").content("{\"member\":\"a\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isNumber());

        var people = mapper.people("b");
        var mine = people.stream().filter(p -> p.roomId().equals("r") && p.memberId().equals("a")).findFirst().orElseThrow();
        assertThat(mine.lastReadyAt()).isBetween(before, System.currentTimeMillis());
        assertThat(mine.lastOfflineAt()).isGreaterThanOrEqualTo(mine.lastReadyAt());
        assertThat(people).filteredOn(p -> p != mine).allMatch(p -> p.lastOfflineAt() == null);
        assertThat(mapper.people("c")).allMatch(p -> p.lastOfflineAt() == null);

        // 下线后重复下线被互斥拦截（即使超过 5 分钟也禁止重复下线）
        assertThatThrownBy(() -> service.recordOffline("a", "r", new OfflineRecord("a")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("已处于下线状态");
        assertThatThrownBy(() -> service.recordOfflineAt("a", "r", new OfflineRecord("a"), mine.lastOfflineAt() + 10 * 60_000L))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("已处于下线状态");

        // 从下线重新就位应成功，并保留原 lastOfflineAt，且 lastReadyAt > lastOfflineAt；随后再次就位被拦截
        mvc.perform(post("/api/conversations/r/ready").contentType("application/json").content("{\"member\":\"a\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isNumber());
        var mineAfterReady = mapper.people("b").stream()
                .filter(p -> p.roomId().equals("r") && p.memberId().equals("a")).findFirst().orElseThrow();
        assertThat(mineAfterReady.lastOfflineAt()).isEqualTo(mine.lastOfflineAt());
        assertThat(mineAfterReady.lastReadyAt()).isGreaterThan(mine.lastOfflineAt());

        assertThatThrownBy(() -> service.recordReady("a", "r", new ReadyRecord("a")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("已处于就位状态");

        // 另一成员 b 与另一私聊 s 各自独立互斥流转
        assertThat(service.recordReady("b", "r", new ReadyRecord("b"))).isPositive();
        assertThat(service.recordOffline("b", "r", new OfflineRecord("b"))).isPositive();
        assertThatThrownBy(() -> service.recordOffline("b", "r", new OfflineRecord("b")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("已处于下线状态");
        assertThat(service.recordReady("a", "s", new ReadyRecord("a"))).isPositive();
        assertThat(service.recordOffline("a", "s", new OfflineRecord("a"))).isPositive();

        // a 在 r 中重新就位后可再次下线
        assertThat(service.recordOffline("a", "r", new OfflineRecord("a"))).isGreaterThanOrEqualTo(mineAfterReady.lastReadyAt());

        // 权限与边界校验。
        assertThatThrownBy(() -> service.recordOffline("b", "r", new OfflineRecord("a"))).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.recordOffline("c", "r", new OfflineRecord("c"))).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.recordOffline("a", "g", new OfflineRecord("a"))).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.recordOffline("a", "d", new OfflineRecord("a"))).isInstanceOf(NotFoundException.class);
        assertThat(sql.queryForObject("SELECT SUM(last_seq) FROM im_room", Long.class)).isZero();

        // 消息、预览与 APNs 推送事件（注：撤回的 multi-table DELETE 为 MySQL 语法，由 ConversationServiceTest 覆盖；此处验证消息与推送）。
        String body = "[下线] 我下线了，收工休息啦～";
        long seq = service.send("a", "r", new Send("offline-msg-1", body, null), List.of());
        assertThat(seq).isEqualTo(1L);
        var roomForPeer = mapper.rooms("b").stream().filter(rm -> rm.id().equals("r")).findFirst().orElseThrow();
        assertThat(roomForPeer.preview()).isEqualTo(body);
        assertThat(events.stream(IPhonePushService.Message.class).toList())
                .contains(new IPhonePushService.Message("r", 1L));

        sql.update("UPDATE im_message SET recalled=TRUE WHERE room_id='r' AND seq=1");
        var roomAfterRecall = mapper.rooms("b").stream().filter(rm -> rm.id().equals("r")).findFirst().orElseThrow();
        assertThat(roomAfterRecall.preview()).isEqualTo("消息已撤回");
    }
}
