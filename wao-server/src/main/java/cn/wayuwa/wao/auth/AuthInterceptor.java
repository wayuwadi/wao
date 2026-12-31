package cn.wayuwa.wao.auth;

import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.NoteAssetPrivacyService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.web.util.UriUtils;

/** 为业务 API 强制校验可信服务端会话。 */
@Component
@ConditionalOnProperty(name = "wao.auth.protection-enabled", havingValue = "true", matchIfMissing = true)
public class AuthInterceptor implements HandlerInterceptor {
    private static final Pattern PUBLIC_SHARES_PATH =
            Pattern.compile("/api/(?:docs|drawings)/[^/]+/public-shares(?:/[^/]+)?");
    private static final Pattern ASSET_PATH =
            Pattern.compile("^/api/(images|files)/([^/]+)/.*$");
    private static final Pattern VAULT_CLI_ITEM_PATH =
            Pattern.compile("/api/vault/cli/(?:devops|mysql|applet)/[a-f0-9]{32}");
    private static final Pattern PET_VISIBILITY_PATH =
            Pattern.compile("/api/pets/[^/]+/visibility");
    private static final Pattern SHARE_MATERIAL_TICKET_PATH =
            Pattern.compile("/api/share/materials/[a-f0-9]{64}/[0-9]+/[0-9]+/(?:challenge|ticket)");
    private static final Pattern FILE_CHALLENGE_OR_TICKET_PATH =
            Pattern.compile("/api/files/[^/]+/(?:challenge|ticket)");
    private static final Pattern PUBLIC_IMAGE_READ_PATH =
            Pattern.compile("/api/images/[^/]+/(?:raw|preview)");
    private static final Pattern PUBLIC_FILE_READ_PATH =
            Pattern.compile("/api/files/[^/]+/(?:download|meta|public-preview)");
    private static final Pattern PUBLIC_PAGE_READ_PATH =
            Pattern.compile("/api/pages/[^/]+(?:/icon)?");
    private static final Pattern ORCA_RELAY_COMPLETE_PATH =
            Pattern.compile("^/api/orca/dispatches/[a-f0-9]{32}/complete$");
    private static final Pattern ORCA_RELAY_RECEIPT_PATH =
            Pattern.compile("^/api/orca/dispatches/[a-f0-9]{32}/receipt$");
    private static final Pattern ORCA_RELAY_DISPATCH_FILE_PATH =
            Pattern.compile("^/api/orca/dispatches/[a-f0-9]{32}/files/\\d+(?:/\\d+)?$");
    private static final Pattern AUTO_EVOLVE_HEARTBEAT_PATH =
            Pattern.compile("^/api/auto-evolve/runs/[A-Za-z0-9_-]{8,36}/heartbeat$");

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    @org.springframework.context.annotation.Lazy
    private cn.wayuwa.wao.service.TaskCommentImageService taskCommentImages;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private CurrentMember currentMember;
    private final AuthProperties properties;
    private final AuthSessionManager sessions;
    private final NoteAssetPrivacyService noteAssets;

