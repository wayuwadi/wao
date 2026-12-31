package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.NoteAiWorkflowService;
import cn.wayuwa.wao.service.NoteAiWorkflowService.Status;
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
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 当前成员的小记后台整理进度与失败重试。 */
@RestController
@RequestMapping("/api/docs/notes/ai-workflows")
public class NoteAiWorkflowController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final NoteAiWorkflowService workflows;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public NoteAiWorkflowController(NoteAiWorkflowService workflows, CurrentMember currentMember) {
        this.workflows = workflows; this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<Status>>> list(HttpServletRequest http) {
        String memberId = member(http);
        return conditionalRead(http, "note-ai-workflows:list:" + actorScope(http, memberId), workflows.list(memberId));
    }

    @PostMapping("/{docId}/retry")
    public ApiResponse<Status> retry(@PathVariable String docId, HttpServletRequest http) {
        return ApiResponse.ok(workflows.retry(member(http), docId));
    }

    private String member(HttpServletRequest http) {
        String id = currentMember.id(http);
        if (id == null) throw new UnauthorizedException("请先登录后再查看小记自动整理");
        return id;
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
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
