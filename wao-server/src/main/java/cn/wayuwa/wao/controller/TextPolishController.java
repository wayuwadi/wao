package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.RunTextPolishRequest;
import cn.wayuwa.wao.dto.SaveTextPolishPromptRequest;
import cn.wayuwa.wao.dto.TextPolishRecordDto;
import cn.wayuwa.wao.dto.TextPolishWorkspaceDto;
import cn.wayuwa.wao.service.TextPolishService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 当前成员私有的独立文本润色工作台接口。 */
@RestController
@RequestMapping("/api/text-polish")
public class TextPolishController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final TextPolishService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public TextPolishController(TextPolishService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    /** 读取成员提示词与最近历史。 */
    @GetMapping
    public ResponseEntity<ApiResponse<TextPolishWorkspaceDto>> workspace(HttpServletRequest request) {
        String memberId = currentMember.idOr(request, "unknown");
        TextPolishWorkspaceDto payload = service.workspace(memberId);
        return conditionalRead(request, "text-polish-workspace:" + actorScope(request, memberId), payload);
    }

    /** 保存成员级润色提示词。 */
    @PutMapping("/prompt")
    public ApiResponse<String> savePrompt(@Valid @RequestBody SaveTextPolishPromptRequest body,
            HttpServletRequest request) {
        return ApiResponse.ok(service.savePrompt(currentMember.idOr(request, "unknown"), body.prompt()));
    }

    /** 使用服务端已保存提示词执行真实 AI 润色并记录前后内容。 */
    @PostMapping("/run")
    public ApiResponse<TextPolishRecordDto> run(@Valid @RequestBody RunTextPolishRequest body,
            HttpServletRequest request) {
        return ApiResponse.ok(service.run(currentMember.idOr(request, "unknown"), body.originalText()));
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
