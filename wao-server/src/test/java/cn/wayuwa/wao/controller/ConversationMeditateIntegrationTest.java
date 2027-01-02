package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.MeditateRecord;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatMeditate;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationMeditateIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired ConversationService service;
    @Autowired ConversationMapper mapper;

    @Test void recordMeditateCooldownCrossDayResetEtagAndAccessControl() throws Exception {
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
              recalled BOOLEAN DEFAULT FALSE, meta_json TEXT NULL, deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
              thread_root_seq BIGINT NULL, PRIMARY KEY(room_id, seq)
            )
            """);
        sql.execute("CREATE TABLE im_message_attachment(room_id VARCHAR, seq BIGINT, idx INT, file_name VARCHAR, media_type VARCHAR)");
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

        // 1. 初始态：lastMeditateAt=null、meditateTodayCount=0，不破坏历史字段并保证客户端识别新服务端
        var initialStamp = mapper.inboxPeerStamp("b");
        assertThat(initialStamp.sumMeditateAt()).isZero();
        assertThat(initialStamp.sumMeditateCount()).isZero();
        String initialEtag = mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r' && @.memberId=='a')].lastMeditateAt")
                        .value(org.hamcrest.Matchers.contains((Object) null)))
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r' && @.memberId=='a')].meditateTodayCount")
                        .value(org.hamcrest.Matchers.contains(0)))
                .andReturn().getResponse().getHeader("ETag");

        // 2. 首次打卡成功：返回 lastMeditateAt + todayCount=1，并立即刷新 ETag 与 InboxPeerStamp
        long before = System.currentTimeMillis();
        mvc.perform(post("/api/conversations/r/meditate").contentType("application/json").content("{\"member\":\"a\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.lastMeditateAt").isNumber())
                .andExpect(jsonPath("$.data.todayCount").value(1));

        var afterStamp = mapper.inboxPeerStamp("b");
        assertThat(afterStamp.sumMeditateAt()).isBetween(before, System.currentTimeMillis());
        assertThat(afterStamp.sumMeditateCount()).isEqualTo(1L);
        String afterEtag = mvc.perform(get("/api/conversations").header("If-None-Match", initialEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader("ETag");
        assertThat(afterEtag).isNotEqualTo(initialEtag);
        mvc.perform(get("/api/conversations").header("If-None-Match", afterEtag))
                .andExpect(status().isNotModified());

        // 3. 5 分钟内二次打卡返回 409 Conflict
        assertThatThrownBy(() -> service.recordMeditate("a", "r", new MeditateRecord("a")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("满 5 分钟后可再次记录");

        // 4. 同日满 5 分钟后再次打卡：todayCount 递增为 2；不同私聊与对方各自隔离
        long todayStart = ConversationService.shanghaiDayStartMillis(before);
        long day1First = todayStart + 10 * 3600_000L;
        long day1Second = day1First + 5 * 60_000L;
        sql.update("UPDATE im_participant SET last_meditate_at=?, meditate_day=?, meditate_count=1 WHERE room_id='r' AND member_id='a'",
                day1First, ConversationService.shanghaiDayKey(day1First));
        var second = service.recordMeditateAt("a", "r", new MeditateRecord("a"), day1Second);
        assertThat(second.lastMeditateAt()).isEqualTo(day1Second);
        assertThat(second.todayCount()).isEqualTo(2);
        assertThat(service.recordMeditateAt("b", "r", new MeditateRecord("b"), day1Second).todayCount()).isEqualTo(1);
        assertThat(service.recordMeditateAt("a", "s", new MeditateRecord("a"), day1Second).todayCount()).isEqualTo(1);

        // 5. 跨 Asia/Shanghai 零点：inboxAt 折算 meditateTodayCount=0 且保留 lastMeditateAt，新一天打卡重置为 1
        long nextDayStart = todayStart + 24 * 3600_000L;
        var nextDayInbox = service.inboxAt("b", nextDayStart);
        var aOnNextDay = nextDayInbox.people().stream()
                .filter(p -> p.roomId().equals("r") && p.memberId().equals("a"))
                .findFirst().orElseThrow();
        assertThat(aOnNextDay.lastMeditateAt()).isEqualTo(day1Second);
        assertThat(aOnNextDay.meditateTodayCount()).isZero();

        var nextDayCheckIn = service.recordMeditateAt("a", "r", new MeditateRecord("a"), nextDayStart + 3600_000L);
        assertThat(nextDayCheckIn.todayCount()).isEqualTo(1);

        // 6. 越权、非私聊、已解散会话均拒绝，且不影响 im_room.last_seq
        assertThatThrownBy(() -> service.recordMeditate("b", "r", new MeditateRecord("a"))).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.recordMeditate("c", "r", new MeditateRecord("c"))).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.recordMeditate("a", "g", new MeditateRecord("a"))).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.recordMeditate("a", "d", new MeditateRecord("a"))).isInstanceOf(NotFoundException.class);
        assertThat(sql.queryForObject("SELECT SUM(last_seq) FROM im_room", Long.class)).isZero();

        // 7. 向后兼容：旧 11/12/13 参 Person 构造方法仍可用
        var legacy = new ConversationMapper.Person("r", "a", "甲", 0, 0, null, false, null, null, false, 0L, null, null);
        assertThat(legacy.lastMeditateAt()).isNull();
        assertThat(legacy.meditateTodayCount()).isZero();
    }
}
