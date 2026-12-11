---
name: pr-auto-merge
description: WAO 公开主仓库的 PR 验证和维护者合并约定。
---

# PR 验证与合并

遵循根 AGENTS.md、CONTRIBUTING.md 和 docs/ci-cd.md，只维护 wayuwadi/wao。需要 PR 审阅时，先在本地完成相称测试，检查文本、迁移编号、权限及保存行为冲突。

在本机检查源码和敏感内容，依据实际检查结果与维护者授权合并。GitHub Actions 已停用。Mac 更新与生产发布分别按工程约定执行。

不要从 Fork/PR 执行生产部署或读取私有配置；不将合并报告为已上线，不泄露凭据或用户数据。
