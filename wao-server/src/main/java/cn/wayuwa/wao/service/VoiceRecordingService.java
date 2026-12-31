package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.KbFolderEntity;
import cn.wayuwa.wao.domain.VoiceRecordingEntity;
import cn.wayuwa.wao.domain.VoiceRecordingFolderEntity;
import cn.wayuwa.wao.dto.CreateDocRequest;
import cn.wayuwa.wao.dto.CreateTaskRequest;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.RichDocContentDto;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.AnalyzeVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.AnalyzeVoiceRecordingResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ArchiveVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ArchiveVoiceRecordingResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ConvertVoiceActionTodoRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ConvertVoiceActionTodoResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.CreateVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.PatchVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingDetailDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingFolderDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingFolderRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingFoldersResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingSummaryDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingSyncRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingSyncResponse;
import cn.wayuwa.wao.mapper.KbFolderMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingFolderMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 个人私密 AI 录音纪要服务：
 * 1. 所有读写操作严格按 owner_member_id 隔离；
 * 2. 跨端同步按 (owner_member_id, source, external_voice_id) + external_version 幂等，且严守 user_edited 防覆盖铁律；
 * 3. 删除文件夹采用无损退回「未分类」策略；
 * 4. 复用现有服务端 AI 能力、个人待办创建与知识库归档。
 */
@Service
public class VoiceRecordingService {

    private static final int MAX_FOLDER_NAME_LENGTH = 80;
    private static final int MAX_TITLE_LENGTH = 255;
    private static final int MAX_SOURCE_LENGTH = 32;
    private static final int MAX_EXTERNAL_ID_LENGTH = 128;
    private static final int MAX_SHARE_TOKEN_LENGTH = 255;
    private static final int MAX_TRANSCRIPT_LENGTH = 500_000;
    private static final int MAX_RAW_HTML_LENGTH = 2_000_000;
    private static final int MAX_EDITABLE_MD_LENGTH = 1_000_000;
    private static final int MAX_ANALYSIS_JSON_LENGTH = 1_000_000;
    private static final int MAX_PROMPT_LENGTH = 4_000;
    private static final int MAX_AI_TRANSCRIPT_INPUT = 60_000;
    private static final Pattern SOURCE_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{1,32}$");
    private static final Pattern CODE_FENCE_JSON = Pattern.compile("(?s)```(?:json)?\\s*(\\{.*\\})\\s*```");
    private static final Pattern RAW_HTML_TAG = Pattern.compile("(?i)<\\s*/?\\s*[a-z][^>]*>");
    private static final Set<String> VALID_SECTION_TYPES = Set.of("keypoints", "steps", "columns", "metrics", "actions");

    private static final Map<String, String> BUILTIN_PROMPTS = Map.of(
            "review", "按「需求评审与架构梳理」视角提炼：梳理核心业务流转步骤（steps）、核心结论与边界（keypoints）、系统或角色分工（columns）以及可执行行动项（actions）。",
            "retro", "按「复盘与问题诊断」视角提炼：拆解关键卡点步骤（steps）、根因与核心结论（keypoints）、量化效率/对比指标（metrics）以及后续改进待办（actions）。",
            "idea", "按「个人灵感与口述整理」视角提炼：整理落地三步法（steps）、核心灵感要点（keypoints）以及立即执行的小行动项（actions）。"
    );

    private final VoiceRecordingMapper recordingMapper;
    private final VoiceRecordingFolderMapper folderMapper;
    private final AiAssistantService aiAssistant;
    private final TaskService taskService;
    private final KnowledgeService knowledgeService;
    private final KnowledgeAccessService knowledgeAccess;
    private final KbMapper kbMapper;
    private final KbFolderMapper kbFolderMapper;
    private final ObjectMapper json;

    public VoiceRecordingService(
            VoiceRecordingMapper recordingMapper,
            VoiceRecordingFolderMapper folderMapper,
            AiAssistantService aiAssistant,
            TaskService taskService,
            KnowledgeService knowledgeService,
            KnowledgeAccessService knowledgeAccess,
            KbMapper kbMapper,
            KbFolderMapper kbFolderMapper,
            ObjectMapper json) {
        this.recordingMapper = recordingMapper;
        this.folderMapper = folderMapper;
        this.aiAssistant = aiAssistant;
        this.taskService = taskService;
        this.knowledgeService = knowledgeService;
        this.knowledgeAccess = knowledgeAccess;
        this.kbMapper = kbMapper;
        this.kbFolderMapper = kbFolderMapper;
        this.json = json;
    }

    // ---------------- 跨端幂等同步 ----------------

