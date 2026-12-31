package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.SaveTaskExternalOutboundConfigRequest;
import cn.wayuwa.wao.dto.TaskExternalOutboundConfigDto;
import cn.wayuwa.wao.dto.TestTaskExternalOutboundResultDto;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.service.ProjectService;
import cn.wayuwa.wao.service.TaskExternalOutboundConfigService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Set;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 项目级外部任务同步出站 Webhook 配置接口（仅限已登录管理员且具备目标项目访问权）。
 *
 * <p>所有响应带 {@code Cache-Control: no-store}，且永不返回明文 Webhook URL 或 Bearer 密钥。
 */
@RestController
@RequestMapping("/api/projects/{projectId}/external-sync/outbound")
public class TaskExternalOutboundConfigController {

    private static final Set<String> ADMIN_ROLES = Set.of("管理员", "超级管理员");

    private final CurrentMember currentMember;
    private final MemberMapper memberMapper;
    private final ProjectService projectService;
    private final TaskExternalOutboundConfigService configService;

    public TaskExternalOutboundConfigController(
            CurrentMember currentMember,
            MemberMapper memberMapper,
            ProjectService projectService,
            TaskExternalOutboundConfigService configService) {
        this.currentMember = currentMember;
        this.memberMapper = memberMapper;
        this.projectService = projectService;
        this.configService = configService;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<TaskExternalOutboundConfigDto>> get(
            @PathVariable String projectId,
            @RequestParam(required = false) String sourceType,
            HttpServletRequest request) {
        requireAdminProjectAccess(projectId, request);
        return noStore(ApiResponse.ok(configService.get(projectId, sourceType)));
    }

    @PutMapping
    public ResponseEntity<ApiResponse<TaskExternalOutboundConfigDto>> save(
            @PathVariable String projectId,
            @RequestBody SaveTaskExternalOutboundConfigRequest body,
            HttpServletRequest request) {
        requireAdminProjectAccess(projectId, request);
        return noStore(ApiResponse.ok(configService.save(projectId, body)));
    }

    @DeleteMapping
    public ResponseEntity<ApiResponse<Void>> delete(
            @PathVariable String projectId,
            @RequestParam(required = false) String sourceType,
            HttpServletRequest request) {
        requireAdminProjectAccess(projectId, request);
        configService.delete(projectId, sourceType);
        return noStore(ApiResponse.ok(null));
    }

    @PostMapping("/test")
    public ResponseEntity<ApiResponse<TestTaskExternalOutboundResultDto>> test(
            @PathVariable String projectId,
            @RequestParam(required = false) String sourceType,
            HttpServletRequest request) {
        requireAdminProjectAccess(projectId, request);
        return noStore(ApiResponse.ok(configService.sendTest(projectId, sourceType)));
    }

    private void requireAdminProjectAccess(String projectId, HttpServletRequest request) {
        String memberId = currentMember.id(request);
        if (memberId == null || memberId.isBlank()) {
            throw new UnauthorizedException("请先登录");
        }
        var member = memberMapper.selectById(memberId);
        if (member == null || !ADMIN_ROLES.contains(member.getRole())) {
            throw new ForbiddenException("admin_required", "只有管理员可以管理项目外部同步出站配置");
        }
        projectService.requireAccess(projectId, memberId);
    }

    private static <T> ResponseEntity<ApiResponse<T>> noStore(ApiResponse<T> body) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(body);
    }
}
