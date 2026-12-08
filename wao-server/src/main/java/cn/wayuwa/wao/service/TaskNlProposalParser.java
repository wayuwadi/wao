package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.dto.Step;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.TaskNlDtos.CreateProposal;
import cn.wayuwa.wao.dto.TaskNlDtos.CreateTaskDraft;
import cn.wayuwa.wao.dto.TaskNlDtos.DescriptionChange;
import cn.wayuwa.wao.dto.TaskNlDtos.FieldChange;
import cn.wayuwa.wao.dto.TaskNlDtos.ProgressNote;
import cn.wayuwa.wao.dto.TaskNlDtos.SubtaskDraft;
import cn.wayuwa.wao.dto.TaskNlDtos.SubtaskUpdate;
import cn.wayuwa.wao.dto.TaskNlDtos.UpdateProposal;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.ResolverStyle;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** 纯函数式自然语言提案解析与业务边界校验器。 */
public final class TaskNlProposalParser {

    private static final int MAX_TASKS = 10;
    private static final int MAX_SUBTASKS = 20;
    private static final int MAX_TAGS = 20;
    private static final int MAX_TITLE_LEN = 200;
    private static final int MAX_DESC_LEN = 4000;
    private static final int MAX_COMMENT_LEN = 2000;
    private static final DateTimeFormatter DATE_FMT =
            DateTimeFormatter.ofPattern("uuuu-MM-dd").withResolverStyle(ResolverStyle.STRICT);
    private static final DateTimeFormatter DATETIME_FMT =
            DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm").withResolverStyle(ResolverStyle.STRICT);
    private static final Set<String> VALID_PRIORITIES = Set.of("P0", "P1", "P2", "P3");
    private static final Set<String> CREATE_STATUSES = Set.of("待办", "进行中", "待验证", "已完成");
    private static final Set<String> TASK_STATUSES = Set.of("待办", "收集中", "进行中", "待验证", "已完成", "已放弃");
    private static final Set<String> SUB_STATES = Set.of("未开始", "进行中", "待验证", "已完成");
    private static final Set<String> SCHEDULE_PERIODS = Set.of("MORNING", "AFTERNOON", "EVENING");

    private final ObjectMapper objectMapper;