    @Transactional
    public VoiceRecordingSyncResponse sync(String memberId, VoiceRecordingSyncRequest req) {
        if (req == null) throw new BadRequestException("同步请求不能为空");
        String source = validateSource(req.source());
        String externalVoiceId = validateExternalVoiceId(req.externalVoiceId());
        int incomingVersion = validateVersion(req.externalVersion());
        long recordedAt = validateNonNegativeLong(req.recordedAt(), "recordedAt", System.currentTimeMillis());
        long durationMs = validateNonNegativeLong(req.durationMs(), "durationMs", 0L);
        String transcriptText = validateTranscript(req.transcriptText());
        String rawHtml = validateRawHtml(req.rawHtml());
        String shareToken = validateOptionalString(req.shareToken(), MAX_SHARE_TOKEN_LENGTH, "shareToken");
        String incomingTitle = normalizeTitle(req.title());

        LocalDateTime now = LocalDateTime.now();
        VoiceRecordingEntity existing = recordingMapper.findByExternalKey(memberId, source, externalVoiceId);
        if (existing == null) {
            VoiceRecordingEntity created = new VoiceRecordingEntity();
            created.setId(newRecordingId());
            created.setOwnerMemberId(memberId);
            created.setFolderId(null);
            created.setSource(source);
            created.setExternalVoiceId(externalVoiceId);
            created.setExternalVersion(incomingVersion);
            created.setTitle(incomingTitle);
            created.setRecordedAt(recordedAt);
            created.setDurationMs(durationMs);
            created.setTranscriptText(transcriptText);
            created.setRawHtml(rawHtml);
            created.setShareToken(shareToken);
            created.setEditableMarkdown(null);
            created.setUserEdited(false);
            created.setWaoAnalysisJson(null);
            created.setWaoTemplateId(null);
            created.setArchivedDocId(null);
            created.setCreatedAt(now);
            created.setUpdatedAt(now);
            recordingMapper.insert(created);
            return new VoiceRecordingSyncResponse(created.getId(), "created", incomingVersion, false, created.getTitle());
        }

        int existingVersion = existing.getExternalVersion() == null ? 0 : existing.getExternalVersion();
        boolean userEdited = Boolean.TRUE.equals(existing.getUserEdited());
        if (incomingVersion <= existingVersion) {
            return new VoiceRecordingSyncResponse(
                    existing.getId(), "unchanged", existingVersion, userEdited, existing.getTitle());
        }

        // incomingVersion > existingVersion：刷新原文/原版快照；若已手改则严格保护 title / editable_markdown / wao_analysis_json
        existing.setExternalVersion(incomingVersion);
        existing.setRecordedAt(recordedAt);
        existing.setDurationMs(durationMs);
        existing.setTranscriptText(transcriptText);
        existing.setRawHtml(rawHtml);
        if (StringUtils.hasText(shareToken)) {
            existing.setShareToken(shareToken);
        }
        if (!userEdited) {
            existing.setTitle(incomingTitle);
        }
        existing.setUpdatedAt(now);
        recordingMapper.updateById(existing);
        return new VoiceRecordingSyncResponse(
                existing.getId(), "updated", incomingVersion, userEdited, existing.getTitle());
    }

    // ---------------- 文件夹 CRUD ----------------

    public VoiceRecordingFoldersResponse listFolders(String memberId) {
        List<VoiceRecordingFolderEntity> entities = folderMapper.listByOwner(memberId);
        List<VoiceRecordingMapper.FolderCountRow> counts = recordingMapper.countByFolder(memberId);
        Map<String, Long> countByFolder = new HashMap<>();
        long total = 0;
        long uncategorized = 0;
        for (VoiceRecordingMapper.FolderCountRow row : counts) {
            long c = row.cnt();
            total += c;
            if (row.folderId() == null || row.folderId().isBlank()) {
                uncategorized += c;
            } else {
                countByFolder.put(row.folderId(), c);
            }
        }
        List<VoiceRecordingFolderDto> folders = entities.stream()
                .map(f -> toFolderDto(f, countByFolder.getOrDefault(f.getId(), 0L)))
                .toList();
        return new VoiceRecordingFoldersResponse(folders, total, uncategorized);
    }

    @Transactional
    public VoiceRecordingFolderDto createFolder(String memberId, VoiceRecordingFolderRequest req) {
        if (req == null) throw new BadRequestException("文件夹参数不能为空");
        String name = validateFolderName(req.name());
        LocalDateTime now = LocalDateTime.now();
        Integer maxSort = folderMapper.maxSortOrder(memberId);
        int sortOrder = req.sortOrder() != null ? req.sortOrder() : (maxSort == null ? 0 : maxSort + 1);

        VoiceRecordingFolderEntity entity = new VoiceRecordingFolderEntity();
        entity.setId(newFolderId());
        entity.setOwnerMemberId(memberId);
        entity.setName(name);
        entity.setSortOrder(sortOrder);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        folderMapper.insert(entity);
        return toFolderDto(entity, 0L);
    }

    @Transactional
    public VoiceRecordingFolderDto updateFolder(String memberId, String folderId, VoiceRecordingFolderRequest req) {
        if (req == null) throw new BadRequestException("文件夹参数不能为空");
        VoiceRecordingFolderEntity entity = requireOwnedFolder(memberId, folderId);
        boolean changed = false;
        if (req.name() != null) {
            entity.setName(validateFolderName(req.name()));
            changed = true;
        }
        if (req.sortOrder() != null) {
            entity.setSortOrder(req.sortOrder());
            changed = true;
        }
        if (changed) {
            entity.setUpdatedAt(LocalDateTime.now());
            folderMapper.updateById(entity);
        }
        long count = recordingMapper.countByFolder(memberId).stream()
                .filter(r -> folderId.equals(r.folderId()))
                .mapToLong(VoiceRecordingMapper.FolderCountRow::cnt)
                .sum();
        return toFolderDto(entity, count);
    }

    /** 无损删除文件夹：先将该文件夹下的本人录音全部退回「未分类」，再删除文件夹。 */
    @Transactional
    public void deleteFolder(String memberId, String folderId) {
        requireOwnedFolder(memberId, folderId);
        recordingMapper.clearFolderForOwner(memberId, folderId, LocalDateTime.now());
        folderMapper.deleteById(folderId);
    }

    // ---------------- 录音纪要 CRUD ----------------

    public List<VoiceRecordingSummaryDto> listRecordings(String memberId, String folderId, String keyword) {
        return listRecordings(memberId, folderId, keyword, null, null);
    }

    /** 列出当前成员的录音纪要摘要，支持向后兼容可选 limit/offset 分页。 */
    public List<VoiceRecordingSummaryDto> listRecordings(
            String memberId, String folderId, String keyword, Integer limit, Integer offset) {
        ListPageSupport.validate(limit, offset);
        ListFilter filter = resolveListFilter(memberId, folderId, keyword);
        List<VoiceRecordingMapper.ListRow> rows = recordingMapper.listSummaries(
                memberId, filter.uncategorizedOnly(), filter.resolvedFolderId(), filter.keywordPattern());
        return ListPageSupport.slice(rows, limit, offset)
                .stream()
                .map(row -> new VoiceRecordingSummaryDto(
                        row.id(),
                        row.folderId(),
                        row.source(),
                        row.externalVoiceId(),
                        row.externalVersion() == null ? 1 : row.externalVersion(),
                        row.title(),
                        row.recordedAt() == null ? 0L : row.recordedAt(),
                        row.durationMs() == null ? 0L : row.durationMs(),
                        row.excerpt() == null ? "" : row.excerpt().replaceAll("\\s+", " ").trim(),
                        Boolean.TRUE.equals(row.hasRawHtml()),
                        Boolean.TRUE.equals(row.hasAnalysis()),
                        Boolean.TRUE.equals(row.userEdited()),
                        row.waoTemplateId(),
                        row.archivedDocId(),
                        row.createdAt(),
                        row.updatedAt()))
                .toList();
    }

