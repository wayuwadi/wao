package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.MemoryDocumentEntity;
import cn.wayuwa.wao.domain.MemoryOutboxEntity;
import cn.wayuwa.wao.domain.MemoryRevisionEntity;
import cn.wayuwa.wao.domain.MemorySourceEntity;
import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.ProjectMemoryEntity;
import cn.wayuwa.wao.dto.MemoryDocumentDto;
import cn.wayuwa.wao.dto.MemoryRevisionDto;
import cn.wayuwa.wao.dto.MemorySourceDto;
import cn.wayuwa.wao.dto.SaveMemoryRequest;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.MemoryDocumentMapper;
import cn.wayuwa.wao.mapper.MemoryOutboxMapper;
import cn.wayuwa.wao.mapper.MemoryRevisionMapper;
import cn.wayuwa.wao.mapper.MemorySourceMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.ProjectMemoryMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/** 决策与项目工程记忆共用的版本化存储服务。 */
@Service
public class UnifiedMemoryService {
    public static final int MAX_SEARCH_RESULTS = 5;
    public static final int MAX_SEARCH_CHARS = 10_000;
    public static final int BATCH_CHUNK_SIZE = 500;
    public static final Set<String> SCOPES = Set.of("personal", "project");
    private static final Map<String, Set<String>> CATEGORIES = Map.of(
            "agent", Set.of("preference", "experience"),
            "personal", Set.of("decision"),
            "project", Set.of("decision", "convention", "pitfall", "verification", "operation", "context"));
    private static final Pattern WORD = Pattern.compile("[\\p{IsHan}]{2,}|[A-Za-z0-9_./-]{2,}");
    private static final Pattern SENSITIVE = Pattern.compile(
            "(?is)(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
                    + "|\\bBearer\\s+[A-Za-z0-9._~+/=-]{12,}"
                    + "|\\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\\b"
                    + "|\\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)\\s*[=:]\\s*[^\\s,;]{8,})");
    private static final TypeReference<List<String>> STRING_LIST = new TypeReference<>() { };

    private final MemoryDocumentMapper documents;
    private final MemoryRevisionMapper revisions;
    private final MemorySourceMapper sources;
    private final MemoryOutboxMapper outbox;
    private final MemberMapper members;
    private final ProjectMapper projects;
    private final ProjectMemoryMapper projectMemories;
    private final ProjectService projectService;
    private final ObjectMapper json;

    public UnifiedMemoryService(MemoryDocumentMapper documents, MemoryRevisionMapper revisions,
            MemorySourceMapper sources,
            MemoryOutboxMapper outbox,
            MemberMapper members, ProjectMapper projects,
            ProjectMemoryMapper projectMemories, ProjectService projectService, ObjectMapper json) {
        this.documents = documents;
        this.revisions = revisions;
        this.sources = sources;
        this.outbox = outbox;
        this.members = members;
        this.projects = projects;
        this.projectMemories = projectMemories;
        this.projectService = projectService;
        this.json = json;
    }

    /** 列出当前成员可访问的记忆，可选择正式、候选或已废止状态。 */
    public List<MemoryDocumentDto> list(String memberId, String scopeType, String scopeId,
            String query, String category, String state) {
        Scope scope = scope(memberId, scopeType, scopeId);
        validateOptionalCategory(scope.type(), category);
        String normalizedState = normalizeState(state);
        String needle = text(query).trim().toLowerCase(Locale.ROOT);
        List<MemoryDocumentEntity> rows = documents.selectList(documentDtoQuery()
                .eq(MemoryDocumentEntity::getScopeType, scope.type())
                .eq(MemoryDocumentEntity::getScopeId, scope.id())
                .eq(StringUtils.hasText(category), MemoryDocumentEntity::getCategory, category)
                .eq(StringUtils.hasText(normalizedState), MemoryDocumentEntity::getState, normalizedState)
                .orderByDesc(MemoryDocumentEntity::getUpdatedAt)
                .last("LIMIT 300"));
        if (rows.isEmpty()) return List.of();
        Map<String, MemoryRevisionEntity> revisionsByDocId = resolveDisplayRevisions(rows, normalizedState);
        List<DocumentRevisionPair> matched = new ArrayList<>();
        for (MemoryDocumentEntity row : rows) {
            MemoryRevisionEntity revision = revisionsByDocId.get(row.getId());
            if (revision == null) continue;
            if (StringUtils.hasText(needle)
                    && !(revision.getTitle() + "\n" + revision.getContentMd()).toLowerCase(Locale.ROOT).contains(needle)) {
                continue;
            }
            matched.add(new DocumentRevisionPair(row, revision));
        }
        if (matched.isEmpty()) return List.of();
        Map<String, List<MemorySourceDto>> sourcesByRevisionId = loadSourcesByRevisionIds(
                matched.stream().map(pair -> pair.revision().getId()).toList());
        List<MemoryDocumentDto> result = new ArrayList<>(matched.size());
        for (DocumentRevisionPair pair : matched) {
            result.add(dto(pair.document(), pair.revision(),
                    sourcesByRevisionId.getOrDefault(pair.revision().getId(), List.of())));
        }
        return result;
    }

    /** 读取一篇记忆；无权访问时按不存在处理。 */
    public MemoryDocumentDto get(String memberId, String memoryId, String revisionId) {
        MemoryDocumentEntity document = requireDocument(memoryId);
        scope(memberId, document.getScopeType(), document.getScopeId());
        MemoryRevisionEntity revision = StringUtils.hasText(revisionId)
                ? requireRevision(document.getId(), revisionId) : displayRevision(document, "");
        if (revision == null) throw new NotFoundException("记忆版本不存在");
        return dto(document, revision);
    }

    /** 按版本倒序返回完整历史。 */
    public List<MemoryRevisionDto> revisions(String memberId, String memoryId) {
        MemoryDocumentEntity document = requireDocument(memoryId);
        scope(memberId, document.getScopeType(), document.getScopeId());
        List<MemoryRevisionEntity> rows = revisions.selectList(revisionDtoQuery()
                .eq(MemoryRevisionEntity::getMemoryId, memoryId)
                .orderByDesc(MemoryRevisionEntity::getVersionNo));
        if (rows.isEmpty()) return List.of();
        Map<String, List<MemorySourceDto>> sourcesByRevisionId = loadSourcesByRevisionIds(
                rows.stream().map(MemoryRevisionEntity::getId).toList());
        return rows.stream()
                .map(row -> revisionDto(row, sourcesByRevisionId.getOrDefault(row.getId(), List.of())))
                .toList();
    }

