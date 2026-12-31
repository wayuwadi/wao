package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.AccountAuthService;
import cn.wayuwa.wao.service.DeepSeekBudgetService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** 全局付费能力策略只能由管理员读取和修改。 */
@RestController
@RequestMapping("/api/settings/deepseek-policy")
public class DeepSeekPolicyController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final DeepSeekBudgetService budget;
    private final AccountAuthService auth;
    private final AuthSessionManager sessions;
    @Autowired(required = false)
    private ObjectMapper json;

    public DeepSeekPolicyController(DeepSeekBudgetService budget, AccountAuthService auth, AuthSessionManager sessions) {
        this.budget = budget;
        this.auth = auth;
        this.sessions = sessions;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<DeepSeekBudgetService.Snapshot>> get(HttpServletRequest request) {
        String actor = requireAdmin(request);
        return conditionalRead(request, "deepseek-policy:get:" + actor, budget.snapshot());
    }

    @PutMapping
    public ApiResponse<DeepSeekBudgetService.Snapshot> save(HttpServletRequest request,
            @RequestBody DeepSeekBudgetService.Policy policy) {
        requireAdmin(request);
        return ApiResponse.ok(budget.save(policy));
    }

    private String requireAdmin(HttpServletRequest request) {
        String account = sessions.currentAccountId(request);
        if (account == null) throw new UnauthorizedException("请先登录");
        var member = auth.session(account).member();
        String role = member.role();
        if (!"管理员".equals(role) && !"超级管理员".equals(role)) throw new ForbiddenException("只有管理员可以管理 DeepSeek 使用范围和预算");
        String memberId = member.id();
        return account + ":" + (memberId == null ? "" : memberId);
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
