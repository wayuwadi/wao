package cn.wayuwa.wao.dto;

import java.util.List;

/** 文档同知识库或跨知识库移动响应；同库移动时 {@code sourceKb} 与 {@code targetKb} 均为最新知识库快照。 */
public record MoveDocResponse(
        DocDto doc,
        KbDto sourceKb,
        KbDto targetKb,
        List<String> movedDocIds) {
}
