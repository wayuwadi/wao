# WAO · iPhone 试用版

打开 WAO 后使用与 Mac 相同的邮箱和密码登录。底部只有「消息」和「小记」。首版面向 iOS 17 及以上的 iPhone，竖屏，使用系统明暗主题。左上角头像可查看版本和退出登录。

## 在自己的 iPhone 上签名运行

如已拿到 Xcode 工程压缩包，解压后直接打开 WAO.xcodeproj。仓库检出则先按下方步骤生成工程。

1. 在 Mac 上打开 Xcode，完成首次启动，安装 iOS 支持。在 Xcode → Settings → Accounts 添加自己的 Apple 账号。
2. 用数据线连接并解锁 iPhone，按提示信任这台 Mac。配对后，按 Apple 提示在 iPhone「设置 → 隐私与安全性 → 开发者模式」开启并确认重启。
3. 在 Xcode 左侧点 WAO 工程，选 TARGETS → WAO → Signing & Capabilities。勾选 Automatically manage signing，Team 选自己的团队或 Personal Team。如果标识已被占用，改成自己唯一的 Bundle Identifier，后续更新沿用同一标识和团队。
4. 顶部选择 WAO 和自己的 iPhone 16 Pro，按 ⌘R。首次安装时按系统提示信任自己的开发者身份。使用个人免费团队时，描述文件有效期通常为 7 天，到期重新构建安装。升级时保留原应用以保存本机草稿。

如果使用导出的工程包且希望先生成 IPA，可在完成 Xcode 首次启动后双击工程内的「生成未签名IPA.command」，也可在工程目录运行 `bash scripts/build-iphone.sh package`。脚本使用压缩包中现成的工程和图标，在本地生成设备版 IPA 和校验文件，不要求安装 XcodeGen。

通过自有签名工具安装时，选择 WAO-iPhone-0.4.1-unsigned.ipa，使用自己的开发证书和包含该设备的有效描述文件重新签名后安装。未签名包无法在手机上直接打开。请勿将账号、私钥、描述文件或个人数据上传到陌生签名网站。