    public TaskNlProposalParser(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    /** 从模型输出中剥离代码围栏并提取合法 JSON 对象。 */
    public JsonNode extractJson(String rawResponse) {
        if (rawResponse == null || rawResponse.isBlank()) {
            throw new BadRequestException("AI 未返回有效内容，请重试");
        }
        String cleaned = rawResponse.strip()
                .replaceFirst("^```(?:json|JSON)?\\s*", "")
                .replaceFirst("\\s*```$", "")
                .strip();
        int first = cleaned.indexOf('{');
        int last = cleaned.lastIndexOf('}');
        if (first < 0 || last <= first) {
            throw new BadRequestException("AI 返回格式无法解析，请重新尝试或换一种表述");
        }
        String candidate = cleaned.substring(first, last + 1);
        try {
            JsonNode root = objectMapper.readTree(candidate);
            if (!root.isObject()) {
                throw new BadRequestException("AI 返回格式无法解析，请重新尝试或换一种表述");
            }
            return root;
        } catch (BadRequestException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new BadRequestException("AI 返回格式无法解析，请重新尝试或换一种表述");
        }
    }

    /** 解析并校验新建模式提案。 */
    public CreateProposal parseCreate(
            String rawResponse, String defaultProjectId, Map<String, String> visibleProjects) {
        JsonNode root = extractJson(rawResponse);
        List<String> warnings = readWarnings(root.path("warnings"));
        String summary = truncate(trimText(root.path("summary").asText("")), 200);
        Map<String, String> safeProjects = visibleProjects == null ? Map.of() : visibleProjects;
        String safeDefaultProject = safeProjects.containsKey(defaultProjectId) ? defaultProjectId : "";

        JsonNode tasksNode = root.path("tasks");
        if (!tasksNode.isArray() || tasksNode.isEmpty()) {
            throw new BadRequestException("未从描述中识别出可创建的任务，请补充具体事项后重试");
        }

        List<CreateTaskDraft> tasks = new ArrayList<>();
        int count = 0;
        for (JsonNode item : tasksNode) {
            if (!item.isObject()) continue;
            if (count >= MAX_TASKS) {
                warnings.add("识别任务数超过单次上限（" + MAX_TASKS + " 条），已自动截断其余项");
                break;
            }
            String rawTitle = trimText(item.path("title").asText(""));
            if (rawTitle.isEmpty()) continue;
            String title = limitWithWarning(rawTitle, MAX_TITLE_LEN, "部分任务标题过长，已自动截断", warnings);

            ProjectChoice project = resolveProjectChoice(
                    trimText(item.path("projectId").asText("")),
                    trimText(item.path("projectName").asText("")),
                    safeDefaultProject, safeProjects, warnings);

            String pr = normalizePriority(item.path("pr").asText(""));
            String status = normalizeCreateStatus(item.path("status").asText(""));
            String due = parseValidDate(item.path("due").asText(""), "截止日期", warnings);

            ScheduleResult schedule = parseSchedule(
                    item.path("start").asText(""),
                    item.path("startAt").asText(""),
                    item.path("endAt").asText(""),
                    item.path("schedulePeriod").asText(""),
                    warnings);

            String desc = limitWithWarning(
                    item.path("desc").asText("").strip(), MAX_DESC_LEN, "任务描述超过长度限制，已自动截断", warnings);
            List<String> tags = sanitizeTags(item.path("tags"), warnings);
            List<SubtaskDraft> subtasks = parseSubtasks(item.path("subtasks"), warnings);

            tasks.add(new CreateTaskDraft(
                    title, project.id(), project.name(), pr, status, due,
                    schedule.start(), schedule.startAt(), schedule.endAt(), schedule.schedulePeriod(),
                    desc, tags, alarmAt(item, warnings), subtasks));
            count++;
        }

        if (tasks.isEmpty()) {
            throw new BadRequestException("未从描述中识别出可创建的任务，请补充具体事项后重试");
        }
        if (summary.isEmpty()) {
            summary = "已识别 " + tasks.size() + " 条待创建任务";
        }
        return new CreateProposal(summary, deduplicate(warnings), List.copyOf(tasks));
    }

    /** 解析并校验修改模式提案，基于任务真实快照过滤无变更字段与非法操作。 */
    public UpdateProposal parseUpdate(
            String rawResponse,
            TaskDto currentTask,
            String subId,
            List<String> currentTags,
            Map<String, String> visibleProjects,
            boolean hasHierarchy) {
        JsonNode root = extractJson(rawResponse);
        List<String> warnings = readWarnings(root.path("warnings"));
        String summary = truncate(trimText(root.path("summary").asText("")), 200);
        Map<String, String> safeProjects = visibleProjects == null ? Map.of() : visibleProjects;

        Step targetSub = null;
        if (subId != null && !subId.isBlank()) {
            targetSub = findSub(currentTask, subId);
            if (targetSub == null) {
                throw new BadRequestException("目标子任务已不存在，请刷新任务后重试");
            }
        }
        boolean isSub = targetSub != null;
        String workType = isSub
                ? (targetSub.workItemType() != null ? targetSub.workItemType() : currentTask.workItemType())
                : currentTask.workItemType();
        boolean isNote = "note".equals(workType);

        JsonNode changesNode = root.path("changes");
        List<FieldChange> fieldChanges = new ArrayList<>();
        if (changesNode.isObject()) {
            collectFieldChanges(changesNode, currentTask, targetSub, isSub, isNote, hasHierarchy, safeProjects,
                    fieldChanges, warnings);
        }

        DescriptionChange descChange = parseDescriptionChange(root.path("descriptionChange"), isSub,
                isSub ? nz(targetSub.desc()) : nz(currentTask.desc()));

        ProgressNote progressNote = parseProgressNote(root.path("progressNote"));

        List<SubtaskDraft> subtaskAdds = isNote
                ? warnBlockedNoteSubtasks(root.path("subtaskAdds"), warnings)
                : parseSubtasks(root.path("subtaskAdds"), warnings);

        List<SubtaskUpdate> subtaskUpdates = (isNote || isSub)
                ? List.of()
                : parseSubtaskUpdates(root.path("subtaskUpdates"), currentTask, warnings);
        if (isNote && root.path("subtaskUpdates").isArray() && !root.path("subtaskUpdates").isEmpty()) {
            warnings.add("笔记不支持子任务修改，已自动忽略子任务变更");
        }

        List<String> safeCurrentTags = currentTags == null ? List.of() : currentTags;
        TagDiff tagDiff = parseTagDiff(root.path("tagsToAdd"), root.path("tagsToRemove"), safeCurrentTags, warnings);

        if (summary.isEmpty()) {
            summary = "已完成解析，请核对下方变更";
        }
        String alarm = isNote ? null : alarmAt(root, warnings);
        return new UpdateProposal(
                currentTask.id(),
                isSub ? subId : null,
                currentTask.editVersion(),
                summary,
                deduplicate(warnings),
                List.copyOf(fieldChanges),
                descChange,
                progressNote,
                subtaskAdds,
                subtaskUpdates,
                tagDiff.toAdd(),
                tagDiff.toRemove(), alarm);
    }

    private void collectFieldChanges(
            JsonNode changes,
            TaskDto task,
            Step sub,
            boolean isSub,
            boolean isNote,
            boolean hasHierarchy,
            Map<String, String> visibleProjects,
            List<FieldChange> out,
            List<String> warnings) {

        String currentTitle = isSub ? nz(sub.text()) : nz(task.title());
        if (changes.hasNonNull("title")) {
            String nextTitle = limitWithWarning(trimText(changes.path("title").asText("")), MAX_TITLE_LEN,
                    "任务标题过长，已自动截断", warnings);
            if (!nextTitle.isEmpty() && !nextTitle.equals(currentTitle)) {
                out.add(new FieldChange("title", "标题", currentTitle, nextTitle, false));
            }
        }

        if (isNote) {
            if (hasAny(changes, "status", "pr", "due", "start", "startAt", "endAt", "schedulePeriod",
                    "clearDue", "clearStart", "clearSchedulePeriod")) {
                warnings.add("笔记不支持状态、优先级或日期排期，已自动忽略对应字段");
            }
            if (!isSub && changes.has("projectId")) {
                handleProjectChange(changes, task, hasHierarchy, visibleProjects, out, warnings);
            }
            return;
        }

        // 状态
        if (changes.hasNonNull("status")) {
            String rawStatus = trimText(changes.path("status").asText(""));
            if (isSub) {
                String currentSubState = sub.statusLabel();
                String mapped = "待办".equals(rawStatus) ? "未开始" : rawStatus;
                if (SUB_STATES.contains(mapped) && !mapped.equals(currentSubState)) {
                    out.add(new FieldChange("status", "状态", currentSubState, mapped, false));
                } else if (!SUB_STATES.contains(mapped) && !rawStatus.isEmpty()) {
                    warnings.add("子任务仅支持未开始、进行中、待验证、已完成状态");
                }
            } else {
                String currentStatus = nz(task.status());
                if (TASK_STATUSES.contains(rawStatus) && !rawStatus.equals(currentStatus)) {
                    out.add(new FieldChange("status", "状态", currentStatus, rawStatus, false));
                }
            }
        }

        // 优先级
        if (changes.hasNonNull("pr")) {
            String rawPr = trimText(changes.path("pr").asText("")).toUpperCase();
            String currentPr = isSub ? nz(sub.pr()) : nz(task.pr());
            if (VALID_PRIORITIES.contains(rawPr) && !rawPr.equals(currentPr)) {
                out.add(new FieldChange("pr", "优先级", currentPr.isEmpty() ? "跟随父任务" : currentPr, rawPr, false));
            }
        }

        // 截止日期
        String currentDue = isSub ? nz(sub.due()) : nz(task.due());
        if (changes.path("clearDue").asBoolean(false)
                || (changes.has("due") && !changes.path("due").isNull() && trimText(changes.path("due").asText("")).isEmpty())) {
            if (!currentDue.isEmpty()) {
                out.add(new FieldChange("due", "截止日期", currentDue, "", true));
            }
        } else if (changes.hasNonNull("due")) {
            String nextDue = parseValidDate(changes.path("due").asText(""), "截止日期", warnings);
            if (!nextDue.isEmpty() && !nextDue.equals(currentDue)) {
                out.add(new FieldChange("due", "截止日期", currentDue.isEmpty() ? "未设置" : currentDue, nextDue, false));
            }
        }

        // 执行安排（start / startAt / endAt / schedulePeriod）
        collectScheduleChanges(changes, task, sub, isSub, out, warnings);

        // 等待说明与所属清单（仅主任务）
        if (!isSub) {
            String currentWaiting = nz(task.waiting());
            if (changes.path("clearWaiting").asBoolean(false)
                    || (changes.has("waiting") && !changes.path("waiting").isNull()
                    && trimText(changes.path("waiting").asText("")).isEmpty())) {
                if (!currentWaiting.isEmpty()) {
                    out.add(new FieldChange("waiting", "等待说明", currentWaiting, "", true));
                }
            } else if (changes.hasNonNull("waiting")) {
                String nextWaiting = truncate(trimText(changes.path("waiting").asText("")), 120);
                if (!nextWaiting.isEmpty() && !nextWaiting.equals(currentWaiting)) {
                    out.add(new FieldChange("waiting", "等待说明",
                            currentWaiting.isEmpty() ? "无" : currentWaiting, nextWaiting, false));
                }
            }

            if (changes.has("projectId") || changes.has("projectName")) {
                handleProjectChange(changes, task, hasHierarchy, visibleProjects, out, warnings);
            }
        }
    }

    private void collectScheduleChanges(
            JsonNode changes,
            TaskDto task,
            Step sub,
            boolean isSub,
            List<FieldChange> out,
            List<String> warnings) {
        String curStart = isSub ? "" : nz(task.start());
        String curStartAt = isSub ? nz(sub.startAt()) : nz(task.startAt());
        String curEndAt = isSub ? nz(sub.endAt()) : nz(task.endAt());
        String curPeriod = isSub ? "" : nz(task.schedulePeriod());

        boolean clearStart = changes.path("clearStart").asBoolean(false)
                || (changes.has("start") && !changes.path("start").isNull() && trimText(changes.path("start").asText("")).isEmpty())
                || (changes.has("startAt") && !changes.path("startAt").isNull() && trimText(changes.path("startAt").asText("")).isEmpty());
        if (clearStart) {
            if (isSub) {
                if (!curStartAt.isEmpty()) {
                    out.add(new FieldChange("startAt", "开始时间", formatAt(curStartAt), "", true));
                    if (!curEndAt.isEmpty()) {
                        out.add(new FieldChange("endAt", "结束时间", formatAt(curEndAt), "", true));
                    }
                }
            } else {
                if (!curStart.isEmpty() || !curStartAt.isEmpty()) {
                    if (!curStartAt.isEmpty()) {
                        out.add(new FieldChange("startAt", "开始时间", formatAt(curStartAt), "", true));
                        if (!curEndAt.isEmpty()) {
                            out.add(new FieldChange("endAt", "结束时间", formatAt(curEndAt), "", true));
                        }
                    }
                    if (!curStart.isEmpty()) {
                        out.add(new FieldChange("start", "执行日期", curStart, "", true));
                    }
                    if (!curPeriod.isEmpty()) {
                        out.add(new FieldChange("schedulePeriod", "执行时段", periodLabel(curPeriod), "", true));
                    }
                }
            }
            return;
        }

        String rawStart = changes.hasNonNull("start") ? changes.path("start").asText("") : "";
        String rawStartAt = changes.hasNonNull("startAt") ? changes.path("startAt").asText("") : "";
        String rawEndAt = changes.hasNonNull("endAt") ? changes.path("endAt").asText("") : "";
        String rawPeriod = changes.hasNonNull("schedulePeriod") ? changes.path("schedulePeriod").asText("") : "";
        if (rawStart.isBlank() && rawStartAt.isBlank() && rawPeriod.isBlank()) {
            return;
        }

        ScheduleResult parsed = parseSchedule(rawStart, rawStartAt, rawEndAt, isSub ? "" : rawPeriod, warnings);
        if (!parsed.startAt().isEmpty()) {
            if (!parsed.startAt().equals(curStartAt)) {
                out.add(new FieldChange("startAt", "开始时间",
                        curStartAt.isEmpty() ? "未设置" : formatAt(curStartAt), parsed.startAt(), false));
            }
            if (!parsed.endAt().equals(curEndAt)) {
                out.add(new FieldChange("endAt", "结束时间",
                        curEndAt.isEmpty() ? "未设置" : formatAt(curEndAt), parsed.endAt(), false));
            }
            if (!isSub && !parsed.start().equals(curStart)) {
                out.add(new FieldChange("start", "执行日期",
                        curStart.isEmpty() ? "未设置" : curStart, parsed.start(), false));
            }
            if (!isSub && !curPeriod.isEmpty()) {
                out.add(new FieldChange("schedulePeriod", "执行时段", periodLabel(curPeriod), "", true));
            }
        } else if (!isSub && !parsed.start().isEmpty()) {
            if (!parsed.start().equals(curStart)) {
                out.add(new FieldChange("start", "执行日期",
                        curStart.isEmpty() ? "未设置" : curStart, parsed.start(), false));
            }
            if (!curStartAt.isEmpty()) {
                out.add(new FieldChange("startAt", "开始时间", formatAt(curStartAt), "", true));
                if (!curEndAt.isEmpty()) {
                    out.add(new FieldChange("endAt", "结束时间", formatAt(curEndAt), "", true));
                }
            }
            if (parsed.schedulePeriod() != null && !parsed.schedulePeriod().equals(curPeriod)) {
                out.add(new FieldChange("schedulePeriod", "执行时段",
                        curPeriod.isEmpty() ? "未指定" : periodLabel(curPeriod), parsed.schedulePeriod(), false));
            }
        } else if (!isSub && parsed.schedulePeriod() != null && !curStart.isEmpty() && curStartAt.isEmpty()) {
            if (!parsed.schedulePeriod().equals(curPeriod)) {
                out.add(new FieldChange("schedulePeriod", "执行时段",
                        curPeriod.isEmpty() ? "未指定" : periodLabel(curPeriod), parsed.schedulePeriod(), false));
            }
        }
    }

    private void handleProjectChange(
            JsonNode changes,
            TaskDto task,
            boolean hasHierarchy,
            Map<String, String> visibleProjects,
            List<FieldChange> out,
            List<String> warnings) {
        String currentProject = nz(task.project());
        String rawId = changes.hasNonNull("projectId") ? trimText(changes.path("projectId").asText("")) : null;
        String rawName = changes.hasNonNull("projectName") ? trimText(changes.path("projectName").asText("")) : null;
        if (rawId == null && rawName == null) return;

        String targetId = null;
        if (rawId != null) {
            if (rawId.isEmpty() || "收集箱".equals(rawId)) {
                targetId = "";
            } else if (visibleProjects.containsKey(rawId)) {
                targetId = rawId;
            }
        }
        if (targetId == null && rawName != null) {
            if (rawName.isEmpty() || "收集箱".equals(rawName)) {
                targetId = "";
            } else {
                targetId = findProjectIdByName(rawName, visibleProjects);
            }
        }
        if (targetId == null) {
            warnings.add("识别到的目标清单不存在或无权限访问，已保持原清单");
            return;
        }
        if (targetId.equals(currentProject)) return;
        if (hasHierarchy) {
            warnings.add("存在父子任务关联，暂不支持直接跨清单移动");
            return;
        }
        String beforeName = currentProject.isEmpty() ? "收集箱" : visibleProjects.getOrDefault(currentProject, currentProject);
        out.add(new FieldChange("project", "所属清单", beforeName, targetId, targetId.isEmpty()));
    }

    private DescriptionChange parseDescriptionChange(JsonNode node, boolean isSub, String currentDesc) {
        if (!node.isObject()) return new DescriptionChange("NONE", "");
        String mode = trimText(node.path("mode").asText("NONE")).toUpperCase();
        String text = node.path("text").asText("").strip();
        if (text.isEmpty() || (!"APPEND".equals(mode) && !"REPLACE".equals(mode))) {
            return new DescriptionChange("NONE", "");
        }
        String truncated = truncate(text, MAX_DESC_LEN);
        if ("REPLACE".equals(mode) && truncated.equals(currentDesc.strip())) {
            return new DescriptionChange("NONE", "");
        }
        if (isSub && "REPLACE".equals(mode) && currentDesc.isBlank()) {
            mode = "APPEND";
        }
        return new DescriptionChange(mode, truncated);
    }

    private ProgressNote parseProgressNote(JsonNode node) {
        if (!node.isObject()) return null;
        String text = trimText(node.path("text").asText(""));
        if (text.isEmpty()) return null;
        return new ProgressNote(truncate(text, MAX_COMMENT_LEN), "COMMENT");
    }

    private List<SubtaskDraft> warnBlockedNoteSubtasks(JsonNode node, List<String> warnings) {
        if (node.isArray() && !node.isEmpty()) {
            warnings.add("笔记不能包含子任务，已自动忽略新增子任务");
        }
        return List.of();
    }

    private String alarmAt(JsonNode item, List<String> warnings) {
        String value = item.path("alarmAt").asText("").strip();
        if (value.isEmpty()) return null;
        try {
            if (value.length() == 16 && LocalDateTime.parse(value).toString().equals(value)) return value;
        } catch (java.time.DateTimeException ignored) {
            // 非法时间不能被宽松转换成另一个提醒时间。
        }
        warnings.add("提醒时间无效，未设置闹钟");
        return null;
    }

    private List<SubtaskDraft> parseSubtasks(JsonNode node, List<String> warnings) {
        if (!node.isArray() || node.isEmpty()) return List.of();
        List<SubtaskDraft> result = new ArrayList<>();
        for (JsonNode item : node) {
            if (result.size() >= MAX_SUBTASKS) {
                warnings.add("子任务数量超过上限（" + MAX_SUBTASKS + " 条），已自动截断");
                break;
            }
            String title = item.isTextual()
                    ? trimText(item.asText(""))
                    : trimText(item.path("title").asText(""));
            if (title.isEmpty()) continue;
            String pr = item.isObject() ? normalizePriority(item.path("pr").asText("")) : "P2";
            String due = item.isObject() ? parseValidDate(item.path("due").asText(""), "子任务截止日期", warnings) : "";
            boolean done = item.isObject() && item.path("done").asBoolean(false);
            result.add(new SubtaskDraft(truncate(title, MAX_TITLE_LEN), pr, due, done, alarmAt(item, warnings)));
        }
        return List.copyOf(result);
    }

    private List<SubtaskUpdate> parseSubtaskUpdates(JsonNode node, TaskDto task, List<String> warnings) {
        if (!node.isArray() || node.isEmpty()) return List.of();
        Map<String, Step> subsById = new LinkedHashMap<>();
        List<Step> existing = task.subs() == null ? List.of() : task.subs();
        for (int i = 0; i < existing.size(); i++) {
            Step step = existing.get(i);
            String key = (step.id() == null || step.id().isBlank()) ? task.id() + "#" + i : step.id();
            subsById.put(key, step);
        }
        List<SubtaskUpdate> updates = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (JsonNode item : node) {
            if (!item.isObject()) continue;
            String subId = trimText(item.path("subId").asText(""));
            Step target = subsById.get(subId);
            if (target == null) {
                if (!subId.isEmpty()) warnings.add("未找到子任务（" + subId + "），已忽略该条更新");
                continue;
            }
            if (!seen.add(subId)) continue;

            String nextTitle = item.hasNonNull("title") ? truncate(trimText(item.path("title").asText("")), MAX_TITLE_LEN) : null;
            if (nextTitle != null && (nextTitle.isEmpty() || nextTitle.equals(nz(target.text())))) nextTitle = null;

            String rawState = item.hasNonNull("state") ? trimText(item.path("state").asText("")) : null;
            if ("待办".equals(rawState)) rawState = "未开始";
            String nextState = (rawState != null && SUB_STATES.contains(rawState) && !rawState.equals(target.statusLabel()))
                    ? rawState : null;

            String nextDue = null;
            if (item.has("due") && !item.path("due").isNull()) {
                String rawDue = trimText(item.path("due").asText(""));
                if (rawDue.isEmpty()) {
                    if (!nz(target.due()).isEmpty()) nextDue = "";
                } else {
                    String valid = parseValidDate(rawDue, "子任务截止日期", warnings);
                    if (!valid.isEmpty() && !valid.equals(nz(target.due()))) nextDue = valid;
                }
            }

            String nextPr = null;
            if (item.hasNonNull("pr")) {
                String rawPr = trimText(item.path("pr").asText("")).toUpperCase();
                if (VALID_PRIORITIES.contains(rawPr) && !rawPr.equals(nz(target.pr()))) nextPr = rawPr;
            }

            String alarm = alarmAt(item, warnings);
            if (alarm == null && nextTitle == null && nextState == null && nextDue == null && nextPr == null) continue;
            updates.add(new SubtaskUpdate(subId, nz(target.text()), nextTitle, nextState, nextDue, nextPr, alarm));
        }
        return List.copyOf(updates);
    }

    private TagDiff parseTagDiff(
            JsonNode addNode, JsonNode removeNode, List<String> currentTags, List<String> warnings) {
        Set<String> currentSet = new LinkedHashSet<>(currentTags);
        List<String> toRemove = new ArrayList<>();
        if (removeNode.isArray()) {
            for (JsonNode n : removeNode) {
                String tag = normalizeTag(n.asText(""));
                if (tag != null && currentSet.contains(tag) && !toRemove.contains(tag)) {
                    toRemove.add(tag);
                }
            }
        }
        int remainingAfterRemove = currentSet.size() - toRemove.size();
        List<String> toAdd = new ArrayList<>();
        if (addNode.isArray()) {
            for (JsonNode n : addNode) {
                String tag = normalizeTag(n.asText(""));
                if (tag == null || currentSet.contains(tag) || toAdd.contains(tag)) continue;
                if (remainingAfterRemove + toAdd.size() >= MAX_TAGS) {
                    warnings.add("任务标签最多 " + MAX_TAGS + " 个，超出部分已忽略");
                    break;
                }
                toAdd.add(tag);
            }
        }
        return new TagDiff(List.copyOf(toAdd), List.copyOf(toRemove));
    }

    private ProjectChoice resolveProjectChoice(
            String projectId,
            String projectName,
            String defaultProjectId,
            Map<String, String> visibleProjects,
            List<String> warnings) {
        if (!projectId.isEmpty() && visibleProjects.containsKey(projectId)) {
            return new ProjectChoice(projectId, visibleProjects.get(projectId));
        }
        if ("收集箱".equals(projectId) || "收集箱".equals(projectName)) {
            return new ProjectChoice("", "收集箱");
        }
        if (!projectName.isEmpty()) {
            String matched = findProjectIdByName(projectName, visibleProjects);
            if (matched != null) {
                return new ProjectChoice(matched, visibleProjects.get(matched));
            }
            warnings.add("未找到清单「" + projectName + "」，已回退到默认清单");
        } else if (!projectId.isEmpty()) {
            warnings.add("识别到的清单无权限或不存在，已回退到默认清单");
        }
        String fallbackName = defaultProjectId.isEmpty() ? "收集箱" : visibleProjects.getOrDefault(defaultProjectId, "收集箱");
        return new ProjectChoice(defaultProjectId, fallbackName);
    }

    private String findProjectIdByName(String name, Map<String, String> visibleProjects) {
        for (Map.Entry<String, String> entry : visibleProjects.entrySet()) {
            if (entry.getValue() != null && entry.getValue().trim().equalsIgnoreCase(name)) {
                return entry.getKey();
            }
        }
        return null;
    }

    private ScheduleResult parseSchedule(
            String rawStart, String rawStartAt, String rawEndAt, String rawPeriod, List<String> warnings) {
        String startAt = parseValidDateTime(rawStartAt, "开始时间", warnings);
        String endAt = parseValidDateTime(rawEndAt, "结束时间", warnings);
        if (!startAt.isEmpty()) {
            LocalDateTime startDt = LocalDateTime.parse(startAt, DATETIME_FMT);
            if (endAt.isEmpty() || !LocalDateTime.parse(endAt, DATETIME_FMT).isAfter(startDt)) {
                endAt = startDt.plusMinutes(60).format(DATETIME_FMT);
            }
            return new ScheduleResult(startAt.substring(0, 10), startAt, endAt, null);
        }
        String start = parseValidDate(rawStart, "执行日期", warnings);
        if (start.isEmpty()) {
            return new ScheduleResult("", "", "", null);
        }
        String period = trimText(rawPeriod).toUpperCase();
        String validPeriod = SCHEDULE_PERIODS.contains(period) ? period : null;
        return new ScheduleResult(start, "", "", validPeriod);
    }

    private String parseValidDate(String raw, String label, List<String> warnings) {
        String value = trimText(raw);
        if (value.isEmpty()) return "";
        if (value.length() >= 10 && value.charAt(4) == '-' && value.charAt(7) == '-') {
            value = value.substring(0, 10);
        }
        try {
            return LocalDate.parse(value, DATE_FMT).format(DATE_FMT);
        } catch (Exception ignored) {
            warnings.add(label + "「" + value + "」无效，已自动忽略");
            return "";
        }
    }

    private String parseValidDateTime(String raw, String label, List<String> warnings) {
        String value = trimText(raw).replace(' ', 'T');
        if (value.isEmpty()) return "";
        if (value.length() >= 16) value = value.substring(0, 16);
        try {
            return LocalDateTime.parse(value, DATETIME_FMT).format(DATETIME_FMT);
        } catch (Exception ignored) {
            warnings.add(label + "「" + value + "」无效，已自动忽略");
            return "";
        }
    }

    private List<String> sanitizeTags(JsonNode node, List<String> warnings) {
        if (!node.isArray() || node.isEmpty()) return List.of();
        LinkedHashSet<String> result = new LinkedHashSet<>();
        for (JsonNode item : node) {
            String tag = normalizeTag(item.asText(""));
            if (tag == null) continue;
            if (result.size() >= MAX_TAGS) {
                warnings.add("标签数量超过 " + MAX_TAGS + " 个上限，已自动截断");
                break;
            }
            result.add(tag);
        }
        return List.copyOf(result);
    }

    private String normalizeTag(String raw) {
        if (raw == null) return null;
        String clean = raw.strip().replaceAll("^#+", "").strip();
        if (clean.isEmpty() || clean.length() > 40 || clean.chars().anyMatch(Character::isISOControl)) {
            return null;
        }
        return clean;
    }

    private static Step findSub(TaskDto task, String subId) {
        List<Step> subs = task.subs() == null ? List.of() : task.subs();
        for (int i = 0; i < subs.size(); i++) {
            Step step = subs.get(i);
            String key = (step.id() == null || step.id().isBlank()) ? task.id() + "#" + i : step.id();
            if (Objects.equals(key, subId)) return step;
        }
        return null;
    }

    private static String normalizePriority(String raw) {
        String value = trimText(raw).toUpperCase();
        return VALID_PRIORITIES.contains(value) ? value : "P2";
    }

    private static String normalizeCreateStatus(String raw) {
        String value = trimText(raw);
        return CREATE_STATUSES.contains(value) ? value : "待办";
    }

    private static List<String> readWarnings(JsonNode node) {
        List<String> result = new ArrayList<>();
        if (node.isArray()) {
            for (JsonNode item : node) {
                String text = trimText(item.asText(""));
                if (!text.isEmpty()) result.add(truncate(text, 160));
            }
        }
        return result;
    }

    private static List<String> deduplicate(List<String> list) {
        return List.copyOf(new LinkedHashSet<>(list));
    }

    private static boolean hasAny(JsonNode node, String... keys) {
        for (String key : keys) {
            if (node.hasNonNull(key)) return true;
        }
        return false;
    }

    private static String periodLabel(String period) {
        return switch (period) {
            case "MORNING" -> "早晨";
            case "AFTERNOON" -> "下午";
            case "EVENING" -> "晚上";
            default -> period;
        };
    }

    private static String formatAt(String value) {
        return value.replace('T', ' ');
    }

    private static String limitWithWarning(String value, int max, String warning, List<String> warnings) {
        if (value.length() <= max) return value;
        warnings.add(warning);
        return value.substring(0, max);
    }

    private static String truncate(String value, int max) {
        return value.length() <= max ? value : value.substring(0, max);
    }

    private static String trimText(String value) {
        return value == null ? "" : value.strip();
    }

    private static String nz(String value) {
        return value == null ? "" : value;
    }

    private record ProjectChoice(String id, String name) { }

    private record ScheduleResult(String start, String startAt, String endAt, String schedulePeriod) { }

    private record TagDiff(List<String> toAdd, List<String> toRemove) { }
}
