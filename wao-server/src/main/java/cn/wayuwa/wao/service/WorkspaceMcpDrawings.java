package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.dto.CreateDrawingFileRequest;
import cn.wayuwa.wao.dto.DrawingFileDto;
import cn.wayuwa.wao.dto.DrawingFileSummaryDto;
import cn.wayuwa.wao.dto.RenameDrawingFileRequest;
import cn.wayuwa.wao.dto.SaveDrawingFileRequest;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService.AuthenticatedToken;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 工作区 MCP 画板（Excalidraw）能力适配器。
 * 复用 DrawingFileService / DrawingPublicShareService，默认严格私有、不读取列表 scene、执行乐观并发与安全清洗。
 */
@Service
public class WorkspaceMcpDrawings {
    static final int MAX_CREATE_SCENE_BYTES = 10_000_000;
    static final int MAX_EMBEDDED_HTML_CHARS = 5 * 1024 * 1024;
    static final int MAX_EMBEDDED_HTML_COUNT = 20;
    static final int MAX_EMBEDDED_HTML_NAME_CHARS = 256;
    static final int MAX_EMBEDDED_HTML_HASH_CHARS = 512;
    static final int MAX_MANAGED_ZONE_CHARS = 65_536;
    static final String LOCAL_HTML_LINK = "https://wao-html.invalid/page";
    private static final Pattern LOCAL_FILE_HTML = Pattern.compile("^file://[^#?]*\\.html?(?:#.*)?$", Pattern.CASE_INSENSITIVE);
    private static final Pattern REQUEST_ID = Pattern.compile("^[a-f0-9]{32}$");
    private static final Set<String> VALIDITIES = Set.of("1h", "1d", "7d", "permanent");

    private final DrawingFileService drawings;
    private final DrawingPublicShareService shares;
    private final ProjectService projects;
    private final KnowledgeService knowledge;
    private final ObjectMapper json;

    public WorkspaceMcpDrawings(DrawingFileService drawings, DrawingPublicShareService shares,
            ProjectService projects, KnowledgeService knowledge, ObjectMapper json) {
        this.drawings = drawings;
        this.shares = shares;
        this.projects = projects;
        this.knowledge = knowledge;
        this.json = json;
    }

    /** 列出当前成员可见的画板摘要，绝不读取全量 scene，避免 N+1 查询。 */
    public WorkspaceMcpOperations.Page<DrawingSummary> list(JsonNode a, AuthenticatedToken token) {
        String member = token.memberId();
        String keyword = optionalText(a, "keyword", 200);
        String projectId = optionalText(a, "project_id", 64);
        if (projectId != null) {
            if (!token.permitsProject(projectId)) throw new BadRequestException("目标项目不在连接授权范围内");
            projects.requireAccess(projectId, member);
        }
        List<DrawingFileSummaryDto> owned = drawings.list(member);
        Map<String, String> kbProjects = Map.of();
        boolean needProjectLookup = projectId != null
                || (token.policy() != null && token.policy().projectIds() != null);
        if (needProjectLookup) {
            kbProjects = resolveKbProjects(owned);
        }
        Map<String, String> projectByKb = kbProjects;
        List<DrawingSummary> filtered = owned.stream()
                .filter(item -> item.kbId() == null || token.permitsKnowledgeBase(item.kbId()))
                .filter(item -> {
                    if (projectId != null) {
                        return item.kbId() != null && projectId.equals(projectByKb.get(item.kbId()));
                    }
                    if (token.policy() != null && token.policy().projectIds() != null && item.kbId() != null) {
                        String linkedProject = projectByKb.get(item.kbId());
                        return linkedProject == null || token.permitsProject(linkedProject);
                    }
                    return true;
                })
                .filter(item -> keyword == null || keyword.isBlank()
                        || (item.title() != null && item.title().toLowerCase(Locale.ROOT)
                                .contains(keyword.toLowerCase(Locale.ROOT))))
                .map(DrawingSummary::from)
                .toList();
        int offset = integer(a, "offset", 0, 0, Integer.MAX_VALUE);
        int limit = integer(a, "limit", 50, 1, 100);
        int from = Math.min(offset, filtered.size());
        int to = (int) Math.min((long) from + limit, filtered.size());
        return new WorkspaceMcpOperations.Page<>(filtered.subList(from, to), filtered.size(), offset, limit, to < filtered.size());
    }

