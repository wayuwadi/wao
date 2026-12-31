package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.domain.TaskExternalSyncEntity;
import cn.wayuwa.wao.dto.CreateTaskRequest;
import cn.wayuwa.wao.dto.PatchTaskRequest;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.mapper.TaskExternalSyncMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import cn.wayuwa.wao.service.ExternalTaskSyncDescriptionFormatter.SyncMetadata;
import cn.wayuwa.wao.service.FeishuBitablePayloadParser.ParsedPayload;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService.AuthenticatedToken;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 飞书多维表格等外部系统到 WAO 任务的入站幂等 Upsert 服务。
 *
 * <p>核心保障：
 * <ul>
 *   <li>严格校验工作区令牌权限（同时具备 {@code create_task} 与 {@code update_task}）及项目范围/可见性；</li>
 *   <li>通过独立映射表 {@code task_external_sync} 与行锁实现幂等、预绑定 {@code record_id} 回填、乱序防回退；</li>
 *   <li>并发创建冲突时由独立事务完整回滚孤儿任务，再在新事务中查询已提交映射转为幂等更新；</li>
 *   <li>映射任务被手工删除或移出目标项目时拒绝静默重建或跨项目修改，返回明确 {@code 409 Conflict}。</li>
 * </ul>
 */
@Service
public class FeishuBitableTaskSyncService {

    private static final Logger log = LoggerFactory.getLogger(FeishuBitableTaskSyncService.class);
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final int MAX_CONCURRENT_CREATE_RETRIES = 2;

    private final TaskExternalSyncMapper syncMapper;
    private final TaskMapper taskMapper;
    private final TaskService taskService;
    private final ProjectService projectService;
    private final FeishuBitablePayloadParser parser;
    private final ExternalTaskSyncDescriptionFormatter formatter;
    private final TransactionTemplate requiresNewTx;

