package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.service.ConversationService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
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
    @Autowired ConversationMapper mapper;

    @Test void appendAcrossRevisionsAndReadBackBothImagesAsRecipient() throws Exception {
        sql.execute("DROP ALL OBJECTS");
        sql.execute("CREATE TABLE im_room(id VARCHAR PRIMARY KEY,room_kind VARCHAR(16) NOT NULL DEFAULT 'group',last_seq BIGINT,owner_id VARCHAR,direct_key VARCHAR,title VARCHAR,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,dissolved BOOLEAN DEFAULT FALSE,description VARCHAR,avatar_text VARCHAR,avatar_color VARCHAR,avatar_outline BOOLEAN DEFAULT FALSE,avatar_version BIGINT DEFAULT 0)");
        sql.execute("CREATE TABLE im_participant(room_id VARCHAR,member_id VARCHAR,joined_seq BIGINT,read_seq BIGINT DEFAULT 0,pinned BOOLEAN DEFAULT FALSE,muted BOOLEAN DEFAULT FALSE,flagged BOOLEAN DEFAULT FALSE,label VARCHAR,manual_unread BOOLEAN DEFAULT FALSE,completed_seq BIGINT,group_admin BOOLEAN DEFAULT FALSE)");
        sql.execute("""
            CREATE TABLE im_message(room_id VARCHAR,seq BIGINT,sender_id VARCHAR,revision INT,recalled BOOLEAN,body VARCHAR,
              rich_body VARCHAR,reply_seq BIGINT,file_name VARCHAR,media_type VARCHAR,task_comment_task_id VARCHAR,
              bot_id VARCHAR,bot_name VARCHAR,nonce VARCHAR,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              task_comment_sub_id VARCHAR,task_comment_id VARCHAR,next_attachment_idx INT NOT NULL DEFAULT 0,
              meta_json TEXT NULL,
              deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
              thread_root_seq BIGINT NULL, PRIMARY KEY(room_id,seq))
            """);
        sql.execute("CREATE TABLE member(id VARCHAR,name VARCHAR)");
        sql.execute("INSERT INTO member VALUES ('a','示例')");
        sql.execute("CREATE TABLE im_urgent_recipient(room_id VARCHAR, seq BIGINT)");
        sql.execute("CREATE TABLE im_reaction(room_id VARCHAR, seq BIGINT, member_id VARCHAR, emoji VARCHAR, created_at TIMESTAMP)");
        sql.execute("CREATE TABLE im_message_pin(room_id VARCHAR, seq BIGINT)");
        sql.execute("CREATE TABLE im_attachment(room_id VARCHAR,seq BIGINT,payload BLOB,PRIMARY KEY(room_id,seq))");
        sql.execute("""
            CREATE TABLE im_message_attachment(room_id VARCHAR,seq BIGINT,idx INT,file_name VARCHAR,media_type VARCHAR,
              payload BLOB,PRIMARY KEY(room_id,seq,idx))
            """);
        sql.execute("CREATE TABLE material_chat_reference(member_id VARCHAR,room_id VARCHAR,seq BIGINT,idx INT,saved_at TIMESTAMP,PRIMARY KEY(member_id,room_id,seq,idx))");
        sql.execute("""
            CREATE TABLE im_message_conversion(
              id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL,
              kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL,
              status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(room_id, seq, kind, target_id))
            """);
        sql.execute("""
            CREATE TABLE im_ai_ask(
              id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, target_seq BIGINT NOT NULL,
              answer_seq BIGINT NOT NULL, requester_id VARCHAR(32) NOT NULL, client_request_id VARCHAR(64) NOT NULL,
              ai_run_id VARCHAR(32) NULL, capability_id VARCHAR(64) NULL, model_label VARCHAR(80) NULL,
              web_search BOOLEAN NOT NULL DEFAULT TRUE, instruction TEXT NULL,
              status VARCHAR(16) NOT NULL DEFAULT 'queued', error_message VARCHAR(500) NULL,
              attempt_count INT NOT NULL DEFAULT 1,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              finished_at TIMESTAMP NULL,
              UNIQUE(room_id, requester_id, client_request_id), UNIQUE(room_id, answer_seq))
            """);
        sql.execute("INSERT INTO im_room(id,last_seq,owner_id,direct_key,title) VALUES('r',1,'a','direct','私聊')");
        sql.execute("INSERT INTO im_participant(room_id,member_id,joined_seq,group_admin) VALUES('r','a',0,false),('r','b',0,false)");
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
        var previewResult = mvc.perform(get("/api/conversations/r/files/1/1").param("preview", "true"))
                .andExpect(header().string("Cache-Control", "no-cache, private"))
                .andExpect(header().exists("ETag"))
                .andExpect(content().bytes(second.getBytes()))
                .andReturn();
        String previewEtag = previewResult.getResponse().getHeader("ETag");
        mvc.perform(get("/api/conversations/r/files/1/1").param("preview", "true").header("If-None-Match", previewEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string("Cache-Control", "no-cache, private"))
                .andExpect(header().string("ETag", previewEtag));
        byte[] media = "0123456789abcdefghij".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        sql.update("UPDATE im_message_attachment SET file_name=?, media_type='audio/mpeg', payload=? WHERE room_id='r' AND seq=1 AND idx=1",
                "voice.mp3", media);
        mvc.perform(get("/api/conversations/r/files/1/1").header("Range", "bytes=4-9"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string("Accept-Ranges", "bytes"))
                .andExpect(header().string("Content-Range", "bytes 4-9/20"))
                .andExpect(content().bytes("456789".getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        mvc.perform(get("/api/conversations/r/files/1/1").header("Range", "bytes=99-"))
                .andExpect(status().isRequestedRangeNotSatisfiable())
                .andExpect(header().string("Content-Range", "bytes */20"));

        // 验证收藏定位、删 idx=0 换新图回退与事务回滚
        when(current.id(any())).thenReturn("a");
        sql.update("INSERT INTO material_chat_reference VALUES('b','r',1,0,CURRENT_TIMESTAMP)");
        sql.update("INSERT INTO im_message(room_id,seq,sender_id,revision,recalled,body,reply_seq) VALUES('r',2,'b',0,false,'引用它',1)");
        sql.update("UPDATE im_room SET last_seq=2 WHERE id='r'");

        // 版本冲突时事务不删除旧图、不清理收藏
        var third = new MockMultipartFile("file","three.png","image/png",new byte[]{4,5,6});
        assertThatThrownBy(() -> mvc.perform(multipart(url).file(third)
                .param("revision","1").param("body","").param("richBody","<span data-chat-attachment=\"2\"></span>")
                .param("removeAttachments","0")))
                .hasRootCauseInstanceOf(ConflictException.class);
        assertThat(sql.queryForObject("SELECT COUNT(*) FROM im_attachment WHERE room_id='r' AND seq=1", Integer.class)).isEqualTo(1);
        assertThat(sql.queryForObject("SELECT COUNT(*) FROM material_chat_reference WHERE room_id='r' AND seq=1 AND idx=0", Integer.class)).isEqualTo(1);

        // 删原图 idx=0 和 idx=1 并替换为 idx=2 且清空文字
        mvc.perform(multipart(url).file(third)
                .param("revision","2").param("body","")
                .param("richBody","<p><span data-chat-attachment=\"2\"></span></p>")
                .param("removeAttachments","0").param("removeAttachments","1"))
                .andExpect(status().isOk());
        assertThat(sql.queryForObject("SELECT COUNT(*) FROM material_chat_reference WHERE room_id='r' AND seq=1", Integer.class)).isZero();
        when(current.id(any())).thenReturn("b");
        assertThatThrownBy(() -> mvc.perform(get("/api/conversations/r/files/1"))).hasRootCauseInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> mvc.perform(get("/api/conversations/r/files/1/1"))).hasRootCauseInstanceOf(NotFoundException.class);
        mvc.perform(get("/api/conversations/r/files/1/2")).andExpect(status().isOk()).andExpect(content().bytes(third.getBytes()));

        // 验证 rooms、引用、群文件与 nextAttachmentIdx 全部正确回退到 idx=2
        var msgPage = service.page("b", "r", 3, "");
        assertThat(msgPage.messages().get(0).nextAttachmentIdx()).isEqualTo(3);
        assertThat(msgPage.messages().get(1).quoteFileName()).isEqualTo("three.png");
        assertThat(msgPage.messages().get(1).quoteFileIdx()).isEqualTo(2);
        var fileEntries = mapper.entries("r", "b", false, 3);
        assertThat(fileEntries).hasSize(1);
        assertThat(fileEntries.get(0).fileName()).isEqualTo("three.png");
        assertThat(fileEntries.get(0).fileIdx()).isEqualTo(2);
        sql.update("UPDATE im_room SET last_seq=1 WHERE id='r'");
        assertThat(mapper.rooms("b").get(0).preview()).isEqualTo("[图片]");
        sql.update("UPDATE im_room SET last_seq=2 WHERE id='r'");

        // 验证全删空返回 400 且保留原图，再删空后加图仍单调分配 idx=3 不复用 0
        when(current.id(any())).thenReturn("a");
        assertThatThrownBy(() -> service.change("a", "r", 1,
                new ConversationService.Change(3, "", false, "<p></p>", List.of(2))))
                .isInstanceOf(BadRequestException.class);
        assertThat(sql.queryForObject("SELECT COUNT(*) FROM im_message_attachment WHERE room_id='r' AND seq=1 AND idx=2", Integer.class)).isEqualTo(1);
        mvc.perform(patch("/api/conversations/r/messages/1")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"revision\":3,\"body\":\"只留文字\",\"recall\":false,\"richBody\":\"<p>只留文字</p>\",\"removeAttachments\":[2]}"))
                .andExpect(status().isOk());
        var fourth = new MockMultipartFile("file","four.png","image/png",new byte[]{7});
        mvc.perform(multipart(url).file(fourth)
                .param("revision","4").param("body","")
                .param("richBody","<p><span data-chat-attachment=\"3\"></span></p>"))
                .andExpect(status().isOk());
        when(current.id(any())).thenReturn("b");
        mvc.perform(get("/api/conversations/r/files/1/3")).andExpect(status().isOk()).andExpect(content().bytes(fourth.getBytes()));
        assertThatThrownBy(() -> mvc.perform(get("/api/conversations/r/files/1"))).hasRootCauseInstanceOf(NotFoundException.class);
        String fourthPreviewEtag = mvc.perform(get("/api/conversations/r/files/1/3").param("preview", "true"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader("ETag");
        byte[] html = ("<!doctype html><title>会议资料</title>" + "x".repeat(3 * 1024 * 1024))
                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
        sql.update("UPDATE im_message SET file_name=?, media_type='application/octet-stream' WHERE seq=1",
                "交流实践分享.html");
        sql.update("INSERT INTO im_attachment VALUES('r',1,?)", html);
        mvc.perform(get("/api/conversations/r/files/1").accept("application/octet-stream"))
                .andExpect(status().isOk()).andExpect(content().bytes(html))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(header().string("Content-Disposition", org.hamcrest.Matchers.startsWith("attachment")));
        when(current.id(any())).thenReturn("outsider");
        assertThatThrownBy(() -> mvc.perform(get("/api/conversations/r/files/1").param("preview", "true")))
                .hasRootCauseInstanceOf(NotFoundException.class);
        when(current.id(any())).thenReturn("b");
        sql.update("UPDATE im_message SET recalled=true WHERE room_id='r' AND seq=1");
        assertThat(service.page("b", "r", 2, "four.png").messages()).isEmpty();
        assertThatThrownBy(() -> mvc.perform(get("/api/conversations/r/files/1/3").param("preview", "true").header("If-None-Match", fourthPreviewEtag)))
                .hasRootCauseInstanceOf(NotFoundException.class);
    }
}
