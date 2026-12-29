package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.AnalyzeVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.AnalyzeVoiceRecordingResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ArchiveVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ArchiveVoiceRecordingResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ConvertVoiceActionTodoRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.ConvertVoiceActionTodoResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.CreateVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.PatchVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingDetailDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingFolderDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingFolderRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingFoldersResponse;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingSummaryDto;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingSyncRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.VoiceRecordingSyncResponse;
import cn.wayuwa.wao.service.VoiceRecordingService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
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

/** 个人私密 AI 录音纪要与轻量文件夹接口（全部按登录成员 owner_member_id 强隔离）。 */
@RestController
@RequestMapping("/api/voice-recordings")
public class VoiceRecordingController {

    private final VoiceRecordingService service;
    private final CurrentMember currentMember;

    public VoiceRecordingController(VoiceRecordingService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @PutMapping("/sync")
    public ApiResponse<VoiceRecordingSyncResponse> sync(
            @RequestBody VoiceRecordingSyncRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.sync(requireMember(http), request));
    }

    @GetMapping("/folders")
    public ApiResponse<VoiceRecordingFoldersResponse> listFolders(HttpServletRequest http) {
        return ApiResponse.ok(service.listFolders(requireMember(http)));
    }

    @PostMapping("/folders")
    public ApiResponse<VoiceRecordingFolderDto> createFolder(
            @RequestBody VoiceRecordingFolderRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.createFolder(requireMember(http), request));
    }

    @PutMapping("/folders/{id}")
    public ApiResponse<VoiceRecordingFolderDto> updateFolder(
            @PathVariable String id,
            @RequestBody VoiceRecordingFolderRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.updateFolder(requireMember(http), id, request));
    }

    @DeleteMapping("/folders/{id}")
    public ApiResponse<Void> deleteFolder(@PathVariable String id, HttpServletRequest http) {
        service.deleteFolder(requireMember(http), id);
        return ApiResponse.ok(null);
    }

    @GetMapping
    public ApiResponse<List<VoiceRecordingSummaryDto>> list(
            @RequestParam(required = false) String folderId,
            @RequestParam(required = false) String keyword,
            HttpServletRequest http) {
        return ApiResponse.ok(service.listRecordings(requireMember(http), folderId, keyword));
    }

    @PostMapping
    public ApiResponse<VoiceRecordingDetailDto> create(
            @RequestBody CreateVoiceRecordingRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.createRecording(requireMember(http), request));
    }

    @GetMapping("/{id}")
    public ApiResponse<VoiceRecordingDetailDto> get(@PathVariable String id, HttpServletRequest http) {
        return ApiResponse.ok(service.getRecording(requireMember(http), id));
    }

    @PatchMapping("/{id}")
    public ApiResponse<VoiceRecordingDetailDto> patch(
            @PathVariable String id,
            @RequestBody PatchVoiceRecordingRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.patchRecording(requireMember(http), id, request));
    }

    @PutMapping("/{id}")
    public ApiResponse<VoiceRecordingDetailDto> put(
            @PathVariable String id,
            @RequestBody PatchVoiceRecordingRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.patchRecording(requireMember(http), id, request));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest http) {
        service.deleteRecording(requireMember(http), id);
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/analyze")
    public ApiResponse<AnalyzeVoiceRecordingResponse> analyze(
            @PathVariable String id,
            @RequestBody(required = false) AnalyzeVoiceRecordingRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.analyze(requireMember(http), id, request));
    }

    @PostMapping("/{id}/actions/{actionId}/todo")
    public ApiResponse<ConvertVoiceActionTodoResponse> convertActionToTodo(
            @PathVariable String id,
            @PathVariable String actionId,
            @RequestBody(required = false) ConvertVoiceActionTodoRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.convertActionToTodo(requireMember(http), id, actionId, request));
    }

    @PostMapping("/{id}/archive")
    public ApiResponse<ArchiveVoiceRecordingResponse> archive(
            @PathVariable String id,
            @RequestBody ArchiveVoiceRecordingRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.archiveToKnowledgeBase(requireMember(http), id, request));
    }

    private String requireMember(HttpServletRequest http) {
        String memberId = currentMember.id(http);
        if (memberId == null || memberId.isBlank()) {
            throw new UnauthorizedException("请先登录后访问录音纪要");
        }
        return memberId;
    }
}
