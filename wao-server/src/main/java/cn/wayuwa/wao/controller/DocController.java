package cn.wayuwa.wao.controller;

import java.time.LocalDateTime;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.CreateDocRequest;
import cn.wayuwa.wao.dto.CreateNoteRequest;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.DocPresenceDto;
import cn.wayuwa.wao.dto.DocPresenceRequest;
import cn.wayuwa.wao.dto.MoveDocRequest;
import cn.wayuwa.wao.dto.MoveDocResponse;
import cn.wayuwa.wao.dto.PatchDocRequest;
import cn.wayuwa.wao.service.DocPresenceService;
import cn.wayuwa.wao.service.KnowledgeService;
import cn.wayuwa.wao.service.NoteAiWorkflowService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 文档接口。新建文档必须指定所属知识库与文件夹，创建即完成与知识库的关联；
 * 小记（{@code POST /api/docs/notes} 或幂等的 {@code PUT /api/docs/notes/{id}}）例外，
 * 它一律落到小记知识库。
 */
@RestController
@RequestMapping("/api/docs")
public class DocController {
    private static final Logger log = LoggerFactory.getLogger(DocController.class);

    private final KnowledgeService knowledge;
    private final NoteAiWorkflowService noteAi;
    private final DocPresenceService presence;
    private final CurrentMember currentMember;

