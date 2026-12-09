# WAO 从 PR 到生产

这张图描述切换到 GitHub Actions 后的交付流程。开发者提交 PR。分支同步最新 main，必需检查通过且审阅讨论解决后，有写权限的维护者可以自行合并。外部 PR 由维护者审阅。

```mermaid
flowchart TD
    PR["开发者提交 PR"] --> CI["GitHub Actions · Source checks<br/>密钥扫描、部署测试、Web 回归"]
    PR --> PC["涉及桌面或共享界面<br/>Windows 和 macOS 构建、测试"]
    CI --> Review["维护者核对检查并合入 main"]
    Review --> Check["main 上的 Source checks 通过"]
    Check --> Build["Production delivery · GitHub 托管机器<br/>验证后端，构建 Web 和游戏，打包并计算摘要"]
    Build --> Stage["Windows2 接收并校验不可变制品<br/>静态更新复用已验证的后端"]
    Stage --> Serve["运行协调器切换版本"]
    Serve --> Verify["Actions 核对协调器回执、活动 SHA、首页与网关就绪"]
    Review --> Pair["相关改动触发 main 双端打包"]
    Pair --> Sign["维护者使用原密钥签署同一提交的双端包"]
    Sign --> Desktop["Actions 发起 desktop 发布"]
    Serve --> Desktop
    Desktop --> Users["Windows2 核对活动版本、验签并原子更新下载清单"]
```

在 GitHub 的 **Actions → Source checks** 看测试，在 **Production delivery** 看构建和上线结果。手动运行的 `stage` 只验证并暂存。正式网站发布以协调器回执、线上版本和网关就绪三项核对成功为准。桌面客户端还需由用户安装更新。

## 维护者切换步骤

1. 在 Windows2 使用受限的 OpenSSH 部署账号。将 `deploy/actions/receive.py` 与 `deploy/jenkins/client/{prepare-private-updates.py,verify-signatures.py,verify-tauri-signature.mjs}` 安装到管理员控制的目录。使用 Python 3.11+。双端验签可使用 minisign，或在私有配置中将 verificationNode 指向已受信任的 Node.js 24 可执行文件。两种路径均验证原公钥、更新包和签名收据。用独立部署公钥限定 forced command 为该 Python 和接收脚本的绝对路径，禁用口令、交互 shell、PTY 和所有转发。用普通 SSH 命令验证未知操作会被拒绝。生产接收脚本和配置只能由管理员写入。
2. 在同一管理员目录创建 `delivery.private.json`，设置 `runtimeRoot`、`desktopInbox`、`desktopReleaseDirectory` 为 Windows2 上已有的绝对路径。部署账号需要读取当前版本、兼容迁移和签名收件目录，写入发布目录、暂存清单、锁和协调器请求。若原协调器在替换 active.json 时重置文件 ACL，在 Windows2 配置固定任务 `WAO-Actions-ReadActive`，其唯一操作为授予部署账号该文件的读取权限；部署账号仅可启动任务。使用现有协调器服务和回退入口。数据库、上传目录和密码库密钥沿用服务原权限。
3. 在 GitHub 创建仅允许 `main` 的 `production` 环境。环境变量为 `WAO_DEPLOY_HOST`、`WAO_DEPLOY_PORT`、`WAO_DEPLOY_USER`，环境 secrets 为部署专用 SSH 私钥 `WAO_DEPLOY_KEY` 和从受信任管理通道核实的主机公钥行 `WAO_DEPLOY_KNOWN_HOSTS`。非标准端口的主机名使用 `[host]:port`。GitHub 托管 runner 需要能连到该受限入口。生产 Maven 构建临时读取原 V33，Windows2 复核最终 JAR 中的字节。私有 JAR 仅通过加密连接送往 Windows2。
4. 保持仓库变量 `WAO_CD_ENABLED` 未启用，在 `main` 的 Source checks 通过后手动运行 `stage`。核对 SHA、制品清单、Flyway 兼容资源 SHA-256、备份和上一个可回退版本。确认旧 Jenkins 两个发布任务空闲，停用其触发器，再把仓库变量设为 `true` 并手动运行 `deploy`。后续 main 的成功 Source checks 将自动触发网站发布。每次运行检查 main 最新提交，过期运行停止。stage 完成后继续运行当前版本。deploy 会核对提交、当前活动版本和不可变清单，条件匹配时直接发布已暂存的同一制品。GitHub 对比活动清单中的 SHA-256，仅传输新增和改动的静态文件。Windows2 将其余文件复制到新版本并逐个复核摘要。上传期间发布锁可用，接收完整制品后才加锁并复核活动版本。生产作业为低带宽 SSH 传输预留最多 330 分钟。
5. 桌面签名继续使用原有受信任签名机。签名包进入收件目录后在同一 main 提交运行 `desktop`。接收器只处理活动网站 SHA，与现有双端验签和原子清单切换共用实现。使用授权桌面账号验证下载和安装。
6. 首次正式发布核对网页、网关与相关功能。需要回退时先关闭 `WAO_CD_ENABLED`，等待在途交付完成，沿原协调器切换兼容旧制品并复核活动 SHA、就绪和数据。桌面回退沿原签名历史清单进行。只有恢复演练和生产验收完成后再移除旧 Jenkins 作业。切换时一次只保留一个生产发布者。

