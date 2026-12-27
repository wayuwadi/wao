package cn.wayuwa.wao.dto;

import java.util.List;

/** 同父级独立子任务重排请求。 */
public record ReorderChildTasksRequest(List<String> orderedIds) {}
