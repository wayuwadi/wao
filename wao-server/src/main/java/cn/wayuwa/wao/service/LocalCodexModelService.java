package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;

/** 从实际执行器发现可见模型；保留最后成功目录，显式保存严格校验，运行时按目录容错回退。 */
@Service
public class LocalCodexModelService {
    public static final String DEFAULT_MODEL = "gpt-6-astra";
    public static final String DEFAULT_EFFORT = "medium";
    private static final Logger log = LoggerFactory.getLogger(LocalCodexModelService.class);

    public record Model(String id, String label, List<String> reasoningEfforts) {
        public Model { reasoningEfforts = reasoningEfforts == null || reasoningEfforts.isEmpty()
                ? List.of(DEFAULT_EFFORT) : List.copyOf(reasoningEfforts); }
        public Model(String id, String label) { this(id, label, List.of(DEFAULT_EFFORT)); }
    }
    public record Catalog(List<Model> models, String updatedAt, boolean stale, String message) { }
    public record ResolvedSelection(String model, String reasoningEffort, boolean modelFallback, boolean effortFallback) { }
    private record CatalogSnapshot(Catalog catalog, boolean fromCache) { }

    private final Environment environment;
    private final ObjectMapper json;
    private Catalog last;
    private long nextRead;
    private final Set<String> refreshedMissingKeys = new HashSet<>();

    public LocalCodexModelService(Environment environment, ObjectMapper json) {
        this.environment = environment; this.json = json;
    }

    /** 最多每五分钟刷新一次；失败保留历史，六十秒后允许重试，不返回认证信息。 */
    public synchronized Catalog catalog() {
        return catalog(false);
    }

    /** 忽略内存缓存冷却期，立即刷新一次本机 Codex 模型目录。 */
    public synchronized Catalog refreshCatalog() {
        return catalog(true);
    }

    private synchronized CatalogSnapshot catalogSnapshot() {
        boolean fromCache = environment.getProperty("wao.ai.local-notes.enabled", Boolean.class, false)
                && last != null && System.currentTimeMillis() < nextRead;
        return new CatalogSnapshot(catalog(false), fromCache);
    }

