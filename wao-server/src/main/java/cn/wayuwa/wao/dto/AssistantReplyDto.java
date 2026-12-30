package cn.wayuwa.wao.dto;

/** 助手单条回复（向后兼容旧客户端，附带模型池执行与回退元信息）。 */
public record AssistantReplyDto(
        String id,
        String content,
        /** 'ok' | 'no_config' | 'error'。前端据此展示不同样式。 */
        String status,
        String requestedModel,
        String usedAgent,
        String usedModel,
        String usedModelLabel,
        boolean fallbackTriggered,
        String fallbackReason,
        String fallbackNotice) {

    public AssistantReplyDto(String id, String content, String status) {
        this(id, content, status, null, null, null, null, false, null, null);
    }
}