    /** 计算录音纪要列表轻量强 ETag（不截取转写正文，纳入成员、文件夹、关键词、分页参数及行标量水印）。 */
    public String listRecordingsEtag(
            String memberId, String folderId, String keyword, Integer limit, Integer offset) {
        ListPageSupport.validate(limit, offset);
        ListFilter filter = resolveListFilter(memberId, folderId, keyword);
        List<VoiceRecordingMapper.StampRow> rows = recordingMapper.listStampRows(
                memberId, filter.uncategorizedOnly(), filter.resolvedFolderId(), filter.keywordPattern());
        List<VoiceRecordingMapper.StampRow> page = ListPageSupport.slice(rows, limit, offset);
        var md = ListPageSupport.sha256();
        ListPageSupport.feed(md, "voice-recordings-v1");
        ListPageSupport.feed(md, memberId);
        ListPageSupport.feed(md, folderId);
        ListPageSupport.feed(md, keyword);
        ListPageSupport.feed(md, limit);
        ListPageSupport.feed(md, offset);
        ListPageSupport.feed(md, rows == null ? 0 : rows.size());
        for (VoiceRecordingMapper.StampRow row : page) {
            ListPageSupport.feed(md, row.id());
            ListPageSupport.feed(md, row.folderId());
            ListPageSupport.feed(md, row.source());
            ListPageSupport.feed(md, row.externalVoiceId());
            ListPageSupport.feed(md, row.externalVersion());
            ListPageSupport.feed(md, row.title());
            ListPageSupport.feed(md, row.recordedAt());
            ListPageSupport.feed(md, row.durationMs());
            ListPageSupport.feed(md, row.hasRawHtml());
            ListPageSupport.feed(md, row.hasAnalysis());
            ListPageSupport.feed(md, row.userEdited());
            ListPageSupport.feed(md, row.waoTemplateId());
            ListPageSupport.feed(md, row.archivedDocId());
            ListPageSupport.feed(md, row.createdAt());
            ListPageSupport.feed(md, row.updatedAt());
            ListPageSupport.feed(md, row.transcriptLen());
        }
        return ListPageSupport.finishEtag(md);
    }

    private record ListFilter(boolean uncategorizedOnly, String resolvedFolderId, String keywordPattern) { }

    private ListFilter resolveListFilter(String memberId, String folderId, String keyword) {
        boolean uncategorizedOnly = "uncategorized".equalsIgnoreCase(folderId) || "__uncategorized__".equalsIgnoreCase(folderId);
        String resolvedFolderId = null;
        if (!uncategorizedOnly && StringUtils.hasText(folderId) && !"all".equalsIgnoreCase(folderId)) {
            requireOwnedFolder(memberId, folderId.trim());
            resolvedFolderId = folderId.trim();
        }
        String keywordPattern = null;
        if (StringUtils.hasText(keyword)) {
            String trimmed = keyword.trim().toLowerCase(Locale.ROOT);
            if (trimmed.length() > 120) trimmed = trimmed.substring(0, 120);
            keywordPattern = "%" + trimmed + "%";
        }
        return new ListFilter(uncategorizedOnly, resolvedFolderId, keywordPattern);
    }

    public VoiceRecordingDetailDto getRecording(String memberId, String id) {
        return toDetailDto(requireOwnedRecording(memberId, id));
    }

    @Transactional
    public VoiceRecordingDetailDto createRecording(String memberId, CreateVoiceRecordingRequest req) {
        if (req == null) throw new BadRequestException("创建请求不能为空");
        String source = StringUtils.hasText(req.source()) ? validateSource(req.source()) : "manual_web";
        String externalVoiceId = StringUtils.hasText(req.externalVoiceId())
                ? validateExternalVoiceId(req.externalVoiceId())
                : "manual-" + UUID.randomUUID().toString().replace("-", "").substring(0, 20);
        int version = req.externalVersion() == null ? 1 : validateVersion(req.externalVersion());
        long recordedAt = validateNonNegativeLong(req.recordedAt(), "recordedAt", System.currentTimeMillis());
        long durationMs = validateNonNegativeLong(req.durationMs(), "durationMs", 0L);
        String transcriptText = validateTranscript(req.transcriptText());
        if (!StringUtils.hasText(transcriptText)) {
            throw new BadRequestException("转写原文不能为空");
        }
        String rawHtml = validateRawHtml(req.rawHtml());
        String shareToken = validateOptionalString(req.shareToken(), MAX_SHARE_TOKEN_LENGTH, "shareToken");
        String title = normalizeTitle(req.title());
        String folderId = null;
        if (StringUtils.hasText(req.folderId())) {
            requireOwnedFolder(memberId, req.folderId().trim());
            folderId = req.folderId().trim();
        }

        // 若导入的外部 voiceId 已存在，复用幂等同步逻辑避免重复建单
        VoiceRecordingEntity existing = recordingMapper.findByExternalKey(memberId, source, externalVoiceId);
        if (existing != null) {
            sync(memberId, new VoiceRecordingSyncRequest(
                    source, externalVoiceId, version, title, recordedAt, durationMs, transcriptText, rawHtml, shareToken));
            VoiceRecordingEntity refreshed = requireOwnedRecording(memberId, existing.getId());
            if (folderId != null && !Objects.equals(refreshed.getFolderId(), folderId)) {
                refreshed.setFolderId(folderId);
                refreshed.setUpdatedAt(LocalDateTime.now());
                recordingMapper.updateById(refreshed);
            }
            return toDetailDto(refreshed);
        }

        LocalDateTime now = LocalDateTime.now();
        VoiceRecordingEntity created = new VoiceRecordingEntity();
        created.setId(newRecordingId());
        created.setOwnerMemberId(memberId);
        created.setFolderId(folderId);
        created.setSource(source);
        created.setExternalVoiceId(externalVoiceId);
        created.setExternalVersion(version);
        created.setTitle(title);
        created.setRecordedAt(recordedAt);
        created.setDurationMs(durationMs);
        created.setTranscriptText(transcriptText);
        created.setRawHtml(rawHtml);
        created.setShareToken(shareToken);
        created.setEditableMarkdown(null);
        created.setUserEdited(false);
        created.setWaoAnalysisJson(null);
        created.setWaoTemplateId(null);
        created.setArchivedDocId(null);
        created.setCreatedAt(now);
        created.setUpdatedAt(now);
        recordingMapper.insert(created);
        return toDetailDto(created);
    }

