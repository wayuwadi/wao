---
name: wao-dev-batch-delivery
description: WAO 公开主仓库的本地验证、main 提交和 Mac 本机构建约定。
---

# WAO 验证和交付

遵循根 [AGENTS.md](../../../AGENTS.md) 和[工程约定](../../../docs/ci-cd.md)。从最新 main 开发，在本机验证后推送。需要审阅时使用 PR。

每台 Mac 各自执行 `bash wao-client/scripts/build-mac.sh main-update`，由用户点击 App 左下角升级。GitHub Actions 和 Windows 桌面构建已停用。网页与服务端遵循独立的[部署约定](../../../docs/deployment.md)。
