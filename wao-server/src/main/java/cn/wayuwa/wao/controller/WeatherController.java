package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.WeatherService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/weather")
public class WeatherController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private final WeatherService service;
    private final CurrentMember current;
    @Autowired(required = false)
    private ObjectMapper json;

    public WeatherController(WeatherService service, CurrentMember current) { this.service = service; this.current = current; }

    @GetMapping("/locations")
    public ResponseEntity<ApiResponse<List<WeatherService.Location>>> locations(@RequestParam String query, HttpServletRequest http) {
        String memberId = requireMember(http);
        String scopeKey = "weather:locations:" + actorScope(http, memberId) + ":" + (query == null ? "" : query);
        return conditionalRead(http, scopeKey, service.locations(query));
    }

    @GetMapping("/forecast")
    public ResponseEntity<ApiResponse<WeatherService.Forecast>> forecast(@RequestParam double latitude, @RequestParam double longitude, HttpServletRequest http) {
        String memberId = requireMember(http);
        String scopeKey = "weather:forecast:" + actorScope(http, memberId) + ":" + latitude + ":" + longitude;
        return conditionalRead(http, scopeKey, service.forecast(latitude, longitude));
    }

    private String requireMember(HttpServletRequest http) {
        String memberId = current.id(http);
        if (memberId == null) throw new UnauthorizedException("请先登录");
        return memberId;
    }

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
