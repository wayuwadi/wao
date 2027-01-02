package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.ReadyRecord;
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

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatReady;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationReadyIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired ConversationService service;
    @Autowired ConversationMapper mapper;

    @Test void recordOnlyForCurrentParticipantAndReadAsPeer() throws Exception {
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
        sql.execute("""
            INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq,group_admin) VALUES
              ('r','a',0,0,false),('r','b',0,0,false),
              ('g','a',0,0,false),('g','b',0,0,false),
              ('s','a',0,0,false),('s','c',0,0,false)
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

        assertThat(mapper.people("b")).allMatch(p -> p.lastReadyAt() == null);
        mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r' && @.memberId=='a')].lastReadyAt")
                        .value(org.hamcrest.Matchers.contains((Object) null)))
                .andExpect(jsonPath("$.data.people[?(@.roomId=='r' && @.memberId=='a')].lastOfflineAt")
                        .value(org.hamcrest.Matchers.contains((Object) null)));

        long before = System.currentTimeMillis();
        mvc.perform(post("/api/conversations/r/ready").contentType("application/json").content("{\"member\":\"a\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isNumber());

        var people = mapper.people("b");
        assertThat(people).hasSize(4);
        var mine = people.stream().filter(p -> p.roomId().equals("r") && p.memberId().equals("a")).findFirst().orElseThrow();
        assertThat(mine.lastReadyAt()).isBetween(before, System.currentTimeMillis());
        assertThat(people).filteredOn(p -> p != mine).allMatch(p -> p.lastReadyAt() == null);
        assertThat(mapper.people("c")).allMatch(p -> p.lastReadyAt() == null);

        assertThatThrownBy(() -> service.recordReady("a", "r", new ReadyRecord("a")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("已处于就位状态");
        assertThat(sql.queryForObject("SELECT last_ready_at FROM im_participant WHERE room_id='r' AND member_id='a'", Long.class))
                .isEqualTo(mine.lastReadyAt());
        assertThat(service.recordReady("b", "r", new ReadyRecord("b"))).isPositive();
        assertThat(service.recordReady("a", "s", new ReadyRecord("a"))).isPositive();

        // 当日即使已过 5 分钟，只要未下线仍处于有效就位态，禁止二次就位
        long todayNoon = ConversationService.shanghaiDayStartMillis(before) + 12 * 3600_000L;
        long todayEarlier = todayNoon - 10 * 60_000L;
        sql.update("UPDATE im_participant SET last_ready_at=?, last_offline_at=NULL WHERE room_id='r' AND member_id='a'", todayEarlier);
        assertThatThrownBy(() -> service.recordReadyAt("a", "r", new ReadyRecord("a"), todayNoon))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("已处于就位状态");

        // Asia/Shanghai 自然跨日零点重置：昨日 23:59:59 就位未下线，次日 00:00:00 视为未就位，允许重新就位且禁止直接下线
        long todayStart = ConversationService.shanghaiDayStartMillis(before);
        long yesterdayLastSec = todayStart - 1000L;
        sql.update("UPDATE im_participant SET last_ready_at=?, last_offline_at=NULL WHERE room_id='r' AND member_id='a'", yesterdayLastSec);
        assertThat(ConversationService.resolveDirectPresenceState(yesterdayLastSec, null, todayStart))
                .isEqualTo(ConversationService.DirectPresenceState.IDLE);
        assertThatThrownBy(() -> service.recordOfflineAt("a", "r", new ConversationService.OfflineRecord("a"), todayStart))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("尚未就位");
        long reReadyAt = service.recordReadyAt("a", "r", new ReadyRecord("a"), todayStart);
        assertThat(reReadyAt).isEqualTo(todayStart);
        assertThat(ConversationService.resolveDirectPresenceState(reReadyAt, null, todayStart))
                .isEqualTo(ConversationService.DirectPresenceState.READY);

        // 下线后再重新就位应放行
        long offAt = service.recordOfflineAt("a", "r", new ConversationService.OfflineRecord("a"), todayStart + 60_000L);
        assertThat(offAt).isEqualTo(todayStart + 60_000L);
        long nextReadyAt = service.recordReadyAt("a", "r", new ReadyRecord("a"), todayStart + 120_000L);
        assertThat(nextReadyAt).isEqualTo(todayStart + 120_000L);

        assertThatThrownBy(() -> service.recordReady("b", "r", new ReadyRecord("a"))).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.recordReady("c", "r", new ReadyRecord("c"))).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.recordReady("a", "g", new ReadyRecord("a"))).isInstanceOf(BadRequestException.class);
        assertThat(sql.queryForObject("SELECT SUM(last_seq) FROM im_room", Long.class)).isZero();
    }
}
