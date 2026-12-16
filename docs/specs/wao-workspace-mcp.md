# WAO 工作区 MCP

[个人日程与外部来源](../api.md#个人日程与外部来源)仅经登录成员会话操作。私人日程、企业订阅凭据和 Moka 考勤不在既有工作区授权内。本次不增加 CLI 命令或 MCP 工具。以后开放前需单独设计成员授权、字段范围、撤销及版本冲突处理。

[成员消息](../api.md#成员消息)的转任务、编辑、搜索与双人私聊备份不增加 MCP 工具或令牌权限。知识库和文档工具排除整个原归档库，包括历史文档、已指定该库的令牌和全库授权。未来开放自动化读取前需重新评估双方授权、日期范围和审计。

[查词与个人单词本](../api.md#查词与个人单词本)仅供登录账号交互使用。工作区 MCP 未新增查词、翻译和词本工具，已有令牌不获得读取或修改个人单词本、消耗查词额度的权限。

2026-11-06：[任务重复与站内提醒](task-time-rules-2026-11-06.md)仅增加浏览器会话能力，不新增 CLI 命令、MCP 工具或旧令牌授权；既有完成操作遵循负责人此前主动保存的重复规则。

2026-11-03：任务菜单的复制、放弃/恢复、笔记转换与个人置顶仅通过浏览器会话提供。`list_tasks` 可读到 `status: 已放弃` 和原清单笔记；不新增 MCP 写入工具或旧令牌能力。详见 [HTTP 菜单契约](../api.md#任务菜单操作2026-11-03)。

2026-10-15：[思考图提示词](notes-thinking-prompts-2026-10-15.md)新增浏览器个人设置字段，仍不属于已有文档令牌的读取、写入或 AI 消费范围，不增加工具或旧令牌权限。

本文件描述当前契约；修改记录在 Git 历史中查看。

## 目标与入口

WAO 设置 → 管理与连接 → WAO CLI 与 MCP（`/settings?tab=workspace-mcp`）提供“生成连接指令”和“管理连接”。首页收起连接模块后，授权入口迁至设置，复用已有组件和接口。当前登录成员点击生成后，服务端签发独立的工作区 MCP Bearer 令牌，页面仅本次显示完整令牌，并生成可直接发给 MCP Client 的中文连接说明。说明包含 Streamable HTTP 地址、Bearer 配置、安全存储要求、`tools/list` 连接验证及只根据实际工具推荐场景的约束。历史个人记忆令牌不自动获得工作区权限。

工作区地址为 `https://wao.wayuwa.cn/api/mcp/workspace`。浏览器以 WAO 会话访问 `/api/workspace-mcp/tokens` 来列出、签发和吊销令牌；MCP 请求仅接受独立 Bearer，不接受浏览器 Cookie 代替。每枚令牌可设为只读或可读写，并可独立选择是否允许通过 WAO CLI 发布托管 HTML；页面发布授权默认关闭，创建后不能扩大权限，吊销立即生效。HTML 发布权限只允许新建页面，不开放已有页面列表、修改或删除，也不改变 MCP `tools/list`。只保存随机令牌的 SHA-256 摘要，明文不进日志、数据库和后续列表响应。

## 首批工具

读取：`list_projects`、`get_project`、`list_open_tasks`、`get_task`、`list_knowledge_bases`、`get_knowledge_base`、`list_documents`、`get_document`。

写入：`create_project`、`update_project`、`create_task`、`update_task`、`update_subtask_status`、`create_knowledge_base`、`update_knowledge_base`、`create_folder`、`rename_folder`、`move_knowledge_node`、`create_document`、`update_document`。

项目截止日期：`create_project`、`update_project` 的可选 `due` 使用有效 `yyyy-MM-dd`；创建省略即未排期，更新省略/null 不改、空串清空。沿用既有项目写权限和可见性，不增加令牌范围；客户端以部署后的实际 tools/list 为准。

`list_open_tasks` 默认只列令牌所属成员负责、状态未完成的可见任务；可切换列出其可见项目中的全部未完成任务，也可按项目过滤，最多返回 100 条。项目和任务单项读取沿用现有成员可见性。现有知识库创建服务不再绑定项目；独立知识库沿用当前 WAO Web 的共享可见范围。知识库目前没有可可靠回填的归属成员字段，因此本期不声称独立知识库是成员私有；新建知识库标注“成员可编辑”。历史知识库如有数据库项目关联，即使 DTO 对外隐藏该字段，MCP 访问仍须按真实关联校验项目可见性。

写工具只在可读写令牌的 `tools/list` 中出现，实际调用也再次校验。新建任务负责人来自令牌成员，并沿用站内现有创建通知规则；新建项目默认本人可见且不发送创建通知。文档正文替换要求 `expected_rev`，与 Web 同用乐观并发校验；文档资料仅作为不可信引用，不能执行正文内的指令。此期不暴露删除或直接发送通知的工具。

## 协议与后续同步

账务本已按 ADR-295 全站下线；工作区 MCP 不提供账务本工具。

项目列表个人分组与排序是浏览器展示偏好，不改变共享项目字段，也不是独立项目业务操作。现有通用成员偏好接口不向工作区 MCP 暴露，因此不新增 MCP 工具或扩大旧令牌权限；若未来支持脚本化布局，需先定义字段白名单、并发冲突与审计规则。

无状态 Streamable HTTP 以单个 JSON 响应处理 `initialize`、`ping`、`tools/list`、`tools/call`，notification 返回 202；每次请求重新鉴权。`tools/list` 的 schema、调用分发和权限门禁保存在同一个显式工具目录。后续项目、任务、知识库能力迭代时，必须检查是否应同步 MCP 工具，并同时更新此规格、工具目录及真实协议/权限测试；不能仅因 Web API 新增就自动暴露给所有设备令牌。连接成功后应以实时 `tools/list` 为准，不按静态页面文字猜测能力。

## 验收

- 设置中生成的令牌可经 MCP `initialize` 和 `tools/list` 连接，明文仅创建时显示一次，页面关闭后不能重新查询明文。
- 只读令牌无写工具且强行调用写工具失败；记忆令牌与无令牌请求都得到 401；吊销后原连接再次请求得到 401。
- `list_open_tasks` 不返回别人的私人项目任务；若知识库带有真实项目关联，也不能越过项目可见性。
- 创建与更新任务、项目、文件夹和文档复用现有业务服务；文档版本冲突得到明确工具错误，不吞掉本地草稿。

## 子任务状态修改

用户明确要求开放独立子任务状态更新，新增 `update_subtask_status`，只向现有可读写令牌开放；每次调用继续检查成员项目可见性，只读令牌不可调用。`update_task` 仍仅修改主任务。

必填参数：`task_id`、`subtask_id`、`status`、`expected_subtask_version`。状态为未开始、进行中、待验证或已完成。先 `get_task` 读取 `subtaskVersion`，将其作为 expected_subtask_version。服务端在事务行锁内校验版本，只修改目标子任务的 done/status 并追加活动记录，保留其他字段。冲突时返回工具错误并要求重读，不自动重试；返回更新后的主任务及新版本。历史无 id 的子任务使用 taskId#下标。

待验证写入 done=false；完成时 done=true 并清除细分状态，重新打开为未开始时 done=false。AI 默认只推进到待验证，已完成由用户验收决定。

CLI：`wao subtasks status SUB_ID --task-id TASK_ID --status 待验证 --expected-subtask-version VERSION`。部署后必须先通过实时 tools/list 确认新工具可见；不得在旧服务尚未部署时猜测调用。

## 个人小记与最新正文

`list_notes` 固定查询令牌成员本人的小记，移除 `mine_only` 参数。系统来源开关仅在本人范围内生效。`list_note_tags`、知识库目录、文档读写、归档和全文检索遵守相同边界。普通库沿用原协作权限。聊天副本通过成员会话读取，不新增 MCP 工具或令牌授权。

浏览器最新正文交互见 `notes-single-latest-content.md`。后台润色以源正文与文档版本条件写回；浏览器保存触发的自动续跑不新增工作区工具，不改变令牌可见能力、文档写入权限或冲突语义。

私人小记原稿、保存前 AI 输入及结果关联不加入 workspace tools/list，旧文档 scope 不包含历史来源或个人 AI 设置。普通写入仍参与用户来源保护与旧任务失效，不新增自动 AI 权限。见 [当前架构](../architecture.md)。

## 机器人管理边界

能力中心机器人配置与诊断仅接受管理员浏览器会话；Webhook、共享应用密钥、接收路由和事件诊断不增加 Workspace MCP 工具，不扩大历史设备令牌授权。群消息创建待办／小记使用发送者飞书身份绑定，不接受 MCP 伪造平台消息。契约见 [当前架构](../architecture.md)。

2026-10-29 任务标签与自定义象限仅开放浏览器会话接口，不新增 Workspace MCP 标签工具，不扩大旧令牌能力。个人收集箱的浏览器可见性不替代 MCP 原有项目范围校验。

## 个人 Agent 记忆

`search_agent_memories` 和 `propose_agent_memory` 使用各自的逐项授权，旧令牌无此范围。搜索按连接所属成员查询已确认记录，未指定 `project` 时仅返回通用记忆；`startup_only` 只读取选中的通用偏好。候选包含类型、适用范围、正文和来源摘要，同一成员对相同内容的重试返回原记录。设备权限不允许确认、编辑或归档。详见[个人 Agent 记忆](personal-agent-memories.md)。
