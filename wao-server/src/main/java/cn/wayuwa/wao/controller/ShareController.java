package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;

import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.SharedDocDto;
import cn.wayuwa.wao.dto.SharedTaskDto;
import cn.wayuwa.wao.service.ShareService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;

/**
 * 任务分享接口（公开只读）。
 *
 * <p>两种形态服务两类读者：{@code /api/share/tasks/{id}} 返回 JSON 给分享页渲染，
 * {@code /api/share/tasks/{id}.md} 直接返回 Markdown 纯文本 —— 后者可以整条粘给 AI，
 * AI 一次 GET 就拿到完整内容，不需要执行前端 JS。
 *
 * <p>两者都支持 {@code ?openOnly=true}：持续迭代的任务分享出去时过滤掉已完成的子任务。
 */
@RestController
@RequestMapping("/api/share")
public class ShareController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();
    private static final MediaType MARKDOWN_UTF8 = new MediaType("text", "markdown", StandardCharsets.UTF_8);

    private final ShareService share;
    /** 公网根地址；留空则从当前请求推导（Nginx 已透传 X-Forwarded-Proto / Host）。 */
    private final String configuredBaseUrl;
    @Autowired(required = false)
    private ObjectMapper json;

    public ShareController(ShareService share, @Value("${wao.share.base-url:}") String configuredBaseUrl) {
        this.share = share;
        this.configuredBaseUrl = configuredBaseUrl;
    }

    @GetMapping("/tasks/{id}")
    public ResponseEntity<ApiResponse<SharedTaskDto>> task(
            @PathVariable String id,
            @RequestParam(defaultValue = "false") boolean openOnly,
            HttpServletRequest request) {
        SharedTaskDto payload = share.shareTask(id, openOnly);
        String scopeKey = "share:task:" + safe(id) + ":openOnly=" + openOnly;
        return conditionalRead(request, scopeKey, payload);
    }

    @GetMapping("/tasks/{id}/subs/{subId}")
    public ResponseEntity<ApiResponse<SharedTaskDto>> sub(
            @PathVariable String id,
            @PathVariable String subId,
            HttpServletRequest request) {
        SharedTaskDto payload = share.shareSub(id, subId);
        String scopeKey = "share:sub:" + safe(id) + ":" + safe(subId);
        return conditionalRead(request, scopeKey, payload);
    }

    @GetMapping("/tasks/{id}.md")
    public ResponseEntity<byte[]> taskMarkdown(
            @PathVariable String id,
            @RequestParam(defaultValue = "false") boolean openOnly,
            HttpServletRequest request) {
        String base = baseUrl();
        String text = share.toMarkdown(share.shareTask(id, openOnly), base);
        String scopeKey = "share:task-md:" + safe(id) + ":openOnly=" + openOnly + ":base=" + safe(base);
        return conditionalMarkdown(request, scopeKey, text);
    }

    @GetMapping("/tasks/{id}/subs/{subId}.md")
    public ResponseEntity<byte[]> subMarkdown(
            @PathVariable String id,
            @PathVariable String subId,
            @RequestParam(defaultValue = "false") boolean iteration,
            HttpServletRequest request) {
        String base = baseUrl();
        String text = iteration
                ? share.toSubRunMarkdown(id, subId, base)
                : share.toMarkdown(share.shareSub(id, subId), base);
        String scopeKey = "share:sub-md:" + safe(id) + ":" + safe(subId) + ":iteration=" + iteration + ":base=" + safe(base);
        return conditionalMarkdown(request, scopeKey, text);
    }

    /** 一次合并 AI Run 的公开只读 Markdown；任务边界和用户选择顺序由服务端持久关系保证。 */
    public ResponseEntity<byte[]> runMarkdown(
            @PathVariable String id,
            @RequestParam(defaultValue = "false") boolean openOnly) {
        return markdown(share.toRunMarkdown(id, openOnly, baseUrl()));
    }

    @GetMapping("/docs/{id}")
    public ResponseEntity<ApiResponse<SharedDocDto>> doc(@PathVariable String id, HttpServletRequest request) {
        SharedDocDto payload = share.shareDoc(id);
        String scopeKey = "share:doc:" + safe(id);
        return conditionalRead(request, scopeKey, payload);
    }

    @GetMapping("/docs/{id}.md")
    public ResponseEntity<byte[]> docMarkdown(@PathVariable String id, HttpServletRequest request) {
        String base = baseUrl();
        String text = share.toMarkdown(share.shareDoc(id), base);
        String scopeKey = "share:doc-md:" + safe(id) + ":base=" + safe(base);
        return conditionalMarkdown(request, scopeKey, text);
    }

    /**
     * Markdown 里的图片要用绝对地址，这里给出公网根地址。
     *
     * <p>优先用配置值（代理层不透传 forwarded 头时的兜底），否则按当前请求推导 —— 应用开启了
     * {@code forward-headers-strategy: framework}，云 Nginx 也透传了 X-Forwarded-*，
     * 所以推导出来的是 https://wao.wayuwa.cn 而不是容器内部地址。
     */
    private String baseUrl() {
        if (configuredBaseUrl != null && !configuredBaseUrl.isBlank()) {
            return configuredBaseUrl;
        }
        return ServletUriComponentsBuilder.fromCurrentContextPath().build().toUriString();
    }

    /** 显式声明 UTF-8：中文任务标题在默认字符集下会乱码。 */
    private static ResponseEntity<byte[]> markdown(String text) {
        return ResponseEntity.ok()
                .contentType(MARKDOWN_UTF8)
                .body(text.getBytes(StandardCharsets.UTF_8));
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
        String etag = etagFor(scopeKey, payload);
        String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(PRIVATE_NO_CACHE)
                    .eTag(etag)
                    .build();
        }
        return ResponseEntity.ok()
                .cacheControl(PRIVATE_NO_CACHE)
                .eTag(etag)
                .body(ApiResponse.ok(payload));
    }

    private static ResponseEntity<byte[]> conditionalMarkdown(HttpServletRequest request, String scopeKey, String text) {
        byte[] bytes = (text == null ? "" : text).getBytes(StandardCharsets.UTF_8);
        String etag = etagForBytes(scopeKey, bytes);
        String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(PRIVATE_NO_CACHE)
                    .eTag(etag)
                    .build();
        }
        return ResponseEntity.ok()
                .cacheControl(PRIVATE_NO_CACHE)
                .eTag(etag)
                .contentType(MARKDOWN_UTF8)
                .body(bytes);
    }

    private String etagFor(String scopeKey, Object payload) {
        ObjectMapper mapper = json != null ? json : FALLBACK_JSON;
        try {
            return etagForBytes(scopeKey, mapper.writeValueAsBytes(payload));
        } catch (JsonProcessingException ex) {
            return HttpMediaHeaders.strongEtagFromText(scopeKey + ":" + payload);
        }
    }

    private static String etagForBytes(String scopeKey, byte[] content) {
        byte[] safeContent = content == null ? new byte[0] : content;
        byte[] prefix = (scopeKey + ":").getBytes(StandardCharsets.UTF_8);
        byte[] combined = new byte[prefix.length + safeContent.length];
        System.arraycopy(prefix, 0, combined, 0, prefix.length);
        System.arraycopy(safeContent, 0, combined, prefix.length, safeContent.length);
        return HttpMediaHeaders.strongEtagFromBytes(combined);
    }

    private static String safe(String value) {
        return value == null ? "" : value;
    }
}
