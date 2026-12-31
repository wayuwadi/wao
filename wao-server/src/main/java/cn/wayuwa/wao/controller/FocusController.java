package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.FocusService;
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
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/focus")
public class FocusController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final FocusService focus;
    private final CurrentMember current;
    @Autowired(required = false)
    private ObjectMapper json;

    public FocusController(FocusService focus, CurrentMember current) {
        this.focus = focus;
        this.current = current;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<FocusService.State>> state(HttpServletRequest http) {
        String memberId = current.id(http);
        FocusService.State payload = focus.state(memberId);
        Object etagSubject = payload == null ? null : new FocusEtagSubject(payload.active(), payload.history(), payload.stats());
        return conditionalRead(http, "focus:state:" + actorScope(http, memberId), payload, etagSubject);
    }

    @PutMapping("/{id}")
    public ApiResponse<FocusService.Session> start(@PathVariable String id, @RequestBody FocusService.Start request, HttpServletRequest http) {
        return ApiResponse.ok(focus.start(id, request, current.id(http)));
    }

    @PostMapping("/{id}")
    public ApiResponse<FocusService.Session> change(@PathVariable String id, @RequestBody FocusService.Change request, HttpServletRequest http) {
        return ApiResponse.ok(focus.change(id, request, current.id(http)));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : current.accountId(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload, Object etagSubject) {
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String etag = etagFor(scopeKey, etagSubject);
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

    /** 排除每次请求都会变化的 serverNow，确保状态未变更时可稳定命中 304。 */
    private record FocusEtagSubject(FocusService.Session active, List<FocusService.Session> history, FocusService.Stats stats) { }
}
