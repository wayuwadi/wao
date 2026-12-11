# WAO 工程约定 · 本机开发与 Mac 构建

自 2026 年 12 月 11 日起，WAO 两位维护者都使用 Apple 芯片 MacBook Pro。仓库根目录的 [AGENTS.md](../AGENTS.md) 要求每个 WAO Agent 遵守本约定。GitHub 用于源码同步和按需审阅。源码检查、桌面构建和 Mac 签名在各自的 Mac 上执行。Windows 桌面安装包停止构建、分发和例行验收。

```mermaid
flowchart LR
    Dev["本机开发与验证"] --> Main["推送 GitHub main"]
    Main --> First["本台 Mac 同步并签名构建"]
    Main --> Second["另一台 Mac 同步并签名构建"]
    First --> Upgrade1["本机 WAO 左下角点击升级"]
    Second --> Upgrade2["本机 WAO 左下角点击升级"]
```

## 本机开发与提交

1. 每项工作基于最新 `main`。桌面交互优先在「WAO 开发版」验证。根据改动运行相关测试、类型检查、UI 规范检查或后端验证，检查暂存内容和凭据，再提交中文 Conventional Commit。
2. 两位维护者可将已验证的提交正常推送到 `main`。推送遇到更新时，先同步、处理冲突并复测，再推送，禁止强推。需要审阅时可使用 PR，解决讨论并根据本机结果合并。
3. GitHub Actions 保持关闭。交付不依赖 GitHub 检查、安装包、通知卡片或部署结果，也无需启动 Jenkins 完成日常桌面交付。

## 两台 Mac 各自构建和升级

首次装好 Xcode Command Line Tools、Rust、Node.js、npm 和 Python 3。在仓库根目录安装三处依赖，相关锁文件变化时重新安装对应依赖。

```bash
npm ci --prefix wao-game
npm ci --prefix wao-web
npm ci --prefix wao-client
```

有新提交时，每台 Mac 的 Agent 从干净的 `main` 运行以下命令。若开发工作区有未提交改动，使用独立的干净检出。

```bash
git switch main
git pull --ff-only origin main
bash wao-client/scripts/build-mac.sh main-update
```

构建入口核对官方仓库及远端 `main` 的提交，在构建前后检查源码一致性。Mac 版本按平台配置和 `main` 第一父链的提交计数自动生成。同一提交在两台 Mac 上得到同一版本号。构建使用临时配置覆盖，源码中的平台版本无需随日常提交修改。构建期间若有新提交，更新应基于重新同步后的版本准备。

每台 Mac 使用自己的本机签名和更新目录，构建完成后把验签所需的清单和更新包放到本机。已接入更新的 WAO 解锁后约每分钟检查一次，左下角显示升级箭头，也可在「同步与备份」手动检查。由用户点击升级，App 负责保存编辑、等待同步、备份旧包和重启。首次接入、回退和环境说明见[桌面指南](../wao-client/README.md#后台升级)。

交付时记录提交 SHA、Mac 构建版本和更新就绪情况。用户点击后核对实际运行版本及关键功能。两台机器分别核对。

## 网页与服务端

推送 `main` 只同步代码，Mac 本机升级只更换本机 App。网页资源和服务端有单独的生产发布任务时，从受信任的 `main` 构建，沿授权的运行协调器交付。按[部署和数据保护](deployment.md)核对备份、兼容迁移、制品、回退路径以及实际线上版本。
