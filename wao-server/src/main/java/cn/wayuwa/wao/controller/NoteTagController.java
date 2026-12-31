package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.NoteTagService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.*;

/** 小记标签使用与文档相同的登录保护。 */
@RestController
@RequestMapping("/api/docs/note-tags")
public class NoteTagController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final NoteTagService tags;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public NoteTagController(NoteTagService tags) {
        this(tags, null);
    }

    @Autowired
    public NoteTagController(NoteTagService tags, CurrentMember currentMember) {
        this.tags = tags;
        this.currentMember = currentMember;
    }

    public record CreateTagRequest(String name) {}
    public record MergeTagRequest(String source, String target) {}

    @DeleteMapping
    public ApiResponse<Void> delete(@RequestParam String name) {
        tags.replace(name, null);
        return ApiResponse.ok(null);
    }

    @PostMapping("/merge")
    public ApiResponse<Void> merge(@RequestBody MergeTagRequest request) {
        if (request.target() == null) throw new cn.wayuwa.wao.common.BadRequestException("请选择目标标签");
        tags.replace(request.source(), request.target());
        return ApiResponse.ok(null);
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<String>>> list(HttpServletRequest request) {
        return conditionalRead(request, "note-tags:" + actorScope(request), tags.list());
    }

    @PostMapping
    public ApiResponse<String> create(@RequestBody CreateTagRequest request) {
        return ApiResponse.ok(tags.create(request.name()));
    }

    private String actorScope(HttpServletRequest request) {
        if (currentMember == null || request == null) {
            return "anonymous";
        }
        String accountId = currentMember.accountId(request);
        String memberId = currentMember.id(request);
        if (StringUtils.hasText(accountId) || StringUtils.hasText(memberId)) {
            return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
        }
        return "anonymous";
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String etag = etagFor(scopeKey, payload);
        String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        return ResponseEntity.ok()
                .cacheControl(cacheControl)
                .eTag(etag)
                .body(ApiResponse.ok(payload));
    }

    private String etagFor(String scopeKey, Object payload) {
        ObjectMapper mapper = json != null ? json : FALLBACK_JSON;
        try {
            byte[] serialized = mapper.writeValueAsBytes(payload);
            byte[] prefix = (scopeKey + ":").getBytes(StandardCharsets.UTF_8);
            byte[] combined = new byte[prefix.length + serialized.length];
            System.arraycopy(prefix, 0, combined, 0, prefix.length);
            System.arraycopy(serialized, 0, combined, prefix.length, serialized.length);
            return HttpMediaHeaders.strongEtagFromBytes(combined);
        } catch (JsonProcessingException ex) {
            return HttpMediaHeaders.strongEtagFromText(scopeKey + ":" + payload);
        }
    }
}
