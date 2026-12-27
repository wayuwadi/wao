package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.ReorderSubtasksRequest;
import cn.wayuwa.wao.dto.Step;
import cn.wayuwa.wao.dto.TaskDto;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

/** 同父级子任务持久化重排集成测试（H2 MODE=MySQL），覆盖内嵌子任务与独立子任务双链路。 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:subtaskreorder;DB_CLOSE_DELAY=-1;MODE=MySQL")
class SubtaskReorderIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private TaskService taskService;
    @Autowired private SubtaskMoveService subtaskMoveService;
    @Autowired private TaskHierarchyService taskHierarchyService;

    @BeforeEach
    void setupSchema() {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT, notify_enabled BOOLEAN DEFAULT TRUE)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL)");
        jdbc.execute("CREATE INDEX idx_task_parent_sort ON task (parent_task_id, sort_order)");
        jdbc.execute("CREATE TABLE work_item_number (sequence_id BIGINT AUTO_INCREMENT PRIMARY KEY, item_key VARCHAR(256) UNIQUE NOT NULL)");
        jdbc.execute("CREATE TABLE task_member_access (task_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, granted_by VARCHAR(32) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (task_id, member_id))");
        jdbc.execute("CREATE TABLE task_mention (task_id VARCHAR(32) NOT NULL, sub_id VARCHAR(64) NOT NULL DEFAULT '', comment_id VARCHAR(64) NOT NULL DEFAULT '', mentioned_member_id VARCHAR(32) NOT NULL, sender_member_id VARCHAR(32), created_at TIMESTAMP, PRIMARY KEY (task_id, sub_id, comment_id, mentioned_member_id))");
        jdbc.execute("CREATE TABLE wao_todo_task_day_event (id BIGINT AUTO_INCREMENT PRIMARY KEY, member_id VARCHAR(32) NOT NULL, task_id VARCHAR(32) NOT NULL, occurred_at TIMESTAMP NOT NULL, business_date DATE NOT NULL, event_type VARCHAR(32) NOT NULL, actor_id VARCHAR(32), before_snapshot TEXT, after_snapshot TEXT, operation_id VARCHAR(64))");
        jdbc.execute("CREATE TABLE wao_todo_task_day_entry (member_id VARCHAR(32) NOT NULL, task_id VARCHAR(32) NOT NULL, business_date DATE NOT NULL, first_at TIMESTAMP NOT NULL, last_at TIMESTAMP NOT NULL, snapshot TEXT, PRIMARY KEY (member_id, task_id, business_date))");

        jdbc.update("INSERT INTO member (id, name, initial, color, role) VALUES ('wg', '娃哥', '哥', '#4358d6', '管理员')");
        jdbc.update("INSERT INTO member (id, name, initial, color, role) VALUES ('wd', '娃弟', '弟', '#2c8a5b', '成员')");
        jdbc.update("INSERT INTO member (id, name, initial, color, role) VALUES ('outsider', '访客', '客', '#5a5e6b', '成员')");
        jdbc.update("INSERT INTO project (id, name, area, status, health, progress, owner_id, visibility, detail_json) VALUES ('p1', '研发项目', 'career', '进行中', '正常', 0, 'wg', '仅项目成员', '{\"members\":[\"wg\",\"wd\"]}')");
    }

    private void insertTask(String id, String title, String projectId, String pr, String ownerId, String parentTaskId, LocalDateTime createdAt, String detailJson) {
        jdbc.update("""
                INSERT INTO task (id, title, project_id, status, pr, owner_id, description, detail_json, created_by, created_at, updated_at, parent_task_id)
                VALUES (?, ?, ?, '待办', ?, ?, '', ?, ?, ?, ?, ?)
                """, id, title, projectId, pr, ownerId, detailJson, ownerId, createdAt, createdAt, parentTaskId);
    }

    @Test
    void embeddedSubtaskReorderPersistsAcrossReadsAndAppendsNewSubtasksDeterministically() {
        String detail = """
                {
                  "subs": [
                    {"id":"s1","text":"需求确认","done":false,"desc":"","images":[]},
                    {"id":"s2","text":"接口联调","done":false,"desc":"","images":[]},
                    {"id":"s3","text":"灰度验证","done":false,"desc":"","images":[]}
                  ],
                  "customMarker": "keep-me"
                }
                """;
        insertTask("t1", "分润系统需求", "p1", "P1", "wg", null, LocalDateTime.of(2026, 12, 20, 10, 0), detail);

        TaskDto reordered = subtaskMoveService.reorder("t1", new ReorderSubtasksRequest(null, List.of("s3", "s1", "s2")), "wg");
        assertThat(reordered.subs()).extracting(Step::id, Step::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("s3", 0),
                        org.assertj.core.groups.Tuple.tuple("s1", 1),
                        org.assertj.core.groups.Tuple.tuple("s2", 2));

        // 再次查询单条和列表均保持一致顺序
        TaskDto fetched = taskService.get("t1", "wg");
        assertThat(fetched.subs()).extracting(Step::id, Step::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("s3", 0),
                        org.assertj.core.groups.Tuple.tuple("s1", 1),
                        org.assertj.core.groups.Tuple.tuple("s2", 2));
        TaskDto listed = taskService.list("wg").stream().filter(t -> "t1".equals(t.id())).findFirst().orElseThrow();
        assertThat(listed.subs()).extracting(Step::id).containsExactly("s3", "s1", "s2");

        // 模拟旧客户端（未传 sortOrder）新增一条子任务，原有 sortOrder 不丢失，新增子任务稳定追加到末尾（sortOrder=3）
        List<Step> legacyClientSubs = List.of(
                new Step("灰度验证", false, "s3", "", List.of()),
                new Step("需求确认", false, "s1", "", List.of()),
                new Step("接口联调", false, "s2", "", List.of()),
                new Step("上线复盘", false, "s4", "", List.of()));
        TaskDto afterAdd = taskService.replace("t1", fetched.withNumbers(fetched.number(), legacyClientSubs), "wg");
        assertThat(afterAdd.subs()).extracting(Step::id, Step::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("s3", 0),
                        org.assertj.core.groups.Tuple.tuple("s1", 1),
                        org.assertj.core.groups.Tuple.tuple("s2", 2),
                        org.assertj.core.groups.Tuple.tuple("s4", 3));
        assertThat(afterAdd.pr()).isEqualTo("P1");
    }

    @Test
    void embeddedSubtaskReorderPreservesConcurrentAndNestedSiblingsAndRejectsCrossParentOrUnauthorized() {
        String detail = """
                {
                  "subs": [
                    {"id":"s1","text":"阶段一","done":false,"desc":"","images":[]},
                    {"id":"s1a","text":"子步骤A","done":false,"desc":"","images":[],"parentId":"s1"},
                    {"id":"s1b","text":"子步骤B","done":false,"desc":"","images":[],"parentId":"s1"},
                    {"id":"s2","text":"阶段二","done":false,"desc":"","images":[]},
                    {"id":"s3","text":"并发新增阶段三","done":false,"desc":"","images":[]}
                  ]
                }
                """;
        insertTask("t1", "主任务", "p1", "P1", "wg", null, LocalDateTime.of(2026, 12, 20, 10, 0), detail);

        // 局部 ID 列表重排：只传 [s2, s1]，未传的 s3 不能丢失且排在其后，s1 的子节点不受影响
        TaskDto partial = subtaskMoveService.reorder("t1", new ReorderSubtasksRequest(null, List.of("s2", "s1")), "wg");
        assertThat(partial.subs().stream().filter(s -> s.parentId() == null).toList())
                .extracting(Step::id, Step::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("s2", 0),
                        org.assertj.core.groups.Tuple.tuple("s1", 1),
                        org.assertj.core.groups.Tuple.tuple("s3", 2));

        // 仅重排 s1 下级子步骤
        TaskDto nested = subtaskMoveService.reorder("t1", new ReorderSubtasksRequest("s1", List.of("s1b", "s1a")), "wg");
        assertThat(nested.subs().stream().filter(s -> "s1".equals(s.parentId())).toList())
                .extracting(Step::id, Step::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("s1b", 0),
                        org.assertj.core.groups.Tuple.tuple("s1a", 1));

        // 拒绝跨父级、重复 ID、循环自引用、无权限
        assertThatThrownBy(() -> subtaskMoveService.reorder("t1", new ReorderSubtasksRequest(null, List.of("s1", "s1a")), "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> subtaskMoveService.reorder("t1", new ReorderSubtasksRequest("s1", List.of("s1", "s1a")), "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> subtaskMoveService.reorder("t1", new ReorderSubtasksRequest(null, List.of("s1", "s1")), "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> subtaskMoveService.reorder("t1", new ReorderSubtasksRequest(null, List.of("s1", "s2")), "outsider"))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void sharedInboxTaskAllowsSharedMemberToReorderSubtasks() {
        String detail = "{\"subs\":[{\"id\":\"s1\",\"text\":\"步骤1\",\"done\":false,\"desc\":\"\",\"images\":[]},{\"id\":\"s2\",\"text\":\"步骤2\",\"done\":false,\"desc\":\"\",\"images\":[]}]}";
        insertTask("inbox1", "共享待办", "", "P0", "wg", null, LocalDateTime.of(2026, 12, 21, 9, 0), detail);
        jdbc.update("INSERT INTO task_member_access (task_id, member_id, granted_by) VALUES ('inbox1', 'wd', 'wg')");

        TaskDto updated = subtaskMoveService.reorder("inbox1", new ReorderSubtasksRequest(null, List.of("s2", "s1")), "wd");
        assertThat(updated.subs()).extracting(Step::id, Step::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("s2", 0),
                        org.assertj.core.groups.Tuple.tuple("s1", 1));
        assertThatThrownBy(() -> subtaskMoveService.reorder("inbox1", new ReorderSubtasksRequest(null, List.of("s1", "s2")), "outsider"))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void fullChildTaskReorderPersistsAndPreservesConcurrentChildrenAndTopLevelOrder() {
        insertTask("topA", "顶层任务A", "p1", "P0", "wg", null, LocalDateTime.of(2026, 12, 20, 8, 0), "{}");
        insertTask("parent", "父任务", "p1", "P1", "wg", null, LocalDateTime.of(2026, 12, 20, 9, 0), "{}");
        insertTask("otherParent", "另一父任务", "p1", "P1", "wg", null, LocalDateTime.of(2026, 12, 20, 9, 5), "{}");
        insertTask("c1", "子任务1", "p1", "P2", "wg", "parent", LocalDateTime.of(2026, 12, 20, 10, 0), "{}");
        insertTask("c2", "子任务2", "p1", "P2", "wg", "parent", LocalDateTime.of(2026, 12, 20, 10, 1), "{}");
        insertTask("c3", "并发新增子任务3", "p1", "P2", "wg", "parent", LocalDateTime.of(2026, 12, 20, 10, 2), "{}");
        insertTask("otherChild", "其他父级子任务", "p1", "P2", "wg", "otherParent", LocalDateTime.of(2026, 12, 20, 10, 3), "{}");

        // 局部列表重排 [c2, c1]，并发新增 c3 保留并排到末尾
        List<TaskDto> reordered = taskHierarchyService.reorderChildren("parent", List.of("c2", "c1"), "wg");
        assertThat(reordered).extracting(TaskDto::id, TaskDto::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("c2", 0),
                        org.assertj.core.groups.Tuple.tuple("c1", 1),
                        org.assertj.core.groups.Tuple.tuple("c3", 2));

        // 列表查询返回确定顺序且不破坏顶层任务顺序与优先级
        List<TaskDto> all = taskService.list("wg");
        assertThat(all.stream().filter(t -> t.parentTaskId() == null).toList())
                .extracting(TaskDto::id, TaskDto::pr)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("topA", "P0"),
                        org.assertj.core.groups.Tuple.tuple("parent", "P1"),
                        org.assertj.core.groups.Tuple.tuple("otherParent", "P1"));
        assertThat(all.stream().filter(t -> "parent".equals(t.parentTaskId())).toList())
                .extracting(TaskDto::id, TaskDto::sortOrder)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("c2", 0),
                        org.assertj.core.groups.Tuple.tuple("c1", 1),
                        org.assertj.core.groups.Tuple.tuple("c3", 2));

        // 拒绝跨父级、顶层任务、自引用及无权限
        assertThatThrownBy(() -> taskHierarchyService.reorderChildren("parent", List.of("c1", "otherChild"), "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> taskHierarchyService.reorderChildren("parent", List.of("c1", "topA"), "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> taskHierarchyService.reorderChildren("parent", List.of("parent", "c1"), "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> taskHierarchyService.reorderChildren("parent", List.of("c1", "c2"), "outsider"))
                .isInstanceOf(NotFoundException.class);

        // 移回顶层后清空 sortOrder，再移入已排序父级时稳定追加末尾
        TaskDto detached = taskHierarchyService.move("c2", null, "parent", "wg");
        assertThat(detached.parentTaskId()).isNull();
        assertThat(detached.sortOrder()).isNull();
        TaskDto reattached = taskHierarchyService.move("c2", "parent", null, "wg");
        assertThat(reattached.parentTaskId()).isEqualTo("parent");
        assertThat(reattached.sortOrder()).isEqualTo(3);
    }
}
