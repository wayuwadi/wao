package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.TextPolishJobService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/text-polish/jobs")
public class TextPolishJobController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final TextPolishJobService service;
    private final CurrentMember member;
    @Autowired(required = false)
    private ObjectMapper json;

    public TextPolishJobController(TextPolishJobService service, CurrentMember member) {
        this.service = service; this.member = member;
    }

    @PostMapping
    public ApiResponse<TextPolishJobService.Result> submit(@Valid @RequestBody Request request, HttpServletRequest http) {
        return ApiResponse.ok(service.submit(member.idOr(http, "unknown"), request.requestId(), request.kind(), request.originalText(),
                request.model(), request.titlePrompt(), request.notePolishPrompt(), request.allowedTags()));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<TextPolishJobService.Result>> get(@PathVariable String id, HttpServletRequest http) {
        String memberId = member.idOr(http, "unknown");
        String scopeKey = "text-polish-job:get:" + actorScope(http, memberId) + ":" + safe(id);
        return conditionalRead(http, scopeKey, service.get(memberId, id));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : member.accountId(request);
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

    public record Request(@NotBlank @Pattern(regexp = "[a-f0-9]{32}") String requestId,
                          @NotBlank @Pattern(regexp = "DOCUMENT|WORKSPACE|NOTE_TITLE|NOTE_BODY|NOTE_TAGS") String kind,
                          @NotBlank @Size(max = 12000) String originalText,
                          @Size(max = 64) String model, @Size(max = 4000) String titlePrompt,
                          @Size(max = 4000) String notePolishPrompt, @Size(max = 100) List<@NotBlank @Size(max = 32) String> allowedTags) { }
}
