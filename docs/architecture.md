# 当前架构

Vue 3 浏览器界面通过 Spring Cloud Gateway 访问 Spring Boot 业务服务。MySQL 保存账号、任务、项目、文档、文件和共享状态，Flyway 管理结构版本；Redis 和 Nacos 按部署环境提供。

```mermaid
flowchart LR
  Mac[Mac / wao-client] --> Local[(每账号 SQLCipher)]
  Mac --> Gateway
  Browser[浏览器 / wao-web] --> Gateway[wao-gateway]
  iPhone[iPhone / wao-ios] --> Gateway
  Gateway --> Server[wao-server]
  Server --> Database[(MySQL)]
  Server --> APNs[Apple 推送服务]
  APNs --> iPhone
  Server --> External[用户配置的外部服务]
  Main[公开 main] --> Monitor[各 Mac 检查版本和提交摘要]
  Monitor -->|发现新版本| MacBuild[独立检出后台构建与验签]
  MacBuild -->|用户点击升级| Mac
  Main --> Notify[GitHub Actions 发送 WAO 群通知]
  Main --> Publisher[按需授权的生产发布]
  Publisher --> Artifacts[独立版本制品]
  Artifacts --> Runtime[既有运行协调器]
  Private[私有配置和密钥] --> Runtime
```

后端使用 Java 17、Spring Boot 3.2.4、MyBatis-Plus、Flyway；前端使用 Vue 3、Vite、TypeScript、Pinia、Vue Router、Ant Design Vue。接口以 `/api/` 为前缀，统一返回 `ApiResponse<T>`。

`wao-game` 提供浏览器放松和练习内容；`wao-cli` 使用用户自己的工作区令牌；`agent-server` / `agent-web` 是可选内容工作台。桌面试用版复用 wao-web 的 Vue 路由、页面和主题，通过本地 Tauri 命令读写加密库，联网后由 Rust 使用成员会话访问网关。其他历史客户端仅供追溯。详见 [桌面架构与验收](../wao-client/README.md)。

[iPhone 试用版](../wao-ios/README.md)用 SwiftUI 展示消息、待办、日程、小记和密码本。通过 HTTPS 成员会话复用 `/api/auth`、`/api/conversations`、`/api/docs`、`/api/tasks`、`/api/preferences/smart-list/items`、`/api/calendar/agenda`、`/api/vault` 和已有分享读取接口。待办按账号和操作编号提交，编辑沿用任务版本，日程沿用修改编号及修订号。密码本经过设备验证，明文只按需读取，不写入草稿或缓存。语音留言和视频以聊天附件发送。设备端按账号和成员隔离，在受文件保护的应用目录（排除系统备份）持久化非敏感会话档案、草稿、未确认消息、会话列表与各会话最近 60 条消息、待办/小记/日程/订阅日历/联系人/机器人版本/密码本目录元数据、消息转待办与转小记状态标识、幂等本地同步队列，以及带 120 MB LRU 上限的磁盘媒体缓存（头像、聊天缩略图与原图、小记配图及已播放语音）。冷启动零网络阻塞秒开，弱网/断网仅在明确 401 时登出；离线期间暂停无效轮询，恢复联网自动校验会话、冲洗队列、重发失败消息并刷新聊天。消息重试沿用 nonce，小记创建沿用草稿 ID，编辑提交 expectedRev。前台按会话未读序号提醒。锁屏与后台使用可选的 APNs 通道，设备注册绑定主站 JDBC 登录会话，设备令牌加密保存。消息提交后异步检查接收资格，推送不包含正文。不新增工作区令牌、MCP 或 CLI 授权。

[双人私聊备份](api.md#成员消息)由独立调度任务读取指定双方的 WAO 私聊，复用原知识库与按日文档写入逻辑。迁移保留历史，暂停旧飞书归档。写入前检查目标库所有人和双人权限，工作区令牌和 WeKnora 内容同步排除该库。

日常桌面交付见[本机开发与 Mac 构建约定](ci-cd.md)。线上网页和服务端使用 Windows 原生服务和云端 HTTPS 入口。主机、私有路径、凭据和运行状态由服务器管理。

数据库、加密密钥、上传内容和配置独立于 Git 工作目录。代码更新产生新制品，交给既有协调器，不移动或重建用户数据目录。原生产继续使用受保护的历史 migration 资源，保持既有校验和。

任务标签使用 V197 `task_labels(task_id,sub_id,revision,labels_json)` 独立存储，防止旧客户端全文保存丢失新属性。父子转换随原事务迁移关联。个人收集箱为空项目任务，按负责人隔离；前端工作台复用项目清单和详情编辑，象限规则通过成员偏好持久化。详见 [任务工作台规范](specs/task-workspace-labels-2026-10-29.md)。
