package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.DrawingAiJobService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.nio.charset.StandardCharsets;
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

@RestController
@RequestMapping("/api/drawings")
public class DrawingAiJobController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final DrawingAiJobService jobs;
    private final CurrentMember members;
    @Autowired(required = false)
    private ObjectMapper json;

    public DrawingAiJobController(DrawingAiJobService jobs, CurrentMember members) {
        this.jobs = jobs;
        this.members = members;
    }

    @PostMapping("/photo-jobs")
    public ApiResponse<DrawingAiJobService.View> start(@Valid @RequestBody Request input, HttpServletRequest http) {
        return ApiResponse.ok(jobs.startPhoto(member(http), input.referenceId(), input.requestId()));
    }

    @GetMapping("/photo-jobs/{id}")
    public ResponseEntity<ApiResponse<DrawingAiJobService.View>> get(@PathVariable String id, HttpServletRequest http) {
        String memberId = member(http);
        String scopeKey = "drawing-ai-job:photo:" + actorScope(http, memberId) + ":" + safe(id);
        return conditionalRead(http, scopeKey, jobs.getPhoto(memberId, id));
    }

    @PostMapping("/layout-jobs")
    public ApiResponse<DrawingAiJobService.View> startLayout(
            @Valid @RequestBody LayoutRequest input, HttpServletRequest http) {
        return ApiResponse.ok(jobs.startLayout(member(http), input.graph(), input.requestId()));
    }

    @GetMapping("/layout-jobs/{id}")
    public ResponseEntity<ApiResponse<DrawingAiJobService.View>> getLayout(@PathVariable String id, HttpServletRequest http) {
        String memberId = member(http);
        String scopeKey = "drawing-ai-job:layout:" + actorScope(http, memberId) + ":" + safe(id);
        return conditionalRead(http, scopeKey, jobs.getLayout(memberId, id));
    }

    private String member(HttpServletRequest http) {
        String id = members.id(http);
        if (id == null) throw new UnauthorizedException("请登录后使用草图 AI");
        return id;
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : members.accountId(request);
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

    public record LayoutRequest(
            @NotBlank @Size(max = 65_000) String graph,
            @NotBlank @Pattern(regexp = "[a-f0-9]{32}") String requestId) {}

    public record Request(
            @NotBlank @Pattern(regexp = "[a-f0-9]{32}") String referenceId,
            @NotBlank @Pattern(regexp = "[a-f0-9]{32}") String requestId) {}
}
