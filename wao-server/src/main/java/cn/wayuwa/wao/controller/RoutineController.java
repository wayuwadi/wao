package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.RoutineService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/routines")
public class RoutineController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final RoutineService routines;private final CurrentMember current;
    @Autowired(required = false)
    private ObjectMapper json;

    public RoutineController(RoutineService routines,CurrentMember current){this.routines=routines;this.current=current;}
    @GetMapping public ResponseEntity<ApiResponse<RoutineService.State>> state(@RequestParam(required=false) String month,HttpServletRequest http){
        String memberId = current.id(http);
        return conditionalRead(http, "routines:state:" + actorScope(http, memberId) + ":" + (month == null ? "" : month), routines.state(memberId, month));
    }
    @GetMapping("/calendar-dates") public ResponseEntity<ApiResponse<java.util.List<RoutineService.DateEvent>>> calendarDates(@RequestParam java.time.LocalDate from,@RequestParam java.time.LocalDate to,HttpServletRequest http){
        String memberId = current.id(http);
        return conditionalRead(http, "routines:calendar-dates:" + actorScope(http, memberId) + ":" + from + ":" + to, routines.calendarDates(memberId, from, to));
    }
    @PutMapping("/{id}") public ApiResponse<RoutineService.Item> save(@PathVariable String id,@RequestBody RoutineService.Item body,HttpServletRequest http){return ApiResponse.ok(routines.save(current.id(http),id,body));}
    @PutMapping("/{id}/checkins/{date}") public ApiResponse<RoutineService.Log> checkin(@PathVariable String id,@PathVariable String date,@RequestBody RoutineService.Checkin body,HttpServletRequest http){return ApiResponse.ok(routines.checkin(current.id(http),id,date,body));}

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : current.accountId(request);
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
