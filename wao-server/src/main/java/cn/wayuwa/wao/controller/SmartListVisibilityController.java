package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** Per-member smart-list choices, stored independently so different lists never overwrite each other. */
@RestController
@RequestMapping("/api/preferences/smart-list/items")
public class SmartListVisibilityController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    static final String PREFIX = "tsv1:";
    private final MemberPreferenceMapper mapper;
    private final CurrentMember member;
    @Autowired(required = false)
    private ObjectMapper json;

    public SmartListVisibilityController(MemberPreferenceMapper mapper, CurrentMember member) {
        this.mapper = mapper;
        this.member = member;
    }

    private String owner(HttpServletRequest request) {
        String id = member.id(request);
        if (id == null || id.isBlank()) throw new UnauthorizedException("请登录后管理智能清单显示设置");
        return id;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<Map<String, String>>> list(HttpServletRequest request) {
        String memberId = owner(request);
        Map<String, String> result = new LinkedHashMap<>();
        mapper.findRange(memberId, PREFIX, PREFIX + "\uffff").forEach(entry -> {
            if (entry.getPrefKey().startsWith(PREFIX))
                result.put(entry.getPrefKey().substring(PREFIX.length()), entry.getPrefValue());
        });
        return conditionalRead(request, "smart-list-visibility:" + actorScope(request, memberId), result);
    }

    public record Change(Boolean visible, String expected) {}

    @PutMapping("/{projectId}")
    public ApiResponse<Void> change(@PathVariable String projectId, @RequestBody Change change,
                                    HttpServletRequest request) {
        if (!projectId.matches("[A-Za-z0-9_-]{1,59}") || change.visible() == null
                || !("".equals(change.expected()) || "0".equals(change.expected()) || "1".equals(change.expected())))
            throw new BadRequestException("智能清单显示设置格式错误");
        String owner = owner(request), key = PREFIX + projectId;
        String desired = change.visible() ? "1" : "0";
        String current = mapper.find(owner, key);
        if (desired.equals(current)) return ApiResponse.ok(null); // safe retry after an uncertain response
        if (!change.expected().equals(current == null ? "" : current))
            throw new ConflictException("智能清单显示设置已在其他设备修改");
        int updated = current == null ? mapper.insertIfAbsent(owner, key, desired)
                : mapper.compareAndSet(owner, key, current, desired);
        if (updated != 1) throw new ConflictException("智能清单显示设置已在其他设备修改");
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
        ObjectMapper objectMapper = json != null ? json : FALLBACK_JSON;
        try {
            byte[] serialized = objectMapper.writeValueAsBytes(payload);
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