## 桌面更新自动发布

主分支的 PC desktop 为 Mac arm64 和 Windows x64 构建同一版本。正式版本沿用主版本号，以主分支提交的第一父链计数作为 alpha 序号，同一提交重跑沿用原版本。网页或后端单独更新时也生成配套安装包。

仓库变量 `WAO_DESKTOP_AUTO_ENABLED=true` 启用 Desktop update delivery。它等待网站切换到同一提交，通过生产环境已有的受限 SSH 入口发送短时下载地址，由 Windows2 直接取回两份 GitHub 原始 ZIP。Windows2 签名任务用 GitHub 的工作流、提交、仓库和制品摘要独立核对后，使用原生 Tauri CLI 为两端和发布收据签名。接收器按活动网站公钥验签，最后原子切换共享清单。迟到的构建让位于更新的 main。可在 Actions 手动重跑 Desktop update delivery 恢复中断的交付。

私有主机配置如下。

- 在接收器 `delivery.private.json` 增加 `desktopQueue`，部署账号对该传输目录有修改权限、对 `desktopInbox` 有读取权限。更新管理员维护的 `receive.py` 和 `prepare-private-updates.py`。
- 签名任务使用独立的非管理员账号。管理员安装本仓库的 `sign_desktop.py`、`receive.py`、Node 和与 `wao-client/package-lock.json` 匹配的 Tauri CLI。签名目录放置 `updater.key` 和 `updater.key.pub`。同目录私有配置包含 `desktopQueue`、`desktopInbox` 和指向受信任 Node 程序的 `verificationNode`。任务账号可读取程序和密钥、读取传输目录、写入签名收件目录。接收器的 `verificationNode` 指向部署账号可执行、由管理员维护的 Node 程序。签名收件目录向部署账号授予继承的只读权限。部署账号不能读取签名密钥。私钥备份须按主机私有凭据流程保存。
- 在任务计划程序按分钟执行 `python sign_desktop.py`，设置同一时刻仅允许运行一个实例。程序只处理当前 main 的完整制品对，失败可重试。网页活动版本、签名收据和两端验签均满足后，Actions 才报告发布成功。
- 首次换钥由成员从 WAO 授权下载入口安装一次带新公钥的正式基础包，保留现有应用标识与账号数据。之后联网登录，应用准备好更新后点击「升级」。发布状态和用户实际安装版本分别核对。停用自动发布可关闭 `WAO_DESKTOP_AUTO_ENABLED`；回退清单沿用现有签名历史。
