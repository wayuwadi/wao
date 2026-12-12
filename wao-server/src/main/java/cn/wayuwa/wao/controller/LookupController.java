package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.LookupService;
import cn.wayuwa.wao.service.WordbookService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
public class LookupController {
    private final CurrentMember current;
    private final LookupService lookup;
    private final WordbookService book;

    public LookupController(CurrentMember current, LookupService lookup, WordbookService book) {
        this.current = current;
        this.lookup = lookup;
        this.book = book;
    }

    private String owner(HttpServletRequest request) {
        String id = current.accountId(request);
        if (id == null || id.isBlank() || current.id(request) == null)
            throw new UnauthorizedException("请登录后查词");
        return id;
    }

    @PostMapping("/lookup")
    public ApiResponse<LookupService.Result> query(HttpServletRequest request,
            @Valid @RequestBody LookupService.Query body) {
        return ApiResponse.ok(lookup.lookup(owner(request), body));
    }

    @PostMapping("/lookup/{requestId}/retry")
    public ApiResponse<LookupService.Result> retry(HttpServletRequest request, @PathVariable UUID requestId) {
        return ApiResponse.ok(lookup.retry(owner(request), requestId));
    }

    public record Bookmark(@NotNull UUID requestId, @NotBlank @Size(max=4000) String text,
            @NotBlank @Size(max=16000) String answer) {}

    @PostMapping("/lookup/bookmark")
    public ApiResponse<WordbookService.Word> bookmark(HttpServletRequest request,
            @Valid @RequestBody Bookmark body) {
        return ApiResponse.ok(book.record(owner(request), body.requestId(), body.text().strip(), body.answer().strip()));
    }

    public record Filter(String search, boolean frequent, Boolean mastered, int page) {}
    public record Change(@NotNull Boolean mastered, long revision) {}

    @PostMapping("/wordbook/search")
    public ApiResponse<List<WordbookService.Word>> list(HttpServletRequest request, @RequestBody Filter body) {
        return ApiResponse.ok(book.list(owner(request), body.search() == null ? "" : body.search().strip(),
                body.frequent(), body.mastered(), body.page()));
    }

    @PatchMapping("/wordbook/{id}")
    public ApiResponse<Boolean> change(HttpServletRequest request, @PathVariable UUID id,
            @Valid @RequestBody Change body) {
        book.change(owner(request), id, body.revision(), body.mastered());
        return ApiResponse.ok(true);
    }

    @DeleteMapping("/wordbook/{id}")
    public ApiResponse<Boolean> delete(HttpServletRequest request, @PathVariable UUID id, @RequestParam long revision) {
        book.change(owner(request), id, revision, null);
        return ApiResponse.ok(true);
    }
}
