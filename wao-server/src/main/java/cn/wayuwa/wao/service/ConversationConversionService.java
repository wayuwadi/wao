package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.dto.MessageConversionDto;
import cn.wayuwa.wao.dto.TaskSourceMessageDto;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.DocMeta;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.RoomSeq;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.Row;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.SourceMessageSnippet;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.SourceRoomAccess;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.TaskMeta;
import cn.wayuwa.wao.mapper.ConversationConversionMapper.UpsertRow;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationMapper.MessageBranchInfo;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.DispatchRow;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 聊天消息共享转存服务：统一存储、零 N+1 批量 hydration、实时 ACL 裁剪与脱敏白名单校验。
 *
 * <p>为避免循环依赖，本服务不注入 ConversationService、KnowledgeService 或 TaskService；
 * 各写路径通过事务提交后的 ConversationConversionChangedEvent 驱动 ETag 失效与 SSE 推送。
 */
@Service
public class ConversationConversionService {
    private static final int MAX_BATCH_SEQS = 60;
    private static final int MAX_TITLE_CHARS = 40;
    private static final int MAX_SNIPPET_CHARS = 80;
    private static final int MAX_ORCA_LABEL_CHARS = 24;
    private static final String ABANDONED_STATUS = "已放弃";
    private static final String REVOKED_STATUS = "revoked";
    private static final String ACTIVE_STATUS = "active";

    private static final Set<String> ALLOWED_KINDS = Set.of("note", "todo", "task", "orca");
    private static final Set<String> TASK_KINDS = Set.of("todo", "task");
    private static final Set<String> NOTE_KINDS = Set.of("note");
    private static final Set<String> ORCA_STATUSES =
            Set.of("queued", "running", "delivered", "needs_you", "done", "succeeded", "failed");
    private static final Set<String> ORCA_RECEIPT_STATUSES =
            Set.of("queued", "delivered", "running", "needs_you", "done", "failed");
    private static final Set<String> ORCA_TERMINAL_REPORT_STATUSES = Set.of("needs_you", "done", "failed");
    private static final Set<String> ORCA_RECEIPT_SOURCES = Set.of("auto", "relay", "manual");
    private static final Set<String> META_ALLOWED_KEYS =
            Set.of("label", "errorCode", "summary", "doneAt", "batchCount", "sourceSeqs", "notifiedStates");
    private static final Pattern SAFE_TARGET_ID = Pattern.compile("^[A-Za-z0-9_-]{1,64}$");
    private static final Pattern SAFE_ERROR_CODE = Pattern.compile("^[A-Za-z0-9_.-]{1,32}$");
    private static final Pattern SAFE_DONE_AT = Pattern.compile(
            "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\\.[0-9]{1,9})?)?(?:Z|[+-][0-9]{2}:[0-9]{2})?$");
    private static final Pattern FORBIDDEN_META_VALUE = Pattern.compile(
            "(?i)((?:https?|orca)://|/users/|/home/|[a-z]:\\\\|\\bbearer\\b|(?<![A-Za-z0-9])sk-|\\bwao_orca_relay_|\\borca_session_id)");
    private static final TypeReference<Map<String, Object>> MAP_TYPE = new TypeReference<>() {};

    private final ConversationMapper conversations;
    private final ConversationConversionMapper conversions;
    private final KbMapper kbs;
    private final KnowledgeAccessService knowledgeAccess;
    private final ProjectService projects;
    private final ObjectMapper json;
    private final ApplicationEventPublisher events;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private MemberOrcaRelayMapper orcaRelayMapper;

    public ConversationConversionService(
            ConversationMapper conversations,
            ConversationConversionMapper conversions,
            KbMapper kbs,
            KnowledgeAccessService knowledgeAccess,
            ProjectService projects,
            ObjectMapper json,
            ApplicationEventPublisher events) {
        this.conversations = conversations;
        this.conversions = conversions;
        this.kbs = kbs;
        this.knowledgeAccess = knowledgeAccess;
        this.projects = projects;
        this.json = json;
        this.events = events;
    }

