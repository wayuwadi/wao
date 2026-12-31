package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelCatalogDto;
import cn.wayuwa.wao.service.OrcaModelPoolService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 鉴权后的「问 AI」多厂商模型目录与实时健康查询/手动刷新接口（零路径、零配对码、零凭据泄露）。 */
@RestController
@RequestMapping("/api/assistant/ask-models")
public class AskAiModelController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final OrcaModelPoolService modelPool;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public AskAiModelController(OrcaModelPoolService modelPool, CurrentMember currentMember) {
        this.modelPool = modelPool;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<AskAiModelCatalogDto>> catalog(HttpServletRequest request) {
        String memberId = requireMember(request);
        String scopeKey = "ask-models:catalog:" + actorScope(request, memberId);
        return conditionalRead(request, scopeKey, modelPool.catalog());
    }

    @PostMapping("/refresh")
    public ResponseEntity<ApiResponse<AskAiModelCatalogDto>> refresh(HttpServletRequest request) {
        requireMember(request);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.ok(modelPool.refreshCatalog()));
    }

    private String requireMember(HttpServletRequest request) {
        String memberId = currentMember.id(request);
        if (memberId == null) {
            throw new UnauthorizedException("请先登录后再读取模型目录");
        }
        return memberId;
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
