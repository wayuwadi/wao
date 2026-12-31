package cn.wayuwa.wao.controller;

import java.time.Duration;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.domain.ImageBlobEntity;
import cn.wayuwa.wao.dto.ImageItemDto;
import cn.wayuwa.wao.service.ImageService;
import cn.wayuwa.wao.service.ProjectService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/** 图床接口：上传、列表、取图、删除。 */
@RestController
@RequestMapping("/api/images")
public class ImageController {
    @org.springframework.beans.factory.annotation.Autowired
    private cn.wayuwa.wao.service.NoteAssetPrivacyService noteAssets;

    private final ImageService images;
    private final CurrentMember currentMember;
    private final ProjectService projects;

    public ImageController(ImageService images, CurrentMember currentMember, ProjectService projects) {
        this.images = images;
        this.currentMember = currentMember;
        this.projects = projects;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<ImageItemDto>>> list(
            @RequestParam(required = false) String projectId,
            @RequestParam(required = false) Integer limit,
            @RequestParam(required = false) Integer offset,
            HttpServletRequest request) {
        String memberId = currentMember.id(request);
        if (projectId != null) projects.requireAccess(projectId, memberId);
        var visibleProjectIds = projects.visibleProjectIds(memberId);
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        String etag = images.listEtag(memberId, visibleProjectIds, projectId, limit, offset);
        if (etag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        List<ImageItemDto> body = (limit == null && offset == null)
                ? images.list(visibleProjectIds, projectId)
                : images.list(visibleProjectIds, projectId, limit, offset);
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().cacheControl(cacheControl);
        if (etag != null) ok.eTag(etag);
        return ok.body(ApiResponse.ok(body));
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @org.springframework.transaction.annotation.Transactional
    public ApiResponse<ImageItemDto> upload(
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "source", required = false) String source,
            @RequestParam(required = false) String projectId, HttpServletRequest request) {
        String memberId = currentMember.id(request);
        if (projectId != null) projects.requireAccess(projectId, memberId);
        var uploaded = images.upload(file, source, projectId);
        if (source != null && (source.startsWith("小记") || ImageService.CHAT_TODO_SOURCE.equals(source))) {
            noteAssets.personalUpload("images", uploaded.id(), memberId);
        } else if (source != null && source.startsWith("文档")) {
            noteAssets.privateUpload("images", uploaded.id());
        }
        return ApiResponse.ok(uploaded);
    }

    /** 直出全尺寸图片；无损优化可在同一 URL 切换 MIME，支持 ETag 条件请求复核。 */
    @GetMapping("/{id}/raw")
    public ResponseEntity<byte[]> raw(@PathVariable String id, HttpServletRequest request) {
        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (ifNoneMatch != null && !ifNoneMatch.isBlank()) {
            ImageBlobEntity meta = images.metadata(id);
            String metaEtag = ImageService.rawEtag(meta);
            if (metaEtag != null && matchesIfNoneMatch(ifNoneMatch, metaEtag)) {
                return notModifiedImage(request, metaEtag);
            }
        }
        ImageBlobEntity e = images.raw(id);
        String etag = ImageService.rawEtag(e);
        if (etag != null && matchesIfNoneMatch(ifNoneMatch, etag)) {
            return notModifiedImage(request, etag);
        }
        ResponseEntity.BodyBuilder builder = imageResponse(ResponseEntity.ok(), request, etag);
        return builder
                .contentType(MediaType.parseMediaType(e.getContentType()))
                .body(e.getContent());
    }

    /** 列表用小图；历史数据回填时同一 id 可增加预存变体，支持 ETag 条件请求。 */
    @GetMapping("/{id}/preview")
    public ResponseEntity<byte[]> preview(@PathVariable String id, HttpServletRequest request) {
        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (ifNoneMatch != null && !ifNoneMatch.isBlank()) {
            ImageBlobEntity meta = images.metadata(id);
            String metaEtag = ImageService.previewEtag(meta);
            if (metaEtag != null && matchesIfNoneMatch(ifNoneMatch, metaEtag)) {
                return notModifiedImage(request, metaEtag);
            }
        }
        ImageService.Preview image = images.preview(id);
        String etag = image.etag() != null ? image.etag() : ImageService.previewEtag(image.content());
        if (etag != null && matchesIfNoneMatch(ifNoneMatch, etag)) {
            return notModifiedImage(request, etag);
        }
        ResponseEntity.BodyBuilder builder = imageResponse(ResponseEntity.ok(), request, etag);
        return builder
                .contentType(MediaType.parseMediaType(image.contentType()))
                .body(image.content());
    }

    private static ResponseEntity<byte[]> notModifiedImage(HttpServletRequest request, String etag) {
        return imageResponse(ResponseEntity.status(HttpStatus.NOT_MODIFIED), request, etag).build();
    }

    private static ResponseEntity.BodyBuilder imageResponse(ResponseEntity.BodyBuilder builder,
            HttpServletRequest request, String etag) {
        builder.cacheControl(imageCacheControl(request))
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", ImageContentPolicy.SANDBOX);
        if (etag != null) {
            builder.eTag(etag);
        }
        if (isPrivateImage(request)) {
            builder.header("X-Robots-Tag", "noindex, nofollow, noarchive")
                    .header("Referrer-Policy", "no-referrer");
        }
        return builder;
    }

    private static boolean isPrivateImage(HttpServletRequest request) {
        return Boolean.TRUE.equals(request.getAttribute("wao.private-note-asset"));
    }

    private static CacheControl imageCacheControl(HttpServletRequest request) {
        // 私有图允许终端配合 ETag 做条件复核（private, no-cache），每次请求都先过服务端鉴权再决定 304；
        // 绝不允许公共代理缓存。公有图支持短时公开缓存并配合 ETag 后台复核。
        return isPrivateImage(request)
                ? CacheControl.noCache().cachePrivate()
                : CacheControl.maxAge(Duration.ofHours(1)).cachePublic().staleWhileRevalidate(Duration.ofHours(24));
    }

    /** RFC 7232 弱比较匹配 If-None-Match（支持多 ETag 列表、W/ 弱标签及通配符 *）。 */
    static boolean matchesIfNoneMatch(String header, String currentEtag) {
        return HttpMediaHeaders.matchesIfNoneMatch(header, currentEtag);
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest request) {
        String projectId = images.metadata(id).getProjectId();
        if (projectId != null) projects.requireAccess(projectId, currentMember.id(request));
        images.delete(id);
        return ApiResponse.ok(null);
    }
}