    /** 仅在调用方已完成房间可见性校验后调用，零 N+1 批量裁剪返回当前成员可见的转存标识。 */
    @Transactional(readOnly = true)
    public List<MessageConversionDto> hydrateForPage(String viewer, String roomId, Collection<Long> seqs) {
        if (viewer == null || viewer.isBlank() || roomId == null || roomId.isBlank() || seqs == null || seqs.isEmpty()) {
            return List.of();
        }
        List<Long> validSeqs = seqs.stream().filter(s -> s != null && s > 0).distinct().toList();
        if (validSeqs.isEmpty()) return List.of();
        List<Row> rows = conversions.findByRoomAndSeqs(roomId, validSeqs);
        if (rows == null || rows.isEmpty()) return List.of();

        Set<String> noteIds = new LinkedHashSet<>();
        Set<String> taskIds = new LinkedHashSet<>();
        Set<String> realOrcaSeqCreators = new HashSet<>();
        for (Row row : rows) {
            if ("note".equals(row.kind())) noteIds.add(row.targetId());
            else if (TASK_KINDS.contains(row.kind())) taskIds.add(row.targetId());
            else if ("orca".equals(row.kind())) realOrcaSeqCreators.add(row.seq() + "\0" + row.creatorId());
        }

        Map<String, DocMeta> docsById = new HashMap<>();
        Map<String, KbEntity> kbsById = new HashMap<>();
        if (!noteIds.isEmpty()) {
            List<DocMeta> docs = conversions.selectDocMeta(noteIds);
            Set<String> kbIds = new LinkedHashSet<>();
            if (docs != null) {
                for (DocMeta doc : docs) {
                    if (doc != null && doc.deletedAt() == null) {
                        docsById.put(doc.id(), doc);
                        if (StringUtils.hasText(doc.kbId())) kbIds.add(doc.kbId());
                    }
                }
            }
            if (!kbIds.isEmpty()) {
                List<KbEntity> loadedKbs = kbs.selectBatchIds(kbIds);
                if (loadedKbs != null) {
                    for (KbEntity kb : loadedKbs) {
                        if (kb != null) kbsById.put(kb.getId(), kb);
                    }
                }
            }
        }

        Map<String, TaskMeta> tasksById = new HashMap<>();
        Set<String> visibleProjects = Set.of();
        Set<String> sharedTaskIds = Set.of();
        if (!taskIds.isEmpty()) {
            List<TaskMeta> tasks = conversions.selectTaskMeta(taskIds);
            if (tasks != null) {
                for (TaskMeta task : tasks) {
                    if (task != null && !ABANDONED_STATUS.equals(task.status())) {
                        tasksById.put(task.id(), task);
                    }
                }
            }
            if (tasksById.values().stream().anyMatch(t -> StringUtils.hasText(t.projectId()))) {
                Set<String> allowed = projects.visibleProjectIds(viewer);
                visibleProjects = allowed == null ? Set.of() : allowed;
            }
            Set<String> inboxTaskIds = tasksById.values().stream()
                    .filter(t -> !StringUtils.hasText(t.projectId()) && !Objects.equals(viewer, t.ownerId()))
                    .map(TaskMeta::id)
                    .collect(Collectors.toCollection(LinkedHashSet::new));
            if (!inboxTaskIds.isEmpty()) {
                List<String> accessibleShared = conversions.selectAccessibleTaskIds(viewer, inboxTaskIds);
                sharedTaskIds = accessibleShared == null ? Set.of() : new HashSet<>(accessibleShared);
            }
        }

        List<MessageConversionDto> result = new ArrayList<>(rows.size());
        Set<String> projectedLegacyOrcaKeys = new HashSet<>();
        for (Row row : rows) {
            boolean mine = Objects.equals(viewer, row.creatorId());
            if ("note".equals(row.kind())) {
                DocMeta doc = docsById.get(row.targetId());
                if (doc == null) continue;
                KbEntity kb = kbsById.get(doc.kbId());
                boolean accessible = kb != null && knowledgeAccess.documentVisible(kb, doc.authorId(), viewer);
                String route = accessible
                        ? (KnowledgeAccessService.isNotes(kb)
                                ? "/notes?note=" + doc.id()
                                : "/kb/" + doc.kbId() + "?doc=" + doc.id())
                        : null;
                result.add(new MessageConversionDto(
                        row.id(),
                        row.seq(),
                        "note",
                        row.status(),
                        row.creatorId(),
                        row.creatorName(),
                        mine,
                        accessible,
                        accessible ? doc.id() : null,
                        accessible ? truncate(doc.title(), MAX_TITLE_CHARS) : null,
                        null,
                        route,
                        null,
                        row.createdAt(),
                        row.updatedAt()));
            } else if (TASK_KINDS.contains(row.kind())) {
                TaskMeta task = tasksById.get(row.targetId());
                if (task == null) continue;
                boolean inProject = StringUtils.hasText(task.projectId());
                String effectiveKind = inProject ? "task" : "todo";
                boolean accessible = inProject
                        ? visibleProjects.contains(task.projectId())
                        : (Objects.equals(viewer, task.ownerId()) || sharedTaskIds.contains(task.id()));
                String route = accessible
                        ? (inProject
                                ? "/projects/" + task.projectId() + "?task=" + task.id()
                                : "/todo?task=" + task.id())
                        : null;
                result.add(new MessageConversionDto(
                        row.id(),
                        row.seq(),
                        effectiveKind,
                        row.status(),
                        row.creatorId(),
                        row.creatorName(),
                        mine,
                        accessible,
                        accessible ? task.id() : null,
                        accessible ? truncate(task.title(), MAX_TITLE_CHARS) : null,
                        accessible ? task.status() : null,
                        route,
                        null,
                        row.createdAt(),
                        row.updatedAt()));
            } else if ("orca".equals(row.kind())) {
                Map<String, Object> meta = safeParseMeta(row.metaJson());
                if (!mine && meta != null && meta.containsKey("summary")) {
                    Map<String, Object> redacted = new LinkedHashMap<>(meta);
                    redacted.remove("summary");
                    meta = redacted.isEmpty() ? null : Collections.unmodifiableMap(redacted);
                }
                result.add(new MessageConversionDto(
                        row.id(),
                        row.seq(),
                        "orca",
                        row.status(),
                        row.creatorId(),
                        row.creatorName(),
                        mine,
                        false,
                        null,
                        null,
                        null,
                        null,
                        meta,
                        row.createdAt(),
                        row.updatedAt()));
            } else if ("topic".equals(row.kind())) {
                // 历史融合话题已下线：若曾绑定 Orca Bot（meta_json 含非空 label）且同消息同创建人无真实 orca 记录，
                // 只读投影为 succeeded 状态的 orca 胶囊保留历史标识；纯人类话题直接忽略。
                if (realOrcaSeqCreators.contains(row.seq() + "\0" + row.creatorId())) continue;
                Map<String, Object> parsedMeta = safeParseMeta(row.metaJson());
                Object rawLabel = parsedMeta == null ? null : parsedMeta.get("label");
                if (!(rawLabel instanceof String label) || !StringUtils.hasText(label)) continue;
                String dedupKey = row.seq() + "\0" + row.creatorId() + "\0" + label;
                if (!projectedLegacyOrcaKeys.add(dedupKey)) continue;
                result.add(new MessageConversionDto(
                        row.id(),
                        row.seq(),
                        "orca",
                        "succeeded",
                        row.creatorId(),
                        row.creatorName(),
                        mine,
                        false,
                        null,
                        null,
                        null,
                        null,
                        Map.of("label", label),
                        row.createdAt(),
                        row.updatedAt()));
            }
        }
        return result;
    }

    /**
     * 按任务/待办 ID 反查来源聊天消息元数据（供待办详情顶部跳回原消息胶囊使用）。
     *
     * <p>调用方需先完成当前成员对该任务本身的可见性校验。无关联记录返回 {@code null}；
     * 若当前成员非该房间活跃成员、会话已解散、消息在入群前或原消息已撤回/删除，
     * 返回不可跳转状态且绝不泄露房间名、roomId、seq 或正文片段。
     */
    @Transactional(readOnly = true)
    public TaskSourceMessageDto findTaskSourceMessage(String viewer, String taskId) {
        if (!StringUtils.hasText(viewer) || !StringUtils.hasText(taskId)) {
            return null;
        }
        List<RoomSeq> refs = conversions.findOrderedRoomSeqsByKindsAndTarget(TASK_KINDS, taskId.trim());
        if (refs == null || refs.isEmpty()) {
            return null;
        }
        String fallbackReason = "no_access";
        for (RoomSeq ref : refs) {
            if (ref == null || !StringUtils.hasText(ref.roomId()) || ref.seq() <= 0) {
                continue;
            }
            SourceRoomAccess room = conversions.findSourceRoomAccess(ref.roomId(), viewer);
            if (room == null
                    || room.dissolved()
                    || "topic".equals(room.roomKind())
                    || room.joinedSeq() == null
                    || ref.seq() <= room.joinedSeq()
                    || ref.seq() > room.lastSeq()) {
                continue;
            }
            SourceMessageSnippet msg = conversions.findSourceMessageSnippet(ref.roomId(), ref.seq());
            if (msg == null) {
                fallbackReason = "recalled";
                continue;
            }
            if (msg.deleted()) {
                fallbackReason = "deleted";
                continue;
            }
            if (msg.recalled()) {
                fallbackReason = "recalled";
                continue;
            }
            String roomTitle = resolveSourceRoomTitle(room, viewer);
            String snippet = buildSourceMessageSnippet(msg);
            return TaskSourceMessageDto.accessible(room.roomId(), ref.seq(), roomTitle, snippet);
        }
        return TaskSourceMessageDto.inaccessible(fallbackReason);
    }

    private String resolveSourceRoomTitle(SourceRoomAccess room, String viewer) {
        if (room.direct()) {
            String peer = conversions.findDirectPeerName(room.roomId(), viewer);
            if (StringUtils.hasText(peer)) {
                return truncate(peer, MAX_TITLE_CHARS);
            }
            if (StringUtils.hasText(room.roomTitle())) {
                return truncate(room.roomTitle(), MAX_TITLE_CHARS);
            }
            return "私聊";
        }
        if (StringUtils.hasText(room.roomTitle())) {
            return truncate(room.roomTitle(), MAX_TITLE_CHARS);
        }
        return "群聊";
    }

