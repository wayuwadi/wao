# WAO 开发约定

唯一维护仓库是 `https://github.com/wayuwadi/wao.git`。维护浏览器产品与 `wao-client` 中的 Mac 版。桌面端复用 `wao-web` 的入口和业务界面。Windows 桌面版停止构建、发包和例行验收。

先阅读 `README.md`、`docs/architecture.md` 和相关当前规范，再修改代码。开发与构建必须遵循[工程约定](docs/ci-cd.md)。旧方案在 Git 历史中查看。

- 使用 Vue 3、TypeScript、Spring Boot 3、Java 17、MyBatis-Plus、MySQL 9 和 Flyway，不擅自更换技术栈。
- Java 包名 `cn.wayuwa.wao.*`；响应统一为 `ApiResponse<T>`；前端 API 集中在 `wao-web/src/api/`。
- 两位维护者从最新 `main` 开发，在本机完成相称验证后提交并推送到 `main`。遇到并发提交先同步并复测，禁止强推。需要审阅时可用 PR。中文 Conventional Commits，正文包含“改动：”“原因：”“验收：”。
- Flyway 新增唯一版本，不修改已交付迁移，不关闭校验或运行 `repair` 隐藏错误。原生产的兼容资源由服务器私有配置管理。
- 不提交真实 `.env`、Token、Webhook、OAuth 会话、私钥、备份、日志、运行数据或个人截图；测试使用虚构数据。
- 不重置用户数据库，不删除上传文件或修改密码库密钥。发布前确认环境、备份、版本和回退路径；公开仓库不授予生产操作权限。
- GitHub 用于源码同步、按需审阅和 main 更新群通知。GitHub Actions 仅用于群通知，禁止为日常构建或发布运行或等待 GitHub Actions，也不要启动 Jenkins 替代。网页和服务端按单独的发布任务交付，生产仅接收受信任的 `main`。
- 不自动领取或关闭用户任务，不发送消息；这些操作需要当前用户授权。
- 用户要求在 WAO 账号里保存小记、记待办或操作其他工作区内容时，使用 [wao-workspace](.codex/skills/wao-workspace/SKILL.md)。通过工作区 MCP 或 CLI 后台办理并核验，缺少授权时说明所需操作和范围，不接管桌面。
- HTTP API、工作区 MCP 和 CLI 能力说明随功能同步，不把新能力自动授予旧令牌。
- 界面沿用 `docs/design/wao-ui-system.md`、现有主题 token 和公共组件；设置布局遵循 `docs/design/settings-ui-pattern.md`。
- 编辑功能覆盖草稿、保存失败和并发修改；按需求完成真实链路验收，不把“合并”报告为“已上线”。
- Mac 日常从当前任务工作区运行 `npm --prefix wao-client run desktop:dev`，保持「WAO 开发版」开启并热更新。开发版默认连线上服务，按真实登录、权限、同步和业务操作验收。仅在检验离线场景时显式传 `--offline`。共享页面仍按改动范围检查网页。见[桌面开发指南](wao-client/README.md#日常开发)。
- 两台 Mac 各自启用[本机跟进 main](docs/ci-cd.md#两台-mac-各自构建和升级)，在独立检出中自动拉取、构建和签名。也可运行 `bash wao-client/scripts/build-mac.sh main-update` 手动准备更新。同一提交已签名就绪时复用本机包。
- 构建成功后以 App 左下角的升级箭头提示当前用户。由用户点击「重启并升级」，保护未保存的编辑，保留旧包，禁止强退或覆盖运行中的应用。分别记录已推送提交、更新就绪和实际安装版本。

提交前运行相称测试并检查暂存内容。页面修改运行类型检查、相关 Vitest 和 UI 规范检查。