    /** 新建决策立即发布，项目工程记忆形成待审核草稿。 */
    @Transactional
    public MemoryDocumentDto create(String memberId, SaveMemoryRequest request, String authorType) {
        Scope scope = scope(memberId, request.scopeType(), request.scopeId());
        Normalized input = normalize(scope.type(), request);
        LocalDateTime now = LocalDateTime.now();
        MemoryDocumentEntity document = new MemoryDocumentEntity();
        document.setId(newId("md"));
        document.setScopeType(scope.type());
        document.setScopeId(scope.id());
        document.setCategory(input.category());
        document.setState("personal".equals(scope.type()) ? "active" : "draft");
        document.setCreatedBy(memberId);
        document.setCreatedAt(now);
        document.setUpdatedAt(now);
        documents.insert(document);
        MemoryRevisionEntity revision = buildRevision(document, 1, null, input, memberId, authorType, now);
        if ("personal".equals(scope.type())) publishRevision(document, revision, memberId, now);
        else revisions.insert(revision);
        insertSources(revision, input.evidenceLinks(), now);
        event("memory.revision.created", document.getId(), revision.getId(), now);
        return dto(document, revision);
    }

    /** AI Run 的受控内部入口：项目候选只形成草稿，并绑定真实 Task/Run 来源。 */
    @Transactional
    public MemoryDocumentDto createProjectCandidate(String projectId, String category, String title,
            String content, List<String> evidenceLinks, String taskId, String runId) {
        ProjectEntity project = projects.selectOne(new LambdaQueryWrapper<ProjectEntity>()
                .select(ProjectEntity::getId)
                .eq(ProjectEntity::getId, projectId)
                .last("LIMIT 1"));
        if (project == null) throw new NotFoundException("项目不存在：" + projectId);
        SaveMemoryRequest request = new SaveMemoryRequest("project", projectId, category, title, content,
                "AI Run 完成后生成的待审核工程记忆", evidenceLinks, null, null);
        Normalized input = normalize("project", request);
        LocalDateTime now = LocalDateTime.now();
        MemoryDocumentEntity document = new MemoryDocumentEntity();
        document.setId(newId("md")); document.setScopeType("project"); document.setScopeId(projectId);
        document.setCategory(input.category()); document.setState("draft"); document.setCreatedBy("ai");
        document.setCreatedAt(now); document.setUpdatedAt(now); documents.insert(document);
        MemoryRevisionEntity revision = buildRevision(document, 1, null, input, "ai", "ai", now);
        revisions.insert(revision); insertSources(revision, input.evidenceLinks(), now);
        insertInternalSource(revision.getId(), "task", taskId, now);
        insertInternalSource(revision.getId(), "run", runId, now);
        event("memory.project.candidate.created", document.getId(), revision.getId(), now);
        return dto(document, revision);
    }

    /** 基于当前发布版本创建新修订；过期 baseRevisionId 会得到 409。 */
    @Transactional
    public MemoryDocumentDto revise(String memberId, String memoryId, SaveMemoryRequest request, String authorType) {
        MemoryDocumentEntity document = requireDocument(memoryId);
        scope(memberId, document.getScopeType(), document.getScopeId());
        if (!document.getScopeType().equals(normalizeScope(request.scopeType()))) {
            throw new BadRequestException("修订不能改变记忆范围");
        }
        String expected = document.getCurrentPublishedRevisionId();
        if (!java.util.Objects.equals(expected, emptyToNull(request.baseRevisionId()))) {
            throw new ConflictException("记忆已在其他设备更新，请比较最新版本后再保存");
        }
        Normalized input = normalize(document.getScopeType(), request);
        int next = nextVersion(memoryId);
        LocalDateTime now = LocalDateTime.now();
        MemoryRevisionEntity revision = buildRevision(document, next, expected, input, memberId, authorType, now);
        document.setCategory(input.category());
        document.setUpdatedAt(now);
        if ("personal".equals(document.getScopeType())) publishRevision(document, revision, memberId, now);
        else {
            revision.setState("draft");
            revisions.insert(revision);
            document.setState("draft");
            documents.updateById(document);
        }
        insertSources(revision, input.evidenceLinks(), now);
        event("memory.revision.created", document.getId(), revision.getId(), now);
        return dto(document, revision);
    }

    /** 将指定项目候选发布为当前正式版本。 */
    @Transactional
    public MemoryDocumentDto publishProjectCandidate(String memberId, String projectId, String revisionId) {
        MemoryRevisionEntity revision = revisions.selectById(revisionId);
        MemoryDocumentEntity document = revision == null ? null : documents.selectById(revision.getMemoryId());
        if (document == null || !"project".equals(document.getScopeType())
                || !projectId.equals(document.getScopeId())) throw new NotFoundException("项目候选不存在");
        return publishLoaded(memberId, document, revision);
    }

    /** 驳回指定项目的候选；项目范围由服务端核对。 */
    @Transactional
    public MemoryDocumentDto rejectProjectCandidate(String memberId, String projectId, String revisionId) {
        MemoryRevisionEntity revision = revisions.selectById(revisionId);
        MemoryDocumentEntity document = revision == null ? null : documents.selectById(revision.getMemoryId());
        if (document == null || !"project".equals(document.getScopeType())
                || !projectId.equals(document.getScopeId())) throw new NotFoundException("项目候选不存在");
        return rejectLoaded(memberId, document, revision);
    }

    /** 将候选发布为当前正式版本；只允许项目负责人或管理员。 */
    @Transactional
    public MemoryDocumentDto publish(String memberId, String revisionId) {
        MemoryRevisionEntity revision = revisions.selectById(revisionId);
        if (revision == null || !"draft".equals(revision.getState())) throw new NotFoundException("待发布版本不存在");
        MemoryDocumentEntity document = requireDocument(revision.getMemoryId());
        return publishLoaded(memberId, document, revision);
    }

