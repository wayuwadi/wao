package cn.wayuwa.wao.dto;

/**
 * 待办/任务来源聊天消息反查结果。
 *
 * <p>当 {@code accessible} 为 {@code false} 时（无权限、已退群、入群前消息、会话已解散或原消息已撤回/删除），
 * {@code roomId}、{@code seq}、{@code roomTitle}、{@code snippet} 必须全为 {@code null}，严禁泄露任何会话或正文隐私。
 */
public record TaskSourceMessageDto(
        boolean accessible,
        String roomId,
        Long seq,
        String roomTitle,
        String snippet,
        String reason) {

    public static TaskSourceMessageDto accessible(String roomId, long seq, String roomTitle, String snippet) {
        return new TaskSourceMessageDto(true, roomId, seq, roomTitle, snippet, null);
    }

    public static TaskSourceMessageDto inaccessible(String reason) {
        return new TaskSourceMessageDto(false, null, null, null, null, reason);
    }
}
