package cn.wayuwa.wao.controller;

import java.time.LocalDateTime;
import java.util.List;

import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.dto.CommentDto;
import cn.wayuwa.wao.dto.CreateCommentRequest;
import cn.wayuwa.wao.dto.CreateTaskRequest;
import cn.wayuwa.wao.dto.PatchTaskRequest;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.TaskSourceMessageDto;
import cn.wayuwa.wao.service.ConversationConversionService;
import cn.wayuwa.wao.service.TaskService;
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
import jakarta.servlet.http.HttpServletRequest;

/** 任务接口。 */
@RestController
@RequestMapping("/api/tasks")
public class TaskController {

    private final TaskService taskService;
    private final CurrentMember currentMember;
    private final ConversationConversionService conversionService;

    public TaskController(
            TaskService taskService,
            CurrentMember currentMember,
            ConversationConversionService conversionService) {
        this.taskService = taskService;
        this.currentMember = currentMember;
        this.conversionService = conversionService;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<TaskDto>>> list(
            @RequestParam(required = false) String updatedAfter,
            @RequestParam(defaultValue = "true") boolean includeCompleted,
            HttpServletRequest http) {
        String memberId = currentMember.idOr(http, "wg");
        LocalDateTime updatedAfterTime = HttpMediaHeaders.parseIsoLocalDateTime(updatedAfter, "updatedAfter");
        String updatedAfterKey = updatedAfter == null ? "" : updatedAfter.trim();
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String ifNoneMatch = http.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (ifNoneMatch != null && !ifNoneMatch.isBlank()) {
            String preEtag = taskService.listEtag(memberId, includeCompleted, updatedAfterTime, updatedAfterKey);
            if (preEtag != null && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, preEtag)) {
                return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                        .cacheControl(cacheControl)
                        .eTag(preEtag)
                        .build();
            }
        }
        List<TaskDto> tasks = includeCompleted && updatedAfterTime == null
                ? taskService.list(memberId)
                : taskService.list(memberId, includeCompleted, updatedAfterTime);
        String etag = taskService.listEtag(memberId, includeCompleted, updatedAfterTime, updatedAfterKey);
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().cacheControl(cacheControl);
        if (etag != null) ok.eTag(etag);
        return ok.body(ApiResponse.ok(tasks));
    }

    @GetMapping("/{id}")
    public ApiResponse<TaskDto> get(@PathVariable String id, HttpServletRequest http) {
        return ApiResponse.ok(taskService.get(id, currentMember.idOr(http, "wg")));
    }

    /** 反查该待办/任务的来源聊天消息元数据；无关联记录返回 null，无权或原消息已撤回返回不可跳转态且不泄密。 */
    @GetMapping("/{id}/source-message")
    public ApiResponse<TaskSourceMessageDto> sourceMessage(@PathVariable String id, HttpServletRequest http) {
        String viewer = currentMember.idOr(http, "wg");
        taskService.get(id, viewer);
        return ApiResponse.ok(conversionService.findTaskSourceMessage(viewer, id));
    }

    @PostMapping
    public ApiResponse<TaskDto> create(@Valid @RequestBody CreateTaskRequest request, HttpServletRequest http) {
        return ApiResponse.ok(taskService.create(request, currentMember.id(http)));
    }

    @PatchMapping("/{id}")
    public ApiResponse<TaskDto> patch(@PathVariable String id, @RequestBody PatchTaskRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(taskService.patch(id, request, currentMember.id(http)));
    }

    @PutMapping("/{id}")
    public ApiResponse<TaskDto> replace(@PathVariable String id, @RequestBody TaskDto request,
            HttpServletRequest http) {
        return ApiResponse.ok(taskService.replace(id, request, currentMember.id(http)));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@PathVariable String id, HttpServletRequest http) {
        taskService.delete(id, currentMember.idOr(http, "wg"));
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/comments")
    public ApiResponse<CommentDto> addComment(@PathVariable String id, @Valid @RequestBody CreateCommentRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(taskService.addComment(id, currentMember.idOr(http, "unknown"), request.text()));
    }

    @org.springframework.beans.factory.annotation.Autowired
    private cn.wayuwa.wao.service.TaskCommentImageService commentImages;

    @PostMapping(value = "/{id}/comments/images", consumes = org.springframework.http.MediaType.MULTIPART_FORM_DATA_VALUE)
    public ApiResponse<cn.wayuwa.wao.dto.ImageItemDto> uploadCommentImage(@PathVariable String id,
            @org.springframework.web.bind.annotation.RequestParam("file") org.springframework.web.multipart.MultipartFile file,
            HttpServletRequest http) {
        return ApiResponse.ok(commentImages.upload(id, currentMember.id(http), file));
    }

    /** 由当前成员明确要求把任务发到通知群；自动成功通知策略不影响这个人工动作。 */
    @PostMapping("/{id}/notifications")
    public ApiResponse<Boolean> notifyManually(@PathVariable String id, HttpServletRequest http) {
        return ApiResponse.ok(taskService.notifyManually(id, currentMember.id(http)));
    }

    /** 改自己的评论；改别人的会被拒。 */
    @PatchMapping("/{id}/comments/{commentId}")
    public ApiResponse<CommentDto> updateComment(@PathVariable String id, @PathVariable String commentId,
            @Valid @RequestBody CreateCommentRequest request, HttpServletRequest http) {
        return ApiResponse.ok(taskService.updateComment(id, commentId, currentMember.idOr(http, "unknown"), request.text()));
    }

    /** 删自己的评论；删别人的会被拒。 */
    @DeleteMapping("/{id}/comments/{commentId}")
    public ApiResponse<Void> deleteComment(@PathVariable String id, @PathVariable String commentId,
            HttpServletRequest http) {
        taskService.deleteComment(id, commentId, currentMember.idOr(http, "unknown"));
        return ApiResponse.ok(null);
    }
}