    private MemoryDocumentDto publishLoaded(String memberId, MemoryDocumentEntity document,
            MemoryRevisionEntity revision) {
        if (revision == null || !"draft".equals(revision.getState())) throw new NotFoundException("待发布版本不存在");
        requirePublisher(memberId, document);
        if (!java.util.Objects.equals(document.getCurrentPublishedRevisionId(), revision.getBaseRevisionId())) {
            throw new ConflictException("候选基于的正式版本已经变化，请重新生成修订");
        }
        LocalDateTime now = LocalDateTime.now();
        markSuperseded(document.getCurrentPublishedRevisionId());
        revision.setState("published");
        revision.setPublishedBy(memberId);
        revision.setPublishedAt(now);
        revisions.updateById(revision);
        document.setCurrentPublishedRevisionId(revision.getId());
        document.setState("active");
        document.setUpdatedAt(now);
        updatePublishedPointer(document, revision.getBaseRevisionId());
        if ("project".equals(document.getScopeType())) syncPublishedProject(document, revision, memberId, now);
        event("memory.revision.published", document.getId(), revision.getId(), now);
        return dto(document, revision);
    }

    /** 驳回候选但保留审计记录。 */
    @Transactional
    public MemoryDocumentDto reject(String memberId, String revisionId) {
        MemoryRevisionEntity revision = revisions.selectById(revisionId);
        if (revision == null || !"draft".equals(revision.getState())) throw new NotFoundException("待审核版本不存在");
        MemoryDocumentEntity document = requireDocument(revision.getMemoryId());
        return rejectLoaded(memberId, document, revision);
    }

    private MemoryDocumentDto rejectLoaded(String memberId, MemoryDocumentEntity document,
            MemoryRevisionEntity revision) {
        if (revision == null || !"draft".equals(revision.getState())) throw new NotFoundException("待审核版本不存在");
        requirePublisher(memberId, document);
        revision.setState("rejected");
        revisions.updateById(revision);
        document.setState(StringUtils.hasText(document.getCurrentPublishedRevisionId()) ? "active" : "rejected");
        document.setUpdatedAt(LocalDateTime.now());
        documents.updateById(document);
        event("memory.revision.rejected", document.getId(), revision.getId(), LocalDateTime.now());
        return dto(document, revision);
    }

    /** 废止记忆；历史版本仍可追溯，但不再注入 AI。 */
    @Transactional
    public void archive(String memberId, String memoryId) {
        MemoryDocumentEntity document = requireDocument(memoryId);
        if ("personal".equals(document.getScopeType())) scope(memberId, "personal", document.getScopeId());
        else requirePublisher(memberId, document);
        LocalDateTime now = LocalDateTime.now();
        document.setState("archived");
        document.setArchivedAt(now);
        document.setUpdatedAt(now);
        documents.updateById(document);
        if ("project".equals(document.getScopeType())) projectMemories.deleteById(document.getId());
        event("memory.archived", document.getId(), document.getCurrentPublishedRevisionId(), now);
    }

    private void syncPublishedProject(MemoryDocumentEntity document, MemoryRevisionEntity revision,
            String publisher, LocalDateTime now) {
        ProjectMemoryEntity legacy = projectMemories.selectById(document.getId());
        boolean exists = legacy != null;
        if (!exists) {
            legacy = new ProjectMemoryEntity(); legacy.setId(document.getId()); legacy.setProjectId(document.getScopeId());
            legacy.setCreatedBy(publisher); legacy.setCreatedAt(now);
        }
        legacy.setCategory(document.getCategory()); legacy.setTitle(revision.getTitle());
        legacy.setContent(revision.getContentMd()); legacy.setContentFingerprint(revision.getContentFingerprint());
        legacy.setEvidenceLinksJson(revision.getEvidenceLinksJson()); legacy.setUpdatedAt(now);
        if (!exists) projectMemories.insert(legacy);
        else projectMemories.updateById(legacy);
    }

    /** 搜索当前范围的正式且未过期记忆，供 MCP 和 Runner 使用。 */
    public List<MemoryDocumentDto> searchPublished(String memberId, String scopeType, String scopeId, String query) {
        Scope scope = scope(memberId, scopeType, scopeId);
        Set<String> terms = terms(query);
        if (terms.isEmpty()) return List.of();
        LocalDateTime now = LocalDateTime.now();
        List<Scored> ranked = new ArrayList<>();
        List<MemoryDocumentEntity> candidates = documents.selectList(documentDtoQuery()
                .eq(MemoryDocumentEntity::getScopeType, scope.type())
                .eq(MemoryDocumentEntity::getScopeId, scope.id())
                .isNotNull(MemoryDocumentEntity::getCurrentPublishedRevisionId)
                .ne(MemoryDocumentEntity::getState, "archived")
                .orderByDesc(MemoryDocumentEntity::getUpdatedAt).last("LIMIT 10000"));
        if (candidates.isEmpty()) return List.of();
        Map<String, MemoryRevisionEntity> published = loadRevisionsByIds(candidates.stream()
                .map(MemoryDocumentEntity::getCurrentPublishedRevisionId).toList());
        for (MemoryDocumentEntity document : candidates) {
            MemoryRevisionEntity revision = published.get(document.getCurrentPublishedRevisionId());
            if (revision == null || revision.getExpiresAt() != null && !revision.getExpiresAt().isAfter(now)) continue;
            int score = score(revision, terms);
            if (score > 0) ranked.add(new Scored(document, revision, score));
        }
        if (ranked.isEmpty()) return List.of();
        ranked.sort(Comparator.comparingInt(Scored::score).reversed()
                .thenComparing(item -> item.document().getUpdatedAt(), Comparator.reverseOrder()));
        List<DocumentRevisionPair> selected = new ArrayList<>();
        int chars = 0;
        for (Scored item : ranked) {
            if (selected.size() >= MAX_SEARCH_RESULTS || chars >= MAX_SEARCH_CHARS) break;
            MemoryRevisionEntity revision = item.revision();
            int remaining = MAX_SEARCH_CHARS - chars - revision.getTitle().length();
            if (remaining <= 0) break;
            if (revision.getContentMd().length() > remaining) {
                MemoryRevisionEntity clipped = copy(revision);
                clipped.setContentMd(revision.getContentMd().substring(0, Math.max(0, remaining - 6)) + "…（已截断）");
                revision = clipped;
            }
            selected.add(new DocumentRevisionPair(item.document(), revision));
            chars += revision.getTitle().length() + revision.getContentMd().length();
        }
        if (selected.isEmpty()) return List.of();
        Map<String, List<MemorySourceDto>> sourcesByRevisionId = loadSourcesByRevisionIds(
                selected.stream().map(pair -> pair.revision().getId()).toList());
        List<MemoryDocumentDto> result = new ArrayList<>(selected.size());
        for (DocumentRevisionPair pair : selected) {
            result.add(dto(pair.document(), pair.revision(),
                    sourcesByRevisionId.getOrDefault(pair.revision().getId(), List.of())));
        }
        return result;
    }

