package cn.wayuwa.wao.controller;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.List;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.SkillDtos;
import cn.wayuwa.wao.dto.SkillRequests;
import cn.wayuwa.wao.service.SkillMarketService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Skill 管理员审核队列。 */
@RestController
@RequestMapping("/api/admin/skill-reviews")
public class SkillReviewController {
    private static final String FALLBACK_ADMIN="wg";
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final SkillMarketService market; private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public SkillReviewController(SkillMarketService market,CurrentMember currentMember){this.market=market;this.currentMember=currentMember;}

    @GetMapping
    public ResponseEntity<ApiResponse<List<SkillDtos.ReviewItem>>> list(HttpServletRequest request){
        String memberId = member(request);
        return conditionalRead(request, "admin-skill-reviews:list:" + actorScope(request, memberId),
                market.reviews(memberId));
    }

    @PostMapping("/{versionId}/approve") public ApiResponse<SkillDtos.Version> approve(@PathVariable String versionId,HttpServletRequest request){return ApiResponse.ok(market.approve(member(request),versionId));}
    @PostMapping("/{versionId}/reject") public ApiResponse<SkillDtos.Version> reject(@PathVariable String versionId,@RequestBody SkillRequests.Reject body,HttpServletRequest request){return ApiResponse.ok(market.reject(member(request),versionId,body==null?null:body.note()));}
    private String member(HttpServletRequest request){return currentMember.idOr(request,FALLBACK_ADMIN);}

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
