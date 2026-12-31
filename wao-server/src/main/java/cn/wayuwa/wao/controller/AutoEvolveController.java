package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveCurrentResponse;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveHeartbeatRequest;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveHeartbeatResponse;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveRunDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.StartAutoEvolveRequest;
import cn.wayuwa.wao.service.AutoEvolveService;
import cn.wayuwa.wao.service.OrcaRelayTokenService;
import cn.wayuwa.wao.service.OrcaRelayTokenService.AuthenticatedRelay;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * WAO「自进化（Auto-Evolve）」REST 控制器（auto-evolve-v1）。
 *
 * <p>全部接口严格校验 {@link CurrentMember}（跨人一律 403）；
 * {@code /heartbeat} 兼容既有 {@code relay:node} Bearer 令牌与当前登录态，0 新令牌体系。
 */
@RestController
@RequestMapping("/api/auto-evolve")
public class AutoEvolveController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final AutoEvolveService service;
    private final CurrentMember current;
    @Autowired(required = false)
    private OrcaRelayTokenService relayTokens;
    @Autowired(required = false)
    private ObjectMapper json;

    @Autowired
    public AutoEvolveController(AutoEvolveService service, CurrentMember current) {
        this.service = service;
        this.current = current;
    }

    private String sessionActor(HttpServletRequest request) {
        String me = current.id(request);
        if (me == null) throw new UnauthorizedException("请先登录");
        return me;
    }

    private String relayOrSessionActor(HttpServletRequest request) {
        String authorization = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (StringUtils.hasText(authorization)) {
            AuthenticatedRelay relay = relayTokens == null ? null : relayTokens.authenticateBearerHeader(authorization);
            if (relay == null || !relay.permits(OrcaRelayTokenService.SCOPE_RELAY_NODE)) {
                throw new UnauthorizedException("Orca 接力令牌无效、已吊销或缺少 relay:node 权限");
            }
            return relay.memberId();
        }
        return sessionActor(request);
    }

    @GetMapping("/current")
    public ResponseEntity<ApiResponse<AutoEvolveCurrentResponse>> current(HttpServletRequest request) {
        String actor = sessionActor(request);
        AutoEvolveCurrentResponse payload = service.getCurrent(actor);
        return conditionalRead(request, "auto-evolve-current:" + actor, payload);
    }

    @GetMapping("/runs")
    public ResponseEntity<ApiResponse<List<AutoEvolveRunDto>>> listRuns(
            HttpServletRequest request,
            @RequestParam(name = "limit", required = false) Integer limit) {
        String actor = sessionActor(request);
        List<AutoEvolveRunDto> payload = service.listRuns(actor, limit);
        return conditionalRead(request, "auto-evolve-runs:" + actor + ":" + limit, payload);
    }

    @PostMapping("/runs")
    public ResponseEntity<ApiResponse<AutoEvolveRunDto>> startRun(
            HttpServletRequest request,
            @RequestBody(required = false) StartAutoEvolveRequest req) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.ok(service.startRun(sessionActor(request), req)));
    }

    @PostMapping("/runs/{id}/stop")
    public ResponseEntity<ApiResponse<AutoEvolveRunDto>> stopRun(HttpServletRequest request, @PathVariable String id) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.ok(service.stopRun(sessionActor(request), id)));
    }

    @PostMapping("/runs/{id}/heartbeat")
    public ResponseEntity<ApiResponse<AutoEvolveHeartbeatResponse>> heartbeat(
            HttpServletRequest request,
            @PathVariable String id,
            @RequestBody(required = false) AutoEvolveHeartbeatRequest req) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.ok(service.heartbeat(relayOrSessionActor(request), id, req)));
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String etag = etagFor(scopeKey, payload);
        if (HttpMediaHeaders.matchesIfNoneMatch(request.getHeader(HttpHeaders.IF_NONE_MATCH), etag)) {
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
            byte[] prefix = (scopeKey + ":").getBytes(java.nio.charset.StandardCharsets.UTF_8);
            byte[] combined = new byte[prefix.length + serialized.length];
            System.arraycopy(prefix, 0, combined, 0, prefix.length);
            System.arraycopy(serialized, 0, combined, prefix.length, serialized.length);
            return HttpMediaHeaders.strongEtagFromBytes(combined);
        } catch (JsonProcessingException ex) {
            return HttpMediaHeaders.strongEtagFromText(scopeKey + ":" + payload);
        }
    }
}