    private synchronized Catalog catalog(boolean forceRefresh) {
        if (!environment.getProperty("wao.ai.local-notes.enabled", Boolean.class, false))
            return new Catalog(List.of(), null, true, "本机 Codex 尚未启用");
        if (!forceRefresh && System.currentTimeMillis() < nextRead && last != null) return last;
        nextRead = System.currentTimeMillis() + 60_000;
        refreshedMissingKeys.clear();
        if (last == null) {
            try {
                Catalog cached = json.readValue(Files.readString(cachePath()), Catalog.class);
                if (cached.models() != null && !cached.models().isEmpty()
                        && cached.models().stream().allMatch(m -> validId(m.id()) && m.label() != null)) last = cached;
            } catch (Exception ignored) { /* 首次启动没有历史目录。 */ }
        }
        try {
            List<Model> models = readModels();
            if (models.isEmpty()) throw new IOException("模型目录为空");
            last = new Catalog(List.copyOf(models), Instant.now().toString(), false, "模型来自本机 Codex，自动刷新");
            nextRead = System.currentTimeMillis() + 300_000;
            try {
                Path path = cachePath(); Files.createDirectories(path.getParent());
                Path temp = Files.createTempFile(path.getParent(), "models-", ".tmp");
                try {
                    Files.writeString(temp, json.writeValueAsString(last));
                    Files.move(temp, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                } finally { Files.deleteIfExists(temp); }
            } catch (Exception ignored) { /* 本轮目录仍有效；缓存失败不会伪造后续读取成功。 */ }
        } catch (Exception error) {
            if (error instanceof InterruptedException) Thread.currentThread().interrupt();
            last = new Catalog(last == null ? List.of() : last.models(), last == null ? null : last.updatedAt(), true,
                    "模型目录暂时无法更新；保留已有选择，请检查本机 Codex 登录和网络后重试");
        }
        return last;
    }

    /** 仅接受执行器可见的精确模型标识；空值沿用既有默认，未知值明确报错（显式保存设置使用）。 */
    public String validate(String model) {
        String value = model == null || model.isBlank() ? DEFAULT_MODEL : model.strip();
        if (!validId(value) || catalog().models().stream().noneMatch(m -> m.id().equals(value)))
            throw new BadRequestException("所选模型不在本机 Codex 可用目录中；请刷新 AI 设置的模型目录后重新选择");
        return value;
    }

    /** 思考深度必须来自所选模型当前可见的支持列表（显式保存设置使用）。 */
    public String validateEffort(String model, String effort) {
        String selected = validate(model);
        String value = effort == null || effort.isBlank() ? DEFAULT_EFFORT : effort.strip();
        Model available = catalog().models().stream().filter(item -> item.id().equals(selected)).findFirst().orElseThrow();
        if (available.reasoningEfforts() == null || !available.reasoningEfforts().contains(value))
            throw new BadRequestException("所选模型不支持该思考深度；请刷新 AI 设置的模型目录后重新选择");
        return value;
    }

    /**
     * 运行时容错解析模型与思考深度：
     * 1. 若目标模型不在当前缓存目录中，先刷新一次目录重试匹配；
     * 2. 仍不存在则自动回退到默认可用模型（优先 gpt-6-astra，否则目录首个模型）并记 WARN；
     * 3. 思考深度不被最终模型支持时，优先回退到 medium，否则取该模型首个支持值并记 WARN；
     * 4. 仅当刷新后目录仍为空时抛 BadRequestException。
     */
    public synchronized ResolvedSelection resolveForExecution(String model, String effort) {
        String desiredModel = model == null || model.isBlank() ? DEFAULT_MODEL : model.strip();
        String desiredEffort = effort == null || effort.isBlank() ? DEFAULT_EFFORT : effort.strip();
        CatalogSnapshot snapshot = catalogSnapshot();
        Catalog current = snapshot.catalog();
        Model matched = findModel(current, desiredModel);
        if (matched == null && snapshot.fromCache() && !refreshedMissingKeys.contains(desiredModel)) {
            current = refreshCatalog();
            matched = findModel(current, desiredModel);
        }
        List<Model> available = current == null || current.models() == null ? List.of() : current.models();
        if (available.isEmpty()) {
            refreshedMissingKeys.add(desiredModel);
            throw new BadRequestException(emptyCatalogMessage(current));
        }
        boolean modelFallback = false;
        Model chosen = matched;
        if (chosen == null) {
            refreshedMissingKeys.add(desiredModel);
            chosen = findModel(current, DEFAULT_MODEL);
            if (chosen == null) chosen = available.get(0);
            modelFallback = true;
            log.warn("本机 Codex 运行时模型不可用，已自动回退：原模型={}，回退模型={}", desiredModel, chosen.id());
        }
        return resolveEffortOnModel(chosen, desiredEffort, modelFallback);
    }

    /** 按优先级列表解析运行时模型与思考深度（供快模型等场景使用）。 */
    public synchronized ResolvedSelection resolveForExecution(List<String> preferredModels, List<String> preferredEfforts) {
        List<String> modelCandidates = preferredModels == null || preferredModels.isEmpty()
                ? List.of(DEFAULT_MODEL) : preferredModels;
        List<String> effortCandidates = preferredEfforts == null || preferredEfforts.isEmpty()
                ? List.of(DEFAULT_EFFORT) : preferredEfforts;
        String missKey = "pref:" + String.join(",", modelCandidates);
        CatalogSnapshot snapshot = catalogSnapshot();
        Catalog current = snapshot.catalog();
        Model matched = findFirstModel(current, modelCandidates);
        if (matched == null && snapshot.fromCache() && !refreshedMissingKeys.contains(missKey)) {
            current = refreshCatalog();
            matched = findFirstModel(current, modelCandidates);
        }
        List<Model> available = current == null || current.models() == null ? List.of() : current.models();
        if (available.isEmpty()) {
            refreshedMissingKeys.add(missKey);
            throw new BadRequestException(emptyCatalogMessage(current));
        }
        boolean modelFallback = false;
        Model chosen = matched;
        if (chosen == null) {
            refreshedMissingKeys.add(missKey);
            chosen = available.get(0);
            modelFallback = true;
            log.warn("本机 Codex 运行时首选模型均不可用，已自动回退：首选列表={}，回退模型={}", modelCandidates, chosen.id());
        }
        List<String> supported = chosen.reasoningEfforts() == null || chosen.reasoningEfforts().isEmpty()
                ? List.of(DEFAULT_EFFORT) : chosen.reasoningEfforts();
        String chosenEffort = effortCandidates.stream().filter(supported::contains).findFirst().orElse(null);
        boolean effortFallback = false;
        if (chosenEffort == null) {
            chosenEffort = supported.contains(DEFAULT_EFFORT) ? DEFAULT_EFFORT : supported.get(0);
            effortFallback = true;
            log.warn("本机 Codex 运行时首选思考深度均不受支持，已自动回退：模型={}，首选列表={}，回退思考深度={}",
                    chosen.id(), effortCandidates, chosenEffort);
        }
        return new ResolvedSelection(chosen.id(), chosenEffort, modelFallback, effortFallback);
    }

    /** 运行时容错解析模型标识的简写入口。 */
    public String resolveModelForExecution(String model) {
        return resolveForExecution(model, null).model();
    }

    private ResolvedSelection resolveEffortOnModel(Model chosen, String desiredEffort, boolean modelFallback) {
        List<String> supported = chosen.reasoningEfforts() == null || chosen.reasoningEfforts().isEmpty()
                ? List.of(DEFAULT_EFFORT) : chosen.reasoningEfforts();
        if (supported.contains(desiredEffort)) {
            return new ResolvedSelection(chosen.id(), desiredEffort, modelFallback, false);
        }
        String fallbackEffort = supported.contains(DEFAULT_EFFORT) ? DEFAULT_EFFORT : supported.get(0);
        log.warn("本机 Codex 运行时思考深度不受支持，已自动回退：模型={}，原思考深度={}，回退思考深度={}",
                chosen.id(), desiredEffort, fallbackEffort);
        return new ResolvedSelection(chosen.id(), fallbackEffort, modelFallback, true);
    }

    private static Model findModel(Catalog catalog, String modelId) {
        if (catalog == null || catalog.models() == null || !validId(modelId)) return null;
        return catalog.models().stream().filter(item -> item.id().equals(modelId)).findFirst().orElse(null);
    }

    private static Model findFirstModel(Catalog catalog, List<String> candidates) {
        for (String candidate : candidates) {
            Model found = findModel(catalog, candidate);
            if (found != null) return found;
        }
        return null;
    }

    private static String emptyCatalogMessage(Catalog catalog) {
        if (catalog != null && catalog.message() != null && !catalog.message().isBlank()) {
            return catalog.message();
        }
        return "本机 Codex 当前没有可用模型；请检查本机 Codex 登录和网络后刷新模型目录";
    }

    private Path cachePath() {
        return Path.of(environment.getProperty("wao.ai.local-notes.directory",
                Path.of(System.getProperty("user.home"), ".wao", "local-notes").toString())).resolve("model-catalog.json");
    }

    protected List<Model> readModels() throws Exception {
        return LocalCodexQuotaProcess.run(environment.getProperty("wao.ai.local-notes.executable", "codex"),
                Duration.ofSeconds(15), process -> {
            try (var input = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8));
                    var output = new BufferedWriter(new OutputStreamWriter(process.getOutputStream(), StandardCharsets.UTF_8))) {
                LocalCodexQuotaProcess.send(output, "{\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"wao-models\",\"version\":\"1\"},\"capabilities\":{}}}");
                LocalCodexQuotaProcess.response(input, 1);
                LocalCodexQuotaProcess.send(output, "{\"method\":\"initialized\"}");
                LocalCodexQuotaProcess.send(output, "{\"id\":2,\"method\":\"account/read\",\"params\":{\"refreshToken\":false}}");
                if (!"chatgpt".equals(LocalCodexQuotaProcess.response(input, 2).path("account").path("type").asText()))
                    throw new IOException("需使用已有 ChatGPT 登录");
                var models = new LinkedHashMap<String, Model>();
                String cursor = null;
                for (int id = 3; id < 23; id++) {
                    var params = json.createObjectNode().put("limit", 100).put("includeHidden", false);
                    if (cursor != null) params.put("cursor", cursor);
                    var request = json.createObjectNode().put("id", id).put("method", "model/list");
                    request.set("params", params);
                    LocalCodexQuotaProcess.send(output, json.writeValueAsString(request));
                    JsonNode result = LocalCodexQuotaProcess.response(input, id);
                    for (Model model : normalize(result)) models.putIfAbsent(model.id(), model);
                    cursor = result.path("nextCursor").asText(null);
                    if (cursor == null || cursor.isBlank()) return List.copyOf(models.values());
                }
                throw new IOException("模型目录分页超限");
            }
        });
    }

    static boolean validId(String value) { return value != null && value.matches("[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}"); }
    static List<Model> normalize(JsonNode result) {
        var models = new ArrayList<Model>();
        for (JsonNode node : result.path("data")) {
            String id = node.path("model").asText("");
            if (node.path("hidden").asBoolean(false) || !validId(id)) continue;
            String label = node.path("displayName").asText(id);
            List<String> efforts = new ArrayList<>();
            for (JsonNode option : node.path("supportedReasoningEfforts")) {
                String effort = option.path("reasoningEffort").asText("");
                if (List.of("none", "minimal", "low", "medium", "high", "xhigh", "max").contains(effort)
                        && !efforts.contains(effort)) efforts.add(effort);
            }
            models.add(new Model(id, label.substring(0, Math.min(label.length(), 160)),
                    efforts.isEmpty() ? List.of("medium") : List.copyOf(efforts)));
        }
        return models;
    }
}
