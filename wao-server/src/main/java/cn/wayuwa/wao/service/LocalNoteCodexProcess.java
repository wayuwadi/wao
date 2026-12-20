package cn.wayuwa.wao.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** 浏览器业务共用本机 CLI：沿用 ChatGPT 登录，禁用脚本、外部 MCP 和额外付费 API。 */
final class LocalNoteCodexProcess {
    private static final Set<String> ENVIRONMENT = Set.of("SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC",
            "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "PATH", "PATHEXT",
            "CODEX_HOME", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY");

    record Result(String text, byte[] png, Long inputTokens, Long cachedInputTokens, Long outputTokens, String cliVersion) {
        Result(String text, byte[] png) { this(text, png, null, null, null,null); }
    }

    static List<String> command(String executable, String model, Path directory, boolean image) {
        return command(executable, model, null, directory, image, false);
    }

    static List<String> command(String executable, String model, String effort, Path directory, boolean image) {
        return command(executable, model, effort, directory, image, false);
    }

    static List<String> command(String executable, String model, String effort, Path directory,
            boolean image, boolean webSearch) {
        if (effort != null && !Set.of("none", "minimal", "low", "medium", "high", "xhigh", "max").contains(effort))
            throw new IllegalArgumentException("思考深度无效");
        var args = new ArrayList<String>();
        args.add(executable);
        if (webSearch) args.add("--search");
        args.addAll(List.of("exec", "--ignore-user-config", "--ignore-rules",
                "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--model", model,
                "--disable", "shell_tool", "--disable", "multi_agent", "--disable", "view_image",
                "-c", "forced_login_method=\"chatgpt\""));
        if (!webSearch) args.addAll(List.of("-c", "web_search=\"disabled\""));
        args.addAll(List.of("--cd", directory.toString(), "--json", "--color", "never",
                "--output-last-message", directory.resolve("result.txt").toString()));
        if (effort != null) args.addAll(List.of("-c", "model_reasoning_effort=\"" + effort + "\""));
        args.addAll(List.of(image ? "--enable" : "--disable", "image_generation", "-"));
        return args;
    }

    static Result execute(String executable, String model, String prompt, Path root, Duration timeout,
            boolean image) throws Exception {
        return execute(executable, model, prompt, root, timeout, image, List.of());
    }

    static Result execute(String executable, String model, String prompt, Path root, Duration timeout,
            boolean image, List<ReferenceImageService.Content> references) throws Exception {
        return execute(executable, model, null, prompt, root, timeout, image, references);
    }

    static Result execute(String executable, String model, String effort, String prompt, Path root, Duration timeout,
            boolean image, List<ReferenceImageService.Content> references) throws Exception {
        return execute(executable,model,effort,prompt,root,timeout,image,references,()->false);
    }
    static Result execute(String executable,String model,String effort,String prompt,Path root,Duration timeout,
            boolean image,List<ReferenceImageService.Content> references,java.util.function.BooleanSupplier cancelled) throws Exception {
        return execute(executable, model, effort, prompt, root, timeout, image, false, references, cancelled);
    }

    static Result execute(String executable,String model,String effort,String prompt,Path root,Duration timeout,
            boolean image,boolean webSearch,List<ReferenceImageService.Content> references,java.util.function.BooleanSupplier cancelled) throws Exception {
        if (references.size() > 4)
            throw new IllegalStateException("当前任务参考图片数量或用途无效");
        Path directory = Files.createTempDirectory(root, "job-");
        Path events = directory.resolve("events.jsonl");
        Process process = null;
        try {
            String resolved=LocalCodexExecutable.resolve(executable);
            String version=version(resolved);
            var args = commandWithReferences(resolved, model, effort, directory, image, webSearch, references);
            var builder = new ProcessBuilder(args);
            builder.environment().keySet().removeIf(key -> !ENVIRONMENT.contains(key.toUpperCase(java.util.Locale.ROOT)));
            builder.redirectErrorStream(true).redirectOutput(events.toFile());
            process = builder.start();
            try (var input = process.getOutputStream()) { input.write(prompt.getBytes(StandardCharsets.UTF_8)); }
            long deadline=System.nanoTime()+timeout.toNanos();
            while(!process.waitFor(500,TimeUnit.MILLISECONDS)&&System.nanoTime()<deadline){if(cancelled.getAsBoolean())throw new IllegalStateException("已取消本次任务，结果未采用");}
            if (process.isAlive())
                throw new IllegalStateException("本机 AI 执行超时；原文已保留，请稍后重试");
            if (process.exitValue() != 0)
                throw new IllegalStateException("本机 Codex 执行失败，请检查 ChatGPT 登录、网络和额度后重试；原文已保留");
            if (image) {
                Long[] usage = usage(events);
                return new Result(null, generatedPng(events), usage[0], usage[1], usage[2], version);
            }
            Path output = directory.resolve("result.txt");
            if (!Files.isRegularFile(output) || Files.size(output) > 120_000)
                throw new IllegalStateException("本机 AI 未返回有效正文；原文已保留，请重试");
            String text = Files.readString(output).trim();
            if (text.isEmpty() || text.length() > 30_000)
                throw new IllegalStateException("本机 AI 返回正文为空或过长；原文已保留，请重试");
            Long[] usage = usage(events);
            return new Result(text, null, usage[0], usage[1], usage[2],version);
        } finally {
            if (process != null && process.isAlive()) {
                process.descendants().forEach(ProcessHandle::destroyForcibly);
                process.destroyForcibly();
                try { process.waitFor(5, TimeUnit.SECONDS); }
                catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
            }
            // 只清理由本次 createTempDirectory 创建的工作目录，不遍历或复制登录凭据。
            // Windows 子进程的输出句柄可能稍晚释放，清理失败不能覆盖原始超时 / 取消原因。
            try (var paths = Files.walk(directory)) {
                for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
            } catch (java.io.IOException ignored) { /* 留在本机专用目录，按登记归属处理。 */ }
        }
    }

    static List<String> commandWithReferences(String executable, String model, Path directory, boolean image,
            List<ReferenceImageService.Content> references) throws Exception {
        return commandWithReferences(executable, model, null, directory, image, false, references);
    }

    static List<String> commandWithReferences(String executable, String model, String effort, Path directory, boolean image,
            List<ReferenceImageService.Content> references) throws Exception {
        return commandWithReferences(executable, model, effort, directory, image, false, references);
    }

    static List<String> commandWithReferences(String executable, String model, String effort, Path directory,
            boolean image, boolean webSearch, List<ReferenceImageService.Content> references) throws Exception {
        if (references.size() > 4)
            throw new IllegalStateException("当前任务参考图片数量或用途无效");
        var args = new ArrayList<>(command(executable, model, effort, directory, image, webSearch));
        args.remove(args.size() - 1); // stdin 提示词标识最后添加，参考图片只来自已鉴权的数据库字节。
        for (int i = 0; i < references.size(); i++) {
            var reference = references.get(i);
            String extension = switch (reference.contentType()) {
                case "image/png" -> ".png";
                case "image/jpeg" -> ".jpg";
                case "image/webp" -> ".webp";
                case "image/gif" -> ".gif";
                default -> throw new IllegalStateException("参考图片类型无效");
            };
            if (reference.bytes() == null || reference.bytes().length == 0 || reference.bytes().length > ImageService.MAX_BYTES)
                throw new IllegalStateException("参考图片为空或超过 10MB");
            Path input = directory.resolve("reference-" + i + extension);
            Files.write(input, reference.bytes());
            args.addAll(List.of("--image", input.toString()));
        }
        args.add("-");
        return args;
    }

    private static byte[] generatedPng(Path events) throws Exception {
        String home = System.getenv("CODEX_HOME");
        Path generated = (home == null || home.isBlank() ? Path.of(System.getProperty("user.home"), ".codex")
                : Path.of(home)).resolve("generated_images");
        String thread = threadId(events);
        if (thread == null) throw new IllegalStateException("本机 AI 未生成可确认归属的图片，请检查图片工具后重试");
        Path directory = generated.resolve(thread);
        Path png = latestPng(generated, directory);
        byte[] bytes = Files.readAllBytes(png);
        ArticleImageService.validatePng(bytes);
        // 文件由 CLI 本次 thread.started 对应的工具生成，绝不采用模型最终回答中的路径。
        Files.delete(png);
        try { Files.delete(directory); } catch (java.nio.file.DirectoryNotEmptyException ignored) { }
        return bytes;
    }

    static Long[] usage(Path events) throws Exception {
        Long[] usage = {null, null, null};
        ObjectMapper json = new ObjectMapper();
        try (var lines = Files.lines(events)) {
            for (String line : (Iterable<String>) lines::iterator) {
                if (!line.startsWith("{")) continue;
                var event = json.readTree(line);
                if (!"turn.completed".equals(event.path("type").asText())) continue;
                String[] keys = {"input_tokens", "cached_input_tokens", "output_tokens"};
                for (int i = 0; i < keys.length; i++) {
                    var value = event.path("usage").path(keys[i]);
                    if (value.isIntegralNumber() && value.asLong() >= 0) usage[i] = value.asLong();
                }
            }
        }
        return usage;
    }

    static String version(String executable) {
        Process process=null;
        try {
            process=new ProcessBuilder(executable,"--version").redirectErrorStream(true).start();
            if(!process.waitFor(5,TimeUnit.SECONDS)||process.exitValue()!=0)return null;
            String value=new String(process.getInputStream().readNBytes(256),StandardCharsets.UTF_8).strip();
            return value.matches("[A-Za-z0-9 ._-]{1,64}")?value:null;
        } catch(Exception ignored) { return null; }
        finally { if(process!=null&&process.isAlive())process.destroyForcibly(); }
    }

    static String threadId(Path events) throws Exception {
        ObjectMapper json = new ObjectMapper();
        try (var lines = Files.lines(events)) {
            for (String line : (Iterable<String>) lines::iterator) {
                if (!line.startsWith("{")) continue;
                var event = json.readTree(line);
                String id = event.path("thread_id").asText();
                if ("thread.started".equals(event.path("type").asText())
                        && id.matches("[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}")) return id;
            }
        }
        return null;
    }

    /** 工具可能在同一线程重绘；只接受本次线程中最后落盘的唯一结果，拒绝时间相同的歧义。 */
    static Path latestPng(Path generated, Path directory) throws Exception {
        if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS)
                || Files.isSymbolicLink(generated) || Files.isSymbolicLink(directory)
                || !directory.toRealPath().getParent().equals(generated.toRealPath()))
            throw new IllegalStateException("本机图片工具未返回本次生成的 PNG，请检查图片能力后重试");
        List<Path> candidates;
        try (var files = Files.list(directory)) {
            candidates = files.filter(path -> path.getFileName().toString().endsWith(".png")).toList();
        }
        Path newest = null;
        java.nio.file.attribute.FileTime latest = null;
        boolean tied = false;
        for (Path candidate : candidates) {
            if (!Files.isRegularFile(candidate, LinkOption.NOFOLLOW_LINKS) || Files.isSymbolicLink(candidate))
                throw new IllegalStateException("本次生成图片无效，请重试");
            var modified = Files.getLastModifiedTime(candidate, LinkOption.NOFOLLOW_LINKS);
            if (latest == null || modified.compareTo(latest) > 0) {
                newest = candidate; latest = modified; tied = false;
            } else if (modified.equals(latest)) tied = true;
        }
        if (newest == null || tied) throw new IllegalStateException("本次配图结果为空或无法确认最后一张，请重试");
        if (Files.size(newest) > ImageService.MAX_BYTES)
            throw new IllegalStateException("本次生成图片无效或超过 10MB，请重试");
        return newest;
    }
}