    private static String buildSourceMessageSnippet(SourceMessageSnippet msg) {
        String body = msg.body() == null ? "" : msg.body().replaceAll("\\s+", " ").trim();
        if (!body.isEmpty()) {
            return truncate(body, MAX_SNIPPET_CHARS);
        }
        String mediaType = StringUtils.hasText(msg.mediaType())
                ? msg.mediaType()
                : msg.firstAttachmentMediaType();
        if (StringUtils.hasText(mediaType) && mediaType.toLowerCase(Locale.ROOT).startsWith("image/")) {
            return "[图片]";
        }
        String fileName = StringUtils.hasText(msg.fileName())
                ? msg.fileName()
                : msg.firstAttachmentName();
        if (StringUtils.hasText(fileName)) {
            return truncate("[文件] " + fileName.trim(), MAX_SNIPPET_CHARS);
        }
        return "[消息]";
    }

    /** 按指定序号列表增量读取当前成员可见的转存标识（用于收到 SSE 事件后局部刷新）。 */
    @Transactional(readOnly = true)
    public List<MessageConversionDto> listForSeqs(String viewer, String roomId, List<Long> rawSeqs) {
        Access access = requireAccess(viewer, roomId);
        if (rawSeqs == null || rawSeqs.isEmpty()) return List.of();
        List<Long> valid = normalizeSeqs(rawSeqs);
        List<Long> visible = valid.stream()
                .filter(seq -> seq > access.joinedSeq() && seq <= access.lastSeq())
                .toList();
        if (visible.isEmpty()) return List.of();
        return hydrateForPage(viewer, roomId, visible);
    }

    /** 单条幂等登记转存记录。 */
    @Transactional
    public List<MessageConversionDto> record(
            String actor,
            String roomId,
            long seq,
            String kind,
            String targetId,
            String status,
            Map<String, Object> meta) {
        return recordBatch(actor, roomId, List.of(seq), kind, targetId, status, meta);
    }

    /** 批量幂等登记转存记录（如多选消息转同一小记或批量转任务）。 */
    @Transactional
    public List<MessageConversionDto> recordBatch(
            String actor,
            String roomId,
            List<Long> rawSeqs,
            String rawKind,
            String rawTargetId,
            String rawStatus,
            Map<String, Object> rawMeta) {
        Access access = requireAccess(actor, roomId);
        List<Long> seqs = normalizeSeqs(rawSeqs);
        if (seqs.isEmpty()) throw new BadRequestException("请选择至少一条消息");
        for (Long seq : seqs) {
            if (seq <= access.joinedSeq() || seq > access.lastSeq()) {
                throw new NotFoundException("消息不可见");
            }
        }
        if (conversions.countActiveMessages(roomId, seqs) != seqs.size()) {
            throw new NotFoundException("消息已撤回或不存在");
        }
        String kind = normalizeKind(rawKind);
        String targetId = normalizeTargetId(rawTargetId);
        String canonicalKind = kind;
        String status;
        String metaJson = null;

        if ("note".equals(kind)) {
            DocMeta doc = findDoc(targetId);
            if (doc == null || doc.deletedAt() != null) throw new NotFoundException("小记不存在或已删除");
            KbEntity kb = kbs.selectById(doc.kbId());
            if (kb == null || !knowledgeAccess.documentVisible(kb, doc.authorId(), actor)) {
                throw new NotFoundException("小记不存在或无权访问");
            }
            status = ACTIVE_STATUS;
            rejectNonEmptyMeta(rawMeta);
        } else if (TASK_KINDS.contains(kind)) {
            TaskMeta task = findTask(targetId);
            if (task == null || ABANDONED_STATUS.equals(task.status())) throw new NotFoundException("任务不存在或已放弃");
            boolean inProject = StringUtils.hasText(task.projectId());
            if (inProject) {
                if (!projects.visibleProjectIds(actor).contains(task.projectId())) {
                    throw new NotFoundException("任务不存在或无权访问");
                }
                canonicalKind = "task";
            } else {
                if (!Objects.equals(actor, task.ownerId()) && !conversions.hasTaskAccess(task.id(), actor)) {
                    throw new NotFoundException("任务不存在或无权访问");
                }
                canonicalKind = "todo";
            }
            status = ACTIVE_STATUS;
            rejectNonEmptyMeta(rawMeta);
        } else {
            // orca
            status = normalizeOrcaStatus(rawStatus, true);
            metaJson = encodeSanitizedMeta(enrichOrcaBatchMeta(rawMeta, seqs));
        }

        Collection<String> lookupKinds = TASK_KINDS.contains(canonicalKind)
                ? TASK_KINDS
                : List.of(canonicalKind);
        List<Row> existingRows = conversions.findByRoomSeqsKindsAndTarget(roomId, seqs, lookupKinds, targetId);
        Map<Long, Row> exactBySeq = new HashMap<>();
        Map<Long, Row> altBySeq = new HashMap<>();
        if (existingRows != null) {
            for (Row row : existingRows) {
                if (row == null) continue;
                if (canonicalKind.equals(row.kind())) {
                    exactBySeq.put(row.seq(), row);
                } else {
                    altBySeq.putIfAbsent(row.seq(), row);
                }
            }
        }
        List<UpsertRow> toUpsert = new ArrayList<>(seqs.size());
        for (Long seq : seqs) {
            Row existing = exactBySeq.getOrDefault(seq, altBySeq.get(seq));
            if (existing != null && !Objects.equals(existing.creatorId(), actor) && !REVOKED_STATUS.equals(existing.status())) {
                throw new ForbiddenException("不能修改其他成员的转存记录");
            }
            String id = existing != null ? existing.id() : UUID.randomUUID().toString().replace("-", "");
            toUpsert.add(new UpsertRow(id, roomId, seq, canonicalKind, actor, targetId, status, metaJson));
        }
        conversions.upsertBatch(toUpsert);
        publish(roomId, seqs, "upsert", canonicalKind);
        return hydrateForPage(actor, roomId, seqs);
    }

    /** 更新单条转存状态与白名单元数据（主要供 orca 状态更新使用）。 */
    @Transactional
    public MessageConversionDto update(
            String actor,
            String roomId,
            long seq,
            String conversionId,
            String rawStatus,
            Map<String, Object> rawMeta) {
        Access access = requireAccess(actor, roomId);
        if (seq <= access.joinedSeq() || seq > access.lastSeq()) throw new NotFoundException("消息不可见");
        Row existing = conversions.findById(roomId, seq, conversionId);
        if (existing == null || REVOKED_STATUS.equals(existing.status())) {
            throw new NotFoundException("转存记录不存在");
        }
        if (!Objects.equals(actor, existing.creatorId())) {
            throw new ForbiddenException("仅创建人可以更新此转存记录");
        }
        if (!"orca".equals(existing.kind())) {
            throw new BadRequestException("仅 Orca 执行记录支持更新状态");
        }
        String nextStatus = rawStatus == null ? existing.status() : normalizeOrcaStatus(rawStatus, false);
        String nextMetaJson = rawMeta == null
                ? existing.metaJson()
                : encodeSanitizedMeta(preserveOrcaBatchMeta(rawMeta, safeParseMeta(existing.metaJson())));
        conversions.updateStatusAndMeta(existing.id(), nextStatus, nextMetaJson);
        publish(roomId, List.of(seq), "upsert", existing.kind());
        return hydrateForPage(actor, roomId, List.of(seq)).stream()
                .filter(item -> item.id().equals(existing.id()))
                .findFirst()
                .orElseThrow(() -> new NotFoundException("转存记录不存在"));
    }

