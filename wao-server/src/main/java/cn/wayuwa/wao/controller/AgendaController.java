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
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDate;
import java.util.List;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/calendar/agenda")
public class AgendaController {
    private final CurrentMember current;
    private final AgendaService service;
    private final AgendaFeedService feeds;

    public AgendaController(CurrentMember current, AgendaService service, AgendaFeedService feeds) {
        this.current = current;
        this.service = service;
        this.feeds = feeds;
    }

    @GetMapping
    public ApiResponse<List<AgendaService.Instance>> list(@RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest request) {
        return ApiResponse.ok(service.list(current.id(request), from, to));
    }

    @PutMapping("/{id}")
    public ApiResponse<AgendaService.Receipt> change(@PathVariable String id,
            @RequestBody AgendaService.Change body, HttpServletRequest request) {
        return ApiResponse.ok(service.change(current.id(request), id, body));
    }

    // ---- 多来源外部日程接口 ----

    @GetMapping("/feeds")
    public ApiResponse<List<FeedSnapshot>> listFeeds(@RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest request) {
        return ApiResponse.ok(feeds.listFeeds(current.id(request), from, to));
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
    public ApiResponse<AgendaFeedService.Snapshot> feed(@PathVariable Provider provider, @RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest request) {
        return ApiResponse.ok(feeds.read(current.id(request), provider, from, to));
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
}
