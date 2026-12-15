package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.service.ConversationService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatEdit;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationImageEditIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired ConversationService service;

    @Test void appendAcrossRevisionsAndReadBackBothImagesAsRecipient() throws Exception {
        sql.execute("CREATE TABLE im_room(id VARCHAR PRIMARY KEY,last_seq BIGINT,owner_id VARCHAR,direct_key VARCHAR)");
        sql.execute("CREATE TABLE im_participant(room_id VARCHAR,member_id VARCHAR,joined_seq BIGINT,group_admin BOOLEAN)");
        sql.execute("""
            CREATE TABLE im_message(room_id VARCHAR,seq BIGINT,sender_id VARCHAR,revision INT,recalled BOOLEAN,body VARCHAR,
              rich_body VARCHAR,reply_seq BIGINT,file_name VARCHAR,media_type VARCHAR,task_comment_task_id VARCHAR,
              bot_id VARCHAR,bot_name VARCHAR,nonce VARCHAR,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              task_comment_sub_id VARCHAR,task_comment_id VARCHAR,PRIMARY KEY(room_id,seq))
            """);
        sql.execute("CREATE TABLE member(id VARCHAR,name VARCHAR)");
        sql.execute("INSERT INTO member VALUES ('a','示例')");
        sql.execute("CREATE TABLE im_urgent_recipient(room_id VARCHAR, seq BIGINT)");
        sql.execute("CREATE TABLE im_reaction(room_id VARCHAR, seq BIGINT, member_id VARCHAR, emoji VARCHAR, created_at TIMESTAMP)");
        sql.execute("CREATE TABLE im_attachment(room_id VARCHAR,seq BIGINT,payload BLOB,PRIMARY KEY(room_id,seq))");
        sql.execute("""
            CREATE TABLE im_message_attachment(room_id VARCHAR,seq BIGINT,idx INT,file_name VARCHAR,media_type VARCHAR,
              payload BLOB,PRIMARY KEY(room_id,seq,idx))
            """);
        sql.execute("INSERT INTO im_room VALUES('r',1,'a','direct')");
        sql.execute("INSERT INTO im_participant VALUES('r','a',0,false),('r','b',0,false)");
        sql.execute("INSERT INTO im_message(room_id,seq,sender_id,revision,recalled,body) VALUES('r',1,'a',0,false,'文字')");
        var current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("a");
        var mvc = MockMvcBuilders.standaloneSetup(new ConversationController(service,current,null,null,null)).build();
        String url = "/api/conversations/r/messages/1/images";
        String original = "<span data-chat-attachment=\"0\"></span>";
        String edited = "<span data-chat-attachment=\"1\"></span>文字" + original;
        var first = new MockMultipartFile("file","one.png","image/png",new byte[]{1});
        var second = new MockMultipartFile("file","two.gif","image/gif",new byte[]{2,3});
        mvc.perform(multipart(url).file(first).param("revision","0").param("body","文字").param("richBody","文字"+original))
                .andExpect(status().isOk());
        assertThatThrownBy(() -> mvc.perform(multipart(url).file(second).param("revision","0").param("richBody",edited)))
                .hasRootCauseInstanceOf(ConflictException.class);
        mvc.perform(multipart(url).file(second).param("revision","1").param("body","文字").param("richBody",edited))
                .andExpect(status().isOk());
        assertThat(sql.queryForObject("SELECT rich_body FROM im_message WHERE revision=2",String.class)).isEqualTo(edited);
        when(current.id(any())).thenReturn("b");
        assertThat(service.page("b", "r", 2, "two.gif").messages()).hasSize(1);
        assertThat(service.page("b", "r", 1, "two.gif").messages()).isEmpty();
        mvc.perform(get("/api/conversations/r/files/1")).andExpect(content().bytes(first.getBytes()));
        mvc.perform(get("/api/conversations/r/files/1/1")).andExpect(content().bytes(second.getBytes()));
        mvc.perform(get("/api/conversations/r/files/1/1").param("preview", "true"))
                .andExpect(header().string("Cache-Control", "no-store")).andExpect(content().bytes(second.getBytes()));
        byte[] html = ("<!doctype html><title>会议资料</title>" + "x".repeat(3 * 1024 * 1024))
                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
        sql.update("UPDATE im_message SET file_name=?, media_type='application/octet-stream' WHERE seq=1",
                "交流实践分享.html");
        sql.update("UPDATE im_attachment SET payload=? WHERE seq=1", html);
        mvc.perform(get("/api/conversations/r/files/1").accept("application/octet-stream"))
                .andExpect(status().isOk()).andExpect(content().bytes(html))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(header().string("Content-Disposition", org.hamcrest.Matchers.startsWith("attachment")));
        when(current.id(any())).thenReturn("outsider");
        assertThatThrownBy(() -> mvc.perform(get("/api/conversations/r/files/1").param("preview", "true")))
                .hasRootCauseInstanceOf(NotFoundException.class);
        when(current.id(any())).thenReturn("b");
        sql.update("UPDATE im_message SET recalled=true WHERE room_id='r' AND seq=1");
        assertThat(service.page("b", "r", 2, "two.gif").messages()).isEmpty();
        assertThatThrownBy(() -> mvc.perform(get("/api/conversations/r/files/1/1").param("preview", "true")))
                .hasRootCauseInstanceOf(NotFoundException.class);
    }
}
