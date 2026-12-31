package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.AgendaFeedService;
import cn.wayuwa.wao.service.AgendaFeedService.CreateFeedRequest;
import cn.wayuwa.wao.service.AgendaFeedService.FeedSnapshot;
import cn.wayuwa.wao.service.AgendaFeedService.Input;
import cn.wayuwa.wao.service.AgendaFeedService.Provider;
import cn.wayuwa.wao.service.AgendaFeedService.SnapshotUploadRequest;
import cn.wayuwa.wao.service.AgendaFeedService.UpdateFeedRequest;
import cn.wayuwa.wao.service.AgendaService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/calendar/agenda")
public class AgendaController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final CurrentMember current;
    private final AgendaService service;
    private final AgendaFeedService feeds;
    @Autowired(required = false)
    private ObjectMapper json;

    public AgendaController(CurrentMember current, AgendaService service, AgendaFeedService feeds) {
        this.current = current;
        this.service = service;
        this.feeds = feeds;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<AgendaService.Instance>>> list(@RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest request) {
        String memberId = current.id(request);
        List<AgendaService.Instance> payload = service.list(memberId, from, to);
        return conditionalRead(request, "agenda-list:" + actorScope(request, memberId) + ":" + from + ":" + to, payload);
    }

    @PutMapping("/{id}")
    public ApiResponse<AgendaService.Receipt> change(@PathVariable String id,
            @RequestBody AgendaService.Change body, HttpServletRequest request) {
        return ApiResponse.ok(service.change(current.id(request), id, body));
    }

    // ---- 多来源外部日程接口 ----

    @GetMapping("/feeds")
    public ResponseEntity<ApiResponse<List<FeedSnapshot>>> listFeeds(@RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest request) {
        String memberId = current.id(request);
        List<FeedSnapshot> payload = feeds.listFeeds(memberId, from, to);
        return conditionalRead(request, "agenda-feeds:" + actorScope(request, memberId) + ":" + from + ":" + to, payload);
    }

    @PostMapping("/feeds")
    public ApiResponse<FeedSnapshot> createFeed(
            @RequestParam(required = false) LocalDate from,
            @RequestParam(required = false) LocalDate to,
            @RequestBody CreateFeedRequest body,
            HttpServletRequest request) {
        return ApiResponse.ok(feeds.createFeed(current.id(request), body, from, to));
    }

    @PutMapping("/feeds/{id}/snapshot")
    public ApiResponse<FeedSnapshot> uploadSnapshot(
            @PathVariable String id,
            @RequestParam(required = false) LocalDate from,
            @RequestParam(required = false) LocalDate to,
            @RequestBody SnapshotUploadRequest body,
            HttpServletRequest request) {
        return ApiResponse.ok(feeds.saveSnapshot(current.id(request), id, body, from, to));
    }

    // ---- 统一处理多来源 /feeds/{id} 与向下兼容旧版 /feeds/{provider} ----

    @GetMapping("/feeds/{provider}")
    public ResponseEntity<ApiResponse<AgendaFeedService.Snapshot>> feed(@PathVariable Provider provider,
            @RequestParam LocalDate from, @RequestParam LocalDate to, HttpServletRequest request) {
        String memberId = current.id(request);
        AgendaFeedService.Snapshot payload = feeds.read(memberId, provider, from, to);
        return conditionalRead(
                request,
                "agenda-feed:" + actorScope(request, memberId) + ":" + provider + ":" + from + ":" + to,
                payload);
    }

    @PutMapping("/feeds/{id}")
    public ApiResponse<?> updateOrLegacySave(
            @PathVariable String id,
            @RequestParam(required = false) LocalDate from,
            @RequestParam(required = false) LocalDate to,
            @RequestBody UpdateFeedRequest body,
            HttpServletRequest request) {
        Provider legacy = Provider.tryLegacy(id);
        if (legacy != null) {
            return ApiResponse.ok(feeds.save(
                    current.id(request), legacy, new Input(body.revision(), body.source()), from, to));
        }
        return ApiResponse.ok(feeds.updateFeed(current.id(request), id, body, from, to));
    }

    @DeleteMapping("/feeds/{id}")
    public ApiResponse<Void> removeOrDelete(
            @PathVariable String id,
            @RequestParam(required = false) String revision,
            HttpServletRequest request) {
        Provider legacy = Provider.tryLegacy(id);
        if (legacy != null) {
            feeds.remove(current.id(request), legacy, revision);
        } else {
            feeds.deleteFeed(current.id(request), id, revision);
        }
        return ApiResponse.ok(null);
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : current.accountId(request);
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