    @Transactional
    public VoiceRecordingDetailDto patchRecording(String memberId, String id, PatchVoiceRecordingRequest req) {
        if (req == null) throw new BadRequestException("更新请求不能为空");
        VoiceRecordingEntity entity = requireOwnedRecording(memberId, id);
        boolean changed = false;
        boolean contentEdited = false;

        if (Boolean.TRUE.equals(req.clearFolder())) {
            entity.setFolderId(null);
            changed = true;
        } else if (req.folderId() != null) {
            String fid = req.folderId().trim();
            if (fid.isEmpty() || "uncategorized".equalsIgnoreCase(fid)) {
                entity.setFolderId(null);
            } else {
                requireOwnedFolder(memberId, fid);
                entity.setFolderId(fid);
            }
            changed = true;
        }

        if (req.title() != null) {
            String normalized = req.title().trim();
            if (normalized.isEmpty()) throw new BadRequestException("标题不能为空");
            if (normalized.length() > MAX_TITLE_LENGTH) {
                throw new BadRequestException("标题不能超过 " + MAX_TITLE_LENGTH + " 字符");
            }
            entity.setTitle(normalized);
            changed = true;
            contentEdited = true;
        }

        if (req.editableMarkdown() != null) {
            if (req.editableMarkdown().length() > MAX_EDITABLE_MD_LENGTH) {
                throw new BadRequestException("可编辑文档不能超过 " + MAX_EDITABLE_MD_LENGTH + " 字符");
            }
            entity.setEditableMarkdown(req.editableMarkdown());
            changed = true;
            contentEdited = true;
        }

        if (req.waoAnalysisJson() != null) {
            if (req.waoAnalysisJson().length() > MAX_ANALYSIS_JSON_LENGTH) {
                throw new BadRequestException("分析数据超出长度限制");
            }
            if (!req.waoAnalysisJson().isBlank()) {
                try {
                    JsonNode parsed = json.readTree(req.waoAnalysisJson());
                    if (!parsed.isObject()) throw new BadRequestException("分析 JSON 必须是对象");
                } catch (BadRequestException ex) {
                    throw ex;
                } catch (Exception ex) {
                    throw new BadRequestException("分析 JSON 格式不合法");
                }
            }
            entity.setWaoAnalysisJson(req.waoAnalysisJson());
            changed = true;
            contentEdited = true;
        }

        if (req.waoTemplateId() != null) {
            String tplId = req.waoTemplateId().trim();
            if (tplId.length() > 64) throw new BadRequestException("模板标识过长");
            entity.setWaoTemplateId(tplId.isEmpty() ? null : tplId);
            changed = true;
        }

        if (contentEdited) {
            entity.setUserEdited(true);
        }

        if (changed) {
            entity.setUpdatedAt(LocalDateTime.now());
            recordingMapper.updateById(entity);
        }
        return toDetailDto(entity);
    }

    @Transactional
    public void deleteRecording(String memberId, String id) {
        requireOwnedRecording(memberId, id);
        recordingMapper.deleteById(id);
    }

    // ---------------- WAO 定制分模块 AI 分析 ----------------

    @Transactional
    public AnalyzeVoiceRecordingResponse analyze(String memberId, String id, AnalyzeVoiceRecordingRequest req) {
        VoiceRecordingEntity entity = requireOwnedRecording(memberId, id);
        if (!StringUtils.hasText(entity.getTranscriptText())) {
            throw new BadRequestException("该录音缺少转写原文，无法执行定制分析");
        }
        String templateId = req != null && StringUtils.hasText(req.templateId())
                ? req.templateId().trim() : "review";
        if (templateId.length() > 64) throw new BadRequestException("模板标识过长");

        String promptText = req != null && StringUtils.hasText(req.promptText())
                ? req.promptText().trim()
                : BUILTIN_PROMPTS.getOrDefault(templateId, BUILTIN_PROMPTS.get("review"));
        if (promptText.length() > MAX_PROMPT_LENGTH) {
            throw new BadRequestException("分析提示词不能超过 " + MAX_PROMPT_LENGTH + " 字符");
        }

        String transcriptInput = entity.getTranscriptText().length() > MAX_AI_TRANSCRIPT_INPUT
                ? entity.getTranscriptText().substring(0, MAX_AI_TRANSCRIPT_INPUT)
                : entity.getTranscriptText();

        String systemPrompt = """
                你是 WAO 个人知识工作区的结构化录音分析专家。
                请严格仅输出一个合法 JSON 对象（不要输出额外说明或 Markdown 围栏），结构如下：
                {
                  "category": "简短分类标签（如：需求评审纪要 / 复盘诊断卡 / 灵感卡片）",
                  "summary": "一句凝练的核心摘要",
                  "sections": [
                    {
                      "id": "sec-1",
                      "type": "steps | keypoints | columns | metrics | actions",
                      "title": "章节标题",
                      "steps": [{"id":"st-1","label":"01 步骤名","detail":"具体说明"}],
                      "items": [{"id":"kp-1","text":"核心要点"}],
                      "columns": [{"id":"col-1","name":"角色或系统","tag":"归属标签","desc":"职责说明"}],
                      "metrics": [{"id":"m-1","label":"指标名称","value":"展示值如 85%","pct":85}],
                      "actions": [{"id":"act-1","text":"具体可执行行动项","done":false}]
                    }
                  ]
                }
                规则：
                1. 只基于给定转写原文提炼，严禁捏造原文没有的事实、姓名或数据；
                2. 每个 section 根据 type 仅保留对应数据数组（keypoints->items, steps->steps, columns->columns, metrics->metrics, actions->actions）；
                3. 至少包含 keypoints 与 actions，按内容自然组合 steps / columns / metrics。
                """;
        String material = "标题：" + entity.getTitle() + "\n分析视角与要求：\n" + promptText + "\n\n完整转写原文：\n" + transcriptInput;

        // 任何 AI 调用或解析异常都直接抛错，绝不清空或覆盖既有 transcript_text / editable_markdown / wao_analysis_json
        String rawOutput = aiAssistant.completeStructuredAnalysis(memberId, systemPrompt, material);
        String normalizedJson = normalizeAndValidateAnalysisJson(rawOutput, entity.getWaoAnalysisJson());

        boolean apply = req == null || req.applyResult() == null || Boolean.TRUE.equals(req.applyResult());
        if (apply) {
            entity.setWaoAnalysisJson(normalizedJson);
            entity.setWaoTemplateId(templateId);
            entity.setUpdatedAt(LocalDateTime.now());
            recordingMapper.updateById(entity);
        }
        return new AnalyzeVoiceRecordingResponse(toDetailDto(entity), normalizedJson, templateId, apply);
    }