    /** 读取单张画板元信息；仅当 include_scene=true 时读取并返回完整 scene 对象。 */
    public Map<String, Object> get(JsonNode a, AuthenticatedToken token) {
        String member = token.memberId();
        String id = requiredText(a, "drawing_id", 64);
        boolean includeScene = a.hasNonNull("include_scene") && a.get("include_scene").booleanValue();
        if (!includeScene) {
            DrawingFileSummaryDto meta = drawings.getSummary(id, member);
            enforceDrawingScope(meta.kbId(), token);
            return summaryMap(meta.id(), meta.title(), meta.engine(), meta.revision(), meta.updatedAt(), meta.kbId(), meta.docId(), null);
        }
        DrawingFileDto full = drawings.get(id, member);
        enforceDrawingScope(full.kbId(), token);
        JsonNode scene = parseSceneForOutput(full.sceneJson());
        return summaryMap(full.id(), full.title(), full.engine(), full.revision(), full.updatedAt(), full.kbId(), full.docId(), scene);
    }

    /** 新建私有 Excalidraw 画板，返回内部私有链接，绝不生成公开分享令牌。 */
    @Transactional
    public Map<String, Object> create(JsonNode a, AuthenticatedToken token) {
        String member = token.memberId();
        String title = requiredText(a, "title", 128);
        String projectId = optionalText(a, "project_id", 64);
        if (projectId != null) {
            if (!token.permitsProject(projectId)) throw new BadRequestException("目标项目不在连接授权范围内");
            projects.requireAccess(projectId, member);
        }
        String requestId = optionalText(a, "request_id", 32);
        if (requestId != null && !REQUEST_ID.matcher(requestId).matches()) {
            throw new BadRequestException("request_id 必须是 32 位小写十六进制字符");
        }
        String sceneJson = null;
        if (a.hasNonNull("scene")) {
            sceneJson = sanitizeScene(a.get("scene"), true);
        }
        DrawingFileDto created = drawings.create(
                new CreateDrawingFileRequest(title, null, sceneJson, requestId, DrawingFileService.ENGINE_EXCALIDRAW),
                member);
        return summaryMap(created.id(), created.title(), created.engine(), created.revision(),
                created.updatedAt(), created.kbId(), created.docId(), null);
    }

    /** 基于 expected_revision 乐观并发更新画板内容和/或标题，版本冲突返回 409 CONFLICT。 */
    @Transactional
    public Map<String, Object> update(JsonNode a, AuthenticatedToken token) {
        String member = token.memberId();
        String id = requiredText(a, "drawing_id", 64);
        int expectedRevision = integer(a, "expected_revision", null, 1, Integer.MAX_VALUE);
        boolean hasScene = a.hasNonNull("scene");
        String title = optionalText(a, "title", 128);
        if (!hasScene && title == null) {
            throw new BadRequestException("更新画板至少需要提供 scene 或 title");
        }
        DrawingFileDto before = drawings.get(id, member);
        enforceDrawingScope(before.kbId(), token);
        if (before.revision() != expectedRevision) {
            throw new ConflictException("409 CONFLICT: 画板版本冲突（当前版本 " + before.revision()
                    + "，期望版本 " + expectedRevision + "），请重新读取后合并再保存");
        }
        String nextTitle = before.title();
        String nextEngine = before.engine();
        int nextRevision = before.revision();
        LocalDateTime nextUpdatedAt = before.updatedAt();
        String kbId = before.kbId();
        String docId = before.docId();

        if (hasScene) {
            String sceneJson = sanitizeScene(a.get("scene"), false);
            DrawingFileDto saved = drawings.save(id, new SaveDrawingFileRequest(sceneJson, expectedRevision), member);
            nextTitle = saved.title();
            nextEngine = saved.engine();
            nextRevision = saved.revision();
            nextUpdatedAt = saved.updatedAt();
            kbId = saved.kbId();
            docId = saved.docId();
        }
        if (title != null && !title.equals(nextTitle)) {
            DrawingFileSummaryDto renamed = drawings.rename(id, new RenameDrawingFileRequest(title), member);
            nextTitle = renamed.title();
            nextEngine = renamed.engine();
            nextRevision = renamed.revision();
            nextUpdatedAt = renamed.updatedAt();
            kbId = renamed.kbId();
            docId = renamed.docId();
        }
        return summaryMap(id, nextTitle, nextEngine, nextRevision, nextUpdatedAt, kbId, docId, null);
    }

