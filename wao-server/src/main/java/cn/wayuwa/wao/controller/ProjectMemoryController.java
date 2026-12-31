package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.MemoryDocumentDto;
import cn.wayuwa.wao.dto.ProjectMemoryDto;
import cn.wayuwa.wao.dto.SaveProjectMemoryRequest;
import cn.wayuwa.wao.service.ProjectMemoryService;
import cn.wayuwa.wao.service.UnifiedMemoryService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.nio.charset.StandardCharsets;
import java.util.List;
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
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 项目授权成员共享的工程记忆管理接口。 */
@RestController
@RequestMapping("/api/projects/{projectId}/memories")
public class ProjectMemoryController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final ProjectMemoryService memories;
    private final UnifiedMemoryService unified;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public ProjectMemoryController(ProjectMemoryService memories, UnifiedMemoryService unified,
            CurrentMember currentMember) {
        this.memories = memories;
        this.unified = unified;
        this.currentMember = currentMember;
    }

    /** 查看当前项目待审核的 AI 工程记忆。 */
    @GetMapping("/candidates")
    public ResponseEntity<ApiResponse<List<MemoryDocumentDto>>> candidates(@PathVariable String projectId,
            HttpServletRequest http) {
        String memberId = currentMember.idOr(http, "wg");
        List<MemoryDocumentDto> payload = unified.list(memberId, "project", projectId,
                null, null, "draft");
        return conditionalRead(
                http,
                "project-memories-candidates:" + actorScope(http, memberId) + ":" + projectId,
                payload);
    }

    /** 项目负责人或管理员审核发布候选。 */
    @PostMapping("/candidates/{revisionId}/publish")
    public ApiResponse<MemoryDocumentDto> publishCandidate(@PathVariable String projectId,
            @PathVariable String revisionId, HttpServletRequest http) {
        return ApiResponse.ok(unified.publishProjectCandidate(currentMember.idOr(http, "wg"), projectId, revisionId));
    }

    /** 项目负责人或管理员驳回候选。 */
    @PostMapping("/candidates/{revisionId}/reject")
    public ApiResponse<MemoryDocumentDto> rejectCandidate(@PathVariable String projectId,
            @PathVariable String revisionId, HttpServletRequest http) {
        return ApiResponse.ok(unified.rejectProjectCandidate(currentMember.idOr(http, "wg"), projectId, revisionId));
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<ProjectMemoryDto>>> list(@PathVariable String projectId,
            @RequestParam(required = false) String query, @RequestParam(required = false) String category,
            HttpServletRequest http) {
        String memberId = currentMember.idOr(http, "wg");
        List<ProjectMemoryDto> payload = memories.list(projectId, memberId, query, category);
        String scopeKey = "project-memories:" + actorScope(http, memberId)
                + ":" + projectId
                + ":q=" + safePart(query)
                + ":c=" + safePart(category);
        return conditionalRead(http, scopeKey, payload);
    }

    @PostMapping
    public ApiResponse<ProjectMemoryDto> create(@PathVariable String projectId,
            @Valid @RequestBody SaveProjectMemoryRequest request, HttpServletRequest http) {
        return ApiResponse.ok(memories.create(projectId, currentMember.idOr(http, "wg"), request));
    }

    @PatchMapping("/{memoryId}")
    public ApiResponse<ProjectMemoryDto> update(@PathVariable String projectId, @PathVariable String memoryId,
            @Valid @RequestBody SaveProjectMemoryRequest request, HttpServletRequest http) {
        return ApiResponse.ok(memories.update(projectId, memoryId, currentMember.idOr(http, "wg"), request));
    }

    @DeleteMapping("/{memoryId}")
    public ApiResponse<Void> delete(@PathVariable String projectId, @PathVariable String memoryId,
            HttpServletRequest http) {
        memories.delete(projectId, memoryId, currentMember.idOr(http, "wg"));
        return ApiResponse.ok(null);
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
    }

    private static String safePart(String value) {
        return value == null ? "<null>" : value;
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