    // ---------------- 行动项一键转 WAO 待办 ----------------

    @Transactional
    public ConvertVoiceActionTodoResponse convertActionToTodo(
            String memberId, String id, String actionId, ConvertVoiceActionTodoRequest req) {
        if (!StringUtils.hasText(actionId)) throw new BadRequestException("行动项标识不能为空");
        VoiceRecordingEntity entity = requireOwnedRecording(memberId, id);
        if (!StringUtils.hasText(entity.getWaoAnalysisJson())) {
            throw new BadRequestException("请先运行 WAO 定制分析生成行动项");
        }

        ObjectNode root;
        try {
            JsonNode parsed = json.readTree(entity.getWaoAnalysisJson());
            if (!parsed.isObject()) throw new BadRequestException("分析数据格式无效");
            root = (ObjectNode) parsed;
        } catch (BadRequestException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new BadRequestException("分析数据解析失败");
        }

        ObjectNode matchedAction = findActionNode(root, actionId.trim());
        if (matchedAction == null) {
            throw new NotFoundException("未找到对应行动项");
        }

        String existingTaskId = matchedAction.path("todoTaskId").asText("").trim();
        String actionText = req != null && StringUtils.hasText(req.text())
                ? req.text().trim()
                : matchedAction.path("text").asText("").trim();
        if (actionText.isEmpty()) throw new BadRequestException("行动项内容不能为空");

        if (!existingTaskId.isEmpty()) {
            return new ConvertVoiceActionTodoResponse(existingTaskId, actionText, true, toDetailDto(entity));
        }

        String pr = req != null && StringUtils.hasText(req.pr()) ? req.pr().trim() : "P2";
        String due = req != null && StringUtils.hasText(req.dueDate()) ? req.dueDate().trim() : null;
        String desc = "来自录音纪要「" + entity.getTitle() + "」\n原录音入口：/voice-recordings?id=" + entity.getId();
        TaskDto createdTask = taskService.create(
                new CreateTaskRequest(actionText, "", pr, memberId, due, desc, List.of()), memberId);

        matchedAction.put("text", actionText);
        matchedAction.put("todoTaskId", createdTask.id());
        try {
            entity.setWaoAnalysisJson(json.writeValueAsString(root));
        } catch (Exception ex) {
            throw new BadRequestException("回写行动项关联失败");
        }
        entity.setUpdatedAt(LocalDateTime.now());
        recordingMapper.updateById(entity);
        return new ConvertVoiceActionTodoResponse(createdTask.id(), createdTask.title(), false, toDetailDto(entity));
    }

    // ---------------- 一键归档到知识库 ----------------

    @Transactional
    public ArchiveVoiceRecordingResponse archiveToKnowledgeBase(
            String memberId, String id, ArchiveVoiceRecordingRequest req) {
        if (req == null || !StringUtils.hasText(req.kbId())) {
            throw new BadRequestException("请选择目标知识库");
        }
        VoiceRecordingEntity entity = requireOwnedRecording(memberId, id);
        String kbId = req.kbId().trim();
        KbEntity kb = kbMapper.selectById(kbId);
        if (kb == null || kb.getDeletedAt() != null) {
            throw new NotFoundException("目标知识库不存在");
        }
        if (!knowledgeAccess.canEdit(kb, memberId)) {
            throw new ForbiddenException("无权向该知识库归档文档");
        }

        String folderId = resolveArchiveFolderId(kbId, req.folderId());
        String mode = StringUtils.hasText(req.mode()) ? req.mode().trim().toLowerCase(Locale.ROOT) : "editable";
        String rawDocTitle = StringUtils.hasText(req.title()) ? req.title().trim() : entity.getTitle();
        String docTitle = truncate(rawDocTitle, MAX_TITLE_LENGTH);

        String bodyMarkdown = buildArchiveMarkdown(entity, mode);
        String backlink = "\n\n---\n\n> 来源：WAO 录音纪要（仅本人可见原件） · [查看原录音](/voice-recordings?id=" + entity.getId() + ")";
        String finalMarkdown = sanitizeMarkdownForKnowledge(bodyMarkdown + backlink);

        DocDto createdDoc = KnowledgeAccessService.asMember(memberId, () -> knowledgeService.createDoc(
                new CreateDocRequest(
                        kbId,
                        folderId,
                        docTitle,
                        null,
                        null,
                        new RichDocContentDto(1, null, finalMarkdown),
                        "document"),
                memberId));

        entity.setArchivedDocId(createdDoc.id());
        entity.setUpdatedAt(LocalDateTime.now());
        recordingMapper.updateById(entity);

        String kbUrl = "/knowledge?kb=" + kbId + "&doc=" + createdDoc.id();
        return new ArchiveVoiceRecordingResponse(
                createdDoc.id(), kbId, folderId, createdDoc.title(), kbUrl, toDetailDto(entity));
    }

    // ---------------- 内部辅助 ----------------

