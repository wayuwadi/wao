package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.domain.FileBlobEntity;
import cn.wayuwa.wao.dto.FileItemDto;
import cn.wayuwa.wao.dto.FilePreviewDto;
import cn.wayuwa.wao.dto.RenameFileRequest;
import cn.wayuwa.wao.service.DownloadTicketService;
import cn.wayuwa.wao.service.FileService;
import cn.wayuwa.wao.service.ProjectService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * 真实文件模块接口。
 *
 * <p>下载不再是任人无限次拉取的公开直链：外部访问要先在确认页点击，按设置完成人机校验，换一张
 * 一次性票据（{@link DownloadTicketService}）；已登录的自己人凭会话直接下，不用答题。
 * 上传和删除一律需要登录会话。
 */
@RestController
@RequestMapping("/api/files")
public class FileController {
    @org.springframework.beans.factory.annotation.Autowired
    private cn.wayuwa.wao.service.NoteAssetPrivacyService noteAssets;
    private final FileService files;
    private final CurrentMember currentMember;
    private final DownloadTicketService tickets;
    private final AuthSessionManager sessions;
    private final ProjectService projects;

    public FileController(FileService files, CurrentMember currentMember, DownloadTicketService tickets,
            AuthSessionManager sessions, ProjectService projects) {
        this.files = files;
        this.currentMember = currentMember;
        this.tickets = tickets;
        this.sessions = sessions;
        this.projects = projects;
    }