    /** 幂等写入单条或整批 Orca 转换记录的回执（仅主站本人创建记录），向后兼容旧签名。 */
    @Transactional
    public MessageConversionDto receipt(
            String actor,
            String roomId,
            long seq,
            String conversionId,
            String rawStatus,
            String rawSummary,
            String rawErrorCode) {
        return receipt(actor, roomId, seq, conversionId, rawStatus, rawSummary, rawErrorCode, null, null, null, null);
    }

    /** 幂等写入单条或整批 Orca 转换记录回执，并在终态且 autoNotify=true 时幂等自动回聊汇报。 */
    @Transactional
    public MessageConversionDto receipt(
            String actor,
            String roomId,
            long seq,
            String conversionId,
            String rawStatus,
            String rawSummary,
            String rawErrorCode,
            Boolean rawAutoNotify,
            String rawPrUrl,
            Integer botItem,
            String rawSource) {
        Access access = requireAccess(actor, roomId);
        if (seq <= access.joinedSeq() || seq > access.lastSeq()) throw new NotFoundException("消息不可见");
        Row existing = conversions.findById(roomId, seq, conversionId);
        if (existing == null || REVOKED_STATUS.equals(existing.status())) {
            throw new NotFoundException("转存记录不存在");
        }
        if (!Objects.equals(actor, existing.creatorId())) {
            throw new ForbiddenException("仅创建人可以更新此转存记录");
        }
        if (!"orca".equals(existing.kind())) {
            throw new BadRequestException("仅 Orca 执行记录支持写入回执");
        }
        String status = normalizeOrcaReceiptStatus(rawStatus);
        String source = normalizeOrcaReceiptSource(rawSource);
        boolean autoNotify = Boolean.TRUE.equals(rawAutoNotify) && !"manual".equals(source);
        String safeErrorCode = null;
        if ("failed".equals(status)) {
            safeErrorCode = ConversionTableOrcaStatusSink.sanitizeErrorCode(rawErrorCode);
            if (safeErrorCode == null) safeErrorCode = "FAILED";
        }
        String doneAt = "done".equals(status)
                ? DateTimeFormatter.ISO_OFFSET_DATE_TIME.format(OffsetDateTime.now().truncatedTo(ChronoUnit.SECONDS))
                : null;

        String fallbackLabel = null;
        String targetId = existing.targetId();
        if (targetId != null && targetId.startsWith("orca_")) {
            String dispatchId = targetId.substring("orca_".length());
            if (orcaRelayMapper != null && !dispatchId.isBlank()) {
                DispatchRow dispatch = orcaRelayMapper.findByIdAndParticipant(dispatchId, actor);
                if (dispatch != null) {
                    if ("cancelled".equals(dispatch.status())) {
                        throw new ConflictException("该派发已取消，无法写入回执");
                    }
                    LocalDateTime now = LocalDateTime.now();
                    LocalDateTime finishedAt = ("done".equals(status) || "failed".equals(status)) ? now : null;
                    if (orcaRelayMapper.updateReceiptByParticipant(dispatchId, actor, status, safeErrorCode, finishedAt, now) != 1) {
                        throw new ConflictException("该派发已取消，无法写入回执");
                    }
                    fallbackLabel = ConversionTableOrcaStatusSink.sanitizeLabel(dispatch.botName());
                }
            }
        }

        List<Row> batchRows = loadActiveOrcaBatchRows(roomId, existing);
        applyRoomBatchReceipt(
                roomId,
                batchRows,
                status,
                fallbackLabel,
                rawSummary,
                safeErrorCode,
                doneAt,
                autoNotify,
                rawPrUrl,
                botItem);

        return hydrateForPage(actor, roomId, List.of(seq)).stream()
                .filter(item -> item.id().equals(existing.id()))
                .findFirst()
                .orElseThrow(() -> new NotFoundException("转存记录不存在"));
    }

    /** 供 MemberOrcaRelayService（wao relay 通道）共用同一幂等回执与自动回聊闭环。 */
    @Transactional
    public void applyTargetReceipt(
            String rawTargetId,
            String rawStatus,
            String fallbackLabel,
            String rawSummary,
            String rawErrorCode,
            String doneAt,
            boolean autoNotify,
            String rawPrUrl,
            Integer botItem,
            String rawSource) {
        String targetId = normalizeTargetId(rawTargetId);
        String status = normalizeOrcaReceiptStatus(rawStatus);
        String source = normalizeOrcaReceiptSource(rawSource);
        boolean effectiveAutoNotify = autoNotify && !"manual".equals(source);
        String safeErrorCode = null;
        if ("failed".equals(status)) {
            safeErrorCode = ConversionTableOrcaStatusSink.sanitizeErrorCode(rawErrorCode);
            if (safeErrorCode == null) safeErrorCode = "FAILED";
        }
        List<RoomSeq> ordered = conversions.findOrderedRoomSeqsByKindsAndTarget(List.of("orca"), targetId);
        if (ordered == null || ordered.isEmpty()) return;

        Map<String, List<Long>> seqsByRoom = new LinkedHashMap<>();
        for (RoomSeq rs : ordered) {
            if (rs != null && StringUtils.hasText(rs.roomId()) && rs.seq() > 0) {
                seqsByRoom.computeIfAbsent(rs.roomId(), ignored -> new ArrayList<>()).add(rs.seq());
            }
        }
        for (Map.Entry<String, List<Long>> entry : seqsByRoom.entrySet()) {
            String roomId = entry.getKey();
            List<Long> roomSeqs = entry.getValue().stream().distinct().sorted().toList();
            List<Row> rows = conversions.findByRoomSeqsKindsAndTarget(roomId, roomSeqs, List.of("orca"), targetId);
            if (rows == null || rows.isEmpty()) continue;
            List<Row> activeRows = rows.stream()
                    .filter(r -> r != null && !REVOKED_STATUS.equals(r.status()))
                    .sorted(java.util.Comparator.comparingLong(Row::seq).thenComparing(Row::id))
                    .toList();
            if (activeRows.isEmpty()) continue;
            applyRoomBatchReceipt(
                    roomId,
                    activeRows,
                    status,
                    fallbackLabel,
                    rawSummary,
                    safeErrorCode,
                    doneAt,
                    effectiveAutoNotify,
                    rawPrUrl,
                    botItem);
        }
    }

