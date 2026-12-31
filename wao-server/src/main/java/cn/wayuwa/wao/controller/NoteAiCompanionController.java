package cn.wayuwa.wao.controller;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.NoteAiCompanionService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** 浏览器私人伴读接口，不自动扩展旧 MCP 令牌权限。 */
@RestController
@RequestMapping("/api/docs/notes")
public class NoteAiCompanionController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final CurrentMember member;
    private final NoteAiCompanionService companion;
    @Autowired(required = false)
    private ObjectMapper json;

    public NoteAiCompanionController(CurrentMember member, NoteAiCompanionService companion) {
        this.member = member;
        this.companion = companion;
    }

    public record Preference(String mode, long expectedVersion) {}
    public record Action(Integer expectedRev) {}

    @GetMapping("/ai-companion")
    public ResponseEntity<ApiResponse<Map<String, Object>>> overview(HttpServletRequest http) {
        String memberId = member.id(http);
        return conditionalRead(http, "note-ai-companion:overview:" + actorScope(http, memberId), companion.overview(memberId));
    }

    @PutMapping("/ai-companion/preference")
    public ApiResponse<Map<String, Object>> preference(@RequestBody Preference input, HttpServletRequest http) {
        return ApiResponse.ok(companion.preference(member.id(http), input.mode(), input.expectedVersion()));
    }

    @GetMapping("/ai-receipts")
    public ResponseEntity<ApiResponse<List<Map<String, Object>>>> receipts(HttpServletRequest http) {
        String memberId = member.id(http);
        return conditionalRead(http, "note-ai-companion:receipts:" + actorScope(http, memberId), companion.receipts(memberId));
    }

    @PostMapping("/ai-transfer")
    public ApiResponse<?> transfer(@RequestBody NoteAiCompanionService.TransferInput input, HttpServletRequest http) {
        return ApiResponse.ok(companion.transfer(member.id(http), input));
    }

    @GetMapping("/{docId}/ai-results")
    public ResponseEntity<ApiResponse<Map<String, Object>>> results(
            @PathVariable String docId,
            @RequestParam(required = false) String cursor,
            HttpServletRequest http) {
        String memberId = member.id(http);
        String scopeKey = "note-ai-companion:results:" + actorScope(http, memberId) + ":" + safe(docId) + ":cursor=" + safe(cursor);
        return conditionalRead(http, scopeKey, companion.results(memberId, docId, cursor));
    }

    @PostMapping("/ai-artifacts/{id}/{action}")
    public ApiResponse<?> action(@PathVariable String id, @PathVariable String action, @RequestBody Action input, HttpServletRequest http) {
        return ApiResponse.ok(companion.action(member.id(http), id, action, input.expectedRev()));
    }

    @PostMapping("/{docId}/ai-cancel")
    public ApiResponse<?> cancel(@PathVariable String docId, @RequestBody Action input, HttpServletRequest http) {
        companion.cancel(member.id(http), docId, input.expectedRev());
        return ApiResponse.ok(Map.of("requested", true));
    }

    @GetMapping("/{docId}/ai-conversation")
    public ResponseEntity<ApiResponse<Map<String, Object>>> conversation(@PathVariable String docId, HttpServletRequest http) {
        String memberId = member.id(http);
        String scopeKey = "note-ai-companion:conversation:" + actorScope(http, memberId) + ":" + safe(docId);
        return conditionalRead(http, scopeKey, companion.conversation(memberId, docId));
    }

    @PostMapping("/{docId}/ai-conversation")
    public ApiResponse<Map<String, Object>> chat(@PathVariable String docId, @RequestBody NoteAiCompanionService.ChatInput input, HttpServletRequest http) {
        return ApiResponse.ok(companion.chat(member.id(http), docId, input));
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
}
