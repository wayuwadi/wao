package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.service.TodoDayService;
import cn.wayuwa.wao.service.TodoOperationService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** The private daily workspace inside the existing browser Todo feature. */
@RestController
public class TodoController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final TodoDayService days;
    private final TodoOperationService operations;
    private final CurrentMember currentMember;
    private final ObjectMapper json;

    public TodoController(TodoDayService days, TodoOperationService operations,
            CurrentMember currentMember, ObjectMapper json) {
        this.days = days;
        this.operations = operations;
        this.currentMember = currentMember;
        this.json = json;
    }

    @GetMapping("/api/todo/days/{date}")
    public ResponseEntity<ApiResponse<TodoDayService.Day>> day(
            @PathVariable LocalDate date, HttpServletRequest http) {
        String memberId = member(http);
        return conditionalRead(
                http,
                "todo-day:" + actorScope(http, memberId) + ":" + date,
                days.day(date, memberId));
    }

    @GetMapping("/api/todo/days")
    public ResponseEntity<ApiResponse<TodoDayService.Month>> month(@RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest http) {
        String memberId = member(http);
        return conditionalRead(
                http,
                "todo-month:" + actorScope(http, memberId) + ":" + from + ":" + to,
                days.month(from, to, memberId));
    }

    /** Requires every schedule key so JSON omission cannot accidentally clear an existing value. */
    @PutMapping("/api/tasks/{id}/schedule-operations/{operationId}")
    public ApiResponse<TodoOperationService.ScheduleResult> schedule(@PathVariable String id,
            @PathVariable String operationId, @RequestBody JsonNode body, HttpServletRequest http) {
        for (String key : new String[]{"expectedEditVersion", "start", "startAt", "endAt", "schedulePeriod"}) {
            if (!body.has(key)) throw new BadRequestException("排时请求缺少 " + key);
        }
        TodoOperationService.ScheduleRequest request = json.convertValue(body, TodoOperationService.ScheduleRequest.class);
        return ApiResponse.ok(operations.schedule(id, operationId, request,
                currentMember.accountId(http), member(http)));
    }

    @PutMapping("/api/todo/note-operations/{operationId}")
    public ApiResponse<TodoOperationService.NoteResult> note(@PathVariable String operationId,
            @RequestBody TodoOperationService.NoteRequest request, HttpServletRequest http) {
        return ApiResponse.ok(operations.note(operationId, request, currentMember.accountId(http), member(http)));
    }

    @GetMapping("/api/todo/operations/{operationId}")
    public ResponseEntity<ApiResponse<TodoOperationService.Receipt>> operation(@PathVariable String operationId,
            HttpServletRequest http) {
        String memberId = member(http);
        String accountId = currentMember.accountId(http);
        return conditionalRead(
                http,
                "todo-operation:" + actorScope(accountId, memberId) + ":" + operationId,
                operations.receipt(operationId, accountId, memberId));
    }

    private String member(HttpServletRequest http) {
        String member = currentMember.id(http);
        if (member == null || member.isBlank()) throw new cn.wayuwa.wao.common.NotFoundException("请先登录");
        return member;
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
        return actorScope(accountId, memberId);
    }

    private static String actorScope(String accountId, String memberId) {
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String etag = etagFor(scopeKey, payload);
        String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        return ResponseEntity.ok()
                .cacheControl(cacheControl)
                .eTag(etag)
                .body(ApiResponse.ok(payload));
    }

    private String etagFor(String scopeKey, Object payload) {
        ObjectMapper mapper = json != null ? json : FALLBACK_JSON;
        try {
            byte[] serialized = mapper.writeValueAsBytes(payload);
            byte[] prefix = (scopeKey + ":").getBytes(StandardCharsets.UTF_8);
            byte[] combined = new byte[prefix.length + serialized.length];
            System.arraycopy(prefix, 0, combined, 0, prefix.length);
            System.arraycopy(serialized, 0, combined, prefix.length, serialized.length);
            return HttpMediaHeaders.strongEtagFromBytes(combined);
        } catch (JsonProcessingException ex) {
            return HttpMediaHeaders.strongEtagFromText(scopeKey + ":" + payload);
        }
    }
}