    private List<Row> loadActiveOrcaBatchRows(String roomId, Row existing) {
        String targetId = existing.targetId();
        if (!StringUtils.hasText(targetId)) {
            return List.of(existing);
        }
        List<RoomSeq> ordered = conversions.findOrderedRoomSeqsByKindsAndTarget(List.of("orca"), targetId);
        if (ordered == null || ordered.isEmpty()) {
            return List.of(existing);
        }
        List<Long> roomSeqs = ordered.stream()
                .filter(rs -> rs != null && roomId.equals(rs.roomId()) && rs.seq() > 0)
                .map(RoomSeq::seq)
                .distinct()
                .sorted()
                .toList();
        if (roomSeqs.isEmpty()) {
            return List.of(existing);
        }
        List<Row> rows = conversions.findByRoomSeqsKindsAndTarget(roomId, roomSeqs, List.of("orca"), targetId);
        if (rows == null || rows.isEmpty()) {
            return List.of(existing);
        }
        List<Row> active = rows.stream()
                .filter(r -> r != null && !REVOKED_STATUS.equals(r.status()))
                .sorted(java.util.Comparator.comparingLong(Row::seq).thenComparing(Row::id))
                .toList();
        return active.isEmpty() ? List.of(existing) : active;
    }

    private void applyRoomBatchReceipt(
            String roomId,
            List<Row> activeRows,
            String status,
            String fallbackLabel,
            String rawSummary,
            String safeErrorCode,
            String doneAt,
            boolean autoNotify,
            String rawPrUrl,
            Integer botItem) {
        Row anchor = activeRows.get(0);
        List<Long> affectedSeqs = activeRows.stream().map(Row::seq).distinct().sorted().toList();
        String safeSummary = ConversionTableOrcaStatusSink.sanitizeSummary(rawSummary);

        String resolvedLabel = null;
        LinkedHashSet<String> notifiedStates = new LinkedHashSet<>();
        Map<String, Object> anchorMeta = null;
        for (Row row : activeRows) {
            Map<String, Object> parsed = safeParseMeta(row.metaJson());
            if (anchorMeta == null && parsed != null) {
                anchorMeta = parsed;
            }
            if (parsed == null) continue;
            if (resolvedLabel == null && parsed.get("label") instanceof String lbl && !lbl.isBlank()) {
                resolvedLabel = lbl;
            }
            if (parsed.get("notifiedStates") instanceof Collection<?> col) {
                for (Object item : col) {
                    if (item instanceof String s && ORCA_TERMINAL_REPORT_STATUSES.contains(s)) {
                        notifiedStates.add(s);
                    }
                }
            }
        }
        if (resolvedLabel == null && StringUtils.hasText(fallbackLabel)) {
            resolvedLabel = ConversionTableOrcaStatusSink.sanitizeLabel(fallbackLabel);
        }

        if (autoNotify && ORCA_TERMINAL_REPORT_STATUSES.contains(status) && !notifiedStates.contains(status)) {
            boolean notified = emitAutoReportIfAbsent(
                    roomId,
                    anchor.creatorId(),
                    anchor.seq(),
                    anchor.id(),
                    status,
                    resolvedLabel,
                    rawSummary,
                    safeErrorCode,
                    rawPrUrl,
                    botItem);
            if (notified) {
                notifiedStates.add(status);
            }
        }

        Map<String, Object> nextMeta = new LinkedHashMap<>();
        if (resolvedLabel != null) nextMeta.put("label", resolvedLabel);
        copyOrcaBatchMeta(anchorMeta, nextMeta);
        if (!affectedSeqs.isEmpty()) {
            nextMeta.put("batchCount", affectedSeqs.size());
            nextMeta.put("sourceSeqs", affectedSeqs);
        }
        if (safeSummary != null) nextMeta.put("summary", safeSummary);
        if ("done".equals(status) && StringUtils.hasText(doneAt)) nextMeta.put("doneAt", doneAt.trim());
        if (safeErrorCode != null) nextMeta.put("errorCode", safeErrorCode);
        if (!notifiedStates.isEmpty()) nextMeta.put("notifiedStates", new ArrayList<>(notifiedStates));

        String encodedMeta = nextMeta.isEmpty() ? null : encodeSanitizedMeta(nextMeta);
        for (Row row : activeRows) {
            conversions.updateStatusAndMeta(row.id(), status, encodedMeta);
        }
        publish(roomId, affectedSeqs, "upsert", "orca");
    }

    private boolean emitAutoReportIfAbsent(
            String roomId,
            String senderId,
            long primarySeq,
            String anchorConversionId,
            String status,
            String label,
            String rawSummary,
            String safeErrorCode,
            String rawPrUrl,
            Integer botItem) {
        if (!StringUtils.hasText(roomId) || !StringUtils.hasText(senderId) || !StringUtils.hasText(anchorConversionId)) {
            return false;
        }
        String nonce = buildAutoReportNonce(anchorConversionId, status);
        conversations.lock(roomId);
        Access lockedAccess = conversations.access(roomId, senderId);
        if (lockedAccess == null || lockedAccess.topic()) {
            return false;
        }
        if (conversations.sent(roomId, senderId, nonce) != null) {
            return true;
        }
        String body = buildAutoReportBody(status, label, rawSummary, safeErrorCode, rawPrUrl, botItem);
        long nextSeq = lockedAccess.lastSeq() + 1;
        boolean primaryVisible = primarySeq > lockedAccess.joinedSeq()
                && primarySeq <= lockedAccess.lastSeq()
                && !conversations.isMessageDeleted(roomId, primarySeq);
        MessageBranchInfo branchInfo = primaryVisible ? conversations.messageBranchInfo(roomId, primarySeq) : null;
        boolean primaryActive = primaryVisible && branchInfo != null && !branchInfo.recalled();
        boolean directOrSelf = lockedAccess.direct() || lockedAccess.selfChat();

        if (directOrSelf) {
            Long replySeq = primaryActive ? primarySeq : null;
            conversations.insert(roomId, nextSeq, senderId, nonce, body, replySeq, null, null);
            conversations.advance(roomId, nextSeq);
            if (events != null) {
                events.publishEvent(new IPhonePushService.Message(roomId, nextSeq));
                events.publishEvent(new ConversationMessageUpdatedEvent(
                        roomId, List.of(nextSeq), "created", System.currentTimeMillis()));
            }
        } else if (primaryActive) {
            long threadRootSeq = branchInfo.threadRootSeq() != null ? branchInfo.threadRootSeq() : primarySeq;
            conversations.insertInThread(roomId, nextSeq, senderId, nonce, body, primarySeq, null, null, threadRootSeq);
            conversations.advanceSeqOnly(roomId, nextSeq);
            if (events != null) {
                events.publishEvent(new ConversationThreadChangedEvent(
                        roomId, threadRootSeq, nextSeq, "created", System.nanoTime()));
            }
        } else {
            conversations.insert(roomId, nextSeq, senderId, nonce, body, null, null, null);
            conversations.advance(roomId, nextSeq);
            if (events != null) {
                events.publishEvent(new ConversationMessageUpdatedEvent(
                        roomId, List.of(nextSeq), "created", System.currentTimeMillis()));
            }
        }
        return true;
    }

    static String buildAutoReportNonce(String anchorConversionId, String status) {
        String raw = "orca_report_" + anchorConversionId + "_" + status;
        if (raw.length() <= 64) return raw;
        return raw.substring(0, 64);
    }

