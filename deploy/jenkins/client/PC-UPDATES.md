# Mac 和 Windows 试用版一起更新

两端采用同一版本、同一个 main 提交和同一次成功的 PC desktop 构建。公开 CI 只构建、测试、归档，不接触发布密钥。Windows 维护者用原 Tauri 私钥签名，私有 Jenkins 校验后发布。这里的签名用于客户端更新验签，不包含 Windows Authenticode 或 Apple Developer ID 公证。正式 Mac 分发仍按 wao-client/README.md 执行。

## 首次接入

- 签名机安装 Git、Node 24、Python 3.11 以上（命令 python）、GitHub CLI 和 minisign，gh 登录后应能读取主仓库 Actions 制品。使用干净的可信 main。在加载密钥前安装依赖。私有环境设置 TAURI_SIGNING_PRIVATE_KEY_PATH 指向与 tauri.conf.json 原公钥配对的 Tauri 私钥，密码由本机安全环境提供给 TAURI_SIGNING_PRIVATE_KEY_PASSWORD。不要把口令写进命令、仓库或公共 CI。不要使用 Mac 本机专用密钥。没有原密钥时，旧客户端无法直接信任新包。
- 私有 Jenkins 新建独立 Pipeline from SCM，固定 wayuwadi/wao 的 main，脚本为 deploy/jenkins/client/Jenkinsfile.updates。仅在受信任的 windows 节点提供 Git、PowerShell 7、Python 3.11+ 和 minisign。禁止 PR、Fork 和非维护者改动此任务。Jenkins 不需要私钥。
- 为两台机器设置 WAO_PC_INBOX，指向同一私有收件目录（可用各自的绝对路径），签名账号可写，Jenkins 可读。仅 Jenkins 设置 WAO_RUNTIME_ROOT 为现有 Windows 部署根目录，WAO_PC_RELEASE_DIR 为服务端 wao.desktop.release-dir 对应的本地绝对路径，默认在服务账号的 ~/.wao/desktop-releases。收件和发布目录均在仓库外，相互独立，发布目录仅允许 Jenkins 写入，服务端只读。
- 先上线支持共享清单的服务端。Jenkins 每五分钟检查一次，仅在 active.json 的 sha 与检出提交一致时处理该提交。原分平台清单在首次成功切换前继续生效。

## 每次发版

提交前使用 `npm --prefix wao-client run pc:version -- <更高版本>` 同步提升两端版本。合并 main 后等待 PC desktop 成功。若当前 main 没有构建或制品超过七天，在 main 手动运行该工作流。签名机在仓库根目录执行以下 PowerShell 命令，依赖未变时可复用已验证的安装。

```powershell
git switch main
git pull --ff-only
npm ci --prefix wao-client
npm --prefix wao-client run pc:sign -- --inbox "$env:WAO_PC_INBOX" --notes "本次改动说明"
```

签名命令校验构建来源、制品名与 GitHub SHA-256，签两个包以及绑定提交、版本、说明和文件摘要的 release.json。仅当三份签名均通过原公钥验证时才将完整目录移交 Jenkins。不要重签、替换同版本文件。若 main 已前进，应拉取并使用新提交对应的成功构建。

## 验收和回退

Jenkins 从收件目录复制快照，验签后保留原文件，先放两个版本化包，最后原子替换根目录 latest.json。用授权桌面账号检查两个平台的 latest.json 版本、下载和验签。分别确认左下角升级、草稿保护、自动重启、实际运行版本及本地数据。alpha.7 之前未接入更新的版本需要一次覆盖安装。独立离线空间不请求账号更新。

中断后先核实没有发布进程再清理残留的 .publishing 空目录并重试。回退先暂停此任务，再将 history 中上一版清单复制到同卷临时文件并原子替换根清单。首次发布可移走根清单恢复原分平台读取。保留历史安装包供在途下载。回退只停止后续分发，已安装或已缓存的版本须用更高版本修复。
