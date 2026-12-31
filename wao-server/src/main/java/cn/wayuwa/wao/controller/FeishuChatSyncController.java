package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.FeishuChatSyncConfigDto;
import cn.wayuwa.wao.dto.FeishuSenderDto;
import cn.wayuwa.wao.dto.SaveChatSyncConfigRequest;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient.FeishuChat;
import cn.wayuwa.wao.service.FeishuChatSyncService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 飞书任务收集共用配置与旧同步接口的停用提示。 */
@RestController
@RequestMapping("/api/feishu/chat-sync")
public class FeishuChatSyncController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final FeishuChatSyncService service;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    @Autowired
    public FeishuChatSyncController(FeishuChatSyncService service, CurrentMember currentMember) {
        this.service = service;
        this.currentMember = currentMember;
    }

    FeishuChatSyncController(FeishuChatSyncService service) {
        this(service, null);
    }

    @GetMapping("/config")
    public ResponseEntity<ApiResponse<FeishuChatSyncConfigDto>> config(HttpServletRequest request) {
        String scopeKey = "feishu-chat-sync:config:" + actorScope(request);
        return conditionalRead(request, scopeKey, service.config());
    }

    @PutMapping("/config")
    public ApiResponse<FeishuChatSyncConfigDto> saveConfig(@RequestBody SaveChatSyncConfigRequest request) {
        return ApiResponse.ok(service.saveConfig(request));
    }

    /** 机器人所在的群，供配置页选目标群。 */
    @GetMapping("/chats")
    public ResponseEntity<ApiResponse<List<FeishuChat>>> chats(HttpServletRequest request) {
        String scopeKey = "feishu-chat-sync:chats:" + actorScope(request);
        return conditionalRead(request, scopeKey, service.chats());
    }

    /** 群成员，供把发言人 ID 对上人名。 */
    @GetMapping("/members")
    public ResponseEntity<ApiResponse<List<FeishuSenderDto>>> members(
            @RequestParam(required = false) String chatId,
            HttpServletRequest request) {
        String scopeKey = "feishu-chat-sync:members:" + actorScope(request) + ":" + (chatId == null ? "" : chatId);
        return conditionalRead(request, scopeKey, service.members(chatId));
    }

    /** 兼容原有地址，拒绝单日和批量归档。 */
    @PostMapping("/run")
    public ApiResponse<String> run(@RequestParam(required = false) String day,
            @RequestParam(required = false) String startDay, @RequestParam(required = false) String endDay) {
        if (startDay != null || endDay != null) {
            if (startDay == null || startDay.isBlank() || endDay == null || endDay.isBlank()) {
                throw new IllegalArgumentException("批量同步请同时填写起始和结束日期");
            }
            return ApiResponse.ok(service.syncDays(LocalDate.parse(startDay), LocalDate.parse(endDay)));
        }
        return ApiResponse.ok(service.syncDay(day == null || day.isBlank() ? null : LocalDate.parse(day)));
    }

    private String actorScope(HttpServletRequest request) {
        if (request == null || currentMember == null) {
            return ":";
        }
        String accountId = currentMember.accountId(request);
        String memberId = currentMember.id(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
        String etag = etagFor(scopeKey, payload);
        String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(PRIVATE_NO_CACHE)
                    .eTag(etag)
                    .build();
        }
        return ResponseEntity.ok()
                .cacheControl(PRIVATE_NO_CACHE)
                .eTag(etag)
                .body(ApiResponse.ok(payload));
    }

    private String etagFor(String scopeKey, Object payload) {
        ObjectMapper om = json != null ? json : FALLBACK_JSON;
        try {
            byte[] serialized = om.writeValueAsBytes(payload);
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
