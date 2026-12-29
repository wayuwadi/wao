package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.WeReadDtos.SaveWeReadBindingRequest;
import cn.wayuwa.wao.dto.WeReadDtos.ShareWeReadQuoteRequest;
import cn.wayuwa.wao.dto.WeReadDtos.ShareWeReadQuoteResponse;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBindingDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookNotesDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadImportFileRequest;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadImportFileResponse;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadOverviewDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadPeerReadingDto;
import cn.wayuwa.wao.service.WeReadService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 微信读书官方 Skill（weread-v1）全部 8 个成员隔离端点。 */
@RestController
@RequestMapping("/api/weread")
public class WeReadController {

    private final WeReadService service;
    private final CurrentMember currentMember;

    public WeReadController(WeReadService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @GetMapping("/binding")
    public ApiResponse<WeReadBindingDto> getBinding(HttpServletRequest http) {
        return ApiResponse.ok(service.getBinding(requireMember(http)));
    }

    @PutMapping("/binding")
    public ApiResponse<WeReadBindingDto> saveBinding(
            @RequestBody SaveWeReadBindingRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.saveBinding(requireMember(http), request));
    }

    @DeleteMapping("/binding")
    public ApiResponse<Void> deleteBinding(HttpServletRequest http) {
        service.deleteBinding(requireMember(http));
        return ApiResponse.ok(null);
    }

    @GetMapping("/overview")
    public ApiResponse<WeReadOverviewDto> getOverview(
            @RequestParam(defaultValue = "false") boolean refresh,
            HttpServletRequest http) {
        return ApiResponse.ok(service.getOverview(requireMember(http), refresh));
    }

    @GetMapping("/books/{bookId}/notes")
    public ApiResponse<WeReadBookNotesDto> getBookNotes(
            @PathVariable String bookId,
            @RequestParam(defaultValue = "false") boolean refresh,
            HttpServletRequest http) {
        return ApiResponse.ok(service.getBookNotes(requireMember(http), bookId, refresh));
    }

    @PostMapping("/import-file")
    public ApiResponse<WeReadImportFileResponse> importFile(
            @RequestBody WeReadImportFileRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.importFile(requireMember(http), request));
    }

    @GetMapping("/peer/{memberId}/reading")
    public ApiResponse<WeReadPeerReadingDto> getPeerReading(
            @PathVariable String memberId, HttpServletRequest http) {
        return ApiResponse.ok(service.getPeerReading(requireMember(http), memberId));
    }

    @PostMapping("/share-quote")
    public ApiResponse<ShareWeReadQuoteResponse> shareQuote(
            @RequestBody ShareWeReadQuoteRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.shareQuote(requireMember(http), request));
    }

    private String requireMember(HttpServletRequest http) {
        String memberId = currentMember.id(http);
        if (memberId == null || memberId.isBlank()) {
            throw new UnauthorizedException("请先登录后访问微信读书功能");
        }
        return memberId;
    }
}