    /** 验证一条 outbox 的聚合指针后标记完成；失败留给下一轮重试。 */
    @Transactional
    public void processOutbox(MemoryOutboxEntity row) {
        MemoryDocumentEntity document = documents.selectOne(new LambdaQueryWrapper<MemoryDocumentEntity>()
                .select(MemoryDocumentEntity::getId)
                .eq(MemoryDocumentEntity::getId, row.getAggregateId())
                .last("LIMIT 1"));
        row.setAttemptCount((row.getAttemptCount() == null ? 0 : row.getAttemptCount()) + 1);
        if (document == null) row.setLastError("记忆文档不存在");
        else { row.setProcessedAt(LocalDateTime.now()); row.setLastError(null); }
        outbox.updateById(row);
    }

    /** 返回等待派生处理的事件，限制批量避免多节点长期占用数据库。 */
    public List<MemoryOutboxEntity> pendingOutbox() {
        return outbox.selectList(new LambdaQueryWrapper<MemoryOutboxEntity>()
                .select(MemoryOutboxEntity::getId,
                        MemoryOutboxEntity::getEventType,
                        MemoryOutboxEntity::getAggregateId,
                        MemoryOutboxEntity::getRevisionId,
                        MemoryOutboxEntity::getCreatedAt,
                        MemoryOutboxEntity::getProcessedAt,
                        MemoryOutboxEntity::getAttemptCount,
                        MemoryOutboxEntity::getLastError)
                .isNull(MemoryOutboxEntity::getProcessedAt)
                .orderByAsc(MemoryOutboxEntity::getCreatedAt).last("LIMIT 100"));
    }

    /** 每日核对正式版本指针；发现损坏时保留事件错误供管理员定位，不伪造修复正文。 */
    public int verifyPublishedPointers() {
        List<MemoryDocumentEntity> publishedDocs = documents.selectList(new LambdaQueryWrapper<MemoryDocumentEntity>()
                .select(MemoryDocumentEntity::getId, MemoryDocumentEntity::getCurrentPublishedRevisionId)
                .isNotNull(MemoryDocumentEntity::getCurrentPublishedRevisionId));
        if (publishedDocs.isEmpty()) return 0;
        Map<String, String> revisionMemoryIds = loadRevisionMemoryIds(publishedDocs.stream()
                .map(MemoryDocumentEntity::getCurrentPublishedRevisionId).toList());
        int invalid = 0;
        for (MemoryDocumentEntity document : publishedDocs) {
            String revisionId = document.getCurrentPublishedRevisionId();
            String memoryId = StringUtils.hasText(revisionId) ? revisionMemoryIds.get(revisionId) : null;
            if (memoryId == null || !document.getId().equals(memoryId)) invalid++;
        }
        return invalid;
    }

    public Set<String> categories(String scopeType) {
        String scope = normalizeScope(scopeType);
        return CATEGORIES.get(scope);
    }

    /** 按来源 Run 返回 AI 生成的项目候选或其后续发布版本，供运行详情追溯。 */
    public Map<String, List<MemoryDocumentDto>> projectMemoriesByRuns(List<String> runIds) {
        List<String> normalizedRunIds = distinctNonBlank(runIds);
        if (normalizedRunIds.isEmpty()) return Map.of();
        List<MemorySourceEntity> runSources = selectInChunks(normalizedRunIds, chunk -> sources.selectList(
                new LambdaQueryWrapper<MemorySourceEntity>()
                        .select(MemorySourceEntity::getSourceId,
                                MemorySourceEntity::getRevisionId,
                                MemorySourceEntity::getCreatedAt)
                        .eq(MemorySourceEntity::getSourceType, "run")
                        .in(MemorySourceEntity::getSourceId, chunk)
                        .orderByAsc(MemorySourceEntity::getCreatedAt)));
        if (runSources.isEmpty()) return Map.of();
        if (normalizedRunIds.size() > BATCH_CHUNK_SIZE && runSources.size() > 1) {
            runSources.sort(Comparator.comparing(
                    MemorySourceEntity::getCreatedAt, Comparator.nullsLast(Comparator.naturalOrder())));
        }
        Map<String, MemoryRevisionEntity> byRevision = loadRevisionsByIds(runSources.stream()
                .map(MemorySourceEntity::getRevisionId).toList());
        if (byRevision.isEmpty()) return Map.of();
        Map<String, MemoryDocumentEntity> byDocument = loadProjectDocumentsByIds(byRevision.values().stream()
                .map(MemoryRevisionEntity::getMemoryId).toList());
        if (byDocument.isEmpty()) return Map.of();
        List<MemorySourceEntity> matchedSources = new ArrayList<>();
        for (MemorySourceEntity source : runSources) {
            MemoryRevisionEntity revision = byRevision.get(source.getRevisionId());
            if (revision != null && byDocument.containsKey(revision.getMemoryId())) {
                matchedSources.add(source);
            }
        }
        if (matchedSources.isEmpty()) return Map.of();
        Map<String, List<MemorySourceDto>> sourcesByRevisionId = loadSourcesByRevisionIds(
                matchedSources.stream().map(MemorySourceEntity::getRevisionId).toList());
        Map<String, List<MemoryDocumentDto>> result = new LinkedHashMap<>();
        for (MemorySourceEntity source : matchedSources) {
            MemoryRevisionEntity revision = byRevision.get(source.getRevisionId());
            MemoryDocumentEntity document = byDocument.get(revision.getMemoryId());
            result.computeIfAbsent(source.getSourceId(), ignored -> new ArrayList<>())
                    .add(dto(document, revision,
                            sourcesByRevisionId.getOrDefault(revision.getId(), List.of())));
        }
        return result;
    }

