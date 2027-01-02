# 接口入口

## 聊天「问 AI」数字分身中继（2026-12-30）

聊天「问 AI」接口（`POST /api/conversations/{id}/messages/{seq}/ask-ai`）与历史失败 `WAO AI` 卡片重试接口（`POST /api/conversations/{id}/ai-asks/{askId}/retry`）统一路由至 `GroupOrcaTwinService` 数字分身中继，同时支持私聊与群聊，100% 复用既有 `wao-client` `orca_relay` 任务结构与标准 `✨分身` 卡片展示、流式状态与取消能力（不新增 Flyway 迁移，不改动 `wao-client/`，不扩展旧令牌权限）：

- **在线分身选取优先级**：① 优先当前触发者本人在线数字分身（先匹配本会话已绑定分身，再匹配本人在线节点可用分身）；② 其次当前会话内已授权的在线数字分身；③ 若均无在线分身，返回 `400`（`ORCA_TWIN_OFFLINE`）与明确中文引导：`当前没有在线数字分身，请保持电脑端 WAO 在线并绑定分身后再使用`（绝不回退服务端本机 Orca 模型池）。
- **请求兼容性**：被点击的原消息作为引用消息入队，未传自定义 `instruction` 时注入简洁默认提问指令，传入自定义 `instruction` 则保留使用；旧版可选 `model` / `agent` 参数安全兼容忽略。

## WAO「问 AI」多厂商 Orca 模型池与自动故障切换（2026-12-30）

WAO 全部「问 AI」入口（聊天右键一键问 AI、全局 WAO AI 弹窗、小记伴读「继续聊」）默认切换至 **Orca 多厂商模型池**，通过 `orca agent installed --json` 与 `orca agent models --json` 动态发现全部已安装厂商及可用模型（严禁写死模型列表），支持用户自主选模与按 `(agent, modelId)` 维度的实时健康冷却熔断和跨厂商自动切换重试；同时保留原 Codex 独立执行路径作为一键回滚兜底。不新增数据库表或 Flyway 迁移，也不扩展工作区 MCP 或 CLI 旧令牌权限。

### 1. 模型目录与实时健康接口（需登录会话，`Cache-Control: no-store`）

| 接口 | 说明 |
| --- | --- |
| `GET /api/assistant/ask-models` | 返回动态模型目录与各模型实时可用/冷却状态（内置 TTL 缓存，默认 300s；刷新失败时保留最近可用快照并明确标出 `healthy: false, stale: true`）。严禁返回本机路径、配对码或登录凭据。 |
| `POST /api/assistant/ask-models/refresh` | 忽略缓存 TTL 立即手动刷新 Orca 模型目录，返回与 `GET` 相同结构。 |

响应 `ApiResponse.data` 结构：

```json
{
  "provider": "orca",
  "defaultSelection": "auto",
  "healthy": true,
  "stale": false,
  "updatedAt": "2026-12-30T03:00:00Z",
  "statusMessage": "已连接 Orca 模型池（2 个厂商 · 10 个模型）",
  "groups": [
    {
      "agent": "antigravity",
      "label": "Antigravity",
      "isDefault": false,
      "models": [
        {
          "key": "antigravity:gemini-4-neon",
          "agent": "antigravity",
          "agentLabel": "Antigravity",
          "modelId": "gemini-4-neon",
          "label": "Gemini Neon",
          "description": "",
          "isDefault": true,
          "defaultEffort": "high",
          "efforts": ["low", "medium", "high", "xhigh"],
          "status": "available",
          "available": true,
          "cooldownUntil": null,
          "cooldownRemainingSeconds": 0,
          "cooldownReason": null
        }
      ]
    }
  ]
}
```

### 2. 问答请求与响应新增字段（完全向后兼容旧前端）

- **请求新增可选字段**（适用于 `POST /api/conversations/{id}/messages/{seq}/ask-ai`、`POST /api/conversations/{id}/ai-asks/{askId}/retry`、`POST /api/assistant/chat`、`POST /api/assistant/chat/stream`、`POST /api/docs/notes/{docId}/ai-conversation`）：
  - `model`：可选，默认 `"auto"`（自动优选，按厂商池交错择优），或显式 `"<agent>:<modelId>"`（如 `"antigravity:gemini-4-neon"`、`"codex:gpt-6-luna"`）。
  - `agent`：可选，若与裸 `model` 分开传递则自动规范化为 `"<agent>:<modelId>"`。
- **响应新增执行元信息字段**（写入 `AskAiResponse` / `AiAskDto`、`AssistantReplyDto`、SSE `event: meta` JSON 帧与小记伴读 `runs[]`）：
  - `requestedModel`：规范化后的本次请求模型（`"auto"` 或 `"<agent>:<modelId>"`）。
  - `usedAgent`：实际完成本次回答的厂商 Agent（如 `"antigravity"` / `"codex"`）。
  - `usedModel`：实际完成的模型 ID（如 `"gemini-4-neon"`）。
  - `usedModelLabel`：实际完成的模型展示名（如 `"Gemini Neon"`），并同步回填至 `im_ai_ask.model_label`。
  - `fallbackTriggered`：布尔值，首选/指定模型因冷却、额度耗尽、登录失效、超时或执行异常切换至其他可用模型时为 `true`。
  - `fallbackReason`：标准化回退原因枚举（`quota_exhausted` / `auth_required` / `timeout` / `execution_error` / `cooling_down` / `unavailable`）。
  - `fallbackNotice`：前端直接展示的轻量中文回退提示（如 `已自动切换至 Gemini Neon（原模型额度受限）`）。

### 3. 配置项与环境变量

| 配置项（`application.yml`） | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `wao.ai.local-notes.provider` | `WAO_AI_LOCAL_NOTES_PROVIDER` | `auto` | `auto`（Orca 可用时走多厂商模型池，不可用时兜底 Codex）\| `orca` \| `codex`（一键回滚） |
| `wao.ai.orca.executable` | `WAO_AI_ORCA_EXECUTABLE` | `orca` | Orca CLI 可执行命令或绝对路径 |
| `wao.ai.orca.pairing-code` | `WAO_AI_ORCA_PAIRING_CODE` | 空 | 跨账户配对码；**仅通过子进程环境变量 `ORCA_PAIRING_CODE` 注入，严禁进入命令行参数、日志、异常或 API 响应** |
| `wao.ai.orca.environment` | `WAO_AI_ORCA_ENVIRONMENT` | 空 | 已保存远端/本机环境选择器，注入子进程 `ORCA_ENVIRONMENT` |
| `wao.ai.orca.worktree` | `WAO_AI_ORCA_WORKTREE` | 空 | 专用空/小记问答工作区选择器（如 `folder:<id>` 或 `path:<dir>`），隔离问答上下文 |
| `wao.ai.orca.timeout-seconds` | `WAO_AI_ORCA_TIMEOUT_SECONDS` | `180` | 单次问答总超时预算（秒，范围 10–600） |
| `wao.ai.orca.model-cache-ttl-seconds` | `WAO_AI_ORCA_MODEL_CACHE_TTL_SECONDS` | `300` | 模型目录内存缓存 TTL（秒，范围 5–3600） |
| `wao.ai.orca.cooldown-seconds` | `WAO_AI_ORCA_COOLDOWN_SECONDS` | `180` | 额度受限等故障基础冷却时间（秒，连续失败阶梯递增，最高 15 分钟） |
| `wao.ai.orca.auth-cooldown-seconds` | `WAO_AI_ORCA_AUTH_COOLDOWN_SECONDS` | `300` | 未登录/鉴权失败基础冷却时间（秒） |

### 4. `windows2` `LocalService` ↔ `wobus` 跨账户启用与回滚步骤

在 `windows2` 生产主机上，`WAO-Runtime` 服务运行在 `NT AUTHORITY\LocalService`，桌面 Orca 运行在 `wobus` 用户会话；两者无法直接共享桌面 IPC，需通过 Orca 原生回环配对跨账户通信：

1. **创建专用问答空工作区**（在 `wobus` 会话执行一次，隔离仓库代码与私有文件）：
   - 在本机建立专用空目录（如 `C:\Users\wobus\orca-ask-ai-sandbox`）并添加到 Orca 文件夹工作区，通过 `orca worktree list --json` 记录其选择器（如 `folder:<id>` 或 `path:C:/Users/wobus/orca-ask-ai-sandbox`）。
2. **仅回环配对获取配对码**（在 `wobus` 会话执行一次）：
   ```powershell
   orca pair --address 127.0.0.1 --json
   ```
   - 仅绑定/拨号回环地址 `127.0.0.1`，并在 Windows 防火墙确认未向公网/局域网暴露 Orca 监听端口（不传 `--grant-desktop-control`）。
   - 如需吊销或轮换，在 `wobus` 会话执行 `orca pair --address 127.0.0.1 --rotate --json` 或 `orca pair devices` / `orca pair revoke <id>`。
3. **在 `WAO-Runtime` 私有环境变量中启用 Orca 模型池**（不写入 Git）：
   ```powershell
   WAO_AI_LOCAL_NOTES_PROVIDER=orca
   WAO_AI_ORCA_EXECUTABLE=orca
   WAO_AI_ORCA_PAIRING_CODE=<第 2 步获取的 orca://pair?... 配对码>
   WAO_AI_ORCA_WORKTREE=<第 1 步获取的专用空工作区选择器>
   ```
   重启 `WAO-Runtime` 后，访问 `GET /api/assistant/ask-models` 验证返回 `healthy: true` 与多厂商模型列表。
4. **一键回滚至原 Codex 通道**（无需改代码或重启 Orca）：
   - 将 `WAO-Runtime` 环境变量修改为单行配置并重启服务：
     ```powershell
     WAO_AI_LOCAL_NOTES_PROVIDER=codex
     ```

## 会话读回执与在线状态

登录成员请求 `GET /api/conversations` 时，响应中的 `people` 按会话提供成员的 `joinedSeq` 和 `readSeq`。对自己发出的第 `seq` 条消息，只计算同会话中 `joinedSeq < seq` 的其他成员。`readSeq >= seq` 表示已读。撤回的消息不显示回执。

开启共享时，仅统计与返回**电脑端**（`mac` / `windows`）和**手机端**（`ios` / `android`）两类原生客户端的在线状态，不再统计、广播或展示网页（`web`）在线。响应中的 `activityByMember`、兼容旧客户端的布尔值 `onlineByMember` 以及详细在线状态 `presenceByMember`（包含 `online`、`activity`、仅含电脑/手机的 `devices`、`onlineSince`、`previousOnlineAt`、`lastOnlineAt`、`lastPlatform`）仅包含已有私聊的对方。状态按各窗口有效信号取优先级最高的一项，依次为 `WAO`（前台 1 分钟内有操作）、`COMPUTER`（电脑 1 分钟内有操作）、`MOBILE`（手机在线）、`IDLE`（空闲 1 至 5 分钟）、`AWAY`（锁屏、息屏或空闲至少 5 分钟）、`ONLINE`（只确认在线）、`OFFLINE`（无有效信号）。除 `OFFLINE` 外均算在线。Mac 端请求自动携带 `X-WAO-Client-Platform: mac`；iPhone 在前台请求 `GET /api/conversations?client=ios`（携带 `X-WAO-Client-Platform: ios`）续期，只有 `FULL` 模式会显示手机在线，其余模式沿用原有可见范围。隐藏状态或无法读取时省略对应键，客户端按未知处理。状态不表示消息已读。

登录成员通过 `/api/conversations/presence` 管理自己的共享范围。以下请求都返回当前的 `{mode, revision}`，不新增 MCP 或 CLI 授权。

- `GET` 读取设置，默认 `FULL`（共享 WAO 和电脑活跃状态），初始版本为空字符串。`WAO` 仅共享 WAO 使用情况，`ONLINE` 仅共享在线与否，`HIDDEN` 关闭共享。
- `PUT` 提交 `{member, mode, revision}`。成员须与登录身份一致，并发修改冲突后重新读取。变更范围后旧版本的活跃信号失效。
- `POST` 提交 `{member, window, state, revision}`（可选 `deviceId`、`platform`）。窗口使用临时 UUID，状态不含 `OFFLINE`。桌面端与手机端状态变化时上报，稳定时每 20 秒续期，50 秒过期。版本过期时仅返回新设置。Mac 端在本机将系统空闲时间换算为状态，不上传操作内容或具体空闲时长。纯浏览器会话不再上报在线状态心跳（`/api/conversations/events` SSE 实时消息与数据同步通道保持正常）；服务端对旧版/缓存浏览器仍发来的 `web` 在线心跳与 `/api/conversations/presence/offline` 信号保持向后兼容静默忽略（返回 200 成功响应，不计入在线设备、不影响 `onlineSince` 与 `lastPlatform`）。

## 聊天「分支回复」（`chat-branch-v1`）

0 新建表、0 新建 `im_room` 房间（Flyway `V263__im_message_branch_thread.sql` 仅在 `im_message` 增加 1 可空列 `thread_root_seq BIGINT NULL` 与复合索引 `idx_im_message_room_thread (room_id, thread_root_seq, seq)`）。所有主聊查询（消息列表、`pageStamp`、未读统计、会话最后一条预览、提及筛选与主聊近期上下文）严格过滤 `thread_root_seq IS NULL`，分支消息绝不污染主聊流。未新增工作区令牌、MCP 或 CLI 权限。

- **单层扁平约束**：分支目标根消息 `threadRootSeq` 必须存在于当前 `roomId`、对当前成员可见、未撤回且本身满足 `thread_root_seq IS NULL`；对分支内消息再次发起子分支或读取子分支统一返回 HTTP `400`。
- **主聊消息 DTO 扩展（向后兼容）**：`Message` 新增可选字段 `threadRootSeq?: number | null` 与 `threadSummary?: ThreadSummary | null`。仅当 `replyCount > 0 || generating` 时返回 `threadSummary`，普通无分支消息为 `null`：
  ```json
  {
    "rootSeq": 6023,
    "replyCount": 4,
    "participantNames": ["娃哥（分身）", "娃哥"],
    "latestReplyAt": "2026-12-30T17:18:00",
    "boundTwinBotId": "bot-id-or-null",
    "boundTwinName": "娃哥（分身）",
    "boundAi": false,
    "generating": false
  }
  ```
- **`GET /api/conversations/{id}/threads/{rootSeq}/messages?before=&limit=50`**：权限复用 `ConversationService.access(me, id)`，按时间正序分页返回 `{ rootMessage, originQuestion?, messages[], hasMore, threadSummary, reactions[], attachments[], conversions[], aiAsks[] }`。当根消息为 ✨分身 / ✨AI 首答卡且存在可见原提问时，`originQuestion` 返回对应原提问消息。
- **`POST /api/conversations/{id}/messages`（及 `POST /api/conversations/{id}/files`）**：向后兼容新增可选字段 `threadRootSeq`、`autoContinueTarget`（`'twin' | 'ai' | 'none'`）、`autoContinueTwinBotId`、`alsoSendToMain?: boolean`、`includeRecentContext?: boolean`。`autoContinueTarget='twin'` 或 `'ai'` 时免重复 `@` 直接路由至对应数字分身或 `WAO AI`；为 `'none'` 时仅发送普通分支人工消息（正文手敲 `@分身` 仍可唤醒）。当 `threadRootSeq != null && alsoSendToMain == true` 时，同事务额外向主聊写入一条 `thread_root_seq = NULL`、`reply_seq = threadRootSeq` 的精简引用同步消息（0 新建话题房）。主聊 `@分身` 默认 `includeRecentContext = false`（0 上下文），显式传 `true` 时后端硬夹紧附带最近 `≤5` 条主聊上下文（分支内严禁拉取主聊上下文）。
- **`POST /api/conversations/{id}/messages/{seq}/ask-ai`**：`AskAiRequest` 同步支持可选 `threadRootSeq` 与 `includeRecentContext?: boolean`（缺省 `false`，仅主聊生效且硬夹紧 `≤5` 条）；若目标消息本身处于分支内亦自动继承其 `threadRootSeq`，`ChatAskAiService` 严格仅装载本分支上下文，回答落入同一 `thread_root_seq`。
- **数字分身 100% 纯净分支上下文隔离**：`GroupOrcaTwinService` 在触发消息满足 `thread_root_seq != null` 时严禁调用 `selectRecentGroupContext`，严格按顺序仅装载 `[原提问 Q（若根为分身/AI 首答卡）] + [根消息 R] + [本分支内按 seq 升序近期消息（≤20 条）]`，并仅在同分支内继承 `previousChatId`，回答与状态演化均落入同一 `thread_root_seq`。
- **SSE 增量事件（复用 `GET /api/conversations/events`）**：
  - `thread_message`：`{ roomId, rootSeq, message, attachments?, aiAsk?, action, version }` — 仅实时刷新打开的对应分支抽屉/页面，绝不写入主聊流；
  - `thread_summary`：`{ roomId, rootSeq, threadSummary, title?, version }` — 实时更新主聊中该根消息正下方的摘要胶囊计数、参与人、标题与 `generating` 呼吸态；
  - `thread_read`：`{ roomId, rootSeq, memberId, readSeq, version }` — 广播分支独立已读游标推进；
  - `thread_organized`：`{ roomId, rootSeq, memberId, completed, archived, pinned, muted, flagged, manualUnread, readSeq, version }` — 仅推送给操作人本人多端连接。

## 聊天「分支回复」收件箱、已读与完成归档扩展（`chat-branch-v2`）

