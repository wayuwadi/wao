package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.GenerateLifeReviewRequest;
import cn.wayuwa.wao.dto.LifeReviewDto;
import cn.wayuwa.wao.dto.LifeReviewHistoryDto;
import cn.wayuwa.wao.service.LifeReviewService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 当前成员私有的证据化周期人生回顾接口。 */
@RestController
@RequestMapping("/api/life-reviews")
public class LifeReviewController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final LifeReviewService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public LifeReviewController(LifeReviewService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    /** 读取指定周期的资料覆盖和已有存档。 */
    @GetMapping
    public ResponseEntity<ApiResponse<LifeReviewDto>> overview(
            @RequestParam(defaultValue = "WEEK") String period,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate anchorDate,
            HttpServletRequest request) {
        String memberId = currentMember.idOr(request, "unknown");
        LifeReviewDto payload = service.overview(memberId, period, anchorDate);
        String scopeKey = "life-reviews:overview:" + actorScope(request, memberId) + ":"
                + period + ":" + (anchorDate == null ? "" : anchorDate);
        return conditionalRead(request, scopeKey, payload);
    }

    /** 调用只读 Codex 生成并按成员、自然周期保存回顾。 */
    @PostMapping("/generate")
    public ApiResponse<LifeReviewDto> generate(@Valid @RequestBody GenerateLifeReviewRequest body,
            HttpServletRequest request) {
        return ApiResponse.ok(service.generate(currentMember.idOr(request, "unknown"),
                body.period(), body.anchorDate()));
    }

    /** 读取当前成员最近的回顾存档。 */
    @GetMapping("/history")
    public ResponseEntity<ApiResponse<List<LifeReviewHistoryDto>>> history(HttpServletRequest request) {
        String memberId = currentMember.idOr(request, "unknown");
        List<LifeReviewHistoryDto> payload = service.history(memberId);
        return conditionalRead(request, "life-reviews:history:" + actorScope(request, memberId), payload);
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
