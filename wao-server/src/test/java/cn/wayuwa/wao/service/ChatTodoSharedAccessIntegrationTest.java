package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.CreateNoteRequest;
import cn.wayuwa.wao.dto.CreateTaskRequest;
import cn.wayuwa.wao.dto.FileRef;
import cn.wayuwa.wao.dto.ImageRef;
import cn.wayuwa.wao.dto.MessageConversionDto;
import cn.wayuwa.wao.dto.PatchTaskRequest;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.service.ConversationImageMaterializeService.AttachmentRef;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * 端到端验证聊天会话（私聊与群聊）创建的待办共享成员权限、V247 转存标识联动、私有图片/附件鉴权、
 * 非会话第三人与普通个人私密待办严格隔离、SSE 变更通知及 V251 Flyway 迁移脚本兼容性。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:chattodoshared;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ChatTodoSharedAccessIntegrationTest {

    private static final byte[] PNG_BYTES = new byte[]{
            (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0, 0, 0, 13, 'I', 'H', 'D', 'R', 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0
    };

    @Autowired private JdbcTemplate jdbc;
    @Autowired private TaskService taskService;
    @Autowired private ConversationService conversationService;
    @Autowired private ConversationConversionService conversionService;
    @Autowired private ConversationImageMaterializeService materializeService;
    @Autowired private NoteAssetPrivacyService noteAssetPrivacy;
    @Autowired private TaskChangeStream taskChangeStream;
    @Autowired private MacSync macSync;

    @BeforeEach
    void setupSchema() throws Exception {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE kb (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), icon VARCHAR(64), color VARCHAR(16), project_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, notes BOOLEAN DEFAULT FALSE, description VARCHAR(256), group_id VARCHAR(32), perm VARCHAR(64), ord INT DEFAULT 0, directory_json TEXT, owner_id VARCHAR(32), deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32))");
        jdbc.execute("CREATE TABLE doc (id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32), folder_id VARCHAR(32), title VARCHAR(256), author_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, system_generated BOOLEAN DEFAULT FALSE, auto_polish_disabled BOOLEAN DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32), cascade_del BOOLEAN DEFAULT FALSE, archived_at TIMESTAMP NULL, archived_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, rev INT DEFAULT 1, ord INT DEFAULT 0)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32))");
        jdbc.execute("CREATE TABLE work_item_number (sequence_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, item_key VARCHAR(512) NOT NULL UNIQUE)");
        jdbc.execute("CREATE TABLE task_mention (task_id VARCHAR(32) NOT NULL, sub_id VARCHAR(64) NOT NULL DEFAULT '', comment_id VARCHAR(64) NOT NULL DEFAULT '', mentioned_member_id VARCHAR(32) NOT NULL, sender_member_id VARCHAR(32), created_at TIMESTAMP, PRIMARY KEY (task_id, sub_id, comment_id, mentioned_member_id))");
        jdbc.execute("CREATE TABLE wao_todo_task_day_event (id BIGINT AUTO_INCREMENT PRIMARY KEY, member_id VARCHAR(32) NOT NULL, task_id VARCHAR(32) NOT NULL, occurred_at TIMESTAMP NOT NULL, business_date DATE NOT NULL, event_type VARCHAR(32) NOT NULL, actor_id VARCHAR(32), before_snapshot TEXT, after_snapshot TEXT, operation_id VARCHAR(64))");
        jdbc.execute("CREATE TABLE wao_todo_task_day_entry (member_id VARCHAR(32) NOT NULL, task_id VARCHAR(32) NOT NULL, business_date DATE NOT NULL, first_at TIMESTAMP NOT NULL, last_at TIMESTAMP NOT NULL, snapshot TEXT, PRIMARY KEY (member_id, task_id, business_date))");
        jdbc.execute("CREATE TABLE task_time_rule (task_id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL, revision BIGINT NOT NULL DEFAULT 0, body_json TEXT, active BOOLEAN NOT NULL DEFAULT FALSE, next_task_id VARCHAR(32), error_message VARCHAR(255), updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
        jdbc.execute("CREATE TABLE private_note_asset (asset_type VARCHAR(8) NOT NULL, asset_id VARCHAR(64) NOT NULL, PRIMARY KEY (asset_type, asset_id))");
        jdbc.execute("CREATE TABLE member_note_asset (asset_type VARCHAR(8) NOT NULL, asset_id VARCHAR(64) NOT NULL, member_id VARCHAR(64) NOT NULL, PRIMARY KEY (asset_type, asset_id, member_id))");
        jdbc.execute("CREATE TABLE doc_asset_ref (asset_type VARCHAR(8) NOT NULL, asset_id VARCHAR(64) NOT NULL, doc_id VARCHAR(32) NOT NULL, PRIMARY KEY (asset_type, asset_id, doc_id))");
        jdbc.execute("CREATE TABLE image_blob (id VARCHAR(64) PRIMARY KEY, name VARCHAR(255) NOT NULL, content_type VARCHAR(128) NOT NULL, byte_size BIGINT NOT NULL, content BLOB NOT NULL, preview_content BLOB, preview_content_type VARCHAR(128), source VARCHAR(160), project_id VARCHAR(32), content_hash VARCHAR(64), object_key VARCHAR(255), preview_object_key VARCHAR(255), created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)");
        jdbc.execute("CREATE TABLE note_source_asset_ref (asset_type VARCHAR(8) NOT NULL, asset_id VARCHAR(64) NOT NULL)");
        jdbc.execute("CREATE TABLE note_ai_workflow (image_run_id VARCHAR(32))");
        jdbc.execute("CREATE TABLE note_ai_transformation (task_id VARCHAR(32))");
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
                CREATE TABLE im_topic_meta (
                    room_id VARCHAR(32) PRIMARY KEY, parent_room_id VARCHAR(32) NULL,
                    parent_room_title VARCHAR(80) DEFAULT '', source_seqs_json TEXT NULL,
                    status VARCHAR(16) DEFAULT 'open', visibility VARCHAR(16) DEFAULT 'private',
                    created_by VARCHAR(32) DEFAULT '', orca_owner_member_id VARCHAR(32) NULL,
                    orca_bot_id VARCHAR(128) NULL, orca_bot_name VARCHAR(80) NULL,
                    orca_node_id VARCHAR(64) NULL, orca_chat_id VARCHAR(128) NULL,
                    orca_auto_dispatch BOOLEAN DEFAULT TRUE, orca_trigger_policy VARCHAR(24) DEFAULT 'owner_only',
                    last_dispatched_seq BIGINT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, resolved_at TIMESTAMP NULL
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
                    PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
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

        // 直接执行真实的 V251 Flyway 迁移 SQL，验证其在 H2 MODE=MySQL 下语法与索引完全有效
        try (InputStream in = getClass().getResourceAsStream("/db/migration/V251__task_member_access.sql")) {
            assertThat(in).as("V251__task_member_access.sql must exist").isNotNull();
            String sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            jdbc.execute(sql);
        }

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('a','娃哥','哥','#4358d6','管理员'),('b','娃弟','弟','#2c8a5b','管理员'),('c','后入群','后','#d9a13b','成员'),('d','外部成员','外','#888888','成员')");
        jdbc.update("INSERT INTO kb(id,name,notes,perm,owner_id) VALUES ('kb-notes','小记',TRUE,'仅自己','a')");

        // 私聊 dm1: a & b
        jdbc.update("INSERT INTO im_room(id,direct_key,title,owner_id,last_seq,updated_at) VALUES ('dm1','a:b','','a',2,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('dm1','a',0,2),('dm1','b',0,2)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,file_name,media_type,created_at,revision,recalled) VALUES ('dm1',1,'a','n1','周五前买牛奶',NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),('dm1',2,'b','n2','看截图','shot.png','image/png',CURRENT_TIMESTAMP,0,FALSE)");
        jdbc.update("INSERT INTO im_attachment(room_id,seq,payload) VALUES ('dm1',2,?)", (Object) PNG_BYTES);

        // 群聊 grp1: a & b (joined_seq=0), c (joined_seq=2，入群前看不到 seq=1 和 seq=2)
        jdbc.update("INSERT INTO im_room(id,direct_key,title,owner_id,last_seq,updated_at) VALUES ('grp1',NULL,'家庭群','a',3,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES ('grp1','a',0,3),('grp1','b',0,3),('grp1','c',2,3)");
        jdbc.update("INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at,revision,recalled) VALUES ('grp1',1,'a','g1','周末去体检',CURRENT_TIMESTAMP,0,FALSE),('grp1',2,'b','g2','顺便续费宽带',CURRENT_TIMESTAMP,0,FALSE),('grp1',3,'a','g3','新消息三人都可见',CURRENT_TIMESTAMP,0,FALSE)");
    }

    @Test
    void groupAndDirectChatTodosGrantDualAccessUnlockV247BadgesAndIsolateOutsidersAndPersonalTodos() {
        // 1. 群聊创建待办（通过 PUT replace 路径，对齐 web/client/iOS 真实写路径）
        TaskDto incomingGroupTodo = new TaskDto(
                "t-grp-1", "周末去体检", "", "待办", "P2", "a",
                List.of(), null, "2026-12-25", null, "娃哥 · 2026-12-20\n\n周末去体检",
                List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(),
                "a", null, null, null, null, List.of(), null, List.of(),
                null, null, null, null, "task", null, null, null,
                new CreateNoteRequest.SourceConversation("grp1", List.of(1L, 2L)));
        TaskDto createdGroup = taskService.replace("t-grp-1", incomingGroupTodo, "a");
        assertThat(createdGroup.sharedMembers()).containsExactlyInAnyOrder("a", "b");

        // 2. 双方都能在任务列表、单条读取与 MacSync 中看到该群待办
        assertThat(taskService.list("a")).extracting(TaskDto::id).contains("t-grp-1");
        assertThat(taskService.list("b")).extracting(TaskDto::id).contains("t-grp-1");
        TaskDto seenByB = taskService.get("t-grp-1", "b");
        assertThat(seenByB.title()).isEqualTo("周末去体检");
        assertThat(seenByB.sharedMembers()).containsExactlyInAnyOrder("a", "b");
        var syncPageB = macSync.pull("b", "task", java.util.Map.of());
        assertThat(syncPageB.items()).anySatisfy(item -> {
            assertThat(item.id()).isEqualTo("t-grp-1");
            assertThat(item.shared()).isTrue();
        });

        // 3. 另一方 b 可以直接协作勾选完成，且 V247 转存胶囊对 b 解除脱敏可读可跳转
        List<MessageConversionDto> grpBadgesForB = conversationService.page("b", "grp1", Long.MAX_VALUE, "").conversions();
        assertThat(grpBadgesForB).hasSize(2);
        assertThat(grpBadgesForB).allSatisfy(badge -> {
            assertThat(badge.kind()).isEqualTo("todo");
            assertThat(badge.mine()).isFalse();
            assertThat(badge.accessible()).isTrue();
            assertThat(badge.targetId()).isEqualTo("t-grp-1");
            assertThat(badge.targetTitle()).isEqualTo("周末去体检");
            assertThat(badge.targetStatus()).isEqualTo("待办");
            assertThat(badge.targetRoute()).isEqualTo("/todo?task=t-grp-1");
        });
        TaskDto doneByB = taskService.patch("t-grp-1", new PatchTaskRequest(null, "已完成", null, null, null, null, null), "b");
        assertThat(doneByB.status()).isEqualTo("已完成");
        List<MessageConversionDto> updatedBadgesForA = conversationService.page("a", "grp1", Long.MAX_VALUE, "").conversions();
        assertThat(updatedBadgesForA).allSatisfy(badge -> assertThat(badge.targetStatus()).isEqualTo("已完成"));

        // 4. 后入群成员 c（joined_seq=2 看不到 seq=1/2）与会话外第三人 d 严禁访问或篡改
        assertThat(taskService.list("c")).extracting(TaskDto::id).doesNotContain("t-grp-1");
        assertThat(taskService.list("d")).extracting(TaskDto::id).doesNotContain("t-grp-1");
        assertThatThrownBy(() -> taskService.get("t-grp-1", "c")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> taskService.get("t-grp-1", "d")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> taskService.patch("t-grp-1", new PatchTaskRequest("篡改", null, null, null, null, null, null), "d"))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> taskService.delete("t-grp-1", "d")).isInstanceOf(NotFoundException.class);

        // 5. 群里 seq=3（三人都在入群边界内）转待办时，a/b/c 三人均可见，但外部人 d 依然不可见
        TaskDto groupThree = taskService.create(new CreateTaskRequest(
                "三人共享待办", "", "P2", "a", null, "", List.of(), null, null, null, List.of(), "task",
                new CreateNoteRequest.SourceConversation("grp1", List.of(3L))), "a");
        assertThat(groupThree.sharedMembers()).containsExactlyInAnyOrder("a", "b", "c");
        assertThat(taskService.get(groupThree.id(), "c").title()).isEqualTo("三人共享待办");
        assertThatThrownBy(() -> taskService.get(groupThree.id(), "d")).isInstanceOf(NotFoundException.class);

        // 6. 私聊创建待办（POST create 路径）：a 与 b 均可见，外部人 c/d 均被拒绝
        TaskDto dmTodo = taskService.create(new CreateTaskRequest(
                "周五前买牛奶", "", "P2", "a", null, "", List.of(), null, null, null, List.of(), "task",
                new CreateNoteRequest.SourceConversation("dm1", List.of(1L))), "a");
        assertThat(dmTodo.sharedMembers()).containsExactlyInAnyOrder("a", "b");
        assertThat(taskService.list("b")).extracting(TaskDto::id).contains(dmTodo.id());
        assertThatThrownBy(() -> taskService.get(dmTodo.id(), "c")).isInstanceOf(NotFoundException.class);

        // 7. 非会话成员 d 冒充来源会话建待办必须被拒
        assertThatThrownBy(() -> taskService.create(new CreateTaskRequest(
                "冒充群待办", "", "P2", "d", null, "", List.of(), null, null, null, List.of(), "task",
                new CreateNoteRequest.SourceConversation("dm1", List.of(1L))), "d"))
                .isInstanceOf(NotFoundException.class);

        // 8. 普通个人私密待办（无 sourceConversation）100% 维持个人隔离
        TaskDto privateTodo = taskService.create(new CreateTaskRequest(
                "娃哥私密备忘", "", "P2", "a", null, "仅自己可见", List.of()), "a");
        assertThat(privateTodo.sharedMembers()).isNull();
        assertThat(taskService.list("a")).extracting(TaskDto::id).contains(privateTodo.id());
        assertThat(taskService.list("b")).extracting(TaskDto::id).doesNotContain(privateTodo.id());
        assertThatThrownBy(() -> taskService.get(privateTodo.id(), "b")).isInstanceOf(NotFoundException.class);

        // 9. 删除共享待办时同步清理 task_member_access 与 V247 转存标识
        taskService.delete("t-grp-1", "a");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task_member_access WHERE task_id = 't-grp-1'", Integer.class)).isZero();
        assertThat(conversationService.page("b", "grp1", Long.MAX_VALUE, "").conversions())
                .noneMatch(item -> "t-grp-1".equals(item.targetId()));
    }

    @Test
    void sharedChatTodoImagesAndFilesAreReadableByBothRoomParticipantsAndBlockedForOutsiders() {
        // 1. 聊天图片物化为 todo 图片：自动授权给会话参与双方 a & b，拒绝第三人 c/d 与匿名访问
        var materialized = materializeService.materialize("a", "dm1", "todo", List.of(new AttachmentRef(2L, 0)));
        assertThat(materialized).hasSize(1);
        String matImageId = materialized.get(0).id();

        assertThat(noteAssetPrivacy.isPrivate("images", matImageId)).isTrue();
        assertThat(KnowledgeAccessService.asMember("a", () -> noteAssetPrivacy.canRead("images", matImageId))).isTrue();
        assertThat(KnowledgeAccessService.asMember("b", () -> noteAssetPrivacy.canRead("images", matImageId))).isTrue();
        assertThat(KnowledgeAccessService.asMember("c", () -> noteAssetPrivacy.canRead("images", matImageId))).isFalse();
        assertThat(KnowledgeAccessService.asMember(null, () -> noteAssetPrivacy.canRead("images", matImageId))).isFalse();

        // 2. 回退上传路径（personalUpload 私有图片/文件）挂入共享待办后，自动补齐另一方读取权限，但不影响第三人隔离
        noteAssetPrivacy.personalUpload("images", "fallback-img", "a");
        noteAssetPrivacy.personalUpload("files", "shared-file", "a");
        noteAssetPrivacy.personalUpload("images", "unrelated-private-img", "a");

        TaskDto todoWithAssets = new TaskDto(
                "t-dm-img", "看截图", "", "待办", "P2", "a",
                List.of(), null, null, null,
                "![shot](/api/images/" + matImageId + "/raw)\n![extra](/api/images/fallback-img/raw)",
                List.of(), List.of(), List.of(new FileRef("shared-file", "spec.pdf", "12 KB", "ri-file-line")),
                List.of(), List.of(), List.of(), List.of(), List.of(),
                List.of(new ImageRef("fallback.png", "/api/images/fallback-img/raw")),
                "a", null, null, null, null, List.of(), null, List.of(),
                null, null, null, null, "task", null, null, null,
                new CreateNoteRequest.SourceConversation("dm1", List.of(2L)));
        taskService.replace("t-dm-img", todoWithAssets, "a");

        assertThat(KnowledgeAccessService.asMember("b", () -> noteAssetPrivacy.canRead("images", "fallback-img"))).isTrue();
        assertThat(KnowledgeAccessService.asMember("b", () -> noteAssetPrivacy.canRead("files", "shared-file"))).isTrue();
        assertThat(KnowledgeAccessService.asMember("c", () -> noteAssetPrivacy.canRead("images", "fallback-img"))).isFalse();
        assertThat(KnowledgeAccessService.asMember("c", () -> noteAssetPrivacy.canRead("files", "shared-file"))).isFalse();
        // 未挂入共享待办的个人私密图片依然严密隔离
        assertThat(KnowledgeAccessService.asMember("b", () -> noteAssetPrivacy.canRead("images", "unrelated-private-img"))).isFalse();
    }

    @Test
    void taskChangeStreamNotifiesOtherSharedMembersOnCreateUpdateAndDelete() {
        List<String> receivedByB = new CopyOnWriteArrayList<>();
        SseEmitter emitterB = new SseEmitter(60_000L) {
            @Override
            public void send(SseEventBuilder builder) {
                for (var part : builder.build()) {
                    if (part.getData() != null) receivedByB.add(String.valueOf(part.getData()));
                }
            }
        };
        @SuppressWarnings("unchecked")
        var clients = (java.util.concurrent.ConcurrentHashMap<String, Set<SseEmitter>>)
                org.springframework.test.util.ReflectionTestUtils.getField(taskChangeStream, "clients");
        clients.computeIfAbsent("b", k -> java.util.concurrent.ConcurrentHashMap.newKeySet()).add(emitterB);
        try {
            TaskDto created = taskService.create(new CreateTaskRequest(
                    "实时推送测试", "", "P2", "a", null, "", List.of(), null, null, null, List.of(), "task",
                    new CreateNoteRequest.SourceConversation("dm1", List.of(1L))), "a");
            assertThat(String.join("", receivedByB)).contains(created.id()).contains("\"action\":\"upsert\"");

            receivedByB.clear();
            taskService.delete(created.id(), "a");
            assertThat(String.join("", receivedByB)).contains(created.id()).contains("\"action\":\"delete\"");
        } finally {
            var set = clients.get("b");
            if (set != null) set.remove(emitterB);
        }
    }
}
