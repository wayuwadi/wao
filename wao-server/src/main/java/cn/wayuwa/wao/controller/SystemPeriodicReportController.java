package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.SystemPeriodicReportDto;
import cn.wayuwa.wao.dto.SaveSystemReportSettingsRequest;
import cn.wayuwa.wao.dto.SystemReportSettingsDto;
import cn.wayuwa.wao.service.SystemPeriodicReportService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 团队共享的系统日报、周报和月报接口。 */
@RestController
@RequestMapping("/api/system-reports")
public class SystemPeriodicReportController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final SystemPeriodicReportService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public SystemPeriodicReportController(SystemPeriodicReportService service) {
        this(service, null);
    }

    @Autowired
    public SystemPeriodicReportController(SystemPeriodicReportService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    /** 读取指定完整自然周期；尚未产出时返回范围和空报告状态。 */
    @GetMapping
    public ResponseEntity<ApiResponse<SystemPeriodicReportDto>> overview(
            @RequestParam(defaultValue = "DAY") String period,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate anchorDate,
            HttpServletRequest http) {
        SystemPeriodicReportDto payload = service.overview(period, anchorDate);
        String scopeKey = "system-reports:overview:" + actorScope(http) + ":"
                + (period == null ? "" : period) + ":" + (anchorDate == null ? "" : anchorDate);
        return conditionalRead(http, scopeKey, payload);
    }

    /** 用当前数据库真实数据幂等补齐指定完整周期。 */
    @PostMapping("/generate")
    public ApiResponse<SystemPeriodicReportDto> generate(
            @RequestParam(defaultValue = "DAY") String period,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate anchorDate) {
        return ApiResponse.ok(service.generate(period, anchorDate));
    }

    /** 读取团队共享的自动刷新时间、频率、报告类型和汇总项。 */
    @GetMapping("/settings")
    public ResponseEntity<ApiResponse<SystemReportSettingsDto>> settings(HttpServletRequest http) {
        SystemReportSettingsDto payload = service.settings();
        return conditionalRead(http, "system-reports:settings:" + actorScope(http), payload);
    }

    /** 校验并保存团队共享系统报告设置。 */
    @PutMapping("/settings")
    public ApiResponse<SystemReportSettingsDto> saveSettings(
            @RequestBody SaveSystemReportSettingsRequest request) {
        return ApiResponse.ok(service.saveSettings(request));
    }

    private String actorScope(HttpServletRequest request) {
        if (currentMember == null || request == null) {
            return "anonymous";
        }
        String accountId = currentMember.accountId(request);
        String memberId = currentMember.id(request);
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
