package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.NotificationReminderDto;
import cn.wayuwa.wao.dto.NotificationReminderSettingsDto;
import cn.wayuwa.wao.dto.SaveNotificationReminderRequest;
import cn.wayuwa.wao.service.NotificationReminderService;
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
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 通知设置中的每日飞书群提醒接口。 */
@RestController
@RequestMapping("/api/notification-reminders")
public class NotificationReminderController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final NotificationReminderService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public NotificationReminderController(NotificationReminderService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<NotificationReminderSettingsDto>> get(HttpServletRequest request) {
        String memberId = currentMember.id(request);
        return conditionalRead(request, "notification-reminders:get:" + actorScope(request, memberId),
                service.get(memberId));
    }

    @PostMapping
    public ApiResponse<NotificationReminderDto> create(@RequestBody SaveNotificationReminderRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.create(currentMember.id(http), request));
    }

    @PutMapping("/{id}")
    public ApiResponse<NotificationReminderDto> update(@PathVariable String id,
            @RequestBody SaveNotificationReminderRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.update(currentMember.id(http), id, request));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest http) {
        service.delete(currentMember.id(http), id);
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/test")
    public ApiResponse<NotificationReminderDto> test(@PathVariable String id, HttpServletRequest http) {
        return ApiResponse.ok(service.test(currentMember.id(http), id));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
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