    private String resolveArchiveFolderId(String kbId, String requestedFolderId) {
        if (StringUtils.hasText(requestedFolderId)) {
            String trimmed = requestedFolderId.trim();
            KbFolderEntity folder = kbFolderMapper.selectById(trimmed);
            if (folder == null || folder.getDeletedAt() != null || !kbId.equals(folder.getKbId())) {
                throw new BadRequestException("目标知识库文件夹不存在");
            }
            return folder.getId();
        }
        List<KbFolderEntity> folders = kbFolderMapper.selectList(new LambdaQueryWrapper<KbFolderEntity>()
                .select(KbFolderEntity::getId)
                .eq(KbFolderEntity::getKbId, kbId)
                .isNull(KbFolderEntity::getDeletedAt)
                .orderByAsc(KbFolderEntity::getOrd)
                .last("LIMIT 1"));
        if (folders == null || folders.isEmpty()) {
            throw new BadRequestException("目标知识库暂无可用目录，请先创建文件夹");
        }
        return folders.get(0).getId();
    }

    private String buildArchiveMarkdown(VoiceRecordingEntity entity, String mode) {
        if ("analysis".equals(mode) && StringUtils.hasText(entity.getWaoAnalysisJson())) {
            return renderAnalysisToMarkdown(entity.getTitle(), entity.getWaoAnalysisJson());
        }
        if (StringUtils.hasText(entity.getEditableMarkdown())) {
            return entity.getEditableMarkdown().trim();
        }
        if (StringUtils.hasText(entity.getWaoAnalysisJson())) {
            return renderAnalysisToMarkdown(entity.getTitle(), entity.getWaoAnalysisJson());
        }
        return "# " + entity.getTitle() + "\n\n" + (entity.getTranscriptText() == null ? "" : entity.getTranscriptText().trim());
    }

    private String renderAnalysisToMarkdown(String title, String analysisJson) {
        StringBuilder sb = new StringBuilder();
        sb.append("# ").append(title).append("\n\n");
        try {
            JsonNode root = json.readTree(analysisJson);
            String summary = root.path("summary").asText("").trim();
            if (!summary.isEmpty()) {
                sb.append("> ").append(summary).append("\n\n");
            }
            JsonNode sections = root.path("sections");
            if (sections.isArray()) {
                int idx = 1;
                for (JsonNode sec : sections) {
                    String secTitle = sec.path("title").asText("章节 " + idx).trim();
                    String type = sec.path("type").asText("");
                    sb.append("## ").append(idx++).append(". ").append(secTitle).append("\n\n");
                    switch (type) {
                        case "keypoints" -> {
                            int n = 1;
                            for (JsonNode item : sec.path("items")) {
                                String text = item.path("text").asText("").trim();
                                if (!text.isEmpty()) sb.append(n++).append(". ").append(text).append("\n");
                            }
                            sb.append("\n");
                        }
                        case "steps" -> {
                            for (JsonNode step : sec.path("steps")) {
                                String label = step.path("label").asText("").trim();
                                String detail = step.path("detail").asText("").trim();
                                sb.append("- **").append(label).append("**：").append(detail).append("\n");
                            }
                            sb.append("\n");
                        }
                        case "columns" -> {
                            for (JsonNode col : sec.path("columns")) {
                                String name = col.path("name").asText("").trim();
                                String tag = col.path("tag").asText("").trim();
                                String desc = col.path("desc").asText("").trim();
                                sb.append("- **").append(name).append("**");
                                if (!tag.isEmpty()) sb.append("（").append(tag).append("）");
                                sb.append("：").append(desc).append("\n");
                            }
                            sb.append("\n");
                        }
                        case "metrics" -> {
                            for (JsonNode m : sec.path("metrics")) {
                                sb.append("- ").append(m.path("label").asText("").trim())
                                        .append("：**").append(m.path("value").asText("").trim()).append("**\n");
                            }
                            sb.append("\n");
                        }
                        case "actions" -> {
                            for (JsonNode act : sec.path("actions")) {
                                boolean done = act.path("done").asBoolean(false);
                                sb.append(done ? "- [x] " : "- [ ] ").append(act.path("text").asText("").trim()).append("\n");
                            }
                            sb.append("\n");
                        }
                        default -> { }
                    }
                }
            }
        } catch (Exception ignored) {
            sb.append(analysisJson);
        }
        return sb.toString().trim();
    }

    /** 去除裸 HTML 标签与危险协议，确保满足知识库高级正文白名单校验。 */
    private static String sanitizeMarkdownForKnowledge(String markdown) {
        if (markdown == null) return "";
        String cleaned = markdown.replaceAll("(?i)\\]\\(\\s*(?:javascript|data):[^)]*\\)", "](#)");
        cleaned = RAW_HTML_TAG.matcher(cleaned).replaceAll("");
        if (cleaned.regionMatches(true, 0, "data:", 0, 5)) {
            cleaned = cleaned.substring(5);
        }
        return cleaned.trim();
    }

