package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.AgentMemoryService;
import cn.wayuwa.wao.service.AgentMemoryService.Entry;
import cn.wayuwa.wao.service.AgentMemoryService.Input;
import cn.wayuwa.wao.service.AgentMemoryService.Page;
import cn.wayuwa.wao.service.AgentMemoryService.Review;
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
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/agent-memories")
public class AgentMemoryController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final AgentMemoryService memories;
    private final CurrentMember current;
    @Autowired(required = false)
    private ObjectMapper json;

    public AgentMemoryController(AgentMemoryService memories, CurrentMember current) {
        this.memories = memories;
        this.current = current;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<Page>> list(@RequestParam(defaultValue = "draft") String state,
            @RequestParam(required = false) String query, @RequestParam(required = false) String project,
            @RequestParam(required = false) String source, @RequestParam(defaultValue = "0") int offset,
            HttpServletRequest http) {
        String memberId = member(http);
        Page payload = memories.list(memberId, state, query, project, source, offset);
        String scopeKey = "agent-memories:" + actorScope(http, memberId)
                + ":s=" + safePart(state)
                + ":q=" + safePart(query)
                + ":p=" + safePart(project)
                + ":src=" + safePart(source)
                + ":o=" + offset;
        return conditionalRead(http, scopeKey, payload);
    }

    @GetMapping("/{id}/history")
    public ResponseEntity<ApiResponse<List<Entry>>> history(@PathVariable String id, HttpServletRequest http) {
        String memberId = member(http);
        List<Entry> payload = memories.history(memberId, id);
        return conditionalRead(http, "agent-memories-history:" + actorScope(http, memberId) + ":" + id, payload);
    }

    @PostMapping
    public ApiResponse<Entry> propose(@RequestBody Input input, HttpServletRequest http) {
        return ApiResponse.ok(memories.propose(member(http), input));
    }

    @PostMapping("/{id}/review")
    public ApiResponse<Entry> review(@PathVariable String id, @RequestBody Review review, HttpServletRequest http) {
        return ApiResponse.ok(memories.review(member(http), id, review));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : current.accountId(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
    }

    private static String safePart(String value) {
        return value == null ? "<null>" : value;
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

    private String member(HttpServletRequest http) {
        String member = current.id(http);
        if (member == null || member.isBlank()) throw new UnauthorizedException("请先登录 WAO");
        return member;
    }
}
