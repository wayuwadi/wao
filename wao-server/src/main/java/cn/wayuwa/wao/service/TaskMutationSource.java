package cn.wayuwa.wao.service;

/** 任务变更来源枚举；用于精确区分原生写入、AI 运行与外部入站同步，在事务内彻底阻断入站触发出站回环。 */
public enum TaskMutationSource {
    /** Web、Mac、CLI、MCP、NL、聊天收集等原生业务写入。 */
    NATIVE,
    /** 外部系统（如飞书多维表格）入站 upsert 同步，严禁反向触发出站推送。 */
    EXTERNAL_SYNC_INBOUND,
    /** AI Run 自动状态推进（如迁入 AI 进行中 / 待验证 / 回退）。 */
    AI_RUN
}