参见 Apple 的[个人团队说明](https://developer.apple.com/help/account/basics/about-your-developer-account)、[开发者模式](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)和[运行到设备](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)。

## 功能与边界

**保存前请注意**，列表只筛选本人小记。保存或另存为新小记时会同步到工作区，其他有权限的成员可以查看，新建还可能触发飞书群通知。仅关闭编辑器会保留本机草稿。

- 消息支持查看现有私聊和群聊，按联系人发起会话，按未读、私聊、群聊筛选，加载历史，发送文字和附件。长按消息可复制、回复或添加表情回应。照片用系统选择器选取，发送前转换为 JPEG。消息在前台定期刷新，暂不提供后台推送、语音视频通话。
- 点输入栏笑脸，搜索并选择与 Mac 共用的飞书表情。点消息旁的笑脸可以回应，点自己已选的回应可以撤销。表情与文字一起发送，输入框里以方括号显示名称，发出后在消息内显示图案。
- 点相机按钮拍照，首次使用需允许相机权限。确认照片后会加入当前聊天草稿，点发送后才会上传。也可以从相册按顺序选择照片。每条消息最多 9 张，缩小至长边不超过 1920 像素的 JPEG，可以移除单张或附带文字。发送时显示上传进度，收到服务器确认后即可继续输入。图片总计不超过 60 MB。聊天中优先请求缩略图，点开时加载原件。当前对话复用已解码的缩略图，当前登录期间按版本复用头像，不写入磁盘缓存。
- 点麦克风切换到语音，首次使用需允许麦克风。按住说话，上滑松开取消，正常松开后可以试听、移除或确认发送，最多录 120 秒。语音作为 M4A 附件同步到 WAO。系统不支持的历史音频格式可在 Mac 播放。
- 小记按卡片展示，点顶部输入框或右下角加号直接写正文。工具栏可添加标题、标签、列表或待办行。在某个标签下新建会沿用标签。长按卡片可以复制正文或另存文字副本。
- 小记默认展示本人内容，支持按标题、正文和标签搜索，按标签筛选。标题可留空，标签用逗号分隔。保存后可在同账号的 Mac 和网页查看。下拉刷新列表。列表显示 WAO 配图缩略图，详情按正文位置显示。点图打开大图，可双击或捏合缩放，多图左右滑动。仅向 WAO 请求站内图片，预览不改写原文。复杂排版仅可另存文字副本，保留原文。
- 草稿按账号与成员分开写入应用容器，启用 iOS 文件保护，排除系统备份。未发送的文字、所选照片和已确认录好的语音在原对话中恢复，小记草稿在列表顶部。退出登录保留草稿，卸载应用会丢失本机草稿。联网登录和保存需要能访问 WAO 服务。应用不保存明文密码，登录状态由 WAO 会话 Cookie 管理。
- 发送失败后可按原内容重试，沿用发送编号。小记创建重试沿用文档编号，修改使用原版本号。发生版本冲突时可关闭并保留本地草稿，或另存为新小记。不要把「草稿已存本机」当作已同步。
- 默认服务为 https://wao.wayuwa.cn 。使用现有成员接口，不需要工作区令牌。正式连接下的发消息、已读和保存会影响真实工作区。仅使用有权限的账号，测试请选专用会话和虚构内容。

## 从仓库构建

日常开发直接打开当前 WAO 仓库的 `wao-ios/WAO.xcodeproj`。下载目录的压缩包仅供独立签名和交付，其中的修改不会同步回 Git。与 Mac 端共用同一份 Git 历史，提交 Swift 源码、测试、脚本与 `project.yml`，本地生成的工程、签名和构建产物不入库。

在 Xcode 顶部选中 WAO 和 iOS Simulators 下的 iPhone 16 Pro，按 ⌘R 运行应用，按 ⌘U 运行自动化测试。模拟器运行不需要签名。若设备列表没有这个型号，可从 Window → Devices and Simulators → Simulators 添加。

安装完整 Xcode、iOS SDK 和 XcodeGen。进入 wao-ios 目录后执行以下命令。图标与表情图集分别来自同仓库的 wao-web/public/brand 和 wao-web/src/assets/chat-emoji。

```sh
bash scripts/prepare-app-icon.sh
xcodegen generate
open WAO.xcodeproj
```

手动选择的签名团队仅在生成工程中生效，重新生成工程前请记下自己的团队和标识。运行以下命令测试与构建无签名的 arm64 设备包。

```sh
swift test
bash scripts/build-iphone.sh test
bash scripts/build-iphone.sh package
```

模拟器默认选 iPhone 16 Pro。可通过 WAO_IOS_DESTINATION 传入其他可用模拟器目标。界面测试仅在 Debug 模拟器注入本机虚构数据，不会向真实成员发消息。设备产物和 SHA-256 校验文件在 build/ 中。构建不上传到任何发布渠道，不包含个人签名。

## 两台 iPhone 免费开发测试

本机开发版使用独立标识和名称「WAO 开发版」。它与原有签名工具安装的 WAO 分开保存登录和草稿。第一次需要重新登录，无需卸载旧版。更新前先保存编辑。不要删除本机的 `~/Library/Application Support/WAO-iPhone`，其中保留开发版标识和签名工程。

1. 在 Mac 的 Xcode → Settings → Apple Accounts 登录自己的 Apple 账号。两台 iPhone 首次分别连接并信任 Mac，开启开发者模式。完成配对后，Xcode 能通过同一 Wi-Fi 连接时可无线安装。
2. 双击仓库 `wao-ios/更新 iPhone 开发版.command`。首次会打开本机签名工程，选 WAO → Signing & Capabilities → Team，选择个人团队，保留自动签名和开发版标识。保存。此工程只用于保存签名设置，日常开发继续在仓库里进行。
3. 再次双击同一文件，选择设备编号。两台一起安装可输入 `1 2`。脚本从这台 Mac 的本地 main 提取已提交的源码，按设备由 Xcode 签名，校验版本和描述文件后安装，并显示到期时间。免费个人团队的描述文件有效期 7 天，重复安装时以 Xcode 实际签发的到期时间为准。到期后仍可从 Mac 重装，无法从过期的 App 内启动续签。

**按版本提示更新**

在仓库根目录执行以下命令，启用当前 Mac 登录后的局域网版本提示。Mac 每 30 秒检查本机 main 的 `wao-ios/project.yml`，通过 Bonjour 公布版本号和构建号。同一局域网中的其他人也能看到这两个数字。服务不监听安装请求，不共享 IPA、源代码、会话或手机标识。可将最后一个参数换成 `status` 查看状态、`disable` 停止；脚本升级后重新运行 `enable`。

```sh
/usr/bin/python3 wao-ios/scripts/iphone-development.py enable
```

登录 WAO 后允许「本地网络」。应用回到前台时及在前台每 90 秒检查，发现新版时头像上出现升级箭头。点头像 → 版本与更新，可手动检查或关闭自动检查。找不到 Mac 时确认 Mac 已唤醒、处于同一局域网、允许 Bonjour 和本地网络权限。检测只提供提示，安装仍由用户在 Mac 上选择设备。改用不同签名团队不能继承另一应用的私有数据。

每次交付可测试版本，在 `project.yml` 递增 `CURRENT_PROJECT_VERSION`，按需调整三段式 `MARKETING_VERSION`，通过测试后提交到本机 main。仅构建号增加且版本号不回退时提示升级。普通代码提交不会逐条触发提示。此流程不需要推送远端或部署生产服务。