    /** 仅在显式调用时生成对外只读分享链接。 */
    @Transactional
    public Map<String, Object> share(JsonNode a, AuthenticatedToken token) {
        String member = token.memberId();
        String id = requiredText(a, "drawing_id", 64);
        String validity = optionalText(a, "validity", 16);
        if (validity == null) validity = "7d";
        if (!VALIDITIES.contains(validity)) {
            throw new BadRequestException("validity 仅支持 1h、1d、7d 或 permanent");
        }
        DrawingFileSummaryDto meta = drawings.getSummary(id, member);
        enforceDrawingScope(meta.kbId(), token);
        DrawingPublicShareService.Entry entry = shares.create(member, id, validity);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", entry.id());
        result.put("drawingId", id);
        result.put("title", meta.title());
        result.put("validity", validity);
        result.put("token", entry.token());
        result.put("shareUrl", "/s/drawing#" + entry.token());
        result.put("url", drawingUrl(id));
        result.put("createdAt", entry.createdAt());
        if (entry.expiresAt() != null) result.put("expiresAt", entry.expiresAt());
        return result;
    }

    /**
     * 规范化并清洗 Excalidraw 场景：
     * - 平滑兼容 { elements, files, appState } 与标准 .excalidraw 包装格式
     * - 原生支持 embeddable(waoHtml) 体积上限、数量上限与链接清洗
     * - 原生透传 customData.waoManagedZone
     */
    String sanitizeScene(JsonNode rawScene, boolean forCreate) {
        if (rawScene == null || !rawScene.isObject()) {
            throw new BadRequestException("scene 必须是 JSON 对象");
        }
        if (DrawingFileService.DRAWIO_SCENE_TYPE.equals(rawScene.path("type").asText())) {
            throw new BadRequestException("当前接口仅支持 Excalidraw 场景");
        }
        JsonNode rawElements = rawScene.get("elements");
        if (rawElements == null || !rawElements.isArray()) {
            throw new BadRequestException("scene.elements 必须是数组");
        }
        JsonNode rawAppState = rawScene.get("appState");
        if (rawAppState != null && !rawAppState.isNull() && !rawAppState.isObject()) {
            throw new BadRequestException("scene.appState 必须是对象");
        }
        JsonNode rawFiles = rawScene.get("files");
        if (rawFiles != null && !rawFiles.isNull() && !rawFiles.isObject()) {
            throw new BadRequestException("scene.files 必须是对象");
        }

        ObjectNode normalized = json.createObjectNode();
        normalized.put("type", DrawingFileService.ENGINE_EXCALIDRAW);
        normalized.put("version", rawScene.path("version").isIntegralNumber() ? rawScene.path("version").asInt(2) : 2);
        normalized.put("source", rawScene.path("source").isTextual() && !rawScene.path("source").asText().isBlank()
                ? rawScene.path("source").asText() : "https://wao.wayuwa.cn");

        ArrayNode cleanElements = json.createArrayNode();
        int waoHtmlCount = 0;
        for (JsonNode node : rawElements) {
            if (!node.isObject()) throw new BadRequestException("scene.elements 每项必须是对象");
            ObjectNode element = ((ObjectNode) node).deepCopy();
            JsonNode customData = element.get("customData");
            if (customData != null && !customData.isNull() && !customData.isObject()) {
                throw new BadRequestException("element.customData 必须是对象");
            }
            if (customData instanceof ObjectNode customObj && customObj.has("waoManagedZone")) {
                if (customObj.get("waoManagedZone").toString().length() > MAX_MANAGED_ZONE_CHARS) {
                    throw new BadRequestException("customData.waoManagedZone 大小超限");
                }
            }
            if ("embeddable".equals(element.path("type").asText())) {
                waoHtmlCount = sanitizeEmbeddable(element, waoHtmlCount);
            }
            cleanElements.add(element);
        }

        normalized.set("elements", cleanElements);
        normalized.set("appState", rawAppState != null && rawAppState.isObject() ? rawAppState.deepCopy() : json.createObjectNode());
        normalized.set("files", rawFiles != null && rawFiles.isObject() ? rawFiles.deepCopy() : json.createObjectNode());

        String serialized;
        try {
            serialized = json.writeValueAsString(normalized);
        } catch (JsonProcessingException e) {
            throw new BadRequestException("scene 序列化失败");
        }
        int limit = forCreate ? MAX_CREATE_SCENE_BYTES : DrawingFileService.MAX_SCENE_BYTES;
        if (serialized.getBytes(StandardCharsets.UTF_8).length > limit) {
            throw new BadRequestException("画布内容超过大小上限");
        }
        return serialized;
    }

