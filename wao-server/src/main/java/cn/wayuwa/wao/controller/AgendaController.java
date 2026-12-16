package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.AgendaFeedService;
import cn.wayuwa.wao.service.AgendaFeedService.Provider;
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

    @GetMapping("/feeds/{provider}")
    public ApiResponse<AgendaFeedService.Snapshot> feed(@PathVariable Provider provider, @RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest request) {
        return ApiResponse.ok(feeds.read(current.id(request), provider, from, to));
    }

    @PutMapping("/feeds/{provider}")
    public ApiResponse<AgendaFeedService.Snapshot> save(@PathVariable Provider provider, @RequestParam LocalDate from,
            @RequestParam LocalDate to, @RequestBody AgendaFeedService.Input body, HttpServletRequest request) {
        return ApiResponse.ok(feeds.save(current.id(request), provider, body, from, to));
    }

    @DeleteMapping("/feeds/{provider}")
    public ApiResponse<Void> remove(@PathVariable Provider provider, @RequestParam String revision,
                                   HttpServletRequest request) {
        feeds.remove(current.id(request), provider, revision);
        return ApiResponse.ok(null);
    }
}
