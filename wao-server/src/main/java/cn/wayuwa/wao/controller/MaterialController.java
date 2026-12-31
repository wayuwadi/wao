package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.MaterialChatService;
import cn.wayuwa.wao.service.MaterialRecentService;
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
@RequestMapping("/api/materials")
public class MaterialController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private final CurrentMember member;
    private final MaterialChatService chat;

    private final MaterialRecentService recent;
    @Autowired(required = false)
    private ObjectMapper json;

    public MaterialController(CurrentMember member, MaterialChatService chat, MaterialRecentService recent) {
        this.recent = recent;
        this.member = member;
        this.chat = chat;
    }

    private String me(HttpServletRequest request) {
        String id = member.id(request);
        if (id == null || id.isBlank()) throw new UnauthorizedException("请先登录");
        return id;
    }

    @GetMapping("/recent")
    public ResponseEntity<ApiResponse<List<String>>> recent(HttpServletRequest request) {
        String memberId = me(request);
        return conditionalRead(request, "materials:recent:" + actorScope(request, memberId), recent.list(memberId));
    }

    public record Visit(String key) {}

    @PutMapping("/recent")
    public ApiResponse<List<String>> visit(@RequestBody Visit visit, HttpServletRequest request) {
        return ApiResponse.ok(recent.visit(me(request),visit.key()));
    }

    @DeleteMapping("/recent")
    public ApiResponse<Void> clear(HttpServletRequest request) {
        recent.clear(me(request));
        return ApiResponse.ok(null);
    }

    @GetMapping("/chat")
    public ResponseEntity<ApiResponse<List<MaterialChatService.Item>>> list(HttpServletRequest request) {
        String memberId = me(request);
        return conditionalRead(request, "materials:chat:" + actorScope(request, memberId), chat.list(memberId));
    }

    @PutMapping("/chat/{room}/{seq}/{idx}")
    public ApiResponse<Void> save(@PathVariable String room, @PathVariable long seq,
            @PathVariable int idx, HttpServletRequest request) {
        chat.save(me(request),room,seq,idx);
        return ApiResponse.ok(null);
    }

    @DeleteMapping("/chat/{room}/{seq}/{idx}")
    public ApiResponse<Void> remove(@PathVariable String room, @PathVariable long seq,
            @PathVariable int idx, HttpServletRequest request) {
        chat.remove(me(request),room,seq,idx);
        return ApiResponse.ok(null);
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : member.accountId(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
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
