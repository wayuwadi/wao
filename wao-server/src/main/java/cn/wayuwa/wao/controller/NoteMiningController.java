package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.NoteMiningDto;
import cn.wayuwa.wao.service.NoteMiningService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 当前成员的小记 AI 挖掘入口。 */
@RestController
@RequestMapping("/api/note-mining")
public class NoteMiningController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final NoteMiningService service;
    private final CurrentMember member;
    @Autowired(required = false)
    private ObjectMapper json;

    public NoteMiningController(NoteMiningService service, CurrentMember member) {
        this.service = service;
        this.member = member;
    }

    private String owner(HttpServletRequest request) {
        String id=member.id(request); if(id==null)throw new cn.wayuwa.wao.common.UnauthorizedException("请先登录"); return id;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<NoteMiningDto>> latest(HttpServletRequest request) {
        String owner = owner(request);
        return conditionalRead(request, "note-mining:latest:" + actorScope(request, owner),
                service.latest(owner));
    }

    @PostMapping("/runs")
    public ApiResponse<NoteMiningDto> start(@Valid @RequestBody StartRequest body, HttpServletRequest request) {
        return ApiResponse.ok(service.start(owner(request), body.requestId()));
    }

    @GetMapping("/runs/{id}")
    public ResponseEntity<ApiResponse<NoteMiningDto>> get(@PathVariable String id, HttpServletRequest request) {
        String owner = owner(request);
        return conditionalRead(request, "note-mining:run:" + actorScope(request, owner) + ":" + id,
                service.get(owner, id));
    }

    @PostMapping("/artifacts/{id}/feedback")
    public ApiResponse<NoteMiningDto.Artifact> feedback(@PathVariable String id,
            @Valid @RequestBody FeedbackRequest body, HttpServletRequest request) {
        return ApiResponse.ok(service.feedback(owner(request), id, body.status()));
    }

    @PostMapping("/runs/{id}/visuals/{lens}/retry")
    public ApiResponse<NoteMiningDto.Visual> retryVisual(@PathVariable String id, @PathVariable String lens,
            HttpServletRequest request) {
        return ApiResponse.ok(service.retryVisual(owner(request), id, lens));
    }

    @PostMapping("/runs/{id}/visuals/{lens}/feedback")
    public ApiResponse<NoteMiningDto.Visual> feedbackVisual(@PathVariable String id, @PathVariable String lens,
            @Valid @RequestBody VisualFeedbackRequest body, HttpServletRequest request) {
        return ApiResponse.ok(service.feedbackVisual(owner(request), id, lens, body.status()));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : member.accountId(request);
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

    public record StartRequest(@NotBlank @Pattern(regexp = "[a-f0-9]{32}") String requestId) { }
    public record FeedbackRequest(@NotBlank @Pattern(regexp = "SAVED|NOT_ACCURATE|REMINDER_DRAFT") String status) { }
    public record VisualFeedbackRequest(@NotBlank @Pattern(regexp = "SAVED|NOT_ACCURATE") String status) { }
}
