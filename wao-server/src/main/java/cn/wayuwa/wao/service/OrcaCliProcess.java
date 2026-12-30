package cn.wayuwa.wao.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;
import org.springframework.util.StringUtils;

/**
 * Orca CLI 子进程执行器：严格白名单环境、配对码仅通过环境变量 ORCA_PAIRING_CODE 注入（绝不进入命令行参数、日志或异常）。
 */
final class OrcaCliProcess {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int MAX_STDOUT_BYTES = 1_048_576;
    private static final int MAX_STDERR_BYTES = 262_144;
    private static final Set<String> ENV_ALLOWLIST = Set.of(
            "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC",
            "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP",
            "PATH", "PATHEXT", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
            "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME",
            "ORCA_CLI_COMMAND");

    private static final Pattern PAIRING_URL_PATTERN = Pattern.compile("(?i)orca://pair[^\\s\"'<>]*");
    private static final Pattern PAIRING_ARG_PATTERN =
            Pattern.compile("(?i)(?:ORCA_PAIRING_CODE|--pairing-code)[=:\\s]+[^\\s\"'<>]+");
    private static final Pattern WINDOWS_PATH_PATTERN = Pattern.compile("(?i)[A-Z]:\\\\[^\\s\"'<>]+");
    private static final Pattern UNIX_HOME_PATH_PATTERN = Pattern.compile("/(?:Users|home|var|etc|opt|srv|root)/[^\\s\"'<>]+");

    private OrcaCliProcess() {}

    record CommandResult(int exitCode, String stdout, String stderr, boolean timedOut) {}

    record InstalledAgent(String id, String name, boolean isDefault) {}

    record DiscoveredModelRaw(
            String id,
            String label,
            String description,
            boolean isDefault,
            String defaultEffort,
            List<String> efforts) {}

    record AgentModelsRaw(String agent, String origin, List<DiscoveredModelRaw> models, Long fetchedAt) {}

    record LaunchResult(String sessionHandle, String outcomeKind, String errorDetail) {}

    record SendResult(String requestId, String errorDetail) {}

    record WaitResult(boolean done, boolean succeeded, boolean timedOut, String outcome, String errorDetail) {}

    record ReadResult(String replyText, String state, String errorDetail) {}

    static final class CancelledException extends IllegalStateException {
        CancelledException() {
            super("已取消本次任务，结果未采用");
        }
    }

    /** 构造子进程：ORCA_PAIRING_CODE / ORCA_ENVIRONMENT 严格仅通过环境变量传入，禁止出现在命令行参数。 */
    static ProcessBuilder buildProcessBuilder(
            String executable,
            List<String> subArgs,
            String pairingCode,
            String environmentSelector) {
        if (!StringUtils.hasText(executable)) {
            throw new IllegalArgumentException("未配置 Orca CLI 可执行文件");
        }
        List<String> command = new ArrayList<>();
        command.add(executable.strip());
        if (subArgs != null) {
            for (String arg : subArgs) {
                if (arg == null) continue;
                if ("--pairing-code".equals(arg.strip())) {
                    throw new IllegalArgumentException("禁止通过命令行参数传递配对码");
                }
                command.add(arg);
            }
        }
        ProcessBuilder builder = new ProcessBuilder(command);
        builder.environment().keySet().removeIf(key -> !ENV_ALLOWLIST.contains(key.toUpperCase(Locale.ROOT)));
        if (StringUtils.hasText(pairingCode)) {
            builder.environment().put("ORCA_PAIRING_CODE", pairingCode.strip());
        }
        if (StringUtils.hasText(environmentSelector)) {
            builder.environment().put("ORCA_ENVIRONMENT", environmentSelector.strip());
        }
        return builder;
    }

