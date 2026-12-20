package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.ConnectorTokenDto;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.ConnectorWebhookDto;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.CreateConnectorTokenRequest;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.CreatedConnectorTokenDto;
import cn.wayuwa.wao.dto.OrcaConnectorDtos.UpsertConnectorWebhookRequest;
import cn.wayuwa.wao.mapper.ConversationMapper.Binary;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationTopicService;
import cn.wayuwa.wao.service.OrcaConnectorTokenService;
import cn.wayuwa.wao.service.OrcaConnectorTokenService.AuthenticatedConnector;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** Orca 连接器管理接口（主站成员会话鉴权）与连接器附件只读下载端点（仅 wao_orca_ Bearer 鉴权）。 */
@RestController
public class OrcaConnectorController {
    private final OrcaConnectorTokenService tokens;
    private final ConversationTopicService topicService;
    private final ConversationService conversationService;
    private final CurrentMember current;

    public OrcaConnectorController(
            OrcaConnectorTokenService tokens,
            ConversationTopicService topicService,
            ConversationService conversationService,
            CurrentMember current) {
        this.tokens = tokens;
        this.topicService = topicService;
        this.conversationService = conversationService;
        this.current = current;
    }

    @ModelAttribute
    void preventCaching(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    private String actor(HttpServletRequest request) {
        String me = current.id(request);
        if (me == null) throw new UnauthorizedException("请先登录");
        return me;
    }

    @GetMapping("/api/orca/connector/tokens")
    public ApiResponse<List<ConnectorTokenDto>> listTokens(HttpServletRequest request) {
        return ApiResponse.ok(tokens.listTokens(actor(request)));
    }

    @PostMapping("/api/orca/connector/tokens")
    public ApiResponse<CreatedConnectorTokenDto> createToken(
            HttpServletRequest request, @RequestBody CreateConnectorTokenRequest req) {
        return ApiResponse.ok(tokens.createToken(actor(request), req == null ? null : req.name()));
    }

    @DeleteMapping("/api/orca/connector/tokens/{id}")
    public ApiResponse<Void> revokeToken(HttpServletRequest request, @PathVariable String id) {
        tokens.revokeToken(actor(request), id);
        return ApiResponse.ok(null);
    }

    @GetMapping("/api/orca/connector/webhooks")
    public ApiResponse<List<ConnectorWebhookDto>> listWebhooks(HttpServletRequest request) {
        return ApiResponse.ok(tokens.listWebhooks(actor(request)));
    }

    @PutMapping("/api/orca/connector/webhooks/{botId}")
    public ApiResponse<ConnectorWebhookDto> upsertWebhook(
            HttpServletRequest request,
            @PathVariable String botId,
            @RequestBody UpsertConnectorWebhookRequest req) {
        return ApiResponse.ok(tokens.upsertWebhook(actor(request), botId, req));
    }

    @DeleteMapping("/api/orca/connector/webhooks/{botId}")
    public ApiResponse<Void> deleteWebhook(HttpServletRequest request, @PathVariable String botId) {
        tokens.deleteWebhook(actor(request), botId);
        return ApiResponse.ok(null);
    }

    @GetMapping("/api/orca-connector/topics/{topicId}/files/{seq}")
    public ResponseEntity<Resource> downloadPrimaryAttachment(
            @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String authorization,
            @PathVariable String topicId,
            @PathVariable long seq) {
        return downloadConnectorAttachment(authorization, topicId, seq, 0);
    }

    @GetMapping("/api/orca-connector/topics/{topicId}/files/{seq}/{idx}")
    public ResponseEntity<Resource> downloadExtraAttachment(
            @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String authorization,
            @PathVariable String topicId,
            @PathVariable long seq,
            @PathVariable int idx) {
        return downloadConnectorAttachment(authorization, topicId, seq, idx);
    }

    private ResponseEntity<Resource> downloadConnectorAttachment(
            String authorization, String topicId, long seq, int idx) {
        AuthenticatedConnector connector = tokens.authenticate(OrcaConnectorMcpController.bearer(authorization));
        if (connector == null || !connector.permits("attachment:read")) {
            throw new UnauthorizedException("Orca 连接器令牌无效或缺少附件读取权限");
        }
        // 硬隔离：非 topic 房间或非该连接器属主绑定的话题一律 404。
        topicService.requireConnectorTopic(connector.memberId(), topicId);
        Binary binary = conversationService.file(connector.memberId(), topicId, seq, idx);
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