在 `chat-branch-v1` 基础上 100% 向后兼容增量演进（Flyway `V268__im_thread_inbox_and_read_state.sql` 新增 `im_thread_state` 与 `im_thread_participant`，0 改 `im_room`，**严禁**往 `Inbox.rooms` 写入伪造分支房间，确保旧版 `wao-ios` `Room.isGroup` 0 破坏）。迁移时幂等回填存量分支快照，并将现有可见成员的 `im_thread_participant.read_seq` 初始化为 `thread.last_seq`，上线瞬间 0 历史未读红点，新回复准确产生未读。未新增工作区令牌、MCP 或 CLI 权限。

- **`GET /api/conversations` 增量字段 `Inbox.threads: ThreadInboxItem[]`**：
  - 返回全部当前成员可见且 `replyCount >= 1` 的活跃分支（按 `pinned DESC, updatedAt DESC, roomId ASC, rootSeq DESC` 排序），并纳入 `inboxStamp()` 保持强 ETag / 304 精准命中。
  - 每条 `ThreadInboxItem` 字段：
    `{ roomId, roomTitle, roomDirect, rootSeq, rootAuthor, rootPreview, title?, lastSeq, replyCount, latestPreview, latestSenderName, updatedAt, readSeq, unread, manualUnread, pinned, muted, flagged, completed, archived, relatedToMe, boundTwinName?, boundAi, generating }`。
  - `relatedToMe` 为 `true` 当且仅当本人为根消息作者、在该分支回复过、在该分支被 `@` 提及，或存在显式 `im_thread_participant` 的置顶/标记/手动未读；前端主列表默认过滤 `roomDirect || relatedToMe`，「分支」分组可切看全部群分支。
  - 「完成」与「归档」分两档：`completed` 基于 `completed_seq >= last_seq`，收到新回复 `last_seq > completed_seq` 时自动重开（`completed = false`）；`archived` 为彻底静音收纳，收到新回复仍保持 `archived = true`，仅显式恢复后退出归档。
- **`GET /api/conversations/{id}/threads/{rootSeq}/messages` 增量字段**：
  - `ThreadPage` 新增可选字段：`title?: string | null`、`participants: ThreadParticipantReadDto[]`（`{ memberId, name, joinedSeq, readSeq }`，群聊仅计分支回复参与者 + 根消息作者 + 分支内被 `@` 真人成员，私聊含双方真人成员，严格排除 Bot/数字分身）、`completed`、`archived`、`pinned`、`muted`、`flagged`。
  - `ThreadSummary` 新增可选字段：`latestSeq`、`unread`、`completed`、`archived`。
- **`PUT /api/conversations/{id}/threads/{rootSeq}/read/{seq}`**：单调递增更新当前成员在该分支的 `read_seq = GREATEST(read_seq, seq)`，清除 `manual_unread = FALSE`，并广播 SSE `thread_read`。
- **`PATCH /api/conversations/{id}/threads/{rootSeq}/organization`**：请求体 `{ completed?, archived?, pinned?, muted?, flagged?, unread? }`；标记 `completed = true` 或 `archived = true` 时同步推进 `read_seq = thread.last_seq` 并清 `manual_unread = FALSE`，推送 SSE `thread_organized` 给操作人本人连接。
- **`PATCH /api/conversations/{id}/threads/{rootSeq}/meta`**：请求体 `{ title }`（去首尾空格，`<= 40` 字，空串清空为 `null`；超长返回 HTTP `400`），推送 SSE `thread_summary`。
- **同批修复 3 处既有缺陷**：
  1. `alsoSendToMain = true` 附带图片/文件发送时，同步复制主附件与扩展附件到主聊 `mainSyncSeq`，主聊不丢图；
  2. SSE `thread_message` 补齐 `attachments` 列表；编辑、撤回或软删除分支消息时同步刷新 `im_thread_state` 并补发 `thread_message` / `thread_summary` 实时增减计数；
  3. 父会话 `completed` 改为对比主聊最新非分支可见消息序号（`thread_root_seq IS NULL AND NOT deleted`），避免分支 `advanceSeqOnly()` 误重开已完成父会话。

## 聊天「正在输入中」实时状态（`typing-v1`）

服务端通过纯内存 `ConversationTypingService`（`ConcurrentHashMap`，TTL 固定 `6000ms`，0 数据库表与 0 数据库写入，读写惰性清理过期条目并辅以轻量定时清理）维护各会话的实时输入状态。未新增工作区令牌、MCP 或 CLI 权限。

- `POST /api/conversations/{id}/typing`：成员登录态提交 `{ "typing": true | false }`（缺省或非布尔返回 HTTP 400）。未登录返回 `401`；非该会话成员、已退出或会话不存在返回 `404`。自聊（`isSelfChat=true`）静默返回 HTTP `200` `ApiResponse<{ roomId, typing: false, expiresAt: 0 }>`，不落内存也不广播。正常会话返回 `ApiResponse<{ roomId, typing, expiresAt }>`（`expiresAt` 为 Unix 毫秒时间戳，`typing=false` 时为 `0`），并向同会话其他成员（严格排除发送者本人）广播 SSE `typing` 事件。
- `GET /api/conversations/{id}/typing`：供禁用 SSE 的 Mac 原生协议（`tauri://`、`wao://`、`waochat://`）在前台活跃且窗口聚焦可见期间每 `2000ms` 轮询兜底（失焦、隐藏、切换会话或卸载立即停止）。鉴权与成员校验同上，自聊返回 `typers: []`，正常会话清理过期条目并严格排除当前登录者本人，返回 `ApiResponse<{ roomId, typers: [{ memberId, memberName, expiresAt }] }>`。
- SSE 事件（复用 `GET /api/conversations/events`）：事件名 `typing`，Data JSON 为 `{ "roomId", "memberId", "memberName", "typing": true|false, "expiresAt": <epochMs> }`，严格仅投递给 `roomId` 内其他成员。
- 发消息即时清除：成员在非自聊会话成功发出新消息（含普通/附件消息、结构化 `meta_json` 消息与任务评论提及）提交事务后，服务端立即清除 `(roomId, senderId)` 的内存输入态；若此前存在未过期的 typing 记录，立即向同会话其他成员广播 SSE `typing`（`typing: false, expiresAt: 0`）。
- 会话列表透出（`GET /api/conversations`）：响应 `ApiResponse.data` 为 `Inbox` 对象，附加可选字段 `typingByRoom: Record<string, Array<{ memberId, memberName, expiresAt }>>`（仅包含当前有非本人活跃输入者的会话，无活跃输入时返回 `{}`），向后兼容旧客户端并参与 ETag 计算。前端发送侧首字立即上报、持续输入每 `3000ms` 节流续期，停顿 `3500ms` / 清空 / 发消息 / 切会话 / 失焦 / 隐藏 / `beforeunload` / `pagehide`（`keepalive: true`）或卸载时清除；接收侧为每条 `(roomId, memberId)` 维护 `6500ms` 本地安全兜底过期计时器，收到该成员新消息即清除并始终排除当前登录者本人。

## 聊天富文本与 Markdown 渲染协议（`chat-richtext-md-v1`）

完全复用既有 `im_message.body` 与 `im_message.rich_body` 字段（0 数据库迁移），不新增接口路径，也不扩展工作区令牌、MCP 或 CLI 权限。

- **纯 Markdown 消息**：`body` 原样保留原始 Markdown 符号（一字不差），`rich_body` 留空；各端渲染层命中严格防误判规则时渲染清晰排版，普通单行聊天（如 `- 好的`、`1. 先这样`、`---`、`foo_bar_baz`）按原文展示。
- **富文本消息安全白名单清洗**：发送（`POST /api/conversations/{id}/messages`、`POST /api/conversations/{id}/files`）、编辑（`PATCH /api/conversations/{id}/messages/{seq}`、`POST /api/conversations/{id}/messages/{seq}/images`）、转发（复用发送接口）与群 Webhook 通知（`notifyBot`）全链路在服务端统一经 `ChatRichBodySanitizer` 按 `chat-richtext-md-v1` 白名单清洗后入库：
  - **允许标签**：`p, br, span, strong, b, em, i, u, s, h1, h2, h3, ol, ul, li, blockquote, code, pre, hr, a`。
  - **允许属性**：`href`（仅 `<a>` 标签且仅允许 `^https?://`）、`data-chat-emoji`（仅 `<span>`）、`data-chat-attachment`（仅 `<span>` 且仅纯数字索引，保留 `#1` 图片芯片）、`data-chat-attachment-key`（仅 `<span>`）、`aria-label`、`data-chat-size`（仅枚举 `sm | md | lg`）、`data-chat-color`（仅枚举 `gray | red | orange | green | blue | purple`）。
  - **严格剥离**：任意 `style`、`script`、`iframe`、`svg`、`object`、`embed`、`on*` 事件属性、`javascript:` / `data:` / `vbscript:` 协议、非法枚举值及白名单外标签与属性；若清洗后为空则不写入 `rich_body`。

## 私聊喝水状态

登录成员向 `POST /api/conversations/{id}/water` 提交 `{member}`。服务端校验成员与当前登录身份一致、属于有效私聊，在会话锁内用服务端时间更新本人在该私聊的记录，返回 Unix 毫秒时间戳。同一成员在同一私聊中每 5 分钟可记录一次。冷却期内重复提交返回 HTTP 409，保留原时间，客户端刷新会话且不重复发送喝水消息。该接口只更新时间，不改变已读位置。`GET /api/conversations` 的 `people[].lastWaterAt` 为同一时间戳，零表示从未记录。时间字段只保留最近一次。网页和 Mac 在「我喝水了」请求成功后，向原私聊的发送队列加入一条普通喝水消息，发送失败沿用原 nonce 重试。对方首次在前台看到此消息时播放水滴效果，播放记录按本地账号、成员和会话隔离。选择减少动态效果时仅显示消息。「提醒喝水」单独发送提醒，不改变记录。两项操作都独立于个人工作节律和飞书通知。未新增工作区令牌、MCP 或 CLI 权限。

## 私聊就位与下线状态

登录成员向 `POST /api/conversations/{id}/ready` 提交 `{member}`。服务端校验成员与当前登录身份一致、属于有效私聊，在会话锁内用服务端时间更新本人在该私聊的 `im_participant.last_ready_at`，返回 Unix 毫秒时间戳。同一成员在同一私聊中每 5 分钟可记录一次；冷却期内重复提交返回 HTTP 409，保留原时间，客户端刷新会话且不重复发送就位消息。该接口只更新时间，不改变已读位置。`GET /api/conversations` 的 `people[].lastReadyAt` 为可空 Unix 毫秒时间戳，`null` 表示从未记录。网页和 Mac 在「我就位了」请求成功后，向原私聊发送队列加入消息 `[就位] 我就位了，进入 AI Building 状态！`（发送失败沿用原 nonce 重试）。「提醒就位」单独发送附带对方上次就位时间与距今间隔的提醒消息，含 10 秒防连点冷却，不修改双方就位时间。

登录成员向 `POST /api/conversations/{id}/offline` 提交 `{member}`，权限与会话校验规则与 `/ready` 一致，在会话锁内用服务端时间更新本人在该私聊的 `im_participant.last_offline_at` 并返回 Unix 毫秒时间戳。`/offline` 与 `/ready` 各自维护独立的 5 分钟冷却（互不阻塞，可随时在「我就位了」与「我下线了」之间切换）；连续重复提交 `/offline` 返回 HTTP 409 并保留原时间，客户端刷新会话、提示中文冷却文案且不重复发送消息。`GET /api/conversations` 的 `people[].lastOfflineAt` 为可空 Unix 毫秒时间戳，`null` 表示从未记录。网页和 Mac 在「我下线了」请求成功后，向原私聊发送队列加入消息 `[下线] 我下线了，收工休息啦～`（经既有发送链路触发 APNs 推送，发送失败沿用原 nonce 重试）。顶栏按 `lastReadyAt` 与 `lastOfflineAt` 中更近的时间展示对方与自己的最新状态。未新增工作区令牌、MCP 或 CLI 权限。

## 私聊伴随摄像头与共享屏幕信令（2026-12-29；2026-12-30 接入 LiveKit SFU 与 `direct-call-v1` 通话记录）

仅双人私聊可用，服务端只在内存中保存状态，不新增数据表与 Flyway 迁移。`GET /api/conversations/{id}/media/state` 返回 `{roomId, participants, iceServers, signalCursor, transportMode, callId?, startedAt?}`；`POST /api/conversations/{id}/media/presence` 提交 `{sessionId, cameraOn, screenOn, audioOn, watching, forceTakeoverScreen?}`，每 10 秒续期，30 秒过期。对方正在共享屏幕时返回 HTTP 409。`POST /api/conversations/{id}/media/signal` 提交 `{fromSessionId, toMemberId, toSessionId?, kind, payload}`，`kind` 可为 `offer`、`answer`、`ice`、`reaction` 或 `bye`，`payload` 不超过 64KB。

### `direct-call-v1` 跨端通话记录协议与 SSE `state` 扩展（0 新表）

- **SSE `direct-media` `state` 与 REST `/media/state` 扩展字段**：
  - `callId`：当前双人私聊存在活跃通话时为唯一 UUID 字符串，无活跃通话时为 `null`（JSON 中省略，客户端统一归一化为 `null`），供前端按 `callId` 去重跨房间通知与绑定实时气泡。
  - `startedAt`：当前活跃通话开始时间戳（UTC epoch 毫秒），无活跃通话时为 `null`（JSON 中省略）。
- **消息流 `im_message.meta_json` 结构（复用既有 `meta_json` 列，输出于消息的 `meta` 字段）**：
  ```json
  {
    "kind": "direct_call",
    "version": 1,
    "callId": "uuid",
    "mode": "video | audio | screen",
    "status": "active | ended | canceled",
    "startedAt": 1798620000000,
    "endedAt": 1798620846000,
    "durationSec": 846,
    "peerJoined": true,
    "initiatorId": "memberId"
  }
  ```
- **服务端单条消息原地更新生命周期（绝不刷屏）**：
  1. 双人私聊从空闲首次进入活跃态（任意成员开启 `audioOn` / `cameraOn` / `screenOn`）时生成唯一 `callId` 与 `startedAt`，以发起人身份按 `nonce = "dcall-" + callId` 幂等写入 **1 条** `im_message`（兜底 `body` 为 `视频通话中` / `语音通话中` / `共享屏幕中`）并广播 `message_updated` SSE。
  2. 同一 `callId` 内发生模式升级（优先级 `screen > video > audio`，关闭摄像头切回纯语音或仍有成员在线时**绝不降级**或误结束）或对方加入（`peerJoined = true`）时，原地更新同一条消息的 `meta_json` 与 `body` 并广播 `message_updated`。
  3. 全员挂断或 `sweepExpired()` 心跳超时回收时，计算 `endedAt` 与 `durationSec`，原地定格同一条消息：
     - 双方均曾加入（`peerJoined = true`）：`status = "ended"`，兜底 `body` 为 `通话时长 MM:SS`（若最高模式为 `screen` 则为 `共享屏幕 MM:SS`）；
     - 仅发起人独自开启（`peerJoined = false`）且 `durationSec >= 5`：`status = "ended"`，兜底 `body` 为 `伴随视频 MM:SS` / `伴随语音 MM:SS` / `共享屏幕 MM:SS`；
     - 仅发起人独自开启且 `durationSec < 5`：`status = "canceled"`，兜底 `body` 为 `已取消`。
     并广播 `message_updated` 通知双端刷新消息气泡与会话列表预览。

`transportMode` 取值为 `"livekit"` 或 `"p2p"`：当且仅当服务端配置 `wao.media.livekit.enabled=true` 且 `url`、`api-key`、`api-secret` 均非空时返回 `"livekit"`，否则默认返回 `"p2p"` 平滑回退旧 P2P 链路。无论哪种模式，均完整保留房间伴随状态广播、未入房顶栏轻提示（「对方正在共享屏幕 [查看]」）与空闲零 WebRTC 连接开销。

### LiveKit SFU 动态令牌签发

- `POST /api/conversations/{conversationId}/media/livekit-token`：登录成员为双人私聊申请短期 LiveKit AccessToken（标准 HS256 JWT）。
- 权限校验：未登录返回 HTTP 401；非该会话活跃成员或无效会话返回 HTTP 403（`errorCode: "livekit_forbidden"`，防 IDOR）；群聊、自我对话或话题房返回 HTTP 400。
- 服务未就绪：未启用或配置不完整时返回 HTTP 503（`code: 50300`，`data.errorCode` 为 `"livekit_disabled"` 或 `"livekit_not_configured"`），响应与日志均不透出 `api-secret`。
- 返回 `ApiResponse<T>`，载荷为 `{ url, token, roomName, identity, expiresAt }`，其中 `roomName` 固定为 `wao-dm-<conversationId>`，`identity` 为当前成员 `userId`，`expiresAt` 为 UTC 毫秒时间戳；JWT claims 含 `iss = apiKey`、`sub = userId`、`name = displayName`、`nbf`、`exp` 与 `video: { roomJoin: true, room: "wao-dm-<conversationId>", canPublish: true, canSubscribe: true, canPublishData: true }`。

### 网关 LiveKit WebSocket 反向代理（`wao-gateway`）

