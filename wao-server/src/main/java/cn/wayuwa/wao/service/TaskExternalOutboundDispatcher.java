package cn.wayuwa.wao.service;

import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.domain.TaskExternalSyncEntity;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.dto.TaskDetail;
import cn.wayuwa.wao.mapper.TaskExternalSyncMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import cn.wayuwa.wao.service.ExternalTaskSyncDescriptionFormatter.CommentSummary;
import cn.wayuwa.wao.service.TaskExternalOutboundConfigService.ResolvedTarget;
import cn.wayuwa.wao.service.TaskExternalOutboundHttpClient.SendResult;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.PreDestroy;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.util.StringUtils;

/**
 * 任务变更与主任务评论摘要出站异步投递器（Phase 1 + Phase 1.5）。
 *
 * <p>核心机制：
 * <ul>
 *   <li>仅通过 {@code @TransactionalEventListener(AFTER_COMMIT, fallbackExecution = true)} 接收已提交事务事件，
 *       绝不在业务事务内或请求线程中发起网络请求；</li>
 *   <li>全部槽位状态迁移统一收口到 {@code slots.compute / computeIfPresent} 原子操作，
 *       按 {@code taskId} 短去抖（默认 500ms，可配 0ms）+ 严格单任务串行化，投递前重新读取库内最新已提交快照；</li>
 *   <li>仅对已绑定外部 {@code record_id} 且来源表匹配的映射记录投递（Phase 1 边界，不反向新建飞书行）；</li>
 *   <li>发包前先持久化在途指纹并在发包失败时原子回滚为失败前原值，杜绝未送达改动毒化后续入站与富文本保护。</li>
 * </ul>
 */
@Service
public class TaskExternalOutboundDispatcher {

    private static final Logger log = LoggerFactory.getLogger(TaskExternalOutboundDispatcher.class);
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter DATE_ONLY = DateTimeFormatter.ofPattern("yyyy-MM-dd");

    private final TaskMapper taskMapper;
    private final TaskExternalSyncMapper syncMapper;
    private final TaskExternalOutboundConfigService configService;
    private final ExternalTaskSyncDescriptionFormatter formatter;
    private final TaskExternalOutboundHttpClient httpClient;
    private final TaskExternalOutboundProperties properties;
    private final MemberService memberService;
    private final ObjectMapper json;

    private final ScheduledExecutorService debounceScheduler;
    private final ThreadPoolExecutor workerPool;
    private final ConcurrentHashMap<String, TaskSlot> slots = new ConcurrentHashMap<>();