    public DocController(KnowledgeService knowledge, DocPresenceService presence, CurrentMember currentMember,
            NoteAiWorkflowService noteAi) {
        this.knowledge = knowledge;
        this.presence = presence;
        this.currentMember = currentMember;
        this.noteAi = noteAi;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<DocDto>>> list(HttpServletRequest http) {
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String ifNoneMatch = http == null ? null : http.getHeader(HttpHeaders.IF_NONE_MATCH);
        String etag = knowledge.docsListEtag();
        if (etag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        List<DocDto> docs = knowledge.listDocs();
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().cacheControl(cacheControl);
        if (etag != null) ok.eTag(etag);
        return ok.body(ApiResponse.ok(docs));
    }

    /** 目录不预取普通文档正文；小记默认保留全文，也支持可选 noteBodyMode 与 updatedAfter 增量裁剪。 */
    @GetMapping("/catalog")
    public ResponseEntity<ApiResponse<List<DocDto>>> catalog(
            @RequestParam(required = false) String noteBodyMode,
            @RequestParam(required = false) String updatedAfter,
            HttpServletRequest http) {
        String mode = KnowledgeService.normalizeNoteBodyMode(noteBodyMode);
        LocalDateTime updatedAfterTime = HttpMediaHeaders.parseIsoLocalDateTime(updatedAfter, "updatedAfter");
        String updatedAfterKey = updatedAfter == null ? "" : updatedAfter.trim();
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String ifNoneMatch = http == null ? null : http.getHeader(HttpHeaders.IF_NONE_MATCH);
        String etag = knowledge.docCatalogEtag(mode, updatedAfterTime, updatedAfterKey);
        if (etag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        List<DocDto> docs = "full".equals(mode) && updatedAfterTime == null
                ? knowledge.listDocCatalog()
                : knowledge.listDocCatalog(mode, updatedAfterTime);
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().cacheControl(cacheControl);
        if (etag != null) ok.eTag(etag);
        return ok.body(ApiResponse.ok(docs));
    }

    /** 列出一个知识库中长期保留、但已退出日常文档树的归档文档。 */
    @GetMapping("/archived")
    public ApiResponse<List<DocDto>> archived(@RequestParam String kbId,
            @RequestParam(defaultValue = "false") boolean catalog) {
        return ApiResponse.ok(catalog ? knowledge.listArchivedDocCatalog(kbId) : knowledge.listArchivedDocs(kbId));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<DocDto>> get(@PathVariable String id, HttpServletRequest http) {
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String ifNoneMatch = http == null ? null : http.getHeader(HttpHeaders.IF_NONE_MATCH);
        String etag = knowledge.docEtag(id);
        if (etag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        DocDto doc = knowledge.getDoc(id);
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().cacheControl(cacheControl);
        if (etag != null) ok.eTag(etag);
        return ok.body(ApiResponse.ok(doc));
    }

    @PostMapping
    public ApiResponse<DocDto> create(@Valid @RequestBody CreateDocRequest request, HttpServletRequest http) {
        return ApiResponse.ok(knowledge.createDoc(request, currentMember.id(http)));
    }

    /** 新建一条小记：不需要选知识库，直接落到小记知识库。 */
    @PostMapping("/notes")
    public ApiResponse<DocDto> createNote(@RequestBody CreateNoteRequest request, HttpServletRequest http) {
        String memberId = currentMember.id(http);
        DocDto saved = knowledge.createNote(request, memberId);
        scheduleNoteAi(memberId, saved, request);
        return ApiResponse.ok(saved);
    }

    /**
     * 幂等新建小记：相同请求重放返回当前记录；不同创建请求不能更新已占用的 id。
     */
    @PutMapping("/notes/{id}")
    public ApiResponse<DocDto> putNote(@PathVariable String id, @RequestBody CreateNoteRequest request,
            HttpServletRequest http) {
        String memberId = currentMember.id(http);
        DocDto saved = knowledge.createNote(id, request, memberId);
        scheduleNoteAi(memberId, saved, request);
        return ApiResponse.ok(saved);
    }

    private void scheduleNoteAi(String memberId, DocDto saved, CreateNoteRequest request) {
        try { noteAi.beginIfRequested(memberId, saved, request); }
        catch (RuntimeException ex) {
            // 正文已经保存成功；AI 调度异常不能让幂等重试误报正文保存失败。
            log.warn("小记已保存但自动整理未能入队：{}", saved.id(), ex);
        }
    }

    @PatchMapping("/{id}")
    public ApiResponse<DocDto> patch(@PathVariable String id, @RequestBody PatchDocRequest request,
            HttpServletRequest http) {
        DocDto saved = knowledge.updateDoc(id, request);
        try { noteAi.refreshAfterSave(currentMember.id(http), saved.id()); }
        catch (RuntimeException ex) { log.warn("小记已保存但最新正文整理未能入队：{}", saved.id(), ex); }
        return ApiResponse.ok(saved);
    }

    /** 将文档（及其全部后代子文档）在同知识库或跨知识库移动到指定目录位置。 */
    @PostMapping("/{id}/move")
    public ApiResponse<MoveDocResponse> move(@PathVariable String id, @RequestBody MoveDocRequest request) {
        return ApiResponse.ok(knowledge.moveDoc(id, request));
    }

    /** 把一次性文档移出日常文档树并长期保留。 */
    @PostMapping("/{id}/archive")
    public ApiResponse<DocDto> archive(@PathVariable String id, HttpServletRequest http) {
        return ApiResponse.ok(knowledge.archiveDoc(id, currentMember.id(http)));
    }

    /** 取消归档，把文档放回原文件夹。 */
    @DeleteMapping("/{id}/archive")
    public ApiResponse<DocDto> unarchive(@PathVariable String id) {
        return ApiResponse.ok(knowledge.unarchiveDoc(id));
    }

    /** 删除文档 —— 移入回收站，7 天内可恢复。 */
    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest http) {
        knowledge.deleteDoc(id, currentMember.id(http));
        return ApiResponse.ok(null);
    }

    /** 协同在场心跳：上报光标位置，取回同刻的协作者与（版本落后时的）最新正文。 */
    @PostMapping("/{id}/presence")
    public ApiResponse<DocPresenceDto> presence(@PathVariable String id, @RequestBody DocPresenceRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(presence.heartbeat(id, currentMember.id(http), request, LocalDateTime.now()));
    }

    /** 离开文档，让协作者那边的头像立刻消失。 */
    @DeleteMapping("/{id}/presence")
    public ApiResponse<Void> leave(@PathVariable String id, HttpServletRequest http) {
        presence.leave(id, currentMember.id(http));
        return ApiResponse.ok(null);
    }
}