    public FeishuBitableTaskSyncService(
            TaskExternalSyncMapper syncMapper,
            TaskMapper taskMapper,
            TaskService taskService,
            ProjectService projectService,
            FeishuBitablePayloadParser parser,
            ExternalTaskSyncDescriptionFormatter formatter,
            PlatformTransactionManager transactionManager) {
        this.syncMapper = syncMapper;
        this.taskMapper = taskMapper;
        this.taskService = taskService;
        this.projectService = projectService;
        this.parser = parser;
        this.formatter = formatter;
        this.requiresNewTx = new TransactionTemplate(transactionManager);
        this.requiresNewTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public record UpsertResult(
            boolean ok,
            String action,
            String reason,
            String taskId,
            String projectId,
            String recordId,
            String ticketNo
    ) {
        static UpsertResult created(String taskId, String projectId, String recordId, String ticketNo) {
            return new UpsertResult(true, "created", null, taskId, projectId, recordId, ticketNo);
        }

        static UpsertResult updated(String taskId, String projectId, String recordId, String ticketNo) {
            return new UpsertResult(true, "updated", null, taskId, projectId, recordId, ticketNo);
        }

        static UpsertResult skipped(String reason, String taskId, String projectId, String recordId, String ticketNo) {
            return new UpsertResult(true, "skipped", reason, taskId, projectId, recordId, ticketNo);
        }
    }

    public UpsertResult upsert(AuthenticatedToken token, JsonNode body) {
        requirePermissions(token);
        ParsedPayload parsed = parser.parse(body);
        String projectId = resolveAndAuthorizeProject(token, parsed.projectId());

        if (parsed.title() == null) {
            TaskExternalSyncEntity existing = findReadOnly(projectId, parsed);
            String existingTaskId = existing == null ? null : existing.getTaskId();
            String effectiveRecordId = firstNonNull(parsed.recordId(), existing == null ? null : existing.getRecordId());
            String effectiveTicketNo = firstNonNull(parsed.ticketNo(), existing == null ? null : existing.getTicketNo());
            log.info("外部任务同步跳过（空标题）：projectId={} sourceType={} tableId={} recordId={} ticketNo={}",
                    projectId, parsed.sourceType(), parsed.sourceTableId(), effectiveRecordId, effectiveTicketNo);
            return UpsertResult.skipped("empty_title", existingTaskId, projectId, effectiveRecordId, effectiveTicketNo);
        }

        String payloadHash = computePayloadHash(projectId, parsed);
        for (int attempt = 0; attempt <= MAX_CONCURRENT_CREATE_RETRIES; attempt++) {
            try {
                UpsertResult result = requiresNewTx.execute(status -> upsertInTransaction(token, projectId, parsed, payloadHash));
                if (result == null) {
                    throw new IllegalStateException("事务执行未返回结果");
                }
                log.info("外部任务同步完成：action={} reason={} projectId={} taskId={} recordId={} ticketNo={}",
                        result.action(), result.reason(), result.projectId(), result.taskId(),
                        result.recordId(), result.ticketNo());
                return result;
            } catch (DuplicateKeyException race) {
                if (attempt >= MAX_CONCURRENT_CREATE_RETRIES) {
                    throw new ConflictException("sync_mapping_conflict", "外部任务映射并发冲突，请稍后重试");
                }
                log.info("外部任务同步命中并发创建唯一索引冲突，将在新事务中重试为幂等更新：attempt={} projectId={} recordId={} ticketNo={}",
                        attempt + 1, projectId, parsed.recordId(), parsed.ticketNo());
            }
        }
        throw new ConflictException("sync_mapping_conflict", "外部任务映射并发冲突，请稍后重试");
    }

    private UpsertResult upsertInTransaction(AuthenticatedToken token, String projectId,
            ParsedPayload parsed, String payloadHash) {
        TaskExternalSyncEntity existing = null;
        if (parsed.recordId() != null) {
            existing = syncMapper.findByRecordForUpdate(
                    projectId, parsed.sourceType(), parsed.sourceTableId(), parsed.recordId());
        }
        if (existing == null && parsed.ticketNo() != null) {
            existing = syncMapper.findByTicketForUpdate(projectId, parsed.sourceType(), parsed.ticketNo());
            if (existing != null && parsed.recordId() != null
                    && existing.getRecordId() != null
                    && !existing.getRecordId().equals(parsed.recordId())) {
                throw new ConflictException(
                        "ticket_record_conflict",
                        "工单编号已绑定到另一条外部记录，已阻止覆盖绑定",
                        Map.of("taskId", existing.getTaskId(),
                                "projectId", projectId,
                                "ticketNo", parsed.ticketNo()));
            }
        }

        if (existing != null) {
            return updateExisting(token, projectId, parsed, payloadHash, existing);
        }
        return createNew(token, projectId, parsed, payloadHash);
    }

    private UpsertResult updateExisting(AuthenticatedToken token, String projectId,
            ParsedPayload parsed, String payloadHash, TaskExternalSyncEntity existing) {
        TaskEntity lockedTask = taskMapper.lockById(existing.getTaskId());
        if (lockedTask == null) {
            throw new ConflictException(
                    "mapped_task_deleted",
                    "映射的 WAO 任务已不存在（可能已被手工删除），已阻止覆盖或自动重建",
                    Map.of("taskId", existing.getTaskId(),
                            "projectId", projectId));
        }
        if (!projectId.equals(lockedTask.getProjectId())) {
            throw new ConflictException(
                    "mapped_task_project_mismatch",
                    "映射的 WAO 任务已不在目标项目中，已阻止跨项目修改",
                    Map.of("taskId", existing.getTaskId(),
                            "projectId", projectId));
        }

        String effectiveRecordId = firstNonNull(parsed.recordId(), existing.getRecordId());
        String effectiveTicketNo = firstNonNull(parsed.ticketNo(), existing.getTicketNo());

        // 乱序防回退：较旧来源时间戳事件直接幂等跳过，绝不覆盖较新状态。
        if (parsed.updatedAtMs() != null
                && existing.getLastSourceUpdatedAt() != null
                && parsed.updatedAtMs() < existing.getLastSourceUpdatedAt()) {
            return UpsertResult.skipped("stale_event", lockedTask.getId(), projectId, effectiveRecordId, effectiveTicketNo);
        }

        // 若本次事件传入了不同的 ticket_no，先校验是否已被其他映射占用，避免触发无意义重试。
        if (parsed.ticketNo() != null && !Objects.equals(parsed.ticketNo(), existing.getTicketNo())) {
            TaskExternalSyncEntity conflict = syncMapper.findByTicketForUpdate(
                    projectId, parsed.sourceType(), parsed.ticketNo());
            if (conflict != null && !conflict.getId().equals(existing.getId())) {
                throw new ConflictException(
                        "ticket_record_conflict",
                        "工单编号已绑定到另一条外部记录，已阻止覆盖绑定",
                        Map.of("taskId", conflict.getTaskId(),
                                "projectId", projectId,
                                "ticketNo", parsed.ticketNo()));
            }
        }

        String baseBody = parsed.descriptionProvided()
                ? parsed.description()
                : formatter.stripSyncBlock(lockedTask.getDescription());
        String mergedDescription = formatter.merge(baseBody, metadata(parsed, effectiveTicketNo, effectiveRecordId));

        PatchTaskRequest patch = new PatchTaskRequest(
                parsed.title(),
                parsed.status(),
                parsed.priority(),
                null,
                mergedDescription,
                null,
                null);
        taskService.patch(lockedTask.getId(), patch, token.memberId());

        if (existing.getRecordId() == null && parsed.recordId() != null) {
            existing.setRecordId(parsed.recordId());
            // 首次从预绑定记录回填 record_id 时，与本次来源表标识对齐以确保后续 (source_table_id, record_id) 直接命中。
            existing.setSourceTableId(parsed.sourceTableId());
        }
        if (parsed.ticketNo() != null) {
            existing.setTicketNo(parsed.ticketNo());
        }
        if (parsed.updatedAtMs() != null) {
            existing.setLastSourceUpdatedAt(parsed.updatedAtMs());
        }
        existing.setLastPayloadHash(payloadHash);
        existing.setUpdatedAt(LocalDateTime.now(SHANGHAI));
        syncMapper.updateById(existing);

        return UpsertResult.updated(lockedTask.getId(), projectId, existing.getRecordId(), existing.getTicketNo());
    }

    private UpsertResult createNew(AuthenticatedToken token, String projectId,
            ParsedPayload parsed, String payloadHash) {
        String baseBody = parsed.descriptionProvided() ? parsed.description() : "";
        String mergedDescription = formatter.merge(baseBody, metadata(parsed, parsed.ticketNo(), parsed.recordId()));
        String initialPriority = parsed.priority() == null ? "P2" : parsed.priority();

        TaskDto created = taskService.create(
                new CreateTaskRequest(
                        parsed.title(),
                        projectId,
                        initialPriority,
                        token.memberId(),
                        null,
                        mergedDescription,
                        null),
                token.memberId());

        if (parsed.status() != null && !"待办".equals(parsed.status())) {
            taskService.patch(
                    created.id(),
                    new PatchTaskRequest(null, parsed.status(), null, null, null, null, null),
                    token.memberId());
        }

        LocalDateTime now = LocalDateTime.now(SHANGHAI);
        TaskExternalSyncEntity mapping = new TaskExternalSyncEntity();
        mapping.setId(UUID.randomUUID().toString().replace("-", ""));
        mapping.setTaskId(created.id());
        mapping.setProjectId(projectId);
        mapping.setSourceType(parsed.sourceType());
        mapping.setSourceTableId(parsed.sourceTableId());
        mapping.setRecordId(parsed.recordId());
        mapping.setTicketNo(parsed.ticketNo());
        mapping.setLastSourceUpdatedAt(parsed.updatedAtMs());
        mapping.setLastPayloadHash(payloadHash);
        mapping.setCreatedAt(now);
        mapping.setUpdatedAt(now);
        syncMapper.insert(mapping);

        return UpsertResult.created(created.id(), projectId, mapping.getRecordId(), mapping.getTicketNo());
    }

    private void requirePermissions(AuthenticatedToken token) {
        if (token == null || !token.permits("create_task") || !token.permits("update_task")) {
            throw new ForbiddenException("insufficient_permissions",
                    "工作区令牌缺少必需权限：需要同时具备 create_task 和 update_task");
        }
    }

    private String resolveAndAuthorizeProject(AuthenticatedToken token, String requestedProjectId) {
        String targetProjectId = requestedProjectId;
        if (targetProjectId == null) {
            List<String> scopedProjects = token.policy() == null ? null : token.policy().projectIds();
            if (scopedProjects != null && scopedProjects.size() == 1) {
                targetProjectId = scopedProjects.get(0);
            } else {
                throw new BadRequestException("未提供 project_id，且当前令牌未限定唯一项目，请在请求体中明确传入 project_id");
            }
        }
        if (!token.permitsProject(targetProjectId)) {
            throw new ForbiddenException("project_out_of_scope", "目标项目不在工作区令牌授权范围内");
        }
        try {
            projectService.requireAccess(targetProjectId, token.memberId());
        } catch (NotFoundException ex) {
            throw new ForbiddenException("project_access_denied", "目标项目不存在或当前令牌成员无权访问");
        }
        return targetProjectId;
    }

    private TaskExternalSyncEntity findReadOnly(String projectId, ParsedPayload parsed) {
        if (parsed.recordId() != null) {
            TaskExternalSyncEntity byRecord = syncMapper.findByRecord(
                    projectId, parsed.sourceType(), parsed.sourceTableId(), parsed.recordId());
            if (byRecord != null) return byRecord;
        }
        if (parsed.ticketNo() != null) {
            return syncMapper.findByTicket(projectId, parsed.sourceType(), parsed.ticketNo());
        }
        return null;
    }

    private static SyncMetadata metadata(ParsedPayload parsed, String ticketNo, String recordId) {
        return new SyncMetadata(
                ticketNo,
                parsed.issueType(),
                parsed.submittedBy(),
                parsed.assignee(),
                parsed.effortDays(),
                parsed.submittedAtDisplay(),
                parsed.completedAtDisplay(),
                parsed.recordUrl(),
                recordId);
    }

    private static String computePayloadHash(String projectId, ParsedPayload parsed) {
        String canonical = String.join("|",
                nz(projectId),
                nz(parsed.sourceType()),
                nz(parsed.sourceTableId()),
                nz(parsed.recordId()),
                nz(parsed.ticketNo()),
                nz(parsed.title()),
                String.valueOf(parsed.descriptionProvided()),
                nz(parsed.description()),
                nz(parsed.status()),
                nz(parsed.priority()),
                nz(parsed.issueType()),
                nz(parsed.submittedBy()),
                nz(parsed.assignee()),
                nz(parsed.effortDays()),
                nz(parsed.submittedAtDisplay()),
                nz(parsed.completedAtDisplay()),
                nz(parsed.recordUrl()),
                parsed.updatedAtMs() == null ? "" : parsed.updatedAtMs().toString());
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(canonical.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("JVM 缺少 SHA-256", impossible);
        }
    }

    private static String firstNonNull(String primary, String fallback) {
        return primary != null ? primary : fallback;
    }

    private static String nz(String value) {
        return value == null ? "" : value;
    }
}