    static String buildAutoReportBody(
            String status,
            String label,
            String rawSummary,
            String safeErrorCode,
            String rawPrUrl,
            Integer botItem) {
        String prefix = switch (status) {
            case "done" -> "已完成";
            case "needs_you" -> "需要你拍板";
            case "failed" -> "执行失败";
            default -> "已更新";
        };
        String detail = ConversionTableOrcaStatusSink.sanitizeReportSummary(rawSummary);
        if (detail == null) {
            if ("failed".equals(status) && StringUtils.hasText(safeErrorCode)) {
                detail = safeErrorCode;
            } else if ("needs_you".equals(status)) {
                detail = "请在 Orca 确认下一步";
            } else if (StringUtils.hasText(label)) {
                detail = label + " 已处理完成";
            } else {
                detail = "Orca 任务已更新";
            }
        }
        StringBuilder sb = new StringBuilder();
        sb.append(prefix).append(" · ").append(detail);
        if (botItem != null && botItem > 0) {
            sb.append("（Item #").append(botItem).append("）");
        }
        String safePrUrl = ConversionTableOrcaStatusSink.sanitizePrUrl(rawPrUrl);
        if (safePrUrl != null) {
            sb.append("\n").append(safePrUrl);
        }
        return sb.toString();
    }

    /** 撤销本人创建的转存标识（不删除目标小记/任务本身）。 */
    @Transactional
    public void revoke(String actor, String roomId, long seq, String conversionId) {
        Access access = requireAccess(actor, roomId);
        if (seq <= access.joinedSeq() || seq > access.lastSeq()) throw new NotFoundException("消息不可见");
        Row existing = conversions.findById(roomId, seq, conversionId);
        if (existing == null) throw new NotFoundException("转存记录不存在");
        if (!Objects.equals(actor, existing.creatorId())) {
            throw new ForbiddenException("仅创建人可以撤销此转存记录");
        }
        if (!REVOKED_STATUS.equals(existing.status())) {
            conversions.revoke(existing.id());
            publish(roomId, List.of(seq), "delete", existing.kind());
        }
    }

    /** 取消聊天消息转待办/转小记时返回的待删目标定位。 */
    public record CancelTarget(String kind, String targetId) {}

    /**
     * 撤销本人创建的待办/小记转存标识，并返回待联动删除的目标定位。
     *
     * <p>严格校验 creatorId == actor，非本人记录直接抛出 ForbiddenException；
     * 若转存记录已因目标被手工删除而级联清除，或已处于 revoked 状态，则幂等返回 null。
     */
    @Transactional
    public CancelTarget revokeForCancel(String actor, String roomId, long seq, String conversionId) {
        Access access = requireAccess(actor, roomId);
        if (seq <= access.joinedSeq() || seq > access.lastSeq()) throw new NotFoundException("消息不可见");
        Row existing = conversions.findById(roomId, seq, conversionId);
        if (existing == null) return null;
        if (!Objects.equals(actor, existing.creatorId())) {
            throw new ForbiddenException("仅创建人可以取消此转存记录");
        }
        if (!"note".equals(existing.kind()) && !TASK_KINDS.contains(existing.kind())) {
            throw new BadRequestException("仅待办与小记转存支持连带取消目标");
        }
        if (REVOKED_STATUS.equals(existing.status())) {
            return null;
        }
        conversions.revoke(existing.id());
        publish(roomId, List.of(seq), "delete", existing.kind());
        return new CancelTarget(existing.kind(), existing.targetId());
    }

    /** 供内部异步执行器按 (kind, targetId) 推进 Orca 等状态机并广播受影响房间。 */
    @Transactional
    public void updateByTarget(String rawKind, String rawTargetId, String rawStatus, Map<String, Object> rawMeta) {
        String kind = normalizeKind(rawKind);
        if (!"orca".equals(kind)) throw new BadRequestException("仅 Orca 执行记录支持按目标更新状态");
        String targetId = normalizeTargetId(rawTargetId);
        String nextStatus = REVOKED_STATUS.equals(rawStatus)
                ? REVOKED_STATUS
                : normalizeOrcaStatus(rawStatus, false);
        List<RoomSeq> affected = conversions.findRoomSeqsByKindsAndTarget(List.of(kind), targetId);
        if (affected == null || affected.isEmpty()) return;
        Map<String, Object> effectiveMeta = rawMeta;
        if (rawMeta != null && !REVOKED_STATUS.equals(nextStatus)) {
            List<Long> affectedSeqs = affected.stream()
                    .map(RoomSeq::seq)
                    .filter(s -> s > 0)
                    .distinct()
                    .sorted()
                    .toList();
            if (!affectedSeqs.isEmpty()) {
                effectiveMeta = enrichOrcaBatchMeta(rawMeta, affectedSeqs);
            }
        }
        String metaJson = effectiveMeta == null ? null : encodeSanitizedMeta(effectiveMeta);
        conversions.updateStatusByTarget(kind, targetId, nextStatus, metaJson);
        publishByRoomSeqs(affected, REVOKED_STATUS.equals(nextStatus) ? "delete" : "upsert", kind);
    }

    /** 消息撤回时同事务清空该消息全部转存记录。 */
    @Transactional
    public void clearForMessage(String roomId, long seq) {
        int removed = conversions.deleteByMessage(roomId, seq);
        if (removed > 0) {
            publish(roomId, List.of(seq), "clear", null);
        }
    }

    /** 任务硬删除时级联清理所有关联的 todo/task 转存记录并广播。 */
    @Transactional
    public void removeTaskTarget(String taskId) {
        if (!StringUtils.hasText(taskId)) return;
        List<RoomSeq> affected = conversions.findRoomSeqsByKindsAndTarget(TASK_KINDS, taskId);
        if (affected == null || affected.isEmpty()) return;
        conversions.deleteByKindsAndTarget(TASK_KINDS, taskId);
        publishByRoomSeqs(affected, "delete", "task");
    }

    /** 任务状态、标题、负责人或所属项目变化时通知受影响会话失效并重算权限/类型。 */
    public void notifyTaskChanged(String taskId) {
        if (!StringUtils.hasText(taskId)) return;
        List<RoomSeq> affected = conversions.findRoomSeqsByKindsAndTarget(TASK_KINDS, taskId);
        if (affected == null || affected.isEmpty()) return;
        publishByRoomSeqs(affected, "upsert", "task");
    }

    /** 小记彻底清除时级联清理并广播。 */
    @Transactional
    public void removeNoteTarget(String docId) {
        if (!StringUtils.hasText(docId)) return;
        removeNoteTargets(List.of(docId));
    }

    /** 批量小记彻底清除（如回收站清空文件夹或知识库）。 */
    @Transactional
    public void removeNoteTargets(Collection<String> docIds) {
        if (docIds == null || docIds.isEmpty()) return;
        List<String> valid = docIds.stream().filter(StringUtils::hasText).distinct().toList();
        if (valid.isEmpty()) return;
        List<RoomSeq> affected = conversions.findRoomSeqsByKindsAndTargets(NOTE_KINDS, valid);
        if (affected == null || affected.isEmpty()) return;
        conversions.deleteByKindsAndTargets(NOTE_KINDS, valid);
        publishByRoomSeqs(affected, "delete", "note");
    }

    public List<String> docIdsByKb(String kbId) {
        List<String> ids = conversions.selectDocIdsByKb(kbId);
        return ids == null ? List.of() : ids;
    }

    public List<String> docIdsByFolder(String folderId) {
        List<String> ids = conversions.selectDocIdsByFolder(folderId);
        return ids == null ? List.of() : ids;
    }