    /** Internal entry for private Agent memories. The caller owns and locks the document. */
    String appendAgentRevision(MemoryDocumentEntity document, SaveMemoryRequest request, String source, boolean confirmed) {
        Normalized input = normalize("agent", request);
        rejectSensitive(input.changeSummary());
        LocalDateTime now = LocalDateTime.now();
        MemoryRevisionEntity revision = buildRevision(document, nextVersion(document.getId()),
                document.getCurrentPublishedRevisionId(), input, document.getScopeId(), source, now);
        if (confirmed) publishRevision(document, revision, document.getScopeId(), now);
        else revisions.insert(revision);
        return revision.getId();
    }

    private void publishRevision(MemoryDocumentEntity document, MemoryRevisionEntity revision,
            String publisher, LocalDateTime now) {
        markSuperseded(document.getCurrentPublishedRevisionId());
        revision.setState("published"); revision.setPublishedBy(publisher); revision.setPublishedAt(now);
        revisions.insert(revision);
        document.setCurrentPublishedRevisionId(revision.getId()); document.setState("active");
        document.setUpdatedAt(now); updatePublishedPointer(document, revision.getBaseRevisionId());
    }

    private void markSuperseded(String revisionId) {
        if (!StringUtils.hasText(revisionId)) return;
        revisions.update(null, new LambdaUpdateWrapper<MemoryRevisionEntity>()
                .eq(MemoryRevisionEntity::getId, revisionId)
                .set(MemoryRevisionEntity::getState, "superseded"));
    }

    /** 数据库条件更新使两台设备同时基于同一正式版本提交时只有一个能前进指针。 */
    private void updatePublishedPointer(MemoryDocumentEntity document, String expectedRevisionId) {
        LambdaUpdateWrapper<MemoryDocumentEntity> condition = new LambdaUpdateWrapper<MemoryDocumentEntity>()
                .eq(MemoryDocumentEntity::getId, document.getId());
        if (StringUtils.hasText(expectedRevisionId)) {
            condition.eq(MemoryDocumentEntity::getCurrentPublishedRevisionId, expectedRevisionId);
        } else {
            condition.isNull(MemoryDocumentEntity::getCurrentPublishedRevisionId);
        }
        if (documents.update(document, condition) != 1) {
            throw new ConflictException("记忆已在其他设备更新，请比较最新版本后再保存");
        }
    }

    private MemoryRevisionEntity buildRevision(MemoryDocumentEntity document, int version,
            String baseRevisionId, Normalized input, String memberId, String authorType, LocalDateTime now) {
        MemoryRevisionEntity revision = new MemoryRevisionEntity();
        revision.setId(newId("mr")); revision.setMemoryId(document.getId()); revision.setVersionNo(version);
        revision.setState("draft"); revision.setTitle(input.title()); revision.setContentMd(input.content());
        revision.setChangeSummary(input.changeSummary()); revision.setContentFingerprint(contentFingerprint(input.content()));
        revision.setBaseRevisionId(baseRevisionId); revision.setEvidenceLinksJson(writeLinks(input.evidenceLinks()));
        revision.setAuthorType("ai".equals(authorType) ? "ai" : "human"); revision.setCreatedBy(memberId);
        revision.setCreatedAt(now); revision.setExpiresAt(input.expiresAt());
        return revision;
    }

    private void insertSources(MemoryRevisionEntity revision, List<String> links, LocalDateTime now) {
        for (String link : links) {
            MemorySourceEntity source = new MemorySourceEntity();
            source.setId(newId("ms")); source.setRevisionId(revision.getId()); source.setSourceType(sourceType(link));
            source.setSourceUrl(link); source.setExcerptHash(null); source.setCreatedAt(now); sources.insert(source);
        }
    }

    private void insertInternalSource(String revisionId, String type, String sourceId, LocalDateTime now) {
        if (!StringUtils.hasText(sourceId)) return;
        MemorySourceEntity source = new MemorySourceEntity(); source.setId(newId("ms"));
        source.setRevisionId(revisionId); source.setSourceType(type); source.setSourceId(sourceId);
        source.setCreatedAt(now); sources.insert(source);
    }

    private void event(String type, String memoryId, String revisionId, LocalDateTime now) {
        MemoryOutboxEntity row = new MemoryOutboxEntity();
        row.setId(newId("mo")); row.setEventType(type); row.setAggregateId(memoryId); row.setRevisionId(revisionId);
        row.setCreatedAt(now); row.setAttemptCount(0); outbox.insert(row);
    }

    private Scope scope(String memberId, String requestedType, String requestedId) {
        if (!StringUtils.hasText(memberId)) throw new NotFoundException("记忆范围不存在");
        String type = normalizeScope(requestedType);
        if ("personal".equals(type)) {
            if (StringUtils.hasText(requestedId) && !memberId.equals(requestedId)) throw new NotFoundException("记忆范围不存在");
            return new Scope(type, memberId);
        }
        if (!StringUtils.hasText(requestedId)) throw new BadRequestException("项目记忆必须指定项目");
        projectService.requireAccess(requestedId, memberId);
        return new Scope(type, requestedId);
    }

    private void requirePublisher(String memberId, MemoryDocumentEntity document) {
        scope(memberId, document.getScopeType(), document.getScopeId());
        MemberEntity member = members.selectOne(new LambdaQueryWrapper<MemberEntity>()
                .select(MemberEntity::getId, MemberEntity::getRole)
                .eq(MemberEntity::getId, memberId)
                .last("LIMIT 1"));
        boolean admin = member != null && ("管理员".equals(member.getRole()) || "超级管理员".equals(member.getRole()));
        if ("project".equals(document.getScopeType())) {
            if (admin) return;
            ProjectEntity project = projects.selectOne(new LambdaQueryWrapper<ProjectEntity>()
                    .select(ProjectEntity::getId, ProjectEntity::getOwnerId)
                    .eq(ProjectEntity::getId, document.getScopeId())
                    .last("LIMIT 1"));
            if (project != null && memberId.equals(project.getOwnerId())) return;
        }
        throw new NotFoundException("待审核记忆不存在");
    }

