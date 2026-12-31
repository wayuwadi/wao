package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.HttpPerformanceInspectionConfigDto;
import cn.wayuwa.wao.dto.SaveHttpPerformanceInspectionConfigRequest;
import cn.wayuwa.wao.service.HttpPerformanceInspectionConfigService;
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
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 内置 HTTP 性能巡检自动任务的专用配置接口。 */
@RequestMapping("/api/jobs/job-http-performance-ai-run/config")
public class HttpPerformanceInspectionConfigController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final HttpPerformanceInspectionConfigService settings;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    @Autowired
    public HttpPerformanceInspectionConfigController(
            HttpPerformanceInspectionConfigService settings, CurrentMember currentMember) {
        this.settings = settings;
        this.currentMember = currentMember;
    }

    public HttpPerformanceInspectionConfigController(HttpPerformanceInspectionConfigService settings) {
        this(settings, null);
    }

    @GetMapping
    public ResponseEntity<ApiResponse<HttpPerformanceInspectionConfigDto>> get(HttpServletRequest http) {
        String scopeKey = "http-performance-inspection-config:get:" + actorScope(http);
        return conditionalRead(http, scopeKey, settings.get());
    }

    @PutMapping
    public ApiResponse<HttpPerformanceInspectionConfigDto> save(
            @Valid @RequestBody SaveHttpPerformanceInspectionConfigRequest request) {
        return ApiResponse.ok(settings.save(request));
    }

    private String actorScope(HttpServletRequest request) {
        String accountId = request == null || currentMember == null ? null : currentMember.accountId(request);
        String memberId = request == null || currentMember == null ? null : currentMember.id(request);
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
