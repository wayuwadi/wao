package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.service.DailyRoutineService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Daily routines inside the existing browser Todo workspace. */
@RestController
@RequestMapping("/api/todo/routines")
public class DailyRoutineController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final DailyRoutineService routines;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    public DailyRoutineController(DailyRoutineService routines, CurrentMember currentMember) {
        this.routines = routines;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<DailyRoutineService.Range>> range(@RequestParam LocalDate from,
            @RequestParam LocalDate to, HttpServletRequest http) {
        String memberId = member(http);
        DailyRoutineService.Range payload = routines.range(from, to, memberId);
        return conditionalRead(http, "todo-routines:range:" + actorScope(http, memberId) + ":" + from + ":" + to, payload);
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<DailyRoutineService.Template>> get(@PathVariable String id, HttpServletRequest http) {
        String memberId = member(http);
        DailyRoutineService.Template payload = routines.get(id, memberId);
        return conditionalRead(http, "todo-routines:get:" + actorScope(http, memberId) + ":" + id, payload);
    }

    @PutMapping("/{id}/operations/{operationId}")
    public ApiResponse<DailyRoutineService.RuleResult> putRule(@PathVariable String id,
            @PathVariable String operationId, @RequestBody DailyRoutineService.RuleRequest request,
            HttpServletRequest http) {
        return ApiResponse.ok(routines.putRule(id, operationId, request,
                currentMember.accountId(http), member(http)));
    }

    @PutMapping("/{id}/occurrences/{date}/operations/{operationId}")
    public ApiResponse<DailyRoutineService.OccurrenceResult> putOccurrence(@PathVariable String id,
            @PathVariable LocalDate date, @PathVariable String operationId,
            @RequestBody DailyRoutineService.StatusRequest request, HttpServletRequest http) {
        return ApiResponse.ok(routines.putOccurrence(id, date, operationId, request,
                currentMember.accountId(http), member(http)));
    }

    private String member(HttpServletRequest http) {
        String id = currentMember.id(http);
        if (id == null || id.isBlank()) throw new NotFoundException("请先登录");
        return id;
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : currentMember.accountId(request);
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