    @GetMapping
    public ApiResponse<List<FileItemDto>> list(@RequestParam(required = false) String projectId,
            HttpServletRequest request) {
        String memberId = currentMember.id(request);
        if (projectId != null) projects.requireAccess(projectId, memberId);
        return ApiResponse.ok(files.list(projects.visibleProjectIds(memberId), projectId));
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @org.springframework.transaction.annotation.Transactional
    public ApiResponse<FileItemDto> upload(@RequestParam("file") MultipartFile file,
            @RequestParam(required = false) String projectId, @RequestParam(defaultValue="false") boolean privateNote, HttpServletRequest request) {
        String memberId = currentMember.id(request);
        if (projectId != null) projects.requireAccess(projectId, memberId);
        var uploaded=files.upload(file, memberId, projectId);
        if (privateNote) noteAssets.personalUpload("files", uploaded.id(), memberId);
        return ApiResponse.ok(uploaded);
    }

    /** 重新上传到同一个文件 id，沿用原项目权限与下载入口。 */
    @PutMapping(value = "/{id}/content", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ApiResponse<FileItemDto> replace(@PathVariable String id,
            @RequestParam("file") MultipartFile file, HttpServletRequest request) {
        requireAssetAccess(files.metadata(id).getProjectId(), currentMember.id(request));
        return ApiResponse.ok(files.replace(id, file));
    }

    /** 登录成员在站内预览 UTF-8 Markdown；HTML 继续走隔离托管页。 */
    @GetMapping("/{id}/preview")
    public ApiResponse<FilePreviewDto> preview(@PathVariable String id, HttpServletRequest request) {
        FileBlobEntity entity = files.metadata(id);
        requireAssetAccess(entity.getProjectId(), currentMember.id(request));
        return ApiResponse.ok(files.preview(id));
    }

    /** 分享页消费一次性票据后读取受大小和编码限制的 Markdown。 */
    @GetMapping("/{id}/public-preview")
    public ApiResponse<FilePreviewDto> publicPreview(@PathVariable String id, @RequestParam String ticket) {
        if (!tickets.consume(id, ticket)) throw new UnauthorizedException("预览需要重新验证，请重试");
        return ApiResponse.ok(files.preview(id));
    }

    /** 确认页要展示的文件信息（公开；只有文件名与大小，不含正文）。 */
    @GetMapping("/{id}/meta")
    public ApiResponse<FileItemDto> meta(@PathVariable String id) {
        return ApiResponse.ok(files.meta(id));
    }

    /** 修改 WAO 内展示名；原始文件名、正文与分享地址保持不变。 */
    @PatchMapping("/{id}")
    public ApiResponse<FileItemDto> rename(@PathVariable String id,
            @Valid @RequestBody RenameFileRequest request, HttpServletRequest http) {
        FileBlobEntity entity = files.metadata(id);
        requireAssetAccess(entity.getProjectId(), currentMember.id(http));
        return ApiResponse.ok(request.hasExpectedDisplayName()
                ? files.renameDisplayName(id, request.displayName(), request.expectedDisplayName())
                : files.renameDisplayName(id, request.displayName()));
    }

    /** 取一次公开下载挑战；算术题可关闭，一次性票据不可关闭。 */
    @PostMapping("/{id}/challenge")
    public ApiResponse<DownloadTicketService.ChallengeDto> challenge(@PathVariable String id) {
        files.meta(id);
        return ApiResponse.ok(tickets.issueChallenge(id));
    }

    /** 消费挑战并按需校验答案，换一张一次性下载票据（公开）。 */
    @PostMapping("/{id}/ticket")
    public ApiResponse<Map<String, String>> ticket(@PathVariable String id, @RequestBody TicketRequest request) {
        files.meta(id);
        return ApiResponse.ok(Map.of("ticket", tickets.redeem(id, request.challengeId(), request.answer())));
    }

    /**
     * 流式下载文件正文。
     *
     * <p>凭一次性票据或本人登录会话放行；两者都没有就不给字节 —— 这就是挡住「拿到链接无限刷」的那道门。
     * 复用元数据已存内容哈希作为 ETag，支持 If-None-Match 304 快速路径；未命中时流式直出，不整块读入堆内存。
     */
    @GetMapping("/{id}/download")
    public ResponseEntity<Resource> download(@PathVariable String id,
            @RequestParam(required = false) String ticket,
            HttpServletRequest request, HttpServletResponse response) {
        boolean loggedIn = sessions.currentAccountId(request) != null;
        if (!loggedIn && !tickets.consume(id, ticket)) {
            throw new UnauthorizedException("下载链接需要先完成验证，请回到下载页重试");
        }
        FileBlobEntity meta = files.metadata(id);
        String etag = FileService.etag(meta);
        String cacheControl = etag != null ? "private, no-cache" : "private, no-store";
        boolean privateAsset = Boolean.TRUE.equals(request.getAttribute("wao.private-note-asset"));
        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (etag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            if (response != null) {
                response.setHeader(HttpHeaders.CACHE_CONTROL, cacheControl);
            }
            ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .header(HttpHeaders.CACHE_CONTROL, cacheControl)
                    .eTag(etag);
            if (privateAsset) {
                notModified.header("X-Robots-Tag", "noindex, nofollow, noarchive")
                        .header("Referrer-Policy", "no-referrer");
            }
            return notModified.build();
        }
        Resource body = files.openResource(meta);
        if (response != null) {
            response.setHeader(HttpHeaders.CACHE_CONTROL, cacheControl);
        }
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(meta.getContentType()))
                .header(HttpHeaders.CACHE_CONTROL, cacheControl)
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                        .filename(meta.getName(), StandardCharsets.UTF_8).build().toString());
        if (meta.getByteSize() != null && meta.getByteSize() >= 0) {
            ok.contentLength(meta.getByteSize());
        }
        if (etag != null) {
            ok.eTag(etag);
        }
        if (privateAsset) {
            ok.header("X-Robots-Tag", "noindex, nofollow, noarchive")
                    .header("Referrer-Policy", "no-referrer");
        }
        return ok.body(body);
    }

