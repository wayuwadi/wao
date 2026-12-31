package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.service.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** 共享同步中心：所有已登录成员可查看并触发，只有管理员可改连接设置；密钥不会返回前端或进入日志。 */
@RequestMapping("/api/weknora-sync")
public class WeKnoraSyncController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final WeKnoraSyncService sync;
    private final CurrentMember current;
    private final NotificationSettingsService permissions;
    @Autowired(required = false)
    private ObjectMapper json;

    public WeKnoraSyncController(WeKnoraSyncService sync,CurrentMember current,NotificationSettingsService permissions){this.sync=sync;this.current=current;this.permissions=permissions;}
    private String member(HttpServletRequest request){String id=current.id(request);if(id==null)throw new UnauthorizedException("请先登录后使用知识同步");return id;}
    private String manager(HttpServletRequest request){String id=member(request);if(!permissions.canManageSystem(id))throw new UnauthorizedException("只有管理员可以修改知识同步设置");return id;}
    @GetMapping public ResponseEntity<ApiResponse<Map<String,Object>>> get(HttpServletRequest request){
        String memberId = member(request);
        return conditionalRead(request, "weknora-sync:overview:" + actorScope(request, memberId), sync.overview(memberId));
    }
    @GetMapping("/progress") public ResponseEntity<ApiResponse<Map<String,Object>>> progress(HttpServletRequest request){
        String memberId = member(request);
        return conditionalRead(request, "weknora-sync:progress:" + actorScope(request, memberId), sync.progress(memberId));
    }
    @GetMapping("/source") public ResponseEntity<ApiResponse<WeKnoraSourceService.Source>> source(@RequestParam String key,HttpServletRequest request){
        String memberId = member(request);
        String scopeKey = "weknora-sync:source:" + actorScope(request, memberId) + ":" + (key == null ? "" : key);
        return conditionalRead(request, scopeKey, sync.source(memberId, key));
    }
    @PutMapping public ApiResponse<Void> save(@RequestBody WeKnoraSyncService.Settings settings,HttpServletRequest request){sync.save(manager(request),settings);return ApiResponse.ok(null);}
    @PostMapping("/run") public ApiResponse<Map<String,String>> run(HttpServletRequest request){return ApiResponse.ok(Map.of("id",sync.enqueue("manual",member(request))));}
    @PostMapping("/knowledge-run") public ApiResponse<Map<String,String>> knowledgeRun(HttpServletRequest request){return ApiResponse.ok(Map.of("id",sync.enqueue("knowledge-manual",member(request))));}
    @GetMapping("/documents") public ResponseEntity<ApiResponse<List<WeKnoraSyncService.DocumentState>>> documents(@RequestParam List<String> ids,HttpServletRequest request){
        String memberId = member(request);
        String idsKey = ids == null ? "" : String.join(",", ids);
        String scopeKey = "weknora-sync:documents:" + actorScope(request, memberId) + ":" + idsKey;
        return conditionalRead(request, scopeKey, sync.documentStates(memberId, ids));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : current.accountId(request);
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
