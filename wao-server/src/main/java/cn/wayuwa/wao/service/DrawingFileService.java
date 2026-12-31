package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.DrawingFileEntity;
import cn.wayuwa.wao.domain.DrawingFileVersionEntity;
import cn.wayuwa.wao.dto.CreateDrawingFileRequest;
import cn.wayuwa.wao.dto.DrawingFileDto;
import cn.wayuwa.wao.dto.DrawingFileSummaryDto;
import cn.wayuwa.wao.dto.DrawingFileVersionDto;
import cn.wayuwa.wao.dto.RenameDrawingFileRequest;
import cn.wayuwa.wao.dto.SaveDrawingFileRequest;
import cn.wayuwa.wao.dto.TrashEntryDto;
import cn.wayuwa.wao.mapper.DrawingFileMapper;
import cn.wayuwa.wao.mapper.DrawingPublicShareMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/** 按成员归属管理草图文件（支持 Excalidraw 与 Draw.io）。 */
@Service
public class DrawingFileService {
    @org.springframework.beans.factory.annotation.Autowired
    private KnowledgeAccessService knowledgeAccess;

    @org.springframework.beans.factory.annotation.Autowired
    private cn.wayuwa.wao.mapper.DrawingGroupMapper groups;

    @org.springframework.beans.factory.annotation.Autowired
    private DrawingPublicShareMapper publicShares;

    @org.springframework.beans.factory.annotation.Autowired
    @org.springframework.context.annotation.Lazy
    private KnowledgeService knowledge;