    public TaskExternalOutboundDispatcher(
            TaskMapper taskMapper,
            TaskExternalSyncMapper syncMapper,
            TaskExternalOutboundConfigService configService,
            ExternalTaskSyncDescriptionFormatter formatter,
            TaskExternalOutboundHttpClient httpClient,
            TaskExternalOutboundProperties properties,
            MemberService memberService,
            ObjectMapper json) {
        this.taskMapper = taskMapper;
        this.syncMapper = syncMapper;
        this.configService = configService;
        this.formatter = formatter;
        this.httpClient = httpClient;
        this.properties = properties;
        this.memberService = memberService;
        this.json = json;

        this.debounceScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "wao-ext-outbound-debounce");
            t.setDaemon(true);
            return t;
        });
        AtomicInteger seq = new AtomicInteger(1);
        ThreadFactory factory = r -> {
            Thread t = new Thread(r, "wao-ext-outbound-" + seq.getAndIncrement());
            t.setDaemon(true);
            return t;
        };
        this.workerPool = new ThreadPoolExecutor(
                2, 4, 60L, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(256),
                factory);
        this.workerPool.allowCoreThreadTimeOut(true);
    }

    @PreDestroy
    public void shutdown() {
        debounceScheduler.shutdownNow();
        workerPool.shutdown();
        try {
            if (!workerPool.awaitTermination(5, TimeUnit.SECONDS)) {
                workerPool.shutdownNow();
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            workerPool.shutdownNow();
        }
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onTaskChanged(TaskExternalSyncChangedEvent event) {
        if (event == null || !properties.enabled()) {
            return;
        }
        if (event.source() == TaskMutationSource.EXTERNAL_SYNC_INBOUND) {
            return;
        }
        if (!StringUtils.hasText(event.taskId()) || !StringUtils.hasText(event.projectId())) {
            return;
        }
        enqueue(event.taskId().trim(), event.eventType());
    }

    void enqueue(String taskId, String eventType) {
        String normalizedType = TaskExternalSyncChangedEvent.EVENT_COMMENT_UPDATED.equals(eventType)
                ? TaskExternalSyncChangedEvent.EVENT_COMMENT_UPDATED
                : TaskExternalSyncChangedEvent.EVENT_TASK_UPDATED;

        AtomicBoolean scheduleNow = new AtomicBoolean(false);
        TaskSlot activeSlot = slots.compute(taskId, (ignored, existing) -> {
            TaskSlot slot = existing != null ? existing : new TaskSlot();
            slot.mergeEventType(normalizedType);
            if (slot.running) {
                slot.dirty = true;
            } else if (!slot.scheduled) {
                slot.scheduled = true;
                scheduleNow.set(true);
            }
            return slot;
        });
        if (scheduleNow.get() && activeSlot != null) {
            scheduleSlot(taskId, activeSlot);
        }
    }

    private void scheduleSlot(String taskId, TaskSlot expectedSlot) {
        long delayMs = properties.debounceMs();
        Runnable submit = () -> {
            try {
                workerPool.execute(() -> runSlot(taskId, expectedSlot));
            } catch (RejectedExecutionException ex) {
                clearScheduledOnReject(taskId, expectedSlot);
                log.warn("外部任务同步出站线程池队列已满，跳过任务：taskId={}", taskId);
            }
        };
        if (delayMs <= 0L) {
            submit.run();
        } else {
            try {
                debounceScheduler.schedule(submit, delayMs, TimeUnit.MILLISECONDS);
            } catch (RejectedExecutionException ex) {
                clearScheduledOnReject(taskId, expectedSlot);
            }
        }
    }

    private void clearScheduledOnReject(String taskId, TaskSlot expectedSlot) {
        slots.computeIfPresent(taskId, (ignored, slot) -> {
            if (slot != expectedSlot) {
                return slot;
            }
            slot.scheduled = false;
            slot.dirty = false;
            return slot.running ? slot : null;
        });
    }

    private void runSlot(String taskId, TaskSlot expectedSlot) {
        AtomicReference<String> eventTypeRef = new AtomicReference<>();
        slots.computeIfPresent(taskId, (ignored, slot) -> {
            if (slot != expectedSlot || slot.running) {
                return slot;
            }
            slot.scheduled = false;
            slot.running = true;
            slot.dirty = false;
            eventTypeRef.set(slot.consumeEventType());
            return slot;
        });
        String eventType = eventTypeRef.get();
        if (eventType == null) {
            return;
        }
        try {
            dispatchLatestSnapshot(taskId, eventType);
        } catch (RuntimeException ex) {
            log.warn("外部任务同步出站投递异常：taskId={} type={}", taskId, ex.getClass().getSimpleName());
        } finally {
            AtomicBoolean reschedule = new AtomicBoolean(false);
            slots.computeIfPresent(taskId, (ignored, slot) -> {
                if (slot != expectedSlot) {
                    return slot;
                }
                slot.running = false;
                if (slot.dirty) {
                    slot.dirty = false;
                    slot.scheduled = true;
                    reschedule.set(true);
                    return slot;
                }
                return slot.scheduled ? slot : null;
            });
            if (reschedule.get()) {
                scheduleSlot(taskId, expectedSlot);
            }
        }
    }

    /** 重新读取库内最新已提交快照并逐条映射投递（同步核心方法，亦便于测试直接断言）。 */
    void dispatchLatestSnapshot(String taskId, String eventType) {
        TaskEntity task = taskMapper.selectById(taskId);
        if (task == null || !StringUtils.hasText(task.getProjectId())) {
            return;
        }
        List<TaskExternalSyncEntity> mappings = syncMapper.findByTaskId(taskId);
        if (mappings == null || mappings.isEmpty()) {
            return;
        }

        // 预计算一次正文纯文本、评论摘要与基础字段，避免多映射重复解析
        String plainDesc = formatter.toFeishuPlainText(task.getDescription());
        String normalizedPlainDesc = formatter.normalizePlainText(plainDesc);
        String plainDescHash = formatter.plainTextHash(normalizedPlainDesc);
        String feishuStatus = FeishuBitableTaskSyncService.toFeishuStatus(task.getStatus());
        boolean hasFeishuStatus = !feishuStatus.isEmpty();
        String priority = FeishuBitableTaskSyncService.normalizePriority(task.getPr());
        String due = FeishuBitableTaskSyncService.normalizeDue(task.getDueDate());
        String completedAt = formatCompletedDate(task);
        String businessHash = FeishuBitableTaskSyncService.computeOutboundBusinessHash(
                task.getTitle(), task.getStatus(), priority, due, normalizedPlainDesc);
        CommentSummary commentSummary = buildCommentSummary(task.getDetailJson());
        String updatedAtIso = formatUpdatedAt(task.getUpdatedAt());

        for (TaskExternalSyncEntity mapping : mappings) {
            // Phase 1 边界：仅同步已有 record_id 且仍归属当前项目的已绑定任务。
            if (!StringUtils.hasText(mapping.getRecordId())) {
                continue;
            }
            if (!task.getProjectId().equals(mapping.getProjectId())) {
                continue;
            }
            ResolvedTarget target = configService.resolveEnabledTarget(mapping.getProjectId(), mapping.getSourceType());
            if (target == null || !target.enabled()) {
                continue;
            }

            // 校验来源表 ID：当配置与映射均为具体非 "default" 表 ID 且不相等时跳过，防止跨表误推。
            String targetTableId = target.sourceTableId() == null ? "" : target.sourceTableId().trim();
            String mappingTableId = mapping.getSourceTableId() == null ? "" : mapping.getSourceTableId().trim();
            boolean mappingTableExplicit = !mappingTableId.isEmpty()
                    && !FeishuBitablePayloadParser.DEFAULT_SOURCE_TABLE_ID.equals(mappingTableId);
            if (!targetTableId.isEmpty() && mappingTableExplicit && !targetTableId.equals(mappingTableId)) {
                log.info("外部任务同步出站跳过（来源表不匹配）：projectId={} taskId={} mappingTableId={} configTableId={}",
                        task.getProjectId(), task.getId(), mappingTableId, targetTableId);
                continue;
            }
            String effectiveTableId = mappingTableExplicit ? mappingTableId : targetTableId;

            ObjectNode payload = buildPayload(
                    eventType, task, mapping, effectiveTableId,
                    plainDesc, feishuStatus, hasFeishuStatus, priority, due, completedAt,
                    commentSummary, updatedAtIso);

            String serialized;
            try {
                serialized = json.writeValueAsString(payload);
            } catch (JsonProcessingException ex) {
                log.warn("外部任务同步出站载荷序列化失败：taskId={}", taskId);
                continue;
            }

            // 在发包前先记录原指纹并写入本次在途指纹，消除极短回调窗口竞态；失败时原子恢复为失败前原值。
            String prevOutboundHash = mapping.getLastOutboundHash();
            String prevPlainDescHash = mapping.getLastOutboundPlainDescHash();
            LocalDateTime preSendNow = LocalDateTime.now(SHANGHAI);
            syncMapper.updateOutboundFingerprints(mapping.getId(), businessHash, plainDescHash, preSendNow);

            SendResult result = httpClient.postJson(
                    target.webhookUrl(),
                    target.bearerToken(),
                    serialized,
                    target.timeoutMs(),
                    target.maxRetries());

            LocalDateTime finishedAt = LocalDateTime.now(SHANGHAI);
            if (result.success()) {
                String confirmedSourceStatus = hasFeishuStatus ? task.getStatus().trim() : null;
                syncMapper.updateOutboundSuccessOutcome(
                        mapping.getId(),
                        finishedAt,
                        "SUCCESS",
                        result.httpStatus(),
                        null,
                        confirmedSourceStatus,
                        finishedAt);
                log.info("外部任务同步出站成功：projectId={} taskId={} recordId={} eventType={} httpStatus={} attempts={}",
                        task.getProjectId(), task.getId(), mapping.getRecordId(),
                        eventType, result.httpStatus(), result.attempts());
            } else {
                syncMapper.rollbackOutboundFingerprintsIfMatching(
                        mapping.getId(),
                        businessHash,
                        prevOutboundHash,
                        prevPlainDescHash,
                        finishedAt);
                syncMapper.updateOutboundFailureOutcome(
                        mapping.getId(),
                        finishedAt,
                        "FAILED",
                        result.httpStatus(),
                        result.errorSummary(),
                        finishedAt);
                log.warn("外部任务同步出站失败（已回滚指纹）：projectId={} taskId={} recordId={} eventType={} httpStatus={} attempts={} reason={}",
                        task.getProjectId(), task.getId(), mapping.getRecordId(),
                        eventType, result.httpStatus(), result.attempts(), result.errorSummary());
            }
        }
    }

    private ObjectNode buildPayload(
            String eventType,
            TaskEntity task,
            TaskExternalSyncEntity mapping,
            String sourceTableId,
            String plainDesc,
            String feishuStatus,
            boolean hasFeishuStatus,
            String priority,
            String due,
            String completedAt,
            CommentSummary comments,
            String updatedAtIso) {
        ObjectNode node = json.createObjectNode();
        node.put("event_id", "evt_" + UUID.randomUUID().toString().replace("-", ""));
        node.put("event_type", eventType);
        node.put("project_id", nz(task.getProjectId()));
        node.put("source_table_id", nz(sourceTableId));
        node.put("record_id", nz(mapping.getRecordId()));
        node.put("ticket_no", nz(mapping.getTicketNo()));
        node.put("wao_task_id", nz(task.getId()));
        node.put("title", nz(task.getTitle()));
        node.put("description", nz(plainDesc));
        node.put("status", nz(feishuStatus));
        node.put("has_feishu_status", hasFeishuStatus);
        node.put("priority", nz(priority));
        node.put("due", nz(due));
        node.put("completed_at", nz(completedAt));
        node.put("latest_comments_text", nz(comments.latestCommentsText()));
        node.put("latest_comment", nz(comments.latestComment()));
        node.put("updated_at", updatedAtIso);
        return node;
    }

    private CommentSummary buildCommentSummary(String detailJson) {
        if (!StringUtils.hasText(detailJson)) {
            return CommentSummary.EMPTY;
        }
        TaskDetail detail;
        try {
            detail = json.readValue(detailJson, TaskDetail.class);
        } catch (JsonProcessingException ex) {
            return CommentSummary.EMPTY;
        }
        if (detail == null || detail.comments() == null || detail.comments().isEmpty()) {
            return CommentSummary.EMPTY;
        }
        Map<String, String> memberNames = new HashMap<>();
        try {
            for (MemberDto m : memberService.list()) {
                if (m != null && StringUtils.hasText(m.id()) && StringUtils.hasText(m.name())) {
                    memberNames.put(m.id(), m.name());
                }
            }
        } catch (RuntimeException ignored) {
            // 查成员失败时兜底展示 memberId，不影响出站推送。
        }
        return formatter.formatLatestComments(detail.comments(), id -> memberNames.getOrDefault(id, id));
    }

    private static String formatCompletedDate(TaskEntity task) {
        if (!TaskService.DONE.equals(task.getStatus()) || task.getCompletedAt() == null) {
            return "";
        }
        return task.getCompletedAt().format(DATE_ONLY);
    }

    private static String formatUpdatedAt(LocalDateTime updatedAt) {
        LocalDateTime effective = updatedAt != null ? updatedAt : LocalDateTime.now(SHANGHAI);
        return effective.atZone(SHANGHAI).toOffsetDateTime().toString();
    }

    private static String nz(String value) {
        return value == null ? "" : value;
    }

    private static final class TaskSlot {
        boolean scheduled;
        boolean running;
        boolean dirty;
        String pendingEventType;

        void mergeEventType(String incoming) {
            if (pendingEventType == null) {
                pendingEventType = incoming;
            } else if (TaskExternalSyncChangedEvent.EVENT_TASK_UPDATED.equals(incoming)) {
                // task_updated 优先级高于 comment_updated
                pendingEventType = TaskExternalSyncChangedEvent.EVENT_TASK_UPDATED;
            }
        }

        String consumeEventType() {
            String result = pendingEventType != null ? pendingEventType : TaskExternalSyncChangedEvent.EVENT_TASK_UPDATED;
            pendingEventType = null;
            return result;
        }
    }
}
