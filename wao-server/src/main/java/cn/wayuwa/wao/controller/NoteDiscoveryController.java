package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.service.KnowledgeService;
import cn.wayuwa.wao.service.NoteDiscoveryService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.*;

/** 浏览器中的成员私有能力，不向旧工作区令牌增加权限。 */
@RestController
@RequestMapping("/api/note-discoveries")
public class NoteDiscoveryController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final NoteDiscoveryService service;
    private final KnowledgeService knowledge;
    private final CurrentMember member;
    @Autowired(required = false)
    private ObjectMapper json;

    public NoteDiscoveryController(NoteDiscoveryService service, KnowledgeService knowledge, CurrentMember member) {
        this.service=service; this.knowledge=knowledge; this.member=member;
    }
    private String owner(HttpServletRequest request) {
        String id=member.id(request); if(id==null)throw new UnauthorizedException("请先登录"); return id;
    }
    @GetMapping("/current")
    public ResponseEntity<ApiResponse<Map<String,Object>>> current(HttpServletRequest request) {
        String owner = owner(request);
        return conditionalRead(request, "note-discoveries:current:" + actorScope(request, owner),
                service.current(owner));
    }
    @GetMapping("/saved")
    public ResponseEntity<ApiResponse<Map<String,Object>>> saved(@RequestParam(required=false) String cursor,
            @RequestParam(defaultValue="20") int limit,HttpServletRequest request) {
        String owner = owner(request);
        return conditionalRead(request,
                "note-discoveries:saved:" + actorScope(request, owner) + ":" + (cursor == null ? "" : cursor) + ":" + limit,
                service.page(owner,true,cursor,limit));
    }
    @GetMapping("/legacy")
    public ResponseEntity<ApiResponse<Map<String,Object>>> legacy(@RequestParam(required=false) String cursor,
            @RequestParam(defaultValue="20") int limit,HttpServletRequest request) {
        String owner = owner(request);
        return conditionalRead(request,
                "note-discoveries:legacy:" + actorScope(request, owner) + ":" + (cursor == null ? "" : cursor) + ":" + limit,
                service.page(owner,false,cursor,limit));
    }
    @GetMapping("/preference")
    public ResponseEntity<ApiResponse<Map<String,Object>>> preference(HttpServletRequest request) {
        String owner = owner(request);
        return conditionalRead(request, "note-discoveries:preference:" + actorScope(request, owner),
                service.preference(owner));
    }
    @PutMapping("/preference")
    public ApiResponse<Map<String,Object>> preference(@RequestBody Map<String,Object> body,HttpServletRequest request) {
        String owner=owner(request);
        if(body.size()!=2||!Set.of("enabled","expectedVersion").containsAll(body.keySet())||!(body.get("enabled") instanceof Boolean enabled)||!(body.get("expectedVersion") instanceof Number version)||version.longValue()<0||version.doubleValue()!=version.longValue())throw new BadRequestException("设置参数无效");
        return ApiResponse.ok(service.savePreference(owner,enabled,version.longValue()));
    }
    @GetMapping("/items/{id}")
    public ResponseEntity<ApiResponse<Map<String,Object>>> item(@PathVariable String id,HttpServletRequest request) {
        String owner = owner(request);
        return conditionalRead(request, "note-discoveries:item:" + actorScope(request, owner) + ":" + id,
                service.item(owner,id));
    }
    @PatchMapping("/items/{id}/feedback")
    public ApiResponse<Map<String,Object>> feedback(@PathVariable String id,@RequestBody Map<String,Object> body,HttpServletRequest request) {
        String owner=owner(request);
        if(!Set.of("expectedVersion","saved","dismissed","correction").containsAll(body.keySet())
                || !(body.get("expectedVersion") instanceof Number version) || version.longValue()<0
                || version.doubleValue()!=version.longValue() || body.size()<2)throw new BadRequestException("反馈参数无效");
        return ApiResponse.ok(service.feedback(owner,id,version.longValue(),body));
    }
    @GetMapping("/items/{id}/sources/{docId}")
    public ResponseEntity<ApiResponse<DocDto>> source(@PathVariable String id,@PathVariable String docId,HttpServletRequest request) {
        String owner = owner(request);
        service.requireSource(owner,id,docId);
        return conditionalRead(request,
                "note-discoveries:source:" + actorScope(request, owner) + ":" + id + ":" + docId,
                knowledge.getDoc(docId));
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : member.accountId(request);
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