- 路由前缀：`/livekit-rtc/**` → `wao.media.livekit.upstream-url`（默认 `http://127.0.0.1:7880`），优先级高于普通业务路由与 SPA 回退，不经由 WAO Cookie/Session 登录拦截器（由 LiveKit 上游校验签名 HS256 JWT `access_token`）。
- 转发前通过 `StripPrefix=1` 剥离 `/livekit-rtc` 前缀：外部 `wss://wao.wayuwa.cn/livekit-rtc/rtc?access_token=...` 与 `/livekit-rtc/rtc/validate?...` 分别到达上游 `/rtc?...` 与 `/rtc/validate?...`。
- 透传 `Upgrade`、`Connection`、`Sec-WebSocket-Protocol`、查询参数与 `X-Forwarded-*` 头，禁用长会话响应超时切断（`response-timeout-ms = -1`），单帧上限默认 `1048576` 字节。自建 LiveKit Server 时将业务端 `WAO_MEDIA_LIVEKIT_URL` 指向 `wss://wao.wayuwa.cn/livekit-rtc` 即可复用现有 443 入口；切换 LiveKit Cloud 仅需修改业务端 `url / api-key / api-secret` 三项配置。

### LiveKit SFU 配置项与环境变量

| 模块 | 配置键 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `wao-server` | `wao.media.livekit.enabled` | `WAO_MEDIA_LIVEKIT_ENABLED` | `false` | 是否启用 LiveKit SFU（关闭时平滑回退 `p2p`） |
| `wao-server` | `wao.media.livekit.url` | `WAO_MEDIA_LIVEKIT_URL` | 空 | 客户端连接的 LiveKit 信令入口（`wss://...`） |
| `wao-server` | `wao.media.livekit.api-key` | `WAO_MEDIA_LIVEKIT_API_KEY` | 空 | LiveKit API Key（写入 JWT `iss`） |
| `wao-server` | `wao.media.livekit.api-secret` | `WAO_MEDIA_LIVEKIT_API_SECRET` | 空 | LiveKit HS256 签名密钥（仅服务端持有，零透出） |
| `wao-server` | `wao.media.livekit.token-ttl-seconds` | `WAO_MEDIA_LIVEKIT_TOKEN_TTL_SECONDS` | `900` | AccessToken 有效期（秒） |
| `wao-gateway` | `wao.media.livekit.upstream-url` | `WAO_MEDIA_LIVEKIT_UPSTREAM_URL` | `http://127.0.0.1:7880` | `/livekit-rtc/**` 代理上游 LiveKit Server 地址 |
| `wao-gateway` | `wao.media.livekit.connect-timeout-ms` | `WAO_MEDIA_LIVEKIT_CONNECT_TIMEOUT_MS` | `10000` | 上游建连超时（毫秒） |
| `wao-gateway` | `wao.media.livekit.response-timeout-ms` | `WAO_MEDIA_LIVEKIT_RESPONSE_TIMEOUT_MS` | `-1` | 响应超时（`-1` 禁用切断以适配长伴随会话） |
| `wao-gateway` | `spring.cloud.gateway.httpclient.websocket.max-frame-payload-length` | `WAO_MEDIA_LIVEKIT_WS_MAX_FRAME_BYTES` | `1048576` | WebSocket 单帧最大负载（字节） |

`signal` 与 `takeover` 通过 SSE `direct-media` 推送，并同时写入接收方的内存信箱。信箱使用全局递增的 `data.seq`，单成员最多保留 200 条，60 秒后过期。Mac 原生协议（`tauri:`、`waochat:`）不连接 SSE；会缓冲响应的代理也可能使 SSE 不可达。这些客户端在开启或观看期间调用 `GET /api/conversations/{id}/media/signals?after={cursor}` 补拉，响应为 `{roomId, cursor, events, state}`。`events` 与 SSE 事件结构相同，只包含发给当前成员且属于该私聊的条目；不传 `after` 时只返回当前游标。客户端从 `presence` 响应中的 `signalCursor` 开始补拉，并按 `seq` 与 SSE 去重。非成员访问返回 404。

`iceServers` 默认依次包含 `stun:stun.miwifi.com:3478`、`stun:stun.qq.com:3478`、`stun:stun.chat.bilibili.com:3478` 和 `stun:stun.l.google.com:19302`。设置 `WAO_WEBRTC_STUN_URLS` 后，服务端使用该值替换默认列表。对称 NAT、CGNAT 或拦截 UDP 的代理/TUN 环境需要部署 TURN，并配置 `WAO_WEBRTC_TURN_URLS`；凭据优先使用 `WAO_WEBRTC_TURN_SHARED_SECRET`，服务端按 coturn `use-auth-secret` 方式为每个成员签发临时凭据：`username = 过期秒:wao-成员ID`，`credential = Base64(HMAC-SHA1(secret, username))`，有效期由 `WAO_WEBRTC_TURN_TTL_SECONDS` 设置，默认 3600 秒。也可以改用静态 `WAO_WEBRTC_TURN_USERNAME` 与 `WAO_WEBRTC_TURN_CREDENTIAL`。真实密钥只放在服务器私有环境中。未新增工作区令牌、MCP 或 CLI 权限。

## 查词与个人单词本

网页、Mac 工作区、独立消息窗和跨应用查词窗使用登录会话。服务端从会话取得个人账号，响应沿用 `ApiResponse<T>`。查词不限于某个项目或组织。词本搜索不在 URL 传关键词。V232 新增个人词条与操作回执，已退役的单词本不参与迁移。

| 接口 | 请求和结果 |
| --- | --- |
| `POST /api/lookup` | 提交 `{ requestId, text, target, translateOnly, question?, context? }`。每次主动查询使用新 UUID，重试复用。原文最多 4000 字，目标为 ZH 或 EN。追问最多 500 字，可主动附上 1000 字以内的原句。返回 `{ answer, word, pending }`。 |
| `POST /api/lookup/{requestId}/retry` | 自动收录失败时仅补写同一账号的词条。优先核对持久化回执，进程内失败结果最多保留 10 分钟的重试资格。过期或服务重启且没有回执时需重新查询。 |
| `POST /api/lookup/bookmark` | 手动收录 `{ requestId, text, answer }`。复用查询 UUID，原文最多 4000 字，译文最多 16000 字。返回本人词条，不再次调用模型。V234 扩大原文及释义列。 |
| `POST /api/wordbook/search` | `{ search, frequent, mastered?, page }`。检索本人的单词和释义，按最近或高频降序，学习状态不传时返回全部，页码从 0 开始，每页最多 50 条。 |
| `PATCH /api/wordbook/{id}` | `{ mastered, revision }` 标记已掌握或恢复学习。 |
| `DELETE /api/wordbook/{id}?revision=…` | 移除本人词条。修改与移除均检查版本，冲突后刷新再操作。 |

词条字段为 `id, term, meaning, hits, mastered, revision, firstSeen, lastSeen`。默认自动收录模型识别出的英文单词和普通短语，最多 8 个词、160 字。关闭自动收录时客户端使用 `translateOnly`。同一账号重复查询复用简释并递增次数。相同请求重试只计一次。整句、强制翻译、追问和打开已有词条都不增加次数。用户主动保存可将整句及译文加入单词本。不会自动保存消息上下文、来源或追问历史。仅使用登录会话，未向工作区 MCP 或 CLI 令牌开放。

管理员通过 `GET /api/settings/deepseek-policy` 查看共享预算和按用途统计的当日用量。`PUT` 提交完整 policy，包含读取到的 `revision` 和独立的 `lookupEnabled`。版本过期或缺失时返回冲突，需重新读取并确认。V233 默认关闭查词付费权限，既有问答设置保持不变。仅管理员会话可操作，未增加 MCP 或 CLI 权限。

新词、翻译与追问使用已启用的文本模型 API 账号及独立的 `LOOKUP` 用途，受总开关和每日共享额度限制。复用个人单词本释义和补写不调用模型。无账号或用途未授权时明确提示，不转交持久化任务队列。独立消息窗和查词窗只新增查词与补写请求，不开放词本列表与管理操作。工作区 MCP 和 CLI 没有新增授权。

## 待办自然语言 AI 异步解析与执行（2026-12-04）

浏览器登录会话可调用以下接口提交自然语言任务创建/更新指令并追踪后台执行状态；默认 `autoApply=true` 在 AI 完成后于独立事务内经既有 `TaskService`、`TaskLabelService` 与 `TaskChangeStream` 自动落库，仅在 `UPDATE` 遇到并发版本冲突时暂停为 `CONFLICT` 交由用户核对：

- `GET /api/task-nl/jobs`：返回当前登录成员最近 15 条解析与自动执行作业（按创建时间倒序）。
- `POST /api/task-nl/jobs`：接收 `{requestId, mode, instruction, taskId?, subId?, defaultProjectId?, aiCapabilityId?, autoApply?}`。`requestId` 为 32 位小写十六进制幂等键，`mode` 为 `CREATE | UPDATE`，`instruction` 最多 4000 字，`autoApply` 默认 `true`。`UPDATE` 模式强制校验目标任务与子任务可见权限，并保存提交时刻的 `base_edit_version`；同一成员相同 `requestId` 与内容重复提交返回同一任务，内容变更返回 409。返回 `{id, status, mode, taskId, subId, instructionPreview, capabilityId, capabilityLabel, summary, error, createdAt, finishedAt, appliedResult, createProposal, updateProposal}`。
- `GET /api/task-nl/jobs/{id}`：仅返回当前成员自己的作业状态（`QUEUED | RUNNING | APPLIED | CONFLICT | SUCCEEDED | FAILED | DISMISSED`）及执行摘要/提案。
- `POST /api/task-nl/jobs/{id}/resolve`：接收 `{action: "APPLIED" | "DISMISSED"}`，将处于 `CONFLICT` 的作业标记为已人工应用或已忽略；状态不匹配时返回冲突错误。

能力说明见 [待办自然语言 AI 规范](specs/task-nl-ai-2026-12-03.md)。V219 为 `task_nl_job` 增量补充异步执行字段，保留既有数据。本功能不新增工作区 MCP 工具或 CLI 命令，不扩展既有工作区令牌权限。

## 草图存入知识库

登录成员调用 `POST /api/drawings/{id}/knowledge`，请求体示例为 `{"kbId":"kb1","folderId":"folder1","revision":5}`。传入最近一次保存确认的画布版本。服务端锁定本人的有效草图，校验目标知识库和目录，在同一事务中创建画板文档并关联原草图，返回 `ApiResponse<DocDto>`。原画布编号、版本和历史保持不变。关联后访问权限及回收流程跟随知识库。

同一位置重复提交返回既有文档。版本过期、已关联到其他位置或归档时返回冲突，目标不可访问、原件不属于当前成员或目录不匹配时拒绝。小记复制沿用 `POST /api/docs`，创建独立文档。

## 拍照转草图（2026-11-20）

登录后使用 `POST /api/reference-images` 上传照片，再调用 `POST /api/drawings/photo-jobs` 传入 `referenceId` 和 `requestId`。两个标识都是 32 位小写十六进制字符串。服务只接受当前成员的照片，同一成员和请求号重复提交返回同一任务。

`GET /api/drawings/photo-jobs/{id}` 返回 `id`、`status`、`result`、`message`。状态为 `queued`、`running`、`succeeded`、`failed`，识别成功时返回草图结构。任务和原图只对所属成员可见。