    private String normalizeAndValidateAnalysisJson(String rawOutput, String previousJson) {
        String candidate = rawOutput.trim();
        Matcher fenced = CODE_FENCE_JSON.matcher(candidate);
        if (fenced.find()) {
            candidate = fenced.group(1).trim();
        } else {
            int firstBrace = candidate.indexOf('{');
            int lastBrace = candidate.lastIndexOf('}');
            if (firstBrace >= 0 && lastBrace > firstBrace) {
                candidate = candidate.substring(firstBrace, lastBrace + 1);
            }
        }

        JsonNode parsed;
        try {
            parsed = json.readTree(candidate);
        } catch (Exception ex) {
            throw new BadRequestException("AI 返回的结构化分析格式异常，原记录已保留，请重试");
        }
        if (!parsed.isObject()) {
            throw new BadRequestException("AI 返回的结构化分析不是有效 JSON 对象，请重试");
        }

        Map<String, String> existingTodoByText = extractExistingTodos(previousJson);

        ObjectNode normalized = json.createObjectNode();
        String category = parsed.path("category").asText("WAO 定制分析").trim();
        normalized.put("category", category.isEmpty() ? "WAO 定制分析" : truncate(category, 40));
        normalized.put("summary", truncate(parsed.path("summary").asText("").trim(), 500));

        ArrayNode outSections = json.createArrayNode();
        JsonNode rawSections = parsed.path("sections");
        int secIdx = 1;
        if (rawSections.isArray()) {
            for (JsonNode sec : rawSections) {
                if (!sec.isObject()) continue;
                String type = sec.path("type").asText("").trim().toLowerCase(Locale.ROOT);
                if (!VALID_SECTION_TYPES.contains(type)) continue;
                ObjectNode outSec = json.createObjectNode();
                String secId = sec.path("id").asText("").trim();
                outSec.put("id", secId.isEmpty() ? "sec-" + secIdx : truncate(secId, 40));
                outSec.put("type", type);
                String secTitle = sec.path("title").asText("").trim();
                outSec.put("title", secTitle.isEmpty() ? defaultSectionTitle(type) : truncate(secTitle, 80));

                switch (type) {
                    case "keypoints" -> {
                        ArrayNode items = json.createArrayNode();
                        int i = 1;
                        for (JsonNode item : sec.path("items")) {
                            String text = item.isTextual() ? item.asText("").trim() : item.path("text").asText("").trim();
                            if (text.isEmpty()) continue;
                            ObjectNode o = json.createObjectNode();
                            o.put("id", item.path("id").asText("").isBlank() ? "kp-" + secIdx + "-" + i : item.path("id").asText().trim());
                            o.put("text", text);
                            items.add(o);
                            i++;
                        }
                        if (!items.isEmpty()) {
                            outSec.set("items", items);
                            outSections.add(outSec);
                            secIdx++;
                        }
                    }
                    case "steps" -> {
                        ArrayNode steps = json.createArrayNode();
                        int i = 1;
                        for (JsonNode st : sec.path("steps")) {
                            String label = st.path("label").asText("").trim();
                            String detail = st.path("detail").asText("").trim();
                            if (label.isEmpty() && detail.isEmpty()) continue;
                            ObjectNode o = json.createObjectNode();
                            o.put("id", st.path("id").asText("").isBlank() ? "st-" + secIdx + "-" + i : st.path("id").asText().trim());
                            o.put("label", label.isEmpty() ? String.format("%02d 步骤", i) : label);
                            o.put("detail", detail);
                            steps.add(o);
                            i++;
                        }
                        if (!steps.isEmpty()) {
                            outSec.set("steps", steps);
                            outSections.add(outSec);
                            secIdx++;
                        }
                    }
                    case "columns" -> {
                        ArrayNode cols = json.createArrayNode();
                        int i = 1;
                        for (JsonNode col : sec.path("columns")) {
                            String name = col.path("name").asText("").trim();
                            String desc = col.path("desc").asText("").trim();
                            if (name.isEmpty() && desc.isEmpty()) continue;
                            ObjectNode o = json.createObjectNode();
                            o.put("id", col.path("id").asText("").isBlank() ? "col-" + secIdx + "-" + i : col.path("id").asText().trim());
                            o.put("name", name.isEmpty() ? "模块 " + i : name);
                            o.put("tag", col.path("tag").asText("").trim());
                            o.put("desc", desc);
                            cols.add(o);
                            i++;
                        }
                        if (!cols.isEmpty()) {
                            outSec.set("columns", cols);
                            outSections.add(outSec);
                            secIdx++;
                        }
                    }
                    case "metrics" -> {
                        ArrayNode metrics = json.createArrayNode();
                        int i = 1;
                        for (JsonNode m : sec.path("metrics")) {
                            String label = m.path("label").asText("").trim();
                            String value = m.path("value").asText("").trim();
                            if (label.isEmpty()) continue;
                            int pct = Math.max(0, Math.min(100, m.path("pct").asInt(50)));
                            ObjectNode o = json.createObjectNode();
                            o.put("id", m.path("id").asText("").isBlank() ? "m-" + secIdx + "-" + i : m.path("id").asText().trim());
                            o.put("label", label);
                            o.put("value", value.isEmpty() ? pct + "%" : value);
                            o.put("pct", pct);
                            metrics.add(o);
                            i++;
                        }
                        if (!metrics.isEmpty()) {
                            outSec.set("metrics", metrics);
                            outSections.add(outSec);
                            secIdx++;
                        }
                    }
                    case "actions" -> {
                        ArrayNode actions = json.createArrayNode();
                        int i = 1;
                        for (JsonNode act : sec.path("actions")) {
                            String text = act.isTextual() ? act.asText("").trim() : act.path("text").asText("").trim();
                            if (text.isEmpty()) continue;
                            ObjectNode o = json.createObjectNode();
                            o.put("id", act.path("id").asText("").isBlank() ? "act-" + secIdx + "-" + i : act.path("id").asText().trim());
                            o.put("text", text);
                            o.put("done", act.path("done").asBoolean(false));
                            String prevTodoId = existingTodoByText.get(text);
                            if (prevTodoId != null) {
                                o.put("todoTaskId", prevTodoId);
                            } else {
                                o.putNull("todoTaskId");
                            }
                            actions.add(o);
                            i++;
                        }
                        if (!actions.isEmpty()) {
                            outSec.set("actions", actions);
                            outSections.add(outSec);
                            secIdx++;
                        }
                    }
                    default -> { }
                }
            }
        }
        if (outSections.isEmpty()) {
            throw new BadRequestException("AI 未能提炼出有效模块卡片，原记录已保留，请重试");
        }
        normalized.set("sections", outSections);
        try {
            return json.writeValueAsString(normalized);
        } catch (Exception ex) {
            throw new BadRequestException("序列化分析结果失败");
        }
    }

    private Map<String, String> extractExistingTodos(String previousJson) {
        Map<String, String> map = new HashMap<>();
        if (!StringUtils.hasText(previousJson)) return map;
        try {
            JsonNode root = json.readTree(previousJson);
            for (JsonNode sec : root.path("sections")) {
                if (!"actions".equals(sec.path("type").asText())) continue;
                for (JsonNode act : sec.path("actions")) {
                    String text = act.path("text").asText("").trim();
                    String taskId = act.path("todoTaskId").asText("").trim();
                    if (!text.isEmpty() && !taskId.isEmpty()) {
                        map.put(text, taskId);
                    }
                }
            }
        } catch (Exception ignored) { }
        return map;
    }

