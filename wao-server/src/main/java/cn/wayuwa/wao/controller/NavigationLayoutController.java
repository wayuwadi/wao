package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.NavigationLayoutDto;
import cn.wayuwa.wao.service.NavigationLayoutService;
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
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 个人布局只以当前登录成员为所有者，不支持请求方选择其他成员。 */
@RestController
@RequestMapping("/api/navigation/layout")
public class NavigationLayoutController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final NavigationLayoutService layouts;
    private final CurrentMember member;
    @Autowired(required = false)
    private ObjectMapper json;

    public NavigationLayoutController(NavigationLayoutService layouts, CurrentMember member) {
        this.layouts = layouts;
        this.member = member;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<NavigationLayoutDto.Snapshot>> get(HttpServletRequest request) {
        String memberId = member.id(request);
        NavigationLayoutDto.Snapshot payload = layouts.get(memberId);
        return conditionalRead(request, "navigation-layout:" + actorScope(request, memberId), payload);
    }

    @PutMapping
    public ApiResponse<NavigationLayoutDto.Snapshot> put(@RequestBody NavigationLayoutDto.Save body,
            HttpServletRequest request) {
        throw new cn.wayuwa.wao.common.BadRequestException("菜单由开发人员统一维护，不再支持个人配置");
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : member.accountId(request);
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
