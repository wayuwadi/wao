package cn.wayuwa.wao.mapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.controller.NotificationCenterController;
import cn.wayuwa.wao.dto.CommentDto;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.dto.NotificationCenterDto;
import cn.wayuwa.wao.dto.Step;
import cn.wayuwa.wao.dto.TaskDetail;
import cn.wayuwa.wao.service.MemberService;
import cn.wayuwa.wao.service.NotificationCenterService;
import cn.wayuwa.wao.service.NotificationSettingsService;
import cn.wayuwa.wao.service.TaskMentionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;

/** 验证 task_mention 物化索引维护、通知中心无 JSON_TABLE 查询及轻量 ETag/304 行为。 */
@SpringBootTest(properties =
        "spring.datasource.url=jdbc:h2:mem:taskmentionopt;DB_CLOSE_DELAY=-1;MODE=MySQL")
class TaskMentionAndNotificationCenterTest {

    @Autowired private TaskMentionMapper mentionMapper;
    @Autowired private NotificationCenterMapper notificationMapper;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ObjectMapper json;
    @MockBean private MemberService memberService;

    private TaskMentionService mentionService;

    @BeforeEach
    void setup() {
        mentionService = new TaskMentionService(mentionMapper, memberService, json);
        when(memberService.list()).thenReturn(List.of(
                new MemberDto("wg", "娃哥", "哥", "#4358d6", "管理员"),
                new MemberDto("wd", "娃弟", "弟", "#2c8a5b", "成员"),
                new MemberDto("wd2", "娃弟二号", "二", "#d64358", "成员")));

        jdbc.execute("""
                CREATE ALIAS IF NOT EXISTS JSON_QUOTE AS $$
                String jsonQuote(String value) {
                    return value == null ? "null" : "\\"" + value + "\\"";
                }
                $$
                """);
        jdbc.execute("""
                CREATE ALIAS IF NOT EXISTS JSON_CONTAINS AS $$
                boolean jsonContains(String target, String candidate, String path) {
                    return target != null && candidate != null && target.contains(candidate);
                }
                $$
                """);
        jdbc.execute("DROP TABLE IF EXISTS task_mention");
        jdbc.execute("DROP TABLE IF EXISTS internal_notification");
        jdbc.execute("DROP TABLE IF EXISTS shared_chat_message");
        jdbc.execute("DROP TABLE IF EXISTS ai_task_run");
        jdbc.execute("DROP TABLE IF EXISTS account_login_event");
        jdbc.execute("DROP TABLE IF EXISTS task");
        jdbc.execute("DROP TABLE IF EXISTS project");
        jdbc.execute("DROP TABLE IF EXISTS member");

        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), color VARCHAR(7), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, owner_id VARCHAR(32), detail_json CLOB)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), detail_json CLOB)");
        jdbc.execute("""
                CREATE TABLE task_mention (
                    mentioned_member_id VARCHAR(32) NOT NULL,
                    event_id VARCHAR(160) NOT NULL,
                    task_id VARCHAR(32) NOT NULL,
                    sub_id VARCHAR(64) NOT NULL DEFAULT '',
                    comment_ordinal INT NOT NULL,
                    author_member_id VARCHAR(32) NULL,
                    comment_text TEXT NOT NULL,
                    occurred_at TIMESTAMP NULL,
                    PRIMARY KEY (mentioned_member_id, event_id)
                )
                """);
        jdbc.execute("CREATE TABLE internal_notification (id VARCHAR(64) PRIMARY KEY, member_id VARCHAR(64), title TEXT, body TEXT, target_path TEXT, created_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE shared_chat_message (id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32), content TEXT, source VARCHAR(16), deleted INT DEFAULT 0, created_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE ai_task_run (id VARCHAR(32) PRIMARY KEY, project_id VARCHAR(32), task_id VARCHAR(32), requested_by VARCHAR(32), status VARCHAR(32), finished_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE account_login_event (id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32), logged_in_at TIMESTAMP)");

        jdbc.update("INSERT INTO member(id,name,color) VALUES ('wg','娃哥','#4358d6'),('wd','娃弟','#2c8a5b'),('wd2','娃弟二号','#d64358')");
        jdbc.update("INSERT INTO project(id,owner_id,detail_json) VALUES ('p1','wg','{\"members\":[\"wg\",\"wd\"]}'),('p-private','wg','{\"members\":[\"wg\"]}')");
        jdbc.update("INSERT INTO task(id,title,project_id,detail_json) VALUES ('t1','性能优化','p1',NULL),('t-priv','私有任务','p-private',NULL)");
    }

    @Test
    void syncMaintainsTaskAndSubtaskMentionsRespectsBoundariesAndCleansUpOnUpdateAndDelete() throws Exception {
        var detail = new TaskDetail(
                List.of(), List.of(),
                List.of(new Step("子项A", false, "s1", null, null, null, null, null, null, null, null, null, null,
                        List.of(new CommentDto("sc1", "wg", "2026-12-19T10:05:00+08:00", "请 @娃弟，复核子任务")))),
                List.of(), List.of(), List.of(),
                List.of(
                        new CommentDto("c1", "wg", "2026-12-19T10:00:00+08:00", "辛苦 @娃弟 看一下，顺便 @娃哥 自己不入索引"),
                        new CommentDto("c2", "wg", "2026-12-19T10:01:00+08:00", "前缀边界测试 @娃弟二号 不应误匹配娃弟")),
                List.of(), List.of(), List.of(), null);

        mentionService.sync("t1", detail);
        mentionService.sync("t-priv", detail);

        // NotificationCenterMapper 不再依赖 JSON_TABLE，也不再输出遗留 /?chat=1 入口。
        assertThat(NotificationCenterMapper.EVENT_UNION).doesNotContain("JSON_TABLE");
        assertThat(NotificationCenterMapper.EVENT_UNION).doesNotContain("/?chat=1");
        var events = jdbc.query(
                NotificationCenterMapper.TASK_MENTION_EVENTS.replace("#{memberId}", "?"),
                (rs, n) -> rs.getString("event_id") + "|" + rs.getString("target_path") + "|" + rs.getString("actor_name"),
                "wd", "wd", "wd");
        assertThat(events).containsExactlyInAnyOrder(
                "mention-comment:t1:1|/projects/p1?task=t1|娃哥",
                "mention-sub-comment:t1:s1:1|/projects/p1?task=t1&sub=s1|娃哥");

        // 结合 task.detail_json 后，服务层批量补齐 &comment=<commentId>（无 id 的历史评论保持兼容）。
        jdbc.update("UPDATE task SET detail_json = ? WHERE id = 't1'", json.writeValueAsString(detail));
        var preferences = mock(MemberPreferenceMapper.class);
        var settings = mock(NotificationSettingsService.class);
        when(settings.personalPolicy("wd")).thenReturn(
                new cn.wayuwa.wao.dto.NotificationSettingsDto.PersonalPolicy(true, true, true, true, true, true));
        var centerService = new NotificationCenterService(notificationMapper, preferences, settings);
        var taskRows = jdbc.query(
                NotificationCenterMapper.TASK_MENTION_EVENTS.replace("#{memberId}", "?"),
                (rs, n) -> {
                    var row = new cn.wayuwa.wao.domain.NotificationEventRow();
                    row.setEventId(rs.getString("event_id"));
                    row.setEventType(rs.getString("event_type"));
                    row.setTitle(rs.getString("title"));
                    row.setDetail(rs.getString("detail"));
                    row.setActorName(rs.getString("actor_name"));
                    row.setTargetPath(rs.getString("target_path"));
                    row.setSeverity(rs.getString("severity"));
                    return row;
                },
                "wd", "wd", "wd");
        var loadedDetails = notificationMapper.taskDetailsByIds(List.of("t1"));
        assertThat(loadedDetails).singleElement().satisfies(r -> assertThat(r.id()).isEqualTo("t1"));
        var detailMap = java.util.Map.of("t1", detail);
        assertThat(taskRows)
                .extracting(r -> r.getEventId() + "|" + NotificationCenterService.resolveTargetPath(r, detailMap))
                .containsExactlyInAnyOrder(
                        "mention-comment:t1:1|/projects/p1?task=t1&comment=c1",
                        "mention-sub-comment:t1:s1:1|/projects/p1?task=t1&sub=s1&comment=sc1");
        assertThat(centerService).isNotNull();

        // 新会话消息通知（带 room 与可选 message）进入 feedStamp，旧共享聊通知不再指向 /?chat=1。
        jdbc.update(
                "INSERT INTO internal_notification(id,member_id,title,body,target_path,created_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)",
                "mention-chat:room-1:42", "wd", "娃哥 在会话中 @ 了你", "请看第 42 条", "/communication?room=room-1&message=42");
        jdbc.update(
                "INSERT INTO internal_notification(id,member_id,title,body,target_path,created_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)",
                "mention-chat:room-2", "wd", "娃哥 在会话中 @ 了你", "请进房间查看", "/communication?room=room-2");
        var stampWithChat = notificationMapper.feedStamp("wd");
        assertThat(stampWithChat.routineCount()).isEqualTo(2L);

        // 娃弟二号应匹配到 c2（不含误匹配）
        Integer wd2Rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM task_mention WHERE task_id = 't1' AND mentioned_member_id = 'wd2'",
                Integer.class);
        assertThat(wd2Rows).isEqualTo(1);

        // feedStamp 能读取真实计数与长度
        var stampBefore = notificationMapper.feedStamp("wd");
        assertThat(stampBefore.mentionCount()).isEqualTo(4L);

        // 编辑评论去除 @娃弟 后索引同步更新
        var edited = new TaskDetail(
                List.of(), List.of(), List.of(), List.of(), List.of(), List.of(),
                List.of(new CommentDto("c1", "wg", "2026-12-19T10:00:00+08:00", "已改为普通评论")),
                List.of(), List.of(), List.of(), null);
        mentionService.sync("t1", edited);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task_mention WHERE task_id = 't1'", Integer.class)).isZero();

        // 删除任务彻底清理索引
        mentionService.delete("t-priv");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task_mention WHERE task_id = 't-priv'", Integer.class)).isZero();
    }

    @Test
    void notificationCenterControllerSupportsEtag304AfterAuthentication() {
        var service = mock(NotificationCenterService.class);
        var current = mock(CurrentMember.class);
        var request = mock(HttpServletRequest.class);
        var controller = new NotificationCenterController(service, current);

        // 未登录直接 401，绝不走 ETag/304
        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn("\"etag-1\"");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> controller.get(request))
                .isInstanceOf(UnauthorizedException.class);

        when(current.id(request)).thenReturn("wd");
        when(request.getParameter("includeInternal")).thenReturn("true");
        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn(null);
        when(service.etag("wd", true)).thenReturn("\"etag-1\"");
        when(service.get("wd", true)).thenReturn(new NotificationCenterDto(List.of(), List.of(), 0, null));

        var first = controller.get(request);
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(first.getHeaders().getETag()).isEqualTo("\"etag-1\"");
        assertThat(first.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        verify(service, times(1)).get("wd", true);

        // 命中 304 跳过 service.get() 重查询
        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn("\"etag-1\"");
        var notModified = controller.get(request);
        assertThat(notModified.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(notModified.getHeaders().getETag()).isEqualTo("\"etag-1\"");
        assertThat(notModified.getBody()).isNull();
        verify(service, times(1)).get("wd", true);
    }
}
