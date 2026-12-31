package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.TaskTimeRule;
import cn.wayuwa.wao.service.TaskTimeService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/task-time")
public class TaskTimeController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final TaskTimeService time;private final CurrentMember member;
    @Autowired(required = false)
    private ObjectMapper json;

    public TaskTimeController(TaskTimeService time,CurrentMember member){this.time=time;this.member=member;}
    @GetMapping("/{id}") public ResponseEntity<ApiResponse<TaskTimeService.State>> get(@PathVariable String id,HttpServletRequest r){
        String memberId = member.id(r);
        String scopeKey = "task-time:get:" + actorScope(r, memberId) + ":" + (id == null ? "" : id);
        return conditionalRead(r, scopeKey, time.get(id, memberId));
    }
    @PutMapping("/{id}") public ApiResponse<TaskTimeService.State> save(@PathVariable String id,@RequestBody TaskTimeRule rule,HttpServletRequest r){return ApiResponse.ok(time.save(id,member.id(r),rule));}
    @PostMapping("/{id}/skip") public ApiResponse<TaskTimeService.State> skip(@PathVariable String id,@RequestBody TaskTimeService.Advance request,HttpServletRequest r){return ApiResponse.ok(time.skip(id,member.id(r),request));}
    @PostMapping("/{id}/retry") public ApiResponse<TaskTimeService.State> retry(@PathVariable String id,HttpServletRequest r){return ApiResponse.ok(time.retry(id,member.id(r)));}
    @PostMapping("/{id}/test/{operation}") public ApiResponse<TaskTimeService.State> test(@PathVariable String id,@PathVariable String operation,HttpServletRequest r){return ApiResponse.ok(time.test(id,member.id(r),operation));}

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : member.accountId(request);
        if (StringUtils.hasText(accountId) || StringUtils.hasText(memberId)) {
            return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
        }
        return "anonymous";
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
