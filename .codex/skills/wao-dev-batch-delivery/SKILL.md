---
name: wao-dev-batch-delivery
description: WAO 公开主仓库的本地验证、main 提交和 Mac 本机构建约定。
---

# WAO 验证和交付

遵循根 [AGENTS.md](../../../AGENTS.md) 和[工程约定](../../../docs/ci-cd.md)。从最新 main 开发，在本机验证后推送。需要审阅时使用 PR。

开发交互使用默认联网的「WAO 开发版」并保留热更新。每台 Mac 各自安装本机跟进程序，或执行 `bash wao-client/scripts/build-mac.sh main-update` 手动准备更新，由用户点击 App 左下角升级。网页与服务端遵循独立的[部署约定](../../../docs/deployment.md)。
