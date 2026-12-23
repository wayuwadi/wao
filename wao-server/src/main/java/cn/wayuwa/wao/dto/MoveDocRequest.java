package cn.wayuwa.wao.dto;

/**
 * 文档同知识库或跨知识库移动请求。
 *
 * <p>{@code targetKbId} 为空时默认源知识库；{@code targetParent} 支持：
 * <ul>
 *   <li>{@code null} 或 {@code ""}：移到目标知识库根目录（落盘目标知识库首分组；目标库尚无分组时自动新建默认分组「文档」）</li>
 *   <li>{@code "f:<folderId>"}：移到目标知识库的指定目录分组下</li>
 *   <li>{@code "d:<parentDocId>"}：移到目标知识库的指定父文档下</li>
 * </ul>
 * 同时兼容 {@code targetParentId} 别名与可选 {@code beforeSibling} / {@code sortOrder} 排序参数。
 */
public record MoveDocRequest(
        String targetKbId,
        String targetParent,
        String beforeSibling,
        String targetParentId,
        Integer sortOrder) {

    public MoveDocRequest(String targetKbId, String targetParent, String beforeSibling) {
        this(targetKbId, targetParent, beforeSibling, null, null);
    }

    public MoveDocRequest(String targetKbId, String targetParent) {
        this(targetKbId, targetParent, null, null, null);
    }

    public String resolvedTargetParent() {
        return targetParent != null ? targetParent : targetParentId;
    }
}
