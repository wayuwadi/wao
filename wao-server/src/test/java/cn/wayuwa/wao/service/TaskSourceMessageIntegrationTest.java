package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.TaskController;
import cn.wayuwa.wao.dto.TaskSourceMessageDto;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** 验证 B1-1 待办/任务反查来源聊天消息：有权限成功、退群/无权不泄密、已撤回不泄密、无关联返回空及 HTTP 契约。 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:tasksource;DB_CLOSE_DELAY=-1;MODE=MySQL")
class TaskSourceMessageIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationConversionService conversionService;
    @Autowired private TaskService taskService;

    @BeforeEach
    void setupSchema() {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL)");
        jdbc.execute("CREATE TABLE work_item_number (sequence_id BIGINT AUTO_INCREMENT PRIMARY KEY, item_key VARCHAR(128) UNIQUE NOT NULL)");
        jdbc.execute("""
                CREATE TABLE task_member_access (
                    task_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL,
                    granted_by VARCHAR(32) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (task_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_room (
                    id VARCHAR(32) PRIMARY KEY, room_kind VARCHAR(16) NOT NULL DEFAULT 'group',
                    direct_key VARCHAR(64) UNIQUE, title VARCHAR(80) NOT NULL,
                    owner_id VARCHAR(32) NOT NULL, last_seq BIGINT NOT NULL DEFAULT 0, updated_at TIMESTAMP NOT NULL,
                    dissolved BOOLEAN NOT NULL DEFAULT FALSE, description VARCHAR(256) DEFAULT '',
                    avatar_text VARCHAR(12) DEFAULT '', avatar_color VARCHAR(7) DEFAULT '#4358d6',
                    avatar_outline BOOLEAN NOT NULL DEFAULT FALSE, avatar_version BIGINT NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_participant (
                    room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL,
                    joined_seq BIGINT NOT NULL, read_seq BIGINT NOT NULL,
                    pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE,
                    flagged BOOLEAN NOT NULL DEFAULT FALSE, label VARCHAR(40) DEFAULT '',
                    manual_unread BOOLEAN NOT NULL DEFAULT FALSE, completed_seq BIGINT NULL,
                    group_admin BOOLEAN NOT NULL DEFAULT FALSE, last_water_at BIGINT NOT NULL DEFAULT 0,
                    last_ready_at BIGINT NULL DEFAULT NULL,
                    last_offline_at BIGINT NULL DEFAULT NULL,
                    last_meditate_at BIGINT NULL DEFAULT NULL,
                    meditate_day VARCHAR(10) NULL DEFAULT NULL,
                    meditate_count INT NOT NULL DEFAULT 0,
                    PRIMARY KEY (room_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message (
                    room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, sender_id VARCHAR(32) NULL,
                    bot_id VARCHAR(32) NULL, bot_name VARCHAR(64) NULL, nonce VARCHAR(64) NOT NULL,
                    body TEXT NOT NULL, reply_seq BIGINT NULL, file_name VARCHAR(255) NULL,
                    media_type VARCHAR(64) NULL, created_at TIMESTAMP NOT NULL,
                    revision INT NOT NULL DEFAULT 0, recalled BOOLEAN NOT NULL DEFAULT FALSE,
                    rich_body CLOB NULL, task_comment_task_id VARCHAR(32) NULL,
                    task_comment_sub_id VARCHAR(64) NULL, task_comment_id VARCHAR(64) NULL,
                    next_attachment_idx INT NOT NULL DEFAULT 0,
                    meta_json TEXT NULL,
                    deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
                    thread_root_seq BIGINT NULL, PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE (room_id, seq, kind, target_id)
                )
                """);

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('a','娃哥','哥','#4358d6','管理员'),('b','娃弟','弟','#2c8a5b','管理员'),('c','新人','新','#d9a13b','成员')");
        jdbc.update("INSERT INTO project(id,name,owner_id,detail_json) VALUES ('proj-shared','共享项目','a','{\"members\":[\"b\",\"c\"]}')");
        jdbc.update("""
                INSERT INTO task(id,title,project_id,status,pr,owner_id) VALUES
                ('todo-direct','私聊转来的待办','','待办','P2','a'),
                ('task-group','群聊转来的任务','proj-shared','进行中','P1','a'),
                ('todo-plain','普通无来源待办','','待办','P2','a'),
                ('todo-private-a','娃哥私密待办','','待办','P2','a')
                """);

        // 私聊房 r-dm (a <-> b)
        jdbc.update("INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r-dm','direct','a:b','','a',5,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('r-dm','a',0,5),('r-dm','b',0,5)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,revision,recalled) VALUES ('r-dm',2,'b','n1','明天上午把接口验收单发一下',CURRENT_TIMESTAMP,0,FALSE)");

        // 群聊房 r-grp (a, b 全可见; c 入群于 seq=3 之后看不到 seq=2)
        jdbc.update("INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r-grp','group',NULL,'产品体验讨论群','a',5,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('r-grp','a',0,5),('r-grp','b',0,5),('r-grp','c',3,5)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,revision,recalled) VALUES ('r-grp',2,'b','n2','把待办一键跳回原消息闭环做上',CURRENT_TIMESTAMP,0,FALSE)");
    }

    @Test
    void returnsAccessibleMetadataForDirectAndGroupRooms() {
        conversionService.record("a", "r-dm", 2, "todo", "todo-direct", "active", null);
        conversionService.record("a", "r-grp", 2, "task", "task-group", "active", null);

        TaskSourceMessageDto dmResult = conversionService.findTaskSourceMessage("a", "todo-direct");
        assertThat(dmResult).isNotNull();
        assertThat(dmResult.accessible()).isTrue();
        assertThat(dmResult.roomId()).isEqualTo("r-dm");
        assertThat(dmResult.seq()).isEqualTo(2L);
        assertThat(dmResult.roomTitle()).isEqualTo("娃弟");
        assertThat(dmResult.snippet()).isEqualTo("明天上午把接口验收单发一下");
        assertThat(dmResult.reason()).isNull();

        TaskSourceMessageDto grpResult = conversionService.findTaskSourceMessage("b", "task-group");
        assertThat(grpResult).isNotNull();
        assertThat(grpResult.accessible()).isTrue();
        assertThat(grpResult.roomId()).isEqualTo("r-grp");
        assertThat(grpResult.seq()).isEqualTo(2L);
        assertThat(grpResult.roomTitle()).isEqualTo("产品体验讨论群");
        assertThat(grpResult.snippet()).isEqualTo("把待办一键跳回原消息闭环做上");
        assertThat(grpResult.reason()).isNull();
    }

    @Test
    void redactsAllMetadataWhenLeftRoomOrBeforeJoinOrDissolved() {
        conversionService.record("a", "r-grp", 2, "task", "task-group", "active", null);

        // 1. 新人 c 入群于 seq=3，看不到 seq=2 -> no_access 且零泄密
        TaskSourceMessageDto beforeJoin = conversionService.findTaskSourceMessage("c", "task-group");
        assertThat(beforeJoin).isNotNull();
        assertThat(beforeJoin.accessible()).isFalse();
        assertThat(beforeJoin.reason()).isEqualTo("no_access");
        assertThat(beforeJoin.roomId()).isNull();
        assertThat(beforeJoin.seq()).isNull();
        assertThat(beforeJoin.roomTitle()).isNull();
        assertThat(beforeJoin.snippet()).isNull();

        // 2. 娃弟退群 -> no_access 且零泄密
        jdbc.update("DELETE FROM im_participant WHERE room_id = 'r-grp' AND member_id = 'b'");
        TaskSourceMessageDto afterLeave = conversionService.findTaskSourceMessage("b", "task-group");
        assertThat(afterLeave).isNotNull();
        assertThat(afterLeave.accessible()).isFalse();
        assertThat(afterLeave.reason()).isEqualTo("no_access");
        assertThat(afterLeave.roomId()).isNull();
        assertThat(afterLeave.seq()).isNull();
        assertThat(afterLeave.roomTitle()).isNull();
        assertThat(afterLeave.snippet()).isNull();

        // 3. 群解散后，仍在 participant 表的成员同样拦截且零泄密
        jdbc.update("UPDATE im_room SET dissolved = TRUE WHERE id = 'r-grp'");
        TaskSourceMessageDto afterDissolve = conversionService.findTaskSourceMessage("a", "task-group");
        assertThat(afterDissolve).isNotNull();
        assertThat(afterDissolve.accessible()).isFalse();
        assertThat(afterDissolve.reason()).isEqualTo("no_access");
        assertThat(afterDissolve.roomId()).isNull();
        assertThat(afterDissolve.seq()).isNull();
        assertThat(afterDissolve.roomTitle()).isNull();
        assertThat(afterDissolve.snippet()).isNull();
    }

    @Test
    void redactsAllMetadataWhenSourceMessageIsRecalled() {
        conversionService.record("a", "r-dm", 2, "todo", "todo-direct", "active", null);
        jdbc.update("UPDATE im_message SET recalled = TRUE WHERE room_id = 'r-dm' AND seq = 2");

        TaskSourceMessageDto recalled = conversionService.findTaskSourceMessage("a", "todo-direct");
        assertThat(recalled).isNotNull();
        assertThat(recalled.accessible()).isFalse();
        assertThat(recalled.reason()).isEqualTo("recalled");
        assertThat(recalled.roomId()).isNull();
        assertThat(recalled.seq()).isNull();
        assertThat(recalled.roomTitle()).isNull();
        assertThat(recalled.snippet()).isNull();
    }

    @Test
    void returnsNullWhenTaskHasNoConversionLink() {
        assertThat(conversionService.findTaskSourceMessage("a", "todo-plain")).isNull();
    }

    @Test
    void httpEndpointEnforcesTaskVisibilityAndReturnsExpectedPayload() throws Exception {
        conversionService.record("a", "r-dm", 2, "todo", "todo-direct", "active", null);

        CurrentMember currentMember = mock(CurrentMember.class);
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("a");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new TaskController(taskService, currentMember, conversionService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        mvc.perform(get("/api/tasks/todo-direct/source-message"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.accessible").value(true))
                .andExpect(jsonPath("$.data.roomId").value("r-dm"))
                .andExpect(jsonPath("$.data.seq").value(2))
                .andExpect(jsonPath("$.data.roomTitle").value("娃弟"))
                .andExpect(jsonPath("$.data.snippet").value("明天上午把接口验收单发一下"));

        mvc.perform(get("/api/tasks/todo-plain/source-message"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data").doesNotExist());

        // 切换为无权查看 todo-private-a 的成员 b -> 404，防止探测他人待办
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("b");
        mvc.perform(get("/api/tasks/todo-private-a/source-message"))
                .andExpect(status().isNotFound());
    }
}