    private MemoryDocumentEntity requireDocument(String id) {
        MemoryDocumentEntity document = documents.selectById(id);
        if (document == null) throw new NotFoundException("记忆不存在");
        return document;
    }

    private MemoryRevisionEntity requireRevision(String memoryId, String revisionId) {
        MemoryRevisionEntity revision = revisions.selectById(revisionId);
        if (revision == null || !memoryId.equals(revision.getMemoryId())) throw new NotFoundException("记忆版本不存在");
        return revision;
    }

    private MemoryRevisionEntity displayRevision(MemoryDocumentEntity document, String state) {
        if ("draft".equals(state) || "rejected".equals(state)) {
            return revisions.selectList(revisionDtoQuery()
                            .eq(MemoryRevisionEntity::getMemoryId, document.getId())
                            .eq(MemoryRevisionEntity::getState, state)
                            .orderByDesc(MemoryRevisionEntity::getVersionNo).last("LIMIT 1"))
                    .stream().findFirst().orElse(null);
        }
        if (StringUtils.hasText(document.getCurrentPublishedRevisionId())) {
            return revisions.selectById(document.getCurrentPublishedRevisionId());
        }
        return revisions.selectList(revisionDtoQuery()
                        .eq(MemoryRevisionEntity::getMemoryId, document.getId())
                        .orderByDesc(MemoryRevisionEntity::getVersionNo).last("LIMIT 1"))
                .stream().findFirst().orElse(null);
    }

    private Map<String, MemoryRevisionEntity> resolveDisplayRevisions(
            List<MemoryDocumentEntity> rows, String state) {
        if ("draft".equals(state) || "rejected".equals(state)) {
            return loadLatestRevisionsByMemoryIds(
                    rows.stream().map(MemoryDocumentEntity::getId).toList(), state);
        }
        List<String> publishedRevisionIds = new ArrayList<>();
        List<String> fallbackMemoryIds = new ArrayList<>();
        for (MemoryDocumentEntity row : rows) {
            if (StringUtils.hasText(row.getCurrentPublishedRevisionId())) {
                publishedRevisionIds.add(row.getCurrentPublishedRevisionId());
            } else {
                fallbackMemoryIds.add(row.getId());
            }
        }
        Map<String, MemoryRevisionEntity> publishedByRevId = loadRevisionsByIds(publishedRevisionIds);
        Map<String, MemoryRevisionEntity> fallbackByDocId = loadLatestRevisionsByMemoryIds(fallbackMemoryIds, null);
        Map<String, MemoryRevisionEntity> resolved = new LinkedHashMap<>(rows.size());
        for (MemoryDocumentEntity row : rows) {
            MemoryRevisionEntity rev = StringUtils.hasText(row.getCurrentPublishedRevisionId())
                    ? publishedByRevId.get(row.getCurrentPublishedRevisionId())
                    : fallbackByDocId.get(row.getId());
            if (rev != null) resolved.put(row.getId(), rev);
        }
        return resolved;
    }

    private int nextVersion(String memoryId) {
        return revisions.selectList(new LambdaQueryWrapper<MemoryRevisionEntity>()
                        .select(MemoryRevisionEntity::getVersionNo)
                        .eq(MemoryRevisionEntity::getMemoryId, memoryId)
                        .orderByDesc(MemoryRevisionEntity::getVersionNo).last("LIMIT 1"))
                .stream().findFirst().map(row -> row.getVersionNo() + 1).orElse(1);
    }

    private MemoryDocumentDto dto(MemoryDocumentEntity document, MemoryRevisionEntity revision) {
        return dto(document, revision, loadSourcesForRevision(revision.getId()));
    }

    private MemoryDocumentDto dto(MemoryDocumentEntity document, MemoryRevisionEntity revision,
            List<MemorySourceDto> sourceDtos) {
        return new MemoryDocumentDto(document.getId(), document.getScopeType(), document.getScopeId(),
                document.getCategory(), document.getState(), document.getCurrentPublishedRevisionId(),
                revisionDto(revision, sourceDtos), document.getCreatedBy(), document.getCreatedAt(),
                document.getUpdatedAt(), document.getArchivedAt());
    }

    private MemoryRevisionDto revisionDto(MemoryRevisionEntity revision, List<MemorySourceDto> sourceDtos) {
        return new MemoryRevisionDto(revision.getId(), revision.getVersionNo(), revision.getState(),
                revision.getTitle(), revision.getContentMd(), revision.getChangeSummary(), revision.getBaseRevisionId(),
                revision.getAuthorType(), revision.getCreatedBy(), revision.getCreatedAt(), revision.getPublishedBy(),
                revision.getPublishedAt(), revision.getExpiresAt(), sourceDtos);
    }

    private List<MemorySourceDto> loadSourcesForRevision(String revisionId) {
        if (!StringUtils.hasText(revisionId)) return List.of();
        return sources.selectList(new LambdaQueryWrapper<MemorySourceEntity>()
                        .select(MemorySourceEntity::getSourceType,
                                MemorySourceEntity::getSourceId,
                                MemorySourceEntity::getSourceUrl,
                                MemorySourceEntity::getExcerptHash)
                        .eq(MemorySourceEntity::getRevisionId, revisionId)
                        .orderByAsc(MemorySourceEntity::getCreatedAt))
                .stream().map(row -> new MemorySourceDto(row.getSourceType(), row.getSourceId(),
                        row.getSourceUrl(), row.getExcerptHash())).toList();
    }

    private Map<String, MemoryRevisionEntity> loadRevisionsByIds(Collection<String> revisionIds) {
        List<MemoryRevisionEntity> rows = selectInChunks(revisionIds, chunk -> revisions.selectList(
                revisionDtoQuery().in(MemoryRevisionEntity::getId, chunk)));
        if (rows.isEmpty()) return Map.of();
        Map<String, MemoryRevisionEntity> byId = new LinkedHashMap<>(rows.size());
        for (MemoryRevisionEntity row : rows) {
            if (row != null && StringUtils.hasText(row.getId())) byId.putIfAbsent(row.getId(), row);
        }
        return byId;
    }

