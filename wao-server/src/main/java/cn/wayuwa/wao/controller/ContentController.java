package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.ContentService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 内容 / 参考域只读接口（文件、日历、日程、建议、目标）。
 * 图床见 {@link ImageController}（含上传，不再是只读）；知识库 / 文档见 {@link KbController} /
 * {@link DocController}；自动化见 {@link AutomationController}；密钥库见 {@link VaultController}。
 */
@RestController
@RequestMapping("/api")
public class ContentController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final ContentService content;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public ContentController(ContentService content) {
        this(content, null);
    }

    @Autowired
    public ContentController(ContentService content, CurrentMember currentMember) {
        this.content = content;
        this.currentMember = currentMember;
    }

    @GetMapping("/calendar/events")
    public ResponseEntity<ApiResponse<List<JsonNode>>> events(HttpServletRequest request) {
        return conditionalRead(request, "content-calendar-events:" + actorScope(request), content.events());
    }

    @GetMapping("/schedule")
    public ResponseEntity<ApiResponse<List<JsonNode>>> schedule(HttpServletRequest request) {
        return conditionalRead(request, "content-schedule:" + actorScope(request), content.schedule());
    }

    @GetMapping("/suggestions")
    public ResponseEntity<ApiResponse<List<JsonNode>>> suggestions(HttpServletRequest request) {
        return conditionalRead(request, "content-suggestions:" + actorScope(request), content.suggestions());
    }

    @GetMapping("/goals")
    public ResponseEntity<ApiResponse<List<JsonNode>>> goals(HttpServletRequest request) {
        return conditionalRead(request, "content-goals:" + actorScope(request), content.goals());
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
