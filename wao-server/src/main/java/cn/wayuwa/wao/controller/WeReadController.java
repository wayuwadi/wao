package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.WeReadDtos.SaveWeReadBindingRequest;
import cn.wayuwa.wao.dto.WeReadDtos.ShareWeReadQuoteRequest;
import cn.wayuwa.wao.dto.WeReadDtos.ShareWeReadQuoteResponse;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBindingDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookNotesDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadImportFileRequest;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadImportFileResponse;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadOverviewDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadPeerReadingDto;
import cn.wayuwa.wao.service.WeReadService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 微信读书官方 Skill（weread-v1）全部 8 个成员隔离端点。 */
@RestController
@RequestMapping("/api/weread")
public class WeReadController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final WeReadService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public WeReadController(WeReadService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @GetMapping("/binding")
    public ResponseEntity<ApiResponse<WeReadBindingDto>> getBinding(HttpServletRequest http) {
        String memberId = requireMember(http);
        return conditionalRead(
                http,
                "weread-binding:" + actorScope(http, memberId),
                service.getBinding(memberId));
    }

    @PutMapping("/binding")
    public ApiResponse<WeReadBindingDto> saveBinding(
            @RequestBody SaveWeReadBindingRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.saveBinding(requireMember(http), request));
    }

    @DeleteMapping("/binding")
    public ApiResponse<Void> deleteBinding(HttpServletRequest http) {
        service.deleteBinding(requireMember(http));
        return ApiResponse.ok(null);
    }

    @GetMapping("/overview")
    public ResponseEntity<ApiResponse<WeReadOverviewDto>> getOverview(
            @RequestParam(defaultValue = "false") boolean refresh,
            HttpServletRequest http) {
        String memberId = requireMember(http);
        return conditionalRead(
                http,
                "weread-overview:" + actorScope(http, memberId) + ":" + refresh,
                service.getOverview(memberId, refresh));
    }

    @GetMapping("/books/{bookId}/notes")
    public ResponseEntity<ApiResponse<WeReadBookNotesDto>> getBookNotes(
            @PathVariable String bookId,
            @RequestParam(defaultValue = "false") boolean refresh,
            HttpServletRequest http) {
        String memberId = requireMember(http);
        return conditionalRead(
                http,
                "weread-book-notes:" + actorScope(http, memberId) + ":" + bookId + ":" + refresh,
                service.getBookNotes(memberId, bookId, refresh));
    }

    @PostMapping("/import-file")
    public ApiResponse<WeReadImportFileResponse> importFile(
            @RequestBody WeReadImportFileRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.importFile(requireMember(http), request));
    }

    @GetMapping("/peer/{memberId}/reading")
    public ResponseEntity<ApiResponse<WeReadPeerReadingDto>> getPeerReading(
            @PathVariable String memberId, HttpServletRequest http) {
        String viewerMemberId = requireMember(http);
        return conditionalRead(
                http,
                "weread-peer-reading:" + actorScope(http, viewerMemberId) + ":" + memberId,
                service.getPeerReading(viewerMemberId, memberId));
    }

    @PostMapping("/share-quote")
    public ApiResponse<ShareWeReadQuoteResponse> shareQuote(
            @RequestBody ShareWeReadQuoteRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.shareQuote(requireMember(http), request));
    }

    private String requireMember(HttpServletRequest http) {
        String memberId = currentMember.id(http);
        if (memberId == null || memberId.isBlank()) {
            throw new UnauthorizedException("请先登录后访问微信读书功能");
        }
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
