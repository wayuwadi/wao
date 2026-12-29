package cn.wayuwa.wao.dto;

import java.util.List;

/** 保存当前登录成员自定义的知识库左侧列表顺序。 */
public record ReorderKbsRequest(List<String> ids) { }