    /** 小记移入回收站、从回收站恢复、改标题或迁移知识库时通知受影响会话刷新。 */
    public void notifyNoteChanged(String docId) {
        if (!StringUtils.hasText(docId)) return;
        List<RoomSeq> affected = conversions.findRoomSeqsByKindsAndTarget(NOTE_KINDS, docId);
        if (affected == null || affected.isEmpty()) return;
        publishByRoomSeqs(affected, "upsert", "note");
    }

    /** 批量小记权限或容器变更（如知识库权限切换）时通知受影响会话失效并重算可见性。 */
    public void notifyNotesChanged(Collection<String> docIds) {
        if (docIds == null || docIds.isEmpty()) return;
        List<String> valid = docIds.stream().filter(StringUtils::hasText).distinct().toList();
        if (valid.isEmpty()) return;
        List<RoomSeq> affected = conversions.findRoomSeqsByKindsAndTargets(NOTE_KINDS, valid);
        if (affected == null || affected.isEmpty()) return;
        publishByRoomSeqs(affected, "upsert", "note");
    }

    private Row findExistingForUpsert(String roomId, long seq, String canonicalKind, String targetId) {
        Row exact = conversions.findByUnique(roomId, seq, canonicalKind, targetId);
        if (exact != null) return exact;
        if (TASK_KINDS.contains(canonicalKind)) {
            String alt = "todo".equals(canonicalKind) ? "task" : "todo";
            Row legacy = conversions.findByUnique(roomId, seq, alt, targetId);
            if (legacy != null) return legacy;
        }
        return null;
    }

    private Access requireAccess(String memberId, String roomId) {
        if (!StringUtils.hasText(memberId)) throw new ForbiddenException("请先登录");
        Access access = conversations.access(roomId, memberId);
        if (access == null || access.topic()) throw new NotFoundException("会话不存在或已退出");
        return access;
    }

    private DocMeta findDoc(String id) {
        List<DocMeta> docs = conversions.selectDocMeta(List.of(id));
        return docs == null || docs.isEmpty() ? null : docs.get(0);
    }

    private TaskMeta findTask(String id) {
        List<TaskMeta> tasks = conversions.selectTaskMeta(List.of(id));
        return tasks == null || tasks.isEmpty() ? null : tasks.get(0);
    }

    private static List<Long> normalizeSeqs(List<Long> rawSeqs) {
        if (rawSeqs == null || rawSeqs.isEmpty()) return List.of();
        List<Long> unique = rawSeqs.stream().filter(s -> s != null && s > 0).distinct().sorted().toList();
        if (unique.size() > MAX_BATCH_SEQS) throw new BadRequestException("单次最多处理 " + MAX_BATCH_SEQS + " 条消息");
        return unique;
    }

    private static String normalizeKind(String rawKind) {
        String kind = rawKind == null ? "" : rawKind.trim().toLowerCase(Locale.ROOT);
        if ("material".equals(kind) || "agenda".equals(kind)) {
            throw new BadRequestException("该转存类型暂未开放登记");
        }
        if (!ALLOWED_KINDS.contains(kind)) {
            throw new BadRequestException("不支持的转存类型");
        }
        return kind;
    }

    private static String normalizeTargetId(String rawTargetId) {
        String targetId = rawTargetId == null ? "" : rawTargetId.trim();
        if (!SAFE_TARGET_ID.matcher(targetId).matches()) {
            throw new BadRequestException("转存目标标识无效");
        }
        return targetId;
    }

    private static String normalizeOrcaStatus(String rawStatus, boolean allowDefault) {
        if (rawStatus == null || rawStatus.isBlank()) {
            if (allowDefault) return "queued";
            throw new BadRequestException("状态不能为空");
        }
        String status = rawStatus.trim().toLowerCase(Locale.ROOT);
        if (!ORCA_STATUSES.contains(status)) {
            throw new BadRequestException("不支持的 Orca 执行状态");
        }
        return status;
    }

    private static String normalizeOrcaReceiptStatus(String rawStatus) {
        if (rawStatus == null || rawStatus.isBlank()) {
            throw new BadRequestException("回执状态不能为空");
        }
        String status = rawStatus.trim().toLowerCase(Locale.ROOT);
        if (!ORCA_RECEIPT_STATUSES.contains(status)) {
            throw new BadRequestException("不支持的 Orca 回执状态");
        }
        return status;
    }

    private static String normalizeOrcaReceiptSource(String rawSource) {
        if (rawSource == null || rawSource.isBlank()) {
            return null;
        }
        String source = rawSource.trim().toLowerCase(Locale.ROOT);
        if (!ORCA_RECEIPT_SOURCES.contains(source)) {
            throw new BadRequestException("不支持的 Orca 回执来源");
        }
        return source;
    }

    private static void rejectNonEmptyMeta(Map<String, Object> meta) {
        if (meta != null && !meta.isEmpty()) {
            throw new BadRequestException("仅 Orca 执行记录允许携带扩展状态字段");
        }
    }

    private static Map<String, Object> enrichOrcaBatchMeta(Map<String, Object> rawMeta, List<Long> normalizedSeqs) {
        Map<String, Object> enriched = new LinkedHashMap<>();
        if (rawMeta != null && !rawMeta.isEmpty()) {
            enriched.putAll(rawMeta);
        }
        if (normalizedSeqs != null && !normalizedSeqs.isEmpty()) {
            enriched.put("batchCount", normalizedSeqs.size());
            enriched.put("sourceSeqs", normalizedSeqs);
        }
        return enriched;
    }

    private static Map<String, Object> preserveOrcaBatchMeta(
            Map<String, Object> rawMeta, Map<String, Object> existingMeta) {
        Map<String, Object> merged = new LinkedHashMap<>();
        copyOrcaBatchMeta(existingMeta, merged);
        if (rawMeta != null && !rawMeta.isEmpty()) {
            merged.putAll(rawMeta);
        }
        return merged;
    }

    private static void copyOrcaBatchMeta(Map<String, Object> source, Map<String, Object> target) {
        if (source == null || source.isEmpty()) return;
        if (source.containsKey("batchCount")) target.put("batchCount", source.get("batchCount"));
        if (source.containsKey("sourceSeqs")) target.put("sourceSeqs", source.get("sourceSeqs"));
        if (source.containsKey("notifiedStates")) target.put("notifiedStates", source.get("notifiedStates"));
    }

