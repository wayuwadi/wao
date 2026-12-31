package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.service.TaskChangeStream;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.core.MethodParameter;
import org.springframework.http.MediaType;
import org.springframework.http.converter.HttpMessageConverter;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.servlet.mvc.method.annotation.ResponseBodyAdvice;

/** Runs after the transactional service has returned, never publishes failed writes. */
@RestControllerAdvice
public class TaskChangeAdvice implements ResponseBodyAdvice<Object> {
    public static final String CLIENT_ID_HEADER = "X-WAO-Client-Id";
    private static final Pattern EXCLUDED_PATH = Pattern.compile(
            "^/api/tasks/[A-Za-z0-9_-]{1,64}/notifications$");
    private static final Pattern SINGLE_TASK_PATH = Pattern.compile(
            "^/api/tasks/([A-Za-z0-9_-]{1,64})(?:/(?:comments(?:/[^/]+|/images)?|(?:schedule-)?operations/[^/]+|subs/(?:[^/]+/(?:status|move|promote)|order)|parent))?$");

    private final java.util.function.Supplier<CurrentMember> member;
    private final java.util.function.Supplier<TaskChangeStream> stream;
    @org.springframework.beans.factory.annotation.Autowired
    public TaskChangeAdvice(org.springframework.beans.factory.ObjectProvider<CurrentMember> member,
            org.springframework.beans.factory.ObjectProvider<TaskChangeStream> stream) {
        this.member = member::getIfAvailable; this.stream = stream::getIfAvailable;
    }
    TaskChangeAdvice(CurrentMember member, TaskChangeStream stream) { this.member = () -> member; this.stream = () -> stream; }
    public boolean supports(MethodParameter type, Class<? extends HttpMessageConverter<?>> converter) { return true; }
    public Object beforeBodyWrite(Object body, MethodParameter type, MediaType media,
            Class<? extends HttpMessageConverter<?>> converter, ServerHttpRequest request, ServerHttpResponse response) {
        String path = request.getURI().getPath();
        if (body instanceof ApiResponse<?> result && result.code() == 0
                && request instanceof ServletServerHttpRequest servlet
                && !READ_METHODS.contains(request.getMethod().name())
                && !EXCLUDED_PATH.matcher(path).matches()
                && path.matches("/api/(tasks|task-labels|task-hierarchy|projects|todo)(/.*)?")) {
            if (stream.get() != null && member.get() != null) {
                HttpServletRequest servletRequest = servlet.getServletRequest();
                String memberId = member.get().id(servletRequest);
                String clientId = servletRequest.getHeader(CLIENT_ID_HEADER);
                publish(servletRequest, memberId, clientId, request.getMethod().name(), path, result.data());
            }
        }
        return body;
    }

    private void publish(HttpServletRequest servletRequest, String memberId, String clientId,
            String method, String path, Object data) {
        if (memberId == null || memberId.isBlank()) return;
        if ("/api/tasks".equals(path) && "POST".equals(method) && data instanceof TaskDto dto && dto.id() != null) {
            stream.get().changed(memberId, dto.id(), "upsert", clientId, servletRequest);
            return;
        }
        Matcher matcher = SINGLE_TASK_PATH.matcher(path);
        if (matcher.matches()) {
            String taskId = matcher.group(1);
            if (data instanceof Collection<?> items) {
                LinkedHashSet<String> taskIds = new LinkedHashSet<>();
                for (Object item : items) {
                    if (item instanceof TaskDto dto && dto.id() != null && !dto.id().isBlank()) {
                        taskIds.add(dto.id());
                    }
                }
                if (!taskIds.isEmpty()) {
                    for (String id : taskIds) {
                        stream.get().changed(memberId, id, "upsert", clientId, servletRequest);
                    }
                    return;
                }
                stream.get().changed(memberId, taskId, "upsert", clientId, servletRequest);
                return;
            }
            boolean deletedTask = "DELETE".equals(method) && path.equals("/api/tasks/" + taskId);
            stream.get().changed(memberId, taskId, deletedTask ? "delete" : "upsert", clientId, servletRequest);
            return;
        }
        stream.get().changed(memberId, null, null, clientId, servletRequest);
    }

    private static final java.util.Set<String> READ_METHODS = java.util.Set.of("GET", "HEAD", "OPTIONS");
}
