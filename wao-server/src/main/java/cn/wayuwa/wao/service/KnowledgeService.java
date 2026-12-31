package cn.wayuwa.wao.service;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.nio.charset.StandardCharsets;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.DocTemplateEntity;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.KbFolderEntity;
import cn.wayuwa.wao.domain.KbGroupEntity;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.dto.BacklinkDto;
import cn.wayuwa.wao.dto.CreateDocRequest;
import cn.wayuwa.wao.dto.CreateDocTemplateRequest;
import cn.wayuwa.wao.dto.CreateFolderRequest;
import cn.wayuwa.wao.dto.CreateKbGroupRequest;
import cn.wayuwa.wao.dto.CreateKbRequest;
import cn.wayuwa.wao.dto.CreateNoteRequest;
import cn.wayuwa.wao.dto.DocBlockDto;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.DocLinkDto;
import cn.wayuwa.wao.dto.IdeaDto;
import cn.wayuwa.wao.dto.ProjectDto;
import cn.wayuwa.wao.dto.DocTemplateDto;
import cn.wayuwa.wao.dto.FolderDto;
import cn.wayuwa.wao.dto.KbDto;
import cn.wayuwa.wao.dto.KbGroupDto;
import cn.wayuwa.wao.dto.MoveDocRequest;
import cn.wayuwa.wao.dto.MoveDocResponse;
import cn.wayuwa.wao.dto.PatchDocRequest;
import cn.wayuwa.wao.dto.PatchDocTemplateRequest;
import cn.wayuwa.wao.dto.PatchFolderRequest;
import cn.wayuwa.wao.dto.PatchKbGroupRequest;
import cn.wayuwa.wao.dto.PatchKbRequest;
import cn.wayuwa.wao.dto.ReorderDocsRequest;
import cn.wayuwa.wao.dto.ReorderKbsRequest;
import cn.wayuwa.wao.dto.RichDocContentDto;
import cn.wayuwa.wao.dto.TrashEntryDto;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.DocTemplateMapper;
import cn.wayuwa.wao.mapper.KbFolderMapper;
import cn.wayuwa.wao.mapper.KbGroupMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 知识库域服务：分组 / 知识库 / 文件夹 / 文档的增删改查，外加小记与回收站。
 *
 * <p>反向链接（backlinks）不落库，取全部文档的出链（links）动态反查得到；当前只覆盖「文档 → 文档」
 * 的反链，项目 / 任务指向文档的反链留待这两个域也支持文档关联时再补充。
 *
 * <p>删除一律是软删除：知识库 / 文件夹 / 文档都只写 {@code deleted_at}，进回收站保留
 * {@link #TRASH_DAYS} 天，到期由 {@link TrashPurgeScheduler} 物理删除（见 ADR-018）。
 * 因此所有读路径都必须带上「未删除」条件。
 */
@Service
public class KnowledgeService {
    @org.springframework.beans.factory.annotation.Autowired
    private KnowledgeAccessService access;

    private List<DocEntity> visibleDocs(List<DocEntity> docs) {
        if (access == null || access.systemCall()) return docs;
        var visible = access.documentFilter();
        return docs.stream().filter(doc -> visible.test(doc.getKbId(), doc.getAuthorId())).toList();
    }

    private void requireEditableDirectory(KbEntity kb) {
        if (KnowledgeAccessService.isNotes(kb)) throw new NotFoundException("小记目录不可修改");
    }

    private void checkTrashAccess(String type, String id) {
        if (access == null || access.systemCall()) return;
        String kbId = switch (type) {
            case "kb" -> id;
            case "folder" -> { var f = folderMapper.selectById(id); yield f == null ? null : f.getKbId(); }
            case "doc" -> { var d = docMapper.selectById(id); access.requireDocument(d); yield d.getKbId(); }
            default -> null;
        };
        access.require(kbId);
        KbEntity kb = kbMapper.selectById(kbId);
        if (!"doc".equals(type)) requireEditableDirectory(kb);
        if ("kb".equals(type) || (kb != null && kb.getDeletedAt() != null)) access.requireOwner(kb);
    }
    @org.springframework.beans.factory.annotation.Autowired
    private NoteDiscoveryChangeService discoveryChanges;

    private void discoverySaved(DocEntity doc, String origin) {
        if (discoveryChanges != null) discoveryChanges.saved(doc, origin);
    }
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    @org.springframework.context.annotation.Lazy
    private NoteAiManagedService noteAiManaged;
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    @org.springframework.context.annotation.Lazy
    private NoteOriginalService noteOriginal;
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    private NoteAssetPrivacyService noteAssetPrivacy;
    private String noteActor() {
        return access == null ? NoteAiManagedService.actor() : access.actor();
    }
    private DocDto noteSaved(DocDto doc,String actor,String title,CreateNoteRequest selection) {
        return noteSaved(doc,actor,title,selection,false);
    }
    private DocDto noteSaved(DocDto doc,String actor,String title,CreateNoteRequest selection,boolean firstSave) {
        if(noteOriginal!=null&&!NoteAiManagedService.derived()){noteOriginal.saved(doc,actor,firstSave,title);if(selection!=null)noteOriginal.appliedInputs(actor,doc,selection.sourceInputIds());}
        if(noteAiManaged!=null)noteAiManaged.saved(doc,actor,title,selection);
        return doc;
    }

    private void syncDocAssetRefs(DocEntity doc) {
        if (noteAssetPrivacy != null && doc != null && doc.getId() != null) {
            noteAssetPrivacy.syncDocAssetRefs(doc.getId(), doc.getKbId(), doc.getAuthorId(),
                    doc.getContentMarkdown(), doc.getContentJson(), doc.getBlocksJson());
        }
    }

    private void syncDocLinks(String sourceDocId, List<DocLinkDto> links, boolean existingDoc) {
        if (sourceDocId == null || sourceDocId.isBlank()) return;
        if (existingDoc) {
            docMapper.deleteDocLinks(sourceDocId);
        }
        if (links == null || links.isEmpty()) return;
        List<String> targetDocIds = links.stream()
                .filter(link -> link != null && "doc".equals(link.type()))
                .map(DocLinkDto::id)
                .filter(targetId -> targetId != null && !targetId.isBlank()
                        && targetId.length() <= 32 && !sourceDocId.equals(targetId))
                .distinct()
                .toList();
        if (!targetDocIds.isEmpty()) {
            docMapper.insertDocLinks(sourceDocId, targetDocIds);
        }
    }


    /** 回收站保留天数：删除后 7 天内可恢复，之后自动彻底删除。 */
    public static final int TRASH_DAYS = 7;

    /** 小记知识库固定 id（migration 里种下，各节点判等用）。 */
    public static final String NOTES_KB_ID = "kb-notes";
    /** 按当前成员独立保存「我的知识库」排序的成员偏好键。 */
    public static final String KB_ORDER_PREFERENCE_KEY = "kb-space-order-v1";
    private static final int MAX_KB_ORDER_LENGTH = 4000;
    private static final int MAX_KB_ORDER_ITEMS = 500;
    private static final TypeReference<List<String>> STRING_LIST_TYPE = new TypeReference<>() { };
    /** 点子库自动沉淀调研、方案与验证资产的团队共享知识库。 */
    public static final String IDEA_ASSET_KB_ID = "kb-idea-assets";
    /** 聊天复盘成功报告的共享知识库。 */
    public static final String CHAT_REVIEW_KB_ID = "kb-chat-reviews";
    private static final String CHAT_REVIEW_FOLDER_ID = "kb-chat-reviews-f";
    private static final String NOTES_FOLDER_ID = "kb-notes-f";
    private static final Pattern CLIENT_DOC_ID = Pattern.compile("[A-Za-z0-9_-]{1,32}");
    private static final TypeReference<List<DocBlockDto>> BLOCKS_TYPE = new TypeReference<>() { };
    private static final int MAX_TEMPLATE_NAME_LENGTH = 128;
    private static final int MAX_TEMPLATE_DESCRIPTION_LENGTH = 512;
    private static final int MAX_TEMPLATE_BLOCK_COUNT = 5_000;
    /** 防止嵌套块绕过集合长度校验，限制最终准备写入 JSON 列的字符数。 */
    private static final int MAX_TEMPLATE_BLOCKS_JSON_LENGTH = 1_000_000;
    private static final int RICH_CONTENT_VERSION = 1;
    private static final int MAX_RICH_NODE_COUNT = 5_000;
    private static final int MAX_RICH_CONTENT_LENGTH = 1_000_000;
    private static final Set<String> RICH_NODE_TYPES = Set.of(
            "doc", "text", "paragraph", "heading", "bulletList", "orderedList", "listItem",
            "taskList", "taskItem", "blockquote", "codeBlock", "hardBreak", "horizontalRule",
            "image", "table", "tableRow", "tableHeader", "tableCell", "inlineMath", "blockMath",
            "callout", "details", "detailsSummary", "detailsContent", "columns", "column",
            "fileCard", "mediaCard", "linkCard", "drawingCard", "mermaid");
    private static final Set<String> RICH_MARK_TYPES = Set.of(
            "bold", "italic", "underline", "strike", "code", "link", "textStyle", "highlight");
    private static final Set<String> RICH_COLORS = Set.of(
            "#1f2329", "#646a73", "#d83931", "#de7802", "#2ea121", "#245bdb", "#6425d0",
            "#f5f6f7", "#fde2e2", "#feead2", "#d9f5d6", "#dbeafe", "#ede2fe");
    private static final Set<String> RICH_ATTRS = Set.of(
            "uid", "level", "textAlign", "start", "checked", "colspan", "rowspan", "colwidth",
            "backgroundColor", "color", "language", "latex", "src", "alt", "title", "width", "height", "align",
            "kind", "id", "name", "size", "mime", "url", "snapshot", "source", "href", "target", "rel", "class");
    private static final TypeReference<List<DocLinkDto>> LINKS_TYPE = new TypeReference<>() { };

    @org.springframework.beans.factory.annotation.Autowired
    private DrawingFileService drawingFiles;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private ConversationConversionService conversationConversions;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private MemberPreferenceMapper preferenceMapper;

    private final KbGroupMapper groupMapper;
    private final KbMapper kbMapper;
    private final KbFolderMapper folderMapper;
    private final DocMapper docMapper;
    private final DocTemplateMapper templateMapper;
    private final MemberMapper memberMapper;
    private final ObjectMapper json;
    private final FeishuChatArchiveVersionService archiveVersions;

    public KnowledgeService(KbGroupMapper groupMapper, KbMapper kbMapper, KbFolderMapper folderMapper,
            DocMapper docMapper, DocTemplateMapper templateMapper, MemberMapper memberMapper, ObjectMapper json,
            FeishuChatArchiveVersionService archiveVersions) {
        this.groupMapper = groupMapper;
        this.kbMapper = kbMapper;
        this.folderMapper = folderMapper;
        this.docMapper = docMapper;
        this.templateMapper = templateMapper;
        this.memberMapper = memberMapper;
        this.json = json;
        this.archiveVersions = archiveVersions;
    }

    // ---------------- 分组 ----------------

    /** 列出全部自建分组。 */
    public List<KbGroupDto> listGroups() {
        return groupMapper.selectList(new LambdaQueryWrapper<KbGroupEntity>().orderByAsc(KbGroupEntity::getOrd))
                .stream().map(g -> new KbGroupDto(g.getId(), g.getName())).toList();
    }

    /** 新建自建分组。 */
    public KbGroupDto createGroup(CreateKbGroupRequest req) {
        KbGroupEntity e = new KbGroupEntity();
        e.setId("g" + System.currentTimeMillis());
        e.setName(blankOr(req.name(), "新建分组"));
        e.setOrd(nextOrd(groupMapper.selectCount(null)));
        groupMapper.insert(e);
        return new KbGroupDto(e.getId(), e.getName());
    }

    /** 重命名分组。 */
    public KbGroupDto renameGroup(String id, PatchKbGroupRequest req) {
        KbGroupEntity e = groupMapper.selectById(id);
        if (e == null) {
            throw new NotFoundException("分组不存在：" + id);
        }
        if (req.name() != null && !req.name().isBlank()) {
            e.setName(req.name().trim());
            groupMapper.updateById(e);
        }
        return new KbGroupDto(e.getId(), e.getName());
    }

    /** 删除分组；分组下的知识库回落为默认分组（group=null，前端按 g1 兜底展示）。 */
    @Transactional
    public void deleteGroup(String id) {
        if (groupMapper.selectById(id) == null) {
            throw new NotFoundException("分组不存在：" + id);
        }
        List<KbEntity> owned = kbMapper.selectList(new LambdaQueryWrapper<KbEntity>().eq(KbEntity::getGroupId, id));
        for (KbEntity kb : owned) {
            kb.setGroupId(null);
            kbMapper.updateById(kb);
        }
        groupMapper.deleteById(id);
    }

    // ---------------- 知识库 ----------------

    /** 列出全部知识库（含文件夹与其下文档 id 顺序列表），不含回收站里的；按当前登录成员的个人顺序排序。 */
    public List<KbDto> listKbs() {
        List<KbEntity> kbs = kbMapper.selectList(aliveKbs().orderByAsc(KbEntity::getOrd));
        List<KbFolderEntity> folders = folderMapper.selectList(aliveFolders().orderByAsc(KbFolderEntity::getOrd));
        List<DocEntity> docs = docMapper.selectList(new QueryWrapper<DocEntity>()
                .select("id", "folder_id", "kb_id", "author_id")
                .isNull("deleted_at")
                .isNull("archived_at")
                .orderByAsc("ord"));

        Map<String, List<String>> docIdsByFolder = docIdsByFolder(visibleDocs(docs));
        Map<String, List<KbFolderEntity>> foldersByKb = folders.stream()
                .collect(Collectors.groupingBy(KbFolderEntity::getKbId));

        List<KbEntity> visible = kbs.stream()
                .filter(kb -> access == null || access.visible(kb))
                .toList();
        List<KbEntity> ordered = applyMemberKbOrder(visible);
        return ordered.stream()
                .map(kb -> toDto(kb, foldersByKb.getOrDefault(kb.getId(), List.of()), docIdsByFolder))
                .toList();
    }

    /** 计算知识库列表轻量强 ETag（不读取任何文档正文 LOB 列）。 */
    public String kbsEtag() {
        String actor = effectiveActor();
        List<KbEntity> kbs = kbMapper.selectList(aliveKbs().orderByAsc(KbEntity::getOrd)).stream()
                .filter(kb -> access == null || access.visible(kb))
                .toList();
        List<KbFolderEntity> folders = folderMapper.selectList(aliveFolders().orderByAsc(KbFolderEntity::getOrd));
        List<DocEntity> docs = visibleDocs(docMapper.selectList(new QueryWrapper<DocEntity>()
                .select("id", "folder_id", "kb_id", "author_id", "ord")
                .isNull("deleted_at")
                .isNull("archived_at")
                .orderByAsc("ord", "id")));
        String prefOrder = (preferenceMapper != null && actor != null && !actor.isBlank())
                ? preferenceMapper.find(actor, KB_ORDER_PREFERENCE_KEY) : null;
        try {
            var md = java.security.MessageDigest.getInstance("SHA-256");
            feed(md, "kbs-v1");
            feed(md, actor);
            feed(md, prefOrder);
            for (KbEntity kb : kbs) {
                feed(md, "kb");
                feed(md, kb.getId());
                feed(md, kb.getName());
                feed(md, kb.getIcon());
                feed(md, kb.getColor());
                feed(md, Objects.toString(kb.getAuto(), ""));
                feed(md, kb.getDescription());
                feed(md, kb.getGroupId());
                feed(md, kb.getPerm());
                feed(md, kb.getOwnerId());
                feed(md, Objects.toString(kb.getOrd(), ""));
                feed(md, Objects.toString(kb.getNotes(), ""));
                feed(md, kb.getDirectoryJson());
            }
            for (KbFolderEntity f : folders) {
                feed(md, "f");
                feed(md, f.getId());
                feed(md, f.getKbId());
                feed(md, f.getName());
                feed(md, Objects.toString(f.getOrd(), ""));
            }
            for (DocEntity d : docs) {
                feed(md, "d");
                feed(md, d.getId());
                feed(md, d.getKbId());
                feed(md, d.getFolderId());
                feed(md, Objects.toString(d.getOrd(), ""));
            }
            return "\"" + java.util.HexFormat.of().formatHex(md.digest()).substring(0, 32) + "\"";
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    /**
     * 确定性知识库排序合并规则（前后端一致）：
     * 1. 保留偏好序中当前仍存在且可见的 spaceId（自动去重、忽略已删除或无权限旧 ID）；
     * 2. 新增或不在偏好序中的知识库按既有默认顺序追加到末尾。
     */
    public static List<String> mergeKbOrder(List<String> availableIds, List<String> preferredIds) {
        Set<String> available = new HashSet<>(availableIds);
        LinkedHashSet<String> merged = new LinkedHashSet<>();
        if (preferredIds != null) {
            for (String raw : preferredIds) {
                if (raw == null || raw.isBlank()) continue;
                String id = raw.trim();
                if (available.contains(id)) {
                    merged.add(id);
                }
            }
        }
        merged.addAll(availableIds);
        return List.copyOf(merged);
    }

    /** 保存当前登录成员的「我的知识库」排序偏好，严格按成员隔离且不影响其他成员。 */
    public List<String> reorderKbs(ReorderKbsRequest request, String memberId) {
        String actor = (memberId != null && !memberId.isBlank()) ? memberId
                : (access != null && !access.systemCall() ? access.actor() : null);
        if (actor == null || actor.isBlank()) {
            throw new UnauthorizedException("请登录后调整知识库顺序");
        }
        if (request == null || request.ids() == null) {
            throw new BadRequestException("知识库顺序不能为空");
        }
        if (request.ids().size() > MAX_KB_ORDER_ITEMS) {
            throw new BadRequestException("知识库顺序项数过多");
        }
        List<KbEntity> visibleNonNotes = kbMapper.selectList(new QueryWrapper<KbEntity>()
                        .select("id", "notes", "owner_id", "perm", "ord")
                        .isNull("deleted_at")
                        .orderByAsc("ord")).stream()
                .filter(kb -> !KnowledgeAccessService.isNotes(kb))
                .filter(kb -> access == null || access.visible(kb, actor))
                .toList();
        Set<String> allowedIds = visibleNonNotes.stream().map(KbEntity::getId).collect(Collectors.toSet());
        List<String> sanitized = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (String raw : request.ids()) {
            if (raw == null || raw.isBlank()) continue;
            String id = raw.trim();
            if (allowedIds.contains(id) && seen.add(id)) {
                sanitized.add(id);
            }
        }
        String serialized = write(sanitized);
        if (serialized.length() > MAX_KB_ORDER_LENGTH) {
            throw new BadRequestException("知识库顺序超出长度限制（最多 " + MAX_KB_ORDER_LENGTH + " 字符）");
        }
        if (preferenceMapper != null) {
            preferenceMapper.upsert(actor, KB_ORDER_PREFERENCE_KEY, serialized);
        }
        return mergeKbOrder(visibleNonNotes.stream().map(KbEntity::getId).toList(), sanitized);
    }

    private List<KbEntity> applyMemberKbOrder(List<KbEntity> visible) {
        if (visible.size() <= 1 || preferenceMapper == null || access == null || access.systemCall()) {
            return visible;
        }
        String member = access.actor();
        if (member == null || member.isBlank()) {
            return visible;
        }
        String raw = preferenceMapper.find(member, KB_ORDER_PREFERENCE_KEY);
        if (raw == null || raw.isBlank()) {
            return visible;
        }
        List<String> preferred = readList(raw, STRING_LIST_TYPE);
        if (preferred.isEmpty()) {
            return visible;
        }
        Map<String, KbEntity> byId = new LinkedHashMap<>();
        List<String> availableIds = new ArrayList<>(visible.size());
        for (KbEntity kb : visible) {
            byId.put(kb.getId(), kb);
            availableIds.add(kb.getId());
        }
        List<String> mergedIds = mergeKbOrder(availableIds, preferred);
        List<KbEntity> ordered = new ArrayList<>(mergedIds.size());
        for (String id : mergedIds) {
            KbEntity kb = byId.get(id);
            if (kb != null) {
                ordered.add(kb);
            }
        }
        return ordered;
    }

    /** 按 id 获取单个知识库。 */
    public KbDto getKb(String id) {
        KbEntity kb = requireKb(id);
        List<KbFolderEntity> folders = folderMapper.selectList(
                aliveFolders().eq(KbFolderEntity::getKbId, id).orderByAsc(KbFolderEntity::getOrd));
        List<DocEntity> docs = docMapper.selectList(activeDocs().select(DocEntity::getId, DocEntity::getFolderId, DocEntity::getKbId, DocEntity::getAuthorId)
                .eq(DocEntity::getKbId, id).orderByAsc(DocEntity::getOrd));
        return toDto(kb, folders, docIdsByFolder(visibleDocs(docs)));
    }

    /** 返回数据库中真实的项目关联，供跨成员入口校验历史知识库可见性。 */
    public String projectIdForKb(String id) {
        return requireKb(id).getProjectId();
    }

    /** 新建空白知识库，分组由成员按需创建。 */
    @Transactional
    public KbDto createKb(CreateKbRequest req) {
        KbEntity e = new KbEntity();
        if (access != null && (access.actor() == null || access.actor().isBlank()))
            throw new cn.wayuwa.wao.common.UnauthorizedException("新建知识库需要成员身份");
        e.setOwnerId(access == null ? null : access.actor());
        e.setId("kb" + System.currentTimeMillis());
        e.setName(req.name().trim());
        e.setIcon(blankOr(req.icon(), "ri-book-2-line"));
        e.setColor(blankOr(req.color(), "#4358D6"));
        // 历史请求字段仅为兼容保留，新知识库不再绑定项目。
        e.setProjectId(null);
        e.setAuto(false);
        e.setNotes(false);
        e.setDescription(req.desc());
        e.setGroupId(req.group());
        e.setPerm("仅自己");
        e.setOrd(nextOrd(kbMapper.selectCount(null)));
        kbMapper.insert(e);

        return toDto(e, List.of(), Map.of());
    }

    // MacSync holds the library lock and validates the configured collaborator.
    KbDto setPairPermission(String id, String owner, String expected, String next) {
        if (access == null) throw new ForbiddenException("缺少知识库权限");
        var kb = requireKb(id);
        access.requireOwner(kb);
        if (!expected.equals(next)) requireMutablePermission(kb.getId());
        var update = new com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper<KbEntity>()
                .eq(KbEntity::getId, id).eq(KbEntity::getOwnerId, owner)
                .eq(KbEntity::getPerm, expected).isNull(KbEntity::getDeletedAt)
                .set(KbEntity::getPerm, next);
        if (kbMapper.update(null, update) != 1) throw new ConflictException("权限已变化");
        return getKb(id);
    }

    private void requireMutablePermission(String id) {
        if (id.equals(kbMapper.conversationArchiveId())) throw new BadRequestException("聊天备份库仅限双人共享，不能更改权限");
    }

    /** 局部更新知识库（自动化知识库的名称与简介不可改）。 */
    public KbDto updateKb(String id, PatchKbRequest req) {
        KbEntity e = requireKb(id);
        if (access != null) access.requireOwner(e);
        boolean locked = Boolean.TRUE.equals(e.getAuto());
        if (!locked && req.name() != null && !req.name().isBlank()) {
            e.setName(req.name().trim());
        }
        if (!locked && req.desc() != null) {
            e.setDescription(req.desc());
        }
        if (req.icon() != null && !req.icon().isBlank()) {
            e.setIcon(req.icon());
        }
        if (req.color() != null && !req.color().isBlank()) {
            e.setColor(req.color());
        }
        if (req.group() != null) {
            e.setGroupId(req.group().isBlank() ? null : req.group());
        }
        boolean permChanged = req.perm() != null && !req.perm().isBlank() && !req.perm().equals(e.getPerm());
        if (permChanged) {
            requireMutablePermission(e.getId());
            if (!Set.of("仅自己", "成员可编辑").contains(req.perm())) throw new BadRequestException("不支持的知识库权限");
            e.setPerm(req.perm());
        }
        kbMapper.updateById(e);
        if (permChanged && conversationConversions != null) {
            conversationConversions.notifyNotesChanged(conversationConversions.docIdsByKb(id));
        }
        return getKb(id);
    }

    /**
     * 把知识库移入回收站，其下文件夹与文档一并标记（恢复知识库时会一起回来）。
     *
     * @param id       知识库 id
     * @param memberId 操作人 member id
     */
    @Transactional
    public void deleteKb(String id, String memberId) {
        KbEntity kb = requireKb(id);
        if (access != null) access.requireOwner(kb);
        if (KnowledgeAccessService.isNotes(kb)) {
            throw new BadRequestException("小记知识库是「新建小记」的默认落点，不能删除");
        }
        LocalDateTime now = LocalDateTime.now();
        kb.setDeletedAt(now);
        kb.setDeletedBy(memberId);
        kbMapper.updateById(kb);
        for (KbFolderEntity f : folderMapper.selectList(aliveFolders().eq(KbFolderEntity::getKbId, id))) {
            f.setDeletedAt(now);
            f.setCascadeDel(true);
            folderMapper.updateById(f);
        }
        for (DocEntity d : docMapper.selectList(aliveDocs().eq(DocEntity::getKbId, id))) {
            markDocDeleted(d, now, memberId, true);
        }
    }

    // ---------------- 文件夹 ----------------

    /** 在指定知识库下新建文件夹。 */
    public FolderDto createFolder(String kbId, CreateFolderRequest req) {
        requireEditableDirectory(requireKb(kbId));
        Long count = folderMapper.selectCount(aliveFolders().eq(KbFolderEntity::getKbId, kbId));
        KbFolderEntity e = new KbFolderEntity();
        e.setId("f" + System.currentTimeMillis());
        e.setKbId(kbId);
        e.setName(blankOr(req.name(), "新建文件夹"));
        e.setOrd(nextOrd(count));
        e.setCascadeDel(false);
        folderMapper.insert(e);
        return new FolderDto(e.getId(), e.getName(), List.of());
    }

    /**
     * 取得自动归档所需的文件夹；不存在时在指定知识库中创建一个。
     *
     * @param kbId 知识库 id
     * @param name 文件夹名称
     * @return 已存在或刚创建的文件夹
     */
    @Transactional
    public KbFolderEntity ensureAutoFolder(String kbId, String name) {
        requireEditableDirectory(lockAliveKb(kbId));
        KbFolderEntity existing = folderMapper.selectOne(aliveFolders()
                .eq(KbFolderEntity::getKbId, kbId).eq(KbFolderEntity::getName, name));
        if (existing != null) {
            return existing;
        }
        Long count = folderMapper.selectCount(aliveFolders().eq(KbFolderEntity::getKbId, kbId));
        KbFolderEntity folder = new KbFolderEntity();
        folder.setId("f" + System.currentTimeMillis());
        folder.setKbId(kbId);
        folder.setName(name);
        folder.setOrd(nextOrd(count));
        folder.setCascadeDel(false);
        folderMapper.insert(folder);
        return folder;
    }

    /** 重命名文件夹。 */
    public FolderDto renameFolder(String kbId, String folderId, PatchFolderRequest req) {
        requireEditableDirectory(requireKb(kbId));
        KbFolderEntity e = requireFolder(kbId, folderId);
        if (req.name() != null && !req.name().isBlank()) {
            e.setName(req.name().trim());
            folderMapper.updateById(e);
        }
        List<String> docIds = docMapper.selectList(aliveDocs().select(DocEntity::getId)
                        .eq(DocEntity::getFolderId, folderId).orderByAsc(DocEntity::getOrd))
                .stream().map(DocEntity::getId).toList();
        return new FolderDto(e.getId(), e.getName(), docIds);
    }

    /**
     * 把文件夹移入回收站，其下文档一并标记。
     *
     * @param kbId     所属知识库 id
     * @param folderId 文件夹 id
     * @param memberId 操作人 member id
     */
    @Transactional
    public void deleteFolder(String kbId, String folderId, String memberId) {
        requireEditableDirectory(requireKb(kbId));
        kbMapper.selectByIdForUpdate(kbId);
        KbFolderEntity folder = requireFolder(kbId, folderId);
        List<KbFolderEntity> liveFolders = folderMapper.selectList(new QueryWrapper<KbFolderEntity>()
                .select("id").isNull("deleted_at").eq("kb_id", kbId));
        List<DocEntity> liveDocs = docMapper.selectList(
                aliveDocs().select(DocEntity::getId, DocEntity::getFolderId).eq(DocEntity::getKbId, kbId));
        Map<String, String> links = directoryParents(requireKb(kbId), liveFolders, liveDocs);
        for (KbFolderEntity child : liveFolders) {
            String cursor = links.get("f:" + child.getId());
            Set<String> seen = new HashSet<>();
            while (cursor != null && !cursor.isEmpty() && seen.add(cursor)) {
                if (cursor.equals("f:" + folderId)) throw new BadRequestException("请先移出子分组，再删除当前分组");
                cursor = links.get(cursor);
            }
        }
        LocalDateTime now = LocalDateTime.now();
        folder.setDeletedAt(now);
        folder.setCascadeDel(false);
        folderMapper.updateById(folder);
        for (DocEntity d : docMapper.selectList(aliveDocs().eq(DocEntity::getFolderId, folderId))) {
            markDocDeleted(d, now, memberId, true);
        }
    }

    private KbFolderEntity requireFolder(String kbId, String folderId) {
        if (access != null) access.require(kbId);
        KbFolderEntity e = folderMapper.selectById(folderId);
        if (e == null || !e.getKbId().equals(kbId) || e.getDeletedAt() != null) {
            throw new NotFoundException("文件夹不存在：" + folderId);
        }
        return e;
    }

    private KbEntity requireKb(String id) {
        if (access != null) access.require(id);
        KbEntity kb = kbMapper.selectById(id);
        if (kb == null || kb.getDeletedAt() != null) {
            throw new NotFoundException("知识库不存在：" + id);
        }
        return kb;
    }

    // ---------------- 文档 ----------------

    /**
     * 读取轻量文档目录。普通文档明确标记正文尚未加载，必须通过详情接口读取后才能编辑。
     * 小记列表需要正文展示与全文筛选，因此单独批量读取小记，避免预取全库聊天归档正文。
     */
    public List<DocDto> listDocCatalog() {
        return catalog(true, "full", null);
    }

    /**
     * 读取轻量文档目录，支持可选小记正文裁剪模式（{@code full|markdown|excerpt}）与增量更新时间过滤。
     */
    public List<DocDto> listDocCatalog(String noteBodyMode, LocalDateTime updatedAfter) {
        return catalog(true, normalizeNoteBodyMode(noteBodyMode), updatedAfter);
    }

    List<DocDto> catalog(boolean loadNotes) {
        return catalog(loadNotes, "full", null);
    }

    private List<DocDto> catalog(boolean loadNotes, String noteBodyMode, LocalDateTime updatedAfter) {
        String mode = normalizeNoteBodyMode(noteBodyMode);
        LambdaQueryWrapper<DocEntity> entryQuery = activeDocs().select(
                DocEntity::getId, DocEntity::getKbId, DocEntity::getFolderId, DocEntity::getTitle,
                DocEntity::getAuthorId, DocEntity::getAuto, DocEntity::getSystemGenerated, DocEntity::getCreatedLabel,
                DocEntity::getUpdatedLabel, DocEntity::getCreatedAt, DocEntity::getUpdatedAt,
                DocEntity::getRev, DocEntity::getTagsJson, DocEntity::getLinksJson, DocEntity::getPageType, DocEntity::getDrawingId);
        applyUpdatedAfter(entryQuery, updatedAfter);
        List<DocEntity> entries = docMapper.selectList(entryQuery);
        List<String> noteKbIds = kbMapper.selectList(new QueryWrapper<KbEntity>()
                        .select("id", "notes").isNull("deleted_at")).stream()
                .filter(KnowledgeAccessService::isNotes).map(KbEntity::getId).toList();
        var noteQuery = activeDocs();
        if (access != null && !access.systemCall()) noteQuery.eq(DocEntity::getAuthorId, access.actor());
        if (!"full".equals(mode)) {
            noteQuery.select(
                    DocEntity::getId, DocEntity::getKbId, DocEntity::getFolderId, DocEntity::getTitle,
                    DocEntity::getAuthorId, DocEntity::getAuto, DocEntity::getSystemGenerated, DocEntity::getAutoPolishDisabled,
                    DocEntity::getCreatedLabel, DocEntity::getUpdatedLabel, DocEntity::getCreatedAt, DocEntity::getUpdatedAt,
                    DocEntity::getRev, DocEntity::getTagsJson, DocEntity::getLinksJson, DocEntity::getPageType,
                    DocEntity::getDrawingId, DocEntity::getContentMarkdown, DocEntity::getContentVersion, DocEntity::getBlocksJson);
        }
        applyUpdatedAfter(noteQuery, updatedAfter);
        Map<String, DocEntity> notes = !loadNotes || noteKbIds.isEmpty() ? Map.of()
                : docMapper.selectList(noteQuery.in(DocEntity::getKbId, noteKbIds)).stream()
                    .collect(Collectors.toMap(DocEntity::getId, doc -> doc));
        return visibleDocs(entries).stream().map(entry -> {
            DocEntity note = notes.get(entry.getId());
            if (note != null) {
                if ("full".equals(mode)) return toDtoWithBacklinks(note, List.of());
                return toProjectedNoteDto(note, mode);
            }
            return toCatalogDto(entry);
        }).toList();
    }

    /** 校验并规范化小记目录正文模式：默认 full，支持 full|markdown|excerpt。 */
    public static String normalizeNoteBodyMode(String raw) {
        if (raw == null || raw.isBlank()) return "full";
        String normalized = raw.trim().toLowerCase(java.util.Locale.ROOT);
        if (!Set.of("full", "markdown", "excerpt").contains(normalized)) {
            throw new BadRequestException("不支持的 noteBodyMode：" + raw);
        }
        return normalized;
    }

    private static void applyUpdatedAfter(LambdaQueryWrapper<DocEntity> query, LocalDateTime updatedAfter) {
        if (updatedAfter == null) return;
        query.and(q -> q.gt(DocEntity::getUpdatedAt, updatedAfter)
                .or(c -> c.isNull(DocEntity::getUpdatedAt).gt(DocEntity::getCreatedAt, updatedAfter)));
    }

    private DocDto toProjectedNoteDto(DocEntity note, String mode) {
        List<DocLinkDto> links = withoutProjectLinks(readList(note.getLinksJson(), LINKS_TYPE));
        List<String> tags = readList(note.getTagsJson(), new TypeReference<List<String>>() {});
        int contentVer = note.getContentVersion() == null ? RICH_CONTENT_VERSION : note.getContentVersion();
        List<DocBlockDto> blocks = List.of();
        RichDocContentDto content;
        if ("excerpt".equals(mode)) {
            content = new RichDocContentDto(contentVer, null, excerptOf(note, 200));
        } else {
            if (note.getContentMarkdown() != null && !note.getContentMarkdown().isBlank()) {
                content = new RichDocContentDto(contentVer, null, note.getContentMarkdown());
            } else {
                blocks = readList(note.getBlocksJson(), BLOCKS_TYPE);
                content = null;
            }
        }
        return new DocDto(note.getId(), note.getTitle(), note.getAuthorId(),
                stamp(note.getCreatedAt(), note.getCreatedLabel()), stamp(note.getUpdatedAt(), note.getUpdatedLabel()),
                note.getAuto(), links, blocks, content, List.of(), note.getKbId(), note.getFolderId(), rev(note),
                tags, false, Boolean.TRUE.equals(note.getSystemGenerated()),
                note.getPageType() == null ? "document" : note.getPageType(), note.getDrawingId(),
                Boolean.TRUE.equals(note.getAutoPolishDisabled()));
    }

    private String excerptOf(DocEntity e, int maxChars) {
        if (e.getContentMarkdown() != null && !e.getContentMarkdown().isBlank()) {
            String plain = markdownPlainText(e.getContentMarkdown()).trim();
            if (!plain.isEmpty()) {
                return plain.length() > maxChars ? plain.substring(0, maxChars) + "…" : plain;
            }
        }
        List<DocBlockDto> blocks = readList(e.getBlocksJson(), BLOCKS_TYPE);
        StringBuilder sb = new StringBuilder();
        for (DocBlockDto b : blocks) {
            String text = firstText(b);
            if (text == null || text.isBlank()) continue;
            if (!sb.isEmpty()) sb.append('\n');
            sb.append(text.trim());
            if (sb.length() > maxChars) break;
        }
        String merged = sb.toString();
        if (!merged.isEmpty()) {
            return merged.length() > maxChars ? merged.substring(0, maxChars) + "…" : merged;
        }
        return e.getTitle() == null ? "" : e.getTitle();
    }

    /** 计算文档目录轻量强 ETag（纳入 memberId、可见 kbIds、kb/kb_folder 变动、doc 聚合、doc_link 与查询参数）。 */
    public String docCatalogEtag(String noteBodyMode, LocalDateTime updatedAfter, String updatedAfterKey) {
        String mode = normalizeNoteBodyMode(noteBodyMode);
        return docsCollectionEtag("doc-catalog-v1", mode, updatedAfter, updatedAfterKey);
    }

    /** 计算文档全量列表轻量强 ETag。 */
    public String docsListEtag() {
        return docsCollectionEtag("docs-v1", "", null, "");
    }

    private String docsCollectionEtag(String prefix, String mode, LocalDateTime updatedAfter, String updatedAfterKey) {
        String actor = effectiveActor();
        List<KbEntity> kbs = kbMapper.selectList(new QueryWrapper<KbEntity>()
                .select("id", "owner_id", "perm", "notes", "ord", "deleted_at")
                .orderByAsc("id"));
        List<KbEntity> visibleKbs = kbs.stream()
                .filter(kb -> kb.getDeletedAt() == null && (access == null || access.visible(kb)))
                .toList();
        List<KbFolderEntity> folders = folderMapper.selectList(new QueryWrapper<KbFolderEntity>()
                .select("id", "kb_id", "name", "ord", "deleted_at")
                .orderByAsc("id"));
        DocMapper.DocAggregateStamp agg = docMapper.selectAggregateStamp();
        LambdaQueryWrapper<DocEntity> activeQuery = activeDocs().select(
                DocEntity::getId, DocEntity::getKbId, DocEntity::getFolderId, DocEntity::getTitle,
                DocEntity::getAuthorId, DocEntity::getOrd, DocEntity::getRev, DocEntity::getUpdatedAt,
                DocEntity::getPageType, DocEntity::getDrawingId, DocEntity::getAutoPolishDisabled)
                .orderByAsc(DocEntity::getId);
        applyUpdatedAfter(activeQuery, updatedAfter);
        List<DocEntity> activeRows = visibleDocs(docMapper.selectList(activeQuery));
        List<DocMapper.DocLinkPair> links = docMapper.selectAllDocLinks();
        try {
            var md = java.security.MessageDigest.getInstance("SHA-256");
            feed(md, prefix);
            feed(md, actor);
            feed(md, mode);
            feed(md, updatedAfterKey);
            feed(md, updatedAfter == null ? "" : updatedAfter.toString());
            for (KbEntity kb : visibleKbs) {
                feed(md, "kb");
                feed(md, kb.getId());
                feed(md, kb.getOwnerId());
                feed(md, kb.getPerm());
                feed(md, Objects.toString(kb.getNotes(), ""));
                feed(md, Objects.toString(kb.getOrd(), ""));
            }
            for (KbFolderEntity f : folders) {
                feed(md, "f");
                feed(md, f.getId());
                feed(md, f.getKbId());
                feed(md, f.getName());
                feed(md, Objects.toString(f.getOrd(), ""));
                feed(md, Objects.toString(f.getDeletedAt(), ""));
            }
            if (agg != null) {
                feed(md, "agg");
                feed(md, Long.toString(agg.totalCount()));
                feed(md, Long.toString(agg.activeCount()));
                feed(md, Long.toString(agg.revSum()));
                feed(md, Objects.toString(agg.maxUpdatedAt(), ""));
                feed(md, Objects.toString(agg.maxCreatedAt(), ""));
                feed(md, Objects.toString(agg.maxDeletedAt(), ""));
                feed(md, Objects.toString(agg.maxArchivedAt(), ""));
            }
            for (DocEntity d : activeRows) {
                feed(md, "d");
                feed(md, d.getId());
                feed(md, d.getKbId());
                feed(md, d.getFolderId());
                feed(md, d.getTitle());
                feed(md, d.getAuthorId());
                feed(md, Objects.toString(d.getOrd(), ""));
                feed(md, Integer.toString(rev(d)));
                feed(md, Objects.toString(d.getUpdatedAt(), ""));
                feed(md, d.getPageType());
                feed(md, d.getDrawingId());
                feed(md, Objects.toString(d.getAutoPolishDisabled(), ""));
            }
            if (links != null) {
                for (DocMapper.DocLinkPair pair : links) {
                    feed(md, "l");
                    feed(md, pair.sourceDocId());
                    feed(md, pair.targetDocId());
                }
            }
            return "\"" + java.util.HexFormat.of().formatHex(md.digest()).substring(0, 32) + "\"";
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    /** 计算单篇文档轻量强 ETag（先校验权限，绝不读取正文 LOB 列，且纳入反链来源变动）。 */
    public String docEtag(String id) {
        DocEntity e = docMapper.selectOne(aliveDocs()
                .eq(DocEntity::getId, id)
                .select(DocEntity::getId, DocEntity::getKbId, DocEntity::getFolderId, DocEntity::getTitle,
                        DocEntity::getAuthorId, DocEntity::getAuto, DocEntity::getSystemGenerated,
                        DocEntity::getAutoPolishDisabled, DocEntity::getCreatedLabel, DocEntity::getUpdatedLabel,
                        DocEntity::getCreatedAt, DocEntity::getUpdatedAt, DocEntity::getRev, DocEntity::getOrd,
                        DocEntity::getArchivedAt, DocEntity::getPageType, DocEntity::getDrawingId));
        if (e == null) {
            throw new NotFoundException("文档不存在：" + id);
        }
        if (access != null) {
            access.requireDocument(e);
        }
        KbEntity kb = kbMapper.selectById(e.getKbId());
        KbFolderEntity folder = e.getFolderId() == null ? null : folderMapper.selectById(e.getFolderId());
        List<DocMapper.BacklinkStampRow> rawBacklinks = docMapper.selectBacklinkSourceStamps(id);
        var visible = (access == null || access.systemCall()) ? null : access.documentFilter();
        List<String> outgoing = docMapper.selectOutgoingDocLinkTargets(id);
        try {
            var md = java.security.MessageDigest.getInstance("SHA-256");
            feed(md, "doc-v1");
            feed(md, effectiveActor());
            feed(md, e.getId());
            feed(md, e.getKbId());
            feed(md, e.getFolderId());
            feed(md, e.getTitle());
            feed(md, e.getAuthorId());
            feed(md, Objects.toString(e.getAuto(), ""));
            feed(md, Objects.toString(e.getSystemGenerated(), ""));
            feed(md, Objects.toString(e.getAutoPolishDisabled(), ""));
            feed(md, e.getCreatedLabel());
            feed(md, e.getUpdatedLabel());
            feed(md, Objects.toString(e.getCreatedAt(), ""));
            feed(md, Objects.toString(e.getUpdatedAt(), ""));
            feed(md, Integer.toString(rev(e)));
            feed(md, Objects.toString(e.getOrd(), ""));
            feed(md, Objects.toString(e.getArchivedAt(), ""));
            feed(md, e.getPageType());
            feed(md, e.getDrawingId());
            if (kb != null) {
                feed(md, "kb");
                feed(md, kb.getOwnerId());
                feed(md, kb.getPerm());
                feed(md, Objects.toString(kb.getNotes(), ""));
                feed(md, Objects.toString(kb.getDeletedAt(), ""));
            }
            if (folder != null) {
                feed(md, "f");
                feed(md, folder.getName());
                feed(md, Objects.toString(folder.getOrd(), ""));
                feed(md, Objects.toString(folder.getDeletedAt(), ""));
            }
            if (outgoing != null) {
                for (String target : outgoing) {
                    feed(md, "out");
                    feed(md, target);
                }
            }
            if (rawBacklinks != null) {
                for (DocMapper.BacklinkStampRow src : rawBacklinks) {
                    if (visible != null && !visible.test(src.kbId(), src.authorId())) continue;
                    feed(md, "bl");
                    feed(md, src.id());
                    feed(md, src.title());
                    feed(md, Objects.toString(src.rev(), ""));
                    feed(md, Objects.toString(src.updatedAt(), ""));
                }
            }
            return "\"" + java.util.HexFormat.of().formatHex(md.digest()).substring(0, 32) + "\"";
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    private String effectiveActor() {
        return access == null || access.systemCall() ? "" : Objects.toString(access.actor(), "");
    }

    private static void feed(java.security.MessageDigest md, String value) {
        if (value != null && !value.isEmpty()) {
            md.update(value.getBytes(StandardCharsets.UTF_8));
        }
        md.update((byte) 0x1f);
    }

    /** 归档目录只读元数据；打开单篇时仍通过详情接口校验权限并读取完整正文与反向链接。 */
    public List<DocDto> listArchivedDocCatalog(String kbId) {
        requireKb(kbId);
        return visibleDocs(docMapper.selectList(aliveDocs()
                .eq(DocEntity::getKbId, kbId).isNotNull(DocEntity::getArchivedAt)
                .select(DocEntity::getId, DocEntity::getKbId, DocEntity::getFolderId, DocEntity::getTitle,
                        DocEntity::getAuthorId, DocEntity::getAuto, DocEntity::getSystemGenerated,
                        DocEntity::getCreatedLabel, DocEntity::getUpdatedLabel,
                        DocEntity::getCreatedAt, DocEntity::getUpdatedAt, DocEntity::getRev,
                        DocEntity::getTagsJson, DocEntity::getLinksJson, DocEntity::getPageType, DocEntity::getDrawingId)
                .orderByDesc(DocEntity::getArchivedAt))).stream().map(this::toCatalogDto).toList();
    }

    private DocDto toCatalogDto(DocEntity entry) {
        return new DocDto(entry.getId(), entry.getTitle(), entry.getAuthorId(),
                stamp(entry.getCreatedAt(), entry.getCreatedLabel()), stamp(entry.getUpdatedAt(), entry.getUpdatedLabel()),
                entry.getAuto(), withoutProjectLinks(readList(entry.getLinksJson(), LINKS_TYPE)), List.of(), null, List.of(),
                entry.getKbId(), entry.getFolderId(), rev(entry),
                readList(entry.getTagsJson(), new TypeReference<List<String>>() {}), false,
                Boolean.TRUE.equals(entry.getSystemGenerated()), entry.getPageType() == null ? "document" : entry.getPageType(), entry.getDrawingId());
    }

    /** 列出全部日常文档（含正文与反向链接），不含回收站与归档里的。 */
    public List<DocDto> listDocs() {
        List<DocEntity> docs = visibleDocs(docMapper.selectList(activeDocs()));
        Map<String, List<DocLinkDto>> linksById = docs.stream().collect(Collectors.toMap(
                DocEntity::getId, doc -> readList(doc.getLinksJson(), LINKS_TYPE)));
        Map<String, List<DocBlockDto>> blocksById = docs.stream().collect(Collectors.toMap(
                DocEntity::getId, doc -> readList(doc.getBlocksJson(), BLOCKS_TYPE)));
        Map<String, List<BacklinkDto>> backlinks = backlinkIndex(docs,
                doc -> linksById.get(doc.getId()), doc -> snippetOf(doc, blocksById.get(doc.getId())));
        return docs.stream().map(doc -> toDtoWithBacklinks(
                doc, backlinks.getOrDefault(doc.getId(), List.of()),
                linksById.get(doc.getId()), blocksById.get(doc.getId()))).toList();
    }

    /** 列出指定知识库的归档文档，归档内容长期保留且可继续打开；反链经 doc_link 定向查询，不扫描全表正文。 */
    public List<DocDto> listArchivedDocs(String kbId) {
        requireKb(kbId);
        List<DocEntity> archived = visibleDocs(docMapper.selectList(aliveDocs()
                .eq(DocEntity::getKbId, kbId)
                .isNotNull(DocEntity::getArchivedAt)
                .orderByDesc(DocEntity::getArchivedAt)));
        if (archived.isEmpty()) {
            return List.of();
        }
        Map<String, List<BacklinkDto>> backlinks = backlinksForTargets(
                archived.stream().map(DocEntity::getId).toList());
        return archived.stream().map(doc -> toDtoWithBacklinks(doc,
                backlinks.getOrDefault(doc.getId(), List.of()))).toList();
    }

    private Map<String, List<BacklinkDto>> backlinksForTargets(List<String> targetIds) {
        if (targetIds == null || targetIds.isEmpty()) {
            return Map.of();
        }
        var visible = (access == null || access.systemCall()) ? null : access.documentFilter();
        Map<String, List<BacklinkDto>> result = new LinkedHashMap<>();
        Map<String, Set<String>> seenPerTarget = new LinkedHashMap<>();
        for (int offset = 0; offset < targetIds.size(); offset += 500) {
            List<String> batch = targetIds.subList(offset, Math.min(offset + 500, targetIds.size()));
            List<DocMapper.BacklinkSourceRow> rows = docMapper.selectBacklinkSourcesForTargets(batch);
            if (rows == null || rows.isEmpty()) continue;
            for (DocMapper.BacklinkSourceRow row : rows) {
                if (row == null || row.targetDocId() == null || row.id() == null) continue;
                if (visible != null && !visible.test(row.kbId(), row.authorId())) continue;
                if (!seenPerTarget.computeIfAbsent(row.targetDocId(), ignored -> new HashSet<>()).add(row.id())) {
                    continue;
                }
                DocEntity snippetEntity = new DocEntity();
                snippetEntity.setId(row.id());
                snippetEntity.setTitle(row.title());
                snippetEntity.setBlocksJson(row.blocksJson());
                snippetEntity.setContentMarkdown(row.contentMarkdown());
                result.computeIfAbsent(row.targetDocId(), ignored -> new ArrayList<>())
                        .add(new BacklinkDto("doc", row.id(), snippetOf(snippetEntity)));
            }
        }
        return result;
    }

    /** 仅查询未删除文档的当前版本，供高频心跳判断是否需要读取正文。 */
    public int getDocRevision(String id) {
        if (access != null && !access.systemCall()) {
            DocEntity doc = docMapper.selectAliveAccess(id);
            access.requireDocument(doc);
            return rev(doc);
        }
        Integer revision = docMapper.selectAliveRevision(id);
        if (revision == null) throw new NotFoundException("文档不存在：" + id);
        return revision;
    }

    /** 按 id 获取单篇文档。 */
    public DocDto getDoc(String id) {
        DocEntity e = requireDoc(id);
        return toDto(e);
    }

    /**
     * 新建文档：必须指定所属知识库与文件夹，实现「新建文档即关联到知识库」。
     *
     * @param req    新建请求
     * @param author 作者 member id，由服务端从当前会话推导（不接受请求体指定）
     */
    @Transactional
    public DocDto createDoc(CreateDocRequest req, String author) {
        return createDoc(req, author, null);
    }

    /** 调用方在同一事务中持有个人草图行锁。重试只返回原位置，不能借收录移动文档。 */
    DocDto collectDrawing(cn.wayuwa.wao.domain.DrawingFileEntity file, String memberId,
                          String kbId, String folderId, int revision) {
        requireEditableDirectory(requireKb(kbId));
        if (file.getDocId() != null) {
            var doc = requireDoc(file.getDocId());
            if (!kbId.equals(doc.getKbId()) || !folderId.equals(doc.getFolderId())
                    || !file.getId().equals(doc.getDrawingId()) || doc.getArchivedAt() != null)
                throw new ConflictException("该草图已存入知识库，请刷新后查看原位置");
            return toDto(doc);
        }
        if (file.getRevision() != revision)
            throw new ConflictException("草图已在其他窗口修改，请重新打开后再存入知识库");
        return createDoc(new CreateDocRequest(kbId, folderId, file.getTitle(), null, null, null, "drawing"),
                memberId, file.getId());
    }

    private DocDto createDoc(CreateDocRequest req, String author, String existingDrawingId) {
        if (noteAssetPrivacy != null) noteAssetPrivacy.requireReferencedAccess(req);
        if(noteAiManaged!=null&&author!=null&&NOTES_KB_ID.equals(req.kbId()))noteAiManaged.lockActor(author);
        KbEntity kb = requireKb(req.kbId());
        String pageType = req.pageType() == null ? "document" : req.pageType();
        if (!Set.of("document", "spreadsheet", "drawing").contains(pageType)) throw new BadRequestException("页面类型不受支持");
        if (!"document".equals(pageType) && (Boolean.TRUE.equals(kb.getNotes()) || req.templateId() != null))
            throw new BadRequestException("表格与画板请在普通知识库中创建，不能使用文档模板");
        KbFolderEntity folder = requireFolder(req.kbId(), req.folderId());
        List<DocLinkDto> links = List.of();
        List<DocBlockDto> blocks = List.of();
        RichDocContentDto content = null;
        if (req.blocks() != null && !req.blocks().isEmpty()) {
            if (StringUtils.hasText(req.templateId())) {
                throw new BadRequestException("新建文档不能同时指定模板和正文");
            }
            writeTemplateBlocks(req.blocks());
            blocks = req.blocks();
        }
        if (req.content() != null) {
            if (StringUtils.hasText(req.templateId())) {
                throw new BadRequestException("新建文档不能同时指定模板和正文");
            }
            content = checkedRichContent(req.content());
        }
        if (req.templateId() != null && !req.templateId().isBlank()) {
            DocTemplateEntity template = requireTemplate(req.templateId(), author);
            blocks = templateBlocks(template);
            content = richContentOf(template);
        }
        if ("spreadsheet".equals(pageType)) {
            if (content == null) content = KnowledgeSheetContent.empty(json);
            KnowledgeSheetContent.validate(content);
        }
        if (!"document".equals(pageType)) {
            String title = StringUtils.hasText(req.title()) ? req.title() : ("drawing".equals(pageType) ? "未命名画板" : "未命名表格");
            DocDto created = insertDoc(req.kbId(), folder.getId(), title, author, blocks, KnowledgeSheetContent.isWorkbook(content) ? null : content, links);
            DocEntity entity = requireDoc(created.id());
            entity.setPageType(pageType);
            if (KnowledgeSheetContent.isWorkbook(content)) applyRichContent(entity, content);
            if ("drawing".equals(pageType)) {
                entity.setDrawingId(existingDrawingId != null ? existingDrawingId
                        : drawingFiles.create(new cn.wayuwa.wao.dto.CreateDrawingFileRequest(title, null, null, null, req.drawingEngine()), author).id());
            }
            if (docMapper.updateById(entity) != 1) throw new ConflictException("文档已变化，请刷新后重试");
            syncDocAssetRefs(entity);
            if (entity.getDrawingId() != null) drawingFiles.linkDocument(entity.getDrawingId(), entity.getId(), author);
            return toDto(entity);
        }
        return noteSaved(insertDoc(req.kbId(), folder.getId(), req.title(), author, blocks, content, links),author,req.title(),null,true);
    }

    /**
     * 用稳定 id 幂等创建当天的「今日节奏」文档。
     *
     * <p>文档被移入回收站后仍返回原文档，上层展示恢复入口，不会生成第二篇同日文档。
     *
     * @param id 由成员与日期派生的稳定文档 id
     * @param kbId 目标知识库
     * @param folderId 目标文件夹
     * @param templateId 可选的文档模板
     * @param title 已替换日期占位符的标题
     * @param suppliedBlocks 页面上的最新草稿；空时复制模板
     * @param author 当前成员
     * @return 当天唯一文档
     */
    @Transactional
    public DocDto createDailyRhythmDoc(String id, String kbId, String folderId, String templateId,
            String title, List<DocBlockDto> suppliedBlocks, String author) {
        if (access != null) access.require(kbId, author);
        DocEntity existing = docMapper.selectById(id);
        if (existing != null) {
            if (!Objects.equals(existing.getAuthorId(), author)) {
                throw new BadRequestException("每日文档标识已被占用");
            }
            return toDto(existing);
        }
        requireKb(kbId);
        requireFolder(kbId, folderId);
        List<DocBlockDto> blocks = suppliedBlocks == null ? List.of() : suppliedBlocks;
        RichDocContentDto content = null;
        if (blocks.isEmpty() && StringUtils.hasText(templateId)) {
            DocTemplateEntity template = requireTemplate(templateId, author);
            blocks = templateBlocks(template);
            content = richContentOf(template);
        }
        return insertDoc(id, kbId, folderId, title, author, blocks, content, List.of());
    }

    /**
     * 保存每日文档设置前校验目标仍然存在，且模板属于当前成员。
     *
     * @param kbId 目标知识库
     * @param folderId 目标文件夹
     * @param templateId 可选模板
     * @param memberId 当前成员
     */
    public void validateDailyRhythmTarget(String kbId, String folderId, String templateId, String memberId) {
        if (access != null) access.require(kbId, memberId);
        requireKb(kbId);
        requireFolder(kbId, folderId);
        if (StringUtils.hasText(templateId)) {
            requireTemplate(templateId, memberId);
        }
    }

    // ---------------- 文档模板 ----------------

    /** 列出当前成员自己的模板，供新建文档和模板管理共同使用。 */
    public List<DocTemplateDto> listTemplates(String memberId) {
        return templateMapper.selectList(new LambdaQueryWrapper<DocTemplateEntity>()
                        .eq(DocTemplateEntity::getCreatedBy, memberId)
                        .orderByAsc(DocTemplateEntity::getOrd, DocTemplateEntity::getCreatedAt))
                .stream().map(this::toTemplateDto).toList();
    }

    /** 把现有文档的当前正文快照另存为当前成员的模板。 */
    @Transactional
    public DocTemplateDto createTemplate(CreateDocTemplateRequest req, String memberId) {
        String name = checkedTemplateName(req.name());
        String description = checkedTemplateDescription(req.description() == null ? "" : req.description());
        DocEntity source = requireDoc(req.sourceDocId());
        // V71 使用 DATETIME（秒精度）；返回值与落库值保持同一精度，才能作为后续 CAS 版本。
        LocalDateTime now = LocalDateTime.now().withNano(0);
        DocTemplateEntity template = new DocTemplateEntity();
        template.setId("dt" + UUID.randomUUID().toString().replace("-", "").substring(0, 30));
        template.setName(name);
        template.setDescription(description);
        template.setBlocksJson(req.blocks() == null
                ? writeSourceTemplateBlocks(source.getBlocksJson())
                : writeTemplateBlocks(req.blocks()));
        if (req.content() != null) applyRichContent(template, req.content());
        else if (req.blocks() == null) {
            template.setContentJson(source.getContentJson());
            template.setContentMarkdown(source.getContentMarkdown());
            template.setContentVersion(source.getContentVersion());
        }
        template.setSourceDocId(source.getId());
        template.setCreatedBy(memberId);
        template.setCreatedAt(now);
        template.setUpdatedAt(now);
        template.setOrd(nextOrd(templateMapper.selectCount(new LambdaQueryWrapper<DocTemplateEntity>()
                .eq(DocTemplateEntity::getCreatedBy, memberId))));
        templateMapper.insert(template);
        return toTemplateDto(template);
    }

    /** 修改当前成员模板的名称、说明与正文快照。 */
    @Transactional
    public DocTemplateDto updateTemplate(String id, PatchDocTemplateRequest req, String memberId) {
        DocTemplateEntity template = requireTemplate(id, memberId);
        LocalDateTime expectedUpdatedAt = checkedTemplateVersion(req.expectedUpdatedAt());
        if (!expectedUpdatedAt.equals(template.getUpdatedAt())) {
            throw new ConflictException("模板已被其他窗口更新，请刷新后再决定是否覆盖");
        }
        String name = req.name() == null ? template.getName() : checkedTemplateName(req.name());
        String description = req.description() == null
                ? template.getDescription()
                : checkedTemplateDescription(req.description());
        String blocksJson = req.blocks() == null
                ? template.getBlocksJson()
                : writeTemplateBlocks(req.blocks());
        if (req.content() != null) applyRichContent(template, req.content());
        else if (req.blocks() != null) applyRichContent(template, null);
        LocalDateTime nextUpdatedAt = LocalDateTime.now().withNano(0);
        if (!nextUpdatedAt.isAfter(expectedUpdatedAt)) {
            // DATETIME 只有秒精度；快速连续保存也必须生成不同版本，否则 CAS 会失去作用。
            nextUpdatedAt = expectedUpdatedAt.plusSeconds(1);
        }
        template.setName(name);
        template.setDescription(description);
        template.setBlocksJson(blocksJson);
        template.setUpdatedAt(nextUpdatedAt);
        if (templateMapper.updateIfUnchanged(template, expectedUpdatedAt) != 1) {
            throw new ConflictException("模板已被其他窗口更新，请刷新后再决定是否覆盖");
        }
        return toTemplateDto(template);
    }

    /** 删除当前成员自己的模板；由模板创建的文档不受影响。 */
    public void deleteTemplate(String id, String memberId) {
        requireTemplate(id, memberId);
        templateMapper.deleteById(id);
    }

    private DocTemplateEntity requireTemplate(String id, String memberId) {
        DocTemplateEntity template = templateMapper.selectById(id);
        if (template == null || !Objects.equals(template.getCreatedBy(), memberId)) {
            throw new NotFoundException("文档模板不存在：" + id);
        }
        return template;
    }

    private List<DocBlockDto> templateBlocks(DocTemplateEntity template) {
        return readList(template.getBlocksJson(), BLOCKS_TYPE);
    }

    /** 校验模板正文的块数与序列化大小，避免无界 JSON 写入数据库。 */
    private String writeTemplateBlocks(List<DocBlockDto> blocks) {
        if (blocks.size() > MAX_TEMPLATE_BLOCK_COUNT) {
            throw new BadRequestException("模板正文不能超过 5000 个块");
        }
        String json = write(blocks);
        if (json.length() > MAX_TEMPLATE_BLOCKS_JSON_LENGTH) {
            throw new BadRequestException("模板正文不能超过 1000000 个字符");
        }
        return json;
    }

    /** 另存模板时也约束来源文档，先看原始长度再解析，避免超大 JSON 占用额外内存。 */
    private String writeSourceTemplateBlocks(String blocksJson) {
        if (blocksJson != null && blocksJson.length() > MAX_TEMPLATE_BLOCKS_JSON_LENGTH) {
            throw new BadRequestException("模板正文不能超过 1000000 个字符");
        }
        return writeTemplateBlocks(readList(blocksJson, BLOCKS_TYPE));
    }

    private String checkedTemplateName(String value) {
        if (value == null || value.isBlank()) {
            throw new BadRequestException("模板名称不能为空");
        }
        String name = value.trim();
        if (name.length() > MAX_TEMPLATE_NAME_LENGTH) {
            throw new BadRequestException("模板名称不能超过 128 个字符");
        }
        return name;
    }

    private String checkedTemplateDescription(String value) {
        String description = value.trim();
        if (description.length() > MAX_TEMPLATE_DESCRIPTION_LENGTH) {
            throw new BadRequestException("模板说明不能超过 512 个字符");
        }
        return description;
    }

    private LocalDateTime checkedTemplateVersion(String value) {
        if (value == null || value.isBlank()) {
            throw new BadRequestException("模板版本不能为空");
        }
        try {
            return java.time.OffsetDateTime.parse(value)
                    .atZoneSameInstant(java.time.ZoneId.of("Asia/Shanghai"))
                    .toLocalDateTime();
        } catch (RuntimeException offsetException) {
            try {
                // 兼容尚未带时区的早期客户端；服务端当前响应统一为 ISO_OFFSET_DATE_TIME。
                return LocalDateTime.parse(value);
            } catch (RuntimeException localException) {
                throw new BadRequestException("模板版本格式不合法");
            }
        }
    }

    private DocTemplateDto toTemplateDto(DocTemplateEntity template) {
        return new DocTemplateDto(template.getId(), template.getName(), template.getDescription(),
                templateBlocks(template), richContentOf(template), template.getSourceDocId(), iso(template.getCreatedAt()),
                iso(template.getUpdatedAt()));
    }

    /**
     * 原子保存知识库完整文档树顺序。
     *
     * <p>请求必须且只能包含知识库当前全部文档一次，避免并发或前端缺陷把遗漏文档静默丢出树。
     */
    @Transactional
    public void reorderDocs(String kbId, ReorderDocsRequest request) {
        KbEntity orderingKb = requireKb(kbId);
        requireEditableDirectory(orderingKb);
        if (!directoryOverrides(orderingKb).isEmpty()) throw new ConflictException("此知识库已使用多级目录，请刷新并通过目录节点移动");
        if (request == null || request.folders() == null) {
            throw new BadRequestException("文档顺序不能为空");
        }
        List<KbFolderEntity> folders = folderMapper.selectList(new QueryWrapper<KbFolderEntity>()
                .select("id").isNull("deleted_at").eq("kb_id", kbId));
        Set<String> validFolderIds = folders.stream().map(KbFolderEntity::getId).collect(Collectors.toSet());
        List<DocEntity> docs = docMapper.selectList(
                activeDocs().select(DocEntity::getId, DocEntity::getFolderId, DocEntity::getOrd).eq(DocEntity::getKbId, kbId));
        Map<String, DocEntity> docById = docs.stream().collect(Collectors.toMap(DocEntity::getId, d -> d));
        Set<String> seenFolders = new HashSet<>();
        Set<String> seenDocs = new HashSet<>();
        List<DocEntity> orderedDocs = new ArrayList<>(docs.size());

        for (ReorderDocsRequest.FolderOrder order : request.folders()) {
            if (order == null || !validFolderIds.contains(order.folderId()) || !seenFolders.add(order.folderId())) {
                throw new BadRequestException("文档顺序包含无效或重复的文件夹");
            }
            List<String> docIds = order.docIds() == null ? List.of() : order.docIds();
            for (int index = 0; index < docIds.size(); index++) {
                String docId = docIds.get(index);
                DocEntity doc = docById.get(docId);
                if (doc == null || !seenDocs.add(docId)) {
                    throw new BadRequestException("文档顺序包含无效或重复的文档");
                }
                doc.setFolderId(order.folderId());
                doc.setOrd(index + 1);
                orderedDocs.add(doc);
            }
        }
        if (!seenFolders.equals(validFolderIds) || !seenDocs.equals(docById.keySet())) {
            throw new BadRequestException("文档顺序必须包含当前知识库的全部文件夹和文档");
        }
        if (!orderedDocs.isEmpty() && docMapper.updateTreeOrders(kbId, orderedDocs) != orderedDocs.size()) {
            throw new ConflictException("文档树已在其他页面更新，请刷新后重试");
        }
    }

    /**
     * 新建一条小记：不需要选知识库，一律落到小记知识库中「按创建人命名」的文件夹。
     *
     * <p>过去所有人的小记都堆在同一个「小记」文件夹里，谁记的看不出来。现在按作者分文件夹
     * （娃哥的进「娃哥」、娃弟的进「娃弟」），文件夹没有就地建一个；作者查不到成员记录时
     * 仍然回落到默认的「小记」文件夹，保证入口不会因为账号异常而失败。
     *
     * <p>小记知识库若被误删或库里还没有（老库升级），这里会补建一个，保证入口永远可用。
     *
     * @param req    小记内容
     * @param author 作者 member id
     * @return 新建的小记文档
     */
    @Transactional
    public DocDto createNote(CreateNoteRequest req, String author) {
        return createNote("d" + System.currentTimeMillis(), req, author);
    }

    /**
     * 用客户端提供的稳定 id 幂等创建小记。
     *
     * <p>第一次请求已落库但响应丢失时，仅相同创建请求可重放，返回当前文档且不覆盖 AI 或用户编辑。
     * 不同请求使用已占用 id 时明确拒绝，让新建入口保留草稿并更换 id。修改已有小记必须走版本检查。
     * 升级前没有创建回执的记录只接受与当前正文一致的重试；旧 createOnly 调用仍只读返回。
     *
     * @param id     客户端草稿持有的文档 id
     * @param req    小记内容
     * @param author 作者 member id
     * @return 新建或安全重放后的同一篇小记
     */
    @Transactional
    public DocDto createNote(String id, CreateNoteRequest req, String author) {
        if (noteAssetPrivacy != null) noteAssetPrivacy.requireReferencedAccess(req);
        if (id == null || !CLIENT_DOC_ID.matcher(id).matches()) {
            throw new BadRequestException("小记文档 id 不合法");
        }
        List<String> tags = req.tags() == null ? null : NoteTagService.normalize(req.tags());
        if (!StringUtils.hasText(author)) throw new ForbiddenException("小记需要成员身份");
        if (noteAiManaged != null) noteAiManaged.lockActor(author);
        DocEntity existing = docMapper.selectById(id);
        if (existing != null) {
            if (existing.getDeletedAt() != null || !NOTES_KB_ID.equals(existing.getKbId())
                    || !Objects.equals(author, existing.getAuthorId())) {
                throw new BadRequestException("小记文档 id 已被占用");
            }
            Boolean replay = noteOriginal == null ? null : noteOriginal.matchesCreation(author,id,req);
            if (replay != null) {
                if (!replay) throw new BadRequestException("小记文档 id 已被占用");
                registerSourceConversation(author, existing.getId(), req.sourceConversation());
                return toDto(existing);
            }
            if (Boolean.TRUE.equals(req.createOnly())) {
                registerSourceConversation(author, existing.getId(), req.sourceConversation());
                return toDto(existing);
            }
            List<DocBlockDto> blocks = req.blocks() == null ? List.of() : req.blocks();
            RichDocContentDto content = req.content() == null ? null : checkedRichContent(req.content());
            String title = blankOr(req.title(), titleFrom(content, blocks));
            String blocksJson = write(blocks);
            String tagsJson = tags == null ? existing.getTagsJson() : write(tags);
            boolean systemGenerated = req.systemGenerated() == null
                    ? Boolean.TRUE.equals(existing.getSystemGenerated()) : req.systemGenerated();
            boolean changed = !Objects.equals(tagsJson, existing.getTagsJson())
                    || systemGenerated != Boolean.TRUE.equals(existing.getSystemGenerated())
                    || !Objects.equals(title, existing.getTitle())
                    || !Objects.equals(blocksJson, existing.getBlocksJson())
                    || !sameRichContent(existing, content);
            if (changed) {
                throw new BadRequestException("小记文档 id 已被占用");
            }
            registerSourceConversation(author, existing.getId(), req.sourceConversation());
            return toDto(existing);
        }
        KbEntity kb = notesKb();
        KbFolderEntity folder = authorFolder(kb.getId(), author);
        List<DocBlockDto> blocks = req.blocks() == null ? List.of() : req.blocks();
        RichDocContentDto content = req.content() == null ? null : checkedRichContent(req.content());
        DocDto doc = insertDoc(id, kb.getId(), folder.getId(), blankOr(req.title(), titleFrom(content, blocks)),
                author, blocks, content, List.of(), tags, Boolean.TRUE.equals(req.systemGenerated()),
                Boolean.TRUE.equals(req.autoPolishDisabled()));
        if (noteOriginal != null) noteOriginal.recordCreation(author,id,req);
        registerSourceConversation(author, doc.id(), req.sourceConversation());
        return noteSaved(doc,author,req.title(),req,true);
    }

    private void registerSourceConversation(String author, String docId, CreateNoteRequest.SourceConversation source) {
        if (conversationConversions == null || source == null || !StringUtils.hasText(source.roomId())
                || source.seqs() == null || source.seqs().isEmpty()) {
            return;
        }
        conversationConversions.recordBatch(author, source.roomId().trim(), source.seqs(), "note", docId, "active", null);
    }

    /** 保留历史存储目录，实际授权始终使用每篇小记的作者。 */
    private KbFolderEntity authorFolder(String kbId, String author) {
        MemberEntity member = author == null || author.isBlank() ? null : memberMapper.selectById(author);
        if (member == null || member.getName() == null || member.getName().isBlank()) {
            return notesFolder(kbId);
        }
        String name = member.getName().trim();
        KbFolderEntity existing = folderMapper.selectList(aliveFolders()
                .eq(KbFolderEntity::getKbId, kbId).eq(KbFolderEntity::getName, name))
                .stream().findFirst().orElse(null);
        if (existing != null) {
            return existing;
        }
        KbFolderEntity folder = new KbFolderEntity();
        folder.setId("kb-notes-" + member.getId());
        folder.setKbId(kbId);
        folder.setName(name);
        folder.setOrd(nextOrd(folderMapper.selectCount(aliveFolders().eq(KbFolderEntity::getKbId, kbId))));
        folder.setCascadeDel(false);
        folder.setDeletedAt(null);
        // 同名文件夹被删进回收站过，id 会撞上，这时候复用那条记录并恢复出来。
        if (folderMapper.selectById(folder.getId()) == null) {
            folderMapper.insert(folder);
        } else {
            folderMapper.updateById(folder);
        }
        return folder;
    }

    /** 返回小记知识库（不存在或已被删则重建）。 */
    @Transactional
    public KbEntity notesKb() {
        KbEntity kb = kbMapper.selectList(aliveKbs().eq(KbEntity::getNotes, true)).stream().findFirst().orElse(null);
        if (kb != null) {
            return kb;
        }
        KbEntity existing = kbMapper.selectById(NOTES_KB_ID);
        kb = existing != null ? existing : new KbEntity();
        kb.setId(NOTES_KB_ID);
        kb.setName("小记");
        kb.setIcon("ri-sticky-note-line");
        kb.setColor("#7A5CC6");
        kb.setAuto(false);
        kb.setNotes(true);
        kb.setDescription("随手记下的想法与片段，不用先想清楚该放进哪个知识库。");
        kb.setPerm(blankOr(kb.getPerm(), "仅自己"));
        kb.setOrd(0);
        kb.setDeletedAt(null);
        kb.setDeletedBy(null);
        if (existing != null) {
            kbMapper.updateById(kb);
        } else {
            kbMapper.insert(kb);
        }
        return kb;
    }

    /**
     * 返回系统管理的点子资产库。固定 id 是身份，不按名称猜测，因而不会误复用用户同名知识库。
     */
    @Transactional
    public KbEntity ideaAssetKb() {
        KbEntity existing = kbMapper.selectById(IDEA_ASSET_KB_ID);
        KbEntity kb = existing == null ? new KbEntity() : existing;
        kb.setId(IDEA_ASSET_KB_ID);
        kb.setName("点子资产库");
        kb.setIcon("ri-lightbulb-flash-line");
        kb.setColor("#D99A2B");
        kb.setAuto(true);
        kb.setNotes(false);
        kb.setDescription("由点子库沉淀的调研、方案、会议、验证与放弃报告；团队成员可继续编辑。");
        kb.setPerm("成员可编辑");
        kb.setOrd(1);
        kb.setDeletedAt(null);
        kb.setDeletedBy(null);
        if (existing == null) kbMapper.insert(kb); else kbMapper.updateById(kb);
        return kb;
    }

    /** 为一个点子建立稳定文件夹；标题变化不会打断关联。 */
    @Transactional
    public KbFolderEntity ideaFolder(String ideaId, String title) {
        ideaAssetKb();
        String id = "if-" + ideaId;
        KbFolderEntity existing = folderMapper.selectById(id);
        KbFolderEntity folder = existing == null ? new KbFolderEntity() : existing;
        folder.setId(id);
        folder.setKbId(IDEA_ASSET_KB_ID);
        folder.setName(blankOr(title, "未命名点子") + " · " + ideaId.substring(Math.max(0, ideaId.length() - 6)));
        folder.setOrd(nextOrd(folderMapper.selectCount(aliveFolders().eq(KbFolderEntity::getKbId, IDEA_ASSET_KB_ID))));
        folder.setCascadeDel(false);
        folder.setDeletedAt(null);
        if (existing == null) folderMapper.insert(folder); else folderMapper.updateById(folder);
        return folder;
    }

    /** 新建一篇可继续编辑的点子资产文档；每次调研都创建新文档，不覆盖人工修改。 */
    @Transactional
    public DocDto createIdeaDocument(String ideaId, String ideaTitle, String title, String content, String author) {
        KbFolderEntity folder = ideaFolder(ideaId, ideaTitle);
        List<DocBlockDto> blocks = ideaBlocks(ideaTitle, content);
        return insertDoc(IDEA_ASSET_KB_ID, folder.getId(), title, author, blocks);
    }

    /**
     * 幂等保存一份聊天复盘；固定知识库和运行派生文档 id 避免 worker 接管时重复沉淀。
     */
    @Transactional
    public DocDto saveChatReviewReport(String runId, String title,
            cn.wayuwa.wao.dto.ChatReviewReportDto report, String reportUrl, String author) {
        KbEntity existingKb = kbMapper.selectById(CHAT_REVIEW_KB_ID);
        KbEntity kb = existingKb == null ? new KbEntity() : existingKb;
        kb.setId(CHAT_REVIEW_KB_ID);
        kb.setName("聊天复盘");
        kb.setIcon("ri-chat-history-line");
        kb.setColor("#4D6BDE");
        kb.setAuto(true);
        kb.setNotes(false);
        kb.setDescription("由 WAO 共享聊天中的真实消息生成；每份报告保留讨论过程、方向、结论、建议与公开报告入口。");
        kb.setPerm("成员可编辑");
        kb.setOrd(2);
        kb.setDeletedAt(null);
        kb.setDeletedBy(null);
        if (existingKb == null) kbMapper.insert(kb); else kbMapper.updateById(kb);

        KbFolderEntity existingFolder = folderMapper.selectById(CHAT_REVIEW_FOLDER_ID);
        KbFolderEntity folder = existingFolder == null ? new KbFolderEntity() : existingFolder;
        folder.setId(CHAT_REVIEW_FOLDER_ID);
        folder.setKbId(CHAT_REVIEW_KB_ID);
        folder.setName("复盘报告");
        folder.setOrd(1);
        folder.setCascadeDel(false);
        folder.setDeletedAt(null);
        if (existingFolder == null) folderMapper.insert(folder); else folderMapper.updateById(folder);

        List<DocBlockDto> blocks = List.of(
                new DocBlockDto("AI 依据所选共享聊天消息生成；模型输出已经过字段、引用和外链校验。公开报告：" + reportUrl,
                        null, null, null, null),
                new DocBlockDto(null, "讨论过程", null, null, null, 2),
                new DocBlockDto(null, null, report.discussionProcess(), null, null),
                new DocBlockDto(null, "讨论方向", null, null, null, 2),
                new DocBlockDto(null, null, report.discussionDirections(), null, null),
                new DocBlockDto(null, "讨论结论", null, null, null, 2),
                new DocBlockDto(null, null, report.conclusions(), null, null),
                new DocBlockDto(null, "后续建议", null, null, null, 2),
                new DocBlockDto(null, null, report.recommendations(), null, null));
        String docId = "crd-" + runId;
        DocEntity existingDoc = docMapper.selectById(docId);
        if (existingDoc == null) {
            insertDoc(docId, CHAT_REVIEW_KB_ID, CHAT_REVIEW_FOLDER_ID, title, author, blocks);
            existingDoc = docMapper.selectById(docId);
        }
        existingDoc.setKbId(CHAT_REVIEW_KB_ID);
        existingDoc.setFolderId(CHAT_REVIEW_FOLDER_ID);
        existingDoc.setTitle(title);
        existingDoc.setAuthorId(blankOr(author, "auto"));
        existingDoc.setAuto(true);
        existingDoc.setBlocksJson(write(blocks));
        applyRichContent(existingDoc, null);
        existingDoc.setLinksJson("[]");
        existingDoc.setDeletedAt(null);
        existingDoc.setDeletedBy(null);
        existingDoc.setCascadeDel(false);
        existingDoc.setRev(rev(existingDoc) + 1);
        existingDoc.setUpdatedAt(LocalDateTime.now());
        docMapper.updateContentSnapshot(existingDoc);
        syncDocAssetRefs(existingDoc);
        syncDocLinks(docId, List.of(), true);
        return toDto(existingDoc);
    }

    /** 兼容旧客户端入口；文档只通过具体任务关联，不再创建项目知识库。 */
    public DocDto ensureProjectBrief(ProjectDto project, String author) {
        throw new BadRequestException("项目不再直接关联文档，请在知识库创建文档后关联到具体任务");
    }

    /** 把旧点子的完整历史沉淀到独立的点子资产库；稳定 id 保证重复归并不产生副本。 */
    @Transactional
    public DocDto ensureIdeaArchive(ProjectDto project, IdeaDto idea, String author) {
        String id = stableDocId("idea-archive", idea.id());
        DocEntity existing = docMapper.selectById(id);
        if (existing != null) {
            existing.setDeletedAt(null);
            existing.setCascadeDel(false);
            docMapper.updateById(existing);
            return toDto(existing);
        }
        KbFolderEntity folder = ideaFolder(idea.id(), idea.title());
        StringBuilder content = new StringBuilder();
        content.append("## 原始想法\n\n").append(blankOr(idea.rawIdea(), "未填写"));
        content.append("\n\n## 要解决的问题\n\n").append(blankOr(idea.problem(), "未填写"));
        content.append("\n\n## 期望结果\n\n").append(blankOr(idea.targetOutcome(), "未填写"));
        if (!idea.iterations().isEmpty()) {
            content.append("\n\n## 历史迭代\n");
            for (IdeaDto.Iteration iteration : idea.iterations()) {
                content.append("\n- ").append(iteration.objective()).append(" · ").append(iteration.status());
                if (StringUtils.hasText(iteration.feedback())) content.append(" · 反馈：").append(iteration.feedback());
                if (StringUtils.hasText(iteration.reportUrl())) content.append(" · 报告：").append(iteration.reportUrl());
            }
        }
        if (idea.detail().activity() != null && !idea.detail().activity().isEmpty()) {
            content.append("\n\n## 历史活动\n");
            for (IdeaDto.Activity activity : idea.detail().activity()) {
                content.append("\n- ").append(activity.at()).append(" · ").append(activity.action());
            }
        }
        return insertDoc(id, folder.getKbId(), folder.getId(), "原始点子与迭代历史 · " + idea.title(), author,
                ideaBlocks(idea.title(), content.toString()), List.of());
    }

    private static String stableDocId(String namespace, String value) {
        return UUID.nameUUIDFromBytes((namespace + ":" + value).getBytes(StandardCharsets.UTF_8))
                .toString().replace("-", "");
    }

    /** 把调研 Markdown 的常用结构转成 WAO 原生块，文档打开后仍可逐块编辑。 */
    private static List<DocBlockDto> ideaBlocks(String ideaTitle, String content) {
        List<DocBlockDto> blocks = new ArrayList<>();
        blocks.add(new DocBlockDto("点子资产 · " + ideaTitle, null, null, null, null));
        List<String> bullets = new ArrayList<>();
        for (String raw : (content == null ? "" : content.trim()).split("\\R")) {
            String line = raw.trim();
            if (line.startsWith("- ") || line.startsWith("* ")) {
                bullets.add(line.substring(2).trim());
                continue;
            }
            if (!bullets.isEmpty()) {
                blocks.add(new DocBlockDto(null, null, null, List.copyOf(bullets), null));
                bullets.clear();
            }
            if (line.isBlank()) continue;
            int heading = 0;
            while (heading < line.length() && heading < 6 && line.charAt(heading) == '#') heading++;
            if (heading > 0 && heading < line.length() && Character.isWhitespace(line.charAt(heading))) {
                blocks.add(new DocBlockDto(null, line.substring(heading).trim(), null, null, null,
                        Math.max(1, Math.min(heading, 6))));
            } else if (line.startsWith("> ")) {
                blocks.add(new DocBlockDto(null, null, null, null, List.of(line.substring(2).trim())));
            } else {
                blocks.add(new DocBlockDto(null, null, line, null, null));
            }
        }
        if (!bullets.isEmpty()) blocks.add(new DocBlockDto(null, null, null, List.copyOf(bullets), null));
        if (blocks.size() == 1) blocks.add(new DocBlockDto(null, null, "", null, null));
        return blocks;
    }

    /**
     * 小记知识库的兜底文件夹（作者不明时用）。
     *
     * <p>必须按固定 id 定位，不能取「第一个文件夹」：库里现在还有按成员名建的文件夹，
     * 取第一个会把匿名小记塞进某个人的文件夹里。
     */
    private KbFolderEntity notesFolder(String kbId) {
        KbFolderEntity alive = folderMapper.selectList(aliveFolders().eq(KbFolderEntity::getKbId, kbId)
                .eq(KbFolderEntity::getId, NOTES_FOLDER_ID)).stream().findFirst().orElse(null);
        if (alive != null) {
            return alive;
        }
        KbFolderEntity folder;
        KbFolderEntity existing = folderMapper.selectById(NOTES_FOLDER_ID);
        folder = existing != null ? existing : new KbFolderEntity();
        folder.setId(NOTES_FOLDER_ID);
        folder.setKbId(kbId);
        folder.setName("小记");
        folder.setOrd(1);
        folder.setCascadeDel(false);
        folder.setDeletedAt(null);
        if (existing != null) {
            folderMapper.updateById(folder);
        } else {
            folderMapper.insert(folder);
        }
        return folder;
    }

    private DocDto insertDoc(String kbId, String folderId, String title, String author, List<DocBlockDto> blocks) {
        return insertDoc(kbId, folderId, title, author, blocks, List.of());
    }

    private DocDto insertDoc(String kbId, String folderId, String title, String author, List<DocBlockDto> blocks,
            List<DocLinkDto> links) {
        return insertDoc("d" + UUID.randomUUID().toString().replace("-", "").substring(0, 31),
                kbId, folderId, title, author, blocks, null, links);
    }

    private DocDto insertDoc(String kbId, String folderId, String title, String author, List<DocBlockDto> blocks,
            RichDocContentDto content, List<DocLinkDto> links) {
        return insertDoc("d" + UUID.randomUUID().toString().replace("-", "").substring(0, 31),
                kbId, folderId, title, author, blocks, content, links);
    }

    private DocDto insertDoc(String id, String kbId, String folderId, String title, String author,
            List<DocBlockDto> blocks) {
        return insertDoc(id, kbId, folderId, title, author, blocks, null, List.of());
    }

    private DocDto insertDoc(String id, String kbId, String folderId, String title, String author,
            List<DocBlockDto> blocks, List<DocLinkDto> links) {
        return insertDoc(id, kbId, folderId, title, author, blocks, null, links);
    }

    private DocDto insertDoc(String id, String kbId, String folderId, String title, String author,
            List<DocBlockDto> blocks, RichDocContentDto content, List<DocLinkDto> links) {
        return insertDoc(id, kbId, folderId, title, author, blocks, content, links, null);
    }

    private DocDto insertDoc(String id, String kbId, String folderId, String title, String author,
            List<DocBlockDto> blocks, RichDocContentDto content, List<DocLinkDto> links, List<String> tags) {
        return insertDoc(id, kbId, folderId, title, author, blocks, content, links, tags, false, false);
    }

    private DocDto insertDoc(String id, String kbId, String folderId, String title, String author,
            List<DocBlockDto> blocks, RichDocContentDto content, List<DocLinkDto> links, List<String> tags,
            boolean systemGenerated, boolean autoPolishDisabled) {
        Long count = docMapper.selectCount(aliveDocs().eq(DocEntity::getFolderId, folderId));
        LocalDateTime now = LocalDateTime.now();

        DocEntity e = new DocEntity();
        e.setId(id);
        e.setKbId(kbId);
        e.setFolderId(folderId);
        e.setTitle(blankOr(title, ""));
        e.setAuthorId(blankOr(author, "wg"));
        e.setAuto(false);
        e.setSystemGenerated(systemGenerated);
        e.setAutoPolishDisabled(autoPolishDisabled);
        e.setCreatedAt(now);
        e.setUpdatedAt(now);
        e.setRev(1);
        e.setCascadeDel(false);
        e.setBlocksJson(write(blocks));
        applyRichContent(e, content);
        e.setLinksJson(write(links));
        e.setTagsJson(tags == null ? null : write(tags));
        e.setOrd(nextOrd(count));
        if (noteAssetPrivacy != null) noteAssetPrivacy.requireReferencedAccess(
                List.of(blankOr(e.getBlocksJson(), ""), blankOr(e.getContentJson(), ""), blankOr(e.getContentMarkdown(), "")));
        docMapper.insert(e);
        syncDocAssetRefs(e);
        syncDocLinks(e.getId(), links, false);
        discoverySaved(e, NoteAiManagedService.derived()?"AI_DERIVED":"USER");
        return toDto(e);
    }

    /**
     * 自动化写入一篇文档：同一知识库 / 文件夹下标题相同的文档直接覆盖正文，否则新建。
     *
     * <p>「按标题覆盖」是给每天一篇的沉淀任务用的 —— 同一天补跑一次只该更新那一篇，
     * 不该在知识库里堆出一串同名文档。作者记为 {@code auto}，前端会显示成「自动化」。
     *
     * @param kbId     目标知识库 id
     * @param folderId 目标文件夹 id
     * @param title    文档标题（同时也是幂等键）
     * @param blocks   正文块
     * @return 新建或更新后的文档
     */
    @Transactional
    public DocDto upsertAutoDoc(String kbId, String folderId, String title, List<DocBlockDto> blocks) {
        requireEditableDirectory(lockAliveKb(kbId));
        KbFolderEntity folder = requireFolder(kbId, folderId);
        DocEntity existing = docMapper.selectList(aliveDocs()
                        .eq(DocEntity::getFolderId, folder.getId()).eq(DocEntity::getTitle, title))
                .stream().findFirst().orElse(null);
        if (existing == null) {
            DocDto created = insertDoc(kbId, folder.getId(), title, "auto", blocks);
            DocEntity inserted = requireDoc(created.id());
            inserted.setAuto(true);
            docMapper.updateById(inserted);
            return toDto(inserted);
        }
        if (existing.getAutoSyncScope() != null && !existing.getAutoSyncScope().isBlank()
                && existing.getAutoSyncDate() != null) {
            throw new ConflictException("该文档已绑定稳定归档身份，必须使用带版本的同步路径");
        }
        existing.setBlocksJson(write(blocks));
        applyRichContent(existing, null);
        existing.setAuto(true);
        existing.setRev(rev(existing) + 1);
        existing.setUpdatedAt(LocalDateTime.now());
        docMapper.updateContentSnapshot(existing);
        syncDocAssetRefs(existing);
        return toDto(existing);
    }

    /**
     * 按稳定来源与自然日幂等覆盖自动归档，并用数据库签发版本拒绝旧快照晚到。
     *
     * <p>V77 会根据迁移当时的唯一群配置回填旧文档身份，保留原文档 id 和链接。
     * 运行时不会猜测尚未标记的文档属于哪个群；切换群后同日会建立独立文档。
     *
     * @param kbId 目标知识库 id
     * @param folderId 目标文件夹 id
     * @param title 文档标题
     * @param blocks 正文块
     * @param syncScope 稳定来源标识（飞书群聊使用 chat_id）
     * @param syncDate 归档自然日
     * @param syncVersion 抓取前签发的单调版本
     * @return 实际保存在知识库中的文档
     */
    @Transactional
    public DocDto upsertAutoDoc(String kbId, String folderId, String title,
            List<DocBlockDto> blocks, String syncScope, LocalDate syncDate, long syncVersion) {
        requireEditableDirectory(lockAliveKb(kbId));
        KbFolderEntity folder = requireFolder(kbId, folderId);
        DocEntity existing = docMapper.selectList(new LambdaQueryWrapper<DocEntity>()
                        .eq(DocEntity::getKbId, kbId)
                        .eq(DocEntity::getAutoSyncScope, syncScope)
                        .eq(DocEntity::getAutoSyncDate, syncDate))
                .stream().findFirst().orElse(null);
        if (existing == null) {
            DocDto created = insertDoc(kbId, folder.getId(), title, "auto", blocks);
            if (docMapper.initializeAutoArchive(created.id(), syncScope, syncDate, syncVersion) != 1) {
                throw new IllegalStateException("自动归档文档初始化失败");
            }
            DocEntity e = requireDoc(created.id());
            return toDto(e);
        }
        if (docMapper.updateAutoArchive(existing.getId(), kbId, folder.getId(), title, write(blocks),
                syncScope, syncDate, syncVersion) != 1) {
            throw new StaleChatArchiveException();
        }
        DocEntity saved = requireDoc(existing.getId());
        syncDocAssetRefs(saved);
        return toDto(saved);
    }

    /**
     * 自动归档以知识库父行作为数据库互斥锁。
     *
     * <p>手动补录、定时同步和聊天复盘都会经过这条路径；即使分布在不同 API 节点，
     * 也必须等前一个事务完成后再查找同名文档，不依赖 JVM 锁。
     */
    private KbEntity lockAliveKb(String kbId) {
        KbEntity kb = kbMapper.selectByIdForUpdate(kbId);
        if (kb == null || kb.getDeletedAt() != null) {
            throw new NotFoundException("知识库不存在：" + kbId);
        }
        return kb;
    }

    /** 局部更新文档：标题 / 正文块 / 出链 / 所在文件夹。正文或标题变化时版本号 +1。 */
    @Transactional
    public DocDto updateDoc(String id, PatchDocRequest req) {
        return updateDocWithOrigin(id, req, "USER");
    }

    /** 后台已验证 AI 成果的内部写入；不制造新的用户事实或独立证据。 */
    @Transactional
    public DocDto updateDerivedNote(String id, PatchDocRequest req) {
        return NoteAiManagedService.derivedWrite(() -> updateDocWithOrigin(id, req, "AI_DERIVED"));
    }

    private DocDto updateDocWithOrigin(String id, PatchDocRequest req, String origin) {
        if (noteAssetPrivacy != null) noteAssetPrivacy.requireReferencedAccess(req);
        if("USER".equals(origin)&&req.content()==null&&req.blocks()==null)origin="METADATA";
        // 成员锁先于文档写锁，和调度写回保持一致，防止相互等待。
        String actor=noteActor();
        if(noteAiManaged!=null&&actor!=null&&!NoteAiManagedService.derived())noteAiManaged.lockActor(actor);
        docMapper.selectByIdForUpdate(id);
        DocEntity e = requireDoc(id);
        if (req.autoPolishDisabled() != null) {
            if (!NOTES_KB_ID.equals(e.getKbId())) throw new BadRequestException("只有小记支持单篇润色设置");
            if (actor == null || !Objects.equals(actor, e.getAuthorId()))
                throw new ForbiddenException("只能修改本人小记的润色设置");
            if (req.expectedRev() == null) throw new BadRequestException("修改小记润色设置需要 expectedRev");
        }
        if ("spreadsheet".equals(e.getPageType())) {
            if (req.blocks() != null && req.content() == null) throw new BadRequestException("请使用表格编辑器保存表格正文");
            if (req.content() != null) {
                if (req.expectedRev() == null) throw new BadRequestException("保存表格需要 expectedRev");
                KnowledgeSheetContent.validate(req.content());
            }
        }
        if (req.systemGenerated() != null) {
            if (!NOTES_KB_ID.equals(e.getKbId())) throw new BadRequestException("只有小记支持系统来源");
            if (req.expectedRev() == null) throw new BadRequestException("修改系统来源需要 expectedRev");
            if (actor != null && !Objects.equals(actor, e.getAuthorId()))
                throw new BadRequestException("只能修改本人小记的系统来源");
        }
        if ("AI_DERIVED".equals(origin)) {
            if (req.content() != null) BookExcerptProtection.assertPreserved(e.getContentMarkdown(), req.content().markdown());
            else if (req.blocks() != null) BookExcerptProtection.assertPreserved(e.getContentMarkdown(), null);
        }
        if (e.getAutoSyncScope() != null && !e.getAutoSyncScope().isBlank() && e.getAutoSyncDate() != null
                && e.getAutoSyncVersion() != null) {
            return updateVersionedArchive(e, req);
        }
        int currentRev = rev(e);
        if (req.expectedRev() != null && req.expectedRev() != currentRev) {
            throw new ConflictException("文档已在其他窗口更新，请刷新后处理本机草稿");
        }
        boolean contentChanged = false;
        if (req.systemGenerated() != null) {
            contentChanged = req.systemGenerated() != Boolean.TRUE.equals(e.getSystemGenerated());
            e.setSystemGenerated(req.systemGenerated());
        }
        if (req.tags() != null) {
            if (!NOTES_KB_ID.equals(e.getKbId())) throw new BadRequestException("只有小记支持标签");
            String nextTags = write(NoteTagService.normalize(req.tags()));
            contentChanged |= !Objects.equals(nextTags, e.getTagsJson());
            e.setTagsJson(nextTags);
        }
        if (req.title() != null) {
            String nextTitle = NOTES_KB_ID.equals(e.getKbId()) && req.title().isBlank()
                    ? titleFrom(req.content() == null ? richContentOf(e) : req.content(),
                            req.blocks() == null ? readList(e.getBlocksJson(), new TypeReference<List<DocBlockDto>>() {}) : req.blocks())
                    : req.title();
            if (!nextTitle.equals(e.getTitle())) {
                e.setTitle(nextTitle);
                contentChanged = true;
            }
        }
        if (req.blocks() != null) {
            String next = write(req.blocks());
            contentChanged |= !next.equals(e.getBlocksJson());
            e.setBlocksJson(next);
        }
        if (req.content() != null) {
            RichDocContentDto content = checkedRichContent(req.content());
            contentChanged |= !sameRichContent(e, content);
            applyRichContent(e, content);
        } else if (req.blocks() != null) {
            contentChanged |= e.getContentJson() != null || e.getContentMarkdown() != null
                    || e.getContentVersion() != null;
            applyRichContent(e, null);
        }
        if (req.links() != null) {
            e.setLinksJson(write(withoutProjectLinks(req.links())));
        }
        if (req.folderId() != null && !req.folderId().isBlank()) {
            requireFolder(e.getKbId(), req.folderId());
            e.setFolderId(req.folderId());
        }
        boolean polishChanged = req.autoPolishDisabled() != null
                && req.autoPolishDisabled() != Boolean.TRUE.equals(e.getAutoPolishDisabled());
        if (contentChanged || polishChanged) {
            e.setRev(currentRev + 1);
            e.setUpdatedAt(LocalDateTime.now());
        }
        if (req.expectedRev() != null) {
            if (docMapper.updateIfRevision(e, currentRev) != 1) {
                throw new ConflictException("文档已在其他窗口更新，请刷新后处理本机草稿");
            }
        } else {
            docMapper.updateContentSnapshot(e);
        }
        if (req.blocks() != null || req.content() != null) {
            syncDocAssetRefs(e);
        }
        if (req.links() != null) {
            syncDocLinks(e.getId(), withoutProjectLinks(req.links()), true);
        }
        if (polishChanged) {
            docMapper.updateNoteAutoPolish(id, req.autoPolishDisabled());
            e.setAutoPolishDisabled(req.autoPolishDisabled());
            if (req.autoPolishDisabled() && noteAiManaged != null) noteAiManaged.disableAutoPolish(id, actor);
        }
        discoverySaved(e, origin);
        if (conversationConversions != null && contentChanged) {
            conversationConversions.notifyNoteChanged(id);
        }
        DocDto saved=toDto(e);
        if(noteOriginal!=null&&!NoteAiManagedService.derived())noteOriginal.appliedInputs(noteActor(),saved,req.sourceInputIds());
        saved=noteSaved(saved,noteActor(),req.title(),null);
        return saved;
    }

    private DocDto updateVersionedArchive(DocEntity e, PatchDocRequest req) {
        if (req.expectedRev() != null && req.expectedRev() != rev(e)) {
            throw new ConflictException("文档已在其他窗口更新，请刷新后处理本机草稿");
        }
        String title = req.title() == null ? e.getTitle() : req.title();
        String blocks = req.blocks() == null ? e.getBlocksJson() : write(req.blocks());
        RichDocContentDto content = req.content() == null ? null : checkedRichContent(req.content());
        String contentJson = req.content() == null
                ? (req.blocks() == null ? e.getContentJson() : null)
                : (content.document() == null ? null : write(content.document()));
        String contentMarkdown = req.content() == null
                ? (req.blocks() == null ? e.getContentMarkdown() : null)
                : content.markdown();
        Integer contentVersion = req.content() == null
                ? (req.blocks() == null ? e.getContentVersion() : null)
                : content.version();
        String links = req.links() == null ? e.getLinksJson() : write(withoutProjectLinks(req.links()));
        String folderId = e.getFolderId();
        if (req.folderId() != null && !req.folderId().isBlank()) {
            requireFolder(e.getKbId(), req.folderId());
            folderId = req.folderId();
        }
        boolean contentChanged = !Objects.equals(title, e.getTitle())
                || !Objects.equals(blocks, e.getBlocksJson())
                || !Objects.equals(contentJson, e.getContentJson())
                || !Objects.equals(contentMarkdown, e.getContentMarkdown())
                || !Objects.equals(contentVersion, e.getContentVersion());
        boolean changed = contentChanged || !Objects.equals(links, e.getLinksJson())
                || !Objects.equals(folderId, e.getFolderId());
        if (!changed) return toDto(e);

        long nextVersion = archiveVersions.nextVersion();
        int nextRev = contentChanged ? rev(e) + 1 : rev(e);
        int updated = req.content() == null
                ? docMapper.updateAutoArchiveManually(e.getId(), folderId, title, blocks, links, nextRev,
                        e.getAutoSyncScope(), e.getAutoSyncDate(), e.getAutoSyncVersion(), nextVersion)
                : docMapper.updateAutoArchiveManuallyRich(e.getId(), folderId, title, blocks, links,
                        contentJson, contentMarkdown, contentVersion, nextRev,
                        e.getAutoSyncScope(), e.getAutoSyncDate(), e.getAutoSyncVersion(), nextVersion);
        if (updated != 1) {
            throw new ConflictException("飞书聊天归档已被同步更新，请刷新后重试");
        }
        DocEntity saved = requireDoc(e.getId());
        if (req.blocks() != null || req.content() != null) {
            syncDocAssetRefs(saved);
        }
        if (req.links() != null) {
            syncDocLinks(e.getId(), withoutProjectLinks(req.links()), true);
        }
        return toDto(saved);
    }

    /**
     * 把文档移入回收站。
     *
     * @param id       文档 id
     * @param memberId 操作人 member id
     */
    @Transactional
    public void deleteDoc(String id, String memberId) {
        DocEntity e = requireDoc(id);
        kbMapper.selectByIdForUpdate(e.getKbId());
        requireNoNestedChildren(e.getKbId(), "d:" + id);
        markDocDeleted(e, LocalDateTime.now(), memberId, false);
    }

    /** 只允许撤回飞书原消息时删除它创建的小记，其他知识库文档不能走这条入口。 */
    @Transactional
    public void deleteNoteFromChat(String id) {
        DocEntity note = docMapper.selectById(id);
        if (note == null || note.getDeletedAt() != null) return;
        if (!NOTES_KB_ID.equals(note.getKbId())) {
            throw new BadRequestException("飞书收集目标不是小记");
        }
        deleteDoc(id, note.getAuthorId());
    }

    /**
     * 归档文档：保留正文、链接和原目录位置，只把它移出普通列表与知识检索。
     *
     * @param id 文档 id
     * @param memberId 操作人 member id
     * @return 已归档文档
     */
    @Transactional
    public DocDto archiveDoc(String id, String memberId) {
        DocEntity e = requireDoc(id);
        kbMapper.selectByIdForUpdate(e.getKbId());
        requireNoNestedChildren(e.getKbId(), "d:" + id);
        if (e.getArchivedAt() == null) {
            LocalDateTime now = LocalDateTime.now();
            if (docMapper.markArchived(id, now, memberId) != 1) {
                throw new ConflictException("文档归档状态已变化，请刷新后重试");
            }
            e.setArchivedAt(now);
            e.setArchivedBy(memberId);
        }
        discoverySaved(e, "REMOVED");
        return toDto(e);
    }

    /**
     * 取消归档：校验原知识库和文件夹仍可用后，将文档放回原目录。
     *
     * @param id 文档 id
     * @return 已恢复到日常文档树的文档
     */
    @Transactional
    public DocDto unarchiveDoc(String id) {
        DocEntity e = requireDoc(id);
        requireKb(e.getKbId());
        requireFolder(e.getKbId(), e.getFolderId());
        if (e.getArchivedAt() != null) {
            if (docMapper.clearArchived(id) != 1) {
                throw new ConflictException("文档归档状态已变化，请刷新后重试");
            }
            e.setArchivedAt(null);
            e.setArchivedBy(null);
        }
        discoverySaved(e, "RESTORED");
        return toDto(e);
    }

    private DocEntity requireDoc(String id) {
        DocEntity e = docMapper.selectById(id);
        if (e == null || e.getDeletedAt() != null) {
            throw new NotFoundException("文档不存在：" + id);
        }
        if (access != null) access.requireDocument(e);
        return e;
    }

    private void markDocDeleted(DocEntity d, LocalDateTime now, String memberId, boolean cascade) {
        if(noteAssetPrivacy!=null)noteAssetPrivacy.deleted(d.getId());
        d.setDeletedAt(now);
        d.setDeletedBy(memberId);
        d.setCascadeDel(cascade);
        docMapper.markDeleted(d.getId(), now, memberId, cascade);
        if (d.getDrawingId() != null) drawingFiles.revokeShares(d.getDrawingId(), now);
        if (conversationConversions != null) conversationConversions.notifyNoteChanged(d.getId());
        discoverySaved(d, "REMOVED");
    }

    // ---------------- 回收站 ----------------

    /**
     * 列出回收站条目（时间倒序）。
     *
     * <p>随父级一起被删的文件夹 / 文档不单独列出 —— 它们跟着父级恢复，单独摆出来只会
     * 让人以为删了一次却多出十几条。
     */
    public List<TrashEntryDto> listTrash() {
        List<TrashEntryDto> out = new ArrayList<>();
        Map<String, KbEntity> kbById = kbMapper.selectList(new QueryWrapper<KbEntity>()
                        .select("id", "name", "owner_id", "perm", "notes", "deleted_at", "deleted_by"))
                .stream()
                .collect(Collectors.toMap(KbEntity::getId, k -> k, (a, b) -> a, LinkedHashMap::new));
        Map<String, KbFolderEntity> folderById = folderMapper.selectList(new QueryWrapper<KbFolderEntity>()
                        .select("id", "kb_id", "name", "deleted_at", "cascade_del"))
                .stream()
                .collect(Collectors.toMap(KbFolderEntity::getId, f -> f, (a, b) -> a, LinkedHashMap::new));

        for (KbEntity kb : kbById.values()) {
            if (kb.getDeletedAt() == null) continue;
            if (access != null && !access.visible(kb)) continue;
            out.add(new TrashEntryDto("kb", kb.getId(), kb.getName(), "知识库",
                    iso(kb.getDeletedAt()), kb.getDeletedBy(), iso(expiry(kb.getDeletedAt()))));
        }
        for (KbFolderEntity f : folderById.values()) {
            if (f.getDeletedAt() == null || Boolean.TRUE.equals(f.getCascadeDel())) continue;
            KbEntity kb = kbById.get(f.getKbId());
            if (access != null && (!access.visible(kb) || KnowledgeAccessService.isNotes(kb))) continue;
            out.add(new TrashEntryDto("folder", f.getId(), f.getName(),
                    "文件夹 · " + (kb == null ? "已删除的知识库" : kb.getName()),
                    iso(f.getDeletedAt()), null, iso(expiry(f.getDeletedAt()))));
        }
        boolean scoped = access != null && !access.systemCall();
        String viewer = scoped ? access.actor() : null;
        for (DocEntity d : docMapper.selectList(new LambdaQueryWrapper<DocEntity>()
                .select(DocEntity::getId, DocEntity::getTitle, DocEntity::getAuthorId, DocEntity::getKbId,
                        DocEntity::getFolderId, DocEntity::getDeletedAt, DocEntity::getDeletedBy)
                .isNotNull(DocEntity::getDeletedAt).ne(DocEntity::getCascadeDel, true))) {
            KbEntity kb = kbById.get(d.getKbId());
            if (scoped && !access.documentVisible(kb, d.getAuthorId(), viewer)) continue;
            KbFolderEntity f = KnowledgeAccessService.isNotes(kb) ? null : folderById.get(d.getFolderId());
            String parent = (kb == null ? "已删除的知识库" : kb.getName()) + (f == null ? "" : " / " + f.getName());
            out.add(new TrashEntryDto("doc", d.getId(), blankOr(d.getTitle(), "未命名文档"), "文档 · " + parent,
                    iso(d.getDeletedAt()), d.getDeletedBy(), iso(expiry(d.getDeletedAt()))));
        }
        out.sort(Comparator.comparing(TrashEntryDto::deletedAt, Comparator.nullsLast(Comparator.reverseOrder())));
        return out;
    }

    /**
     * 从回收站恢复一个条目。
     *
     * <p>恢复文档 / 文件夹时，若它的知识库还躺在回收站里，会把这条链上的父级一起恢复 ——
     * 否则恢复出来的东西没有容身之处，在界面上等于没恢复。
     *
     * @param type 条目类型：kb / folder / doc
     * @param id   条目 id
     */
    @Transactional
    public void restore(String type, String id) {
        checkTrashAccess(type, id);
        switch (type) {
            case "kb" -> restoreKb(id);
            case "folder" -> restoreFolder(id);
            case "doc" -> restoreDoc(id);
            default -> throw new BadRequestException("未知的回收站条目类型：" + type);
        }
    }

    private void restoreKb(String id) {
        KbEntity kb = kbMapper.selectById(id);
        if (kb == null || kb.getDeletedAt() == null) {
            throw new NotFoundException("回收站里没有这个知识库：" + id);
        }
        kb.setDeletedAt(null);
        kb.setDeletedBy(null);
        kbMapper.clearDeleted(kb.getId());
        for (KbFolderEntity f : folderMapper.selectList(new LambdaQueryWrapper<KbFolderEntity>()
                .eq(KbFolderEntity::getKbId, id).eq(KbFolderEntity::getCascadeDel, true))) {
            f.setDeletedAt(null);
            f.setCascadeDel(false);
            folderMapper.clearDeleted(f.getId());
        }
        for (DocEntity d : docMapper.selectList(new LambdaQueryWrapper<DocEntity>()
                .eq(DocEntity::getKbId, id).eq(DocEntity::getCascadeDel, true))) {
            clearDocDeleted(d);
        }
    }

    private void restoreFolder(String id) {
        KbFolderEntity folder = folderMapper.selectById(id);
        if (folder == null || folder.getDeletedAt() == null) {
            throw new NotFoundException("回收站里没有这个文件夹：" + id);
        }
        folder.setDeletedAt(null);
        folder.setCascadeDel(false);
        folderMapper.clearDeleted(folder.getId());
        for (DocEntity d : docMapper.selectList(new LambdaQueryWrapper<DocEntity>()
                .eq(DocEntity::getFolderId, id).eq(DocEntity::getCascadeDel, true))) {
            clearDocDeleted(d);
        }
        reviveKbOf(folder.getKbId());
    }

    private void restoreDoc(String id) {
        DocEntity doc = docMapper.selectById(id);
        if (doc == null || doc.getDeletedAt() == null) {
            throw new NotFoundException("回收站里没有这篇文档：" + id);
        }
        clearDocDeleted(doc);
        KbFolderEntity folder = folderMapper.selectById(doc.getFolderId());
        if (folder != null && folder.getDeletedAt() != null) {
            folder.setDeletedAt(null);
            folder.setCascadeDel(false);
            folderMapper.clearDeleted(folder.getId());
        }
        reviveKbOf(doc.getKbId());
    }

    private void reviveKbOf(String kbId) {
        KbEntity kb = kbMapper.selectById(kbId);
        if (kb != null && kb.getDeletedAt() != null) {
            kb.setDeletedAt(null);
            kb.setDeletedBy(null);
            kbMapper.clearDeleted(kb.getId());
        }
    }

    private void clearDocDeleted(DocEntity d) {
        d.setDeletedAt(null);
        d.setDeletedBy(null);
        d.setCascadeDel(false);
        docMapper.clearDeleted(d.getId());
        if (conversationConversions != null) conversationConversions.notifyNoteChanged(d.getId());
        discoverySaved(d, "RESTORED");
    }

    /**
     * 从回收站彻底删除一个条目（不可恢复）。
     *
     * @param type 条目类型：kb / folder / doc
     * @param id   条目 id
     */
    @Transactional
    public void purge(String type, String id) {
        checkTrashAccess(type, id);
        switch (type) {
            case "kb" -> {
                if (conversationConversions != null) {
                    conversationConversions.removeNoteTargets(conversationConversions.docIdsByKb(id));
                }
                if (noteAssetPrivacy != null) noteAssetPrivacy.deleteDocAssetRefsByKb(id);
                docMapper.deleteDocLinksByKb(id);
                docMapper.delete(new LambdaQueryWrapper<DocEntity>().eq(DocEntity::getKbId, id));
                folderMapper.delete(new LambdaQueryWrapper<KbFolderEntity>().eq(KbFolderEntity::getKbId, id));
                kbMapper.deleteById(id);
            }
            case "folder" -> {
                if (conversationConversions != null) {
                    conversationConversions.removeNoteTargets(conversationConversions.docIdsByFolder(id));
                }
                if (noteAssetPrivacy != null) noteAssetPrivacy.deleteDocAssetRefsByFolder(id);
                docMapper.deleteDocLinksByFolder(id);
                docMapper.delete(new LambdaQueryWrapper<DocEntity>().eq(DocEntity::getFolderId, id));
                folderMapper.deleteById(id);
            }
            case "doc" -> {
                if (conversationConversions != null) conversationConversions.removeNoteTarget(id);
                if (noteAssetPrivacy != null) noteAssetPrivacy.deleteDocAssetRefs(id);
                docMapper.deleteDocLinks(id);
                docMapper.deleteById(id);
            }
            default -> throw new BadRequestException("未知的回收站条目类型：" + type);
        }
    }

    /**
     * 物理删除已过保留期的回收站条目。
     *
     * @param now 当前时间
     * @return 被彻底删除的条目数（知识库 / 文件夹 / 文档合计）
     */
    @Transactional
    public int purgeExpired(LocalDateTime now) {
        LocalDateTime cutoff = now.minusDays(TRASH_DAYS);
        int removed = 0;
        for (KbEntity kb : kbMapper.selectList(new QueryWrapper<KbEntity>()
                .select("id")
                .isNotNull("deleted_at").lt("deleted_at", cutoff))) {
            purge("kb", kb.getId());
            removed++;
        }
        for (KbFolderEntity f : folderMapper.selectList(new QueryWrapper<KbFolderEntity>()
                .select("id")
                .isNotNull("deleted_at").lt("deleted_at", cutoff))) {
            purge("folder", f.getId());
            removed++;
        }
        for (DocEntity d : docMapper.selectList(new LambdaQueryWrapper<DocEntity>()
                .select(DocEntity::getId)
                .isNotNull(DocEntity::getDeletedAt).lt(DocEntity::getDeletedAt, cutoff))) {
            purge("doc", d.getId());
            removed++;
        }
        return removed;
    }

    // ---------------- 组装 ----------------

    private LambdaQueryWrapper<KbEntity> aliveKbs() {
        return new LambdaQueryWrapper<KbEntity>().isNull(KbEntity::getDeletedAt);
    }

    private LambdaQueryWrapper<KbFolderEntity> aliveFolders() {
        return new LambdaQueryWrapper<KbFolderEntity>().isNull(KbFolderEntity::getDeletedAt);
    }

    private LambdaQueryWrapper<DocEntity> aliveDocs() {
        var query = new LambdaQueryWrapper<DocEntity>().isNull(DocEntity::getDeletedAt);
        // 同时在查询侧限制系统小记，避免目录、全文和反链批量加载其他人的记录。
        if (access != null && !access.systemCall()) {
            String member = access.actor();
            query.and(q -> q.ne(DocEntity::getKbId, NOTES_KB_ID).or().eq(DocEntity::getAuthorId, member));
        }
        return query;
    }

    /** 日常使用的文档：既没有删除，也没有被用户归档。 */
    private LambdaQueryWrapper<DocEntity> activeDocs() {
        return aliveDocs().isNull(DocEntity::getArchivedAt);
    }

    private Map<String, List<String>> docIdsByFolder(List<DocEntity> docs) {
        return docs.stream().collect(Collectors.groupingBy(DocEntity::getFolderId,
                Collectors.mapping(DocEntity::getId, Collectors.toList())));
    }

    private Map<String, String> directoryOverrides(KbEntity kb) {
        if (kb.getDirectoryJson() == null || kb.getDirectoryJson().isBlank()) return Map.of();
        try {
            Map<String, String> raw = json.readValue(kb.getDirectoryJson(), new com.fasterxml.jackson.core.type.TypeReference<Map<String, String>>() {});
            Map<String, String> links = new java.util.LinkedHashMap<>();
            raw.forEach((key, value) -> { if (key.startsWith("f:") || key.startsWith("d:")) links.put(key, value); });
            return links;
        }
        catch (java.io.IOException ex) { throw new IllegalStateException("知识库目录数据无法读取", ex); }
    }

    private List<String> directoryOrder(KbEntity kb) {
        if (kb.getDirectoryJson() == null || kb.getDirectoryJson().isBlank()) return List.of();
        try {
            Map<String, String> raw = json.readValue(kb.getDirectoryJson(), new com.fasterxml.jackson.core.type.TypeReference<Map<String, String>>() {});
            String order = raw.get("__order");
            return order == null || order.isBlank() ? List.of() : List.of(order.split(","));
        } catch (java.io.IOException ex) { throw new IllegalStateException("知识库目录数据无法读取", ex); }
    }

    private Map<String, String> directoryParents(KbEntity kb, List<KbFolderEntity> folders, List<DocEntity> docs) {
        Map<String, String> parents = new java.util.LinkedHashMap<>();
        for (KbFolderEntity folder : folders) parents.put("f:" + folder.getId(), "");
        for (DocEntity doc : docs) parents.put("d:" + doc.getId(), "f:" + doc.getFolderId());
        Map<String, String> overrides = directoryOverrides(kb);
        List<String> order = directoryOrder(kb);
        if (!order.isEmpty()) {
            Map<String, String> ordered = new java.util.LinkedHashMap<>();
            java.util.LinkedHashSet<String> keys = new java.util.LinkedHashSet<>(order);
            keys.addAll(parents.keySet());
            for (String node : keys) {
                if (!parents.containsKey(node)) continue;
                String parent = overrides.get(node);
                ordered.put(node, parent != null && (parent.isEmpty() || parents.containsKey(parent)) ? parent : parents.get(node));
            }
            return ordered;
        }
        overrides.forEach((node, parent) -> {
            if (parents.containsKey(node) && parent != null && (parent.isEmpty() || parents.containsKey(parent))) parents.put(node, parent);
        });
        return parents;
    }

    /** 原子移动分组或文档，保留整个子树，串行校验当前父级并拒绝循环与跨库引用。 */
    @Transactional
    public KbDto moveDirectoryNode(String kbId, cn.wayuwa.wao.dto.MoveKnowledgeNodeRequest request) {
        requireEditableDirectory(requireKb(kbId));
        KbEntity kb = kbMapper.selectByIdForUpdate(kbId);
        if (kb == null || kb.getDeletedAt() != null) throw new NotFoundException("知识库不存在");
        List<KbFolderEntity> folders = folderMapper.selectList(new QueryWrapper<KbFolderEntity>()
                .select("id").isNull("deleted_at").eq("kb_id", kbId));
        List<DocEntity> docs = docMapper.selectList(
                aliveDocs().select(DocEntity::getId, DocEntity::getFolderId, DocEntity::getArchivedAt).eq(DocEntity::getKbId, kbId));
        Map<String, String> parents = directoryParents(kb, folders, docs);
        if (request == null || !parents.containsKey(request.node()) || request.parent() == null
                || (!request.parent().isEmpty() && !parents.containsKey(request.parent()))) {
            throw new BadRequestException("目录节点不存在或不属于当前知识库");
        }
        if (!Objects.equals(parents.get(request.node()), request.expectedParent())) {
            throw new ConflictException("目录已在其他窗口移动，请刷新后重试");
        }
        String before = request.beforeSibling();
        if (before != null && (!parents.containsKey(before) || before.equals(request.node())
                || !Objects.equals(parents.get(before), request.parent()))) {
            throw new BadRequestException("目标位置不在同一层目录中");
        }
        parents.put(request.node(), request.parent());
        KnowledgeDirectory.validate(parents);
        // LinkedHashMap 的重插入确定同级次序，避免文档与文件夹各自排序后重新交错。
        Map<String, String> reordered = new java.util.LinkedHashMap<>();
        parents.forEach((node, parent) -> {
            if (node.equals(request.node())) return;
            if (node.equals(before)) reordered.put(request.node(), request.parent());
            reordered.put(node, parent);
        });
        if (!reordered.containsKey(request.node())) reordered.put(request.node(), request.parent());
        parents = reordered;
        if (docs.stream().anyMatch(doc -> doc.getArchivedAt() != null
                && (("d:" + doc.getId()).equals(request.node()) || ("d:" + doc.getId()).equals(request.parent())))) {
            throw new ConflictException("文档已归档，请刷新目录后重试");
        }
        for (DocEntity doc : docs) {
            String folder = KnowledgeDirectory.folderOf("d:" + doc.getId(), parents);
            if (!folder.equals(doc.getFolderId())) {
                if (docMapper.moveDirectoryFolder(kbId, doc.getId(), folder) != 1) {
                    throw new ConflictException("目录已变化，请刷新后重试");
                }
            }
        }
        Map<String, String> snapshot = new java.util.LinkedHashMap<>(parents);
        // MySQL JSON 对象会重排键；顺序须作为值单独保存，不能依赖对象键的序列化顺序。
        snapshot.put("__order", String.join(",", parents.keySet()));
        String directory = write(snapshot);
        if (kbMapper.updateDirectory(kbId, directory) != 1) throw new ConflictException("知识库已变化，请刷新后重试");
        kb.setDirectoryJson(directory);
        return getKb(kbId);
    }

    /**
     * 原子移动文档（及其全部后代子文档与嵌套子分组），支持同知识库重排与跨知识库移动。
     *
     * <p>跨库移动按知识库 id 字典序加行锁避免死锁；在同一事务内同步更新所有受影响文档的
     * {@code kb_id / folder_id / ord / rev / updated_at}、嵌套子分组的 {@code kb_id} 以及源/目标知识库的
     * {@code directory_json}。关联画板通过 {@code drawing_file.knowledge_doc_id -> doc.id} 实时继承新库归属。
     */
    @Transactional
    public MoveDocResponse moveDoc(String docId, MoveDocRequest request) {
        if (docId == null || docId.isBlank()) {
            throw new BadRequestException("文档标识不能为空");
        }
        if (request == null) {
            throw new BadRequestException("移动参数不能为空");
        }
        if (request.sortOrder() != null && request.sortOrder() < 0) {
            throw new BadRequestException("排序位置不能为负数");
        }
        DocEntity initialDoc = docMapper.selectById(docId);
        if (initialDoc == null || initialDoc.getDeletedAt() != null) {
            throw new NotFoundException("文档不存在：" + docId);
        }
        if (access != null) {
            access.requireDocument(initialDoc);
        }
        String sourceKbId = initialDoc.getKbId();
        String targetKbId = StringUtils.hasText(request.targetKbId()) ? request.targetKbId().trim() : sourceKbId;
        if (NOTES_KB_ID.equals(sourceKbId)) {
            throw new BadRequestException("小记文档不支持移动");
        }
        if (NOTES_KB_ID.equals(targetKbId)) {
            throw new BadRequestException("不能将文档移动到小记知识库");
        }

        boolean crossKb = !sourceKbId.equals(targetKbId);
        KbEntity sourceKb;
        KbEntity targetKb;
        if (!crossKb) {
            sourceKb = kbMapper.selectByIdForUpdate(sourceKbId);
            targetKb = sourceKb;
        } else if (sourceKbId.compareTo(targetKbId) < 0) {
            sourceKb = kbMapper.selectByIdForUpdate(sourceKbId);
            targetKb = kbMapper.selectByIdForUpdate(targetKbId);
        } else {
            targetKb = kbMapper.selectByIdForUpdate(targetKbId);
            sourceKb = kbMapper.selectByIdForUpdate(sourceKbId);
        }

        DocEntity doc = docMapper.selectById(docId);
        if (doc == null || doc.getDeletedAt() != null) {
            throw new NotFoundException("文档不存在：" + docId);
        }
        if (!sourceKbId.equals(doc.getKbId())) {
            throw new ConflictException("文档所属知识库已变化，请刷新后重试");
        }
        if (doc.getArchivedAt() != null) {
            throw new BadRequestException("已归档文档不支持移动，请先取消归档");
        }
        if (sourceKb == null || sourceKb.getDeletedAt() != null) {
            throw new NotFoundException("源知识库不存在或已删除");
        }
        if (KnowledgeAccessService.isNotes(sourceKb)) {
            throw new BadRequestException("小记文档不支持移动");
        }
        if (access != null) {
            access.requireDocument(doc);
            access.requireEditable(sourceKb, "没有源知识库的移动文档权限");
        }
        if (targetKb == null || targetKb.getDeletedAt() != null) {
            throw new NotFoundException("目标知识库不存在或已删除");
        }
        if (KnowledgeAccessService.isNotes(targetKb)) {
            throw new BadRequestException("不能将文档移动到小记知识库");
        }
        if (access != null) {
            access.requireEditable(targetKb, "没有目标知识库的创建文档权限");
        }

        List<KbFolderEntity> sourceFolders = new ArrayList<>(
                folderMapper.selectList(aliveFolders().eq(KbFolderEntity::getKbId, sourceKbId).orderByAsc(KbFolderEntity::getOrd)));
        List<DocEntity> sourceDocs = new ArrayList<>(
                docMapper.selectList(aliveDocs().eq(DocEntity::getKbId, sourceKbId).orderByAsc(DocEntity::getOrd)));
        Map<String, DocEntity> sourceDocMap = sourceDocs.stream()
                .collect(Collectors.toMap(DocEntity::getId, d -> d, (a, b) -> a, java.util.LinkedHashMap::new));
        Map<String, KbFolderEntity> sourceFolderMap = sourceFolders.stream()
                .collect(Collectors.toMap(KbFolderEntity::getId, f -> f, (a, b) -> a, java.util.LinkedHashMap::new));
        Map<String, String> sourceParents = directoryParents(sourceKb, sourceFolders, sourceDocs);
        String rootKey = "d:" + docId;
        if (!sourceParents.containsKey(rootKey)) {
            throw new ConflictException("文档不在源知识库目录中，请刷新后重试");
        }

        java.util.LinkedHashSet<String> subtreeKeys = collectDirectorySubtree(sourceParents, rootKey);
        List<String> movedDocIds = new ArrayList<>();
        List<String> movedFolderIds = new ArrayList<>();
        for (String key : subtreeKeys) {
            if (key.startsWith("d:")) movedDocIds.add(key.substring(2));
            else if (key.startsWith("f:")) movedFolderIds.add(key.substring(2));
        }

        List<KbFolderEntity> targetFolders;
        List<DocEntity> targetDocs;
        Map<String, DocEntity> targetDocMap;
        Map<String, String> targetParents;
        if (!crossKb) {
            targetFolders = sourceFolders;
            targetDocs = sourceDocs;
            targetDocMap = sourceDocMap;
            targetParents = new java.util.LinkedHashMap<>(sourceParents);
        } else {
            targetFolders = new ArrayList<>(
                    folderMapper.selectList(aliveFolders().eq(KbFolderEntity::getKbId, targetKbId).orderByAsc(KbFolderEntity::getOrd)));
            targetDocs = new ArrayList<>(
                    docMapper.selectList(aliveDocs().eq(DocEntity::getKbId, targetKbId).orderByAsc(DocEntity::getOrd)));
            targetDocMap = targetDocs.stream()
                    .collect(Collectors.toMap(DocEntity::getId, d -> d, (a, b) -> a, java.util.LinkedHashMap::new));
            targetParents = directoryParents(targetKb, targetFolders, targetDocs);
        }

        String rawParent = request.resolvedTargetParent() == null ? "" : request.resolvedTargetParent().trim();
        String targetParentNode;
        if (rawParent.isEmpty()) {
            targetParentNode = resolveRootLandingFolder(targetKbId, targetFolders, targetParents);
        } else if (rawParent.startsWith("f:")) {
            if (!targetParents.containsKey(rawParent)) {
                throw new NotFoundException("目标目录分组不存在或已删除");
            }
            targetParentNode = rawParent;
        } else if (rawParent.startsWith("d:")) {
            String parentDocId = rawParent.substring(2);
            if (!targetParents.containsKey(rawParent)) {
                throw new NotFoundException("目标父文档不存在或已删除");
            }
            DocEntity parentDoc = targetDocMap.get(parentDocId);
            if (parentDoc != null && parentDoc.getArchivedAt() != null) {
                throw new BadRequestException("目标父文档已归档，无法移入");
            }
            targetParentNode = rawParent;
        } else if (targetParents.containsKey("f:" + rawParent)) {
            targetParentNode = "f:" + rawParent;
        } else if (targetParents.containsKey("d:" + rawParent)) {
            DocEntity parentDoc = targetDocMap.get(rawParent);
            if (parentDoc != null && parentDoc.getArchivedAt() != null) {
                throw new BadRequestException("目标父文档已归档，无法移入");
            }
            targetParentNode = "d:" + rawParent;
        } else {
            throw new NotFoundException("目标父目录不存在或已删除");
        }

        if (subtreeKeys.contains(targetParentNode)) {
            throw new BadRequestException("不能移动到自身或后代节点中");
        }

        String beforeKey = resolveMoveBeforeSibling(request.beforeSibling(), request.sortOrder(),
                targetParentNode, targetParents, targetDocMap, subtreeKeys);

        Map<String, String> nextTargetParents = new java.util.LinkedHashMap<>();
        boolean insertedRoot = false;
        for (Map.Entry<String, String> entry : targetParents.entrySet()) {
            String key = entry.getKey();
            if (!crossKb && key.equals(rootKey)) continue;
            if (beforeKey != null && key.equals(beforeKey)) {
                nextTargetParents.put(rootKey, targetParentNode);
                insertedRoot = true;
            }
            nextTargetParents.put(key, entry.getValue());
        }
        if (!insertedRoot) {
            nextTargetParents.put(rootKey, targetParentNode);
        }
        if (crossKb) {
            for (String key : subtreeKeys) {
                if (key.equals(rootKey)) continue;
                nextTargetParents.put(key, sourceParents.get(key));
            }
        }
        KnowledgeDirectory.validate(nextTargetParents);

        Map<String, String> nextSourceParents = null;
        if (crossKb) {
            nextSourceParents = new java.util.LinkedHashMap<>();
            for (Map.Entry<String, String> entry : sourceParents.entrySet()) {
                if (!subtreeKeys.contains(entry.getKey())) {
                    nextSourceParents.put(entry.getKey(), entry.getValue());
                }
            }
            KnowledgeDirectory.validate(nextSourceParents);
        }

        LocalDateTime now = LocalDateTime.now();
        if (crossKb) {
            for (String folderId : movedFolderIds) {
                if (folderMapper.moveToKb(folderId, sourceKbId, targetKbId) != 1) {
                    throw new ConflictException("目录分组已在其他窗口变化，请刷新后重试");
                }
                KbFolderEntity movedFolder = sourceFolderMap.get(folderId);
                if (movedFolder != null) {
                    movedFolder.setKbId(targetKbId);
                    targetFolders.add(movedFolder);
                }
            }
        }

        Map<String, Integer> folderCounters = new java.util.HashMap<>();
        Map<String, Integer> docOrdById = new java.util.HashMap<>();
        for (String key : nextTargetParents.keySet()) {
            if (!key.startsWith("d:")) continue;
            String id = key.substring(2);
            String folderId = KnowledgeDirectory.folderOf(key, nextTargetParents);
            docOrdById.put(id, folderCounters.merge(folderId, 1, Integer::sum));
        }

        for (String movedId : movedDocIds) {
            String newFolderId = KnowledgeDirectory.folderOf("d:" + movedId, nextTargetParents);
            int newOrd = docOrdById.getOrDefault(movedId, 1);
            if (docMapper.moveToKb(movedId, sourceKbId, targetKbId, newFolderId, newOrd, now) != 1) {
                throw new ConflictException("文档已在其他窗口变化，请刷新后重试");
            }
            DocEntity entity = sourceDocMap.get(movedId);
            if (entity != null) {
                entity.setKbId(targetKbId);
                entity.setFolderId(newFolderId);
                entity.setOrd(newOrd);
                entity.setRev(rev(entity) + 1);
                entity.setUpdatedAt(now);
                if (crossKb) {
                    targetDocs.add(entity);
                }
            }
        }

        String targetDirectory = serializeDirectory(nextTargetParents);
        if (kbMapper.updateDirectory(targetKbId, targetDirectory) != 1) {
            throw new ConflictException("目标知识库已变化，请刷新后重试");
        }
        targetKb.setDirectoryJson(targetDirectory);

        if (crossKb) {
            String sourceDirectory = serializeDirectory(nextSourceParents);
            if (kbMapper.updateDirectory(sourceKbId, sourceDirectory) != 1) {
                throw new ConflictException("源知识库已变化，请刷新后重试");
            }
            sourceKb.setDirectoryJson(sourceDirectory);
            if (conversationConversions != null) {
                conversationConversions.notifyNotesChanged(movedDocIds);
            }
        }

        DocEntity updatedRoot = sourceDocMap.get(docId);
        if (updatedRoot != null) {
            doc.setKbId(updatedRoot.getKbId());
            doc.setFolderId(updatedRoot.getFolderId());
            doc.setOrd(updatedRoot.getOrd());
            doc.setRev(updatedRoot.getRev());
            doc.setUpdatedAt(updatedRoot.getUpdatedAt());
        }
        DocDto movedDocDto = toDto(updatedRoot != null ? updatedRoot : doc);

        List<DocEntity> activeTargetDocs = targetDocs.stream()
                .filter(d -> d.getArchivedAt() == null)
                .sorted(Comparator.comparingInt(d -> docOrdById.getOrDefault(d.getId(),
                        d.getOrd() == null ? Integer.MAX_VALUE : d.getOrd())))
                .toList();
        KbDto targetKbDto = toDto(targetKb, targetFolders, docIdsByFolder(visibleDocs(activeTargetDocs)));

        KbDto sourceKbDto;
        if (!crossKb) {
            sourceKbDto = targetKbDto;
        } else {
            Set<String> movedFolderSet = new HashSet<>(movedFolderIds);
            Set<String> movedDocSet = new HashSet<>(movedDocIds);
            List<KbFolderEntity> remainingSourceFolders = sourceFolders.stream()
                    .filter(f -> !movedFolderSet.contains(f.getId()))
                    .toList();
            List<DocEntity> remainingSourceDocs = sourceDocs.stream()
                    .filter(d -> !movedDocSet.contains(d.getId()) && d.getArchivedAt() == null)
                    .toList();
            sourceKbDto = toDto(sourceKb, remainingSourceFolders, docIdsByFolder(visibleDocs(remainingSourceDocs)));
        }

        return new MoveDocResponse(movedDocDto, sourceKbDto, targetKbDto, List.copyOf(movedDocIds));
    }

    private String resolveRootLandingFolder(String targetKbId, List<KbFolderEntity> targetFolders,
            Map<String, String> targetParents) {
        for (Map.Entry<String, String> entry : targetParents.entrySet()) {
            if (entry.getKey().startsWith("f:") && entry.getValue().isEmpty()) {
                return entry.getKey();
            }
        }
        if (!targetFolders.isEmpty()) {
            return "f:" + targetFolders.get(0).getId();
        }
        KbFolderEntity defaultFolder = new KbFolderEntity();
        defaultFolder.setId("f" + UUID.randomUUID().toString().replace("-", "").substring(0, 16));
        defaultFolder.setKbId(targetKbId);
        defaultFolder.setName("文档");
        defaultFolder.setOrd(1);
        defaultFolder.setCascadeDel(false);
        folderMapper.insert(defaultFolder);
        targetFolders.add(defaultFolder);
        String key = "f:" + defaultFolder.getId();
        targetParents.put(key, "");
        return key;
    }

    private String resolveMoveBeforeSibling(String rawBefore, Integer sortOrder, String targetParentNode,
            Map<String, String> targetParents, Map<String, DocEntity> targetDocMap, Set<String> subtreeKeys) {
        if (StringUtils.hasText(rawBefore)) {
            String trimmed = rawBefore.trim();
            String beforeKey;
            if (trimmed.startsWith("f:") || trimmed.startsWith("d:")) {
                beforeKey = trimmed;
            } else if (targetParents.containsKey("d:" + trimmed)) {
                beforeKey = "d:" + trimmed;
            } else if (targetParents.containsKey("f:" + trimmed)) {
                beforeKey = "f:" + trimmed;
            } else {
                throw new BadRequestException("目标位置参考节点不存在");
            }
            if (!targetParents.containsKey(beforeKey) || subtreeKeys.contains(beforeKey)
                    || !Objects.equals(targetParents.get(beforeKey), targetParentNode)) {
                throw new BadRequestException("目标位置不在同一层目录中");
            }
            if (beforeKey.startsWith("d:")) {
                DocEntity siblingDoc = targetDocMap.get(beforeKey.substring(2));
                if (siblingDoc != null && siblingDoc.getArchivedAt() != null) {
                    throw new BadRequestException("目标参考文档已归档，请刷新目录后重试");
                }
            }
            return beforeKey;
        }
        if (sortOrder != null) {
            List<String> siblings = new ArrayList<>();
            for (Map.Entry<String, String> entry : targetParents.entrySet()) {
                String key = entry.getKey();
                if (!Objects.equals(entry.getValue(), targetParentNode) || subtreeKeys.contains(key)) continue;
                if (key.startsWith("d:")) {
                    DocEntity siblingDoc = targetDocMap.get(key.substring(2));
                    if (siblingDoc != null && siblingDoc.getArchivedAt() != null) continue;
                }
                siblings.add(key);
            }
            if (sortOrder < siblings.size()) {
                return siblings.get(sortOrder);
            }
        }
        return null;
    }

    private static java.util.LinkedHashSet<String> collectDirectorySubtree(Map<String, String> parents, String rootKey) {
        Map<String, List<String>> childrenByParent = new java.util.LinkedHashMap<>();
        for (Map.Entry<String, String> entry : parents.entrySet()) {
            childrenByParent.computeIfAbsent(entry.getValue(), ignored -> new ArrayList<>()).add(entry.getKey());
        }
        java.util.LinkedHashSet<String> subtree = new java.util.LinkedHashSet<>();
        java.util.Deque<String> stack = new java.util.ArrayDeque<>();
        stack.push(rootKey);
        while (!stack.isEmpty()) {
            String current = stack.pop();
            if (!subtree.add(current)) continue;
            List<String> children = childrenByParent.get(current);
            if (children != null) {
                for (int i = children.size() - 1; i >= 0; i--) {
                    stack.push(children.get(i));
                }
            }
        }
        return subtree;
    }

    private String serializeDirectory(Map<String, String> parents) {
        Map<String, String> snapshot = new java.util.LinkedHashMap<>(parents);
        snapshot.put("__order", String.join(",", parents.keySet()));
        return write(snapshot);
    }

    private void requireNoNestedChildren(String kbId, String node) {
        KbEntity kb = requireKb(kbId);
        Map<String, String> parents = directoryParents(kb,
                folderMapper.selectList(new QueryWrapper<KbFolderEntity>()
                        .select("id").isNull("deleted_at").eq("kb_id", kbId)),
                docMapper.selectList(aliveDocs().select(DocEntity::getId, DocEntity::getFolderId).eq(DocEntity::getKbId, kbId)));
        if (parents.containsValue(node)) throw new BadRequestException("请先移出子分组或子文档，再删除或归档当前节点");
    }

    private KbDto toDto(KbEntity kb, List<KbFolderEntity> folders, Map<String, List<String>> docIdsByFolder) {
        boolean personal = KnowledgeAccessService.isNotes(kb) && access != null && !access.systemCall();
        boolean canCreateDoc = !KnowledgeAccessService.isNotes(kb) && kb.getDeletedAt() == null
                && (access == null || access.canEdit(kb));
        List<FolderDto> folderDtos = folders.stream()
                .filter(f -> !personal || docIdsByFolder.containsKey(f.getId()))
                .map(f -> new FolderDto(f.getId(), personal ? "小记" : f.getName(), docIdsByFolder.getOrDefault(f.getId(), List.of())))
                .toList();
        return new KbDto(kb.getId(), kb.getName(), kb.getIcon(), kb.getColor(), null,
                kb.getAuto(), kb.getDescription(), folderDtos, kb.getGroupId(), kb.getPerm(),
                Boolean.TRUE.equals(kb.getNotes()), personal ? Map.of() : directoryOverrides(kb),
                personal ? List.of() : directoryOrder(kb), kb.getOwnerId(), canCreateDoc);
    }

    private DocDto toDto(DocEntity e) {
        List<BacklinkDto> backlinks = e.getDeletedAt() != null ? List.of()
                : visibleDocs(docMapper.selectBacklinkSources(e.getId())).stream()
                .map(source -> new BacklinkDto("doc", source.getId(), snippetOf(source))).toList();
        return toDtoWithBacklinks(e, backlinks);
    }

    /**
     * 单次解析每篇文档的出链，建立目标文档到来源文档的反向索引。
     *
     * <p>旧实现为每一篇目标文档重新扫描并解析全库出链，文档列表会退化成 O(n²)。索引构建后，
     * 列表路径只解析 n 次出链；单篇文档由 SQL 筛选引用来源，沿用相同摘要口径。
     */
    private Map<String, List<BacklinkDto>> backlinkIndex(List<DocEntity> docs) {
        return backlinkIndex(docs,
                source -> readList(source.getLinksJson(), LINKS_TYPE), this::snippetOf);
    }

    private Map<String, List<BacklinkDto>> backlinkIndex(List<DocEntity> docs,
            java.util.function.Function<DocEntity, List<DocLinkDto>> linksOf,
            java.util.function.Function<DocEntity, String> snippetOf) {
        Map<String, List<BacklinkDto>> backlinks = new java.util.LinkedHashMap<>();
        Set<String> aliveIds = docs.stream().map(DocEntity::getId).collect(Collectors.toSet());
        for (DocEntity source : docs) {
            List<DocLinkDto> links = linksOf.apply(source);
            if (links.isEmpty()) continue;
            BacklinkDto backlink = new BacklinkDto("doc", source.getId(), snippetOf.apply(source));
            links.stream()
                    .filter(link -> "doc".equals(link.type()))
                    .map(DocLinkDto::id)
                    .filter(targetId -> aliveIds.contains(targetId) && !source.getId().equals(targetId))
                    .distinct()
                    .forEach(targetId -> backlinks.computeIfAbsent(targetId, ignored -> new ArrayList<>())
                            .add(backlink));
        }
        return backlinks;
    }

    private DocDto toDtoWithBacklinks(DocEntity e, List<BacklinkDto> backlinks) {
        List<DocBlockDto> blocks = readList(e.getBlocksJson(), BLOCKS_TYPE);
        List<DocLinkDto> links = readList(e.getLinksJson(), LINKS_TYPE);
        return toDtoWithBacklinks(e, backlinks, links, blocks);
    }

    private DocDto toDtoWithBacklinks(DocEntity e, List<BacklinkDto> backlinks,
            List<DocLinkDto> links, List<DocBlockDto> blocks) {
        return new DocDto(e.getId(), e.getTitle(), e.getAuthorId(),
                stamp(e.getCreatedAt(), e.getCreatedLabel()), stamp(e.getUpdatedAt(), e.getUpdatedLabel()),
                e.getAuto(), withoutProjectLinks(links), blocks, richContentOf(e), backlinks, e.getKbId(), e.getFolderId(), rev(e),
                readList(e.getTagsJson(), new TypeReference<List<String>>() {}), true, Boolean.TRUE.equals(e.getSystemGenerated()),
                e.getPageType() == null ? "document" : e.getPageType(), e.getDrawingId(), Boolean.TRUE.equals(e.getAutoPolishDisabled()));
    }

    private static List<DocLinkDto> withoutProjectLinks(List<DocLinkDto> links) {
        return links.stream().filter(link -> !"project".equals(link.type())).toList();
    }

    /** 时间戳优先，老数据回落到升级前写死的展示文案。 */
    private static String stamp(LocalDateTime at, String legacyLabel) {
        return at != null ? iso(at) : legacyLabel;
    }

    static String iso(LocalDateTime at) {
        return at == null ? null : at.atZone(java.time.ZoneId.of("Asia/Shanghai"))
                .format(DateTimeFormatter.ISO_OFFSET_DATE_TIME);
    }

    private static LocalDateTime expiry(LocalDateTime deletedAt) {
        return deletedAt == null ? null : deletedAt.plusDays(TRASH_DAYS);
    }

    private static int rev(DocEntity e) {
        return e.getRev() == null ? 1 : e.getRev();
    }

    /** 小记没填标题时，用正文首行当标题，太长则截断。 */
    private static String titleFrom(List<DocBlockDto> blocks) {
        for (DocBlockDto b : blocks) {
            String text = firstText(b);
            if (text != null && !text.isBlank()) {
                String t = text.trim();
                return t.length() > 30 ? t.substring(0, 30) + "…" : t;
            }
        }
        return "未命名小记";
    }

    private static String titleFrom(RichDocContentDto content, List<DocBlockDto> blocks) {
        if (content != null && content.markdown() != null) {
            String plain = markdownPlainText(content.markdown());
            if (!plain.isBlank()) return plain.length() > 30 ? plain.substring(0, 30) + "…" : plain;
        }
        return titleFrom(blocks);
    }

    private boolean sameRichContent(DocEntity entity, RichDocContentDto content) {
        if (content == null) {
            return entity.getContentJson() == null && entity.getContentMarkdown() == null
                    && entity.getContentVersion() == null;
        }
        String document = content.document() == null ? null : write(content.document());
        return Objects.equals(document, entity.getContentJson())
                && Objects.equals(content.markdown(), entity.getContentMarkdown())
                && Objects.equals(content.version(), entity.getContentVersion());
    }

    private static String firstText(DocBlockDto b) {
        if (b.h() != null) {
            return b.h();
        }
        if (b.p() != null) {
            return b.p();
        }
        if (b.call() != null) {
            return b.call();
        }
        if (b.ul() != null && !b.ul().isEmpty()) {
            return b.ul().get(0);
        }
        if (b.q() != null && !b.q().isEmpty()) {
            return b.q().get(0);
        }
        return null;
    }

    private String snippetOf(DocEntity e) {
        return snippetOf(e, readList(e.getBlocksJson(), BLOCKS_TYPE));
    }

    private String snippetOf(DocEntity e, List<DocBlockDto> blocks) {
        if (e.getContentMarkdown() != null && !e.getContentMarkdown().isBlank()) {
            String plain = markdownPlainText(e.getContentMarkdown());
            return plain.length() > 60 ? plain.substring(0, 60) + "…" : plain;
        }
        for (DocBlockDto b : blocks) {
            String text = b.p() != null ? b.p() : b.h() != null ? b.h() : b.call();
            if (text != null && !text.isBlank()) {
                return text.length() > 60 ? text.substring(0, 60) + "…" : text;
            }
        }
        return e.getTitle();
    }

    /** 高级正文请求的版本、规模、节点和危险 URL 白名单校验。 */
    private RichDocContentDto checkedRichContent(RichDocContentDto content) {
        if (content == null) return null;
        if (!Objects.equals(content.version(), RICH_CONTENT_VERSION)) {
            throw new BadRequestException("暂不支持该文档正文版本");
        }
        String markdown = content.markdown() == null ? "" : content.markdown();
        if (markdown.length() > MAX_RICH_CONTENT_LENGTH) {
            throw new BadRequestException("文档正文不能超过 1000000 个字符");
        }
        if (markdown.regionMatches(true, 0, "data:", 0, 5)
                || Pattern.compile("(?i)\\]\\(\\s*(?:javascript|data):").matcher(markdown).find()) {
            throw new BadRequestException("文档正文包含不安全的链接或内嵌数据");
        }
        String proseMarkdown = markdown.replaceAll("(?s)```.*?```", "").replaceAll("`[^`]*`", "");
        // Tiptap 表格的 Markdown 投影用无属性 <br> 表示单元格内换行。
        // 只从校验副本移除该安全形式，保留正文及 JSON；带属性或其他 HTML 仍拒绝。
        proseMarkdown = proseMarkdown.replaceAll("(?i)<br\\s*/?>", "");
        if (Pattern.compile("(?i)<\\s*/?\\s*[a-z][^>]*>").matcher(proseMarkdown).find()) {
            throw new BadRequestException("高级文档正文不接受原始 HTML");
        }
        JsonNode document = content.document();
        if (KnowledgeSheetContent.isWorkbook(content)) {
            KnowledgeSheetContent.validate(content);
            return new RichDocContentDto(RICH_CONTENT_VERSION, document, markdown);
        }
        if (document != null && !document.isNull()) {
            String serialized = write(document);
            if (serialized.length() > MAX_RICH_CONTENT_LENGTH) {
                throw new BadRequestException("文档结构不能超过 1000000 个字符");
            }
            int[] count = {0};
            validateRichNode(document, count);
            if (!"doc".equals(document.path("type").asText())) {
                throw new BadRequestException("文档结构必须以 doc 节点开始");
            }
        }
        return new RichDocContentDto(RICH_CONTENT_VERSION,
                document == null || document.isNull() ? null : document, markdown);
    }

    /** 校验私人原稿的富文本安全与大小，不改变原始字符串或结构。 */
    public void validateNoteSource(RichDocContentDto content) {
        checkedRichContent(content);
    }

    private void validateRichNode(JsonNode node, int[] count) {
        if (!node.isObject() || ++count[0] > MAX_RICH_NODE_COUNT) {
            throw new BadRequestException("文档结构不合法或超过 5000 个节点");
        }
        String type = node.path("type").asText();
        if (!RICH_NODE_TYPES.contains(type)) {
            throw new BadRequestException("文档包含不支持的节点：" + type);
        }
        JsonNode marks = node.get("marks");
        if (marks != null) {
            if (!marks.isArray()) throw new BadRequestException("文档文字样式不合法");
            for (JsonNode mark : marks) {
                String markType = mark.path("type").asText();
                if (!RICH_MARK_TYPES.contains(markType)) {
                    throw new BadRequestException("文档包含不支持的文字样式：" + markType);
                }
                validateRichAttrs(mark.get("attrs"), markType);
            }
        }
        validateRichAttrs(node.get("attrs"), type);
        JsonNode children = node.get("content");
        if (children != null) {
            if (!children.isArray()) throw new BadRequestException("文档子节点不合法");
            children.forEach(child -> validateRichNode(child, count));
        }
    }

    private void validateRichAttrs(JsonNode attrs, String nodeType) {
        if (attrs == null || attrs.isNull()) return;
        if (!attrs.isObject()) throw new BadRequestException("文档节点属性不合法");
        attrs.fields().forEachRemaining(entry -> {
            if ("image".equals(nodeType) && Set.of("borderWidth", "borderStyle", "borderColor").contains(entry.getKey())) {
                JsonNode value = entry.getValue();
                boolean valid = switch (entry.getKey()) {
                    case "borderWidth" -> value.isIntegralNumber() && value.canConvertToInt()
                            && value.intValue() >= 0 && value.intValue() <= 8;
                    case "borderStyle" -> value.isTextual() && Set.of("solid", "dashed").contains(value.asText());
                    default -> value.isNull() || (value.isTextual() && value.asText().matches("#[0-9a-fA-F]{6}"));
                };
                if (!valid) throw new BadRequestException("图片边框属性不合法");
                return;
            }
            // 编辑器会为普通有序列表生成 type:null；粘贴列表还可能带 HTML 编号样式。
            if ("orderedList".equals(nodeType) && "type".equals(entry.getKey())) {
                JsonNode style = entry.getValue();
                if (!style.isNull() && (!style.isTextual()
                        || !Set.of("1", "a", "A", "i", "I").contains(style.asText()))) {
                    throw new BadRequestException("有序列表编号样式不受支持");
                }
                return;
            }
            if ("image".equals(nodeType) && "indent".equals(entry.getKey())) {
                JsonNode indent = entry.getValue();
                if (!indent.isIntegralNumber() || !indent.canConvertToInt()
                        || indent.intValue() < 0 || indent.intValue() > 8) {
                    throw new BadRequestException("图片缩进必须为 0–8 级整数");
                }
                return;
            }
            if (Set.of("bulletList", "orderedList", "taskList").contains(nodeType == null ? "" : nodeType)
                    && "indent".equals(entry.getKey())) {
                JsonNode indent = entry.getValue();
                if (!indent.isIntegralNumber() || !indent.canConvertToInt()
                        || indent.intValue() < 0 || indent.intValue() > 8) {
                    throw new BadRequestException("列表缩进必须为 0–8 级整数");
                }
                return;
            }
            if (!RICH_ATTRS.contains(entry.getKey())) {
                throw new BadRequestException("文档包含不支持的节点属性：" + entry.getKey());
            }
            JsonNode value = entry.getValue();
            if (value.isTextual() && value.asText().length() > 20_000) {
                throw new BadRequestException("文档节点属性过长");
            }
            if (("href".equals(entry.getKey()) || "src".equals(entry.getKey()) || "url".equals(entry.getKey())
                    || "snapshot".equals(entry.getKey()))
                    && value.isTextual() && !value.asText().isBlank() && !safeRichUrl(value.asText())
                    && !("link".equals(nodeType) && "href".equals(entry.getKey())
                        && CODEX_THREAD_URL.matcher(value.asText()).matches())) {
                throw new BadRequestException("文档包含不安全的资源地址");
            }
            if (("color".equals(entry.getKey()) || "backgroundColor".equals(entry.getKey()))
                    && value.isTextual() && !RICH_COLORS.contains(value.asText().toLowerCase())) {
                throw new BadRequestException("文档颜色不在允许的色板中");
            }
            if ("textAlign".equals(entry.getKey()) && value.isTextual()
                    && !Set.of("left", "center", "right").contains(value.asText())) {
                throw new BadRequestException("文档对齐方式不受支持");
            }
            if ("align".equals(entry.getKey()) && value.isTextual()
                    && !Set.of("left", "center", "right").contains(value.asText())) {
                throw new BadRequestException("图片对齐方式不受支持");
            }
            if ("kind".equals(entry.getKey()) && value.isTextual()
                    && !Set.of("info", "success", "warning", "danger").contains(value.asText())) {
                throw new BadRequestException("提示块类型不受支持");
            }
            if ("target".equals(entry.getKey()) && value.isTextual() && !"_blank".equals(value.asText())) {
                throw new BadRequestException("链接打开方式不受支持");
            }
            if ("rel".equals(entry.getKey()) && value.isTextual()
                    && !"noopener noreferrer".equals(value.asText())) {
                throw new BadRequestException("链接安全属性不受支持");
            }
        });
    }

    private static final Pattern CODEX_THREAD_URL = Pattern.compile(
            "codex://threads/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
            Pattern.CASE_INSENSITIVE);

    private static boolean safeRichUrl(String raw) {
        String value = raw == null ? "" : raw.trim().toLowerCase();
        return value.startsWith("https://") || value.startsWith("http://") || value.startsWith("/")
                || value.startsWith("./") || value.startsWith("../") || value.startsWith("#")
                || value.startsWith("mailto:") || value.startsWith("tel:");
    }

    private void applyRichContent(DocEntity entity, RichDocContentDto supplied) {
        if (KnowledgeSheetContent.isWorkbook(supplied) && !"spreadsheet".equals(entity.getPageType()))
            throw new BadRequestException("工作簿只能保存在独立表格页");
        RichDocContentDto content = checkedRichContent(supplied);
        entity.setContentVersion(content == null ? null : content.version());
        entity.setContentJson(content == null || content.document() == null ? null : write(content.document()));
        entity.setContentMarkdown(content == null ? null : content.markdown());
    }

    private void applyRichContent(DocTemplateEntity entity, RichDocContentDto supplied) {
        if (KnowledgeSheetContent.isWorkbook(supplied)) throw new BadRequestException("工作簿不支持文档模板");
        RichDocContentDto content = checkedRichContent(supplied);
        entity.setContentVersion(content == null ? null : content.version());
        entity.setContentJson(content == null || content.document() == null ? null : write(content.document()));
        entity.setContentMarkdown(content == null ? null : content.markdown());
    }

    private RichDocContentDto richContentOf(DocEntity entity) {
        return richContent(entity.getContentVersion(), entity.getContentJson(), entity.getContentMarkdown());
    }

    private RichDocContentDto richContentOf(DocTemplateEntity entity) {
        return richContent(entity.getContentVersion(), entity.getContentJson(), entity.getContentMarkdown());
    }

    private RichDocContentDto richContent(Integer version, String document, String markdown) {
        if (version == null && document == null && markdown == null) return null;
        JsonNode parsed = null;
        if (document != null && !document.isBlank()) {
            try {
                parsed = json.readTree(document);
            } catch (JsonProcessingException ignored) {
                // 历史损坏的高级结构不阻断整篇文档，前端会回落 Markdown 或旧块。
            }
        }
        return new RichDocContentDto(version == null ? RICH_CONTENT_VERSION : version, parsed,
                markdown == null ? "" : markdown);
    }

    private static String markdownPlainText(String markdown) {
        return markdown
                .replaceAll("(?s)```.*?```", " ")
                .replaceAll("(?m)^[ \\t]*\\[wao-list-indent\\]: # \\\"[0-8]\\\"[ \\t]*(?:\\r?\\n|$)", "")
                .replaceAll("!\\[[^]]*]\\([^)]*\\)", " ")
                .replaceAll("!\\[[^]]*]|[>#*_`~|]", " ")
                .replaceAll("\\[([^]]+)]\\([^)]*\\)", "$1")
                .replaceAll("\\s+", " ").trim();
    }

    private <T> List<T> readList(String value, TypeReference<List<T>> type) {
        if (value == null || value.isBlank()) {
            return new ArrayList<>();
        }
        try {
            return json.readValue(value, type);
        } catch (JsonProcessingException ex) {
            return new ArrayList<>();
        }
    }

    private String write(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException ex) {
            return "[]";
        }
    }

    private static String blankOr(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value.trim();
    }

    private static int nextOrd(Long existingCount) {
        return (existingCount == null ? 0 : existingCount.intValue()) + 1;
    }
}
