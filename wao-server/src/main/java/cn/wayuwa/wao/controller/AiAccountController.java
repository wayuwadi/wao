package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.AiAccountDto;
import cn.wayuwa.wao.dto.AiAccountFormRequest;
import cn.wayuwa.wao.dto.AiAccountLoginStartDto;
import cn.wayuwa.wao.dto.AiAccountLoginStatusDto;
import cn.wayuwa.wao.dto.AiAccountSyncResultDto;
import cn.wayuwa.wao.dto.CompleteAiAccountLoginRequest;
import cn.wayuwa.wao.dto.StartAiAccountLoginRequest;
import cn.wayuwa.wao.service.AiAccountService;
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
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** AI 账号集中管理：CLI 账号及 DeepSeek 等模型 API 的加密凭据与连接状态（列表仅返回脱敏元数据）。 */
@RestController
@RequestMapping("/api/settings/ai-accounts")
public class AiAccountController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final AiAccountService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public AiAccountController(AiAccountService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<AiAccountDto>>> list(HttpServletRequest request) {
        return conditionalRead(request, "ai-accounts:list:" + actorScope(request), service.list());
    }

    @PostMapping
    public ApiResponse<AiAccountDto> create(@Valid @RequestBody AiAccountFormRequest request) {
        return ApiResponse.ok(service.create(request));
    }

    @PutMapping("/{id}")
    public ApiResponse<AiAccountDto> update(@PathVariable String id,
            @Valid @RequestBody AiAccountFormRequest request) {
        return ApiResponse.ok(service.update(id, request));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id) {
        service.delete(id);
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/sync")
    public ApiResponse<AiAccountSyncResultDto> sync(@PathVariable String id) {
        return ApiResponse.ok(service.sync(id));
    }

    /** 发起 OAuth 登录，返回让用户在浏览器里打开的授权地址。 */
    public ApiResponse<AiAccountLoginStartDto> startLogin(@Valid @RequestBody StartAiAccountLoginRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.startLogin(request, currentMember.idOr(http, "unknown")));
    }

    /** 回填授权码完成登录，直接返回建好的账号。 */
    public ApiResponse<AiAccountDto> completeLogin(@Valid @RequestBody CompleteAiAccountLoginRequest request) {
        return ApiResponse.ok(service.completeLogin(request));
    }

    /** 查询 Codex 设备码授权状态；授权完成时直接返回新建账号。 */
    public ApiResponse<AiAccountLoginStatusDto> loginStatus(@PathVariable String state) {
        return ApiResponse.ok(service.loginStatus(state));
    }

    private String actorScope(HttpServletRequest request) {
        if (request == null || currentMember == null) {
            return ":";
        }
        String accountId = currentMember.accountId(request);
        String memberId = currentMember.id(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
        String etag = etagFor(scopeKey, payload);
        String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(PRIVATE_NO_CACHE)
                    .eTag(etag)
                    .build();
        }
        return ResponseEntity.ok()
                .cacheControl(PRIVATE_NO_CACHE)
                .eTag(etag)
                .body(ApiResponse.ok(payload));
    }

    private String etagFor(String scopeKey, Object payload) {
        ObjectMapper om = json != null ? json : FALLBACK_JSON;
        try {
            byte[] serialized = om.writeValueAsBytes(payload);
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
