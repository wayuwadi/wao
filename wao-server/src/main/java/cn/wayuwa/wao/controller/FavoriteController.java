package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.FavoriteDto;
import cn.wayuwa.wao.service.FavoriteService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 成员收藏接口，按登录成员维度隔离。 */
@RestController
@RequestMapping("/api/favorites")
public class FavoriteController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    /** 关掉登录保护的本地 / dev 环境只有一个身份，按管理员处理。 */
    private static final String FALLBACK_OWNER = "wg";

    private final FavoriteService favoriteService;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public FavoriteController(FavoriteService favoriteService, CurrentMember currentMember) {
        this.favoriteService = favoriteService;
        this.currentMember = currentMember;
    }

    private String owner(HttpServletRequest http) {
        return currentMember.idOr(http, FALLBACK_OWNER);
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<FavoriteDto>>> list(HttpServletRequest http) {
        String memberId = owner(http);
        List<FavoriteDto> payload = favoriteService.list(memberId);
        return conditionalRead(http, "favorites:" + actorScope(http, memberId), payload);
    }

    @PutMapping("/{type}/{targetId}")
    public ApiResponse<Void> add(@PathVariable String type, @PathVariable String targetId,
            HttpServletRequest http) {
        favoriteService.add(owner(http), type, targetId);
        return ApiResponse.ok(null);
    }

    @DeleteMapping("/{type}/{targetId}")
    public ApiResponse<Void> remove(@PathVariable String type, @PathVariable String targetId,
            HttpServletRequest http) {
        favoriteService.remove(owner(http), type, targetId);
        return ApiResponse.ok(null);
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
