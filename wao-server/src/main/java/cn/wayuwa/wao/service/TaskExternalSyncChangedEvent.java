package cn.wayuwa.wao.service;

/** 任务同步字段或主任务评论发生实质变更时在事务内发布的领域事件，由监听器在 AFTER_COMMIT 后异步投递。 */
public record TaskExternalSyncChangedEvent(
        String taskId,
        String projectId,
        String eventType,
        TaskMutationSource source
) {
    public static final String EVENT_TASK_UPDATED = "task_updated";
    public static final String EVENT_COMMENT_UPDATED = "comment_updated";
}
