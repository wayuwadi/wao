package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.NotePolishVersionDto;
import cn.wayuwa.wao.dto.SaveNotePolishVersionRequest;
import cn.wayuwa.wao.service.NotePolishVersionService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 小记润色版读取和保存接口。 */
@RestController
@RequestMapping("/api/docs/notes/polish-versions")
public class NotePolishVersionController {
    private final NotePolishVersionService versions;
    private final CurrentMember member;

    public NotePolishVersionController(NotePolishVersionService versions, CurrentMember member) {
        this.versions = versions;
        this.member = member;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<NotePolishVersionDto>>> list(HttpServletRequest http) {
        String memberId = member.id(http);
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String ifNoneMatch = http.getHeader(HttpHeaders.IF_NONE_MATCH);
        String etag = versions.listEtag(memberId, false);
        if (etag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        List<NotePolishVersionDto> body = versions.list(memberId);
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().cacheControl(cacheControl);
        if (etag != null) ok.eTag(etag);
        return ok.body(ApiResponse.ok(body));
    }

    @GetMapping("/reading")
    public ResponseEntity<ApiResponse<List<NotePolishVersionService.ReadingVersion>>> reading(HttpServletRequest http) {
        String memberId = member.id(http);
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String ifNoneMatch = http.getHeader(HttpHeaders.IF_NONE_MATCH);
        String etag = versions.listEtag(memberId, true);
        if (etag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        List<NotePolishVersionService.ReadingVersion> body = versions.reading(memberId);
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().cacheControl(cacheControl);
        if (etag != null) ok.eTag(etag);
        return ok.body(ApiResponse.ok(body));
    }

    @PutMapping("/{docId}")
    public ApiResponse<NotePolishVersionDto> save(@PathVariable String docId,
            @Valid @RequestBody SaveNotePolishVersionRequest request, HttpServletRequest http) {
        return ApiResponse.ok(versions.save(member.id(http), docId, request));
    }
}