`POST /api/drawings` 接收可选的初始 `sceneJson`（最多 100 万字符）和 `requestId`，以当前登录成员创建个人草图并保存首个版本。相同成员重复提交同一请求号返回已创建的草图。详见 [拍照转草图](specs/drawings.md#拍照转草图)。

有浏览器会话的成员可调用 `POST /api/drawings/layout-jobs`，传入 32 位十六进制 `requestId` 和最多 65,000 字符的 `graph` JSON 字符串。结构包含 `nodes` 与 `links`，支持 2–140 个布局单元和至多 230 条连线。 `GET /api/drawings/layout-jobs/{id}` 仅返回当前成员的整理任务，状态结构与照片识别相同。模型结果只给出方向、分区、主线标识和分析说明。接口不写入草图。详见 [AI 整理已有画板](specs/drawings.md#ai-整理已有画板)。

## 空白知识库

`POST /api/kbs` 创建空白知识库，返回 `folders: []`。使用 `POST /api/kbs/{id}/folders` 指定名称创建首个分组，再将分组 ID 用于创建文档、表格或画板。已有分组保持不变。工作区 MCP 的 `create_knowledge_base` 和 `create_folder` 分别校验授权。旧版 Mac 已离线创建并携带旧目录编号的知识库在首次同步时沿用原目录映射，保证待上传文档有归属。

## 知识库个人清单

浏览器和 Mac 复用成员偏好接口 `GET /api/preferences/knowledge-hidden-v1` 和 `PUT /api/preferences/knowledge-hidden-v1`。字段 `value` 为共享知识库 ID 数组的 JSON 字符串，空数组表示全部显示。移除和恢复只改变当前成员的导航偏好，不改变知识库权限、文档或回收站。删除整库仍由服务端校验所有者。工作区 MCP 和 CLI 的工具范围保持不变。

## 知识库归档目录（2026-11-06）

`GET /api/docs/archived?kbId={id}&catalog=true` 返回指定知识库的轻量归档目录，按归档时间倒序。标题、作者、归属、修订号、标签与页面类型保持原口径；`bodyLoaded=false`、`blocks=[]`、`content=null`、`backlinks=[]` 明确表示尚未读取正文。浏览器展开归档目录时使用此参数，打开单篇后仍调用 `GET /api/docs/{id}` 获取完整正文及反向链接。目录查询只读取该库的元数据，不加载全库正文或构建全局反链。

不传 `catalog` 或传 `catalog=false` 保留原有完整归档响应。两个模式均重新校验当前会话/工作区令牌的知识库访问权限，不能访问时返回 404；此可选响应模式不增加 MCP / CLI 能力，也不扩大已有令牌授权。

## 资源库（2026-11-06）

`GET /api/files` 和 `GET /api/images` 元数据新增只读 `byteSize`，以字节表示原文件的准确大小；图片同时返回 `contentType`、`createdAt` 和 `previewUrl`，原图仍使用 `url`。`GET /api/hosted-pages` 新增可排序的 `updatedAtIso` 和编辑版本 `revision`。字段增量兼容旧客户端；格式化的 `size/time/updatedAt` 保留。资源列表在数据库查询中限定已授权项目范围，再执行来源文档权限过滤，不载入二进制正文。

`PATCH /api/files/{id}` 接收 `{displayName, expectedDisplayName?}`。浏览器改名提交编辑开始时的原始 `displayName`：显式 `null` 匹配未设置名称，字符串按精确字节比较。名字已被其他客户端修改时返回 409，草稿保留并可读取最新名称；重复保存相同目标名称幂等。省略 `expectedDisplayName` 保持已有接口行为，删除的文件返回 404。

`GET /api/hosted-pages/publish-access` 和 `POST /api/hosted-pages` 使用工作区 Bearer 令牌时都要求 `publish_html`。限定项目的连接必须提供范围内的 `projectId`，缺失或越界返回 403。指定项目还要核对成员可见性。Mac 页面连接复用成员会话的 `POST /api/workspace-mcp/tokens` 签发，显式申请 `get_workspace_info` 和 `publish_html`。工作区 MCP 不增加发布工具，旧令牌权限不变。

`PUT /api/hosted-pages/{id}` 和 `PUT /api/hosted-pages/{id}/content` 的 multipart 新增可选 `expectedRevision`，取编辑开始时读取的非负整数版本；SQL 在写入时原子比较版本，过时返回 HTTP 409 / `code: 40900`，已删除返回 404。省略字段兼容旧调用。新建和迁移前已有页面版本为 0，每次编辑、正文替换及 AI 报告写入均原子加 1；列表和写入响应携带当前版本。只替换正文保留最新标题、后缀、图标和归属；未上传 HTML/icon 的编辑也不会写回旧正文。时间字段不承担并发校验。V208 仅新增 `hosted_page.revision BIGINT NOT NULL DEFAULT 0`，保留已有页面和正文。

`GET /api/images/{id}/preview` 对 PNG/JPEG/BMP 按需生成最长边 768px 的派生图，保留透明和 EXIF 方向；原文件不改写。进程缓存最多 24MiB、256 项，单项不超过 1MiB；命中缓存前仍验证访问权限和记录存在。GIF/WebP/SVG 保持原格式；未知或损坏的历史图片沿用原始读取兜底。私有图片及预览响应保持 `private, no-store`，公开图片沿用一小时缓存。图片正文、公开小记图片别名和托管网页图标响应通过 CSP 沙箱禁止主动脚本和外部资源加载。

浏览器新增分页、名称/来源检索、文件类型过滤、稳定排序与容量汇总；按账号和页签保留浏览条件。上传队列保留原项目归属，跨页继续、显示传输进度并等待服务端保存确认，成功后释放本机文件对象。旧客户端缺少 `byteSize` 时容量显示估算值。详细行为及验证入口见 [资源库规范](specs/resource-library.md)。本次不增加 HTTP 写入权限、工作区 MCP 或 CLI 命令，也不扩大既有令牌范围。

## 智能清单显示偏好（2026-11-06）

`GET /api/preferences/smart-list/items` 返回当前成员的清单显示选择（缺省为显示）。`PUT /api/preferences/smart-list/items/{projectId}` 接收 `{visible, expected}`，`expected` 为上次读取的空字符串、`0` 或 `1`。每个清单独立保存，存在并发修改时返回 409；重复提交已经保存的值是幂等的。偏好只影响待办工作台的所有、今天、明天和最近 7 天，不改变任务或清单的共享权限。

## 待办视图偏好与修改时间（2026-11-04）

浏览器使用已有的成员级 `GET/PUT /api/preferences/{key}` 保存待办显示偏好。键 `todo-display-v1` 记录日期、详情样式和视图同步开关；`todo-view-v1:{scope}` 按清单／筛选记录视图、分组、排序和显示开关。关闭视图同步时，视图调整仅写入浏览器。

任务响应新增只读、可空的 `updatedAt`（ISO 日期时间）。V203 记录迁移后的实际修改；尚未修改的任务按已有 `createdAt` 排序，两个时间都未知时排在最后。内嵌子事项使用所属任务的修改时间。更新请求中的 `updatedAt` 不参与保存与版本校验，工作区 MCP 与 CLI 不新增权限。

`POST /api/tasks` 的 `project` 可省略或为空，服务端统一写入空清单，并将负责人固定为当前成员。指定清单时继续检查该清单权限。浏览器新建默认展示收集箱，显式清单草稿继续恢复。

## 任务菜单操作（2026-11-03）

浏览器会话调用 `PUT /api/tasks/{taskId}/menu-operations/{operation}`，operation 为 UUID v4，正文为 `{accountId, change: {action, subId?, versions}}`。action 为 `duplicate | abandon | restore | note | task`；versions 包含受影响主任务及独立后代的编辑版本。服务端锁定项目任务、复核权限和版本，在同一事务写入整个分支与回执。响应 `{selectedId,tasks}`；相同账号和操作编号重试返回相同结果，变更请求内容返回 409。复制产生新任务/子任务编号，保留正文、附件引用和标签，重置完成状态及评论/活动历史。响应丢失时浏览器保存原请求重试，不能把旧操作改成相反动作。

`workItemType: note` 表示原清单中的笔记，沿用原任务 ID、权限和正文；没有子任务才可转换，日期清空，不参与日期视图、四象限和任务完成统计，可转换回任务。`status: 已放弃` 保留任务，在已放弃视图重新开始；批量放弃和恢复覆盖未完成分支，不重开原已完成后代。置顶属于成员偏好 `task-pins-v1`，不修改他人的排序。没有新增数据库迁移；操作回执复用既有事务回执表。MCP/CLI 不新增菜单写入能力或授权。

## 个人小记与创建重试

小记归属由服务端登录成员确定。普通小记与系统生成小记都只允许本人读取和修改，覆盖 `/api/docs` 全文、目录、详情、归档、版本、反链、回收站和相关素材。访问其他人的小记详情返回 404。`/api/docs/note-tags` 的列表、新增、合并和删除只作用于本人。新建时不再向飞书群广播标题。普通知识库继续按所有者和协作设置授权。

`PUT /api/docs/notes/{id}` 仅创建，不再凭同作者、同 ID 覆盖已有小记。首次请求与正文同事务保存不可变请求摘要；相同请求重放返回当前正文、图片和版本，不回退 AI 结果。不同请求复用 ID 返回既有的 400「小记文档 id 已被占用」；浏览器保留完整草稿、换新 ID 后最多自动重试一次。网络失败仍沿用原 ID。

小记创建及小记更新支持可选布尔字段 `autoPolishDisabled`。小记响应返回该字段，默认 `false` 表示沿用账号自动润色设置，`true` 跳过本篇自动正文润色。作者可用 `PATCH /api/docs/{id}` 仅提交 `expectedRev` 和此字段；更新时省略字段会保留已保存值。关闭与保存同事务作废未写回的自动正文润色，手动润色是独立操作。待办记小记和伴读草稿保存也支持该字段。

升级前没有摘要的记录只接受与当前正文一致的重试；历史 `createOnly` 调用仍只返回已有记录。修改已有正文继续使用 `PATCH /api/docs/{id}` 和 `expectedRev`。MCP/CLI 的创建入口沿用相同保护，不增加权限。此修复不会自动恢复已被覆盖的数据，恢复应依据原稿或历史版本逐篇确认。

业务接口位于 `wao-server/src/main/java/cn/wayuwa/wao/controller/`，响应统一为 `ApiResponse<T>`。开发环境 Swagger UI 为 `http://127.0.0.1:8080/swagger-ui.html`，OpenAPI 为 `/v3/api-docs`；生产默认关闭。

工作区 MCP 使用 `/api/mcp/workspace` 与用户自己的令牌，按令牌已有能力授权，升级不能扩大旧令牌权限。契约见 [工作区 MCP](specs/wao-workspace-mcp.md)。

CLI 位于 `wao-cli/`，能力说明见 [CLI](specs/wao-cli.md)。新增接口时同步检查 MCP / CLI 的适用范围，不默认开放内部部署或数据库管理操作。


知识库文档支持拖入本机文件：图片保持内联，其他文件复用附件上传与卡片查看、下载能力；失败项可重试。附件随富文本文档保存，上传限制和文件访问权限沿用现有接口。


## 知识库独立表格与画板（2026-10-20）

`POST /api/docs` 可传 `pageType: document | spreadsheet | drawing`（默认 document）。表格和画板仅能在普通知识库创建。详情和轻量目录均返回 `pageType`，画板还返回 `drawingId`。创建画板在同一事务建立文档和草图关联，失败回滚。

表格通过原文档 PATCH、expectedRev 和本机草稿机制保存。独立页面采用 Univer 1.1.0，提供整页网格、工具栏、公式栏、单元格格式、合并、排序筛选和多 Sheet。正文为 `document: { type: "waoWorkbook", attrs: { snapshot: <IWorkbookData> } }`，完整保留公式、样式、合并区域与所有工作表；markdown 仅为有界、转义后的搜索和只读分享文本。默认 1000 行、26 列；服务端限制每工作簿 20 个 Sheet、每 Sheet 100000 行/1024 列、累计 100000 个单元格条目及快照 500 万字符。旧 table 正文打开时转换为工作簿，原有公式字符串仍保持文本。旧客户端只提交 blocks 时不能覆写表格正文；普通文档及模板不接受工作簿节点。表格顶部提供 Excel 导出：先提交当前单元格，下载整个工作簿的 .xlsx，保留数值、文本、常规公式、合并、常用单元格格式及行列尺寸。暂不提供 xlsx 导入；图形、批注、条件格式及富文本局部样式不在当前导出范围，富文本内容按纯文本保留。单击选中单元格后可直接键入，Enter 提交、Esc 取消；保留 Univer 工作簿焦点注册以确保直接输入进入单元格编辑与自动保存链路。

画板复用 `/api/drawings` 的场景、版本和乐观锁。草图接口额外返回 `kbId/docId`，知识库和草图打开同一个 drawingId。个人草图按创建者隔离，关联画板沿用知识库所有者或成员可编辑权限。草图页可编辑关联画板并通过 PATCH /api/drawings/{id} 改名，同一事务更新知识库文档标题与修订和草图元数据，不改动文档正文或画布内容。归档和回收站仍由知识库管理；草图顶部提供返回知识库入口。归档从草图列表隐藏但可经知识库打开，回收站中不可读；恢复后重新出现，文档最终清理通过外键同步清理画板与版本。

`GET /api/drawings/{id}` 可传入已持有画布内容的 `knownRevision`。权限校验通过且修订相同时返回最新元数据并省略 `sceneJson`；修订不同时返回完整画布。不传参数时返回完整画布。

独立草图使用 `POST /api/drawings/{id}/trash` 移入回收站，旧 `DELETE /api/drawings/{id}` 也使用相同语义。`GET /api/trash?type=drawing` 返回当前成员有效期内的草图元数据，`POST /api/trash/drawing/{id}/restore` 恢复原画布、版本和分组。草图进入回收站后即无法通过日常入口或公开链接访问，恢复只开放给原成员，期限为移入后的 7 天。到期后由回收站任务清理。

草图分组按当前成员隔离：`GET /api/drawings/groups` 返回分组和文件归属，`POST /api/drawings/groups` 新建，`PATCH /api/drawings/groups/{id}` 重命名，`DELETE /api/drawings/groups/{id}` 删除当前成员的自建分组（在同一事务中先将组内画板移至未分组而不删除画板，再删除分组并清理目录排序中的分组键；拒绝系统/虚拟分组标识，非本人或不存在分组返回 404），`PUT /api/drawings/{id}/group` 移动或传空值移回未分组。文件和目标分组分别校验当前成员权限。`POST /api/drawings/{id}/copy` 原子复制可访问的已保存画布到当前成员的个人草图，保留当前成员的分组，副本不关联原知识库文档。 `POST /api/drawings` 可选传 `groupId`，在同一事务校验成员分组并创建归属。分组列表返回 `order` 和 `revision`；`PUT /api/drawings/order` 使用 `order`（`g:` 分组、`f:` 草图键）及 `revision` 比较版本后保存手动排序，过期返回冲突，文件与分组均校验可访问范围。

页面入口复用 ResourceMenu 和 ContextActionMenu，位于目录加号、目录行右键及目录空白处右键。小记不显示表格和画板创建选项。

账号素材库通过 `GET /api/drawings/library` 返回当前登录成员的 Excalidraw 素材数组。`PATCH /api/drawings/library` 接收 `upsert` 素材数组和 `remove` 素材 ID 数组，按条目在一个事务中合并并返回当前素材库。上限为 1,500 项及 8 MiB。素材不随草图文件共享，未登录访问返回 401。

独立草图和知识库画板的所有者可通过 `GET/POST /api/drawings/{id}/public-shares` 列举有效链接或创建链接，通过 `DELETE /api/drawings/{id}/public-shares/{shareId}` 撤销。草图详情返回 `canShare` 表示当前成员能否管理分享。知识库画板还要求所有者当前能访问所属知识库。创建参数为 `validity`（`1h`、`1d`、`7d` 默认、`permanent`）。创建与所有者的有效列表响应返回相同的 `token`，仅存有摘要的历史链接返回空值。匿名 `GET /api/share/drawings/current?knownRevision=...` 通过 `X-Drawing-Share-Token` 验证访问，返回标题、修订、更新时间、到期时间及场景。修订相同时场景为空，标题仍可更新。权限失效返回 404。可选参数 `preview=true` 允许在大场景中以缩略图或等尺寸占位图代替原图。`partial=true` 时使用同一请求头、不带预览参数且 `knownRevision=0` 取完整场景，仅在修订号一致时替换。未指定预览参数时仍返回完整内容。

工作区 MCP/CLI 新增独立 `drawings` 能力组（不自动授予旧令牌，需在「能力中心 → 我的连接」勾选画板操作或通过 `wao auth login --mac --scope drawings` 独立授权）：
- `list_drawings` / `wao drawings list [--keyword ...] [--project-id ...] [--limit N] [--output json]`：仅返回当前成员可见私有/所属项目画板摘要（`id`、`title`、`engine`、`revision`、`updatedAt`、`url`），不读取全量 `scene` 且无 N+1 查询。
- `get_drawing` / `wao drawings get <ID> [--include-scene] [--output json]`：默认仅返回元信息；显式传入 `include_scene=true` / `--include-scene` 时返回完整 `{ elements, files, appState }` 供增量合并。
- `create_drawing` / `wao drawings create --title '...' [--scene-file scene.json] [--project-id ...] [--output json]`：兼容 `{ elements, files, appState }` 与 `.excalidraw` 包装格式；原生透传并清洗 `embeddable`（`https://wao-html.invalid/page` 与 `customData.waoHtml = { name, source }`，单卡 5 MB、最多 20 张）与 `customData.waoManagedZone`；默认严格私有并返回内部链接 `/drawings?drawing=<id>`，绝不默认生成 `/s/drawing` 公开分享令牌。
- `update_drawing` / `wao drawings update <ID> --expected-revision <REV> --scene-file scene.json [--title '...'] [--output json]`：严格校验 `expected_revision`，版本冲突返回明确 `409 CONFLICT`，严禁静默覆盖人工编辑。
- `share_drawing` / `wao drawings share <ID> [--validity 1h|1d|7d|permanent] [--yes] [--output json]`：仅在显式调用时生成对外只读分享链接（`/s/drawing#<token>`）；创建与更新默认绝不开启。草图的保存、草稿和分享行为见 [草图工作区](specs/drawings.md)。


### 清单标题、截止日期与知识归档（2026-10-28）

清单主任务标题/截止日期沿用任务 title/due；内嵌子事项沿用 text/due，使用既有任务版本与草稿保存。待办快速新增默认无截止日期；月历「清除」通过既有保存接口写入空字符串 due，执行日期与时段独立保留。「今天」同时显示本人未完成的逾期任务及子事项，不改写原截止日期。日期变更保存失败时保留当前项与重试入口。HTTP/MCP/CLI 请求字段契约不变，不自动扩大令牌权限。

文档关联沿用任务或子事项 docs ID 列表。归档复用 POST /api/docs，提交 kbId、folderId、title、content（version 1 的 Markdown）和兼容 blocks，成功后将文档 ID 写回任务。原详情保留；文档创建与任务关联是两个请求，已收到的创建回执用于关联失败重试，不代表服务端跨请求事务或创建请求幂等。

## 小记图文整理（2026-10-28）

小记保存后直接在当前清单顶部展示已保存条目，保留原筛选条件；不再展示额外的「已保存到服务器／查看刚保存的小记」提示条。卡片标题同行提供保存状态、字数、阅读、编辑和 AI 工具，窄屏允许换行。目录刷新保留请求期间已保存的新条目，不允许低版本响应覆盖新正文；后续刷新仍正常反映删除。

`GET /api/docs/notes/{docId}/visual-recap` 返回本人小记最近整理；`POST` 接收 `expectedRev` 和 32 位小写十六进制 `requestId`。返回 `status`（EMPTY/RUNNING/SUCCEEDED/FAILED），已创建结果带 `sourceRev/sourceText/stale/id`，成功带 `html`，失败带 `message`。响应为 ApiResponse，禁止缓存。

复用本机 AI 队列；来源版本不一致为 409，非本人或删除/归档来源为 404；正文限制 24000 字符。HTML 仅作为私有 JSON 数据返回，浏览器必须经白名单和沙箱渲染。只读结果不覆盖正文。此能力当前限浏览器，MCP 与 CLI 不新增权限或命令。流程与保留规则见 [小记图文整理](specs/notes-visual-recap-2026-10-28.md)。

## 文档限时分享（2026-10-28）

知识库文档与小记共用作者管理的 `GET/POST /api/docs/{id}/public-shares` 和 `DELETE /api/docs/{id}/public-shares/{shareId}`。POST 使用 `{ "durationHours": 1 | 24 | 168 }`，返回随机 token 一次；匿名读取只接受 `/api/share/notes/{token}`、`{token}.md` 与快照内图片。旧 `/api/share/docs/{id}[.md]` 一律失效，不能凭文档 ID 免登录读取。完整权限、快照与迁移边界见 [文档限时分享](specs/document-share-tokens-2026-10-28.md)。

## 任务标签与个人收集箱（2026-10-29）

`GET /api/task-labels` 返回当前成员可见任务及有效子任务的标签记录 `{taskId, subId, revision, tags}`。`PUT /api/task-labels/{taskId}` 接收 `{subId, revision, tags}`，空 subId 表示主任务；需登录并有源任务可见权限，锁后复核。版本冲突返回 409，相同结果重试幂等；tags 空数组明确清空。每项最多 20 个标签，名称 1–40 字符且无控制字符。标签独立保存，普通任务 PUT 不修改标签。

个人收集箱使用 task.project 空串，只有 owner 可见；列表、详情及锁后写入均校验。浏览器待办提供任务/子任务标签筛选与成员级象限配置。详见 [任务工作台规范](specs/task-workspace-labels-2026-10-29.md)。
# 番茄专注

浏览器会话接口（按当前成员隔离）：`GET /api/focus` 返回服务端时间、当前计时、最近 200 条历史与今日/累计统计；`PUT /api/focus/{id}` 开始，id 为 32 位小写十六进制稳定重试编号，body 为 `{mode: pomodoro|stopwatch|break, minutes: 1..180, taskId, subId, note}`；`POST /api/focus/{id}` 操作，body 为 `{revision, action: pause|resume|save|finish, note}`。省略 note 视为空笔记，客户端每次携带当前草稿。

开始时检查关联任务权限，返回自身已存在的同 id 记录，已有其它进行中记录返回 409。修改版本过期返回 409；完成事务同步创建带「番茄钟」标签的小记，重复完成返回同一结果。休息不创建小记。详情见 [番茄专注规范](specs/pomodoro-focus.md)。不增加 CLI/MCP 或工作区令牌授权。
# 倒数日与习惯打卡

浏览器登录成员接口（不自动扩展已有工作区令牌）：

- `GET /api/routines?month=2026-10`：成员的日期/习惯、日期计算、统计及所选月份/最近 7 天的日志。`today` 以服务端上海日期为准。
- `PUT /api/routines/{id}`：保存条目，`id` 为稳定 32 位十六进制编号，新增 `revision=0`，修改携带当前版本。`kind=countdown|habit` 创建后不可更改。`status=active|archived|trash` 支持可恢复删除。
- `PUT /api/routines/{id}/checkins/{YYYY-MM-DD}`：保存本人习惯当日的 `{revision, amount, note}`，新日志版本 0，数量 0 表示撤销。响应含历史 `target` 快照。
- `PUT /api/focus/{id}` 可增加可选 `habitId`，不能同时关联任务；结束小记包含习惯链接，不自动打卡。

跨成员返回不存在，过期版本返回 409；详情与日期/连续统计定义见 [倒数日与习惯打卡](specs/countdowns-habits.md)。

## 密码本 CLI

以下接口使用显式授予当前 CLI 设备的 `Authorization: Bearer <工作区令牌>`，从令牌推导成员身份，响应标记 `Cache-Control: no-store`。

- `POST /api/vault/cli/find` 需要 `vault_lookup`，body 为 `{name, account?}`。按准确名称及可选账号匹配本人条目，返回 `{id, name, hasSecret}[]`。`hasSecret` 表示已保存凭据。
- `GET /api/vault/cli/save-access` 预先验证 `vault_save`，成功返回 `true`。CLI 在通过后才读取凭据。
- `POST /api/vault/cli/save` 需要 `vault_save`，body 为 `{name, account?, secret}`。凭据最多 8192 个 UTF-8 字节，服务端加密后存储。返回 `{item: {id, name, hasSecret}, saved}`。没有匹配条目时在默认分组创建，唯一匹配的空条目可补填。条目已有凭据时返回 `saved: false`。多个匹配项或并发变更返回 409。

在浏览器密码本查看和管理已保存凭据。查找、保存和导入命令均只返回元数据。原工作区令牌和预设授权保持原范围。

星狮 DevOps 设备授权使用 `GET /api/vault/cli/devops/{device}` 查询与 `PUT /api/vault/cli/devops/{device}` 保存。`device` 为设备密钥摘要的 32 个小写十六进制字符，显式 `vault_devops` CLI 授权仅访问本人对应的设备条目。GET 数据为 `{envelope, revision}` 或 `null`。PUT 接收 `{envelope, expectedRevision}`，首次保存的期望版本为 `null`，替换时必须匹配已读取版本，成功返回新版本。`envelope` 是本机钥匙串密钥生成的 AES-256-GCM 密文，受众为 WAO 工作区地址；服务端另用密码本静态加密保护入库数据。

MySQL 设备授权使用 `GET|PUT /api/vault/cli/mysql/{device}` 和独立 `vault_mysql` CLI 授权。请求及响应沿用设备授权格式，密文前缀为 `wao-mysql-v1`，设备标识及密文同时绑定本机密钥、目标主机、端口、默认库、账号及 TLS 模式。密文载荷由本机 CLI 处理。

小程序设备授权使用 `GET|PUT /api/vault/cli/applet/{device}` 和独立 `vault_applet` CLI 授权。密文前缀为 `wao-applet-v1`，本机配置名、服务端来源、客户端标识及微信 App ID 参与设备标识及加密受众。WAO 沿用设备密文与版本校验，各客户端在本机验证并使用已有会话。

设备授权 `PUT` 可携带 `group` 和 `name` 以指定首次创建的目的分组和显示名称；更新时保留现有分组及名称。普通条目查找和保存可传 `group`，`GET /api/vault/cli/save-access` 可通过同名查询参数先验证分组。分组要求是当前成员唯一的同名分组。支持该行为的服务返回 `X-WAO-Vault-Group-Supported: 1`。

`POST /api/workspace-mcp/tokens/revoke-self` 用当前 `Authorization: Bearer …` 吊销该令牌，无需请求体。成功返回 `ApiResponse<Void>`，无效或已吊销的令牌返回 HTTP 401。

## 个人日程与外部来源

[日程](specs/agenda.md)沿用登录成员的 HTTP 会话。响应为 `ApiResponse<T>`，成员从会话推导。下表路径均以 `/api/calendar/agenda` 开头。日期范围参数为含首尾的 `from` 和 `to`，格式为 YYYY-MM-DD，跨度最多 366 天。时间为北京时间的 ISO 本地日期时间。

| 方法和相对路径 | 请求和结果 |
| --- | --- |
| GET 根路径 | 查询日期范围，返回相交实例数组，含 `id, revision, part, occurrence, entry`。例外保留原实例日期 |
| PUT /{id} | 提交 `changeId, revision, action, part, occurrence, future, entry`。新建版本为 0。动作支持 SAVE、DELETE、UNDO。返回 `id, revision`。原请求重试沿用 changeId，修改后换新。版本冲突返回 409 |
| GET /feeds/{provider} | 按日期范围返回 `provider, revision, file, syncedAt, events, error`。未连接时数据为空，读取失败不等于空闲 |
| PUT /feeds/{provider} | 提供日期范围及 `{source, revision}`。首次 revision 为空，替换需带当前版本。验证通过后加密保存并返回快照 |
| DELETE /feeds/{provider} | 查询参数 `revision` 必须匹配，删除加密来源，返回空结果 |

`entry` 含 `title, start, end, allDay, location, notes, repeat, until, remind`。开始含、结束不含，全天以次日零点结束。重复取 NONE、DAILY、WORKDAY 或 WEEKLY。until 为可选的最后重复日，remind 为提前分钟数，空值关闭。future 为真时从指定实例替换后续。站内提醒在系列锁内检查投递记录，按成员、系列和开始时刻去重，最多回看十分钟且跳过已结束事项。

来源取 WECOM、FEISHU、MICROSOFT。source 为平台允许域名的 HTTPS 或 webcal 地址，或不超过 2,000,000 字节的 iCalendar 内容。不跟随重定向。接口不回传订阅凭据。事件含 `key, title, start, end, allDay, location, url, busy`，忙闲取 BUSY、FREE、UNKNOWN。接口不开放给已有工作区令牌。

## Moka 考勤连接恢复（2026-10-29）

日历的「19:30 前下班」额度按显示月份的整月工作日数 × 20% 向下取整，保证 19:30 出勤率至少 80%。工作日沿用个人应工作日安排，并扣除中国法定放假、计入调休上班；请假、缺卡和未来日期不缩减月度基数。19:30 整及次日下班不占提前下班额度。切换日／周视图仍读取整月节假日；节假日读取失败时暂不显示额度。

`POST /api/attendance/sync?from=YYYY-MM-DD&to=YYYY-MM-DD` 增加可选 `confirmSessionReplacement`，默认 `false`。仅当前成员在浏览器明确确认可能使其他设备上的 Moka 登录失效后，本次手动请求才传 `true`。服务端先普通登录，遇到 Moka 的 `step=4` 时使用其返回的 `rid` 确认一次；授权不落库，不传给后续重登、定时同步或历史回填。验证码仍须本人在 Moka 处理。

连接状态新增 `NEEDS_CONFIRMATION`，表示等待用户确认接管已有会话；该状态与 `NEEDS_LOGIN` 都暂停自动登录。浏览器兼容旧版保存的“其他会话”错误，重试时给出明确确认。不会新增 CLI/MCP 能力或扩大工作区令牌权限。

### 请假明细与工时视图（2026-10-31）

考勤查询和单日保存响应的 `days[]` / `Day` 新增 `leaves` 数组，元素包含 `title`（假别）、`startAt` / `endAt`（本地日期时间）、`duration`（可空数值）和 `durationUnit`（可空原始单位）。读取 Moka `leaveRecord` 或命名空间 `#leaveRecord` 的 `fieldValue`，只保存与该日相交的有效时段；空字段包装不表示请假。时长使用 Moka 原值，跨日申请保留整段时长，不把含午休的起止时间差当作请假小时数。无明细返回空数组；不保存审批 ID 或请假原因。

V200 为远端明细新增独立可空列。远端同步替换明细，包括清空已撤销记录，但保留手工覆盖；手工覆盖生效时响应不显示远端明细，恢复 Moka 原值后重新显示。请假继续排除工时日均；部分请假有真实打卡时保留打卡展示。Moka 错误码 `100007` 按会话失效进入既有恢复流程，不绕过单次接管确认。

月历把工时和请假放在日期旁，缺卡和源端异常采用整格浅色及文字提示；缺卡仅对已结束的应出勤日期判断，扣除法定休息日，不把今天尚未下班标为缺卡。侧栏每周均值合并为一行，趋势可切换每日工时与周均，点击或键盘聚焦数据点查看数值。请假、缺卡、无有效出勤周保留空档，不作为零值参与趋势。年／周／日视图继续保留工时事件。

### 任务变更通知

`GET /api/task-changes`：使用现有浏览器会话认证，返回 `text/event-stream`，仅包含 `ready`、`changed`、`heartbeat` 事件，data 为 `refresh`，不传输任务内容或标识。任务／标签成功写入后向同一成员的连接发送 `changed`。前端重新请求已有授权列表，重连时补读；一分钟连接超时后重新验证登录状态，最多保留 12 个同成员连接。未登录返回 401。该通知接口不开放给既有工作区 MCP 或 CLI 令牌，现有写接口和版本冲突协议保持不变。

## 个人任务模板（2026-11-06）

`GET /api/task-templates` 返回当前登录成员自己的模板；`PUT /api/task-templates/{id}` 用 32 位小写十六进制编号保存 `{accountId,content}`，`content` 包含 `{name,title,description,steps}`，其中步骤为 `{key,parentKey,title,description}`。模板最多 500 个子项，完整内容最多 100 万字符；服务端校验标题、长度、重复编号和父子循环。相同编号与相同内容重试幂等，不同内容返回冲突。`DELETE /api/task-templates/{id}` 使用 `X-WAO-Account-Id` 指定发起账号。写入时复核当前会话与发起账号一致；删除内容后保留空的编号墓碑，避免迟到的保存重试恢复已删除模板；跨成员访问返回不存在。响应使用 `private, no-store`。

模板保留标题、描述和子任务层级，不携带原负责人、完成状态、日期、评论、标签或附件关联。`PUT /api/task-templates/creations/{taskId}` 接受 `{accountId,templateId,projectId}`，在同一事务中创建任务和内嵌子任务并保存操作回执。相同编号及参数的重试只读取当前任务，不覆盖之后的修改；任务已删除时不重新创建，参数或账号不匹配时拒绝。本机保存待确认的创建编号和参数。新增 V206，不向工作区 MCP 或 CLI 令牌增加能力。

待办详情侧栏的评论随任务版本和写入回执一起保存，失败重试不会重复追加。既有评论接口仍供原任务抽屉使用：新增、修改和删除在事务内锁定任务并复核权限，只更新详情字段；旧新增接口没有请求级幂等编号，响应丢失时不能保证重复提交只创建一次。

### 任务评论的私聊提醒

新保存的任务或子任务评论按正文中的 `@成员名` 识别接收人，仅向有任务访问权限且可在 WAO 通讯录找到的其他成员发送。提醒落到评论发布人与接收人的私聊，同一评论对同一成员只发送一次。私聊记录保存提示和来源引用，评论修改、历史评论保存和任务权限变动不会重发。

`GET /api/conversations/{room}/messages/{seq}/task-comment` 使用成员会话认证，回读 `{taskId, subId, commentId, title, status, text}`。聊天消息和未读摘要显示通用提示，预览同时检查消息可见性、任务权限和原评论是否存在。消息列表以 `taskCommentMention` 标记支持预览的提醒。V231 添加引用字段。


## 任务重复与站内提醒（2026-11-06）

浏览器会话通过 `/api/task-time/{id}` GET/PUT 读取及 CAS 保存规则；`POST /skip` 使用 `{revision,editVersion}` 显式跳过；`POST /retry` 重试已保存规则；`POST /test/{uuid}` 由本人显式试发私人站内提醒。上述动作均重新检查任务可见性与当前负责人，非负责人 GET 不返回个人规则。响应含 `schedulerEnabled`，两项调度开关均关闭时明确拒绝启用自动提醒。

独立 V207 存储避免旧客户端任务全文覆盖规则；下一次任务和回执同事务生成，提醒写入与按任务/成员/时间槽的去重回执同事务提交。MCP/CLI 不新增能力或扩大已有令牌授权。完整日期、重复、内嵌子项、取消与重试语义见 [任务时间规则](specs/task-time-rules-2026-11-06.md)。


### 日历日期、评论图片与共享卦象

- `GET /api/routines/calendar-dates?from=YYYY-MM-DD&to=YYYY-MM-DD` 返回本人日期记录在最多 366 天内的实例。
- `POST /api/tasks/{id}/comments/images` 以 multipart `file` 上传任务评论图片；图片与任务绑定，原图和缩略图读取时校验当前任务访问权限。
- `GET /api/tianren/readings/shared-today` 返回共享的当日卦象或 null；服务按上海时间 8 点后生成并保存，同日多实例只保存一份。全局调度关闭时不会生成，恢复调度后当日补生成。原成员私有历史仍保留。

## Agy（Antigravity）额度采样与通知

- `GET /api/agy-quota`：需已登录浏览器会话，返回按账号归一去重的 Agy 额度列表 `[{key, accountLabel, groups: [{name, buckets: [{id, name, window, remainingPercent, resetsAt}]}], sources, lastSyncedAt, fresh}]`。超过 15 分钟未更新或最近一次采集失败时，`fresh` 为 `false`。
- `POST /api/agy-quota/report`：接收 `{source, accountLabel, groups}` 脱敏快照并立即更新对应来源。Gemini 或 Claude/GPT 的额度回升满足通知规则时，发送 `Agy 额度已刷新`，投递目标由服务端的[额度刷新通知配置](deployment.md#额度刷新通知)决定。鉴权仅接受具备显式 `report_agy_quota` 权限的工作区 CLI `Bearer` 令牌或管理员/超级管理员浏览器会话，不自动授予旧令牌。
- 服务端本机采集配置：`wao.agy-quota.enabled`（环境变量 `WAO_AGY_QUOTA_ENABLED`，默认 `false`）、`wao.agy-quota.executable`（默认 `agy`）、`wao.agy-quota.source`（默认 `local`）、`wao.agy-quota.account-label`（默认 `Agy`）。开启后在全局调度关闭时也会注册独立的 `local-agy-quota-` 单线程调度每分钟只读执行 `agy --print /usage --output-format json`。
- 本机脚本上报：可通过 `python3 scripts/sync-agy-quota.py`（使用 `WAO_API_TOKEN` 或 `--token-stdin`）把本机 `agy` 额度同步至服务端。
- WAO Mac 本机采集：登录管理员或超级管理员账号并联网后，桌面端后台约每 5 分钟自动执行一次只读 `agy --print /usage --output-format json` 并通过当前会话上报 `POST /api/agy-quota/report`（默认 `source: "mac"`）；在首页点击「刷新 Agy 快照」可即时触发本机采集并刷新展示。

## 个人 Agent 记忆

个人记忆的列表、候选、审核及历史 HTTP 接口由当前登录成员访问，见[个人 Agent 记忆](specs/personal-agent-memories.md)。工作区设备令牌使用显式授权的 MCP 工具。

## 桌面签名更新

`GET /api/desktop-updates/{platform}/{name}` 仅接受已登录、获桌面同步授权的成员会话，禁用缓存。platform 为 mac 或 windows。Tauri 直接读取 latest.json 或对应平台的版本化二进制文件，此文件传输接口不包裹 JSON 业务响应。两端 latest.json 地址均优先返回同一份包含 darwin-aarch64 和 windows-x86_64 的签名更新清单，首次双端发布前兼容旧的分平台清单。未发布清单返回 204，文件不存在返回 404。客户端固定 HTTPS 站点与平台路径，拒绝跳转并验证原签名，不提供远程触发安装、上传包或更换密钥的接口。

## Mac 内部试用协议 v1

Mac 与 Windows 使用同一套成员会话协议。增量页新增可选字段 `web`，仅含本页已获授权且发生变更的任务、项目、知识库和文档元数据，按项目类型内的记录 ID 索引。已撤权和未变更记录不返回内容。桌面端的完整任务操作复用网页任务写入回执。CLI、MCP 和既有工作区令牌不获得桌面同步或备份权限。

全部是 POST，请求体为 JSON，返回 `ApiResponse<T>`。由已有邮箱登录建立 HTTP 会话。每次校验会话账号、成员及独立的服务端成员范围。公用字段为 `account`、`member` 和 32 位小写十六进制 `device`。设备编号用于去重，不承担身份认证。

| 路径 | 额外请求字段 | data |
|---|---|---|
| `/api/sync/status` | 无 | 设备、协议号、回执数、配置为两人时的协作成员 partner |
| `/api/sync/bootstrap` 和 `/api/sync/pull` | `kind` 为 kb、doc、note、task、project、drawing 之一，`known` 为远端 ID 到版本字符串的映射 | `items,removed,more,total`。初次传空映射，按页落库后带上已确认的版本继续拉取。移除与权限收回统一处理 |
| `/api/sync/push` | `changes` 每批 1 至 30 个 `{operation,value,base,deleted}`，operation 为 32 位小写十六进制，创建时不带 base | 按输入次序返回记录 ID、版本、共享属性及目录归属，或逐条报告 conflict、missing、invalid |
| `/api/backups` | 不带摘要列出备份，传 SHA-256 `digest` 下载，另带 Base64 `data` 上传 | 元数据列表、Base64 密文或已校验的摘要。兼容旧单包 32 MiB，列表中 chunked 标记分片备份 |
| `/api/backups/put` | `digest,index,data`，index 从 0 开始，每片 1 MiB，尾片可短 | 分片序号，已发布时返回完整摘要 |
| `/api/backups/finish` | `digest,index`（最后一片序号） | 按序校验整个 SHA-256 后发布，最多 16384 片 |
| `/api/backups/get` | `digest,index` | 已发布的本人密文分片，Base64 编码，恢复端再次校验 |

仅当同步配置恰有两名成员时，普通私有知识库的所有者可以在带基础版本的 kb 写入中将 status 改为 `双人:<partner>`，或改回 `仅自己`。协作者只能编辑内容。变更工作区全员可编辑的库仍通过已有管理入口处理。

投影 `Item` 包含 kind、id、title、body、status、parent、folder、rich、version、shared、due。文档的 parent 和 folder 为知识库及目录，任务的对应字段为项目及上级任务。旧版本操作应带完整基线。账号、设备及操作号相同的重放只返回原标识回执，禁止更改请求体。对应操作与回执同事务提交。超时沿用原操作，权限错误不可自动覆盖。服务未启用时拒绝访问。

## 成员消息

小记、知识库文字文档、任务和子任务的「分享到聊天」复用成员会话与文件接口。发送人读取有权访问的已保存内容，预览并确认目标会话后才发送。单独发送同站小记、文档原件或任务链接时也可选择「发送副本」或「只发链接」。子任务只包含选中项，主任务沿用未完成过滤。消息正文为 `[小记] 标题`、`[文档] 标题` 或 `[任务] 标题`，换行后附文字摘要。唯一附件为 `wao-{note|document|task}-v1-{id}.txt`，包含标题和可见文字。旧客户端仍能读摘要和下载文件。重试沿用原会话、nonce 和副本。iOS 小记列表卡片右上角、长按菜单和小记详情页工具栏提供同一「分享到聊天」入口：读取服务端已保存的正文，选择一个或多个已有会话并可附留言，经 `POST /api/conversations/{id}/files` 发送同样的小记卡片，不新增接口；有未同步修改时需先同步。

有权阅读该消息的成员可直接打开副本，点击卡片只读取会话附件，无需验证原件权限。附件名中的编号不能授予原件权限。副本不创建公开链接，不包含未保存草稿、图片、附件、评论或后续修改。撤回按普通消息清除附件，修改或删除原件不影响副本。「只发链接」、历史普通链接、混排内容和限时链接沿用各自原有权限与期限。

草图的「分享到聊天」在读取已保存画布后核对分享权限，关联画板需要明确授权。发送前可预览并选择会话。确认后沿用会话文件接口，正文为 [草图] 加标题，唯一附件为 PNG 图片，限制 20 MiB。图片不嵌入可编辑场景，也不创建画板访问链接。该操作没有新增 HTTP、MCP 或 CLI 权限。

浏览器、iPhone 原生版、iPhone 主屏幕网页和 Mac 工作区使用成员登录会话访问 `/api/conversations`。普通响应为 `ApiResponse<T>`。旧 `/api/chat/messages`、飞书同步和共享聊天复盘保持独立，不能导出或搜索新会话。WAO 双人私聊备份使用下述独立任务。V222 新建会话、成员关系、消息、附件和回应表，V223 保存带过期时间的通话端点和双方握手信息。

| 方法与相对路径 | 约定 |
| --- | --- |
| GET 根路径、GET /contacts | 返回本人的 rooms、people、calls、typingByRoom（当前有非本人活跃输入者的会话映射，无活跃输入时为 `{}`）和可联系的其他已绑定账号。每个房间的 firstUnreadSeq 为首条未读序号，latestUnreadSeq 为最新一条来自其他成员的未读序号，已全部读完时两者均为空。被移除的成员再访问返回 404 |
| POST /{id}/typing、GET /{id}/typing | 聊天「正在输入中」实时状态（`typing-v1`，纯内存 `6000ms` TTL，0 DB 写入）：`POST` 提交 `{typing: boolean}` 并经 `/api/conversations/events` 广播 SSE `typing` 给同会话其他成员；`GET` 返回 `{roomId, typers}` 供原生协议无 SSE 轮询兜底；自聊静默返回 `{typing: false, expiresAt: 0}` / `typers: []`，发消息成功提交后立即清除并广播 `typing: false`。未新增工作区令牌、MCP 或 CLI 权限 |
| GET /events、GET /{id}/conversions、POST /{id}/messages/{seq}/conversions、POST /{id}/conversions/batch、PATCH/DELETE /{id}/messages/{seq}/conversions/{conversionId}、POST /{id}/messages/{seq}/conversions/{conversionId}/receipt | 聊天消息共享转存标识（V247 `im_message_conversion`）：支持 `note` / `todo` / `task` / `orca`，按实时 ACL 裁剪目标详情（无权限成员仅见类型、创建人、时间，不返回 `targetId` / `targetTitle` / `targetRoute`），`orca` 状态支持 `queued` / `running` / `delivered` / `needs_you` / `done` / `succeeded` / `failed` / `revoked`，元数据白名单扩展为 `label` / `errorCode` / `summary` / `doneAt`（`summary` 经 `FORBIDDEN_META` 清洗并截断至 `<= 60` 字符，且 `mine=false` 强制剥离 `summary`；`targetId` 严格维持 `null`）；`DELETE /{id}/messages/{seq}/conversions/{conversionId}` 支持可选查询参数 `deleteTarget=true`（缺省 `false` 保持仅撤销标识的旧语义）：严格校验本人创建归属（非本人返回 `403`），仅允许 `todo` / `task` / `note` 联动删除本人由该消息创建的对应待办或小记并广播 SSE 清除徽标，目标已被手工删除或记录已撤销时幂等返回 `200`；新增幂等 `POST /{id}/messages/{seq}/conversions/{conversionId}/receipt`（仅主站登录态且 `kind=orca` 本人创建记录可调，同步更新关联 `member_orca_dispatch` 与整批 `targetId` 消息并广播 SSE，`cancelled` 返 `409`）；`GET /{id}/messages` 顶层增量返回可选 `conversions`（兼容存量 iOS 0.9.2），`GET /events` 提供 SSE 轻量失效信号（Mac 原生协议走 ETag 轮询兜底）。未新增工作区令牌、MCP 或 CLI 权限 |
| GET/POST/DELETE `/api/orca/relay-tokens`、GET `/api/orca/relay/verify`、PUT `/api/orca/nodes/heartbeat`、GET `/api/orca/nodes`、GET `/api/orca/targets`、GET `/api/orca/bots`、DELETE `/api/orca/nodes/{deviceId}`、POST/GET `/api/orca/dispatches`、GET `/api/orca/dispatches/{id}`、POST `/api/orca/dispatches/{id}/cancel`、POST `/api/orca/dispatches/claim`、POST `/api/orca/dispatches/{id}/complete`、POST `/api/orca/dispatches/{id}/receipt`、GET `/api/orca/dispatches/{id}/files/{seq}[/{idx}]` | 属主个人 Orca 远程接力节点、共享数字分身目标目录与派发队列（V248/V254/V257，严格按成员隔离）：`relay-tokens` 管理、`nodes` 查询/删除、`targets` 与 `bots` 目录读取、`dispatches` 创建/列表/详情/取消仅允许主站成员会话；`GET /api/orca/nodes` 与 `GET /api/orca/bots` 保持本人名下节点与 Bot 目录语义不变；`GET /api/orca/targets`（可选查询参数 `roomId`）返回当前成员本人 `nodes` 与聊天中已授权给当前成员的他人 `im_bot(bot_kind='orca_twin')` 共享分身清单 `sharedTargets`（包含 `groupBotId`/`orcaBotId`/`botName`/`ownerMemberId`/`ownerName`/`sourceRoomId`/`sourceRoomTitle`/`inCurrentRoom`/`paused`/`online`/`onlineState`，绝不向非属主暴露属主 `deviceId`/`nodeId` 或宿主机名；传 `roomId` 时先校验本人会话权限并二次校验属主同样在当前会话中，按 `(ownerMemberId, orcaBotId)` 去重并优先保留 `inCurrentRoom=true`）；`DELETE /api/orca/nodes/{deviceId}` 仅允许删除当前成员自己的已注册执行节点（不存在或跨成员返回 404）；`POST /api/orca/dispatches` 的 `targetNodeId` 可留空启用按 Bot 自动路由或显式指定本人执行节点；当传入可选 `groupBotId` 时启用共享数字分身私密派发，强校验发起人在源会话的成员与授权资格、分身未暂停、发起人与分身属主双方均在当前 `roomId` 中且全部所选消息与附件均满足 `seq > owner.joinedSeq`，并拒绝与分身绑定冲突的 `botId` 或非属主手动指定的 `targetNodeId`，落库为 `member_id=owner`、`requester_member_id=actor`、`dispatch_kind='handoff'`，由属主节点直接私密投递到对方 Orca 对话且不回发到 WAO 聊天，同时维护发起人在 WAO 的排队/执行/完成/失败状态胶囊；`GET /api/orca/dispatches`、`GET /api/orca/dispatches/{id}` 与 `POST /api/orca/dispatches/{id}/cancel` 允许属主或发起人访问，对非属主响应自动脱敏（隐藏 `targetNodeId`/`claimedNodeId`/`targetChatId`/`resultChatId` 并脱敏 `errorMessage`）；`claim`/`complete`/`receipt`/`heartbeat` 与派发附件下载仍严格限定 `member_id=actor`。`POST /api/orca/dispatches/{id}/complete` 支持可选 `nextStatus`（`delivered` \| `succeeded`，缺省 `succeeded`；`delivered` 不写 `finished_at` 并同步 conversion 状态为 `delivered`）；新增幂等 `POST /api/orca/dispatches/{id}/receipt`（兼容主站会话与 `relay:node` Bearer，接收 `status: needs_you|done|failed` 与可选 `summary`/`errorCode`，`cancelled` 返 `409`，批量更新多选消息胶囊并发 SSE）。V254 新增独立 `orca_relay_token`（前缀 `wao_orca_relay_`，显式 `relay:node` 范围，绝不向旧工作区令牌扩权），允许跨平台无头守护进程（`wao relay start`）与 `wao orca-receipt` 通过 Bearer 令牌调用 `verify`、`heartbeat`、`claim`、`complete`、`receipt` 与派发作用域附件下载端点。附件下载强制校验当前成员归属、未过期 `running` 状态与 `X-Orca-Lease-Token` 租约匹配，且严格限制在本次派发的消息/引用及已勾选附件清单内 |
| POST 根路径 | members 传其他成员 ID。双人私聊按双方 ID 去重，多人传 title 和稳定 nonce，重复请求不恢复退群者 |
| PATCH /{id} | pinned、muted 为个人设置。群主及群管理员修改 title、invite、remove，普通群成员只能移除自己。新增成员仅能读取加入后发送的消息 |
| GET /{id}/messages | 可选 before 为不包含的序号上界，query 搜正文与附件名。每次最多返回 60 条，本人发送的消息附 nonce 供多次回执去重，其他成员的 nonce 为空。自动过滤已软删除消息与分支消息；返回 nextAttachmentIdx 供编辑追加图片分配单调序号（不复用已删序号）；引用原消息主附件被移除时返回 quoteFileIdx 指向首条剩余附件；引用原消息已被软删除时返回 `quoteDeleted: true`、`quote: "原消息已删除"` 并清空 `quoteFileName`/`quoteMediaType`/`quoteFileIdx`。按时间正序排列，引用遵守同一可见边界 |
| GET /{id}/threads/{rootSeq}/messages | 聊天「分支回复」（`chat-branch-v1`，V263 `im_message.thread_root_seq`）：权限复用会话访问校验，禁止二级子分支（返 400）；支持可选 `before` 与 `limit`（默认 50，上限 100），按时间正序返回 `{rootMessage, originQuestion?, messages[], hasMore, threadSummary, reactions[], attachments[], conversions[], aiAsks[]}`。未新增工作区令牌、MCP 或 CLI 权限 |
| POST /{id}/messages 或 /{id}/files | 传 nonce、body、可选 reply 序号，以及可选分支字段 `threadRootSeq`、`autoContinueTarget`（`twin` \| `ai` \| `none`）、`autoContinueTwinBotId`（向后兼容）；文件请求使用 multipart 的 file（可重复，最多 20 个，单件 20 MiB，合计 60 MiB）。支持图片和视频按序混传，保留 MP4 的媒体类型 `video/mp4`。richBody 中的 data-chat-attachment 用从 0 开始的附件序号标记图片位置。相同发送人、会话和 nonce 重试返回原序号 |
| GET /{id}/files/{seq} 或 /{id}/files/{seq}/{idx} | 再查成员权限，返回禁止缓存的二进制附件。默认返回原件。聊天气泡可附加 `?preview=true`，对超过 96 KiB 的 JPEG、PNG 尝试返回长边至多 768 像素的缩略图，仅在体积减小时采用，其他情况返回原件。预览和原件均检查成员权限及撤回状态。HTML 仍按二进制附件下载，客户端在隔离框内预览，默认禁用脚本，用户可对可信文件启用内嵌脚本。不会创建托管页或写入组织文件库 |
| PUT /{id}/read/{seq} | 已读位置只前进，不接受未加入期间或未来的消息序号 |
| PATCH /{id}/messages/{seq} | 作者传 revision 与 body 或 recall，图文编辑传 richBody；可选 removeAttachments 显式指定待移除的图片附件序号（同事务物理删除对应附件及资料库收藏定位，并推进 nextAttachmentIdx 不复用旧序号）。未显式声明 removeAttachments 而缺失原内联图片索引仍返回 409（防旧纯文本客户端误清空图文）。正文和附件全空返回 400。撤回清除全部附件和回应（不能与 removeAttachments 同传）。成功返回后客户端可更新对应消息与引用，无需重读整页 |
| POST /{id}/messages/delete、DELETE /{id}/messages/{seq} | 聊天消息软删除（V262 `im_message.deleted` / `deleted_at` / `deleted_by`，仅主站成员登录态，不新增工作区令牌、MCP 或 CLI 授权）：私聊、自聊与群聊内所有活跃成员均可删除房间内自己可见（`seq > joined_seq && seq <= r.last_seq`）的任意消息（含他人消息、机器人消息、AI 回答、任务评论卡片及已撤回占位行），不限时间。`POST` 传 `{ "seqs": [5998, 5999, 6000] }`（去重升序后 `1 <= size <= 100`，任一 `seq <= 0` 或超限返回 `400`）；`DELETE /{id}/messages/{seq}` 委托同一服务。在房间行锁内校验成员与未解散态，任一 `seq` 不存在或不可见时整批原子返回 `404`；已删消息幂等跳过归入 `alreadyDeletedSeqs`（不覆盖原 `deleted_at`/`deleted_by`）。数据库完整保留原消息正文、附件、回应、转存记录及 `im_room.last_seq`/`updated_at`，并在消息分页、会话预览与可见 `Room.lastSeq`（全删空时 `preview=null`、`lastSeq=joined_seq`）、未读数与 APNs 角标、搜索/`@我`/加急/Pin、附件下载、资料库收藏、每日私聊归档、问 AI 与 Orca 派发中全量隐藏；待办来源胶囊返回 `accessible=false, reason="deleted"`。响应返回 `{ roomId, deletedSeqs, alreadyDeletedSeqs, latestVisibleSeq }`；仅 `deletedSeqs` 非空时经 `GET /api/conversations/events` 推送轻量 SSE `event: message_updated`（载荷 `{ roomId, seqs, seq?, action: "deleted", version }`，不含正文或标题）给房间内符合可见边界的全部活跃成员（含对方与本人其他设备） |
| POST /{id}/messages/{seq}/images | 原作者以 multipart 提交 revision、body、richBody、可选重复字段 removeAttachments 和一个或多个 file（PNG、JPEG、GIF 或 WebP）。新图片从 max(nextAttachmentIdx, 现有最大附件序号+1) 起按上传顺序单调编号（不复用已删序号），每张在正文中引用一次。按删后剩余附件数与字节校验上限（最多 20 个、共 60 MB，单图最多 20 MB）。正文、删旧图、插新图与资料库收藏清理同事务保存，版本或编号冲突返回 409。仅限成员会话 |
| PUT /{id}/messages/{seq}/reaction | emoji 与可选 active（默认 true）查询参数；同一成员可同时添加多个不同表情，active=false 取消单个，emoji 为空时清空该成员在这条消息的全部回应 |
| POST /{id}/summary | 传 through 和 sequences。显式选择同一页内可读文字，最多 24000 字符，委托已配置的只读 AI，返回前校验消息是否仍可见并未变更。保存小记另走原小记接口 |
| POST /{id}/call?video=true 或 false | 需用户主动开启设备。返回当前设备 endpoint 和可选的 ICE 服务器，房间最多 8 个端点 |
| PUT、DELETE /{id}/call/{endpoint} | PUT 获取本房间参与者并续约，可传 recipient 和 description 定向交换 SDP。描述只下发给目标成员端点；DELETE 挂断。断线 35 秒后失效，清理和退群级联移除信令 |

**查找聊天记录**从网页和 Mac 消息输入工具栏打开。面板通过当前会话的消息接口按序号向前分页，关键词匹配正文和附件名，支持按发送人、日期、文件、图片与视频、链接筛选。点击结果在消息区定位上下文，查找请求不写已读位置。不新增工作区令牌、MCP 或 CLI 权限。

**聊天转任务**使用已有任务写入接口。网页与 Mac 通过任务写入队列提交，支持把多条所选文字合为一个任务。iPhone 通过 `POST /api/tasks` 单条提交。两者都传空 `project`，新任务归登录成员的个人收集箱。标题取首条消息首行或附件名，描述包含署名、时间、正文和首个附件名，不复制文件。创建回执不明确时先核对收集箱。

**WAO 双人私聊备份**仅允许娃哥（`wg`）和娃弟（`wd`）的登录会话。网页或 Mac 在双方私聊的会话设置、自动化页或目标知识库目录下方管理同一个开关。原飞书每日归档接口退役。

- `GET /api/conversations/daily-archive` 返回 `enabled`、`configured`（原库为双人共享）、`schedulerEnabled`（本服务有调度）、`kbId`、`timezone`、`schedule`、`nextRunAt` 和 `latestRun`。最近一次记录包括日期、状态、时间、耗时和可用的错误码、文档 ID 或消息数，不返回正文。
- `PUT /api/conversations/daily-archive` 同时提交 `enabled` 与读取时的 `expectedEnabled`，冲突返回 409。原库或调度不可用时仍可暂停。开关不改变库权限，也不触发即时备份。
- 每天上海时间 00:00 只取前一天双方都已加入后发出的私聊，排除其他会话、机器人和已撤回消息。按月建目录，按日写入文字、署名、时间、附件名与受会话权限保护的路径。无消息不建文档。不复制附件文件或表情回应。归档后撤回不会抹去当天保存的文字快照。每天只领取一次，失败或错过不自动重试、不补扫。
- [迁移与运行核验](deployment.md#wao-双人私聊备份)覆盖原归档库及其历史文档。工作区令牌和 WeKnora 内容同步排除整个目标库。

iPhone 在会话内按发送人显示头像，群机器人通知按受支持的标题、段落与 HTTPS 链接显示卡片，不能识别时显示文字。会话内查找沿用 `query` 和 `before`，不输入关键词可浏览历史，支持按发送人、日期、文件、图片与视频、语音、链接筛选。首页显式提交搜索后按当前范围逐会话查询，每批最多 12 个会话，同时最多 3 个请求。查看结果前后文不另写已读位置。消息编辑使用独立本机草稿，按 `revision` 检查冲突。确认撤回后仅在本机本次会话内可取回文字重新编辑。

iPhone 原生版将未确认的消息与草稿分开保存，失败后手动重发沿用 nonce。链接卡片仅从已有 WAO 读取接口预加载，副本全文在点开后按消息序号读取。长按未撤回的文字消息可预填独立的小记草稿，手动保存沿用小记接口。

浏览器、Mac 和 iPhone 客户端均已取消实时音视频通话，忽略旧版来电数据，保留语音消息和视频附件。以下配置仅适用于旧客户端。部署时按需在私有环境配置 `WAO_CALLS_ICE_URLS`（逗号分隔的 stun、turn、turns 地址）和 `WAO_CALLS_TURN_SECRET`（与 TURN REST 服务一致）。服务端签发一小时的临时凭据。未配置时仅尝试直连，不能保证不同网络间接通。正式环境应使用 HTTPS，验证网络互通、设备权限、挂断释放和中继容量。语音消息作为用户确认发送的附件保存，实时通话媒体不落库。

### iPhone 消息提醒

- 主站成员登录后通过 `PUT /api/conversations/iphone-push` 提交 JSON。字段 `token` 是 APNs 设备令牌的小写十六进制字符串，`binding` 是客户端随机生成的 32 位小写十六进制标识，`topic` 是实际 Bundle ID。返回 `ApiResponse<Boolean>`，登记成功为 true，推送未配置或应用标识不匹配为 false。服务端从会话确定账号，设备令牌和登录会话各自只保留一份当前注册。
- `DELETE /api/conversations/iphone-push` 移除当前会话的注册。V235 将登记关联到 JDBC 会话，注销后级联删除，已过期会话不能接收提醒。仅接受主站成员登录态，不开放工作区 MCP 或 CLI 令牌权限。
- 发送事务提交后，向仍在会话中、已加入、未静音且消息仍未读的其他有效成员投递普通提醒。撤回或重试同一发送编号不会新建提醒。APNs 的 `aps` 包含通用提示、默认声音和未静音会话的未读总数，另带 `room` 和 `binding` 供点击时核对。前台依据会话列表显示横幅。提醒尽力投递，服务重启、队列满或上游失败时可能漏发，消息及未读状态以会话接口为准。参见 [iPhone 签名与推送配置](../wao-ios/README.md#消息提醒与推送配置)。

### 加急通知

- 发消息时可选填 `urgentRecipients` 成员 ID 数组，附件发送使用同名 multipart 多值字段。收件人必须是当前会话的其他有效成员。消息与加急记录一起写入，同一发送编号重试复用原消息和原收件人。
- `POST /api/conversations/{id}/urgent/{seq}` 可加急自己已发送且未撤回的消息，正文为选中成员 ID 数组。重复对同一收件人加急不会重置他的确认状态。
- 会话列表的 `urgent` 返回当前成员待确认的加急消息，消息页标记 `urgent`。`PUT /api/conversations/{id}/urgent/{seq}/ack` 仅确认调用者自己的加急提醒。普通已读和会话静音不影响待确认列表。退群、撤回后不再返回对应提醒。
- WAO 前台提醒持续至确认。后台在应用仍运行并获得系统通知权限时通过已有通知渠道提醒。点击「确认并查看消息」打开对应会话并定位原消息。

## 消息、群机器人与头像

- `GET /api/conversations/filters/{group}` 返回当前成员在对应分组中的会话 ID。`mentions` 使用编辑器写入的 `@姓名` 提及，`documents` 查找已添加云文档的群聊（历史 `discussions` / `topics` 兼容返回空列表）。

- `POST /api/conversations` 传入 `group: true` 可创建独立群聊，允许暂不邀请成员。群主及群管理员可用 `PATCH /api/conversations/{id}` 的 `title` 改名；仅群主可用 `DELETE /api/conversations/{id}` 解散群，立即撤销成员访问与机器人地址。
- `PATCH /api/conversations/{id}/organization` 仅修改当前成员的 `flagged`、`label`、`unread` 或 `completed`。完成后的会话可在「已完成」恢复；出现新消息时自动回到列表。原有置顶、静音仍走会话设置接口。
- 群主在「群设置 → 群成员 → 设置群管理员」任免当前群的管理员，接口为 `PUT /api/conversations/{id}/members/{member}/admin?enabled=true|false`。会话成员的 `groupAdmin` 字段表示当前角色。群管理员可邀请或移除普通成员，退群后再次加入时恢复为普通成员。仅群主可移除其他管理员、任免管理员或解散群。
- 群主及群管理员使用 `PUT /api/conversations/{id}/profile` 保存群名称、描述及头像。群头像支持文字、颜色、描边及上传图片。邀请成员沿用会话 PATCH 的 `invite`，批量移除使用 `POST .../members/remove`，正文为成员 ID 数组。
- `GET /api/conversations/{id}/bots` 为群成员列出机器人资料。群主及群管理员可向该地址 POST 名称、描述及头像，并在 `.../bots/{bot}` 使用 GET 查看 Webhook 密钥、PUT 编辑资料、DELETE 移除。创建回执包含 `id`、`token` 和 `profile`，编辑回执返回更新后的机器人资料（含头像版本）。新密钥加密保存。旧版仅存摘要的机器人仍可投递，群主及群管理员可确认后用 `POST .../bots/{bot}/reset` 更换地址。
- 向机器人专属地址 `POST /api/public/group-hook/{token}`，使用 `Content-Type: application/json`，正文可为 `{"text":"构建已完成"}` 或 `{"msg_type":"text","content":{"text":"构建已完成"}}`。地址只允许向绑定群投递，成功返回消息序号，移除后返回 404。请将地址作为凭据保存。
- 群通知也支持飞书 v1 卡片格式的一个子集。使用 `msg_type: "interactive"`，标题和正文使用 `plain_text`，操作区支持 HTTPS 链接按钮。聊天记录显示卡片，引用和搜索使用可读文字。示例：

```json
{
  "msg_type": "interactive",
  "card": {
    "header": {"title": {"tag": "plain_text", "content": "WAO · main 更新"}},
    "elements": [
      {"tag": "div", "text": {"tag": "plain_text", "content": "群通知支持卡片"}},
      {"tag": "action", "actions": [
        {"tag": "button", "text": {"tag": "plain_text", "content": "查看提交"}, "url": "https://github.com/wayuwadi/wao/commits/main/"}
      ]}
    ]
  }
}
```

- 文字与附件消息可附带 `richBody`，行内表情通过带有表情键的 span 随正文传输，同时保留纯文本 `body` 用于搜索和旧客户端。同一条消息可按顺序再附多个文件。整条消息复用同一个发送编号确认和重试。
- `PUT /api/conversations/avatar` 接受当前成员的 256 × 256 PNG。查询本人的版本使用同路径 GET，`GET /api/conversations/avatars/{member}` 仅向本人或同会话成员返回图片。上述会话管理接口使用成员登录态，工作区 MCP 与 CLI 令牌维持原授权范围。
- 群页签使用 `GET /api/conversations/{id}/tabs`。群主及群管理员可更新 `PUT .../announcement` 与增删 `.../links`。群成员可通过 `PUT .../pins/{seq}?pinned=true` 标记可见消息，并用 `GET .../entries?pins=true|false&before=序号` 分页浏览 Pin 或附件，沿用入群可见边界。


### 桌面界面资源更新

`GET /api/desktop-updates/ui/dev/latest.json` 返回签名清单，接收可选的 `abi` 查询参数以选取兼容版本。空频道返回 204。`GET /api/desktop-updates/ui/dev/{sha256}.zip` 返回不可变桌面资源。两个接口均要求现有桌面更新成员的登录会话。授权用户访问 `/api/desktop-updates/{platform}/download` 可下载当前完整版本。原生端验证清单签名、资源摘要与内置接口指纹后启用。清单包含 Base64 编码的 payload 与 signature，payload 记录频道、发布序号、来源提交、所需后端提交、资源摘要和界面构建信息。

### 个人资料工作区

成员会话使用 `GET /api/materials/chat` 读取本人明确收录的消息附件元信息。用 `PUT /api/materials/chat/{room}/{seq}/{idx}` 收录、`DELETE` 移除引用，首个附件序号为 0。加入、列表、原件读取分别校验原会话资格、入群序号和撤回状态。移除不删除原消息。资料夹、星标与个人网址使用 `/api/preferences/material-library-v1`，PUT 必传上次 GET 的原始 value 作为 expected，冲突返回 409。详见[资料工作区](specs/resource-library.md)。

个人原件与资料包使用独立地址空间，旧文件下载票据不能读取个人原件。管理接口均要求成员会话。响应元信息使用 ApiResponse，原件以附件形式返回。

| 方法与地址 | 说明 |
| --- | --- |
| `GET /api/materials/files` | 本人的文件与回收站元信息，含 id、name、revision、byteSize、trashed、updatedAt |
| `POST /api/materials/files` | multipart 的 file 字段，默认私有 |
| `GET /api/materials/files/{id}/versions` | 版本清单，最新在前。追加版本用 POST、file 字段和 expected 查询参数 |
| `GET /api/materials/files/{id}/versions/{revision}` | 本人下载指定版本。向该路径追加 /restore 并 POST，带 expected，生成新版本 |
| `PUT /api/materials/files/{id}/trash` | 查询参数 expected 与 trash。true 同时撤销关联资料包，false 不重启外链 |
| `POST /api/materials/shares` | title、days（1–365）、followLatest 和 items（1–30 项 id、revision），返回 token |
| `GET /api/materials/shares` | 本人分享记录，可选 fileId 过滤。downloads 为成功读取次数，含预览 |
| `DELETE /api/materials/shares/{token}` | 本人停用，重复调用安全 |

接收页 `/s/m/{token}` 使用 `GET /api/share/materials/{token}`，只取得标题、期限、版本策略和 position、name、byteSize、revision。每项在该接口后追加 `/{position}/{revision}`。先向条目下的 /challenge 发 POST，再向 /ticket 发 POST 提交 challengeId、answer。GET 条目时用 ticket 查询参数消费一次性票据。验证绑定分享、位置和版本。无效、过期、停用或跟随版已变化时无法读取。个人资料、分享和收录不接受工作区令牌。

### 网页发布状态

托管网页元信息增加 published。原有网页默认 true。登录成员用 `PUT /api/hosted-pages/{id}/publication?published=false&expectedRevision=0` 下线，重新发布时传 true 和当前 revision。项目网页另验项目访问权限。成功后修订号递增，过时写入返回 409。公开网页和图标同步返回 404，编辑、替换与报告更新均保持发布状态。只在所有节点完成 V242 和对应服务升级后启用，下线不能阻止旧节点直接按后缀读取。回退到旧服务前须保持已下线的公开路径不可访问。

### 最近使用和正文查找

成员会话使用 `/api/materials/recent`。GET 读取最近使用的标识，PUT 提交单个 key 并返回更新后的列表，DELETE 清空。服务端按成员比较写入，最多保留 50 条，仅标识，不含名称、网址或正文。前端与当前可见资料取交集。正文查找沿用各来源现有授权接口，用户选中文档并提交后才逐份读取，不增加服务端全文索引、外部模型调用或令牌权限。

### 微信读书官方 Skill（`weread-v1`）

全部 8 个 `/api/weread/*` 接口仅支持主站成员登录会话，按登录成员强隔离（不授予工作区令牌、MCP 或 CLI）。服务端经 `VaultCryptoService`（AES-256-GCM）静态加密保存个人 API Key，永不回传前端或落日志，仅透传官方 HTTPS 网关 `POST https://i.weread.qq.com/api/agent/gateway`（参数平铺且携带 `skill_version: "1.0.7"`）。

| 方法与地址 | 说明 |
| --- | --- |
| `GET /api/weread/binding` | 返回当前成员绑定状态 `{ bound, keyHint?, shareReadingEnabled, lastSyncedAt? }`（永不返回明文 Key） |
| `PUT /api/weread/binding` | 提交 `{ apiKey?, shareReadingEnabled? }`；传 `apiKey` 时先调官方 `/user` 校验连通再加密落库，首次绑定默认 `shareReadingEnabled = true`；仅切开关可不传 `apiKey` |
| `DELETE /api/weread/binding` | 立即物理删除 `member_weread_binding` 整行密文与缓存并清理对应内存笔记缓存 |
| `GET /api/weread/overview?refresh=false` | 10 分钟缓存、`refresh=true` 每成员 30s 冷却，异常降级返回历史快照 `{ stale: true, error?, ... }`；`shelfTotalCount = books.length + albums.length + (mp 非空 ? 1 : 0)`，阅读进度仅查最近前 5 本电子书 |
| `GET /api/weread/books/{bookId}/notes?refresh=false` | 15 分钟缓存（按成员 + bookId），按章节分组返回划线与个人想法 |
| `POST /api/weread/import-file` | 提交 `{ sourceType: "doc"|"note"|"voice_recording", sourceId }`，校验归属与可读权限后渲染 `.md` 调官方 `/file/import`（校验 `errcode == 0` 且 `status` 为 0/1/3） |
| `GET /api/weread/peer/{memberId}/reading` | 校验共同私聊且对方 `bound && shareReadingEnabled`，服务端强制过滤 `secret == 1`，仅返回 7 天内最新 1 本公开在读书 |
| `POST /api/weread/share-quote` | 提交 `{ roomId, bookId, bookTitle, chapterTitle?, quote, thought? }`，校验会话成员权限并强制拦截 `secret == 1`（返 HTTP 403），发送带 `meta_json: { kind: "weread_quote", ... }` 的聊天消息并广播 SSE |

## 自进化（Auto-Evolve · `auto-evolve-v1 / v2 / auto-evolve-v2-concurrency`）

100% 复用既有 `MemberOrcaRelayService` + `AgyQuotaService` + `CodexQuotaService` + `/api/conversations/events` SSE 通道（0 新守护进程、0 新令牌体系、0 DB 迁移），严格按 `CurrentMember` 属主私密隔离（跨人访问返回 HTTP `403`）。

- **0 DB 向后兼容持久化**：复用 `auto_evolve_session.events_json`（`MEDIUMTEXT`）。读取时若去首空白后以 `[` 开头（历史纯 `List<AutoEvolveEventDto>`），无损反序列化并回退 `maxConcurrency = 2`、`laneMode = "auto"`、`lanes = []`、`laneStates = []`；写入时落盘版本化信封 `{ "v": 2, "maxConcurrency", "laneMode", "lanes", "laneStates", "events" }`；对外 `AutoEvolveRunDto` 顶层仍返回干净 `events` 数组，并增补 `maxConcurrency`、`laneMode`、`lanes`、`laneStates` 4 字段。
- **6 条正交互斥泳道（白名单）**：`web_ux`（Web 体验与减噪）、`perf_stability`（性能与稳定性）、`ios_native`（iOS 原生端）、`mac_desktop`（Mac 桌面端）、`server_sync`（服务端与同步）、`knowledge_tools`（知识库与效率工具），每条附带强制互斥 `exclusivePaths`。
- **并发与分轨收敛**：`maxConcurrency` 仅允许 `{1, 2, 4, 6}`（默认 `2`）；`laneMode` 仅允许 `"auto" | "custom"`（默认 `"auto"`）。`auto` 按档位依序分派 `1 -> [web_ux]`、`2 -> [web_ux, ios_native]`、`4 -> [web_ux, perf_stability, ios_native, mac_desktop]`、`6 -> 全部 6 条`；`custom` 必填非空白名单泳道并去重保序，有效并发数自动收敛为 `min(requestedMaxConcurrency, lanes.size())`，确保同批次零冲突。

| 路径 | 行为 |
| --- | --- |
| `GET /api/auto-evolve/current` | 返回 `{ active, recent, quotaHint: { agyWeeklyRemainPct?, agyFiveHourRemainPct?, codexRemainPct?, agyWeeklyResetAt?, agyFiveHourResetAt?, codexResetAt?, recommendedMinQuotaPct?, recommendReason? }, orcaOnline }`；`recent` 最多返回最近 20 条历史运行；`active` 与 `recent` 均包含 `maxConcurrency`、`laneMode`、`lanes`、`laneStates`；`quotaHint` 复用已采集快照给出智能保护底线推荐（距周刷新 ≤24h 且周余量 ≥40% 推荐 `10%`，周余量 ≤25% 推荐 `20%`，其余默认 `15%`，无快照优雅返回 `null`） |
| `GET /api/auto-evolve/runs?limit=20` | 严格按 `owner_member_id` 返回当前成员最近最多 `20` 条自进化运行记录（含 `startedAt`、`endedAt`、`stopReason`、`deliveredPrs`、`events`、`summaryMarkdown`、`maxConcurrency`、`laneMode`、`lanes`、`laneStates`），供「战报档案」视图展示 |
| `POST /api/auto-evolve/runs` | 启动自进化会话 `{ durationMinutes?, stopAt?, maxRounds, minQuotaPct, scope, focusPrompt?, autoDecide, maxConcurrency?, laneMode?, lanes? }`；单活防重入（已有 `RUNNING`/`STOPPING` 返回 `409`），`maxRounds` 硬上限 `10`，`scope` 硬锁白名单 `all`/`pc`/`ios`/`polish`，并发档位与泳道白名单非法返回 `400`；初始化 `laneStates`（`status = "QUEUED"`, `mergedPrCount = 0`），通过既有 Orca 中继下发含 `maxConcurrency` 与各泳道 `exclusivePaths` 边界的结构化指令（桌面离线时返回友好 `notice` 而不报 `500`）并广播 SSE `auto_evolve_updated` |
| `POST /api/auto-evolve/runs/{id}/stop` | 一键急停（Kill Switch）：将全部非终态泳道统一置为 `STOPPING/STOPPED`（`stopReason = MANUAL_STOP`），通过既有中继发送列明全部激活泳道 ID（`activeLanes`）的统一刹车指令，生成收口战报并广播 SSE `auto_evolve_updated` |
| `POST /api/auto-evolve/runs/{id}/heartbeat` | 供既有 `relay:node` Bearer 令牌或当前登录态上报每轮进展、已交付 PR、可选 `laneStates`（按 `lane` 幂等合并 `status`/`currentTask`/`mergedPrCount` 并刷新 `updatedAt`，非法泳道/状态或负 PR 数返回 `400`）与收口战报；服务端实时校验 4 闸门（`status != RUNNING`、`now >= stopAt`、`currentRound >= maxRounds`、剩余额度 `<= minQuotaPct`），任一命中即自动刹车返回 `{ shouldContinue: false, stopReason, run }` 并收敛会话及非终态泳道状态 |

## 飞书多维表格到 WAO 任务入站幂等同步（`V266 task_external_sync`）

供飞书多维表格自动化「发送 HTTP 请求」（新增 / 修改触发）云端直推同步 WAO 任务。新增独立映射表 `task_external_sync`（不修改 `task` 表结构），不改变旧工作区令牌权限（仍复用现有 `create_task` 与 `update_task` 逐项授权）。

- **入口**：`POST /api/integrations/tasks/upsert`（公网免浏览器 Cookie / CSRF / Origin 限制，响应用扁平 JSON，`Cache-Control: no-store`，请求体上限 `256 KiB`）。
- **双头鉴权**（复用 `WorkspaceMcpTokenService.authenticate`，永不回显令牌，不向日志打印令牌或工单正文）：
  1. 优先读取 `Authorization: Bearer <token>`（忽略 `Bearer` 大小写）；若 `Authorization` 非空但格式非法则直接返回 `401`；
  2. `Authorization` 缺失或空白时回退读取备用头 `X-Wao-Token`（支持纯令牌或带 `Bearer ` 前缀）；
  3. 令牌缺失、无效或已吊销返回 HTTP `401`（`{ "ok": false, "error": "...", "errorCode": "unauthorized" }`）；
  4. 令牌必须**同时**具备 `create_task` 与 `update_task` 权限，否则返回 HTTP `403`（`insufficient_permissions`）；
  5. **目标清单 `project_id` 判定**：请求体传入 `project_id` 时校验令牌 `projectIds` 范围及令牌所属成员的项目可见性（越界或无权均返回 `403`）；省略 `project_id` 时，仅当令牌 `projectIds` 恰好限定为**单个项目**时自动推导，否则返回 HTTP `400`。
- **请求字段与多态容错**（兼容下划线与驼峰别名；自动兼容字符串、字符串数组、人员对象数组 `[{name, id, en_name}]`、富文本段数组 `[{text, type}]`、超链接对象 `{link, text}`、单选对象、秒/毫秒时间戳与日期字符串）：

| 字段 | 必填/可选 | 说明 |
| --- | --- | --- |
| `project_id` / `projectId` | 条件必填 | 目标 WAO 项目 ID；省略且令牌仅限单项目时自动推导 |
| `source_type` / `sourceType` | 可选 | 默认 `"feishu_bitable"`，归一化小写，限 `[a-z0-9_-]{1,32}` |
| `source_table_id` / `sourceTableId` | 可选 | 外部表 ID，空时兜底 `"default"`（建议传飞书 `table_id` 如 `tblHWw1UdP4oFKiE`） |
| `record_id` / `recordId` | 必填* | 外部记录 ID（与 `ticket_no` 至少提供一个非空值，否则返回 `400`）；优先按 `(project_id, source_type, source_table_id, record_id)` 命中，未命中再按 `(project_id, source_type, ticket_no)` 命中预绑定记录并原子回填 `record_id` |
| `ticket_no` / `ticketNo` | 可选 | 工单编号（如 `Amer2026123031`）；若已被另一不同 `record_id` 占用返回 `409 Conflict`（`ticket_record_conflict`） |
| `title` | 必填（空值安全跳过） | 任务标题；为空、纯空白、`null` 或 `[]` 时不建脏单、不改原任务，直接返回 `200`（`action: "skipped", reason: "empty_title"`）；非空按 Unicode 码点安全截断至 200 字 |
| `description` / `desc` | 可选 | 问题描述正文；更新时未传或为 `null` 则保留任务原有描述正文仅刷新末尾同步信息块；传入非空/空字符串则替换正文并重新挂接同步信息块 |
| `status` | 可选 | 映射：`待处理→待办`、`处理中→进行中`、`待确认→待验证`、`已完成→已完成`（亦兼容直传 WAO 状态 `待办`/`收集中`/`进行中`/`AI 进行中`/`待验证`/`已完成`）；空值新建默认 `待办`、更新不覆盖；非法值返回 `400`。新建即 `已完成` 或更新迁入 `已完成` 时自动写入系统 `completedAt`，重开时自动清空 `completedAt` |
| `priority` | 可选 | 忽略大小写匹配 `P0`–`P3` 及带说明前缀（如 `P0 重要紧急`、`P1-重要不紧急`、`P2：普通`），过渡期兼容 `高→P0`、`中→P1`、`低→P3`；空值新建默认 `P2`、更新不覆盖；非法值返回 `400` |
| `due` / `due_date` / `dueDate` | 可选 | 预计完成时间（`yyyy-MM-dd`）；支持飞书毫秒/秒时间戳与日期字符串（按 `Asia/Shanghai` 归一化为 `yyyy-MM-dd`）；省略不修改，显式传入 `null`、`""` 或 `[]` 清空截止日期；非法非空日期返回 `400` |
| `issue_type` / `submitted_by` / `assignee`（`owner_name`） / `effort_days` / `submitted_at` / `completed_at` / `record_url` | 可选 | 全部写入描述底部幂等同步信息块（`---` + `**飞书工单同步信息**` + 列表项，经 WAO Tiptap Markdown 编辑器保存后仍可稳定原地替换且不重复叠加，且仅替换已知同步字段行、不误删下方手写列表，超 20000 字时安全截断正文保留同步块）。`assignee` 不强绑 WAO 成员 ID；`submitted_at`/`completed_at` 按 `Asia/Shanghai` 展示，**`completed_at` 仅作参考展示绝不改写系统 `completedAt`**；`record_url` 仅放行长度 ≤ 2048 的 `http://` 与 `https://`（自动过滤 `javascript:` 等危险协议与超长链接） |
| `updated_at` / `updatedAt` | 可选 | 来源毫秒/秒/ISO 或本地日期时间（缺省 `Asia/Shanghai`）；若新值 `< last_source_updated_at`，直接返回 `200`（`action: "skipped", reason: "stale_event"`），绝不覆盖较新状态 |

- **幂等、回声防死循环、富文本保护与删除保护**：
  - **入站抑制出站**：入站写入显式标记来源 `EXTERNAL_SYNC_INBOUND`，事务内彻底禁止反向触发出站推送。
  - **语义 `no_change` 与回声跳过**：对 `title`、`status`、`priority`、`due`（`null` 与 `""` 等价）、正文及同步信息块做规范化语义比对，并校验上次已确认出站业务指纹 `last_outbound_hash`（不含时间戳；若出站投递失败则原子回滚为失败前已确认指纹，绝不毒化后续入站）。当飞书回声（即使带更新的 `updated_at`）未产生实质字段或同步块变化时，跳过 `task` 写入，返回 HTTP `200`（`action: "skipped", reason: "no_change"`），仅按需推进映射表 `last_source_updated_at` / `record_id` / `last_payload_hash`。
  - **WAO 特有状态保护（`last_source_status`）**：当 WAO 任务当前处于非双射特有状态（如 `收集中`、`AI 进行中`、`已放弃`），且飞书整行回声传入的 `status` 与最近一次记录的飞书源状态 `last_source_status` 一致时，视为飞书未修改状态列，保留 WAO 特有状态不被覆写。
  - **WAO Markdown 富文本防降级**：当入站提供 `description` 时，将其规范化纯文本同时与当前 WAO 描述剥离同步块后的 Markdown 纯文本投影及 `last_outbound_plain_desc_hash` 比对；任意等价即保留 WAO 原 Markdown（不让飞书纯文本覆写标题、列表、表格或站内图片）。
  - 并发创建同一 `(project_id, source_type, source_table_id, record_id)` 或 `ticket_no` 触发唯一索引冲突时，当前独立事务完整回滚孤儿任务，并在新事务中查出已提交映射转为幂等更新，保证零重复任务、零孤儿行。
  - 若映射的 WAO 任务已被用户手工删除或移出目标项目，返回 HTTP `409 Conflict`（`mapped_task_deleted` / `mapped_task_project_mismatch`），绝不报 `500`、不静默重建或跨项目修改。
- **成功响应（HTTP `200` 扁平 JSON）**：

```json
{
  "ok": true,
  "action": "created",
  "taskId": "t1798620000000ab12cd",
  "projectId": "p1797476396032",
  "recordId": "recXXX",
  "ticketNo": "Amer2026123031"
}
```

（`action` 为 `"created"`、`"updated"` 或 `"skipped"`；`"skipped"` 时额外返回 `"reason": "empty_title"`、`"stale_event"` 或 `"no_change"`。错误响应返回对应 HTTP `400`/`401`/`403`/`409`/`413`/`500` 与 `{ "ok": false, "error": "...", "errorCode": "..." }`。）

## WAO 任务变更与评论摘要出站回写飞书工作流（`V267 task_external_outbound_config`）

覆盖已绑定外部 `record_id`（`task_external_sync.record_id IS NOT NULL`）的任务在 Web / Mac / CLI / MCP / NL / 聊天收集 / AI Run 状态流转下的字段变更及主任务评论变更，经事务提交后（`AFTER_COMMIT`）独立有界线程池按 `task_id` 短去抖串行重读最新已提交快照，异步 POST 到飞书多维表格「接收 Webhook 请求」工作流。

### 1. 出站扁平 JSON 载荷样例与字段说明

```json
{
  "event_id": "evt_4b8c3f1d7a924b60b1d2e5f8c3a19044",
  "event_type": "task_updated",
  "project_id": "p1797476396032",
  "source_table_id": "tblHWw1UdP4oFKiE",
  "record_id": "recAbC123456",
  "ticket_no": "Amer2026123031",
  "wao_task_id": "t1798620000000ab12cd",
  "title": "排查核心交换机端口丢包",
  "description": "排查记录\n- 现象：10G 端口偶发 CRC 错误\n节点 | 状态\nnode-1 | 异常\n[图片: 监控曲线]",
  "status": "处理中",
  "has_feishu_status": true,
  "priority": "P1",
  "due": "2026-12-31",
  "completed_at": "",
  "latest_comments_text": "[12-31 15:20] 娃弟：已更换光模块观察中 [图片]\n[12-31 14:10] 娃哥：先拉近 24 小时丢包曲线",
  "latest_comment": "[12-31 15:20] 娃弟：已更换光模块观察中 [图片]",
  "updated_at": "2026-12-31T15:20:05+08:00"
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `event_id` | string | 本次出站投递事件 ID（`evt_...`） |
| `event_type` | string | `task_updated`（任务字段变更，或同窗口同时含字段与评论变更）、`comment_updated`（仅主任务评论增改删）或 `outbound_test`（手工连通性测试） |
| `project_id` | string | WAO 项目 ID |
| `source_table_id` | string | 来源多维表格 ID（映射行明确指定具体表 ID 时优先使用；映射为 `""` 或 `"default"` 时自动回退为项目出站配置的 `sourceTableId`；若二者均为不同具体表 ID 则跳过出站防跨表误推） |
| `record_id` | string | 飞书多维表格记录 ID（供工作流「查找记录 / 修改记录」定位） |
| `ticket_no` | string | 绑定工单编号（无则 `""`） |
| `wao_task_id` | string | WAO 任务 ID |
| `title` | string | 任务标题 |
| `description` | string | 已剥离底部飞书同步信息块并由 Markdown 转成的干净纯文本（站内图片转为 `[图片: alt]` 或 `[图片]`，表格转为 `列1 \| 列2`） |
| `status` | string | 仅 4 个双射状态做 1:1 映射：`待办→待处理`、`进行中→处理中`、`待验证→待确认`、`已完成→已完成`；WAO 特有状态（`收集中`、`AI 进行中`、`已放弃` 等）输出 `""` |
| `has_feishu_status` | boolean | 当 `status` 为 4 个双射状态之一时为 `true`，否则 `false`；飞书工作流应按此布尔值决定是否回写多维表格状态列，避免覆写 WAO 特有状态 |
| `priority` | string | `P0` / `P1` / `P2` / `P3` 原样回写，其他输出 `""` |
| `due` | string | 预计完成时间（`yyyy-MM-dd`），未设置或已清空时为 `""` |
| `completed_at` | string | 仅状态为 `已完成` 且存在系统完成时间时输出 `Asia/Shanghai` `yyyy-MM-dd`，否则为 `""` |
| `latest_comments_text` | string | 主任务最近 5 条评论按时间倒序（最新在前）格式化的单向只读纯文本摘要（`[MM-dd HH:mm] 作者名：正文`，图片转 `[图片]`，上限 2000 字符） |
| `latest_comment` | string | 最新 1 条主任务评论的精简摘要（上限 300 字符，无评论为 `""`） |
| `updated_at` | string | 任务最新更新时间（`Asia/Shanghai` ISO-8601） |

### 2. 安全配置接口与操作步骤（仅限已登录管理员且有权访问目标项目）

所有接口均要求浏览器管理员会话（未登录返回 `401`，非管理员返回 `403`，项目不存在或无权访问返回 `404`），响应头固定 `Cache-Control: no-store`，绝不回显明文 Webhook URL 或 Bearer Token。

| 路径 | 行为 |
| --- | --- |
| `GET /api/projects/{projectId}/external-sync/outbound?sourceType=feishu_bitable` | 读取项目出站配置脱敏视图：`{ configured, id, projectId, sourceType, sourceTableId, enabled, webhookUrlPreview, hasBearerToken, timeoutMs, maxRetries, createdAt, updatedAt }` |
| `PUT /api/projects/{projectId}/external-sync/outbound` | 新增或部分更新配置：`{ sourceType?, sourceTableId?, enabled?, webhookUrl?, bearerToken?, clearBearerToken?, timeoutMs?, maxRetries? }`。传入新 `webhookUrl` 或目标 `enabled = true` 时强校验 HTTPS、UTF-8 长度 ≤ 2048B、域名白名单（默认 `*.feishu.cn,*.larksuite.com`）与 DNS/IP SSRF 拦截（含 IPv6 过渡前缀）；仅传 `{"enabled": false}` 紧急禁用时不触发在线 DNS 解析。目标地址与 Bearer 密钥分别经 `VaultCryptoService`（AES-256-GCM）加密存储；省略 `webhookUrl` 或 `bearerToken` 保留既有密文，显式传 `clearBearerToken: true` 才清空密钥 |
| `DELETE /api/projects/{projectId}/external-sync/outbound?sourceType=feishu_bitable` | 幂等删除项目出站配置 |
| `POST /api/projects/{projectId}/external-sync/outbound/test?sourceType=feishu_bitable` | 使用已保存配置发送一条 `event_type = "outbound_test"` 非破坏性探测请求（携带 `Authorization: Bearer` 头，禁止重定向，不重试），返回 `{ ok, httpStatus, message }` |

**配置步骤**：
1. 在飞书多维表格创建自动化流程：触发器选「接收 Webhook 请求」（记录生成的 HTTPS Webhook URL 及校验 Token），后续节点按 `record_id`（或 `ticket_no`）查找并修改记录，状态列通过分支判断 `has_feishu_status == true` 再写入 `status`；
2. 以 WAO 管理员账号登录，调用 `PUT /api/projects/{projectId}/external-sync/outbound` 写入 `webhookUrl`、`bearerToken`、`sourceTableId` 并将 `enabled` 置为 `true`；
3. 调用 `POST /api/projects/{projectId}/external-sync/outbound/test` 确认返回 `ok: true`；
4. 在 WAO 修改一条已绑定 `record_id` 的任务（或追加评论），核查飞书多维表格更新结果及 `task_external_sync.last_outbound_status = 'SUCCESS'`。
