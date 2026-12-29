package cn.wayuwa.wao.dto;

import java.util.List;
import java.util.Map;

/**
 * 信令信箱补拉结果：{@code events} 与 SSE {@code direct-media} 事件同构（{@code {roomId,event,data}}，
 * {@code data.seq} 单调递增用于双通道去重）；{@code cursor} 为下次补拉的起点；{@code state} 顺带返回房间快照，
 * 让没有 SSE 的客户端也能及时感知对方开始观看。
 */
public record DirectMediaInboxDto(String roomId, long cursor, List<Map<String, Object>> events,
        DirectMediaStateDto state) {
}
