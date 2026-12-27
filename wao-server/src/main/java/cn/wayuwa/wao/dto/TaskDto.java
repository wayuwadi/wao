package cn.wayuwa.wao.dto;

import java.util.List;

import com.fasterxml.jackson.annotation.JsonInclude;

/** 任务对外表示，字段与前端 {@code Task} 一致。 */
public record TaskDto(
        String id,
        String title,
        String project,
        String status,
        String pr,
        String owner,
        List<String> parts,
        String start,
        String due,
        String waiting,
        String desc,
        List<Step> steps,
        List<Step> subs,
        List<FileRef> files,
        List<String> docs,
        List<TaskLink> linkTasks,
        List<CommentDto> comments,
        List<CustomProp> custom,
        List<Activity> activity,
        List<ImageRef> images,
        String createdBy,
        String completedAt,
        /** 所属任务分组 id（项目分组视图）；未归组时为空。 */
        String groupId,
        /** 日历时间段开始（本地 ISO 日期时间）。 */
        String startAt,
        /** 日历时间段结束（本地 ISO 日期时间）。 */
        String endAt,
        /** 按时间顺序保存的 PDCA 轮次；空列表表示这条任务未启用 PDCA。 */
        List<PdcaCycle> pdcaCycles,
        /** 任务真实创建时间；极早期没有可靠来源的历史任务可能为空。 */
        String createdAt,
        /** 关联的人工上传 HTML 托管页 id；历史任务缺省为空。 */
        List<String> hostedPages,
        /** 服务端分配的永久编号，从 0 开始。 */ Long number, String subtaskVersion, String editVersion, String parentTaskId, String workItemType,
        /** 粗粒度执行时段，仅与无精确时间的 start 并存。 */ String schedulePeriod,
        /** 数据库记录的最近修改时间，写入接口不采用客户端提供的值。 */ String updatedAt,
        /** 聊天创建的共享待办可见成员列表（只读，由服务端 task_member_access 填充）。 */
        @JsonInclude(JsonInclude.Include.NON_NULL) List<String> sharedMembers,
        /** 仅创建时可选携带的来源聊天会话；服务端落库后不再回传该输入字段。 */
        @JsonInclude(JsonInclude.Include.NON_NULL) CreateNoteRequest.SourceConversation sourceConversation,
        /** 同父级独立子任务的持久化排序序号；顶层任务与历史记录缺省为 null。 */
        @JsonInclude(JsonInclude.Include.NON_NULL) Integer sortOrder) {
    /** 兼容未携带排序序号的历史构造。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles, String createdAt,
            List<String> hostedPages, Long number, String subtaskVersion, String editVersion,
            String parentTaskId, String workItemType, String schedulePeriod, String updatedAt,
            List<String> sharedMembers, CreateNoteRequest.SourceConversation sourceConversation) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs,
                files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt,
                groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion,
                editVersion, parentTaskId, workItemType, schedulePeriod, updatedAt, sharedMembers,
                sourceConversation, null);
    }

    /** 返回携带同父级子任务排序序号的副本。 */
    public TaskDto withSortOrder(Integer order) {
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc,
                steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy,
                completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages,
                number, subtaskVersion, editVersion, parentTaskId, workItemType, schedulePeriod,
                updatedAt, sharedMembers, sourceConversation, order);
    }

    /** 兼容未携带共享成员与来源会话的历史构造。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles, String createdAt,
            List<String> hostedPages, Long number, String subtaskVersion, String editVersion,
            String parentTaskId, String workItemType, String schedulePeriod, String updatedAt) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs,
                files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt,
                groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion,
                editVersion, parentTaskId, workItemType, schedulePeriod, updatedAt, null, null);
    }

    /** 返回携带共享成员权限列表的副本。 */
    public TaskDto withSharedMembers(List<String> members) {
        List<String> normalized = members == null || members.isEmpty() ? null : List.copyOf(members);
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc,
                steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy,
                completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages,
                number, subtaskVersion, editVersion, parentTaskId, workItemType, schedulePeriod,
                updatedAt, normalized, sourceConversation, sortOrder);
    }

    /** 兼容未携带粗粒度排时的历史构造。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles, String createdAt,
            List<String> hostedPages, Long number, String subtaskVersion, String editVersion,
            String parentTaskId, String workItemType) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs,
                files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt,
                groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion,
                editVersion, parentTaskId, workItemType, null, null, null, null);
    }

    /** 保留全部任务内容，仅替换排时字段。 */
    public TaskDto withSchedule(String newStart, String newStartAt, String newEndAt, String period) {
        return new TaskDto(id, title, project, status, pr, owner, parts, newStart, due, waiting, desc,
                steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy,
                completedAt, groupId, newStartAt, newEndAt, pdcaCycles, createdAt, hostedPages,
                number, subtaskVersion, editVersion, parentTaskId, workItemType, period, updatedAt,
                sharedMembers, sourceConversation, sortOrder);
    }
    public TaskDto withUpdatedAt(String time) {
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files,
                docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt,
                pdcaCycles, createdAt, hostedPages, number, subtaskVersion, editVersion, parentTaskId, workItemType,
                schedulePeriod, time, sharedMembers, sourceConversation, sortOrder);
    }
    /** 兼容未携带工作项类型的历史调用。 */
    public TaskDto(String id,
        String title,
        String project,
        String status,
        String pr,
        String owner,
        List<String> parts,
        String start,
        String due,
        String waiting,
        String desc,
        List<Step> steps,
        List<Step> subs,
        List<FileRef> files,
        List<String> docs,
        List<TaskLink> linkTasks,
        List<CommentDto> comments,
        List<CustomProp> custom,
        List<Activity> activity,
        List<ImageRef> images,
        String createdBy,
        String completedAt,

        String groupId,

        String startAt,

        String endAt,

        List<PdcaCycle> pdcaCycles,

        String createdAt,

        List<String> hostedPages,
         Long number, String subtaskVersion, String editVersion, String parentTaskId) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion, editVersion, parentTaskId, null);
    }
    /** 返回指定工作项类型的副本。 */
    public TaskDto withWorkItemType(String type) {
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion, editVersion, parentTaskId, type, schedulePeriod, updatedAt, sharedMembers, sourceConversation, sortOrder);
    }


    /** 兼容尚未携带父任务的客户端与内部调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles, String createdAt,
            List<String> hostedPages, Long number, String subtaskVersion, String editVersion) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion, editVersion, null);
    }

    /** 父子关系由专用接口维护，普通全文保存不接受覆盖。 */
    public TaskDto withParentTaskId(String parent) {
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion, editVersion, parent, workItemType, schedulePeriod, updatedAt, sharedMembers, sourceConversation, sortOrder);
    }

    /** 兼容仅携带子任务版本的既有调用。 */
    public TaskDto(String id,
        String title,
        String project,
        String status,
        String pr,
        String owner,
        List<String> parts,
        String start,
        String due,
        String waiting,
        String desc,
        List<Step> steps,
        List<Step> subs,
        List<FileRef> files,
        List<String> docs,
        List<TaskLink> linkTasks,
        List<CommentDto> comments,
        List<CustomProp> custom,
        List<Activity> activity,
        List<ImageRef> images,
        String createdBy,
        String completedAt,

        String groupId,

        String startAt,

        String endAt,

        List<PdcaCycle> pdcaCycles,

        String createdAt,

        List<String> hostedPages,
         Long number, String subtaskVersion) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion, null);
    }

    /** 兼容既有服务端构造调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles, String createdAt,
            List<String> hostedPages, Long number) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, null);
    }

    /** 返回携带完整编辑快照前置条件的副本。 */
    public TaskDto withEditVersion(String version) {
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion, version, parentTaskId, workItemType, schedulePeriod, updatedAt, sharedMembers, sourceConversation, sortOrder);
    }

    /** 返回携带子任务保存前置条件的副本。 */
    public TaskDto withSubtaskVersion(String version) {
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, version, editVersion, parentTaskId, workItemType, schedulePeriod, updatedAt, sharedMembers, sourceConversation, sortOrder);
    }

    /** 兼容尚未引入固定编号的调用；外部编号一律由服务端重算。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles, String createdAt,
            List<String> hostedPages) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, null);
    }

    /** 返回带服务端编号与规范子任务身份的副本。 */
    public TaskDto withNumbers(Long number, List<Step> subs) {
        return new TaskDto(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, startAt, endAt, pdcaCycles, createdAt, hostedPages, number, subtaskVersion, editVersion, parentTaskId, workItemType, schedulePeriod, updatedAt, sharedMembers, sourceConversation, sortOrder);
    }

    /** 兼容尚未引入 HTML 关联的既有调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles, String createdAt) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs,
                files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt,
                groupId, startAt, endAt, pdcaCycles, createdAt, null);
    }

    /** 兼容尚未引入任务创建时间的既有调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs,
                files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt,
                groupId, startAt, endAt, pdcaCycles, null);
    }

    /** 兼容尚未引入 PDCA 的既有调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId, String startAt, String endAt) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs,
                files, docs, linkTasks, comments, custom, activity, images, createdBy, completedAt,
                groupId, startAt, endAt, null);
    }

    /** 兼容尚未引入日历时间段、但已经带任务分组的既有调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt,
            String groupId) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files,
                docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, groupId, null, null, null);
    }

    /** 兼容尚未引入任务分组的既有调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy, String completedAt) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files,
                docs, linkTasks, comments, custom, activity, images, createdBy, completedAt, null, null, null, null);
    }

    /** 兼容尚未写入完成时间的既有调用。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images, String createdBy) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files,
                docs, linkTasks, comments, custom, activity, images, createdBy, null, null, null, null, null);
    }

    /** 兼容尚未写入创建人的既有调用与历史任务。 */
    public TaskDto(String id, String title, String project, String status, String pr, String owner,
            List<String> parts, String start, String due, String waiting, String desc,
            List<Step> steps, List<Step> subs, List<FileRef> files, List<String> docs,
            List<TaskLink> linkTasks, List<CommentDto> comments, List<CustomProp> custom,
            List<Activity> activity, List<ImageRef> images) {
        this(id, title, project, status, pr, owner, parts, start, due, waiting, desc, steps, subs, files,
                docs, linkTasks, comments, custom, activity, images, null, null, null, null, null, null);
    }
}
