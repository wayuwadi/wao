# WAO 工程约定 · 本机开发与 Mac 构建

自 2026 年 12 月 11 日起，WAO 两位维护者都使用 Apple 芯片 MacBook Pro。仓库根目录的 [AGENTS.md](../AGENTS.md) 要求每个 WAO Agent 遵守本约定。GitHub 用于源码同步和按需审阅。源码检查、桌面构建和 Mac 签名在各自的 Mac 上执行。Windows 桌面安装包停止构建、分发和例行验收。

```mermaid
flowchart LR
    Dev["本机开发与验证"] --> Main["推送 GitHub main"]
    Main --> First["本台 Mac 检查版本与摘要"]
    Main --> Second["另一台 Mac 检查版本与摘要"]
    First --> Upgrade1["提前构建并验签，点击后升级"]
    Second --> Upgrade2["提前构建并验签，点击后升级"]
```

## 本机开发与提交

1. 每项工作基于最新 `main`。桌面交互使用常驻的「WAO 开发版」热更新验收，默认连接线上 WAO，使用真实登录和同步路径。根据改动运行相关测试、类型检查、UI 规范检查或后端验证，检查暂存内容和凭据，再提交中文 Conventional Commit。
2. 两位维护者可将已验证的提交正常推送到 `main`。推送遇到更新时，先同步、处理冲突并复测，再推送，禁止强推。需要审阅时可使用 PR，解决讨论并根据本机结果合并。
3. GitHub Actions 保持关闭。交付不依赖 GitHub 检查、安装包、通知卡片或部署结果，也无需启动 Jenkins 完成日常桌面交付。

## 两台 Mac 各自构建和升级

首次装好 Xcode Command Line Tools、Rust、Node.js、npm 和 Python 3。在每台 Mac 的最新仓库根目录启用本机跟进。

```bash
bash wao-client/scripts/mac-main-watch.sh install
```

Mac 登录后，LaunchAgent 约每分钟检查一次官方 `main`。远端提交变化时，在 `~/Library/Application Support/WAO-Main-Build` 下的独立仓库执行 fetch，写出目标版本、提交和最近 30 条第一父链摘要。发现比已安装版本新的提交后，自动快进独立检出，在后台构建、签名并验签。每个第一父链提交计一个版本，包含文档和服务端变更。

用户点击升级时，App 优先使用已验证的本机包。包尚未就绪时才写入一次性请求，等待正在进行的构建或发起重试。程序只允许干净的官方 `main` 快进，依赖锁或 Node.js 版本变化时更新依赖。未合入的工作区可继续开发。用 `status` 查看处理进度，用 `uninstall` 停止跟进。失败保留原版本和重试入口，构建日志在同目录的 `build.log`。

需要手动准备更新时，在已安装依赖的干净 `main` 运行以下命令。若开发工作区有未提交改动，可使用单独检出或由本机跟进完成。

```bash
git switch main
git pull --ff-only origin main
bash wao-client/scripts/build-mac.sh main-update
```

构建入口核对官方仓库及远端 `main` 的提交，在构建前后检查源码一致性。同一提交的本机更新包已通过签名和摘要核验时直接复用。Mac 版本按平台配置和 `main` 第一父链的提交计数自动生成，同一提交在两台 Mac 上得到同一版本号。构建期间若有新提交导致校验失败，同一请求自动跟进一次。同一提交构建失败后等待 30 分钟再自动尝试。新提交或用户主动点击可立即重试。

每台 Mac 使用自己的本机签名和更新目录，构建完成后把验签所需的清单和更新包放到本机。已接入的 WAO 每分钟对比正在运行的构建与目标版本。点击前可在左下角或「同步与备份」查看更新。后台准备完成后不会主动安装。仅点击升级的解锁会话继续等待同步、保存编辑、备份旧包并重启。更新目录固定使用一份待安装包和一份回退包。下一次检查确认已安装相同提交或更高版本后回收待安装包。切换账号或退出后，后续会话需重新点击。首次接入、回退和环境说明见[桌面指南](../wao-client/README.md#后台升级)。

交付时记录提交 SHA、Mac 构建版本和更新就绪情况。用户点击后核对实际运行版本及关键功能。两台机器分别核对。

## main 更新群通知

指定一台常用 Mac 安装 [main 通知脚本](../scripts/main_notify.py)。它由当前用户的 launchd 每分钟读取官方仓库的 `main`，通过[群机器人接口](api.md#成员消息)投递更新卡片。通知独立于编译、安装和生产发布。只在一台机器上启用，避免多个通知任务向同一群重复发送。

在消息通知群取得专用机器人的 Webhook 地址，运行 `python3 scripts/main_notify.py install` 后在隐藏提示中输入。地址只接受 WAO 线上群机器人，密钥保存在 macOS 钥匙串中。首次安装以当时的远端提交为起点。运行副本、独立裸仓库和投递进度位于 `~/Library/Application Support/WAO-Main-Notify`。更新脚本或更换机器人后再次安装会保留进度。任务不执行远端仓库代码。

直接推送和合并均按第一父链顺序发送，每轮最多五条。机器休眠或离线时通知会延后，恢复后继续检查。只有收到有效消息序号才自动推进进度。

- `python3 scripts/main_notify.py status` 查看上次结果、提交和消息序号。连接失败或机器人明确拒绝请求时，修复网络或权限后会重试。
- 若出现 `pending`，先按提交号核对群记录。机器人接口没有幂等键，回执不确定时暂停自动重发。已收到时运行 `python3 scripts/main_notify.py resolve --sha 完整提交号 --result delivered`，确认未收到时改用 `--result retry`。
- `python3 scripts/main_notify.py uninstall` 停用本机通知并移除专用钥匙串条目，保留投递进度。迁移到其他设备或服务端前先停用原任务。

## 网页与服务端

推送 `main` 只同步代码，Mac 本机升级只更换本机 App。网页资源和服务端有单独的生产发布任务时，从受信任的 `main` 构建，沿授权的运行协调器交付。按[部署和数据保护](deployment.md)核对备份、兼容迁移、制品、回退路径以及实际线上版本。
