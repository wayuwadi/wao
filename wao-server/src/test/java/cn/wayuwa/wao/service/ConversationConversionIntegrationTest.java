package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.controller.ConversationEventController;
import cn.wayuwa.wao.dto.MessageConversionDto;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.service.ConversationService.Change;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** 验证聊天消息共享转存标识：ACL 隐私零泄漏、todo→task 动态升级、ETag 失效、撤回/删除清理、meta 白名单与 SSE 推送。 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:convconversions;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationConversionIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationService conversationService;
    @Autowired private ConversationConversionService conversionService;
    @Autowired private ConversationConversionMapper conversionMapper;
    @Autowired private ConversationMapper conversationMapper;
    @Autowired private ConversationEventStream eventStream;
    @Autowired private ObjectMapper json;

    @BeforeEach
    void setupSchema() {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE kb (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), icon VARCHAR(64), color VARCHAR(16), project_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, notes BOOLEAN DEFAULT FALSE, description VARCHAR(256), group_id VARCHAR(32), perm VARCHAR(64), ord INT DEFAULT 0, directory_json TEXT, owner_id VARCHAR(32), deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32))");
        jdbc.execute("CREATE TABLE doc (id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32), folder_id VARCHAR(32), title VARCHAR(256), author_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, system_generated BOOLEAN DEFAULT FALSE, auto_polish_disabled BOOLEAN DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32), cascade_del BOOLEAN DEFAULT FALSE, archived_at TIMESTAMP NULL, archived_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, rev INT DEFAULT 1, ord INT DEFAULT 0)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL)");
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
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
        jdbc.execute("CREATE TABLE im_thread_state (room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, title VARCHAR(80) NULL, last_seq BIGINT NOT NULL DEFAULT 0, reply_count INT NOT NULL DEFAULT 0, last_sender_id VARCHAR(64) NULL, last_preview VARCHAR(160) NOT NULL DEFAULT '', updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq))");
        jdbc.execute("CREATE TABLE im_thread_participant (room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, read_seq BIGINT NOT NULL DEFAULT 0, completed_seq BIGINT NULL, archived BOOLEAN NOT NULL DEFAULT FALSE, pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE, flagged BOOLEAN NOT NULL DEFAULT FALSE, manual_unread BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq, member_id))");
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
        jdbc.execute("""
                CREATE TABLE im_ai_ask (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, target_seq BIGINT NOT NULL,
                    answer_seq BIGINT NOT NULL, requester_id VARCHAR(32) NOT NULL, client_request_id VARCHAR(64) NOT NULL,
                    ai_run_id VARCHAR(32) NULL, capability_id VARCHAR(64) NULL, model_label VARCHAR(80) NULL,
                    web_search BOOLEAN NOT NULL DEFAULT TRUE, instruction TEXT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'queued', error_message VARCHAR(500) NULL,
                    attempt_count INT NOT NULL DEFAULT 1,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    finished_at TIMESTAMP NULL,
                    UNIQUE (room_id, requester_id, client_request_id), UNIQUE (room_id, answer_seq)
                )
                """);
        jdbc.execute("""
                CREATE TABLE task_member_access (
                    task_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL,
                    granted_by VARCHAR(32) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (task_id, member_id)
                )
                """);

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('a','娃哥','哥','#4358d6','管理员'),('b','娃弟','弟','#2c8a5b','管理员'),('c','新人','新','#d9a13b','成员')");
        jdbc.update("INSERT INTO kb(id,name,notes,perm,owner_id) VALUES ('kb-notes','小记',TRUE,'仅自己','a'),('kb-shared','团队库',FALSE,'成员可编辑','a')");
        jdbc.update("INSERT INTO doc(id,kb_id,folder_id,title,author_id) VALUES ('note-a','kb-notes','kb-notes-a','娃哥私密想法','a'),('doc-shared','kb-shared','f1','共享方案','a')");
        jdbc.update("INSERT INTO project(id,name,owner_id,detail_json) VALUES ('proj-shared','共享项目','a','{\"members\":[\"b\"]}'),('proj-private','私密项目','a','{\"members\":[]}')");
        jdbc.update("INSERT INTO task(id,title,project_id,status,pr,owner_id) VALUES ('todo-a','个人待办标题','','待办','P2','a'),('todo-b','娃弟待办','','待办','P2','b'),('task-priv','私密项目任务','proj-private','进行中','P1','a')");
        jdbc.update("INSERT INTO im_room(id,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r1','dk1','讨论群','a',3,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('r1','a',0,3),('r1','b',0,3),('r1','c',2,3)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,revision,recalled) VALUES ('r1',1,'a','n1','入群前消息',CURRENT_TIMESTAMP,0,FALSE),('r1',2,'b','n2','把接口方案落一下',CURRENT_TIMESTAMP,0,FALSE),('r1',3,'a','n3','已撤回消息',CURRENT_TIMESTAMP,1,TRUE)");
    }

    @Test
    void privacyRedactionAndDynamicTodoToTaskUpgradeWorkAcrossMembers() {
        conversionService.record("a", "r1", 2, "note", "note-a", "active", null);
        conversionService.record("a", "r1", 2, "todo", "todo-a", "active", null);
        conversionService.record("a", "r1", 2, "task", "task-priv", "active", null);

        // 娃哥本人可见全部目标详情与跳转路径
        List<MessageConversionDto> ownView = conversationService.page("a", "r1", Long.MAX_VALUE, "").conversions();
        assertThat(ownView).hasSize(3);
        assertThat(ownView).allSatisfy(item -> {
            assertThat(item.mine()).isTrue();
            assertThat(item.accessible()).isTrue();
            assertThat(item.targetId()).isNotBlank();
            assertThat(item.targetTitle()).isNotBlank();
            assertThat(item.targetRoute()).isNotBlank();
        });

        // 娃弟可看到三条共享标识，但私密小记/个人待办/无权限项目任务均严格裁剪，零信息泄漏
        List<MessageConversionDto> peerView = conversationService.page("b", "r1", Long.MAX_VALUE, "").conversions();
        assertThat(peerView).hasSize(3);
        assertThat(peerView).allSatisfy(item -> {
            assertThat(item.mine()).isFalse();
            assertThat(item.accessible()).isFalse();
            assertThat(item.targetId()).isNull();
            assertThat(item.targetTitle()).isNull();
            assertThat(item.targetStatus()).isNull();
            assertThat(item.targetRoute()).isNull();
            assertThat(item.creatorName()).isEqualTo("娃哥");
        });

        // 娃哥将 todo-a 移入与娃弟共享的项目，刷新后自动升级为 kind="task" 并对娃弟开放跳转
        jdbc.update("UPDATE task SET project_id = 'proj-shared' WHERE id = 'todo-a'");
        conversionService.notifyTaskChanged("todo-a");
        List<MessageConversionDto> upgraded = conversionService.listForSeqs("b", "r1", List.of(2L));
        MessageConversionDto taskItem = upgraded.stream()
                .filter(i -> "个人待办标题".equals(i.targetTitle()))
                .findFirst()
                .orElseThrow();
        assertThat(taskItem.kind()).isEqualTo("task");
        assertThat(taskItem.accessible()).isTrue();
        assertThat(taskItem.targetRoute()).isEqualTo("/projects/proj-shared?task=todo-a");

        // 娃弟也可以对同一条消息登记自己的待办，互不阻断
        conversionService.record("b", "r1", 2, "todo", "todo-b", "active", null);
        assertThat(conversionService.listForSeqs("b", "r1", List.of(2L))).hasSize(4);
    }

    @Test
    void joinedBoundaryRecallDeleteAndTrashLifecycleStayConsistent() {
        // 未入群前消息（seq=1 对 c 不可见）与已撤回消息（seq=3）均拒绝写入和读取
        assertThatThrownBy(() -> conversionService.record("c", "r1", 1, "todo", "todo-a", "active", null))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> conversionService.record("a", "r1", 3, "todo", "todo-a", "active", null))
                .isInstanceOf(NotFoundException.class);

        // 入群边界内的消息对 c 同样不可见
        conversionService.record("a", "r1", 2, "note", "note-a", "active", null);
        assertThat(conversionService.listForSeqs("c", "r1", List.of(1L, 2L))).isEmpty();

        // 小记移入回收站后隐藏，恢复后自动重新可见，彻底删除后级联清理
        jdbc.update("UPDATE doc SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'note-a'");
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).isEmpty();
        jdbc.update("UPDATE doc SET deleted_at = NULL WHERE id = 'note-a'");
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).hasSize(1);
        conversionService.removeNoteTarget("note-a");
        assertThat(conversionMapper.findByRoomAndSeqs("r1", List.of(2L))).isEmpty();

        // 原消息撤回同步清空关联转存（clearForMessage + page() 过滤 recalled）
        conversionService.record("a", "r1", 2, "todo", "todo-a", "active", null);
        jdbc.update("UPDATE im_message SET recalled = TRUE WHERE room_id = 'r1' AND seq = 2");
        assertThat(conversationService.page("a", "r1", Long.MAX_VALUE, "").conversions()).isEmpty();
        conversionService.clearForMessage("r1", 2);
        assertThat(conversionMapper.findByRoomAndSeqs("r1", List.of(2L))).isEmpty();
    }

    @Test
    void orcaMetaWhitelistIdempotencyStatusFlowAndRevokeWork() {
        // 敏感键和敏感值必须全部拒收
        for (Map<String, Object> bad : List.<Map<String, Object>>of(
                Map.of("url", "http://example.local"),
                Map.of("token", "secret-val"),
                Map.of("path", "/tmp/work"),
                Map.of("prompt", "do something"),
                Map.of("label", "https://example.com/a"),
                Map.of("label", "/Users/wage/code"),
                Map.of("label", "sk-1234567890"),
                Map.of("label", "key sk-abc"))) {
            assertThatThrownBy(() -> conversionService.record("a", "r1", 2, "orca", "handoff-1", "queued", bad))
                    .isInstanceOf(BadRequestException.class);
        }

        // 含 task-/desk-/ask- 等英文词的合法 Bot 名称不应被误判为密钥前缀
        var taskHelper = conversionService.record("a", "r1", 2, "orca", "handoff-task-helper", "succeeded", Map.of("label", "task-helper"));
        assertThat(taskHelper).hasSize(1);
        assertThat(taskHelper.get(0).meta()).containsEntry("label", "task-helper");
        conversionService.revoke("a", "r1", 2, taskHelper.get(0).id());

        // 幂等登记与状态流转
        var created = conversionService.record("a", "r1", 2, "orca", "handoff-1", "queued", Map.of("label", "实现共享转存标识"));
        assertThat(created).hasSize(1);
        String cid = created.get(0).id();
        assertThat(created.get(0).status()).isEqualTo("queued");
        assertThat(created.get(0).meta()).containsEntry("label", "实现共享转存标识");
        assertThat(created.get(0).targetId()).isNull();

        // 他人不能修改或撤销
        assertThatThrownBy(() -> conversionService.update("b", "r1", 2, cid, "running", null))
                .isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> conversionService.revoke("b", "r1", 2, cid))
                .isInstanceOf(ForbiddenException.class);

        // 重复 POST 幂等返回同一条记录
        var replay = conversionService.record("a", "r1", 2, "orca", "handoff-1", "running", Map.of("label", "实现共享转存标识"));
        assertThat(replay).hasSize(1);
        assertThat(replay.get(0).id()).isEqualTo(cid);
        assertThat(replay.get(0).status()).isEqualTo("running");

        // 推进失败态与 errorCode，然后撤销
        conversionService.updateByTarget("orca", "handoff-1", "failed", Map.of("errorCode", "TIMEOUT"));
        var afterFail = conversionService.listForSeqs("b", "r1", List.of(2L));
        assertThat(afterFail.get(0).status()).isEqualTo("failed");
        assertThat(afterFail.get(0).meta()).containsEntry("errorCode", "TIMEOUT");

        conversionService.revoke("a", "r1", 2, cid);
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).isEmpty();
    }

    @Test
    void etagInvalidatesOnConversionChangeAndRestEndpointsWork() throws Exception {
        AtomicReference<String> actor = new AtomicReference<>("a");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        ConversationController controller = new ConversationController(conversationService, current, null, null, null);
        ReflectionTestUtils.setField(controller, "conversions", conversionService);
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();

        var first = mvc.perform(get("/api/conversations/r1/messages"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.conversions").isArray())
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank();

        mvc.perform(get("/api/conversations/r1/messages").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified());

        // 通过 POST 登记 orca 后，旧 ETag 必须立即失效并回到 200
        String body = json.writeValueAsString(Map.of("kind", "orca", "targetId", "job-9", "status", "queued", "meta", Map.of("label", "Orca")));
        var posted = mvc.perform(post("/api/conversations/r1/messages/2/conversions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].kind").value("orca"))
                .andReturn();
        String cid = json.readTree(posted.getResponse().getContentAsString()).path("data").get(0).path("id").asText();

        var afterPost = mvc.perform(get("/api/conversations/r1/messages").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.conversions[0].status").value("queued"))
                .andReturn();
        String etag2 = afterPost.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotEqualTo(etag1);

        mvc.perform(patch("/api/conversations/r1/messages/2/conversions/" + cid)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"succeeded\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("succeeded"));

        actor.set("b");
        mvc.perform(get("/api/conversations/r1/conversions").param("seqs", "2"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].status").value("succeeded"))
                .andExpect(jsonPath("$.data[0].mine").value(false));

        actor.set("a");
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + cid))
                .andExpect(status().isOk());

        // SSE 控制器鉴权与订阅检查
        ConversationEventController sseController = new ConversationEventController(current, eventStream);
        var sseResp = new MockHttpServletResponse();
        assertThat(sseController.subscribe(new MockHttpServletRequest(), sseResp)).isNotNull();
        assertThat(sseResp.getHeader("Cache-Control")).isEqualTo("no-store");
        assertThat(sseResp.getHeader("X-Accel-Buffering")).isEqualTo("no");
    }

    @Test
    void dualMemberSharedVisibilityCoversAllFourKindsAndRejectsOutsider() throws Exception {
        // 准备：共享项目任务、会话外成员 d（不在 im_participant）
        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('d','外人','外','#8a8a8a','成员')");
        jdbc.update("INSERT INTO task(id,title,project_id,status,pr,owner_id) VALUES ('task-shared','共享项目任务','proj-shared','进行中','P1','a')");

        AtomicReference<String> actor = new AtomicReference<>("b");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        ConversationController controller = new ConversationController(conversationService, current, null, null, null);
        ReflectionTestUtils.setField(controller, "conversions", conversionService);
        var mvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new cn.wayuwa.wao.common.GlobalExceptionHandler())
                .build();

        // 成员 B 先拉取消息页并缓存 ETag
        var initialB = mvc.perform(get("/api/conversations/r1/messages"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.conversions").isEmpty())
                .andReturn();
        String etagB1 = initialB.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etagB1).isNotBlank();

        // 确认 ConversionTableOrcaStatusSink 不会误杀含 task-/ask- 的合法 Bot 名称
        assertThat(ConversionTableOrcaStatusSink.sanitizeLabel("task-helper")).isEqualTo("task-helper");
        assertThat(ConversionTableOrcaStatusSink.sanitizeLabel("ask-ai")).isEqualTo("ask-ai");
        assertThat(ConversionTableOrcaStatusSink.sanitizeLabel("sk-secret123")).isEqualTo("Orca");

        // 成员 A 对 seq=2 登记全部 4 类（共 5 条）：orca / 私有 todo / 私有 task / 共享 task / 私有 note
        actor.set("a");
        String orcaBody = json.writeValueAsString(Map.of(
                "seqs", List.of(2),
                "kind", "orca",
                "targetId", "handoff-dual-1",
                "status", "succeeded",
                "meta", Map.of("label", "task-helper")));
        mvc.perform(post("/api/conversations/r1/conversions/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(orcaBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].kind").value("orca"))
                .andExpect(jsonPath("$.data[0].meta.label").value("task-helper"));

        conversionService.record("a", "r1", 2, "todo", "todo-a", "active", null);
        conversionService.record("a", "r1", 2, "task", "task-priv", "active", null);
        conversionService.record("a", "r1", 2, "task", "task-shared", "active", null);
        conversionService.record("a", "r1", 2, "note", "note-a", "active", null);

        // 成员 B 携带旧 ETag 刷新 GET /messages 必须返回 200（新 ETag）并看到全部 5 条标识，私有项严格脱敏
        actor.set("b");
        var refreshedB = mvc.perform(get("/api/conversations/r1/messages").header(HttpHeaders.IF_NONE_MATCH, etagB1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.conversions.length()").value(5))
                .andReturn();
        assertThat(refreshedB.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(etagB1);

        var pageItems = json.readTree(refreshedB.getResponse().getContentAsString()).path("data").path("conversions");
        var byKindAndAccess = new java.util.ArrayList<com.fasterxml.jackson.databind.JsonNode>();
        pageItems.forEach(byKindAndAccess::add);

        var orcaNode = byKindAndAccess.stream().filter(n -> "orca".equals(n.path("kind").asText())).findFirst().orElseThrow();
        assertThat(orcaNode.path("mine").asBoolean()).isFalse();
        assertThat(orcaNode.path("accessible").asBoolean()).isFalse();
        assertThat(orcaNode.path("targetId").isNull()).isTrue();
        assertThat(orcaNode.path("creatorId").asText()).isEqualTo("a");
        assertThat(orcaNode.path("meta").path("label").asText()).isEqualTo("task-helper");

        var todoNode = byKindAndAccess.stream().filter(n -> "todo".equals(n.path("kind").asText())).findFirst().orElseThrow();
        assertThat(todoNode.path("mine").asBoolean()).isFalse();
        assertThat(todoNode.path("accessible").asBoolean()).isFalse();
        assertThat(todoNode.path("targetId").isNull()).isTrue();
        assertThat(todoNode.path("targetTitle").isNull()).isTrue();
        assertThat(todoNode.path("targetStatus").isNull()).isTrue();
        assertThat(todoNode.path("targetRoute").isNull()).isTrue();

        var privTaskNode = byKindAndAccess.stream()
                .filter(n -> "task".equals(n.path("kind").asText()) && !n.path("accessible").asBoolean())
                .findFirst()
                .orElseThrow();
        assertThat(privTaskNode.path("mine").asBoolean()).isFalse();
        assertThat(privTaskNode.path("targetId").isNull()).isTrue();
        assertThat(privTaskNode.path("targetTitle").isNull()).isTrue();
        assertThat(privTaskNode.path("targetStatus").isNull()).isTrue();
        assertThat(privTaskNode.path("targetRoute").isNull()).isTrue();

        var sharedTaskNode = byKindAndAccess.stream()
                .filter(n -> "task".equals(n.path("kind").asText()) && n.path("accessible").asBoolean())
                .findFirst()
                .orElseThrow();
        assertThat(sharedTaskNode.path("mine").asBoolean()).isFalse();
        assertThat(sharedTaskNode.path("targetId").asText()).isEqualTo("task-shared");
        assertThat(sharedTaskNode.path("targetRoute").asText()).isEqualTo("/projects/proj-shared?task=task-shared");

        var noteNode = byKindAndAccess.stream().filter(n -> "note".equals(n.path("kind").asText())).findFirst().orElseThrow();
        assertThat(noteNode.path("mine").asBoolean()).isFalse();
        assertThat(noteNode.path("accessible").asBoolean()).isFalse();
        assertThat(noteNode.path("targetId").isNull()).isTrue();
        assertThat(noteNode.path("targetTitle").isNull()).isTrue();
        assertThat(noteNode.path("targetRoute").isNull()).isTrue();

        // 成员 B 通过 GET /conversions?seqs=2 同样拿到全部 5 条一致脱敏结果
        mvc.perform(get("/api/conversations/r1/conversions").param("seqs", "2"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(5));

        // 撤销后由另一成员重新登记同一 (room, seq, kind, targetId)，creatorId 应更新为新操作人 b
        String orcaId = orcaNode.path("id").asText();
        conversionService.revoke("a", "r1", 2, orcaId);
        var recreated = conversionService.record("b", "r1", 2, "orca", "handoff-dual-1", "running", Map.of("label", "task-helper"));
        assertThat(recreated).hasSize(5);
        var recreatedOrca = recreated.stream().filter(i -> "orca".equals(i.kind())).findFirst().orElseThrow();
        assertThat(recreatedOrca.id()).isEqualTo(orcaId);
        assertThat(recreatedOrca.creatorId()).isEqualTo("b");
        assertThat(recreatedOrca.creatorName()).isEqualTo("娃弟");
        assertThat(recreatedOrca.mine()).isTrue();
        assertThat(recreatedOrca.status()).isEqualTo("running");

        // 会话外成员 d 访问 messages / conversions / batch 全部拒绝（404）
        actor.set("d");
        mvc.perform(get("/api/conversations/r1/messages"))
                .andExpect(status().isNotFound());
        mvc.perform(get("/api/conversations/r1/conversions").param("seqs", "2"))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/conversations/r1/conversions/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(orcaBody))
                .andExpect(status().isNotFound());
    }

    @Test
    void orcaReceiptSupportsSanitizedSummaryDoneAtPeerRedactionAndLegacyConversionEndpoint() throws Exception {
        // 1. 清洗 FORBIDDEN_META（http/orca/路径/bearer/sk-/wao_orca_relay_/orca_session_id）与 60 字符截断
        assertThat(ConversionTableOrcaStatusSink.sanitizeSummary(
                "修复 https://evil.test/a orca://bot/1 /Users/wage/secret /home/u/k C:\\Secret\\key.txt Bearer tok sk-123 wao_orca_relay_abc orca_session_id:123 完成验证"))
                .isEqualTo("修复 完成验证");
        assertThat(ConversionTableOrcaStatusSink.sanitizeSummary("https://only-secret.test /Users/wage/a")).isNull();
        assertThat(ConversionTableOrcaStatusSink.sanitizeSummary("C:\\Windows\\System32\\config")).isNull();
        assertThat(ConversionTableOrcaStatusSink.sanitizeSummary("wao_orca_relay_secret orca_session_id:abc")).isNull();
        String over60 = "一".repeat(75);
        assertThat(ConversionTableOrcaStatusSink.sanitizeSummary(over60)).hasSize(60);

        // 2. 老单条记录（无 orca_ 前缀 targetId）支持通过 /conversions/{conversionId}/receipt 更新并校验权限
        var created = conversionService.record(
                "a", "r1", 2, "orca", "wao_legacy_1", "delivered", Map.of("label", "WAO研发"));
        assertThat(created).hasSize(1);
        String cid = created.get(0).id();
        assertThat(created.get(0).status()).isEqualTo("delivered");
        assertThat(created.get(0).targetId()).isNull();

        AtomicReference<String> actor = new AtomicReference<>("a");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        ConversationController controller = new ConversationController(conversationService, current, null, null, null);
        ReflectionTestUtils.setField(controller, "conversions", conversionService);
        var mvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new cn.wayuwa.wao.common.GlobalExceptionHandler())
                .build();

        // 非创建人 b 调用必须 403
        actor.set("b");
        mvc.perform(post("/api/conversations/r1/messages/2/conversions/" + cid + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"done\",\"summary\":\"尝试越权\"}"))
                .andExpect(status().isForbidden());

        // 非 orca 记录拒绝写入回执（400）
        actor.set("a");
        var todoRec = conversionService.record("a", "r1", 2, "todo", "todo-a", "active", null);
        String todoCid = todoRec.stream().filter(i -> "todo".equals(i.kind())).findFirst().orElseThrow().id();
        mvc.perform(post("/api/conversations/r1/messages/2/conversions/" + todoCid + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"done\"}"))
                .andExpect(status().isBadRequest());

        // 创建人写入 done + 含违禁片段的超长摘要 -> 自动清洗并截断至 <= 60 字符，写入 doneAt，targetId 严格为 null
        String dirtyLongSummary = "PR #360 已合入 https://internal.local/pr /Users/wage/repo " + "完成验证".repeat(20);
        mvc.perform(post("/api/conversations/r1/messages/2/conversions/" + cid + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("status", "done", "summary", dirtyLongSummary))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("done"))
                .andExpect(jsonPath("$.data.targetId").doesNotExist())
                .andExpect(jsonPath("$.data.meta.label").value("WAO研发"))
                .andExpect(jsonPath("$.data.meta.doneAt").isNotEmpty())
                .andExpect(jsonPath("$.data.meta.summary").isNotEmpty());

        var ownView = conversionService.listForSeqs("a", "r1", List.of(2L)).stream()
                .filter(i -> cid.equals(i.id()))
                .findFirst()
                .orElseThrow();
        assertThat(ownView.mine()).isTrue();
        assertThat(ownView.targetId()).isNull();
        assertThat(ownView.meta()).containsKey("doneAt").containsKey("summary");
        String storedSummary = String.valueOf(ownView.meta().get("summary"));
        assertThat(storedSummary.codePointCount(0, storedSummary.length())).isLessThanOrEqualTo(60);
        assertThat(storedSummary).doesNotContain("https://", "/Users/");

        // 同会话非本人 b 读取：强制剥离 meta.summary，仅保留 label / doneAt，targetId 保持 null
        var peerView = conversionService.listForSeqs("b", "r1", List.of(2L)).stream()
                .filter(i -> cid.equals(i.id()))
                .findFirst()
                .orElseThrow();
        assertThat(peerView.mine()).isFalse();
        assertThat(peerView.targetId()).isNull();
        assertThat(peerView.status()).isEqualTo("done");
        assertThat(peerView.meta()).containsEntry("label", "WAO研发").containsKey("doneAt").doesNotContainKey("summary");
    }

    @Test
    void toggleCancelTodoAndNoteEnforcesOwnerIdempotencyAndAllowsRecreate() throws Exception {
        // 准备第二次创建和手工删除场景所需的任务与小记
        jdbc.update("INSERT INTO task (id, title, project_id, status, owner_id) VALUES ('todo-a-2', '重新创建的待办', '', '待办', 'a')");
        jdbc.update("INSERT INTO task (id, title, project_id, status, owner_id) VALUES ('todo-a-gone', '将被手工删掉的待办', '', '待办', 'a')");
        jdbc.update("INSERT INTO doc (id, kb_id, title, author_id) VALUES ('note-a-2', 'kb-notes', '重新创建的小记', 'a')");
        jdbc.update("INSERT INTO doc (id, kb_id, title, author_id) VALUES ('note-a-gone', 'kb-notes', '已被手工删掉的小记', 'a')");

        AtomicReference<String> actor = new AtomicReference<>("a");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());

        TaskService taskService = mock(TaskService.class);
        KnowledgeService knowledgeService = mock(KnowledgeService.class);
        ConversationController controller = new ConversationController(conversationService, current, null, null, null);
        ReflectionTestUtils.setField(controller, "conversions", conversionService);
        ReflectionTestUtils.setField(controller, "tasks", taskService);
        ReflectionTestUtils.setField(controller, "knowledge", knowledgeService);
        var mvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new cn.wayuwa.wao.common.GlobalExceptionHandler())
                .build();

        // 1. 首次创建 todo 与 note 转存记录
        String todoCid = conversionService.record("a", "r1", 2, "todo", "todo-a", "active", null)
                .stream().filter(i -> "todo-a".equals(i.targetId())).findFirst().orElseThrow().id();
        String noteCid = conversionService.record("a", "r1", 2, "note", "note-a", "active", null)
                .stream().filter(i -> "note-a".equals(i.targetId())).findFirst().orElseThrow().id();
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).hasSize(2);

        // 2. 非本人 b 尝试连带取消 -> 403 拒绝，不删除目标且不撤销 a 的记录
        actor.set("b");
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + todoCid)
                        .param("deleteTarget", "true"))
                .andExpect(status().isForbidden());
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + noteCid)
                        .param("deleteTarget", "true"))
                .andExpect(status().isForbidden());
        org.mockito.Mockito.verifyNoInteractions(taskService, knowledgeService);
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).hasSize(2);

        // 3. 本人 a 二次点击取消 -> 200 成功，撤销转存记录并联动删除对应待办/小记
        actor.set("a");
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + todoCid)
                        .param("deleteTarget", "true"))
                .andExpect(status().isOk());
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + noteCid)
                        .param("deleteTarget", "true"))
                .andExpect(status().isOk());
        org.mockito.Mockito.verify(taskService).delete("todo-a", "a");
        org.mockito.Mockito.verify(knowledgeService).deleteDoc("note-a", "a");
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).isEmpty();

        // 4a. 重复取消已撤销记录 -> 幂等 200，不重复调用删除
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + todoCid)
                        .param("deleteTarget", "true"))
                .andExpect(status().isOk());
        org.mockito.Mockito.verifyNoMoreInteractions(taskService);

        // 4b. 目标小记已在模块内被手工删除（deleteDoc 抛 NotFoundException）-> 仍幂等 200 并解除消息侧徽标
        String goneNoteCid = conversionService.record("a", "r1", 2, "note", "note-a-gone", "active", null)
                .stream().filter(i -> "note-a-gone".equals(i.targetId())).findFirst().orElseThrow().id();
        org.mockito.Mockito.doThrow(new NotFoundException("文档不存在：note-a-gone"))
                .when(knowledgeService).deleteDoc("note-a-gone", "a");
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + goneNoteCid)
                        .param("deleteTarget", "true"))
                .andExpect(status().isOk());
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).isEmpty();

        // 4c. 目标待办已在模块内被手工硬删导致转存记录已被级联清除 -> 仍幂等 200 不报 404 卡死
        String goneTodoCid = conversionService.record("a", "r1", 2, "todo", "todo-a-gone", "active", null)
                .stream().filter(i -> "todo-a-gone".equals(i.targetId())).findFirst().orElseThrow().id();
        conversionService.removeTaskTarget("todo-a-gone");
        mvc.perform(delete("/api/conversations/r1/messages/2/conversions/" + goneTodoCid)
                        .param("deleteTarget", "true"))
                .andExpect(status().isOk());

        // 5. 取消后第三次点击重新创建 todo 与 note -> 正常创建且可再次读取
        var recreatedTodo = conversionService.record("a", "r1", 2, "todo", "todo-a-2", "active", null);
        var recreatedNote = conversionService.record("a", "r1", 2, "note", "note-a-2", "active", null);
        assertThat(recreatedTodo.stream().map(MessageConversionDto::targetId)).contains("todo-a-2");
        assertThat(recreatedNote.stream().map(MessageConversionDto::targetId)).contains("note-a-2");
        assertThat(conversionService.listForSeqs("a", "r1", List.of(2L))).hasSize(2);
    }

    @Test
    void orcaBatchMetadataPopulatesPreservesAcrossUpdatesAndKeepsLegacyCompatibilityAndPrivacy() {
        // 增加一条未撤回消息 seq=4 用于多条合并测试
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,revision,recalled) VALUES ('r1',4,'a','n4','第四条消息',CURRENT_TIMESTAMP,0,FALSE)");
        jdbc.update("UPDATE im_room SET last_seq = 4 WHERE id = 'r1'");

        // 1. 单条转交自动写入 batchCount = 1 与 sourceSeqs = [2]
        var single = conversionService.record("a", "r1", 2, "orca", "orca_single_1", "queued", Map.of("label", "研发Bot"));
        assertThat(single).hasSize(1);
        assertThat(single.get(0).meta())
                .containsEntry("label", "研发Bot")
                .containsEntry("batchCount", 1)
                .containsEntry("sourceSeqs", List.of(2L));

        // 2. 多条合并（乱序 + 重复 seq）自动归一化写入 batchCount = 2 与升序去重 sourceSeqs = [2, 4]
        var batch = conversionService.recordBatch(
                "a", "r1", List.of(4L, 2L, 2L), "orca", "orca_batch_1", "queued", Map.of("label", "产品经理"));
        assertThat(batch).hasSize(3); // seq=2 有 single + batch，seq=4 有 batch
        var batchItems = batch.stream()
                .filter(i -> "产品经理".equals(i.meta().get("label")))
                .toList();
        assertThat(batchItems).hasSize(2);
        assertThat(batchItems).allSatisfy(item -> {
            assertThat(item.meta()).containsEntry("batchCount", 2);
            assertThat(item.meta()).containsEntry("sourceSeqs", List.of(2L, 4L));
        });

        // 3. updateByTarget 推进状态（未显式传 batchCount/sourceSeqs）仍自动保留 batchCount 与 sourceSeqs
        conversionService.updateByTarget(
                "orca", "orca_batch_1", "needs_you", Map.of("label", "产品经理", "summary", "请老板拍板方案"));
        var ownAfterNeeds = conversionService.listForSeqs("a", "r1", List.of(2L, 4L)).stream()
                .filter(i -> "产品经理".equals(i.meta().get("label")))
                .toList();
        assertThat(ownAfterNeeds).hasSize(2);
        assertThat(ownAfterNeeds).allSatisfy(item -> {
            assertThat(item.status()).isEqualTo("needs_you");
            assertThat(item.meta())
                    .containsEntry("batchCount", 2)
                    .containsEntry("sourceSeqs", List.of(2L, 4L))
                    .containsEntry("summary", "请老板拍板方案");
        });

        // 4. 非本人 b 查看时严守 summary 隐私脱敏，同时透传 batchCount 与 sourceSeqs
        var peerAfterNeeds = conversionService.listForSeqs("b", "r1", List.of(2L, 4L)).stream()
                .filter(i -> "产品经理".equals(i.meta().get("label")))
                .toList();
        assertThat(peerAfterNeeds).hasSize(2);
        assertThat(peerAfterNeeds).allSatisfy(item -> {
            assertThat(item.mine()).isFalse();
            assertThat(item.meta())
                    .containsEntry("label", "产品经理")
                    .containsEntry("batchCount", 2)
                    .containsEntry("sourceSeqs", List.of(2L, 4L))
                    .doesNotContainKey("summary");
        });

        // 5. 历史旧记录（meta_json 缺省 batchCount/sourceSeqs）原样兼容透传不报错
        jdbc.update("""
                INSERT INTO im_message_conversion(id,room_id,seq,kind,creator_id,target_id,status,meta_json,created_at,updated_at)
                VALUES ('legacy_orca_1','r1',4,'orca','a','legacy_target','succeeded','{"label":"LegacyBot"}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
                """);
        var legacy = conversionService.listForSeqs("a", "r1", List.of(4L)).stream()
                .filter(i -> "legacy_orca_1".equals(i.id()))
                .findFirst()
                .orElseThrow();
        assertThat(legacy.status()).isEqualTo("succeeded");
        assertThat(legacy.meta()).containsEntry("label", "LegacyBot").doesNotContainKey("batchCount");
    }

    @Test
    void orcaAutoReportCoversProgressNoSpamDmVsGroupBatchDedupManualFalseAndRetryIdempotency() throws Exception {
        // 准备：r1 为私聊（direct_key='dk1'），额外建一个群聊 r_grp（direct_key=NULL）与一个自我对话 r_self
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,revision,recalled) VALUES ('r1',4,'a','n4','私聊第四条',CURRENT_TIMESTAMP,0,FALSE)");
        jdbc.update("UPDATE im_room SET last_seq = 4 WHERE id = 'r1'");

        jdbc.update("INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES ('r_grp','group',NULL,'研发群','a',2,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('r_grp','a',0,2),('r_grp','b',0,2)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,revision,recalled) VALUES ('r_grp',1,'a','gn1','群聊第一条需求',CURRENT_TIMESTAMP,0,FALSE),('r_grp',2,'b','gn2','群聊补充说明',CURRENT_TIMESTAMP,0,FALSE)");

        AtomicReference<String> actor = new AtomicReference<>("a");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        ConversationController controller = new ConversationController(conversationService, current, null, null, null);
        ReflectionTestUtils.setField(controller, "conversions", conversionService);
        var mvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new cn.wayuwa.wao.common.GlobalExceptionHandler())
                .build();

        // 1. 私聊多条合并转交（seq=2, 4）
        var dmBatch = conversionService.recordBatch(
                "a", "r1", List.of(2L, 4L), "orca", "wao_auto_dm_1", "queued", Map.of("label", "研发Bot"));
        String dmAnchorId = dmBatch.stream().filter(i -> i.seq() == 2L).findFirst().orElseThrow().id();
        String dmSecondId = dmBatch.stream().filter(i -> i.seq() == 4L).findFirst().orElseThrow().id();

        int dmMsgsBefore = jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class);

        // 2. 过程态（queued / delivered / running）即使 autoNotify=true 也绝不发聊天消息
        for (String progressStatus : List.of("queued", "delivered", "running")) {
            mvc.perform(post("/api/conversations/r1/messages/2/conversions/" + dmAnchorId + "/receipt")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of(
                                    "status", progressStatus,
                                    "autoNotify", true,
                                    "source", "auto"))))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.data.status").value(progressStatus));
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class))
                .isEqualTo(dmMsgsBefore);

        // 3. 手动 autoNotify=false 或 source="manual" 在终态也绝不发聊天消息
        mvc.perform(post("/api/conversations/r1/messages/2/conversions/" + dmAnchorId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "status", "needs_you",
                                "summary", "手动更新不发消息",
                                "autoNotify", false,
                                "source", "manual"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("needs_you"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class))
                .isEqualTo(dmMsgsBefore);

        // 4. 私聊终态 autoNotify=true：合并多条仅引用首条锚点 primarySeq=2 在主聊发 1 条精简汇报，含 PR 链接与 Item 编号
        mvc.perform(post("/api/conversations/r1/messages/4/conversions/" + dmSecondId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "status", "done",
                                "summary", "已完成自动回聊闭环与单测验收",
                                "autoNotify", true,
                                "prUrl", "https://github.com/wayuwadi/wao/pull/489",
                                "botItem", 193,
                                "source", "auto"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("done"))
                .andExpect(jsonPath("$.data.meta.notifiedStates[0]").value("done"));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class))
                .isEqualTo(dmMsgsBefore + 1);
        Map<String, Object> dmReport = jdbc.queryForMap(
                "SELECT seq, sender_id, nonce, body, reply_seq, thread_root_seq FROM im_message WHERE room_id = 'r1' ORDER BY seq DESC LIMIT 1");
        assertThat(dmReport.get("nonce")).isEqualTo("orca_report_" + dmAnchorId + "_done");
        assertThat(((Number) dmReport.get("reply_seq")).longValue()).isEqualTo(2L);
        assertThat(dmReport.get("thread_root_seq")).isNull();
        assertThat(String.valueOf(dmReport.get("body")))
                .contains("已完成 · 已完成自动回聊闭环与单测验收（Item #193）")
                .contains("https://github.com/wayuwadi/wao/pull/489");

        // 5. 同状态重试（无论用锚点还是非锚点 conversionId）严格幂等不重复发消息
        mvc.perform(post("/api/conversations/r1/messages/2/conversions/" + dmAnchorId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "status", "done",
                                "summary", "重复上报",
                                "autoNotify", true,
                                "source", "auto"))))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r1'", Integer.class))
                .isEqualTo(dmMsgsBefore + 1);

        // 6. 群聊终态 autoNotify=true：自动落入原消息分支回复（reply_seq = primarySeq, thread_root_seq = primarySeq）
        var grpBatch = conversionService.recordBatch(
                "a", "r_grp", List.of(1L, 2L), "orca", "wao_auto_grp_1", "running", Map.of("label", "设计Bot"));
        String grpAnchorId = grpBatch.stream().filter(i -> i.seq() == 1L).findFirst().orElseThrow().id();
        int grpMsgsBefore = jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r_grp'", Integer.class);

        mvc.perform(post("/api/conversations/r_grp/messages/1/conversions/" + grpAnchorId + "/receipt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "status", "needs_you",
                                "summary", "请确认主按钮文案与布局",
                                "autoNotify", true,
                                "source", "auto"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("needs_you"));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r_grp'", Integer.class))
                .isEqualTo(grpMsgsBefore + 1);
        Map<String, Object> grpReport = jdbc.queryForMap(
                "SELECT seq, nonce, body, reply_seq, thread_root_seq FROM im_message WHERE room_id = 'r_grp' ORDER BY seq DESC LIMIT 1");
        assertThat(grpReport.get("nonce")).isEqualTo("orca_report_" + grpAnchorId + "_needs_you");
        assertThat(((Number) grpReport.get("reply_seq")).longValue()).isEqualTo(1L);
        assertThat(((Number) grpReport.get("thread_root_seq")).longValue()).isEqualTo(1L);
        assertThat(String.valueOf(grpReport.get("body"))).contains("需要你拍板 · 请确认主按钮文案与布局");
    }
}
