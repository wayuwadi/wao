package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.AiQuotaHistoryDto;
import cn.wayuwa.wao.dto.AiRunTrendItem;
import cn.wayuwa.wao.dto.AiUsageInsightsDto;
import cn.wayuwa.wao.dto.DashboardSummaryDto;
import cn.wayuwa.wao.dto.EngineUsageItem;
import cn.wayuwa.wao.dto.TaskTrendItem;
import cn.wayuwa.wao.service.DashboardService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 仪表盘统计接口：AI 运行频次与 Token 用量、任务完成趋势、引擎占比、顶部指标卡片。 */
@RestController
@RequestMapping("/api/dashboard")
public class DashboardController {

    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final DashboardService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public DashboardController(DashboardService service) {
        this(service, null);
    }

    @Autowired
    public DashboardController(DashboardService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @GetMapping("/summary")
    public ResponseEntity<ApiResponse<DashboardSummaryDto>> summary(HttpServletRequest request) {
        return conditionalRead(request, "dashboard-summary:" + actorScope(request), service.summary());
    }

    @GetMapping("/ai-runs")
    public ResponseEntity<ApiResponse<List<AiRunTrendItem>>> aiRuns(
            @RequestParam(defaultValue = "30") int days,
            HttpServletRequest request) {
        return conditionalRead(request, "dashboard-ai-runs:" + actorScope(request) + ":" + days, service.aiRunTrend(days));
    }

    @GetMapping("/tasks")
    public ResponseEntity<ApiResponse<List<TaskTrendItem>>> tasks(
            @RequestParam(defaultValue = "7") int days,
            HttpServletRequest request) {
        return conditionalRead(request, "dashboard-tasks:" + actorScope(request) + ":" + days, service.taskTrend(days));
    }

    @GetMapping("/engines")
    public ResponseEntity<ApiResponse<List<EngineUsageItem>>> engines(HttpServletRequest request) {
        return conditionalRead(request, "dashboard-engines:" + actorScope(request), service.engineUsage());
    }

    @GetMapping("/quota-history")
    public ResponseEntity<ApiResponse<AiQuotaHistoryDto>> quotaHistory(
            @RequestParam(defaultValue = "30") int days,
            HttpServletRequest request) {
        return conditionalRead(
                request,
                "dashboard-quota-history:" + actorScope(request) + ":" + days,
                service.quotaHistory(days));
    }

    @GetMapping("/usage-insights")
    public ResponseEntity<ApiResponse<AiUsageInsightsDto>> usageInsights(
            @RequestParam(defaultValue = "30") int days,
            HttpServletRequest request) {
        return conditionalRead(
                request,
                "dashboard-usage-insights:" + actorScope(request) + ":" + days,
                service.usageInsights(days));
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
