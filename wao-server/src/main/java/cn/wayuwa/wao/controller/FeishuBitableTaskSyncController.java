package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.service.FeishuBitableTaskSyncService;
import cn.wayuwa.wao.service.FeishuBitableTaskSyncService.UpsertResult;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService.AuthenticatedToken;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletRequest;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 外部系统（飞书多维表格自动化等）到 WAO 任务的公网无 Cookie 入站幂等同步端点。
 *
 * <p>鉴权支持 {@code Authorization: Bearer <token>} 与备用头 {@code X-Wao-Token}，
 * 响应返回与自动化平台兼容的扁平 JSON 对象，严禁回显令牌或在日志输出完整工单正文。
 */
@RestController
public class FeishuBitableTaskSyncController {

    private static final Logger log = LoggerFactory.getLogger(FeishuBitableTaskSyncController.class);
    static final String ALT_TOKEN_HEADER = "X-Wao-Token";
    static final int MAX_BODY_BYTES = 262_144; // 256 KiB

    private final WorkspaceMcpTokenService tokens;
    private final FeishuBitableTaskSyncService syncService;
    private final ObjectMapper json;

    public FeishuBitableTaskSyncController(
            WorkspaceMcpTokenService tokens,
            FeishuBitableTaskSyncService syncService,
            ObjectMapper json) {
        this.tokens = tokens;
        this.syncService = syncService;
        this.json = json;
    }

    @PostMapping(value = "/api/integrations/tasks/upsert", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<ObjectNode> upsert(HttpServletRequest request) {
        String secret = extractToken(
                request.getHeader(HttpHeaders.AUTHORIZATION),
                request.getHeader(ALT_TOKEN_HEADER));
        AuthenticatedToken token = tokens.authenticate(secret);
        if (token == null) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                    .cacheControl(CacheControl.noStore())
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(HttpHeaders.WWW_AUTHENTICATE, "Bearer realm=\"wao-integrations\"")
                    .body(errorBody("工作区令牌缺失、无效或已吊销", "unauthorized"));
        }

        JsonNode payload;
        try {
            byte[] rawBody = readBoundedBody(request);
            if (rawBody.length == 0) {
                return response(HttpStatus.BAD_REQUEST, errorBody("请求体不能为空", "invalid_payload"));
            }
            payload = json.readTree(rawBody);
            if (payload == null || !payload.isObject()) {
                return response(HttpStatus.BAD_REQUEST, errorBody("请求体必须是合法的 JSON 对象", "invalid_payload"));
            }
        } catch (PayloadTooLargeException ex) {
            return response(HttpStatus.PAYLOAD_TOO_LARGE, errorBody("请求体大小超出限制（上限 256 KiB）", "payload_too_large"));
        } catch (IOException ex) {
            return response(HttpStatus.BAD_REQUEST, errorBody("请求体不是合法 JSON", "invalid_json"));
        }

        try {
            UpsertResult result = syncService.upsert(token, payload);
            return response(HttpStatus.OK, successBody(result));
        } catch (BadRequestException ex) {
            String code = (ex.errorCode() == null || ex.errorCode().isBlank()) ? "invalid_request" : ex.errorCode();
            return response(HttpStatus.BAD_REQUEST, errorBody(ex.getMessage(), code));
        } catch (ForbiddenException ex) {
            return response(HttpStatus.FORBIDDEN, errorBody(ex.getMessage(), ex.errorCode()));
        } catch (ConflictException ex) {
            ObjectNode body = errorBody(ex.getMessage(), ex.errorCode());
            if (ex.details() != null) {
                ex.details().forEach((k, v) -> {
                    if (v != null && !body.has(k)) {
                        body.put(k, String.valueOf(v));
                    }
                });
            }
            return response(HttpStatus.CONFLICT, body);
        } catch (RuntimeException ex) {
            log.error("外部任务入站同步内部异常：memberId={}", token.memberId(), ex);
            return response(HttpStatus.INTERNAL_SERVER_ERROR, errorBody("任务同步服务暂时不可用，请稍后重试", "internal_error"));
        }
    }

    static String extractToken(String authorization, String altHeader) {
        if (authorization != null && !authorization.isBlank()) {
            String trimmed = authorization.trim();
            if (trimmed.length() > 7 && trimmed.regionMatches(true, 0, "Bearer ", 0, 7)) {
                String extracted = trimmed.substring(7).trim();
                return extracted.isEmpty() ? null : extracted;
            }
            // Authorization 头非空但不是 Bearer 格式时，不静默回退，交由认证返回 401
            return null;
        }
        if (altHeader != null && !altHeader.isBlank()) {
            String trimmed = altHeader.trim();
            if (trimmed.length() > 7 && trimmed.regionMatches(true, 0, "Bearer ", 0, 7)) {
                String extracted = trimmed.substring(7).trim();
                return extracted.isEmpty() ? null : extracted;
            }
            return trimmed;
        }
        return null;
    }

    private static byte[] readBoundedBody(HttpServletRequest request) throws IOException {
        long declaredLength = request.getContentLengthLong();
        if (declaredLength > MAX_BODY_BYTES) {
            throw new PayloadTooLargeException();
        }
        try (InputStream in = request.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int total = 0;
            int read;
            while ((read = in.read(buf)) != -1) {
                total += read;
                if (total > MAX_BODY_BYTES) {
                    throw new PayloadTooLargeException();
                }
                out.write(buf, 0, read);
            }
            return out.toByteArray();
        }
    }

    private ObjectNode successBody(UpsertResult result) {
        ObjectNode node = json.createObjectNode();
        node.put("ok", result.ok());
        node.put("action", result.action());
        if (result.reason() != null) {
            node.put("reason", result.reason());
        }
        putNullable(node, "taskId", result.taskId());
        putNullable(node, "projectId", result.projectId());
        putNullable(node, "recordId", result.recordId());
        putNullable(node, "ticketNo", result.ticketNo());
        return node;
    }

    private ObjectNode errorBody(String message, String errorCode) {
        ObjectNode node = json.createObjectNode();
        node.put("ok", false);
        node.put("error", message == null ? "请求处理失败" : message);
        if (errorCode != null && !errorCode.isBlank()) {
            node.put("errorCode", errorCode);
        }
        return node;
    }

    private static void putNullable(ObjectNode node, String field, String value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    private static ResponseEntity<ObjectNode> response(HttpStatus status, ObjectNode body) {
        return ResponseEntity.status(status)
                .cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    private static final class PayloadTooLargeException extends RuntimeException {}
}
