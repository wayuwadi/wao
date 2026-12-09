# 部署工具

GitHub Actions 的生产交付与 Windows2 接收器见[CI/CD 流程](../docs/ci-cd.md)。切换完成前既有生产入口仍是 `jenkins/windows-build-deploy.ps1`。

仓库中的旧 Linux、Docker 多节点、Runner 和原生客户端脚本仅保留历史源码，不作为当前生产操作入口。不要根据旧脚本创建或删除节点、数据卷或数据库。