    /**
     * 向已登录的 WAO 页面提供可拖动进度的音视频流。
     *
     * <p>该路径不在 {@link cn.wayuwa.wao.auth.AuthInterceptor} 的公开白名单中，因此必须有有效会话；
     * 同时只接受音视频 MIME 或常见媒体扩展名，避免把任意上传文件以内联方式暴露。
     */
    @GetMapping("/{id}/stream")
    public ResponseEntity<byte[]> stream(@PathVariable String id,
            @RequestHeader(value = HttpHeaders.RANGE, required = false) String rangeHeader) {
        if (rangeHeader == null || rangeHeader.isBlank()) {
            FileBlobEntity entity = files.raw(id);
            return streamResponse(entity, playableMediaType(entity), entity.getContent(), null);
        }
        FileBlobEntity entity = files.metadata(id);
        MediaType mediaType = playableMediaType(entity);
        long total = entity.getByteSize() == null ? 0 : entity.getByteSize();
        HttpMediaHeaders.ByteRange range;
        try {
            range = HttpMediaHeaders.parseByteRange(rangeHeader, total);
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    .header(HttpHeaders.CONTENT_RANGE, "bytes */" + total)
                    .header(HttpHeaders.ACCEPT_RANGES, "bytes")
                    .build();
        }
        return streamResponse(entity, mediaType, files.readRange(entity, range.start(), range.end()), range);
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest request) {
        requireAssetAccess(files.metadata(id).getProjectId(), currentMember.id(request));
        files.delete(id);
        return ApiResponse.ok(null);
    }

    private void requireAssetAccess(String projectId, String memberId) {
        if (projectId != null) projects.requireAccess(projectId, memberId);
    }

    private static ResponseEntity<byte[]> streamResponse(FileBlobEntity entity, MediaType mediaType, byte[] body,
            HttpMediaHeaders.ByteRange range) {
        ResponseEntity.BodyBuilder response = range == null
                ? ResponseEntity.ok()
                : ResponseEntity.status(HttpStatus.PARTIAL_CONTENT)
                        .header(HttpHeaders.CONTENT_RANGE, range.contentRangeHeader());
        return response
                .contentType(mediaType)
                .contentLength(body.length)
                .header(HttpHeaders.ACCEPT_RANGES, "bytes")
                .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline()
                        .filename(entity.getName(), StandardCharsets.UTF_8).build().toString())
                .body(body);
    }

    private static MediaType playableMediaType(FileBlobEntity entity) {
        String contentType = entity.getContentType() == null ? "" : entity.getContentType().trim().toLowerCase(Locale.ROOT);
        if (contentType.startsWith("audio/")) {
            try {
                return MediaType.parseMediaType(contentType);
            } catch (IllegalArgumentException ignored) {
                // 上传端给出损坏 MIME 时继续按扩展名识别，不能把播放器变成 500。
            }
        }
        if (contentType.startsWith("video/")) {
            try {
                return MediaType.parseMediaType(contentType);
            } catch (IllegalArgumentException ignored) {
                // 与音频一致，损坏 MIME 继续按扩展名识别。
            }
        }
        String name = entity.getName() == null ? "" : entity.getName().toLowerCase(Locale.ROOT);
        if (name.endsWith(".mp3")) return MediaType.parseMediaType("audio/mpeg");
        if (name.endsWith(".m4a")) return MediaType.parseMediaType("audio/mp4");
        if (name.endsWith(".aac")) return MediaType.parseMediaType("audio/aac");
        if (name.endsWith(".wav")) return MediaType.parseMediaType("audio/wav");
        if (name.endsWith(".ogg") || name.endsWith(".oga") || name.endsWith(".opus")) {
            return MediaType.parseMediaType("audio/ogg");
        }
        if (name.endsWith(".flac")) return MediaType.parseMediaType("audio/flac");
        if (name.endsWith(".mp4") || name.endsWith(".m4v")) return MediaType.parseMediaType("video/mp4");
        if (name.endsWith(".mov")) return MediaType.parseMediaType("video/quicktime");
        if (name.endsWith(".webm")) return contentType.startsWith("video/")
                ? MediaType.parseMediaType("video/webm") : MediaType.parseMediaType("audio/webm");
        throw new BadRequestException("该文件不是可播放的音频或视频");
    }

    /** 兑换票据的请求体。 */
    public record TicketRequest(String challengeId, String answer) { }
}
