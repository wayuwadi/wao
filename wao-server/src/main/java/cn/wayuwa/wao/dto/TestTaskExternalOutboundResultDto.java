package cn.wayuwa.wao.dto;

/** 外部同步出站连通性测试结果。 */
public record TestTaskExternalOutboundResultDto(
        boolean ok,
        Integer httpStatus,
        String message
) {}
