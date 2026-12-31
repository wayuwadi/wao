package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.mapper.FeishuApiUsageMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** 已登录用户查看 WAO 自身双节点的飞书调用事实。 */
@RestController
@RequestMapping("/api/feishu/chat-sync/api-usage")
public class FeishuApiUsageController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();
    private static final CacheControl PRIVATE_NO_CACHE = CacheControl.noCache().cachePrivate();

    private final FeishuApiUsageMapper mapper;
    private final CurrentMember currentMember;
    @Autowired(required = false)
    private ObjectMapper json;

    @Autowired
    public FeishuApiUsageController(FeishuApiUsageMapper mapper, CurrentMember currentMember) {
        this.mapper = mapper;
        this.currentMember = currentMember;
    }

    FeishuApiUsageController(FeishuApiUsageMapper mapper) {
        this(mapper, null);
    }

    /** 上海时区本月排名，仅覆盖计数上线之后的群聊客户端请求。 */
    @GetMapping
    public ResponseEntity<ApiResponse<List<FeishuApiUsageMapper.Usage>>> usage(HttpServletRequest request) {
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
        LocalDate start = today.withDayOfMonth(1);
        String scopeKey = "feishu-api-usage:usage:" + actorScope(request) + ":" + start + ":" + today;
        return conditionalRead(request, scopeKey, mapper.ranking(start, today));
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
