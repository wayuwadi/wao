package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.mapper.TaskMapper;
import java.util.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 完整任务之间的归属调整；不转换为内嵌 Step，不复制或删除原任务。 */
@Service
public class TaskHierarchyService {
    private final TaskMapper mapper;
    private final TaskService tasks;
    @org.springframework.beans.factory.annotation.Autowired
    private TodoHistoryService todoHistory;
    public TaskHierarchyService(TaskMapper mapper, TaskService tasks) { this.mapper = mapper; this.tasks = tasks; }

    /** 同项目内原子调整父任务；校验权限、旧关系和环，null 表示移回顶层。 */
    @Transactional
    public TaskDto move(String id, String parentId, String expectedParentId, String memberId) {
        TaskDto source = tasks.get(id, memberId);
        String parent = blank(parentId);
        if (parent != null) tasks.get(parent, memberId);
        Map<String, TaskEntity> rows = new HashMap<>();
        for (TaskEntity row : mapper.lockProjectTasks(source.project())) rows.put(row.getId(), row);
        TaskEntity current = rows.get(id);
        if (current == null) throw new ConflictException("任务已移动，请刷新后重试");
        tasks.get(id, memberId);
        if (!Objects.equals(current.getParentTaskId(), blank(expectedParentId)))
            throw new ConflictException("父任务已被其他窗口修改，请刷新后重试");
        if (parent != null) {
            if ("note".equals(tasks.get(parent, memberId).workItemType())) throw new BadRequestException("笔记不能作为主任务");
            if (!rows.containsKey(parent)) throw new BadRequestException("只能拖到同一项目的任务下面");
            Set<String> seen = new HashSet<>(Set.of(id));
            for (String cursor = parent; cursor != null;) {
                if (!seen.add(cursor)) throw new BadRequestException("不能移到自己或后代任务下面");
                TaskEntity ancestor = rows.get(cursor);
                if (ancestor == null) throw new BadRequestException("父任务关系已变化，请刷新后重试");
                cursor = ancestor.getParentTaskId();
            }
        }
        mapper.updateParent(id, parent);
        if (!Objects.equals(current.getParentTaskId(), parent)) {
            if (parent == null) {
                mapper.updateSortOrder(id, null);
            } else {
                Integer maxOrder = rows.values().stream()
                        .filter(row -> !id.equals(row.getId()) && parent.equals(row.getParentTaskId()) && row.getSortOrder() != null)
                        .map(TaskEntity::getSortOrder)
                        .max(Integer::compareTo)
                        .orElse(null);
                if (maxOrder != null) {
                    mapper.updateSortOrder(id, maxOrder + 1);
                } else if (current.getSortOrder() != null) {
                    mapper.updateSortOrder(id, null);
                }
            }
        }
        if (todoHistory != null) {
            TaskEntity after = todoHistory.copy(current);
            after.setParentTaskId(parent);
            todoHistory.record(current, after, memberId, "HIERARCHY_CHANGED", null);
        }
        return tasks.get(id, memberId);
    }

    /** 同父级独立子任务持久化重排；校验归属与可见性，并发新增/隐藏兄弟按原相对顺序追加保留。 */
    @Transactional
    public List<TaskDto> reorderChildren(String parentId, List<String> orderedIds, String memberId) {
        if (orderedIds == null || orderedIds.isEmpty()) {
            throw new BadRequestException("请提供待排序的子任务标识列表");
        }
        List<String> requestedIds = new ArrayList<>(orderedIds.size());
        Set<String> seen = new LinkedHashSet<>();
        for (String rawId : orderedIds) {
            String id = blank(rawId);
            if (id == null) throw new BadRequestException("子任务标识不能为空");
            if (!seen.add(id)) throw new BadRequestException("待排序列表中存在重复的子任务标识");
            if (id.equals(parentId)) throw new BadRequestException("不能将父任务排入自身子任务列表");
            requestedIds.add(id);
        }
        // 先做权限校验，不锁定不可见对象。
        tasks.get(parentId, memberId);
        TaskEntity parentRow = mapper.lockById(parentId);
        if (parentRow == null) throw new cn.wayuwa.wao.common.NotFoundException("任务不存在：" + parentId);
        List<TaskEntity> lockedChildren = mapper.lockChildrenByParent(parentId);
        TaskDto parentDto = tasks.get(parentId, memberId);
        if ("note".equals(parentDto.workItemType())) throw new BadRequestException("笔记不包含子任务");
        Map<String, TaskEntity> byId = new HashMap<>();
        for (TaskEntity child : lockedChildren) byId.put(child.getId(), child);
        for (String id : requestedIds) {
            TaskEntity child = byId.get(id);
            if (child == null || !Objects.equals(child.getParentTaskId(), parentId)
                    || !Objects.equals(child.getProjectId(), parentRow.getProjectId())) {
                throw new BadRequestException("只能在同一父任务下调整子任务顺序");
            }
            tasks.get(id, memberId);
        }
        List<TaskEntity> sortedExisting = new ArrayList<>(lockedChildren);
        sortedExisting.sort(Comparator
                .comparing((TaskEntity e) -> e.getSortOrder() == null ? Integer.MAX_VALUE : e.getSortOrder())
                .thenComparing(TaskEntity::getCreatedAt, Comparator.nullsLast(Comparator.naturalOrder()))
                .thenComparing(TaskEntity::getId, Comparator.nullsLast(Comparator.naturalOrder())));
        List<TaskEntity> finalOrder = new ArrayList<>(sortedExisting.size());
        for (String id : requestedIds) finalOrder.add(byId.get(id));
        for (TaskEntity remaining : sortedExisting) {
            if (!seen.contains(remaining.getId())) finalOrder.add(remaining);
        }
        for (int i = 0; i < finalOrder.size(); i++) {
            TaskEntity child = finalOrder.get(i);
            mapper.updateSortOrder(child.getId(), i);
            child.setSortOrder(i);
            tasks.notifySharedUpsert(child.getId(), memberId);
        }
        List<TaskDto> result = new ArrayList<>(finalOrder.size());
        for (TaskEntity child : finalOrder) {
            try {
                result.add(tasks.get(child.getId(), memberId));
            } catch (cn.wayuwa.wao.common.NotFoundException ignored) {
                // 不可见的并发子任务仍保留在库中，但不泄露给当前调用方。
            }
        }
        return result;
    }
    private static String blank(String value) { return value == null || value.isBlank() ? null : value; }
}