    public AuthInterceptor(AuthProperties properties, AuthSessionManager sessions) {
        this(properties, sessions, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public AuthInterceptor(AuthProperties properties, AuthSessionManager sessions, NoteAssetPrivacyService noteAssets) {
        this.properties = properties;
        this.sessions = sessions;
        this.noteAssets = noteAssets;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        String path = request.getRequestURI();
        if (path.startsWith("/api/materials/") || path.startsWith("/api/share/")
                || PUBLIC_SHARES_PATH.matcher(path).matches()) {
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
        }
        var asset = ASSET_PATH.matcher(path);
        // 按 MVC 已解码的变量检查，不能让百分号编码或矩阵参数绕过素材权限。
        String assetId = null;
        if (asset.matches()) {
            Object variables = request.getAttribute(HandlerMapping.URI_TEMPLATE_VARIABLES_ATTRIBUTE);
            assetId = variables instanceof Map<?, ?> values && values.get("id") instanceof String id ? id
                    : UriUtils.decode(asset.group(2), StandardCharsets.UTF_8).split(";", 2)[0];
        }
        if (assetId != null && noteAssets != null && noteAssets.isPrivate(asset.group(1), assetId)) {
            String assetType = asset.group(1);
            request.setAttribute("wao.private-note-asset", true);
            response.setHeader("Cache-Control", "private, no-store");
            response.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
            if (sessions.currentAccountId(request) == null) {
                throw new cn.wayuwa.wao.common.NotFoundException("资源不存在或无权访问");
            }
            if ("images".equals(assetType) && taskCommentImages != null) {
                taskCommentImages.requireAccessIfCommentImage(assetId,
                        currentMember == null ? null : currentMember.id(request));
            }
            noteAssets.requireRead(assetType, assetId);
            NoteAssetPrivacyService.markRequestAssetVerified(request, assetType, assetId);
            if ("GET".equals(request.getMethod()) && PUBLIC_IMAGE_READ_PATH.matcher(path).matches()) {
                response.setHeader("Cache-Control", "private, no-cache");
            }
        }
        if (!properties.protectionEnabled() || isPublic(request)) return true;
        if (sessions.currentAccountId(request) == null) throw new UnauthorizedException("登录已过期，请重新登录");
        return true;
    }

    private boolean isPublic(HttpServletRequest request) {
        String path = request.getRequestURI();
        String method = request.getMethod();
        // Only the exact one-time ticket exchange is public; issuance stays authenticated.
        if ("POST".equals(method) && path.equals("/api/edge/exchange")) return true;
        // HTML upload also accepts a narrowly scoped workspace bearer; the controller validates it.
        if ("POST".equals(method) && path.equals("/api/hosted-pages")
                && request.getHeader("Authorization") != null) return true;
        // CLI preflight validates the dedicated publishing scope and optional project visibility.
        if ("GET".equals(method) && path.equals("/api/hosted-pages/publish-access")
                && request.getHeader("Authorization") != null) return true;
        if (request.getHeader("Authorization") != null
                && (("GET".equals(method) && path.equals("/api/vault/cli/save-access"))
                    || ("POST".equals(method) && (path.equals("/api/vault/cli/find") || path.equals("/api/vault/cli/save"))))) return true;
        if (request.getHeader("Authorization") != null && VAULT_CLI_ITEM_PATH.matcher(path).matches()
                && ("GET".equals(method) || "PUT".equals(method))) return true;
        if ("POST".equals(method) && path.equals("/api/workspace-mcp/tokens/revoke-self")) return true;
        // Only Pet CLI operations may delegate authentication to the scoped bearer controller.
        if (request.getHeader("Authorization") != null
                && (("GET".equals(method) && (path.equals("/api/pets/cli-access") || path.equals("/api/pets/mine")))
                    || ("POST".equals(method) && path.equals("/api/pets"))
                    || ("PUT".equals(method) && PET_VISIBILITY_PATH.matcher(path).matches()))) return true;
        // Agy 额度上报接受受控工作区 Bearer 令牌，由 AgyQuotaController 校验 report_agy_quota 权限。
        if ("POST".equals(method) && path.equals("/api/agy-quota/report")
                && request.getHeader("Authorization") != null) return true;
        // Orca 远程接力节点端点接受受控 relay:node Bearer 令牌，由 MemberOrcaRelayController 校验令牌与派发租约。
        if (request.getHeader("Authorization") != null
                && (("PUT".equals(method) && path.equals("/api/orca/nodes/heartbeat"))
                    || ("GET".equals(method) && path.equals("/api/orca/relay/verify"))
                    || ("POST".equals(method) && (path.equals("/api/orca/dispatches/claim")
                        || ORCA_RELAY_COMPLETE_PATH.matcher(path).matches()
                        || ORCA_RELAY_RECEIPT_PATH.matcher(path).matches()
                        || AUTO_EVOLVE_HEARTBEAT_PATH.matcher(path).matches()))
                    || ("GET".equals(method) && ORCA_RELAY_DISPATCH_FILE_PATH.matcher(path).matches()))) {
            return true;
        }
        if ("GET".equals(method) && path.equals("/api/edge/ready")) return true;
        // 飞书事件订阅与卡片交互回调没有 WAO 会话，真实性由 Verification Token / Encrypt Key 保证
        // 外部入站任务同步（如飞书多维表格自动化）无浏览器 Cookie，由控制器校验 Bearer / X-Wao-Token 与细粒度权限
        if ("POST".equals(method) && path.equals("/api/integrations/tasks/upsert")) return true;
        if (path.equals("/api/hello") || path.startsWith("/api/auth/") || ("GET".equals(method) && path.startsWith("/api/share/"))
                || path.equals("/api/codex-archive/status") || path.equals("/api/codex-archive/batches")
                || path.startsWith("/api/public/") || path.equals("/api/mcp")
                || path.equals("/api/mcp/workspace")
                || path.startsWith("/api/ai/runner/") || path.equals("/api/feishu/events")) return true;
        // 下载确认页要在未登录状态下拿到文件名、出题并兑换票据；下载接口自身再校验票据或会话。
        if ("POST".equals(method)
                && (SHARE_MATERIAL_TICKET_PATH.matcher(path).matches()
                    || FILE_CHALLENGE_OR_TICKET_PATH.matcher(path).matches())) return true;
        return "GET".equals(method)
                && (PUBLIC_IMAGE_READ_PATH.matcher(path).matches()
                    || PUBLIC_FILE_READ_PATH.matcher(path).matches()
                    || PUBLIC_PAGE_READ_PATH.matcher(path).matches());
    }
}