    private Map<String, String> loadRevisionMemoryIds(Collection<String> revisionIds) {
        List<MemoryRevisionEntity> rows = selectInChunks(revisionIds, chunk -> revisions.selectList(
                new LambdaQueryWrapper<MemoryRevisionEntity>()
                        .select(MemoryRevisionEntity::getId, MemoryRevisionEntity::getMemoryId)
                        .in(MemoryRevisionEntity::getId, chunk)));
        if (rows.isEmpty()) return Map.of();
        Map<String, String> byId = new LinkedHashMap<>(rows.size());
        for (MemoryRevisionEntity row : rows) {
            if (row != null && StringUtils.hasText(row.getId())) byId.putIfAbsent(row.getId(), row.getMemoryId());
        }
        return byId;
    }

    private Map<String, MemoryRevisionEntity> loadLatestRevisionsByMemoryIds(
            Collection<String> memoryIds, String stateFilter) {
        List<MemoryRevisionEntity> rows = selectInChunks(memoryIds, chunk -> revisions.selectList(
                revisionDtoQuery()
                        .in(MemoryRevisionEntity::getMemoryId, chunk)
                        .eq(StringUtils.hasText(stateFilter), MemoryRevisionEntity::getState, stateFilter)
                        .orderByDesc(MemoryRevisionEntity::getVersionNo)));
        if (rows.isEmpty()) return Map.of();
        Map<String, MemoryRevisionEntity> latest = new LinkedHashMap<>();
        for (MemoryRevisionEntity row : rows) {
            if (row == null || !StringUtils.hasText(row.getMemoryId())) continue;
            latest.merge(row.getMemoryId(), row, (existing, candidate) -> {
                int existingVer = existing.getVersionNo() == null ? Integer.MIN_VALUE : existing.getVersionNo();
                int candidateVer = candidate.getVersionNo() == null ? Integer.MIN_VALUE : candidate.getVersionNo();
                return candidateVer > existingVer ? candidate : existing;
            });
        }
        return latest;
    }

    private Map<String, MemoryDocumentEntity> loadProjectDocumentsByIds(Collection<String> documentIds) {
        List<MemoryDocumentEntity> rows = selectInChunks(documentIds, chunk -> documents.selectList(
                documentDtoQuery()
                        .in(MemoryDocumentEntity::getId, chunk)
                        .eq(MemoryDocumentEntity::getScopeType, "project")));
        if (rows.isEmpty()) return Map.of();
        Map<String, MemoryDocumentEntity> byId = new LinkedHashMap<>(rows.size());
        for (MemoryDocumentEntity row : rows) {
            if (row != null && StringUtils.hasText(row.getId()) && "project".equals(row.getScopeType())) {
                byId.putIfAbsent(row.getId(), row);
            }
        }
        return byId;
    }

    private Map<String, List<MemorySourceDto>> loadSourcesByRevisionIds(Collection<String> revisionIds) {
        List<MemorySourceEntity> rows = selectInChunks(revisionIds, chunk -> sources.selectList(
                sourceDtoQuery()
                        .in(MemorySourceEntity::getRevisionId, chunk)
                        .orderByAsc(MemorySourceEntity::getCreatedAt)));
        if (rows.isEmpty()) return Map.of();
        Map<String, List<MemorySourceDto>> byRevision = new LinkedHashMap<>();
        for (MemorySourceEntity row : rows) {
            if (row == null || !StringUtils.hasText(row.getRevisionId())) continue;
            byRevision.computeIfAbsent(row.getRevisionId(), ignored -> new ArrayList<>())
                    .add(new MemorySourceDto(row.getSourceType(), row.getSourceId(),
                            row.getSourceUrl(), row.getExcerptHash()));
        }
        return byRevision;
    }

    private static LambdaQueryWrapper<MemoryDocumentEntity> documentDtoQuery() {
        return new LambdaQueryWrapper<MemoryDocumentEntity>().select(
                MemoryDocumentEntity::getId,
                MemoryDocumentEntity::getScopeType,
                MemoryDocumentEntity::getScopeId,
                MemoryDocumentEntity::getCategory,
                MemoryDocumentEntity::getState,
                MemoryDocumentEntity::getCurrentPublishedRevisionId,
                MemoryDocumentEntity::getCreatedBy,
                MemoryDocumentEntity::getCreatedAt,
                MemoryDocumentEntity::getUpdatedAt,
                MemoryDocumentEntity::getArchivedAt);
    }

    private static LambdaQueryWrapper<MemoryRevisionEntity> revisionDtoQuery() {
        return new LambdaQueryWrapper<MemoryRevisionEntity>().select(
                MemoryRevisionEntity::getId,
                MemoryRevisionEntity::getMemoryId,
                MemoryRevisionEntity::getVersionNo,
                MemoryRevisionEntity::getState,
                MemoryRevisionEntity::getTitle,
                MemoryRevisionEntity::getContentMd,
                MemoryRevisionEntity::getChangeSummary,
                MemoryRevisionEntity::getBaseRevisionId,
                MemoryRevisionEntity::getAuthorType,
                MemoryRevisionEntity::getCreatedBy,
                MemoryRevisionEntity::getCreatedAt,
                MemoryRevisionEntity::getPublishedBy,
                MemoryRevisionEntity::getPublishedAt,
                MemoryRevisionEntity::getExpiresAt);
    }

    private static LambdaQueryWrapper<MemorySourceEntity> sourceDtoQuery() {
        return new LambdaQueryWrapper<MemorySourceEntity>().select(
                MemorySourceEntity::getRevisionId,
                MemorySourceEntity::getSourceType,
                MemorySourceEntity::getSourceId,
                MemorySourceEntity::getSourceUrl,
                MemorySourceEntity::getExcerptHash);
    }

    private static List<String> distinctNonBlank(Collection<String> ids) {
        if (ids == null || ids.isEmpty()) return List.of();
        LinkedHashSet<String> unique = new LinkedHashSet<>();
        for (String id : ids) {
            if (StringUtils.hasText(id)) unique.add(id);
        }
        return unique.isEmpty() ? List.of() : new ArrayList<>(unique);
    }