    private String encodeSanitizedMeta(Map<String, Object> rawMeta) {
        if (rawMeta == null || rawMeta.isEmpty()) return null;
        Map<String, Object> sanitized = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : rawMeta.entrySet()) {
            String key = entry.getKey();
            if (key == null || !META_ALLOWED_KEYS.contains(key)) {
                throw new BadRequestException("转存元数据包含不允许的字段：" + key);
            }
            Object rawValue = entry.getValue();
            if (rawValue == null) continue;
            if ("batchCount".equals(key)) {
                if (!(rawValue instanceof Number num)) {
                    throw new BadRequestException("转存元数据批次数量格式无效");
                }
                int count = num.intValue();
                if (count < 1 || count > MAX_BATCH_SEQS) {
                    throw new BadRequestException("转存元数据批次数量超出范围");
                }
                sanitized.put("batchCount", count);
                continue;
            }
            if ("sourceSeqs".equals(key)) {
                if (!(rawValue instanceof Collection<?> col)) {
                    throw new BadRequestException("转存元数据来源消息序号格式无效");
                }
                List<Long> parsedSeqs = new ArrayList<>(col.size());
                for (Object item : col) {
                    if (!(item instanceof Number num)) {
                        throw new BadRequestException("转存元数据来源消息序号格式无效");
                    }
                    long seqVal = num.longValue();
                    if (seqVal > 0) parsedSeqs.add(seqVal);
                }
                List<Long> normalizedSeqs = parsedSeqs.stream().distinct().sorted().toList();
                if (normalizedSeqs.size() > MAX_BATCH_SEQS) {
                    throw new BadRequestException("转存元数据来源消息序号超出上限");
                }
                if (!normalizedSeqs.isEmpty()) {
                    sanitized.put("sourceSeqs", normalizedSeqs);
                }
                continue;
            }
            if ("notifiedStates".equals(key)) {
                if (!(rawValue instanceof Collection<?> col)) {
                    throw new BadRequestException("转存元数据通知状态格式无效");
                }
                LinkedHashSet<String> validStates = new LinkedHashSet<>();
                for (Object item : col) {
                    if (!(item instanceof String s)) {
                        throw new BadRequestException("转存元数据通知状态格式无效");
                    }
                    String trimmedState = s.trim().toLowerCase(Locale.ROOT);
                    if (ORCA_TERMINAL_REPORT_STATUSES.contains(trimmedState)) {
                        validStates.add(trimmedState);
                    }
                }
                if (!validStates.isEmpty()) {
                    sanitized.put("notifiedStates", new ArrayList<>(validStates));
                }
                continue;
            }
            if (!(rawValue instanceof String str)) {
                throw new BadRequestException("转存元数据字段仅支持文本：" + key);
            }
            String value = str.trim();
            if (value.isEmpty()) continue;
            if ("summary".equals(key)) {
                String cleanedSummary = ConversionTableOrcaStatusSink.sanitizeSummary(value);
                if (cleanedSummary != null) {
                    sanitized.put("summary", cleanedSummary);
                }
                continue;
            }
            if (FORBIDDEN_META_VALUE.matcher(value).find()) {
                throw new BadRequestException("转存元数据不得包含链接、本机路径或密钥信息");
            }
            if ("label".equals(key)) {
                sanitized.put("label", truncate(value, MAX_ORCA_LABEL_CHARS));
            } else if ("errorCode".equals(key)) {
                if (!SAFE_ERROR_CODE.matcher(value).matches()) {
                    throw new BadRequestException("错误代码格式无效");
                }
                sanitized.put("errorCode", value);
            } else if ("doneAt".equals(key)) {
                if (!SAFE_DONE_AT.matcher(value).matches()) {
                    throw new BadRequestException("完成时间格式无效");
                }
                sanitized.put("doneAt", value);
            }
        }
        if (sanitized.isEmpty()) return null;
        try {
            return json.writeValueAsString(sanitized);
        } catch (Exception ex) {
            throw new IllegalStateException("转存元数据序列化失败", ex);
        }
    }

    private Map<String, Object> safeParseMeta(String metaJson) {
        if (!StringUtils.hasText(metaJson)) return null;
        try {
            Map<String, Object> raw = json.readValue(metaJson, MAP_TYPE);
            if (raw == null || raw.isEmpty()) return null;
            Map<String, Object> filtered = new LinkedHashMap<>();
            for (String key : META_ALLOWED_KEYS) {
                Object val = raw.get(key);
                if (val == null) continue;
                if ("batchCount".equals(key)) {
                    if (val instanceof Number num) {
                        int count = num.intValue();
                        if (count >= 1 && count <= MAX_BATCH_SEQS) {
                            filtered.put("batchCount", count);
                        }
                    }
                    continue;
                }
                if ("sourceSeqs".equals(key)) {
                    if (val instanceof Collection<?> col) {
                        List<Long> seqs = new ArrayList<>(col.size());
                        for (Object item : col) {
                            if (item instanceof Number num && num.longValue() > 0) {
                                seqs.add(num.longValue());
                            }
                        }
                        List<Long> normalizedSeqs = seqs.stream().distinct().sorted().limit(MAX_BATCH_SEQS).toList();
                        if (!normalizedSeqs.isEmpty()) {
                            filtered.put("sourceSeqs", Collections.unmodifiableList(normalizedSeqs));
                        }
                    }
                    continue;
                }
                if ("notifiedStates".equals(key)) {
                    if (val instanceof Collection<?> col) {
                        LinkedHashSet<String> validStates = new LinkedHashSet<>();
                        for (Object item : col) {
                            if (item instanceof String s) {
                                String trimmedState = s.trim().toLowerCase(Locale.ROOT);
                                if (ORCA_TERMINAL_REPORT_STATUSES.contains(trimmedState)) {
                                    validStates.add(trimmedState);
                                }
                            }
                        }
                        if (!validStates.isEmpty()) {
                            filtered.put("notifiedStates", Collections.unmodifiableList(new ArrayList<>(validStates)));
                        }
                    }
                    continue;
                }
                if (!(val instanceof String str) || str.isBlank()) continue;
                String trimmed = str.trim();
                if ("summary".equals(key)) {
                    String cleaned = ConversionTableOrcaStatusSink.sanitizeSummary(trimmed);
                    if (cleaned != null) filtered.put("summary", cleaned);
                } else if ("doneAt".equals(key)) {
                    if (SAFE_DONE_AT.matcher(trimmed).matches()) filtered.put("doneAt", trimmed);
                } else if (!FORBIDDEN_META_VALUE.matcher(trimmed).find()) {
                    filtered.put(key, "label".equals(key) ? truncate(trimmed, MAX_ORCA_LABEL_CHARS) : trimmed);
                }
            }
            return filtered.isEmpty() ? null : Collections.unmodifiableMap(filtered);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String truncate(String text, int maxChars) {
        if (text == null) return null;
        String trimmed = text.trim();
        if (trimmed.isEmpty()) return "";
        int codePointCount = trimmed.codePointCount(0, trimmed.length());
        if (codePointCount <= maxChars) return trimmed;
        return trimmed.substring(0, trimmed.offsetByCodePoints(0, maxChars));
    }

    private void publish(String roomId, List<Long> seqs, String action, String kind) {
        if (events == null || roomId == null || seqs == null || seqs.isEmpty()) return;
        events.publishEvent(new ConversationConversionChangedEvent(
                roomId, List.copyOf(seqs), action, kind, System.currentTimeMillis()));
    }

    private void publishByRoomSeqs(List<RoomSeq> items, String action, String kind) {
        Map<String, List<Long>> byRoom = items.stream()
                .collect(Collectors.groupingBy(
                        RoomSeq::roomId,
                        LinkedHashMap::new,
                        Collectors.mapping(RoomSeq::seq, Collectors.toList())));
        for (Map.Entry<String, List<Long>> entry : byRoom.entrySet()) {
            publish(entry.getKey(), entry.getValue().stream().distinct().sorted().toList(), action, kind);
        }
    }
}
