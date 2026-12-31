package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.RequestMetricAcceptedDto;
import cn.wayuwa.wao.dto.RequestMetricBatchRequest;
import cn.wayuwa.wao.dto.RequestMetricClearedDto;
import cn.wayuwa.wao.dto.RequestMetricOverviewDto;
import cn.wayuwa.wao.service.HttpRequestMetricService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 当前成员浏览器 HTTP 请求体验指标接口。 */
@RestController
@RequestMapping("/api/request-metrics")
public class HttpRequestMetricController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final HttpRequestMetricService metrics;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public HttpRequestMetricController(HttpRequestMetricService metrics, CurrentMember currentMember) {
        this.metrics = metrics;
        this.currentMember = currentMember;
    }

    /** 接收浏览器的有界批量指标，成员身份只从服务端会话解析。 */
    @PostMapping("/batch")
    public ApiResponse<RequestMetricAcceptedDto> record(
            @Valid @RequestBody RequestMetricBatchRequest request, HttpServletRequest http) {
        int accepted = metrics.record(currentMember.idOr(http, "wg"), request.metrics());
        return ApiResponse.ok(new RequestMetricAcceptedDto(accepted));
    }

    /** 查询当前成员最近若干小时的指标聚合和明细。 */
    @GetMapping("/overview")
    public ResponseEntity<ApiResponse<RequestMetricOverviewDto>> overview(
            @RequestParam(defaultValue = "24") int hours, HttpServletRequest http) {
        String memberId = currentMember.idOr(http, "wg");
        RequestMetricOverviewDto payload = metrics.overview(memberId, hours);
        return conditionalRead(http, "request-metrics:overview:" + actorScope(http, memberId) + ":" + hours, payload);
    }

    /** 清空当前成员的全部请求体验历史，其他成员记录保持不变。 */
    @DeleteMapping
    public ApiResponse<RequestMetricClearedDto> clear(HttpServletRequest http) {
        return ApiResponse.ok(new RequestMetricClearedDto(metrics.clear(currentMember.idOr(http, "wg"))));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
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
