package cn.wayuwa.wao.controller;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.List;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.SkillDtos;
import cn.wayuwa.wao.service.SkillMarketService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 游客可用的 Skill 市场、详情与审核版本下载。 */
@RestController
@RequestMapping("/api/public")
public class PublicSkillController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final SkillMarketService market; private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public PublicSkillController(SkillMarketService market, CurrentMember currentMember) { this.market=market; this.currentMember=currentMember; }

    @GetMapping("/skill-categories")
    public ResponseEntity<ApiResponse<List<SkillDtos.Category>>> categories(HttpServletRequest request) {
        return conditionalRead(request, CacheControl.noCache(), "public-skill:categories", market.categories());
    }

    @GetMapping("/skills")
    public ResponseEntity<ApiResponse<SkillDtos.Page>> skills(@RequestParam(required=false) String keyword,
            @RequestParam(required=false) String category, @RequestParam(required=false) String platform,
            @RequestParam(defaultValue="newest") String sort, @RequestParam(defaultValue="1") int page,
            @RequestParam(defaultValue="24") int pageSize, HttpServletRequest request) {
        String scopeKey = "public-skill:skills:" + safe(keyword) + ":" + safe(category) + ":" + safe(platform)
                + ":" + safe(sort) + ":" + page + ":" + pageSize;
        return conditionalRead(request, CacheControl.noCache(), scopeKey,
                market.market(keyword, category, platform, sort, page, pageSize));
    }

    @GetMapping("/skills/{handle}/{slug}")
    public ResponseEntity<ApiResponse<SkillDtos.Detail>> detail(@PathVariable String handle, @PathVariable String slug,
            HttpServletRequest request) {
        String memberId = currentMember.id(request);
        String scopeKey = "public-skill:detail:" + actorScope(request, memberId) + ":" + safe(handle) + ":" + safe(slug);
        return conditionalRead(request, CacheControl.noCache().cachePrivate(), scopeKey,
                market.detail(handle, slug, memberId));
    }

    @GetMapping("/skills/{handle}/{slug}/files")
    public ResponseEntity<ApiResponse<SkillDtos.FilePreview>> file(@PathVariable String handle, @PathVariable String slug,
            @RequestParam(required=false) String version, @RequestParam String path, HttpServletRequest request) {
        String scopeKey = "public-skill:file:" + safe(handle) + ":" + safe(slug) + ":" + safe(version) + ":" + safe(path);
        return conditionalRead(request, CacheControl.noCache(), scopeKey,
                market.filePreview(handle, slug, version, path, clientKey(request)));
    }

    @GetMapping("/skills/{handle}/{slug}/download")
    public ResponseEntity<byte[]> download(@PathVariable String handle, @PathVariable String slug,
            @RequestParam(required=false) String version, HttpServletRequest request) {
        SkillMarketService.Download file = market.download(handle, slug, version, clientKey(request));
        CacheControl cacheControl = CacheControl.noCache();
        String scopeKey = "public-skill:download:" + safe(handle) + ":" + safe(slug) + ":" + safe(version)
                + ":" + safe(file.fileName()) + ":" + safe(file.sha256());
        String etag = etagForBytes(scopeKey, file.content());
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
                .contentType(MediaType.parseMediaType("application/zip"))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment().filename(file.fileName(), StandardCharsets.UTF_8).build().toString())
                .header("X-Skill-Sha256", file.sha256())
                .contentLength(file.content().length)
                .body(file.content());
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
        if (StringUtils.hasText(accountId) || StringUtils.hasText(memberId)) {
            return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
        }
        return "anonymous";
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, CacheControl cacheControl,
            String scopeKey, T payload) {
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
            return etagForBytes(scopeKey, mapper.writeValueAsBytes(payload));
        } catch (JsonProcessingException ex) {
            return HttpMediaHeaders.strongEtagFromText(scopeKey + ":" + payload);
        }
    }

    private static String etagForBytes(String scopeKey, byte[] content) {
        byte[] safeContent = content == null ? new byte[0] : content;
        byte[] prefix = (scopeKey + ":").getBytes(StandardCharsets.UTF_8);
        byte[] combined = new byte[prefix.length + safeContent.length];
        System.arraycopy(prefix, 0, combined, 0, prefix.length);
        System.arraycopy(safeContent, 0, combined, prefix.length, safeContent.length);
        return HttpMediaHeaders.strongEtagFromBytes(combined);
    }

    private static String safe(String value) {
        return value == null ? "" : value;
    }

    private static String clientKey(HttpServletRequest request) {
        String real=request.getHeader("X-Real-IP");
        return real==null||real.isBlank()?request.getRemoteAddr():real.trim();
    }
}
