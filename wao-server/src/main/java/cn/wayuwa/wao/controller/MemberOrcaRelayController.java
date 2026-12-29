package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CompleteRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateRelayTokenRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreatedRelayTokenDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.GroupMentionReplyRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.NodesResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaBotDirectoryItemDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaTargetsResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ReceiptRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.RelayTokenDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.RelayVerifyResponse;
import cn.wayuwa.wao.mapper.ConversationMapper.Binary;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.GroupOrcaTwinService;
import cn.wayuwa.wao.service.MemberOrcaRelayService;
import cn.wayuwa.wao.service.OrcaRelayTokenService;
import cn.wayuwa.wao.service.OrcaRelayTokenService.AuthenticatedRelay;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 属主个人 Orca 执行节点与远程派发接力队列控制器。
 *
 * <p>节点列表、派发创建/取消与接力令牌管理严格要求主站成员会话；
 * 接力心跳、认领、完成、校验与派发作用域附件下载兼容主站会话或显式 {@code relay:node} Bearer 令牌。
 */
@RestController
@RequestMapping("/api/orca")
public class MemberOrcaRelayController {
    public static final String LEASE_TOKEN_HEADER = "X-Orca-Lease-Token";

    private final MemberOrcaRelayService service;
    private final OrcaRelayTokenService relayTokens;
    private final ConversationService conversationService;
    private final CurrentMember current;
    @Autowired(required = false)
    private GroupOrcaTwinService groupOrcaTwins;

    @Autowired
    public MemberOrcaRelayController(
            MemberOrcaRelayService service,
            OrcaRelayTokenService relayTokens,
            ConversationService conversationService,
            CurrentMember current) {
        this.service = service;
        this.relayTokens = relayTokens;
        this.conversationService = conversationService;
        this.current = current;
    }

