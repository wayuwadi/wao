package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.service.TaskChangeStream;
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
    private static final Pattern SINGLE_TASK_PATH = Pattern.compile(
            "^/api/tasks/([A-Za-z0-9_-]{1,64})(?:/(?:comments(?:/[^/]+|/images)?|(?:schedule-)?operations/[^/]+|subs/[^/]+/status|parent))?$");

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
        if (body instanceof ApiResponse<?> result && result.code() == 0
                && request instanceof ServletServerHttpRequest servlet
                && !READ_METHODS.contains(request.getMethod().name())
                && request.getURI().getPath().matches("/api/(tasks|task-labels|task-hierarchy|projects|todo)(/.*)?")) {
            if (stream.get() != null && member.get() != null) {
                String memberId = member.get().id(servlet.getServletRequest());
                publish(memberId, request.getMethod().name(), request.getURI().getPath(), result.data());
            }
        }
        return body;
    }

    private void publish(String memberId, String method, String path, Object data) {
        if (memberId == null || memberId.isBlank()) return;
        if ("/api/tasks".equals(path) && "POST".equals(method) && data instanceof TaskDto dto && dto.id() != null) {
            stream.get().changed(memberId, dto.id(), "upsert");
            return;
        }
        Matcher matcher = SINGLE_TASK_PATH.matcher(path);
        if (matcher.matches() && !(data instanceof java.util.Collection<?>)) {
            String taskId = matcher.group(1);
            boolean deletedTask = "DELETE".equals(method) && path.equals("/api/tasks/" + taskId);
            stream.get().changed(memberId, taskId, deletedTask ? "delete" : "upsert");
            return;
        }
        stream.get().changed(memberId);
    }

    private static final java.util.Set<String> READ_METHODS = java.util.Set.of("GET", "HEAD", "OPTIONS");
}
