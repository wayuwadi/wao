package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.dto.Step;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.TaskNlDtos.CreateProposal;
import cn.wayuwa.wao.dto.TaskNlDtos.FieldChange;
import cn.wayuwa.wao.dto.TaskNlDtos.UpdateProposal;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class TaskNlProposalParserTest {

    private final TaskNlProposalParser parser = new TaskNlProposalParser(new ObjectMapper());
    private final Map<String, String> projects = Map.of("p1", "产品迭代", "p2", "生活日常");

    @Test void parsesMultipleCreateTasksWithSubtasksTagsAndSchedules() {
        String raw = """
                ```json
                {
                  "summary": "识别到 2 条任务",
                  "warnings": [],
                  "tasks": [
                    {
                      "title": "完成登录态排查并给测试反馈",
                      "projectName": "产品迭代",
                      "pr": "P1",
                      "status": "进行中",
                      "due": "2026-12-05",
                      "startAt": "2026-12-04T15:00",
                      "endAt": "",
                      "desc": "核查刷新令牌并发逻辑",
                      "tags": ["排查", "#登录态", "排查"],
                      "subtasks": [
                        {"title": "复现弱网掉线", "pr": "P1", "due": "2026-12-04", "done": false},
                        {"title": "补充回归用例", "pr": "P2", "due": "", "done": false}
                      ]
                    },
                    {
                      "title": "预约体检",
                      "projectId": "unknown-proj",
                      "pr": "P9",
                      "start": "2026-12-08",
                      "schedulePeriod": "MORNING",
                      "tags": ["生活"],
                      "subtasks": []
                    }
                  ]
                }
                ```
                """;
        CreateProposal proposal = parser.parseCreate(raw, "p2", projects);
        assertThat(proposal.summary()).isEqualTo("识别到 2 条任务");
        assertThat(proposal.tasks()).hasSize(2);

        var first = proposal.tasks().get(0);
        assertThat(first.project()).isEqualTo("p1");
        assertThat(first.pr()).isEqualTo("P1");
        assertThat(first.status()).isEqualTo("进行中");
        assertThat(first.start()).isEqualTo("2026-12-04");
        assertThat(first.startAt()).isEqualTo("2026-12-04T15:00");
        assertThat(first.endAt()).isEqualTo("2026-12-04T16:00");
        assertThat(first.tags()).containsExactly("排查", "登录态");
        assertThat(first.subtasks()).hasSize(2);

        var second = proposal.tasks().get(1);
        assertThat(second.project()).isEqualTo("p2");
        assertThat(second.pr()).isEqualTo("P2");
        assertThat(second.schedulePeriod()).isEqualTo("MORNING");
        assertThat(proposal.warnings()).anyMatch(w -> w.contains("回退到默认清单"));
    }

    @Test void dropsInvalidCalendarDatesAndRejectsMalformedJson() {
        String raw = """
                {
                  "summary": "日期检查",
                  "tasks": [
                    {
                      "title": "无效日期任务",
                      "due": "2026-02-30",
                      "startAt": "2026-12-04T25:00"
                    }
                  ]
                }
                """;
        CreateProposal proposal = parser.parseCreate(raw, "", projects);
        assertThat(proposal.tasks().get(0).due()).isEmpty();
        assertThat(proposal.tasks().get(0).startAt()).isEmpty();
        assertThat(proposal.warnings()).hasSizeGreaterThanOrEqualTo(2);

        assertThatThrownBy(() -> parser.parseCreate("没有 JSON 输出", "", projects))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("无法解析");
    }

    @Test void parsesUpdateWithFieldDiffProgressCommentAndSubtaskValidation() {
        TaskDto current = sampleTask("t1", "登录态排查", "p1", "待办", "P2", "2026-12-04", "task", List.of(
                new Step("复现问题", false, "s1", "", List.of(), 1L),
                new Step("回归验证", false, "s2", "", List.of(), 2L)
        ));
        String raw = """
                {
                  "summary": "推进状态并延期到下周五",
                  "changes": {
                    "title": "登录态排查",
                    "status": "进行中",
                    "due": "2026-12-11",
                    "pr": "P1"
                  },
                  "descriptionChange": {"mode": "NONE", "text": ""},
                  "progressNote": {"text": "刚与前端完成联调，定位到 Token 并发刷新问题。"},
                  "subtaskUpdates": [
                    {"subId": "s1", "state": "已完成"},
                    {"subId": "missing-sub", "state": "已完成"}
                  ],
                  "subtaskAdds": [{"title": "补充并发锁单测", "pr": "P1", "due": "2026-12-10"}],
                  "tagsToAdd": ["已定位根因", "旧标签"],
                  "tagsToRemove": ["旧标签", "不存在"]
                }
                """;
        UpdateProposal proposal = parser.parseUpdate(raw, current, null, List.of("旧标签"), projects, false);
        assertThat(proposal.fieldChanges()).extracting(FieldChange::field)
                .containsExactly("status", "pr", "due");
        assertThat(proposal.progressNote()).isNotNull();
        assertThat(proposal.progressNote().defaultTarget()).isEqualTo("COMMENT");
        assertThat(proposal.progressNote().text()).contains("Token 并发刷新问题");
        assertThat(proposal.subtaskUpdates()).hasSize(1);
        assertThat(proposal.subtaskUpdates().get(0).subId()).isEqualTo("s1");
        assertThat(proposal.subtaskAdds()).hasSize(1);
        assertThat(proposal.tagsToAdd()).containsExactly("已定位根因");
        assertThat(proposal.tagsToRemove()).containsExactly("旧标签");
        assertThat(proposal.warnings()).anyMatch(w -> w.contains("missing-sub"));
    }

    @Test void enforcesNoteAndSubtaskBoundariesOnUpdate() {
        TaskDto noteTask = sampleTask("t-note", "随手记", "p1", "待办", "P2", "", "note", List.of());
        String noteRaw = """
                {
                  "summary": "笔记修改",
                  "changes": {"title": "新笔记标题", "due": "2026-12-10", "status": "已完成"},
                  "subtaskAdds": [{"title": "非法子任务"}],
                  "progressNote": {"text": "追加一条思考"}
                }
                """;
        UpdateProposal noteProposal = parser.parseUpdate(noteRaw, noteTask, null, List.of(), projects, false);
        assertThat(noteProposal.fieldChanges()).extracting(FieldChange::field).containsExactly("title");
        assertThat(noteProposal.subtaskAdds()).isEmpty();
        assertThat(noteProposal.warnings()).anyMatch(w -> w.contains("笔记不支持"));

        TaskDto parentTask = sampleTask("t-parent", "父任务", "p1", "待办", "P2", "", "task", List.of(
                new Step("子步骤", false, "s1", "", List.of(), 1L, null, "me", "", "未开始", null, null, null, null, "P2")
        ));
        String subRaw = """
                {
                  "summary": "子任务更新",
                  "changes": {"status": "待办", "projectId": "p2"}
                }
                """;
        UpdateProposal subProposal = parser.parseUpdate(subRaw, parentTask, "s1", List.of(), projects, true);
        assertThat(subProposal.fieldChanges()).isEmpty();

        String subProgressRaw = """
                {
                  "summary": "子任务推进",
                  "changes": {"status": "进行中", "pr": "P0"}
                }
                """;
        UpdateProposal subProgress = parser.parseUpdate(subProgressRaw, parentTask, "s1", List.of(), projects, true);
        assertThat(subProgress.fieldChanges()).extracting(FieldChange::field).containsExactly("status", "pr");
        assertThat(subProgress.fieldChanges().get(0).afterValue()).isEqualTo("进行中");
    }

    private static TaskDto sampleTask(
            String id, String title, String project, String status, String pr, String due, String type, List<Step> subs) {
        return new TaskDto(
                id, title, project, status, pr, "me", List.of(), "", due, "", "",
                List.of(), subs, List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(),
                "me", null, null, null, null, List.of(), null, List.of(), 1L, "sv1", "ev1", null, type, null, null);
    }
}