    private static ObjectNode findActionNode(ObjectNode root, String actionId) {
        JsonNode sections = root.path("sections");
        if (!sections.isArray()) return null;
        for (JsonNode sec : sections) {
            if (!"actions".equals(sec.path("type").asText())) continue;
            JsonNode actions = sec.path("actions");
            if (!actions.isArray()) continue;
            for (JsonNode act : actions) {
                if (act.isObject() && actionId.equals(act.path("id").asText("").trim())) {
                    return (ObjectNode) act;
                }
            }
        }
        return null;
    }

    private static String defaultSectionTitle(String type) {
        return switch (type) {
            case "keypoints" -> "核心结论与要点";
            case "steps" -> "核心业务流转";
            case "columns" -> "系统与角色分工";
            case "metrics" -> "关键指标对比";
            case "actions" -> "行动项与待办";
            default -> "分析模块";
        };
    }

    private VoiceRecordingEntity requireOwnedRecording(String memberId, String id) {
        if (!StringUtils.hasText(id)) throw new NotFoundException("录音纪要不存在");
        VoiceRecordingEntity entity = recordingMapper.findOwned(id.trim(), memberId);
        if (entity == null) throw new NotFoundException("录音纪要不存在");
        return entity;
    }

    private VoiceRecordingFolderEntity requireOwnedFolder(String memberId, String folderId) {
        if (!StringUtils.hasText(folderId)) throw new NotFoundException("文件夹不存在");
        VoiceRecordingFolderEntity entity = folderMapper.findOwned(folderId.trim(), memberId);
        if (entity == null) throw new NotFoundException("文件夹不存在");
        return entity;
    }

    private static VoiceRecordingFolderDto toFolderDto(VoiceRecordingFolderEntity e, long count) {
        return new VoiceRecordingFolderDto(
                e.getId(), e.getName(), e.getSortOrder() == null ? 0 : e.getSortOrder(),
                count, e.getCreatedAt(), e.getUpdatedAt());
    }

    private static VoiceRecordingDetailDto toDetailDto(VoiceRecordingEntity e) {
        return new VoiceRecordingDetailDto(
                e.getId(),
                e.getFolderId(),
                e.getSource(),
                e.getExternalVoiceId(),
                e.getExternalVersion() == null ? 1 : e.getExternalVersion(),
                e.getTitle(),
                e.getRecordedAt() == null ? 0L : e.getRecordedAt(),
                e.getDurationMs() == null ? 0L : e.getDurationMs(),
                e.getTranscriptText(),
                e.getRawHtml(),
                e.getShareToken(),
                e.getEditableMarkdown(),
                Boolean.TRUE.equals(e.getUserEdited()),
                e.getWaoAnalysisJson(),
                e.getWaoTemplateId(),
                e.getArchivedDocId(),
                e.getCreatedAt(),
                e.getUpdatedAt());
    }

    private static String validateSource(String source) {
        String s = source == null ? "" : source.trim();
        if (s.isEmpty() || s.length() > MAX_SOURCE_LENGTH || !SOURCE_PATTERN.matcher(s).matches()) {
            throw new BadRequestException("source 不合法（1-32 位字母数字下划线或短横线）");
        }
        return s;
    }

    private static String validateExternalVoiceId(String id) {
        String s = id == null ? "" : id.trim();
        if (s.isEmpty() || s.length() > MAX_EXTERNAL_ID_LENGTH) {
            throw new BadRequestException("externalVoiceId 不能为空且不超过 " + MAX_EXTERNAL_ID_LENGTH + " 字符");
        }
        return s;
    }

    private static int validateVersion(Integer version) {
        if (version == null || version < 1) {
            throw new BadRequestException("externalVersion 必须是大于等于 1 的整数");
        }
        return version;
    }

    private static long validateNonNegativeLong(Long value, String field, long defaultVal) {
        if (value == null) return defaultVal;
        if (value < 0) throw new BadRequestException(field + " 不能为负数");
        return value;
    }

    private static String validateTranscript(String text) {
        if (text == null) throw new BadRequestException("transcriptText 不能为空");
        if (text.length() > MAX_TRANSCRIPT_LENGTH) {
            throw new BadRequestException("transcriptText 不能超过 " + MAX_TRANSCRIPT_LENGTH + " 字符");
        }
        return text;
    }

    private static String validateRawHtml(String rawHtml) {
        if (rawHtml == null) return null;
        if (rawHtml.length() > MAX_RAW_HTML_LENGTH) {
            throw new BadRequestException("rawHtml 不能超过 " + MAX_RAW_HTML_LENGTH + " 字符");
        }
        return rawHtml;
    }

    private static String validateOptionalString(String value, int maxLen, String field) {
        if (value == null) return null;
        String trimmed = value.trim();
        if (trimmed.isEmpty()) return null;
        if (trimmed.length() > maxLen) {
            throw new BadRequestException(field + " 不能超过 " + maxLen + " 字符");
        }
        return trimmed;
    }

    private static String normalizeTitle(String title) {
        String s = title == null ? "" : title.trim();
        if (s.isEmpty()) return "未命名录音纪要";
        return truncate(s, MAX_TITLE_LENGTH);
    }

    private static String validateFolderName(String name) {
        String s = name == null ? "" : name.trim();
        if (s.isEmpty()) throw new BadRequestException("文件夹名称不能为空");
        if (s.length() > MAX_FOLDER_NAME_LENGTH) {
            throw new BadRequestException("文件夹名称不能超过 " + MAX_FOLDER_NAME_LENGTH + " 字符");
        }
        return s;
    }

    private static String truncate(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max);
    }

    private static String newRecordingId() {
        return "vr_" + UUID.randomUUID().toString().replace("-", "").substring(0, 24);
    }

    private static String newFolderId() {
        return "vrf_" + UUID.randomUUID().toString().replace("-", "").substring(0, 20);
    }
}
