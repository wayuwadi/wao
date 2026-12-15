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

import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:presence;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationPresenceIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired ConversationPresence presence;

    @Test void privatePeerSeesActivityUntilOwnerHidesIt() throws Exception {
        sql.execute("""
            CREATE TABLE member_preference(member_id VARCHAR, pref_key VARCHAR, pref_value VARCHAR,
                updated_at TIMESTAMP, PRIMARY KEY(member_id, pref_key))
            """);
        var current = mock(CurrentMember.class);
        var service = mock(ConversationService.class);
        var room = mock(Room.class);
        when(room.id()).thenReturn("direct");
        when(room.direct()).thenReturn(true);
        var id = UUID.randomUUID().toString();
        var peer = new Person("direct", id, "member", 0, 0, null, false, null, null, false, 0);
        when(service.inbox("viewer")).thenReturn(new ConversationService.Inbox(List.of(room), List.of(peer), List.of()));
        var mvc = MockMvcBuilders.standaloneSetup(new ConversationController(service, current, null, null, presence)).build();
        when(current.id(any())).thenReturn(id);
        String path = "/api/conversations/presence";
        mvc.perform(get(path)).andExpect(jsonPath("$.data.mode").value("FULL"));
        when(service.inbox(id)).thenReturn(new ConversationService.Inbox(List.of(), List.of(), List.of()));
        mvc.perform(get("/api/conversations?client=ios")).andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember['" + id + "']").value("MOBILE"))
                .andExpect(jsonPath("$.data.onlineByMember['" + id + "']").value(true));
        when(current.id(any())).thenReturn(id);
        String body = """
            {"member":"%s","window":"%s","state":"COMPUTER","revision":""}
            """.formatted(id, UUID.randomUUID());
        mvc.perform(post(path).contentType("application/json").content(body)).andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember['" + id + "']").value("COMPUTER"))
                .andExpect(jsonPath("$.data.onlineByMember['" + id + "']").value(true));
        when(current.id(any())).thenReturn(id);
        mvc.perform(put(path).contentType("application/json").content("""
            {"member":"%s","mode":"HIDDEN","revision":""}
            """.formatted(id))).andExpect(jsonPath("$.data.mode").value("HIDDEN"));
        mvc.perform(get("/api/conversations?client=ios")).andExpect(status().isOk());
        when(current.id(any())).thenReturn("viewer");
        mvc.perform(get("/api/conversations"))
                .andExpect(jsonPath("$.data.activityByMember").isEmpty())
                .andExpect(jsonPath("$.data.onlineByMember").isEmpty());
    }
}
