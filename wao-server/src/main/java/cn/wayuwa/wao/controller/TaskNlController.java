package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.TaskNlDtos.JobResult;
import cn.wayuwa.wao.dto.TaskNlDtos.ResolveRequest;
import cn.wayuwa.wao.dto.TaskNlDtos.SubmitRequest;
import cn.wayuwa.wao.service.TaskNlService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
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
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 待办自然语言 AI 异步解析与后台落库接口；身份严格取自当前会话。 */
@RestController
@RequestMapping("/api/task-nl")
public class TaskNlController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final TaskNlService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public TaskNlController(TaskNlService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @GetMapping("/jobs")
    public ResponseEntity<ApiResponse<List<JobResult>>> list(HttpServletRequest http) {
        String memberId = currentMember.id(http);
        return conditionalRead(http, "task-nl:jobs:" + actorScope(http, memberId), service.listRecent(memberId));
    }

    @PostMapping("/jobs")
    public ApiResponse<JobResult> submit(@Valid @RequestBody SubmitRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.submit(currentMember.id(http), request));
    }

    @GetMapping("/jobs/{id}")
    public ResponseEntity<ApiResponse<JobResult>> get(@PathVariable String id, HttpServletRequest http) {
        String memberId = currentMember.id(http);
        String scopeKey = "task-nl:job:" + actorScope(http, memberId) + ":" + safe(id);
        return conditionalRead(http, scopeKey, service.get(memberId, id));
    }

    @PostMapping("/jobs/{id}/resolve")
    public ApiResponse<JobResult> resolve(
            @PathVariable String id,
            @Valid @RequestBody ResolveRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.resolveConflict(currentMember.id(http), id, request.action()));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
        return safe(accountId) + ":" + safe(memberId);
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

    private static String safe(String value) {
        return value == null ? "" : value;
    }
}
