package cn.wayuwa.wao.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.OffsetDateTime;

/** 通知中心一条可追溯到真实业务表的事件。 */
public record NotificationEventDto(
        String id,
        String type,
        String title,
        String detail,
        String actorName,
        OffsetDateTime occurredAt,
        String targetPath,
        String severity,
        @JsonInclude(JsonInclude.Include.NON_NULL) ThreadMentionDeepLink deepLink) {

    public NotificationEventDto(
            String id,
            String type,
            String title,
            String detail,
            String actorName,
            OffsetDateTime occurredAt,
            String targetPath,
            String severity) {
        this(id, type, title, detail, actorName, occurredAt, targetPath, severity, null);
    }

    /** 分支回复 @ 真实成员通知的结构化深链载荷（供 Web 与 Mac/iOS 统一解析）。 */
    public record ThreadMentionDeepLink(
            String roomId,
            long rootSeq,
            long threadRootSeq,
            @JsonInclude(JsonInclude.Include.NON_NULL) Long messageSeq) {}
}
