# WAO 开发约定

唯一维护仓库是 `https://github.com/wayuwadi/wao.git`。维护浏览器产品与 wao-client 中的 Mac 和 Windows 离线试用版。其他历史客户端仅供追溯。桌面端复用 wao-web 的入口和业务界面，使用独立构建与签名流程，禁止在公开 CI 使用发布凭据。

先阅读 `README.md`、`docs/architecture.md` 和相关当前规范，再修改代码。旧方案在 Git 历史中查看，不据此操作生产。

- 使用 Vue 3、TypeScript、Spring Boot 3、Java 17、MyBatis-Plus、MySQL 9 和 Flyway，不擅自更换技术栈。
- Java 包名 `cn.wayuwa.wao.*`；响应统一为 `ApiResponse<T>`；前端 API 集中在 `wao-web/src/api/`。
- 同一次对话提出的需求与 BUG 合并到一个 PR，基于最新 `main`；已有未合并 PR 被整合时，解决冲突并明确替代关系；中文 Conventional Commits，正文包含“改动：”“原因：”“验收：”。
- Flyway 新增唯一版本，不修改已交付迁移，不关闭校验或运行 `repair` 隐藏错误。原生产的兼容资源由服务器私有配置管理。
- 不提交真实 `.env`、Token、Webhook、OAuth 会话、私钥、备份、日志、运行数据或个人截图；测试使用虚构数据。
- 不重置用户数据库，不删除上传文件或修改密码库密钥。发布前确认环境、备份、版本和回退路径；公开仓库不授予生产操作权限。
- PR 应同步最新 main，通过相称验证和必需 CI，并解决审阅讨论。本任务创建或用户明确批准的 PR 默认用 GitHub 自动 squash 合并，核对目标提交并等待合并结果。发布后核对实际版本、健康状态和相关页面。
- 生产仅接收受信任 main。交付流程与 Jenkins 至 GitHub Actions 的切换条件见 docs/ci-cd.md。Fork 和 PR 作业只运行无生产凭据的检查。
- 不自动领取或关闭用户任务，不发送消息；这些操作需要当前用户授权。
- HTTP API、工作区 MCP 和 CLI 能力说明随功能同步，不把新能力自动授予旧令牌。
- 界面沿用 `docs/design/wao-ui-system.md`、现有主题 token 和公共组件；设置布局遵循 `docs/design/settings-ui-pattern.md`。
- 编辑功能覆盖草稿、保存失败和并发修改；按需求完成真实链路验收，不把“合并”报告为“已上线”。
- PC 默认指 Mac 和 Windows。两端同步开发、修复和验收，用户无需逐次提醒。共享业务使用同一份 wao-web 代码，同一 PR 和提交验证网页、Mac 与 Windows。原生能力通过平台适配提供等价操作，无法对齐时明确记录差异和影响。
- 代码合入 main 后自动发布服务端和网站资源，并单独构建、验证 Windows x64 试用安装包。交付 PR 时等待对应 main 制品，下载 EXE 后提供安装包。Mac 构建、开发版检查和签名分发通过手动入口。
- PC 日常开发默认从当前任务的工作区运行 `npm --prefix wao-client run desktop:dev`，保持「WAO 开发版」和启动终端运行。前端改动保存后在原生窗口验收热更新，Rust 改动由 Tauri 增量编译并重启开发版。默认使用独立本地空间，双端复测使用同一提交或补丁。需要发版时，按改动范围选择界面或整包发布流程。见[桌面开发指南](wao-client/README.md#日常开发)。
- PC 发版在仓库根目录执行 `npm --prefix wao-client run pc:version -- <更高版本>` 一次更新两端。保留各自标识、系统凭据、签名及更新渠道。核对同一提交的 Mac 构建、Windows 安装与就地升级验证，分别报告网页上线、双端构建、分发、实际安装和验证状态。
- 本机以 Mac App 为主要验收端。保留旧包，保护未保存的编辑，禁止强退，核对实际运行版本和关键功能。
- 已接入本机更新的 Mac 使用 `bash wao-client/scripts/build-mac.sh local-update "本次改动说明"` 准备更高版本。先验证受信任的构建来源和版本，再生成仅本机可用的签名包。默认由用户点击「重启并升级」，不可直接覆盖或强退运行中的应用。明确区分更新已就绪和已安装。首次接入或恢复需保留旧包并正常退出。

提交前运行相称测试。Windows 发布输入测试：`pwsh -NoProfile -File tests/deployment/WindowsBuildInputs.Tests.ps1`。页面修改运行类型检查、相关 Vitest 和 UI 规范检查。
