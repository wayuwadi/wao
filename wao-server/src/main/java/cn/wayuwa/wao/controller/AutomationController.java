package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.AutomationJobDto;
import cn.wayuwa.wao.dto.CreateJobRequest;
import cn.wayuwa.wao.dto.PatchJobRequest;
import cn.wayuwa.wao.service.AutomationService;
import cn.wayuwa.wao.service.FeishuNotificationHandler;
import cn.wayuwa.wao.service.NotificationSettingsService;
import cn.wayuwa.wao.auth.CurrentMember;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 自动化任务接口。 */
@RestController
@RequestMapping("/api/jobs")
public class AutomationController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final AutomationService automationService;
    private final CurrentMember currentMember;
    private final NotificationSettingsService notificationSettings;
    @Autowired(required = false)
    private ObjectMapper json;

    public AutomationController(AutomationService automationService, CurrentMember currentMember,
            NotificationSettingsService notificationSettings) {
        this.automationService = automationService;
        this.currentMember = currentMember;
        this.notificationSettings = notificationSettings;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<AutomationJobDto>>> list(HttpServletRequest http) {
        List<AutomationJobDto> payload = automationService.listJobs();
        return conditionalRead(http, "automation:list:" + actorScope(http), payload);
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<AutomationJobDto>> get(@PathVariable String id, HttpServletRequest http) {
        AutomationJobDto payload = automationService.getJob(id);
        return conditionalRead(http, "automation:get:" + actorScope(http) + ":" + id, payload);
    }

    @PostMapping
    public ApiResponse<AutomationJobDto> create(@Valid @RequestBody CreateJobRequest request,
            HttpServletRequest http) {
        requireReminderManager(currentMember.id(http), request.handler());
        return ApiResponse.ok(automationService.createJob(request));
    }

    @PatchMapping("/{id}")
    public ApiResponse<AutomationJobDto> patch(@PathVariable String id, @RequestBody PatchJobRequest request,
            HttpServletRequest http) {
        requireReminderManager(currentMember.id(http), automationService.getJob(id).handler(), request.handler());
        return ApiResponse.ok(automationService.updateJob(id, request));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest http) {
        requireReminderManager(currentMember.id(http), automationService.getJob(id).handler());
        automationService.deleteJob(id);
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/run")
    public ApiResponse<AutomationJobDto> run(@PathVariable String id, HttpServletRequest http) {
        requireReminderManager(currentMember.id(http), automationService.getJob(id).handler());
        return ApiResponse.ok(automationService.runJob(id, currentMember.idOr(http, "wg")));
    }

    @PostMapping("/{id}/pause")
    public ApiResponse<AutomationJobDto> pause(@PathVariable String id, HttpServletRequest http) {
        requireReminderManager(currentMember.id(http), automationService.getJob(id).handler());
        return ApiResponse.ok(automationService.pauseJob(id));
    }

    @PostMapping("/{id}/resume")
    public ApiResponse<AutomationJobDto> resume(@PathVariable String id, HttpServletRequest http) {
        requireReminderManager(currentMember.id(http), automationService.getJob(id).handler());
        return ApiResponse.ok(automationService.resumeJob(id));
    }

    @PostMapping("/{id}/reauth")
    public ApiResponse<AutomationJobDto> reauth(@PathVariable String id, HttpServletRequest http) {
        requireReminderManager(currentMember.id(http), automationService.getJob(id).handler());
        return ApiResponse.ok(automationService.reauthJob(id));
    }

    private void requireReminderManager(String memberId, String... handlers) {
        for (String handler : handlers) {
            if ((FeishuNotificationHandler.NAME.equals(handler) || cn.wayuwa.wao.service.WeKnoraSyncService.HANDLER.equals(handler))
                    && !notificationSettings.canManageSystem(memberId)) {
                throw new UnauthorizedException("只有管理员可以维护或执行系统集成任务");
            }
        }
    }

    private String actorScope(HttpServletRequest request) {
        if (request == null || currentMember == null) return ":";
        String accountId = currentMember.accountId(request);
        String memberId = currentMember.id(request);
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
