package cn.wayuwa.wao.service;

import cn.wayuwa.wao.dto.MessageConversionDto;
import java.util.List;

/**
 * Orca 派发状态回写气泡标识的解耦策略接口。
 *
 * <p>默认实现复用 {@code V247} {@code im_message_conversion}；若后续切换为自定义文字表情 {@code im_reaction}，
 * 仅需替换实现而不改动远程派发队列或客户端协议。
 */
public interface OrcaMessageStatusSink {
    List<MessageConversionDto> onQueued(
            String actorId, String roomId, List<Long> seqs, String dispatchId, String botName);

    void onStatusChanged(String dispatchId, String nextStatus, String botName, String safeErrorCode);

    default void onReceipt(
            String dispatchId,
            String nextStatus,
            String botName,
            String summary,
            String safeErrorCode,
            String doneAt) {
        onStatusChanged(dispatchId, nextStatus, botName, safeErrorCode);
    }

    default void onReceipt(
            String dispatchId,
            String nextStatus,
            String botName,
            String summary,
            String safeErrorCode,
            String doneAt,
            boolean autoNotify,
            String prUrl,
            Integer botItem,
            String source) {
        onReceipt(dispatchId, nextStatus, botName, summary, safeErrorCode, doneAt);
    }

    void onCancelled(String dispatchId);
}
