package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.mapper.DrawingPublicShareMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Semaphore;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class DrawingPublicShareService {
    private static final Logger LOG = LoggerFactory.getLogger(DrawingPublicShareService.class);
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Pattern TOKEN = Pattern.compile("ds_[A-Za-z0-9_-]{43}");
    private static final Pattern TEXT_COLOR = Pattern.compile("#[a-fA-F0-9]{6}");
    private static final Pattern INLINE_IMAGE = Pattern.compile(
            "^data:image/(?:png|jpeg|gif|webp|svg\\+xml|bmp|avif|x-icon);base64,");
    private static final String LOCAL_HTML_LINK = "https://wao-html.invalid/page";
    private static final Pattern LOCAL_FILE_HTML = Pattern.compile("^file://[^#?]*\\.html?(?:#.*)?$", Pattern.CASE_INSENSITIVE);
    private static final int MAX_EMBEDDED_HTML_CHARS = 5 * 1024 * 1024;
    private static final int MAX_EMBEDDED_HTML_NAME_CHARS = 256;
    private static final int MAX_EMBEDDED_HTML_HASH_CHARS = 512;
    private final DrawingPublicShareMapper mapper;
    private final ObjectMapper json;
    private final VaultCryptoService crypto;
    private final KnowledgeAccessService knowledgeAccess;

    public record Entry(String id, Instant createdAt, Instant expiresAt, String token) {}
    public record PublicScene(String title, String engine, int revision, Instant updatedAt, Instant expiresAt, ObjectNode scene, boolean partial) {}

    public DrawingPublicShareService(DrawingPublicShareMapper mapper, ObjectMapper json, VaultCryptoService crypto,
                                     KnowledgeAccessService knowledgeAccess) {
        this.mapper = mapper;
        this.json = json;
        this.crypto = crypto;
        this.knowledgeAccess = knowledgeAccess;
    }

    @Transactional
    public List<Entry> list(String ownerId, String drawingId) {
        requireOwnedDrawing(drawingId, ownerId);
        return mapper.list(drawingId, ownerId, now()).stream()
                .map(link -> new Entry(link.id(), utc(link.createdAt()), utc(link.expiresAt()), recoverToken(link)))
                .toList();
    }

    @Transactional
    public Entry create(String ownerId, String drawingId, String validity) {
        requireOwnedDrawing(drawingId, ownerId);
        LocalDateTime now = now();
        LocalDateTime expiresAt = switch (validity == null ? "7d" : validity) {
            case "1h" -> now.plusHours(1);
            case "1d" -> now.plusDays(1);
            case "7d" -> now.plusDays(7);
            case "permanent" -> null;
            default -> throw new BadRequestException("无效的分享有效期");
        };
        if (mapper.list(drawingId, ownerId, now).size() >= 20) {
            throw new BadRequestException("最多可有 20 个有效链接，请先撤销一个");
        }
        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        String token = "ds_" + Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
        String id = UUID.randomUUID().toString().replace("-", "");
        var encrypted = crypto.encrypt(token);
        mapper.insert(id, drawingId, ownerId, hash(token), now, expiresAt, encrypted.ciphertext(), encrypted.nonce());
        return new Entry(id, utc(now), utc(expiresAt), token);
    }

    private String recoverToken(DrawingPublicShareMapper.Link link) {
        if (link.tokenCiphertext() == null || link.tokenNonce() == null) return null;
        try {
            return crypto.decrypt(link.tokenCiphertext(), link.tokenNonce());
        } catch (IllegalStateException e) {
            // Keep revocation available even when an encrypted copy cannot be recovered.
            LOG.warn("Cannot decrypt stored drawing share {}", link.id());
            return null;
        }
    }

    @Transactional
    public void revoke(String ownerId, String drawingId, String id) {
        requireOwnedDrawing(drawingId, ownerId);
        if (mapper.revoke(id, drawingId, ownerId, now()) == 0) throw unavailable();
    }

    public PublicScene read(String token, int knownRevision, boolean preview) {
        if (token == null || !TOKEN.matcher(token).matches()) throw unavailable();
        var saved = mapper.read(hash(token), Math.max(knownRevision, 0), now());
        if (saved == null || !canAccessKnowledge(saved.kbId(), saved.ownerId())) throw unavailable();
        String engine = DrawingFileService.normalizeEngine(saved.engine());
        ObjectNode scene = saved.sceneJson() == null ? null : readOnlyScene(engine, saved.sceneJson());
        boolean partial = preview && scene != null
                && !DrawingFileService.ENGINE_DRAWIO.equals(engine)
                && shrinkImages(scene);
        return new PublicScene(saved.title(), engine, saved.revision(),
                saved.updatedAt().atZone(ZoneId.systemDefault()).toInstant(), utc(saved.expiresAt()),
                scene, partial);
    }

    // Cache only bounded derived bytes, never a link, permission result or complete scene.
    private final Map<String, String> thumbnails = new LinkedHashMap<>(64, 0.75f, true);
    private final Semaphore decoders = new Semaphore(2);

    private String thumbnail(String original, String type) {
        if (original.length() > 8_000_000 || !List.of("image/png", "image/jpeg", "image/bmp").contains(type))
            return "";
        String key = hash(original);
        synchronized (thumbnails) {
            String cached = thumbnails.get(key);
            if (cached != null) return cached;
        }
        if (!decoders.tryAcquire()) return "";
        try {
            byte[] bytes = Base64.getDecoder().decode(original.substring(original.indexOf(',') + 1));
            var image = ResourceImagePreview.create(type, bytes, 96);
            if (image.content().length > 18_000 || image.content() == bytes) return "";
            String data = "data:" + image.contentType() + ";base64," + Base64.getEncoder().encodeToString(image.content());
            synchronized (thumbnails) {
                thumbnails.put(key, data);
                if (thumbnails.size() > 384) thumbnails.remove(thumbnails.keySet().iterator().next());
            }
            return data;
        } catch (IllegalArgumentException invalidImage) {
            return "";
        } finally {
            decoders.release();
        }
    }

    // Always start from the sanitized scene. Distinct preview IDs avoid stale pixels in
    // Excalidraw's decoded-file cache when the originals replace thumbnails in place.
    private boolean shrinkImages(ObjectNode scene) {
        var files = (ObjectNode) scene.get("files");
        int budget = 110_000;
        long total = 0;
        for (var file : files) total += file.path("dataURL").asText().length();
        if (total <= budget) return false;
        var previews = scene.putObject("files");
        var ids = new java.util.HashMap<String, String>();
        int attempts = 0;
        long start = System.nanoTime();
        for (var node : scene.path("elements")) {
            if (!"image".equals(node.path("type").asText())) continue;
            ObjectNode element = (ObjectNode) node;
            String id = element.path("fileId").asText();
            if (!ids.containsKey(id)) {
                var source = files.path(id);
                String data = source.path("dataURL").asText();
                if (data.length() > 8_000) {
                    data = budget > 0 && attempts++ < 32 && System.nanoTime() - start < 350_000_000L
                            ? thumbnail(data, source.path("mimeType").asText()) : "";
                }
                if (data.isEmpty() || data.length() > budget) {
                    ids.put(id, null);
                } else {
                    budget -= data.length();
                    String previewId = UUID.randomUUID().toString();
                    ids.put(id, previewId);
                    previews.putObject(previewId).put("id", previewId).put("dataURL", data)
                            .put("mimeType", data.substring(5, data.indexOf(';')))
                            .put("created", source.path("created").asLong());
                }
            }
            if (ids.get(id) != null) element.put("fileId", ids.get(id));
            else {
                element.remove(List.of("fileId", "status", "scale", "crop"));
                element.put("type", "rectangle").put("fillStyle", "solid")
                        .put("backgroundColor", "#e9ecf2").put("strokeColor", "#cdd3de");
            }
        }
        return true;
    }

    private ObjectNode readOnlyScene(String engine, String saved) {
        try {
            var source = json.readTree(saved);
            if (DrawingFileService.ENGINE_DRAWIO.equals(engine)) {
                return readOnlyDrawioScene(source);
            }
            var result = json.createObjectNode();
            var elements = result.putArray("elements");
            var files = result.putObject("files");
            var sourceFiles = source.path("files");
            for (var node : source.path("elements")) {
                if (!(node instanceof ObjectNode element) || element.path("isDeleted").asBoolean()) continue;
                String type = element.path("type").asText();
                if ("iframe".equals(type)) continue;
                String rawLink = element.path("link").asText("");
                element.remove("link");
                JsonNode custom = element.remove("customData");
                if ("embeddable".equals(type)) {
                    if (!addPublicEmbeddedHtml(element, rawLink, custom)) continue;
                    elements.add(element);
                    continue;
                }
                if ("rectangle".equals(type) && custom != null && "database".equals(custom.path("waoFlow").asText())) {
                    element.putObject("customData").put("waoFlow", "database");
                }
                if ("text".equals(type) && custom != null) addPublicTextStyle(element, custom.path("waoTextStyle"));
                if ("image".equals(type)) {
                    String id = element.path("fileId").asText();
                    var image = sourceFiles.path(id);
                    String data = image.path("dataURL").asText();
                    if (id.isEmpty() || !INLINE_IMAGE.matcher(data).find()) continue;
                    var file = files.putObject(id);
                    file.put("id", id);
                    file.put("dataURL", data);
                    file.put("mimeType", data.substring(5, data.indexOf(';')));
                    file.put("created", image.path("created").asLong());
                }
                elements.add(element);
            }
            String background = source.path("appState").path("viewBackgroundColor").asText("#ffffff");
            result.putObject("appState").put("viewBackgroundColor", background);
            return result;
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("无法读取已保存的草图");
        }
    }

    /** Draw.io 公开只读视图：脱敏 xml 源码，仅返回预览图、统计、背景色与兼容空容器。 */
    private ObjectNode readOnlyDrawioScene(JsonNode source) {
        var result = json.createObjectNode();
        result.put("type", DrawingFileService.DRAWIO_SCENE_TYPE);
        result.put("version", source.path("version").isIntegralNumber() ? source.path("version").asInt(1) : 1);
        result.put("xml", "");
        String previewSvg = source.path("previewSvg").isTextual() ? source.path("previewSvg").asText() : "";
        result.put("previewSvg", DrawingFileService.isSafePreviewSvg(previewSvg) ? previewSvg : "");
        String previewPng = source.path("previewPng").isTextual() ? source.path("previewPng").asText() : "";
        result.put("previewPng", DrawingFileService.isSafePreviewPng(previewPng) ? previewPng : "");
        JsonNode sourceStats = source.path("stats");
        var stats = result.putObject("stats");
        stats.put("nodeCount", sourceStats.path("nodeCount").isIntegralNumber() ? sourceStats.path("nodeCount").asInt(0) : 0);
        stats.put("edgeCount", sourceStats.path("edgeCount").isIntegralNumber() ? sourceStats.path("edgeCount").asInt(0) : 0);
        stats.put("pageCount", sourceStats.path("pageCount").isIntegralNumber() ? sourceStats.path("pageCount").asInt(1) : 1);
        String background = source.path("appState").path("viewBackgroundColor").asText("#ffffff");
        result.putObject("appState").put("viewBackgroundColor", background);
        result.putArray("elements");
        result.putObject("files");
        return result;
    }

    /**
     * Only allow self-contained HTML cards inserted via WAO's embedded HTML tool.
     * External URLs, local file paths and arbitrary customData are stripped.
     */
    private boolean addPublicEmbeddedHtml(ObjectNode element, String rawLink, JsonNode custom) {
        String normalizedLink = normalizeLocalHtmlLink(rawLink);
        if (normalizedLink == null || custom == null || !custom.isObject()) return false;
        JsonNode page = custom.path("waoHtml");
        if (!page.isObject()) return false;
        JsonNode sourceNode = page.path("source");
        if (!sourceNode.isTextual()) return false;
        String source = sourceNode.asText();
        if (source.isBlank() || source.length() > MAX_EMBEDDED_HTML_CHARS) return false;
        JsonNode nameNode = page.path("name");
        if (!nameNode.isTextual()) return false;
        String name = stripControlChars(nameNode.asText()).trim();
        if (name.isEmpty()) name = "页面.html";
        if (name.length() > MAX_EMBEDDED_HTML_NAME_CHARS) name = name.substring(0, MAX_EMBEDDED_HTML_NAME_CHARS);
        element.put("link", normalizedLink);
        var safePage = element.putObject("customData").putObject("waoHtml");
        safePage.put("name", name);
        safePage.put("source", source);
        return true;
    }

    private static String normalizeLocalHtmlLink(String rawLink) {
        if (rawLink == null) return null;
        String trimmed = rawLink.trim();
        if (trimmed.isEmpty()) return null;
        int hashIndex = trimmed.indexOf('#');
        String base = hashIndex >= 0 ? trimmed.substring(0, hashIndex) : trimmed;
        String hash = hashIndex >= 0 ? stripControlChars(trimmed.substring(hashIndex)).trim() : "";
        if (hash.length() > MAX_EMBEDDED_HTML_HASH_CHARS) hash = hash.substring(0, MAX_EMBEDDED_HTML_HASH_CHARS);
        if (LOCAL_HTML_LINK.equals(base)) {
            return hash.isEmpty() ? LOCAL_HTML_LINK : LOCAL_HTML_LINK + hash;
        }
        if (LOCAL_FILE_HTML.matcher(trimmed).matches()) {
            return hash.isEmpty() ? LOCAL_HTML_LINK : LOCAL_HTML_LINK + hash;
        }
        return null;
    }

    private static String stripControlChars(String value) {
        var out = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c >= 0x20 && c != 0x7f) out.append(c);
        }
        return out.toString();
    }

    /** Only expose checked display fields. An older text snapshot may contain private edits. */
    private void addPublicTextStyle(ObjectNode element, JsonNode style) {
        if (!style.isObject()) return;
        var safe = json.createObjectNode();
        String background = style.path("background").asText();
        if (TEXT_COLOR.matcher(background).matches()) {
            safe.put("background", background);
            if (style.path("keepTextColor").isBoolean() && style.path("keepTextColor").booleanValue()) {
                safe.put("keepTextColor", true);
            }
        }
        String text = element.path("originalText").asText(element.path("text").asText()).replace("\r\n", "\n").replace('\r', '\n');
        var runs = style.path("runs");
        if (runs.isArray() && runs.size() <= 256 && text.equals(style.path("source").asText())) {
            var safeRuns = json.createArrayNode();
            int lastEnd = 0;
            for (var run : runs) {
                var start = run.path("start");
                var end = run.path("end");
                String color = run.path("color").asText();
                if (!start.isIntegralNumber() || !end.isIntegralNumber() || !start.canConvertToInt() || !end.canConvertToInt()
                        || start.intValue() < lastEnd || end.intValue() <= start.intValue() || end.intValue() > text.length()) continue;
                var attrs = json.createObjectNode();
                if (TEXT_COLOR.matcher(color).matches()) attrs.put("color", color);
                for (String key : List.of("bold", "italic")) {
                    if (run.path(key).isBoolean() && run.path(key).booleanValue()) attrs.put(key, true);
                }
                var size = run.path("fontSize");
                if (size.isIntegralNumber() && size.canConvertToInt() && size.intValue() >= 8 && size.intValue() <= 256) {
                    attrs.put("fontSize", size.intValue());
                }
                if (attrs.isEmpty()) continue;
                safeRuns.add(attrs.put("start", start.intValue()).put("end", end.intValue()));
                lastEnd = end.intValue();
            }
            if (!safeRuns.isEmpty()) {
                safe.put("source", text);
                safe.set("runs", safeRuns);
            }
        }
        if (!safe.isEmpty()) element.putObject("customData").set("waoTextStyle", safe);
    }

    private void requireOwnedDrawing(String drawingId, String ownerId) {
        if (ownerId == null) throw new UnauthorizedException("请先登录");
        var drawing = mapper.lockOwnedDrawing(drawingId, ownerId);
        if (drawing == null || !canAccessKnowledge(drawing.kbId(), ownerId)) {
            throw new NotFoundException("草图不存在或无权分享");
        }
    }

    private boolean canAccessKnowledge(String kbId, String ownerId) {
        return kbId == null || knowledgeAccess.visible(kbId, ownerId);
    }

    private static LocalDateTime now() {
        return LocalDateTime.now(ZoneOffset.UTC);
    }

    private static Instant utc(LocalDateTime value) {
        return value == null ? null : value.toInstant(ZoneOffset.UTC);
    }

    private static NotFoundException unavailable() {
        return new NotFoundException("草图分享链接无效、已过期或已撤销");
    }

    private static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
