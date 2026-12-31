package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.CreateDocTemplateRequest;
import cn.wayuwa.wao.dto.DocTemplateDto;
import cn.wayuwa.wao.dto.PatchDocTemplateRequest;
import cn.wayuwa.wao.service.KnowledgeService;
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
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 文档模板管理接口；所有操作只作用于当前登录成员自己的模板。 */
@RestController
@RequestMapping("/api/doc-templates")
public class DocTemplateController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final KnowledgeService knowledge;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public DocTemplateController(KnowledgeService knowledge, CurrentMember currentMember) {
        this.knowledge = knowledge;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<DocTemplateDto>>> list(HttpServletRequest http) {
        String memberId = currentMember.id(http);
        List<DocTemplateDto> payload = knowledge.listTemplates(memberId);
        return conditionalRead(http, "doc-templates:" + actorScope(http, memberId), payload);
    }

    @PostMapping
    public ApiResponse<DocTemplateDto> create(@Valid @RequestBody CreateDocTemplateRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(knowledge.createTemplate(request, currentMember.id(http)));
    }

    @PatchMapping("/{id}")
    public ApiResponse<DocTemplateDto> patch(@PathVariable String id,
            @Valid @RequestBody PatchDocTemplateRequest request, HttpServletRequest http) {
        return ApiResponse.ok(knowledge.updateTemplate(id, request, currentMember.id(http)));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest http) {
        knowledge.deleteTemplate(id, currentMember.id(http));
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
