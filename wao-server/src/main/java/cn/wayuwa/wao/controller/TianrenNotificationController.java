package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.TianrenNotificationDto;
import cn.wayuwa.wao.service.TianrenNotificationService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.*;

/** 当前成员自己的群投递状态与重试入口。 */
@RestController
@RequestMapping("/api/tianren/readings/{id}/notification")
public class TianrenNotificationController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final CurrentMember member;
    private final TianrenNotificationService notifications;
    @Autowired(required = false)
    private ObjectMapper json;

    public TianrenNotificationController(CurrentMember member, TianrenNotificationService notifications) {
        this.member = member;
        this.notifications = notifications;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<TianrenNotificationDto>> status(@PathVariable String id, HttpServletRequest http) {
        String memberId = member.idOr(http, "wg");
        String scopeKey = "tianren-notification:status:" + actorScope(http, memberId) + ":" + (id == null ? "" : id);
        return conditionalRead(http, scopeKey, notifications.status(memberId, id));
    }

    @PostMapping("/retry")
    public ApiResponse<TianrenNotificationDto> retry(@PathVariable String id,
            @RequestBody RetryRequest request, HttpServletRequest http) {
        return ApiResponse.ok(notifications.retry(member.idOr(http, "wg"), id, request.confirmNotReceived()));
    }

    public record RetryRequest(boolean confirmNotReceived) { }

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
}
