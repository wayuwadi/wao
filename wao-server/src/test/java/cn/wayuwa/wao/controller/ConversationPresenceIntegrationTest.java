package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:presence;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationPresenceIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired ConversationPresence presence;

    @Test void privatePeerSeesMultiDevicePresenceTimesAndExplicitOfflineUntilOwnerHidesIt() throws Exception {
        sql.execute("DROP TABLE IF EXISTS im_member_presence");
        sql.execute("DROP TABLE IF EXISTS member_preference");
        sql.execute("""
            CREATE TABLE member_preference(member_id VARCHAR(32), pref_key VARCHAR(64), pref_value VARCHAR(255),
                updated_at TIMESTAMP, PRIMARY KEY(member_id, pref_key))
            """);
        sql.execute("""
            CREATE TABLE im_member_presence(
                member_id VARCHAR(32) PRIMARY KEY,
                online_since BIGINT NULL DEFAULT NULL,
                previous_online_at BIGINT NULL DEFAULT NULL,
                last_online_at BIGINT NULL DEFAULT NULL,
                last_platform VARCHAR(16) NULL DEFAULT NULL,
                last_seen_at BIGINT NULL DEFAULT NULL,
                updated_at TIMESTAMP NOT NULL
            )
            """);
        var current = mock(CurrentMember.class);
        var service = mock(ConversationService.class);
        var room = mock(Room.class);
        when(room.id()).thenReturn("direct");
        when(room.direct()).thenReturn(true);
        var id = UUID.randomUUID().toString().substring(0, 16);
        var peer = new Person("direct", id, "member", 0, 0, null, false, null, null, false, 0);
        when(service.inbox("viewer")).thenReturn(new ConversationService.Inbox(List.of(room), List.of(peer), List.of()));
        var mvc = MockMvcBuilders.standaloneSetup(new ConversationController(service, current, null, null, presence)).build();
        when(current.id(any())).thenReturn(id);
        String path = "/api/conversations/presence";
        mvc.perform(get(path)).andExpect(jsonPath("$.data.mode").value("FULL"));

        // 0. Legacy browser web heartbeat & browser poll are silently ignored (HTTP 200, member stays offline)
        when(service.inbox(id)).thenReturn(new ConversationService.Inbox(List.of(), List.of(), List.of()));
        UUID webWindow = UUID.randomUUID();
        mvc.perform(post(path)
                .header("X-WAO-Client-Platform", "web")
                .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0")
                .contentType("application/json")
                .content("""
                    {"member":"%s","window":"%s","state":"WAO","revision":"","deviceId":"web-test-1","platform":"web"}
                    """.formatted(id, webWindow)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("FULL"));
        mvc.perform(get("/api/conversations")
                .header("X-WAO-Client-Platform", "web")
                .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0"))
                .andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember['" + id + "']").value("OFFLINE"))
                .andExpect(jsonPath("$.data.onlineByMember['" + id + "']").value(false))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].online").value(false))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].devices.length()").value(0));

        // 1. Legacy iOS poll -> online on ios
        when(current.id(any())).thenReturn(id);
        mvc.perform(get("/api/conversations?client=ios").header("X-WAO-Device-Id", "ios-test-1"))
                .andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember['" + id + "']").value("MOBILE"))
                .andExpect(jsonPath("$.data.onlineByMember['" + id + "']").value(true))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].online").value(true))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].onlineSince").isNotEmpty())
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].devices[0].platform").value("ios"))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].devices[0].label").value("iOS 手机"));

        // 2. Second device (Mac desktop) heartbeat -> both ios & mac visible; concurrent legacy web offline/heartbeat ignored
        when(current.id(any())).thenReturn(id);
        UUID macWindow = UUID.randomUUID();
        String body = """
            {"member":"%s","window":"%s","state":"COMPUTER","revision":"","deviceId":"mac-test-1","platform":"mac"}
            """.formatted(id, macWindow);
        mvc.perform(post(path).contentType("application/json").content(body)).andExpect(status().isOk());
        mvc.perform(post(path + "/offline")
                .header("X-WAO-Client-Platform", "web")
                .contentType("application/json")
                .content("""
                    {"member":"%s","window":"%s","deviceId":"web-test-1","platform":"web"}
                    """.formatted(id, webWindow)))
                .andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember['" + id + "']").value("COMPUTER"))
                .andExpect(jsonPath("$.data.onlineByMember['" + id + "']").value(true))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].devices.length()").value(2))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].devices[0].platform").value("ios"))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].devices[1].platform").value("mac"));

        // 3. Explicit offline for both devices -> immediately offline with lastOnlineAt & lastPlatform persisted in H2!
        when(current.id(any())).thenReturn(id);
        mvc.perform(post(path + "/offline").contentType("application/json")
                .content("""
                    {"member":"%s","deviceId":"ios-test-1","platform":"ios"}
                    """.formatted(id)))
                .andExpect(status().isOk());
        mvc.perform(post(path + "/offline").contentType("application/json")
                .content("""
                    {"member":"%s","window":"%s","deviceId":"mac-test-1","platform":"mac"}
                    """.formatted(id, macWindow)))
                .andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember['" + id + "']").value("OFFLINE"))
                .andExpect(jsonPath("$.data.onlineByMember['" + id + "']").value(false))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].online").value(false))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].lastOnlineAt").isNotEmpty())
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].lastPlatform").value("mac"))
                .andExpect(jsonPath("$.data.presenceByMember['" + id + "'].devices.length()").value(0));

        Integer persistedRows = sql.queryForObject(
                "SELECT COUNT(*) FROM im_member_presence WHERE member_id = ? AND last_online_at IS NOT NULL AND last_platform = 'mac'",
                Integer.class, id);
        assertThat(persistedRows).isEqualTo(1);

        // 4. Privacy HIDDEN masks everything immediately
        when(current.id(any())).thenReturn(id);
        mvc.perform(put(path).contentType("application/json").content("""
            {"member":"%s","mode":"HIDDEN","revision":""}
            """.formatted(id))).andExpect(jsonPath("$.data.mode").value("HIDDEN"));
        mvc.perform(get("/api/conversations?client=ios")).andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember").isEmpty())
                .andExpect(jsonPath("$.data.onlineByMember").isEmpty())
                .andExpect(jsonPath("$.data.presenceByMember").isEmpty());
    }
}
