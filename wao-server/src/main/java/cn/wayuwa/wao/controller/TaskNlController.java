package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.TaskNlDtos.JobResult;
import cn.wayuwa.wao.dto.TaskNlDtos.ResolveRequest;
import cn.wayuwa.wao.dto.TaskNlDtos.SubmitRequest;
import cn.wayuwa.wao.service.TaskNlService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 待办自然语言 AI 异步解析与后台落库接口；身份严格取自当前会话。 */
@RestController
@RequestMapping("/api/task-nl")
public class TaskNlController {

    private final TaskNlService service;
    private final CurrentMember currentMember;

    public TaskNlController(TaskNlService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    @GetMapping("/jobs")
    public ApiResponse<List<JobResult>> list(HttpServletRequest http) {
        return ApiResponse.ok(service.listRecent(currentMember.id(http)));
    }

    @PostMapping("/jobs")
    public ApiResponse<JobResult> submit(@Valid @RequestBody SubmitRequest request, HttpServletRequest http) {
        return ApiResponse.ok(service.submit(currentMember.id(http), request));
    }

    @GetMapping("/jobs/{id}")
    public ApiResponse<JobResult> get(@PathVariable String id, HttpServletRequest http) {
        return ApiResponse.ok(service.get(currentMember.id(http), id));
    }

    @PostMapping("/jobs/{id}/resolve")
    public ApiResponse<JobResult> resolve(
            @PathVariable String id,
            @Valid @RequestBody ResolveRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(service.resolveConflict(currentMember.id(http), id, request.action()));
    }
}