    private int sanitizeEmbeddable(ObjectNode element, int waoHtmlCount) {
        String rawLink = element.path("link").isTextual() ? element.path("link").asText() : "";
        String localLink = normalizeLocalHtmlLink(rawLink);
        ObjectNode custom = element.get("customData") instanceof ObjectNode obj ? obj : null;
        if (localLink != null) {
            element.put("link", localLink);
            if (custom != null && custom.hasNonNull("waoHtml")) {
                waoHtmlCount++;
                if (waoHtmlCount > MAX_EMBEDDED_HTML_COUNT) {
                    throw new BadRequestException("单个画板最多包含 " + MAX_EMBEDDED_HTML_COUNT + " 个嵌入 HTML 卡片");
                }
                JsonNode page = custom.get("waoHtml");
                if (!page.isObject()) throw new BadRequestException("customData.waoHtml 必须是对象");
                JsonNode sourceNode = page.get("source");
                if (sourceNode == null || !sourceNode.isTextual() || sourceNode.asText().isBlank()) {
                    throw new BadRequestException("customData.waoHtml.source 不能为空");
                }
                String source = sourceNode.asText();
                if (source.length() > MAX_EMBEDDED_HTML_CHARS) {
                    throw new BadRequestException("单个嵌入 HTML 卡片不能超过 5 MB");
                }
                String rawName = page.path("name").isTextual() ? stripControlChars(page.path("name").asText()).trim() : "";
                String name = rawName.isEmpty() ? "页面.html" : rawName;
                if (name.length() > MAX_EMBEDDED_HTML_NAME_CHARS) {
                    name = name.substring(0, MAX_EMBEDDED_HTML_NAME_CHARS);
                }
                ObjectNode safePage = json.createObjectNode();
                safePage.put("name", name);
                safePage.put("source", source);
                custom.set("waoHtml", safePage);
            }
            return waoHtmlCount;
        }
        if (!rawLink.isBlank()) {
            String safeExternal = validateExternalEmbedLink(rawLink);
            element.put("link", safeExternal);
        }
        if (custom != null && custom.has("waoHtml")) {
            custom.remove("waoHtml");
        }
        return waoHtmlCount;
    }

    private static String normalizeLocalHtmlLink(String rawLink) {
        if (rawLink == null) return null;
        String trimmed = rawLink.trim();
        if (trimmed.isEmpty()) return null;
        int hashIndex = trimmed.indexOf('#');
        String base = hashIndex >= 0 ? trimmed.substring(0, hashIndex) : trimmed;
        String hash = hashIndex >= 0 ? stripControlChars(trimmed.substring(hashIndex)).trim() : "";
        if (hash.length() > MAX_EMBEDDED_HTML_HASH_CHARS) {
            hash = hash.substring(0, MAX_EMBEDDED_HTML_HASH_CHARS);
        }
        if (LOCAL_HTML_LINK.equals(base) || LOCAL_FILE_HTML.matcher(trimmed).matches()) {
            return hash.isEmpty() ? LOCAL_HTML_LINK : LOCAL_HTML_LINK + hash;
        }
        return null;
    }

    private static String validateExternalEmbedLink(String rawLink) {
        try {
            URI uri = URI.create(rawLink.trim());
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if (!("http".equals(scheme) || "https".equals(scheme)) || uri.getUserInfo() != null) {
                throw new BadRequestException("embeddable.link 仅支持安全 http/https 或 wao-html 本地页面地址");
            }
            return uri.toASCIIString();
        } catch (IllegalArgumentException ex) {
            throw new BadRequestException("embeddable.link 不是有效的 URL");
        }
    }