    private static <T> List<T> selectInChunks(Collection<String> rawIds, Function<List<String>, List<T>> fetcher) {
        List<String> ids = distinctNonBlank(rawIds);
        if (ids.isEmpty()) return List.of();
        if (ids.size() <= BATCH_CHUNK_SIZE) {
            List<T> rows = fetcher.apply(ids);
            return rows == null ? List.of() : rows;
        }
        List<T> merged = new ArrayList<>();
        for (int start = 0; start < ids.size(); start += BATCH_CHUNK_SIZE) {
            List<String> chunk = ids.subList(start, Math.min(start + BATCH_CHUNK_SIZE, ids.size()));
            List<T> rows = fetcher.apply(chunk);
            if (rows != null && !rows.isEmpty()) merged.addAll(rows);
        }
        return merged;
    }

    private Normalized normalize(String scopeType, SaveMemoryRequest request) {
        String category = text(request.category()).trim().toLowerCase(Locale.ROOT);
        validateCategory(scopeType, category);
        String title = text(request.title()).trim();
        String content = text(request.content()).trim();
        if (title.isEmpty() || title.length() > 200) throw new BadRequestException("记忆标题不能为空且不能超过 200 字");
        if (content.isEmpty() || content.length() > 20_000) throw new BadRequestException("记忆正文不能为空且不能超过 20000 字");
        String summary = text(request.changeSummary()).trim();
        if (summary.length() > 1000) throw new BadRequestException("变更说明不能超过 1000 字");
        List<String> links = normalizeLinks(request.evidenceLinks());
        rejectSensitive(title + "\n" + content + "\n" + String.join("\n", links));
        return new Normalized(category, title, content, summary, links, request.expiresAt());
    }

    private static List<String> normalizeLinks(List<String> links) {
        if (links == null) return List.of();
        List<String> result = links.stream().map(UnifiedMemoryService::text).map(String::trim)
                .filter(StringUtils::hasText).distinct().limit(10).toList();
        if (result.stream().anyMatch(link -> link.length() > 1024 || link.startsWith("//")
                || !(link.startsWith("https://") || link.startsWith("http://") || link.startsWith("/")))) {
            throw new BadRequestException("证据链接必须是 HTTP(S) 或站内绝对路径");
        }
        return result;
    }

    private static String normalizeScope(String scope) {
        String value = text(scope).trim().toLowerCase(Locale.ROOT);
        if (!SCOPES.contains(value)) throw new BadRequestException("不支持的记忆范围：" + value);
        return value;
    }

    private static String normalizeState(String state) {
        String value = text(state).trim().toLowerCase(Locale.ROOT);
        if (!value.isEmpty() && !Set.of("active", "draft", "rejected", "archived").contains(value)) {
            throw new BadRequestException("不支持的记忆状态：" + value);
        }
        return value;
    }

    private static void validateCategory(String scope, String category) {
        if (!CATEGORIES.getOrDefault(scope, Set.of()).contains(category)) {
            throw new BadRequestException("不支持的" + scope + "记忆分类：" + category);
        }
    }

    private static void validateOptionalCategory(String scope, String category) {
        if (StringUtils.hasText(category)) validateCategory(scope, category.trim().toLowerCase(Locale.ROOT));
    }

    private static void rejectSensitive(String value) {
        if (SENSITIVE.matcher(value).find()) throw new BadRequestException("记忆疑似包含凭据或私钥，已拒绝保存");
    }

    private static Set<String> terms(String value) {
        Set<String> result = new LinkedHashSet<>();
        Matcher matcher = WORD.matcher(text(value).toLowerCase(Locale.ROOT));
        while (matcher.find()) {
            String word = matcher.group();
            if (word.codePoints().allMatch(cp -> Character.UnicodeScript.of(cp) == Character.UnicodeScript.HAN)) {
                int[] points = word.codePoints().toArray();
                for (int index = 0; index + 1 < points.length; index++) result.add(new String(points, index, 2));
            } else result.add(word);
        }
        return result;
    }

    private static int score(MemoryRevisionEntity revision, Set<String> terms) {
        String title = revision.getTitle().toLowerCase(Locale.ROOT);
        String content = revision.getContentMd().toLowerCase(Locale.ROOT);
        int score = 0;
        for (String term : terms) { if (title.contains(term)) score += 4; if (content.contains(term)) score += 1; }
        return score;
    }

    private static String sourceType(String link) {
        if (link.contains("/tasks/")) return "task";
        if (link.contains("/ai/runs/") || link.contains("/runs/")) return "run";
        if (link.contains("/docs/")) return "doc";
        return "url";
    }

    private String writeLinks(List<String> links) {
        try { return json.writeValueAsString(links); }
        catch (JsonProcessingException impossible) { throw new IllegalStateException(impossible); }
    }

    public static String contentFingerprint(String value) {
        return sha256(text(value).toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").trim());
    }

    static String sha256(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }

    private static MemoryRevisionEntity copy(MemoryRevisionEntity source) {
        MemoryRevisionEntity target = new MemoryRevisionEntity();
        target.setId(source.getId()); target.setMemoryId(source.getMemoryId()); target.setVersionNo(source.getVersionNo());
        target.setState(source.getState()); target.setTitle(source.getTitle()); target.setContentMd(source.getContentMd());
        target.setChangeSummary(source.getChangeSummary()); target.setBaseRevisionId(source.getBaseRevisionId());
        target.setAuthorType(source.getAuthorType()); target.setCreatedBy(source.getCreatedBy());
        target.setCreatedAt(source.getCreatedAt()); target.setPublishedBy(source.getPublishedBy());
        target.setPublishedAt(source.getPublishedAt()); target.setExpiresAt(source.getExpiresAt());
        return target;
    }

    /** 保持统一模型 id 可直接映射到仍为 VARCHAR(32) 的旧兼容表。 */
    private static String newId(String prefix) {
        String random = UUID.randomUUID().toString().replace("-", "");
        return prefix + random.substring(0, 32 - prefix.length());
    }
    private static String text(String value) { return value == null ? "" : value; }
    private static String emptyToNull(String value) { return StringUtils.hasText(value) ? value : null; }
    private record Scope(String type, String id) { }
    private record Normalized(String category, String title, String content, String changeSummary,
                              List<String> evidenceLinks, LocalDateTime expiresAt) { }
    private record Scored(MemoryDocumentEntity document, MemoryRevisionEntity revision, int score) { }
    private record DocumentRevisionPair(MemoryDocumentEntity document, MemoryRevisionEntity revision) { }
}