    static CommandResult execute(
            String executable,
            List<String> subArgs,
            String pairingCode,
            String environmentSelector,
            Duration timeout,
            BooleanSupplier cancelled) throws Exception {
        ProcessBuilder builder = buildProcessBuilder(executable, subArgs, pairingCode, environmentSelector);
        Process process = builder.start();
        process.getOutputStream().close();

        StreamCollector stdoutCollector = new StreamCollector(process.getInputStream(), MAX_STDOUT_BYTES);
        StreamCollector stderrCollector = new StreamCollector(process.getErrorStream(), MAX_STDERR_BYTES);
        Thread outThread = new Thread(stdoutCollector, "orca-cli-stdout");
        Thread errThread = new Thread(stderrCollector, "orca-cli-stderr");
        outThread.setDaemon(true);
        errThread.setDaemon(true);
        outThread.start();
        errThread.start();

        long deadline = System.nanoTime() + Math.max(1_000L, timeout.toMillis()) * 1_000_000L;
        boolean timedOut = false;
        try {
            while (!process.waitFor(250, TimeUnit.MILLISECONDS)) {
                if (cancelled != null && cancelled.getAsBoolean()) {
                    destroyTree(process);
                    throw new CancelledException();
                }
                if (System.nanoTime() >= deadline) {
                    timedOut = true;
                    destroyTree(process);
                    break;
                }
            }
            outThread.join(2_000);
            errThread.join(2_000);
            int exitCode = timedOut ? -1 : process.exitValue();
            String stdout = redactSecrets(stdoutCollector.text(), pairingCode);
            String stderr = redactSecrets(stderrCollector.text(), pairingCode);
            return new CommandResult(exitCode, stdout, stderr, timedOut);
        } catch (InterruptedException interrupted) {
            destroyTree(process);
            Thread.currentThread().interrupt();
            throw interrupted;
        } finally {
            if (process.isAlive()) {
                destroyTree(process);
            }
        }
    }