    private static String stripControlChars(String value) {
        StringBuilder out = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c >= 0x20 && c != 0x7f) out.append(c);
        }
        return out.toString();
    }

    private JsonNode parseSceneForOutput(String sceneJson) {
        if (sceneJson == null || sceneJson.isBlank()) {
            return json.createObjectNode().put("type", DrawingFileService.ENGINE_EXCALIDRAW)
                    .put("version", 2).set("elements", json.createArrayNode());
        }
        try {
            JsonNode parsed = json.readTree(sceneJson);
            if (parsed instanceof ObjectNode obj) {
                if (!obj.has("elements")) obj.set("elements", json.createArrayNode());
                if (!obj.has("appState")) obj.set("appState", json.createObjectNode());
                if (!obj.has("files")) obj.set("files", json.createObjectNode());
            }
            return parsed;
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("无法解析已保存的画板场景", e);
        }
    }

    private Map<String, String> resolveKbProjects(List<DrawingFileSummaryDto> items) {
        Map<String, String> map = new HashMap<>();
        for (DrawingFileSummaryDto item : items) {
            String kbId = item.kbId();
            if (kbId != null && !map.containsKey(kbId)) {
                try {
                    map.put(kbId, knowledge.projectIdForKb(kbId));
                } catch (RuntimeException ignored) {
                    map.put(kbId, null);
                }
            }
        }
        return map;
    }

    private void enforceDrawingScope(String kbId, AuthenticatedToken token) {
        if (token.policy() == null || kbId == null) return;
        if (!token.permitsKnowledgeBase(kbId)) {
            throw new BadRequestException("画板所属知识库不在连接授权范围内");
        }
        if (token.policy().projectIds() != null) {
            String projectId = null;
            try { projectId = knowledge.projectIdForKb(kbId); } catch (RuntimeException ignored) {}
            if (projectId != null && !token.permitsProject(projectId)) {
                throw new BadRequestException("画板所属项目不在连接授权范围内");
            }
        }
    }

    private static String drawingUrl(String id) {
        return "/drawings?drawing=" + id;
    }

    private static Map<String, Object> summaryMap(String id, String title, String engine, int revision,
            LocalDateTime updatedAt, String kbId, String docId, JsonNode scene) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", id);
        result.put("title", title == null ? "" : title);
        result.put("engine", engine == null ? DrawingFileService.ENGINE_EXCALIDRAW : engine);
        result.put("revision", revision);
        result.put("updatedAt", updatedAt);
        result.put("url", drawingUrl(id));
        if (kbId != null) result.put("kbId", kbId);
        if (docId != null) result.put("docId", docId);
        if (scene != null) result.put("scene", scene);
        return result;
    }

    public record DrawingSummary(String id, String title, String engine, int revision,
            LocalDateTime updatedAt, String url, String kbId, String docId) {
        static DrawingSummary from(DrawingFileSummaryDto d) {
            return new DrawingSummary(d.id(), d.title() == null ? "" : d.title(),
                    d.engine() == null ? DrawingFileService.ENGINE_EXCALIDRAW : d.engine(),
                    d.revision(), d.updatedAt(), drawingUrl(d.id()), d.kbId(), d.docId());
        }
    }

    private static String requiredText(JsonNode a, String key, int max) {
        String value = optionalText(a, key, max);
        if (value == null || value.isBlank()) throw new BadRequestException(key + " 不能为空");
        return value;
    }

    private static String optionalText(JsonNode a, String key, int max) {
        JsonNode raw = a.get(key);
        if (raw == null || raw.isNull()) return null;
        if (!raw.isTextual() || raw.asText().length() > max) {
            throw new BadRequestException(key + " 必须是最多 " + max + " 字符的字符串");
        }
        return raw.asText().trim();
    }

    private static int integer(JsonNode a, String key, Integer fallback, int min, int max) {
        JsonNode raw = a.get(key);
        if (raw == null || raw.isNull()) {
            if (fallback != null) return fallback;
            throw new BadRequestException("需要 " + key);
        }
        if (!raw.isIntegralNumber() || !raw.canConvertToInt() || raw.intValue() < min || raw.intValue() > max) {
            throw new BadRequestException(key + " 必须是 " + min + " 到 " + max + " 之间的整数");
        }
        return raw.intValue();
    }
}
