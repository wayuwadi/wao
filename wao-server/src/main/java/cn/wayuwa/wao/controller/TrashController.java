package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.TrashEntryDto;
import cn.wayuwa.wao.service.DrawingFileService;
import cn.wayuwa.wao.service.KnowledgeService;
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
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 知识库和个人草图的回收站接口。 */
@RestController
@RequestMapping("/api/trash")
public class TrashController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final KnowledgeService knowledge;
    private final DrawingFileService drawings;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public TrashController(KnowledgeService knowledge, DrawingFileService drawings, CurrentMember currentMember) {
        this.knowledge = knowledge;
        this.drawings = drawings;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<TrashEntryDto>>> list(@RequestParam(required = false) String type,
            HttpServletRequest http) {
        if ("drawing".equals(type)) {
            String memberId = member(http);
            List<TrashEntryDto> payload = drawings.listTrash(memberId);
            return conditionalRead(http, "trash:list:" + actorScope(http, memberId) + ":drawing", payload);
        }
        String memberId = http == null ? null : currentMember.id(http);
        List<TrashEntryDto> payload = knowledge.listTrash();
        return conditionalRead(http, "trash:list:" + actorScope(http, memberId) + ":" + (type == null ? "" : type), payload);
    }

    /** 恢复一个条目；父级也在回收站里时一并恢复。 */
    @PostMapping("/{type}/{id}/restore")
    public ApiResponse<Void> restore(@PathVariable String type, @PathVariable String id, HttpServletRequest http) {
        if ("drawing".equals(type)) drawings.restoreTrash(id, member(http));
        else knowledge.restore(type, id);
        return ApiResponse.ok(null);
    }

    /** 立刻彻底删除，不等 7 天。 */
    @DeleteMapping("/{type}/{id}")
    public ApiResponse<Void> purge(@PathVariable String type, @PathVariable String id) {
        knowledge.purge(type, id);
        return ApiResponse.ok(null);
    }

    private String member(HttpServletRequest http) {
        String memberId = currentMember.id(http);
        if (memberId == null) throw new UnauthorizedException("请登录后查看草图回收站");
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