    private static void destroyTree(Process process) {
        try {
            process.descendants().forEach(ProcessHandle::destroyForcibly);
        } catch (RuntimeException ignored) { /* best effort */ }
        process.destroyForcibly();
        try {
            process.waitFor(3, TimeUnit.SECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    /** 彻底脱敏配对码、orca://pair 链接与本机绝对路径，确保日志/异常/API 零泄露。 */
    static String redactSecrets(String raw, String pairingCode) {
        if (raw == null || raw.isEmpty()) return "";
        String sanitized = raw;
        if (StringUtils.hasText(pairingCode)) {
            String trimmed = pairingCode.strip();
            sanitized = sanitized.replace(trimmed, "[REDACTED]");
            String encoded = URLEncoder.encode(trimmed, StandardCharsets.UTF_8);
            if (!encoded.equals(trimmed)) {
                sanitized = sanitized.replace(encoded, "[REDACTED]");
            }
        }
        sanitized = PAIRING_URL_PATTERN.matcher(sanitized).replaceAll("orca://pair?[REDACTED]");
        sanitized = PAIRING_ARG_PATTERN.matcher(sanitized).replaceAll("[REDACTED]");
        return sanitized;
    }

    /** 面向日志或前端展示的错误摘要：同时移除配对码与本机绝对路径。 */
    static String sanitizeUserFacingError(String raw, String pairingCode) {
        String text = redactSecrets(raw, pairingCode);
        text = WINDOWS_PATH_PATTERN.matcher(text).replaceAll("[local-path]");
        text = UNIX_HOME_PATH_PATTERN.matcher(text).replaceAll("[local-path]");
        text = text.replaceAll("\\s+", " ").strip();
        return text.length() > 300 ? text.substring(0, 300) : text;
    }

    static List<InstalledAgent> parseInstalledAgents(String rawJson) throws IOException {
        JsonNode root = parseJsonPayload(rawJson);
        ensureOk(root, "读取 Orca 已安装 Agent 失败");
        JsonNode agentsNode = root.path("result").path("agents");
        if (!agentsNode.isArray()) {
            return List.of();
        }
        List<InstalledAgent> agents = new ArrayList<>();
        for (JsonNode node : agentsNode) {
            String id = node.path("id").asText("").strip();
            if (!isSafeIdentifier(id)) continue;
            String name = node.path("name").asText("").strip();
            if (name.isEmpty()) name = id;
            boolean isDefault = node.path("default").asBoolean(false);
            agents.add(new InstalledAgent(id, limit(name, 64), isDefault));
        }
        return List.copyOf(agents);
    }

    static List<AgentModelsRaw> parseModelsCatalog(String rawJson) throws IOException {
        JsonNode root = parseJsonPayload(rawJson);
        ensureOk(root, "读取 Orca 模型目录失败");
        JsonNode result = root.path("result");
        List<AgentModelsRaw> groups = new ArrayList<>();
        if (result.isArray()) {
            for (JsonNode groupNode : result) {
                AgentModelsRaw parsed = parseAgentModelsNode(groupNode);
                if (parsed != null) groups.add(parsed);
            }
        } else if (result.isObject() && result.has("models")) {
            AgentModelsRaw parsed = parseAgentModelsNode(result);
            if (parsed != null) groups.add(parsed);
        }
        return List.copyOf(groups);
    }

    private static AgentModelsRaw parseAgentModelsNode(JsonNode node) {
        String agent = node.path("agent").asText("").strip();
        if (!isSafeIdentifier(agent)) return null;
        String origin = node.path("origin").asText("").strip();
        Long fetchedAt = node.path("fetchedAt").isIntegralNumber() ? node.path("fetchedAt").asLong() : null;
        JsonNode modelsNode = node.path("models");
        List<DiscoveredModelRaw> models = new ArrayList<>();
        if (modelsNode.isArray()) {
            for (JsonNode modelNode : modelsNode) {
                String id = modelNode.path("id").asText("").strip();
                if (!isSafeIdentifier(id)) continue;
                String label = modelNode.path("label").asText("").strip();
                if (label.isEmpty()) label = id;
                String description = limit(modelNode.path("description").asText("").strip(), 160);
                boolean isDefault = modelNode.path("isDefault").asBoolean(false);
                String defaultEffort = modelNode.path("defaultEffort").asText("").strip();
                if (defaultEffort.isEmpty()) {
                    defaultEffort = modelNode.path("declaredDefaultEffort").asText("").strip();
                }
                List<String> efforts = new ArrayList<>();
                JsonNode effortsNode = modelNode.path("efforts");
                if (effortsNode.isArray()) {
                    for (JsonNode eff : effortsNode) {
                        String val = eff.isTextual() ? eff.asText("").strip() : eff.path("value").asText("").strip();
                        if (!val.isEmpty() && val.length() <= 24 && !efforts.contains(val)) {
                            efforts.add(val);
                        }
                    }
                }
                if (defaultEffort.isEmpty() && !efforts.isEmpty()) {
                    defaultEffort = efforts.contains("medium") ? "medium" : efforts.get(0);
                }
                models.add(new DiscoveredModelRaw(
                        id,
                        limit(label, 80),
                        description,
                        isDefault,
                        defaultEffort.isEmpty() ? null : limit(defaultEffort, 24),
                        List.copyOf(efforts)));
            }
        }
        return new AgentModelsRaw(agent, origin, List.copyOf(models), fetchedAt);
    }

    static LaunchResult parseLaunchResult(String rawJson) throws IOException {
        JsonNode root = parseJsonPayload(rawJson);
        if (!root.path("ok").asBoolean(false)) {
            return new LaunchResult(null, null, extractErrorMessage(root, "启动 Orca 会话失败"));
        }
        JsonNode result = root.path("result");
        JsonNode launch = result.path("launch");
        JsonNode outcome = launch.path("outcome");
        String outcomeKind = outcome.path("kind").asText("").strip();
        String handle = firstNonBlank(
                outcome.path("handle").asText(""),
                result.path("orcaSessionId").asText(""),
                result.path("sessionId").asText(""),
                result.path("handle").asText(""),
                launch.path("orcaSessionId").asText(""));
        if (!StringUtils.hasText(handle)) {
            String detail = firstNonBlank(
                    launch.path("receipt").path("detail").asText(""),
                    result.path("detail").asText(""),
                    "Orca 未返回聊天会话句柄");
            return new LaunchResult(null, outcomeKind, detail);
        }
        String normalized = normalizeSessionHandle(handle);
        if ("terminal".equalsIgnoreCase(outcomeKind)) {
            return new LaunchResult(normalized, "terminal", "该 Agent 当前不支持无侵入聊天会话模式");
        }
        return new LaunchResult(normalized, outcomeKind.isEmpty() ? "structured" : outcomeKind, null);
    }

    static SendResult parseSendResult(String rawJson) throws IOException {
        JsonNode root = parseJsonPayload(rawJson);
        if (!root.path("ok").asBoolean(false)) {
            return new SendResult(null, extractErrorMessage(root, "发送提问到 Orca 会话失败"));
        }
        JsonNode result = root.path("result");
        String requestId = firstNonBlank(
                result.path("requestId").asText(""),
                result.path("request").path("id").asText(""),
                result.path("id").asText(""));
        if (!StringUtils.hasText(requestId)) {
            return new SendResult(null, "Orca 未返回请求编号");
        }
        return new SendResult(requestId.strip(), null);
    }

    static WaitResult parseWaitResult(String rawJson, int exitCode, boolean processTimedOut) {
        if (processTimedOut || exitCode == 2) {
            return new WaitResult(false, false, true, "timed_out", "模型等待响应超时");
        }
        if (!StringUtils.hasText(rawJson)) {
            return new WaitResult(false, false, false, "error", "Orca 等待结果为空");
        }
        try {
            JsonNode root = parseJsonPayload(rawJson);
            if (!root.path("ok").asBoolean(false)) {
                String msg = extractErrorMessage(root, "等待模型回答失败");
                boolean timedOut = msg.toLowerCase(Locale.ROOT).contains("timed_out")
                        || msg.toLowerCase(Locale.ROOT).contains("timeout");
                return new WaitResult(false, false, timedOut, timedOut ? "timed_out" : "error", msg);
            }
            JsonNode result = root.path("result");
            String status = firstNonBlank(
                    result.path("status").asText(""),
                    result.path("outcome").asText(""),
                    result.path("state").asText(""));
            String turnOutcome = firstNonBlank(
                    result.path("turnOutcome").asText(""),
                    result.path("turn").path("outcome").asText(""),
                    result.path("turn").path("status").asText(""),
                    result.path("result").asText(""));
            String errorDetail = firstNonBlank(
                    result.path("error").asText(""),
                    result.path("error").path("message").asText(""),
                    result.path("detail").asText(""),
                    result.path("reason").asText(""),
                    result.path("turn").path("error").asText(""));
            if ("timed_out".equalsIgnoreCase(status) || "timeout".equalsIgnoreCase(status)) {
                return new WaitResult(false, false, true, "timed_out",
                        errorDetail.isEmpty() ? "模型等待响应超时" : errorDetail);
            }
            boolean isDone = "done".equalsIgnoreCase(status)
                    || "completed".equalsIgnoreCase(status)
                    || "success".equalsIgnoreCase(status)
                    || (status.isEmpty() && exitCode == 0);
            if (!isDone) {
                return new WaitResult(false, false, false, status.isEmpty() ? "failed" : status,
                        errorDetail.isEmpty() ? "模型未完成本轮回答（状态：" + status + "）" : errorDetail);
            }
            boolean turnFailed = "failed".equalsIgnoreCase(turnOutcome)
                    || "error".equalsIgnoreCase(turnOutcome)
                    || "refused".equalsIgnoreCase(turnOutcome)
                    || "cancelled".equalsIgnoreCase(turnOutcome)
                    || "aborted".equalsIgnoreCase(turnOutcome);
            if (turnFailed) {
                return new WaitResult(true, false, false, turnOutcome,
                        errorDetail.isEmpty() ? "模型本轮执行失败（" + turnOutcome + "）" : errorDetail);
            }
            return new WaitResult(true, true, false, turnOutcome.isEmpty() ? "success" : turnOutcome, errorDetail);
        } catch (IOException ex) {
            return new WaitResult(false, false, false, "parse_error", "无法解析 Orca 等待结果");
        }
    }

    static ReadResult parseReadAssistantReply(String rawJson) throws IOException {
        JsonNode root = parseJsonPayload(rawJson);
        if (!root.path("ok").asBoolean(false)) {
            return new ReadResult(null, null, extractErrorMessage(root, "读取模型回复失败"));
        }
        JsonNode result = root.path("result");
        String state = result.path("state").asText("").strip();
        JsonNode entries = result.path("entries");
        String lastAssistant = null;
        String lastError = null;
        if (entries.isArray()) {
            for (JsonNode entry : entries) {
                String kind = entry.path("kind").asText("").strip();
                String role = entry.path("role").asText("").strip();
                if ("error".equalsIgnoreCase(kind) || "error".equalsIgnoreCase(role)) {
                    String errText = firstNonBlank(entry.path("text").asText(""), entry.path("message").asText(""));
                    if (!errText.isEmpty()) lastError = errText;
                }
                boolean isAssistant = "assistant".equalsIgnoreCase(role)
                        && (kind.isEmpty() || "message".equalsIgnoreCase(kind) || "assistant".equalsIgnoreCase(kind));
                if (isAssistant) {
                    String text = firstNonBlank(
                            entry.path("text").asText(""),
                            entry.path("content").asText(""));
                    if (!text.isEmpty()) {
                        lastAssistant = text;
                    }
                }
            }
        }
        if (!StringUtils.hasText(lastAssistant)) {
            String direct = firstNonBlank(
                    result.path("lastAssistantMessage").asText(""),
                    result.path("reply").asText(""));
            if (StringUtils.hasText(direct)) {
                lastAssistant = direct;
            }
        }
        return new ReadResult(lastAssistant, state, lastError);
    }

    private static JsonNode parseJsonPayload(String rawJson) throws IOException {
        if (!StringUtils.hasText(rawJson)) {
            throw new IOException("Orca CLI 未返回 JSON 输出");
        }
        String trimmed = rawJson.trim();
        try {
            return JSON.readTree(trimmed);
        } catch (IOException firstError) {
            int start = trimmed.indexOf('{');
            int end = trimmed.lastIndexOf('}');
            if (start >= 0 && end > start) {
                return JSON.readTree(trimmed.substring(start, end + 1));
            }
            throw firstError;
        }
    }

    private static void ensureOk(JsonNode root, String fallbackMessage) throws IOException {
        if (!root.path("ok").asBoolean(false)) {
            throw new IOException(extractErrorMessage(root, fallbackMessage));
        }
    }

    private static String extractErrorMessage(JsonNode root, String fallback) {
        JsonNode err = root.path("error");
        if (err.isTextual() && !err.asText().isBlank()) return err.asText().strip();
        if (err.isObject()) {
            String msg = firstNonBlank(
                    err.path("message").asText(""),
                    err.path("detail").asText(""),
                    err.path("code").asText(""));
            if (!msg.isEmpty()) return msg;
        }
        String message = root.path("message").asText("").strip();
        return message.isEmpty() ? fallback : message;
    }

    static String normalizeSessionHandle(String raw) {
        String trimmed = raw == null ? "" : raw.strip();
        if (trimmed.isEmpty()) return "";
        if (trimmed.startsWith("orca_session_id:")) return trimmed;
        return "orca_session_id:" + trimmed;
    }

    static boolean isSafeIdentifier(String value) {
        return value != null && value.matches("[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}");
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) return value.strip();
        }
        return "";
    }

    private static String limit(String value, int max) {
        if (value == null || value.length() <= max) return value == null ? "" : value;
        return value.substring(0, max);
    }

    private static final class StreamCollector implements Runnable {
        private final InputStream stream;
        private final int maxBytes;
        private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();

        StreamCollector(InputStream stream, int maxBytes) {
            this.stream = stream;
            this.maxBytes = maxBytes;
        }

        @Override
        public void run() {
            try (InputStream in = stream) {
                byte[] chunk = new byte[8192];
                int total = 0;
                int read;
                while ((read = in.read(chunk)) != -1) {
                    if (total < maxBytes) {
                        int writable = Math.min(read, maxBytes - total);
                        buffer.write(chunk, 0, writable);
                        total += writable;
                    }
                }
            } catch (IOException ignored) { /* 进程销毁时管道关闭 */ }
        }

        String text() {
            return buffer.toString(StandardCharsets.UTF_8);
        }
    }
}
