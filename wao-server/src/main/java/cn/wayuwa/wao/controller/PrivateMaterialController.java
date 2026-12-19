package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.service.DownloadTicketService;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.MaterialShareService;
import cn.wayuwa.wao.service.PrivateMaterialService;
import cn.wayuwa.wao.service.PrivateMaterialService.FileInfo;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api")
public class PrivateMaterialController {
    private final CurrentMember member;
    private final PrivateMaterialService files;
    private final MaterialShareService shares;
    private final DownloadTicketService tickets;

    public PrivateMaterialController(CurrentMember member, PrivateMaterialService files, MaterialShareService shares,
                                     DownloadTicketService tickets) {
        this.tickets=tickets;
        this.member=member;
        this.files=files;
        this.shares=shares;
    }

    private String me(HttpServletRequest request) {
        String id=member.id(request);
        if(id==null||id.isBlank()) throw new UnauthorizedException("请先登录");
        return id;
    }

    @GetMapping("/materials/files")
    public ApiResponse<List<FileInfo>> list(HttpServletRequest request) {
        return ApiResponse.ok(files.list(me(request)));
    }

    @PostMapping(value="/materials/files", consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public ApiResponse<FileInfo> add(@RequestParam MultipartFile file, HttpServletRequest request) {
        return ApiResponse.ok(files.upload(me(request),null,0,file));
    }

    @PostMapping(value="/materials/files/{id}/versions", consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public ApiResponse<FileInfo> replace(@PathVariable String id,@RequestParam long expected,
            @RequestParam MultipartFile file, HttpServletRequest request) {
        return ApiResponse.ok(files.upload(me(request),id,expected,file));
    }

    @GetMapping("/materials/files/{id}/versions")
    public ApiResponse<List<FileInfo>> history(@PathVariable String id,HttpServletRequest request) {
        return ApiResponse.ok(files.history(me(request),id));
    }

    @PostMapping("/materials/files/{id}/versions/{revision}/restore")
    public ApiResponse<FileInfo> restore(@PathVariable String id,@PathVariable long revision,
            @RequestParam long expected,HttpServletRequest request) {
        return ApiResponse.ok(files.restoreVersion(me(request),id,expected,revision));
    }

    @PutMapping("/materials/files/{id}/trash")
    public ApiResponse<Void> trash(@PathVariable String id,@RequestParam long expected,
            @RequestParam boolean trash,HttpServletRequest request) {
        files.trash(me(request),id,expected,trash);
        return ApiResponse.ok(null);
    }

    @GetMapping("/materials/files/{id}/versions/{revision}")
    public ResponseEntity<byte[]> file(@PathVariable String id,@PathVariable long revision,HttpServletRequest request) {
        return attachment(files.read(me(request),id,revision));
    }

    @GetMapping("/materials/files/{id}/versions/{revision}/stream")
    public ResponseEntity<byte[]> stream(@PathVariable String id, @PathVariable long revision,
            @RequestHeader(value = HttpHeaders.RANGE, required = false) String rangeHeader,
            HttpServletRequest request) {
        String owner = me(request);
        PrivateMaterialService.MediaMeta meta = files.readMeta(owner, id, revision);
        MediaType mediaType = HttpMediaHeaders.resolvePlayableMediaType(null, meta.name());
        if (mediaType == null) throw new BadRequestException("该文件不是可播放的音频或视频");
        if (rangeHeader == null || rangeHeader.isBlank()) {
            PrivateMaterialService.Bytes bytes = files.read(owner, id, revision);
            return streamResponse(meta.name(), mediaType, bytes.content(), null);
        }
        HttpMediaHeaders.ByteRange range;
        try {
            range = HttpMediaHeaders.parseByteRange(rangeHeader, meta.byteSize());
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    .header(HttpHeaders.CONTENT_RANGE, "bytes */" + meta.byteSize())
                    .header(HttpHeaders.ACCEPT_RANGES, "bytes")
                    .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                    .build();
        }
        byte[] part = files.readRange(owner, id, revision, range.start(), range.end());
        return streamResponse(meta.name(), mediaType, part, range);
    }

    @GetMapping("/materials/shares")
    public ApiResponse<List<MaterialShareService.Share>> listShares(@RequestParam(required=false) String fileId,HttpServletRequest request) {
        return ApiResponse.ok(shares.list(me(request),fileId));
    }

    @PostMapping("/materials/shares")
    public ApiResponse<Map<String,String>> create(@RequestBody MaterialShareService.Create input,HttpServletRequest request) {
        return ApiResponse.ok(Map.of("token",shares.create(me(request),input)));
    }

    @DeleteMapping("/materials/shares/{token:[a-f0-9]{64}}")
    public ApiResponse<Void> revoke(@PathVariable String token,HttpServletRequest request) {
        shares.revoke(me(request),token);
        return ApiResponse.ok(null);
    }

    @GetMapping("/share/materials/{token:[a-f0-9]{64}}")
    public ApiResponse<MaterialShareService.Bundle> open(@PathVariable String token) {
        return ApiResponse.ok(shares.open(token));
    }

    private static final String ENTRY="/share/materials/{token:[a-f0-9]{64}}/{position}/{revision}";

    @PostMapping(ENTRY+"/challenge")
    public ApiResponse<DownloadTicketService.ChallengeDto> challenge(@PathVariable String token,
            @PathVariable int position,@PathVariable long revision) {
        return ApiResponse.ok(tickets.issueChallenge(shares.ticketKey(token,position,revision)));
    }

    public record Answer(String challengeId,String answer) {}

    @PostMapping(ENTRY+"/ticket")
    public ApiResponse<Map<String,String>> ticket(@PathVariable String token,
            @PathVariable int position,@PathVariable long revision,@RequestBody Answer answer) {
        return ApiResponse.ok(Map.of("ticket",tickets.redeem(shares.ticketKey(token,position,revision),
            answer.challengeId(),answer.answer())));
    }

    @GetMapping(ENTRY)
    public ResponseEntity<byte[]> download(@PathVariable String token,@PathVariable int position,
            @PathVariable long revision,@RequestParam(required=false) String ticket) {
        if(!tickets.consume(shares.ticketKey(token,position,revision),ticket))
            throw new BadRequestException("票据已过期，请重新验证");
        return attachment(shares.download(token,position,revision));
    }

    private ResponseEntity<byte[]> streamResponse(String name, MediaType mediaType, byte[] body,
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
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline()
                        .filename(name, StandardCharsets.UTF_8).build().toString())
                .body(body);
    }

    private ResponseEntity<byte[]> attachment(PrivateMaterialService.Bytes bytes) {
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_OCTET_STREAM)
            .header(HttpHeaders.CACHE_CONTROL,"private, no-store")
            .header("X-Content-Type-Options","nosniff")
            .header("Content-Security-Policy","sandbox; default-src 'none'")
            .header(HttpHeaders.CONTENT_DISPOSITION,ContentDisposition.attachment()
                .filename(bytes.name(),StandardCharsets.UTF_8).build().toString())
            .body(bytes.content());
    }
}
