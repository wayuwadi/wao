package cn.wayuwa.wao.dto;

import java.util.List;

/** 同父级内嵌子任务重排请求；{@code parentSubId} 为空表示主任务直属子任务。 */
public record ReorderSubtasksRequest(String parentSubId, List<String> orderedIds) {}
