package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.WaterRecord;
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

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatWater;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationWaterIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired ConversationService service;
    @Autowired ConversationMapper mapper;

    @Test void recordOnlyForCurrentParticipantAndReadAsPeer() throws Exception {
        sql.execute("CREATE TABLE im_room(id VARCHAR PRIMARY KEY,room_kind VARCHAR(16) NOT NULL DEFAULT 'group',last_seq BIGINT,owner_id VARCHAR,direct_key VARCHAR,dissolved BOOLEAN DEFAULT FALSE)");
        sql.execute("CREATE TABLE im_participant(room_id VARCHAR,member_id VARCHAR,joined_seq BIGINT,read_seq BIGINT,group_admin BOOLEAN)");
        sql.execute("CREATE TABLE member(id VARCHAR,name VARCHAR)");
        sql.execute("CREATE TABLE im_avatar(member_id VARCHAR,version BIGINT)");
        sql.execute("CREATE TABLE im_member_client(member_id VARCHAR,client_version VARCHAR,client_platform VARCHAR)");
        sql.execute("INSERT INTO member VALUES ('a','甲'),('b','乙'),('c','丙')");
        sql.execute("INSERT INTO im_room(id,last_seq,owner_id,direct_key) VALUES ('r',0,'a','ab'),('g',0,'a',NULL),('s',0,'a','ac')");
        sql.execute("""
            INSERT INTO im_participant VALUES ('r','a',0,0,false),('r','b',0,0,false),
              ('g','a',0,0,false),('g','b',0,0,false),('s','a',0,0,false),('s','c',0,0,false)
            """);
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V238__direct_chat_water.sql"),
                new ClassPathResource("db/migration/V249__direct_chat_ready.sql"),
                new ClassPathResource("db/migration/V253__direct_chat_offline.sql"),
                new ClassPathResource("db/migration/V256__direct_chat_meditate.sql"))
                .execute(sql.getDataSource());

        var current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("a");
        var mvc = MockMvcBuilders.standaloneSetup(new ConversationController(service, current, null, null, null)).build();
        long before = System.currentTimeMillis();
        mvc.perform(post("/api/conversations/r/water").contentType("application/json").content("{\"member\":\"a\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data").isNumber());
        var people = mapper.people("b");
        assertThat(people).hasSize(4);
        var mine = people.stream().filter(p -> p.roomId().equals("r") && p.memberId().equals("a")).findFirst().orElseThrow();
        assertThat(mine.lastWaterAt()).isBetween(before, System.currentTimeMillis());
        assertThat(people).filteredOn(p -> p != mine).allMatch(p -> p.lastWaterAt() == 0);
        assertThat(mapper.people("c")).allMatch(p -> p.lastWaterAt() == 0);
        assertThatThrownBy(() -> service.recordWater("a", "r", new WaterRecord("a")))
                .isInstanceOf(ConflictException.class);
        assertThat(sql.queryForObject("SELECT last_water_at FROM im_participant WHERE room_id='r' AND member_id='a'", Long.class))
                .isEqualTo(mine.lastWaterAt());
        assertThat(service.recordWater("b", "r", new WaterRecord("b"))).isPositive();
        assertThat(service.recordWater("a", "s", new WaterRecord("a"))).isPositive();
        sql.update("UPDATE im_participant SET last_water_at=? WHERE room_id='r' AND member_id='a'", before - 300_000L);
        assertThat(service.recordWater("a", "r", new WaterRecord("a"))).isGreaterThanOrEqualTo(before);
        assertThatThrownBy(() -> service.recordWater("b","r",new WaterRecord("a"))).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.recordWater("c","r",new WaterRecord("c"))).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.recordWater("a","g",new WaterRecord("a"))).isInstanceOf(BadRequestException.class);
        assertThat(sql.queryForObject("SELECT SUM(last_seq) FROM im_room", Long.class)).isZero();
    }
}
