package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.service.CodexMembershipService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** 已登录成员查看 Codex 会员信息，管理员维护账号共享日期。 */
@RestController
@RequestMapping("/api/codex-memberships")
public class CodexMembershipController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final CodexMembershipService service;
    private final CurrentMember current;
    private final MemberMapper members;
    @Autowired(required = false)
    private ObjectMapper json;

    public CodexMembershipController(CodexMembershipService service, CurrentMember current, MemberMapper members) {
        this.service = service; this.current = current; this.members = members;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<CodexMembershipService.AccountMembership>>> list(HttpServletRequest http) {
        String memberId = current.id(http);
        if (memberId == null) throw new UnauthorizedException("请先登录");
        return conditionalRead(http, "codex-memberships:list:" + actorScope(http, memberId), service.list());
    }

    @PutMapping
    public ApiResponse<CodexMembershipService.Membership> save(@RequestBody CodexMembershipService.Membership request, HttpServletRequest http) {
        String id = current.id(http);
        var member = id == null ? null : members.selectById(id);
        if (member == null || !Set.of("管理员", "超级管理员").contains(member.getRole()))
            throw new UnauthorizedException("只有管理员可以维护账号会员日期");
        return ApiResponse.ok(service.save(request));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : current.accountId(request);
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
