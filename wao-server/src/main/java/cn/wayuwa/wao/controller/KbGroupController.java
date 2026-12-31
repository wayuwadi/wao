package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.CreateKbGroupRequest;
import cn.wayuwa.wao.dto.KbGroupDto;
import cn.wayuwa.wao.dto.PatchKbGroupRequest;
import cn.wayuwa.wao.service.KnowledgeService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 用户自建知识库分组接口。 */
@RestController
@RequestMapping("/api/kb-groups")
public class KbGroupController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final KnowledgeService knowledge;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public KbGroupController(KnowledgeService knowledge) {
        this(knowledge, null);
    }

    @Autowired
    public KbGroupController(KnowledgeService knowledge, CurrentMember currentMember) {
        this.knowledge = knowledge;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<KbGroupDto>>> list(HttpServletRequest request) {
        return conditionalRead(request, "kb-groups:" + actorScope(request), knowledge.listGroups());
    }

    @PostMapping
    public ApiResponse<KbGroupDto> create(@RequestBody CreateKbGroupRequest request) {
        return ApiResponse.ok(knowledge.createGroup(request));
    }

    @PatchMapping("/{id}")
    public ApiResponse<KbGroupDto> patch(@PathVariable String id, @RequestBody PatchKbGroupRequest request) {
        return ApiResponse.ok(knowledge.renameGroup(id, request));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id) {
        knowledge.deleteGroup(id);
        return ApiResponse.ok(null);
    }

    private String actorScope(HttpServletRequest request) {
        if (currentMember == null || request == null) {
            return "anonymous";
        }
        String accountId = currentMember.accountId(request);
        String memberId = currentMember.id(request);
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
