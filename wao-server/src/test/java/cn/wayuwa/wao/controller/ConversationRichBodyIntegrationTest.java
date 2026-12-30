package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.Change;
import cn.wayuwa.wao.service.ConversationService.Send;
import cn.wayuwa.wao.service.ConversationService.Upload;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chatRichBody;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationRichBodyIntegrationTest {

    @Autowired JdbcTemplate sql;
    @Autowired ConversationService service;

    @BeforeEach
    void initSchema() {
        sql.execute("DROP ALL OBJECTS");
        sql.execute("CREATE TABLE im_room(id VARCHAR PRIMARY KEY,room_kind VARCHAR(16) NOT NULL DEFAULT 'group',last_seq BIGINT,owner_id VARCHAR,direct_key VARCHAR,title VARCHAR,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,dissolved BOOLEAN DEFAULT FALSE,description VARCHAR,avatar_text VARCHAR,avatar_color VARCHAR,avatar_outline BOOLEAN DEFAULT FALSE,avatar_version BIGINT DEFAULT 0)");
        sql.execute("CREATE TABLE im_participant(room_id VARCHAR,member_id VARCHAR,joined_seq BIGINT,read_seq BIGINT DEFAULT 0,pinned BOOLEAN DEFAULT FALSE,muted BOOLEAN DEFAULT FALSE,flagged BOOLEAN DEFAULT FALSE,label VARCHAR,manual_unread BOOLEAN DEFAULT FALSE,completed_seq BIGINT,group_admin BOOLEAN DEFAULT FALSE)");
        sql.execute("""
            CREATE TABLE im_message(room_id VARCHAR,seq BIGINT,sender_id VARCHAR,revision INT DEFAULT 0,recalled BOOLEAN DEFAULT FALSE,body VARCHAR,
              rich_body VARCHAR,reply_seq BIGINT,file_name VARCHAR,media_type VARCHAR,task_comment_task_id VARCHAR,
              bot_id VARCHAR,bot_name VARCHAR,nonce VARCHAR,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              task_comment_sub_id VARCHAR,task_comment_id VARCHAR,next_attachment_idx INT NOT NULL DEFAULT 0,
              meta_json TEXT NULL,
              deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
              thread_root_seq BIGINT NULL, PRIMARY KEY(room_id,seq))
            """);
        sql.execute("CREATE TABLE member(id VARCHAR,name VARCHAR)");
        sql.execute("INSERT INTO member VALUES ('a','甲'),('b','乙')");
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
        sql.execute("INSERT INTO im_room(id,last_seq,owner_id,direct_key,title) VALUES('r1',0,'a','direct','私聊'),('r2',0,'a',NULL,'转发群')");
        sql.execute("INSERT INTO im_participant(room_id,member_id,joined_seq,group_admin) VALUES('r1','a',0,false),('r1','b',0,false),('r2','a',0,false),('r2','b',0,false)");
    }

    @Test
    void sanitizesRichBodyAcrossSendEditForwardAndPreservesRawMarkdownBody() {
        // 1. 纯 Markdown 发送：body 100% 原样保留，rich_body 为空
        String rawMd = "### 结论\n请重点确认 **双模式复制** 与 `safeChatHtml`：\n1. 第一项\n2. 第二项\n---\n> 备注";
        long mdSeq = service.send("a", "r1", new Send("md-nonce-1", rawMd, null, null), List.of());
        String savedMdBody = sql.queryForObject("SELECT body FROM im_message WHERE room_id='r1' AND seq=?", String.class, mdSeq);
        String savedMdRich = sql.queryForObject("SELECT rich_body FROM im_message WHERE room_id='r1' AND seq=?", String.class, mdSeq);
        assertThat(savedMdBody).isEqualTo(rawMd);
        assertThat(savedMdRich).isNull();

        // 2. 富文本发送（含 XSS、style、非法枚举 + 合法字号/颜色 + #1 图片芯片 + 表情）
        String dirtyRich = "<h3>重点通知</h3>"
                + "<p style=\"color:red\" onclick=\"evil()\"><span data-chat-size=\"lg\" data-chat-color=\"blue\">高优</span>"
                + "<span data-chat-size=\"huge\" data-chat-color=\"#123456\">降级</span>"
                + "<span data-chat-attachment=\"0\" aria-label=\"shot.png\"></span>"
                + "<span data-chat-emoji=\"BLUSH\" aria-label=\"呲牙\">😁</span></p>"
                + "<script>alert(1)</script><iframe src=\"https://evil.test\"></iframe>"
                + "<p><a href=\"javascript:alert(2)\">坏链</a> <a href=\"https://example.com\">好链</a></p>";
        Upload img = new Upload("shot.png", "image/png", new byte[]{1, 2, 3});
        long richSeq = service.send("a", "r1", new Send("rich-nonce-1", "重点通知 高优", null, dirtyRich), List.of(img));
        String storedRich = sql.queryForObject("SELECT rich_body FROM im_message WHERE room_id='r1' AND seq=?", String.class, richSeq);
        assertThat(storedRich)
                .contains("<h3>重点通知</h3>")
                .contains("<span data-chat-size=\"lg\" data-chat-color=\"blue\">高优</span>")
                .contains("<span>降级</span>")
                .contains("<span data-chat-attachment=\"0\" aria-label=\"shot.png\"></span>")
                .contains("<span data-chat-emoji=\"BLUSH\" aria-label=\"呲牙\">😁</span>")
                .contains("<a>坏链</a>")
                .contains("<a href=\"https://example.com\">好链</a>")
                .doesNotContain("script")
                .doesNotContain("iframe")
                .doesNotContain("style=")
                .doesNotContain("onclick")
                .doesNotContain("javascript:")
                .doesNotContain("huge")
                .doesNotContain("#123456");

        // 3. 编辑链路：同样经过清洗且完整保留原 #1 图片芯片与合法新字号/颜色
        String editDirty = "<p><span data-chat-size=\"sm\" data-chat-color=\"green\" style=\"font-size:99px\">已修订</span>"
                + "<span data-chat-attachment=\"0\" aria-label=\"shot.png\"></span></p>"
                + "<img src=\"x\" onerror=\"alert(9)\">";
        service.change("a", "r1", richSeq, new Change(0, "已修订", false, editDirty), List.of());
        String editedRich = sql.queryForObject("SELECT rich_body FROM im_message WHERE room_id='r1' AND seq=?", String.class, richSeq);
        assertThat(editedRich)
                .isEqualTo("<p><span data-chat-size=\"sm\" data-chat-color=\"green\">已修订</span><span data-chat-attachment=\"0\" aria-label=\"shot.png\"></span></p>");

        // 4. 转发链路（复用 send 到目标会话 r2）：透传合法 rich_body 同时阻断任何注入
        String forwardDirty = editedRich.replace("<span data-chat-attachment=\"0\" aria-label=\"shot.png\"></span>", "[图片 #1 · 转发已省略]")
                + "<script>steal()</script>";
        long fwdSeq = service.send("a", "r2", new Send("fwd-nonce-1", "已修订 [图片 #1 · 转发已省略]", null, forwardDirty), List.of());
        String forwardedRich = sql.queryForObject("SELECT rich_body FROM im_message WHERE room_id='r2' AND seq=?", String.class, fwdSeq);
        assertThat(forwardedRich)
                .isEqualTo("<p><span data-chat-size=\"sm\" data-chat-color=\"green\">已修订</span>[图片 #1 · 转发已省略]</p>");

        // 5. 读回校验
        var page = service.page("b", "r2", Long.MAX_VALUE, "");
        assertThat(page.messages()).hasSize(1);
        assertThat(page.messages().get(0).richBody()).isEqualTo(forwardedRich);
    }
}