    @ModelAttribute
    void preventCaching(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    private String sessionActor(HttpServletRequest request) {
        String me = current.id(request);
        if (me == null) throw new UnauthorizedException("请先登录");
        return me;
    }

    private AuthenticatedRelay authenticateRelayBearer(HttpServletRequest request) {
        String authorization = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (!StringUtils.hasText(authorization)) {
            return null;
        }
        AuthenticatedRelay relay = relayTokens == null ? null : relayTokens.authenticateBearerHeader(authorization);
        if (relay == null || !relay.permits(OrcaRelayTokenService.SCOPE_RELAY_NODE)) {
            throw new UnauthorizedException("Orca 接力令牌无效、已吊销或缺少 relay:node 权限");
        }
        return relay;
    }

    private String relayActor(HttpServletRequest request) {
        AuthenticatedRelay relay = authenticateRelayBearer(request);
        if (relay != null) {
            return relay.memberId();
        }
        return sessionActor(request);
    }

    @GetMapping("/relay-tokens")
    public ApiResponse<List<RelayTokenDto>> listRelayTokens(HttpServletRequest request) {
        return ApiResponse.ok(relayTokens.listTokens(sessionActor(request)));
    }

    @PostMapping("/relay-tokens")
    public ApiResponse<CreatedRelayTokenDto> createRelayToken(
            HttpServletRequest request, @RequestBody(required = false) CreateRelayTokenRequest req) {
        return ApiResponse.ok(relayTokens.createToken(sessionActor(request), req == null ? null : req.name()));
    }

    @DeleteMapping("/relay-tokens/{id}")
    public ApiResponse<Void> revokeRelayToken(HttpServletRequest request, @PathVariable String id) {
        relayTokens.revokeToken(sessionActor(request), id);
        return ApiResponse.ok(null);
    }

    @GetMapping("/relay/verify")
    public ApiResponse<RelayVerifyResponse> verifyRelay(HttpServletRequest request) {
        AuthenticatedRelay relay = authenticateRelayBearer(request);
        if (relay != null) {
            return ApiResponse.ok(new RelayVerifyResponse(
                    true,
                    relay.tokenId(),
                    relay.name(),
                    relay.tokenPrefix(),
                    relay.scopes(),
                    LocalDateTime.now()));
        }
        sessionActor(request);
        return ApiResponse.ok(new RelayVerifyResponse(
                true, null, "主站会话", null, List.of("session"), LocalDateTime.now()));
    }

    @PutMapping("/nodes/heartbeat")
    public ApiResponse<HeartbeatResponse> heartbeat(HttpServletRequest request, @RequestBody HeartbeatRequest req) {
        return ApiResponse.ok(service.heartbeat(relayActor(request), req));
    }

    @GetMapping("/nodes")
    public ApiResponse<NodesResponse> listNodes(HttpServletRequest request) {
        return ApiResponse.ok(service.listNodes(sessionActor(request)));
    }

    @GetMapping("/targets")
    public ApiResponse<OrcaTargetsResponse> listTargets(
            HttpServletRequest request, @RequestParam(required = false) String roomId) {
        return ApiResponse.ok(service.listTargets(sessionActor(request), roomId));
    }

    @GetMapping("/bots")
    public ApiResponse<List<OrcaBotDirectoryItemDto>> listBots(HttpServletRequest request) {
        return ApiResponse.ok(service.listBots(sessionActor(request)));
    }

    @DeleteMapping("/nodes/{deviceId}")
    public ApiResponse<Void> deleteNode(HttpServletRequest request, @PathVariable String deviceId) {
        service.deleteNode(sessionActor(request), deviceId);
        return ApiResponse.ok(null);
    }

    @PostMapping("/dispatches")
    public ApiResponse<CreateDispatchResponse> createDispatch(
            HttpServletRequest request, @RequestBody CreateDispatchRequest req) {
        return ApiResponse.ok(service.createDispatch(sessionActor(request), req));
    }

    @GetMapping("/dispatches")
    public ApiResponse<List<OrcaDispatchDto>> listDispatches(
            HttpServletRequest request,
            @RequestParam(required = false) String roomId,
            @RequestParam(defaultValue = "20") int limit) {
        return ApiResponse.ok(service.listDispatches(sessionActor(request), roomId, limit));
    }

    @GetMapping("/dispatches/{id}")
    public ApiResponse<OrcaDispatchDto> getDispatch(HttpServletRequest request, @PathVariable String id) {
        return ApiResponse.ok(service.getDispatch(sessionActor(request), id));
    }

    @PostMapping("/dispatches/{id}/cancel")
    public ApiResponse<OrcaDispatchDto> cancel(HttpServletRequest request, @PathVariable String id) {
        return ApiResponse.ok(service.cancel(sessionActor(request), id));
    }

    @PostMapping("/dispatches/claim")
    public ApiResponse<ClaimedDispatchDto> claim(HttpServletRequest request, @RequestBody ClaimRequest req) {
        return ApiResponse.ok(service.claim(relayActor(request), req));
    }

    @PostMapping("/dispatches/{id}/complete")
    public ApiResponse<OrcaDispatchDto> complete(
            HttpServletRequest request, @PathVariable String id, @RequestBody CompleteRequest req) {
        return ApiResponse.ok(service.complete(relayActor(request), id, req));
    }

    @PostMapping("/dispatches/{id}/receipt")
    public ApiResponse<OrcaDispatchDto> receipt(
            HttpServletRequest request, @PathVariable String id, @RequestBody ReceiptRequest req) {
        return ApiResponse.ok(service.receipt(relayActor(request), id, req));
    }

    @PostMapping("/dispatches/{id}/reply")
    public ApiResponse<OrcaDispatchDto> replyGroupMention(
            HttpServletRequest request,
            @PathVariable String id,
            @RequestHeader(value = LEASE_TOKEN_HEADER, required = false) String leaseToken,
            @RequestBody GroupMentionReplyRequest req) {
        if (groupOrcaTwins == null) throw new IllegalStateException("群聊数字分身服务未初始化");
        return ApiResponse.ok(groupOrcaTwins.submitReply(relayActor(request), id, leaseToken, req));
    }

    @GetMapping("/dispatches/{id}/files/{seq}")
    public ResponseEntity<Resource> downloadPrimaryDispatchAttachment(
            HttpServletRequest request,
            @PathVariable String id,
            @PathVariable long seq,
            @RequestHeader(value = LEASE_TOKEN_HEADER, required = false) String leaseToken) {
        return downloadDispatchAttachment(request, id, seq, 0, leaseToken);
    }

    @GetMapping("/dispatches/{id}/files/{seq}/{idx}")
    public ResponseEntity<Resource> downloadExtraDispatchAttachment(
            HttpServletRequest request,
            @PathVariable String id,
            @PathVariable long seq,
            @PathVariable int idx,
            @RequestHeader(value = LEASE_TOKEN_HEADER, required = false) String leaseToken) {
        return downloadDispatchAttachment(request, id, seq, idx, leaseToken);
    }

    private ResponseEntity<Resource> downloadDispatchAttachment(
            HttpServletRequest request, String dispatchId, long seq, int idx, String leaseToken) {
        String actor = relayActor(request);
        String roomId = service.authorizeDispatchAttachment(actor, dispatchId, leaseToken, seq, idx);
        Binary binary = conversationService.file(actor, roomId, seq, idx);
        MediaType mediaType;
        try {
            mediaType = MediaType.parseMediaType(binary.mediaType());
        } catch (Exception ignored) {
            mediaType = MediaType.APPLICATION_OCTET_STREAM;
        }
        ContentDisposition disposition = ContentDisposition.attachment()
                .filename(binary.fileName(), StandardCharsets.UTF_8)
                .build();
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
                .contentType(mediaType)
                .contentLength(binary.payload().length)
                .body(new ByteArrayResource(binary.payload()));
    }
}