    public static final String ENGINE_EXCALIDRAW = "excalidraw";
    public static final String ENGINE_DRAWIO = "drawio";
    public static final String DRAWIO_SCENE_TYPE = "wao-drawio";
    public static final String DEFAULT_TITLE = "未命名草图";
    public static final String EMPTY_SCENE = "{\"type\":\"excalidraw\",\"version\":2,\"source\":\"https://wao.wayuwa.cn\",\"elements\":[],\"appState\":{},\"files\":{}}";
    public static final String EMPTY_DRAWIO_SCENE =
            "{\"type\":\"wao-drawio\",\"version\":1,"
            + "\"xml\":\"<mxfile host=\\\"wao\\\" compressed=\\\"false\\\"><diagram id=\\\"page-1\\\" name=\\\"Page-1\\\"><mxGraphModel><root><mxCell id=\\\"0\\\"/><mxCell id=\\\"1\\\" parent=\\\"0\\\"/></root></mxGraphModel></diagram></mxfile>\","
            + "\"previewSvg\":\"\",\"previewPng\":\"\","
            + "\"stats\":{\"nodeCount\":0,\"edgeCount\":0,\"pageCount\":1},"
            + "\"extractedText\":[],"
            + "\"appState\":{\"viewBackgroundColor\":\"#ffffff\"},"
            + "\"elements\":[],\"files\":{}}";
    static final int MAX_SCENE_BYTES = 50_000_000;
    static final int MAX_PREVIEW_BYTES = 2_000_000;
    private static final Pattern XML_XXE_PATTERN = Pattern.compile("<!\\s*(?:doctype|entity)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SVG_SCRIPT_PATTERN = Pattern.compile("<\\s*script\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern SVG_JS_URI_PATTERN = Pattern.compile("javascript\\s*:", Pattern.CASE_INSENSITIVE);
    private static final Pattern MXFILE_OPEN_TAG_PATTERN = Pattern.compile("^<mxfile(\\s[^>]*?)?(/?)>", Pattern.CASE_INSENSITIVE);
    private static final Pattern XML_ATTR_PATTERN = Pattern.compile("([A-Za-z_:][\\w:.-]*)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')");
    private static final java.util.Set<String> VOLATILE_MXFILE_ATTRS = java.util.Set.of(
            "modified", "etag", "agent", "useragent", "version", "host", "editor", "type");
    private static final java.util.Set<String> RESERVED_GROUP_IDS =
            java.util.Set.of("__all__", "__ungrouped__");

    private final DrawingFileMapper mapper;
    private final ObjectMapper json;

    public DrawingFileService(DrawingFileMapper mapper, ObjectMapper json) {
        this.mapper = mapper;
        this.json = json;
    }

    /** 列出当前成员的草图元数据，不读取大体积场景。 */
    public List<DrawingFileSummaryDto> list(String memberId) {
        return list(memberId, null, null);
    }

    /** 列出当前成员的草图元数据，支持向后兼容可选 limit/offset 分页。 */
    public List<DrawingFileSummaryDto> list(String memberId, Integer limit, Integer offset) {
        ListPageSupport.validate(limit, offset);
        List<DrawingFileEntity> visible = visibleOwned(memberId);
        return ListPageSupport.slice(visible, limit, offset).stream().map(this::summary).toList();
    }

    /** 计算草图列表轻量强 ETag（绝不读取 scene_json，纳入成员、分页参数与可见草图标量元数据）。 */
    public String listEtag(String memberId, Integer limit, Integer offset) {
        ListPageSupport.validate(limit, offset);
        List<DrawingFileEntity> visible = visibleOwned(memberId);
        List<DrawingFileEntity> page = ListPageSupport.slice(visible, limit, offset);
        var md = ListPageSupport.sha256();
        ListPageSupport.feed(md, "drawings-v1");
        ListPageSupport.feed(md, memberId);
        ListPageSupport.feed(md, limit);
        ListPageSupport.feed(md, offset);
        ListPageSupport.feed(md, visible.size());
        for (DrawingFileEntity e : page) {
            ListPageSupport.feed(md, e.getId());
            ListPageSupport.feed(md, e.getTitle());
            ListPageSupport.feed(md, normalizeEngine(e.getEngine()));
            ListPageSupport.feed(md, e.getRevision());
            ListPageSupport.feed(md, e.getCreatedAt());
            ListPageSupport.feed(md, e.getUpdatedAt());
            ListPageSupport.feed(md, e.getKbId());
            ListPageSupport.feed(md, e.getDocId());
        }
        return ListPageSupport.finishEtag(md);
    }

    private List<DrawingFileEntity> visibleOwned(String memberId) {
        return mapper.listOwned(memberId).stream()
                .filter(file -> file.getKbId() == null || knowledgeAccess == null || knowledgeAccess.visible(file.getKbId(), memberId))
                .toList();
    }

    /** 原子新建当前成员的草图，支持用同一次请求标识安全重试。 */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public DrawingFileDto create(CreateDrawingFileRequest request, String memberId) {
        String requestId = request == null ? null : request.requestId();
        String id = "dr" + (requestId == null ? UUID.randomUUID() :
                UUID.nameUUIDFromBytes((memberId + ":drawing:" + requestId).getBytes(StandardCharsets.UTF_8)))
                .toString().replace("-", "").substring(0, 28);
        if (requestId != null && mapper.selectById(id) != null) return get(id, memberId);
        String groupId = request == null ? null : request.groupId();
        if (groupId != null && !groupId.isBlank() && groups.owned(groupId, memberId) == 0) throw new NotFoundException("分组不存在");
        String engine = resolveRequestedEngine(request == null ? null : request.engine());
        String initialScene = request == null ? null : request.sceneJson();
        if (initialScene != null) validateScene(engine, initialScene);
        LocalDateTime now = LocalDateTime.now();
        DrawingFileEntity entity = new DrawingFileEntity();
        entity.setId(id);
        entity.setOwnerMemberId(memberId);
        entity.setTitle(normalizeTitle(request == null ? null : request.title(), true));
        entity.setEngine(engine);
        entity.setSceneJson(initialScene == null ? emptySceneFor(engine) : initialScene);
        entity.setRevision(1);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        try {
            mapper.insert(entity);
        } catch (org.springframework.dao.DuplicateKeyException error) {
            if (requestId == null) throw error;
            return get(id, memberId);
        }
        if (groupId != null && !groupId.isBlank()) groups.assign(memberId, entity.getId(), groupId);
        if (initialScene != null) recordVersion(entity);
        return dto(entity, memberId);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public cn.wayuwa.wao.dto.DocDto collect(String id, String memberId, String kbId, String folderId, int revision) {
        var file = mapper.lockOwnedForCollection(id, memberId);
        if (file == null) throw notFound();
        return KnowledgeAccessService.asMember(memberId,
                () -> knowledge.collectDrawing(file, memberId, kbId, folderId, revision));
    }

    public void linkDocument(String id, String docId, String memberId) {
        if (mapper.linkDocument(id, docId, memberId) != 1) throw new BadRequestException("关联知识库画板失败");
    }

    /** 读取当前成员的一份草图；他人文件按不存在处理。 */
    public DrawingFileDto get(String id, String memberId) {
        return dto(required(id, memberId), memberId);
    }

    /** 仅读取当前成员可见草图的元信息，不加载 scene_json。 */
    public DrawingFileSummaryDto getSummary(String id, String memberId) {
        DrawingFileEntity entity = mapper.findOwnedSummary(id, memberId);
        if (entity == null && knowledgeAccess != null) entity = mapper.findKnowledgeSummary(id);
        return summary(requireAccessible(entity, memberId));
    }

    public DrawingFileDto get(String id, String memberId, int knownRevision) {
        DrawingFileEntity file = mapper.findOwnedAtRevision(id, memberId, knownRevision);
        if (file == null && knowledgeAccess != null) file = mapper.findKnowledgeAtRevision(id, knownRevision);
        return dto(requireAccessible(file, memberId), memberId);
    }

    /**
     * 使用乐观版本保存画布；旧版本不得覆盖其它页面已保存的新内容。
     *
     * @return 保存后的新版本快照
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public DrawingFileDto save(String id, SaveDrawingFileRequest request, String memberId) {
        DrawingFileEntity before = required(id, memberId);
        String engine = normalizeEngine(before.getEngine());
        validateSaveScene(engine, request.sceneJson());
        if (sameScene(engine, before.getSceneJson(), request.sceneJson())) return dto(before, memberId);
        LocalDateTime now = LocalDateTime.now();
        int changed = mapper.saveScene(id, before.getOwnerMemberId(), request.sceneJson(), request.revision(), now);
        if (changed == 0) {
            DrawingFileEntity latest = required(id, memberId);
            if (latest == null) throw notFound();
            if (sameScene(engine, latest.getSceneJson(), request.sceneJson())) return dto(latest, memberId);
            throw new ConflictException("草图已在其它页面被修改，当前草稿已保留，请重新加载后处理");
        }
        DrawingFileEntity saved = required(id, memberId);
        recordVersion(saved);
        return dto(saved, memberId);
    }

    /** 列出当前成员可恢复的最近三个真实内容版本。 */
    public List<DrawingFileVersionDto> versions(String id, String memberId) {
        DrawingFileEntity file = required(id, memberId);
        return mapper.listVersions(id, file.getOwnerMemberId()).stream()
                .map(version -> new DrawingFileVersionDto(version.getRevision(), version.getCreatedAt()))
                .toList();
    }

    /**
     * 把指定历史场景恢复为一个新的单调递增版本，不回退乐观锁版本号。
     *
     * @return 恢复后新生成的当前版本
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public DrawingFileDto restore(String id, int historicalRevision, int expectedRevision, String memberId) {
        DrawingFileEntity file = required(id, memberId);
        DrawingFileVersionEntity historical = mapper.findVersion(id, historicalRevision, file.getOwnerMemberId());
        if (historical == null) throw new NotFoundException("草图历史版本不存在");
        return save(id, new SaveDrawingFileRequest(historical.getSceneJson(), expectedRevision), memberId);
    }

    /** 关联画板通过知识库文档改名，沿用文档权限、修订与发现更新链路。 */
    @Transactional
    public DrawingFileSummaryDto rename(String id, RenameDrawingFileRequest request, String memberId) {
        DrawingFileEntity file = required(id, memberId);
        String title = normalizeTitle(request.title(), false);
        if (file.getDocId() != null) {
            KnowledgeAccessService.asMember(memberId, () -> knowledge.updateDoc(file.getDocId(),
                    new cn.wayuwa.wao.dto.PatchDocRequest(title, null, null, null)));
        } else if (mapper.linkedDocumentCount(id) > 0) {
            throw notFound();
        }
        if (mapper.renameOwned(id, file.getOwnerMemberId(), title, LocalDateTime.now()) == 0) throw notFound();
        return summary(required(id, memberId));
    }

    /** 将当前成员的独立草图移入回收站，保留画布、版本和分组。 */
    @Transactional
    public void delete(String id, String memberId) {
        required(id, memberId);
        if (mapper.linkedDocumentCount(id) > 0) throw new BadRequestException("此画板由知识库管理，请在知识库中移入回收站");
        LocalDateTime now = LocalDateTime.now();
        if (mapper.moveToTrash(id, memberId, now) != 1) throw notFound();
        revokeShares(id, now);
    }

    void revokeShares(String id, LocalDateTime now) {
        publicShares.revokeForDrawing(id, now);
    }

    public List<TrashEntryDto> listTrash(String memberId) {
        return mapper.listTrash(memberId, LocalDateTime.now().minusDays(KnowledgeService.TRASH_DAYS)).stream()
                .map(row -> new TrashEntryDto("drawing", row.id(), row.title(),
                        row.groupName() == null ? "未分组" : row.groupName(),
                        KnowledgeService.iso(row.deletedAt()), memberId,
                        KnowledgeService.iso(row.deletedAt().plusDays(KnowledgeService.TRASH_DAYS))))
                .toList();
    }

    public void restoreTrash(String id, String memberId) {
        if (mapper.restoreTrash(id, memberId, LocalDateTime.now().minusDays(KnowledgeService.TRASH_DAYS)) != 1) {
            throw notFound();
        }
    }

    public int purgeExpiredTrash(LocalDateTime now) {
        return mapper.purgeTrash(now.minusDays(KnowledgeService.TRASH_DAYS));
    }

    /**
     * 删除当前成员的自建草图分组：在同一事务中先把组内画板移至未分组，再删除分组并清理目录排序中的分组键。
     */
    @Transactional
    public void deleteGroup(String id, String memberId) {
        String normalizedId = id == null ? "" : id.trim();
        if (normalizedId.isEmpty() || RESERVED_GROUP_IDS.contains(normalizedId)) {
            throw new BadRequestException("系统默认分组不可删除");
        }
        if (groups.owned(normalizedId, memberId) == 0) {
            throw new NotFoundException("分组不存在");
        }
        groups.unassignGroup(memberId, normalizedId);
        if (groups.deleteGroup(normalizedId, memberId) == 0) {
            throw new NotFoundException("分组不存在");
        }
        removeGroupFromDirectoryOrder(memberId, normalizedId);
    }

    private void removeGroupFromDirectoryOrder(String memberId, String groupId) {
        var saved = groups.directoryOrder(memberId);
        if (saved == null || saved.orderJson() == null || saved.orderJson().isBlank()) return;
        try {
            List<String> order = json.readValue(saved.orderJson(),
                    new com.fasterxml.jackson.core.type.TypeReference<List<String>>() {});
            String targetKey = "g:" + groupId;
            if (!order.contains(targetKey)) return;
            List<String> cleaned = order.stream().filter(item -> !targetKey.equals(item)).toList();
            groups.replaceDirectoryOrder(memberId, json.writeValueAsString(cleaned));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("草图排序数据无法更新", e);
        }
    }

    /** 原子复制已授权的云端场景，副本属于当前成员，不关联原知识库文档。 */
    @Transactional
    public DrawingFileDto copy(String id, String memberId) {
        DrawingFileEntity source = required(id, memberId);
        DrawingFileEntity copy = new DrawingFileEntity();
        LocalDateTime now = LocalDateTime.now();
        copy.setId("dr" + UUID.randomUUID().toString().replace("-", "").substring(0, 28));
        copy.setOwnerMemberId(memberId);
        String title = source.getTitle();
        copy.setTitle(title.substring(0, Math.min(title.length(), 125)) + " 副本");
        copy.setEngine(normalizeEngine(source.getEngine()));
        copy.setSceneJson(source.getSceneJson());
        copy.setRevision(1);
        copy.setCreatedAt(now); copy.setUpdatedAt(now);
        mapper.insert(copy);
        if (groups != null) {
            String group = groups.groupOf(memberId, id);
            if (group != null) groups.assign(memberId, copy.getId(), group);
        }
        return dto(copy, memberId);
    }

    private DrawingFileEntity required(String id, String memberId) {
        DrawingFileEntity entity = mapper.findOwned(id, memberId);
        if (entity == null && knowledgeAccess != null) entity = mapper.findKnowledge(id);
        return requireAccessible(entity, memberId);
    }

    private DrawingFileEntity requireAccessible(DrawingFileEntity entity, String memberId) {
        if (entity == null) throw notFound();
        if (entity.getKbId() != null && knowledgeAccess != null && !knowledgeAccess.visible(entity.getKbId(), memberId)) throw notFound();
        return entity;
    }

    private String normalizeTitle(String value, boolean defaultWhenBlank) {
        String title = value == null ? "" : value.trim();
        if (title.isEmpty() && defaultWhenBlank) return DEFAULT_TITLE;
        if (title.isEmpty() || title.length() > 128) throw new BadRequestException("草图名称须为 1～128 个字符");
        return title;
    }

    static String normalizeEngine(String value) {
        if (value == null || value.isBlank()) return ENGINE_EXCALIDRAW;
        String trimmed = value.trim();
        return ENGINE_DRAWIO.equals(trimmed) ? ENGINE_DRAWIO : ENGINE_EXCALIDRAW;
    }

    private static String resolveRequestedEngine(String value) {
        if (value == null || value.isBlank()) return ENGINE_EXCALIDRAW;
        String trimmed = value.trim();
        if (ENGINE_EXCALIDRAW.equals(trimmed) || ENGINE_DRAWIO.equals(trimmed)) return trimmed;
        throw new BadRequestException("不支持的画板引擎：" + trimmed);
    }

    private static String emptySceneFor(String engine) {
        return ENGINE_DRAWIO.equals(engine) ? EMPTY_DRAWIO_SCENE : EMPTY_SCENE;
    }

    void validateScene(String engine, String sceneJson) {
        JsonNode root = parseSceneRoot(sceneJson);
        if (ENGINE_DRAWIO.equals(engine)) {
            if (!root.isObject() || !DRAWIO_SCENE_TYPE.equals(root.path("type").asText())) {
                throw new BadRequestException("画布内容不是完整的 Draw.io 场景");
            }
            validateDrawioPayload(root);
            return;
        }
        if (root.isObject() && DRAWIO_SCENE_TYPE.equals(root.path("type").asText())) {
            throw new BadRequestException("画布内容与 Excalidraw 引擎不匹配");
        }
        validateExcalidrawPayload(root);
    }

    private void validateSaveScene(String engine, String sceneJson) {
        JsonNode root = parseSceneRoot(sceneJson);
        if (ENGINE_DRAWIO.equals(engine)) {
            if (!root.isObject() || !DRAWIO_SCENE_TYPE.equals(root.path("type").asText())) {
                throw new ConflictException("该画板为 Draw.io 格式，请升级 WAO 客户端后再编辑");
            }
            validateDrawioPayload(root);
            return;
        }
        if (root.isObject() && DRAWIO_SCENE_TYPE.equals(root.path("type").asText())) {
            throw new ConflictException("该画板为 Excalidraw 格式，不能写入 Draw.io 内容");
        }
        validateExcalidrawPayload(root);
    }

    private JsonNode parseSceneRoot(String sceneJson) {
        if (sceneJson == null) {
            throw new BadRequestException("画布内容不能为空");
        }
        if (sceneJson.getBytes(StandardCharsets.UTF_8).length > MAX_SCENE_BYTES) {
            throw new BadRequestException("画布内容超过 50MB");
        }
        try {
            JsonNode root = json.readTree(sceneJson);
            if (root == null) throw new BadRequestException("画布内容不是有效 JSON");
            return root;
        } catch (JsonProcessingException exception) {
            throw new BadRequestException("画布内容不是有效 JSON");
        }
    }

    private void validateExcalidrawPayload(JsonNode root) {
        if (!root.isObject() || !root.path("elements").isArray()
                || !root.path("appState").isObject()
                || (root.has("files") && !root.path("files").isObject())) {
            throw new BadRequestException("画布内容不是完整的 Excalidraw 场景");
        }
    }

    private void validateDrawioPayload(JsonNode root) {
        JsonNode xmlNode = root.get("xml");
        if (xmlNode == null || !xmlNode.isTextual() || xmlNode.asText().isBlank()) {
            throw new BadRequestException("Draw.io 画布缺少有效的 XML 内容");
        }
        String xml = xmlNode.asText();
        if (!xml.contains("<mxfile") && !xml.contains("<mxGraphModel")) {
            throw new BadRequestException("Draw.io XML 缺少 mxfile 或 mxGraphModel 结构");
        }
        if (XML_XXE_PATTERN.matcher(xml).find()) {
            throw new BadRequestException("Draw.io XML 包含不允许的文档声明");
        }
        if (root.has("previewSvg") && !root.get("previewSvg").isNull()) {
            JsonNode svgNode = root.get("previewSvg");
            if (!svgNode.isTextual()) {
                throw new BadRequestException("Draw.io 预览 SVG 格式无效");
            }
            String svg = svgNode.asText();
            if (!svg.isEmpty() && !isSafePreviewSvg(svg)) {
                throw new BadRequestException("Draw.io 预览 SVG 超过 2MB 或包含不安全脚本");
            }
        }
        if (root.has("previewPng") && !root.get("previewPng").isNull()) {
            JsonNode pngNode = root.get("previewPng");
            if (!pngNode.isTextual() || !isSafePreviewPng(pngNode.asText())) {
                throw new BadRequestException("Draw.io 预览 PNG 格式无效或超过 2MB");
            }
        }
        if (root.has("extractedText") && !root.get("extractedText").isNull()) {
            JsonNode extracted = root.get("extractedText");
            if (!extracted.isArray()) {
                throw new BadRequestException("Draw.io extractedText 必须为字符串数组");
            }
            for (JsonNode item : extracted) {
                if (!item.isTextual()) {
                    throw new BadRequestException("Draw.io extractedText 必须为字符串数组");
                }
            }
        }
    }

    static boolean isSafePreviewSvg(String svg) {
        if (svg == null) return false;
        if (svg.getBytes(StandardCharsets.UTF_8).length > MAX_PREVIEW_BYTES) return false;
        if (SVG_SCRIPT_PATTERN.matcher(svg).find()) return false;
        if (SVG_JS_URI_PATTERN.matcher(svg).find()) return false;
        return !hasInlineEventHandlerAttribute(svg);
    }

    static boolean isSafePreviewPng(String png) {
        if (png == null) return false;
        if (png.isEmpty()) return true;
        return png.getBytes(StandardCharsets.UTF_8).length <= MAX_PREVIEW_BYTES
                && png.startsWith("data:image/png;base64,");
    }

    /** 线性扫描 SVG 标签属性，拦截 on* 事件处理器而不误伤普通文本或带 on 子串的合法属性。 */
    private static boolean hasInlineEventHandlerAttribute(String svg) {
        int len = svg.length();
        int i = 0;
        while (i < len) {
            int lt = svg.indexOf('<', i);
            if (lt < 0 || lt + 1 >= len) break;
            char next = svg.charAt(lt + 1);
            if (next == '!' && svg.startsWith("<!--", lt)) {
                int end = svg.indexOf("-->", lt + 4);
                i = end < 0 ? len : end + 3;
                continue;
            }
            if (next == '!' && svg.startsWith("<![CDATA[", lt)) {
                int end = svg.indexOf("]]>", lt + 9);
                i = end < 0 ? len : end + 3;
                continue;
            }
            if (next == '/' || next == '?' || next == '!') {
                int gt = svg.indexOf('>', lt + 2);
                i = gt < 0 ? len : gt + 1;
                continue;
            }
            int pos = lt + 1;
            while (pos < len && !Character.isWhitespace(svg.charAt(pos))
                    && svg.charAt(pos) != '>' && svg.charAt(pos) != '/') {
                pos++;
            }
            while (pos < len) {
                while (pos < len && (Character.isWhitespace(svg.charAt(pos)) || svg.charAt(pos) == '/')) {
                    pos++;
                }
                if (pos >= len) break;
                if (svg.charAt(pos) == '>') {
                    pos++;
                    break;
                }
                int nameStart = pos;
                while (pos < len && !Character.isWhitespace(svg.charAt(pos))
                        && svg.charAt(pos) != '=' && svg.charAt(pos) != '>' && svg.charAt(pos) != '/') {
                    pos++;
                }
                String attrName = svg.substring(nameStart, pos);
                while (pos < len && Character.isWhitespace(svg.charAt(pos))) {
                    pos++;
                }
                if (pos < len && svg.charAt(pos) == '=') {
                    if (isEventHandlerName(attrName)) return true;
                    pos++;
                    while (pos < len && Character.isWhitespace(svg.charAt(pos))) {
                        pos++;
                    }
                    if (pos < len && (svg.charAt(pos) == '"' || svg.charAt(pos) == '\'')) {
                        char quote = svg.charAt(pos++);
                        int close = svg.indexOf(quote, pos);
                        pos = close < 0 ? len : close + 1;
                    } else {
                        while (pos < len && !Character.isWhitespace(svg.charAt(pos)) && svg.charAt(pos) != '>') {
                            pos++;
                        }
                    }
                }
            }
            i = pos;
        }
        return false;
    }

    private static boolean isEventHandlerName(String attrName) {
        if (attrName.length() < 3) return false;
        char c0 = attrName.charAt(0), c1 = attrName.charAt(1);
        if ((c0 != 'o' && c0 != 'O') || (c1 != 'n' && c1 != 'N')) return false;
        for (int idx = 2; idx < attrName.length(); idx++) {
            char c = attrName.charAt(idx);
            if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_')) {
                return false;
            }
        }
        return true;
    }

    /** 忽略 <mxfile> 顶层易变属性（modified/etag/agent/version/host 等）并按属性名排序，仅比较真实图形内容。 */
    static String canonicalizeDrawioXml(String xml) {
        if (xml == null) return "";
        String trimmed = xml.trim();
        if (trimmed.isEmpty()) return "";
        var openMatch = MXFILE_OPEN_TAG_PATTERN.matcher(trimmed);
        if (!openMatch.find()) return trimmed;
        String rawAttrs = openMatch.group(1) == null ? "" : openMatch.group(1);
        String selfClosing = openMatch.group(2) == null ? "" : openMatch.group(2);
        var attrs = new java.util.ArrayList<String[]>();
        var attrMatch = XML_ATTR_PATTERN.matcher(rawAttrs);
        while (attrMatch.find()) {
            String name = attrMatch.group(1);
            if (VOLATILE_MXFILE_ATTRS.contains(name.toLowerCase(java.util.Locale.ROOT))) continue;
            String value = attrMatch.group(2) != null ? attrMatch.group(2) : (attrMatch.group(3) == null ? "" : attrMatch.group(3));
            attrs.add(new String[] { name, value });
        }
        attrs.sort((a, b) -> {
            int cmp = a[0].toLowerCase(java.util.Locale.ROOT).compareTo(b[0].toLowerCase(java.util.Locale.ROOT));
            return cmp != 0 ? cmp : a[0].compareTo(b[0]);
        });
        StringBuilder sb = new StringBuilder("<mxfile");
        for (String[] pair : attrs) {
            sb.append(' ').append(pair[0]).append("=\"").append(pair[1]).append('"');
        }
        sb.append(selfClosing).append('>').append(trimmed.substring(openMatch.end()));
        return sb.toString();
    }

    private boolean sameScene(String engine, String left, String right) {
        if (left == null || right == null) return false;
        try {
            JsonNode leftRoot = json.readTree(left);
            JsonNode rightRoot = json.readTree(right);
            if (ENGINE_DRAWIO.equals(engine)) {
                return canonicalizeDrawioXml(leftRoot.path("xml").asText(""))
                        .equals(canonicalizeDrawioXml(rightRoot.path("xml").asText("")))
                        && leftRoot.path("previewSvg").asText("").equals(rightRoot.path("previewSvg").asText(""))
                        && leftRoot.path("previewPng").asText("").equals(rightRoot.path("previewPng").asText(""))
                        && backgroundColor(leftRoot).equals(backgroundColor(rightRoot));
            }
            return leftRoot.path("elements").equals(rightRoot.path("elements"))
                    && backgroundColor(leftRoot).equals(backgroundColor(rightRoot))
                    && normalizedFiles(leftRoot).equals(normalizedFiles(rightRoot));
        } catch (JsonProcessingException exception) {
            return false;
        }
    }

    private String backgroundColor(JsonNode root) {
        return root.path("appState").path("viewBackgroundColor").asText("#ffffff");
    }

    private JsonNode normalizedFiles(JsonNode root) {
        JsonNode files = root.path("files");
        return files.isMissingNode() ? json.createObjectNode() : files;
    }

    private void recordVersion(DrawingFileEntity saved) {
        mapper.insertVersion(saved.getId(), saved.getRevision(), saved.getSceneJson(), saved.getUpdatedAt());
        mapper.pruneVersions(saved.getId());
    }

    private DrawingFileSummaryDto summary(DrawingFileEntity entity) {
        return new DrawingFileSummaryDto(entity.getId(), entity.getTitle(), normalizeEngine(entity.getEngine()),
                entity.getRevision(), entity.getCreatedAt(), entity.getUpdatedAt(), entity.getKbId(), entity.getDocId());
    }

    private DrawingFileDto dto(DrawingFileEntity entity, String memberId) {
        return new DrawingFileDto(entity.getId(), entity.getTitle(), normalizeEngine(entity.getEngine()),
                entity.getSceneJson(), entity.getRevision(), entity.getCreatedAt(), entity.getUpdatedAt(),
                entity.getKbId(), entity.getDocId(), memberId.equals(entity.getOwnerMemberId()));
    }

    private NotFoundException notFound() {
        return new NotFoundException("草图文件不存在");
    }
}
