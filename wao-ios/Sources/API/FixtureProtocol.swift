#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
#if os(iOS)
import UIKit
#endif

// Isolated transport for simulator interaction tests. No pass-through to real accounts.
final class FixtureProtocol: URLProtocol {
    private typealias Object = [String: Any]
    private static let lock = NSLock()
    private static var notes: [Object] = [
        ["id":"sample", "title":"周末散步路线", "updated":"2026-11-19T10:30:00", "author":"demo",
         "kbId":"kb-notes", "rev":2, "tags":["生活","周末"], "blocks":[["p":"沿河走到老书店，顺路买一束花。"]]],
        ["id":"t2", "title":"读书会提纲", "updated":"2026-11-18T20:34:00", "author":"demo",
         "kbId":"kb-notes", "rev":1, "tags":["阅读"], "blocks":[["p":"从最近喜欢的一句话开始，聊聊它改变了什么。"]]],
        ["id":"other", "title":"其他人的记录", "author":"another", "kbId":"kb-notes"],
        ["id":"kb", "title":"知识库资料", "author":"demo", "kbId":"work"]
    ]
    private static let illustrated: Object = [
        "id":"illustrated", "title":"周末设计笔记", "updated":"2026-11-21T09:30:00", "author":"demo",
        "kbId":"kb-notes", "rev":1, "tags":["设计"],
        "content":["markdown":"![标志](/api/images/mark/raw \"wao-image-size:50%xauto\")\n\n把标志和配色放在一起，看看它们搭不搭。\n\n![配色](/api/images/colors/raw)"]]
    private static let inlineMediaBasic = ProcessInfo.processInfo.arguments.contains("-inlineMediaBasic")
    private static let inlineMediaLong = ProcessInfo.processInfo.arguments.contains("-inlineMediaLong")
    private static let inlineMediaFour = ProcessInfo.processInfo.arguments.contains("-inlineMediaFour")
    private static let inlineMediaNine = ProcessInfo.processInfo.arguments.contains("-inlineMediaNine")
    private static let inlineMediaCompat = ProcessInfo.processInfo.arguments.contains("-inlineMediaCompat")
    private static var hasInlineMediaFixture: Bool {
        inlineMediaBasic || inlineMediaLong || inlineMediaFour || inlineMediaNine || inlineMediaCompat
    }
    private static let inlineMediaData: (messages: [Object], attachments: [Object], conversions: [Object]) = {
        if inlineMediaBasic {
            let msgs: [Object] = [
                [
                    "seq": 1, "senderId": "peer", "author": "小雨",
                    "body": "1. 首页导航留白调整 [图片 #1] 重点看顶栏间距\n2. 细节卡片圆角对比 [图片 #2]",
                    "richBody": #"<p>1. 首页导航留白调整 <span data-chat-attachment="0" aria-label="header-spec.png"></span> 重点看顶栏间距</p><p>2. 细节卡片圆角对比 <span data-chat-attachment="1" aria-label="card-radius.png"></span></p>"#,
                    "fileName": "header-spec.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:12:00", "revision": 0, "recalled": false
                ],
                [
                    "seq": 2, "senderId": "demo", "author": "阿林",
                    "body": "收到，第一处顶栏已按图修改 [图片 #1] 请看效果\n第二处圆角同步对齐 [图片 #2]",
                    "richBody": #"<p>收到，第一处顶栏已按图修改 <span data-chat-attachment="0" aria-label="after-header.png"></span> 请看效果</p><p>第二处圆角同步对齐 <span data-chat-attachment="1" aria-label="after-card.png"></span></p>"#,
                    "replySeq": 1, "quoteAuthor": "小雨",
                    "quote": "1. 首页导航留白调整 [图片 #1] 重点看顶栏间距",
                    "fileName": "after-header.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:15:00", "revision": 1, "recalled": false
                ]
            ]
            let atts: [Object] = [
                ["seq": 1, "idx": 1, "fileName": "card-radius.png", "mediaType": "image/png"],
                ["seq": 2, "idx": 1, "fileName": "after-card.png", "mediaType": "image/png"]
            ]
            let convs: [Object] = [
                [
                    "id": "conv-todo-2", "seq": 2, "kind": "todo", "status": "active",
                    "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": true,
                    "targetId": "tdemo", "targetTitle": "整理阅读笔记", "targetRoute": "/todo?task=tdemo"
                ],
                [
                    "id": "conv-note-2", "seq": 2, "kind": "note", "status": "active",
                    "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": true,
                    "targetId": "sample", "targetTitle": "周末散步路线", "targetRoute": "/notes?note=sample"
                ]
            ]
            return (msgs, atts, convs)
        }
        if inlineMediaLong {
            let url = "https://wao.wayuwa.cn/docs/inline-media-alignment?tab=spec&version=2"
            let msgs: [Object] = [
                [
                    "seq": 1, "senderId": "peer", "author": "小雨",
                    "body": "@小雨 请协助复核 PR #294 iOS 端 Scheme-A 段落聚合混排布局，包括超长中文英文 Mixed Typography、行内链接 \(url) 以及多个编号徽章 [图片 #1] 在同一段内的折行节奏 [图片 #2] 和对比度一致性 [图片 #3]，确保 390pt 与大字号均无裁切或重叠。",
                    "richBody": "<p>@小雨 请协助复核 PR #294 iOS 端 Scheme-A 段落聚合混排布局，包括超长中文英文 Mixed Typography、行内链接 <a href=\"\(url)\">\(url)</a> 以及多个编号徽章 <span data-chat-attachment=\"0\" aria-label=\"long-1.png\"></span> 在同一段内的折行节奏 <span data-chat-attachment=\"1\" aria-label=\"long-2.png\"></span> 和对比度一致性 <span data-chat-attachment=\"2\" aria-label=\"long-3.png\"></span>，确保 390pt 与大字号均无裁切或重叠。</p>",
                    "fileName": "long-1.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:20:00", "revision": 0, "recalled": false
                ]
            ]
            let atts: [Object] = [
                ["seq": 1, "idx": 1, "fileName": "long-2.png", "mediaType": "image/png"],
                ["seq": 1, "idx": 2, "fileName": "long-3.png", "mediaType": "image/png"]
            ]
            return (msgs, atts, [])
        }
        if inlineMediaFour {
            let msgs: [Object] = [
                [
                    "seq": 1, "senderId": "peer", "author": "小雨",
                    "body": "四张方案草图汇总 [图片 #1] [图片 #2] [图片 #3] [图片 #4]，请确认主视觉方向。",
                    "richBody": #"<p>四张方案草图汇总 <span data-chat-attachment="0" aria-label="grid4-1.png"></span> <span data-chat-attachment="1" aria-label="grid4-2.png"></span> <span data-chat-attachment="2" aria-label="grid4-3.png"></span> <span data-chat-attachment="3" aria-label="grid4-4.png"></span>，请确认主视觉方向。</p>"#,
                    "fileName": "grid4-1.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:25:00", "revision": 0, "recalled": false
                ]
            ]
            let atts: [Object] = (1..<4).map { idx in
                ["seq": 1, "idx": idx, "fileName": "grid4-\(idx + 1).png", "mediaType": "image/png"]
            }
            return (msgs, atts, [])
        }
        if inlineMediaNine {
            let tokens = (1...9).map { "[图片 #\($0)]" }.joined(separator: " ")
            let spans = (0..<9).map { "<span data-chat-attachment=\"\($0)\" aria-label=\"grid9-\($0 + 1).png\"></span>" }.joined(separator: " ")
            let msgs: [Object] = [
                [
                    "seq": 1, "senderId": "demo", "author": "阿林",
                    "body": "九宫格多图巡检记录 \(tokens) 全部已核对。",
                    "richBody": "<p>九宫格多图巡检记录 \(spans) 全部已核对。</p>",
                    "fileName": "grid9-1.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:30:00", "revision": 0, "recalled": false
                ]
            ]
            let atts: [Object] = (1..<9).map { idx in
                ["seq": 1, "idx": idx, "fileName": "grid9-\(idx + 1).png", "mediaType": "image/png"]
            }
            return (msgs, atts, [])
        }
        if inlineMediaCompat {
            let msgs: [Object] = [
                [
                    "seq": 1, "senderId": "peer", "author": "小雨",
                    "body": "",
                    "fileName": "legacy-shot.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:02:00", "revision": 0, "recalled": false
                ],
                [
                    "seq": 2, "senderId": "demo", "author": "阿林",
                    "body": "",
                    "richBody": #"<p><span data-chat-attachment="0" aria-label="web-pure-1.png"></span><span data-chat-attachment="1" aria-label="web-pure-2.png"></span></p>"#,
                    "fileName": "web-pure-1.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:05:00", "revision": 0, "recalled": false
                ],
                [
                    "seq": 3, "senderId": "peer", "author": "小雨",
                    "body": "规范图已确认 [图片 #1] 附件 PDF 请查收",
                    "richBody": #"<p>规范图已确认 <span data-chat-attachment="0" aria-label="spec-preview.png"></span> 附件 PDF 请查收</p>"#,
                    "fileName": "spec-preview.png", "mediaType": "image/png",
                    "createdAt": "2026-12-23T10:08:00", "revision": 0, "recalled": false
                ]
            ]
            let atts: [Object] = [
                ["seq": 2, "idx": 1, "fileName": "web-pure-2.png", "mediaType": "image/png"],
                ["seq": 3, "idx": 1, "fileName": "设计规范.pdf", "mediaType": "application/pdf"]
            ]
            return (msgs, atts, [])
        }
        return ([], [], [])
    }()
    private static let orcaReceipt = ProcessInfo.processInfo.arguments.contains("-orcaReceipt")
    private static let orcaBadge6State = ProcessInfo.processInfo.arguments.contains("-orcaBadge6State")
    private static let weReadFixture = ProcessInfo.processInfo.arguments.contains("-weread")
    private static let peerReadingLongTitle = ProcessInfo.processInfo.arguments.contains("-peerReadingLongTitle")
    private static let chatTyping = ProcessInfo.processInfo.arguments.contains("-chatTyping")
    private static let chatRichTextMd = ProcessInfo.processInfo.arguments.contains("-chatRichTextMd")
    private static let directCallFixture = ProcessInfo.processInfo.arguments.contains("-directCall")
    private static let chatBranchFixture = ProcessInfo.processInfo.arguments.contains("-chatBranch")
    private static var autoEvolveActive: Object?
    private static var autoEvolveRecent: [Object] = []

    static func resetAutoEvolveFixture() {
        lock.lock()
        defer { lock.unlock() }
        autoEvolveActive = nil
        autoEvolveRecent = []
    }

    private static func autoEvolveTimestamp(addingMinutes minutes: Int) -> String {
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? TimeZone(secondsFromGMT: 8 * 3600)!
        df.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        return df.string(from: Date().addingTimeInterval(TimeInterval(minutes * 60)))
    }
    private static func chatBranchTodayTimestamp(time: String, suffix: String = "") -> String {
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? TimeZone(secondsFromGMT: 8 * 3600)!
        df.dateFormat = "yyyy-MM-dd"
        return "\(df.string(from: Date()))T\(time)\(suffix)"
    }
    private static var chatBranchMessages: [Object] = [
        [
            "seq": 1, "senderId": "demo", "author": "阿林",
            "body": "@娃哥（分身） 帮我梳理一下聊天分支回复的 L3 验收要点",
            "createdAt": chatBranchTodayTimestamp(time: "15:57:00"), "revision": 0, "recalled": false
        ],
        [
            "seq": 2, "senderId": "bot:gbot_branch_twin", "author": "娃哥（分身）",
            "body": "### 聊天「分支回复」核心要点\n- **白底青边分身卡**：保留顶部标识与结构化 Markdown 排版。\n- **独立分支讨论**：深入追问收口至分支页，默认免重复 @ 自动续聊。",
            "createdAt": chatBranchTodayTimestamp(time: "15:58:00"), "revision": 2, "recalled": false,
            "meta": [
                "kind": "orca_twin",
                "state": "succeeded",
                "dispatchId": "disp_branch_root_2",
                "groupBotId": "gbot_branch_twin",
                "orcaBotId": "bot_dev_1",
                "botName": "娃哥（分身）",
                "ownerMemberId": "demo",
                "requesterId": "demo",
                "targetSeq": 1,
                "charCount": 96,
                "collapsible": false
            ] as Object,
            "threadSummary": [
                "rootSeq": 2,
                "replyCount": 4,
                "participantNames": ["娃哥（分身）", "阿林"],
                "latestReplyAt": chatBranchTodayTimestamp(time: "08:01:00", suffix: "Z"),
                "boundTwinBotId": "gbot_branch_twin",
                "boundTwinName": "娃哥（分身）",
                "boundAi": false,
                "generating": false
            ] as Object
        ],
        [
            "seq": 3, "senderId": "peer", "author": "小雨",
            "body": "这版交互很干净，顺便看下生成中呼吸态和纯人工讨论模式。",
            "createdAt": chatBranchTodayTimestamp(time: "16:04:00"), "revision": 0, "recalled": false,
            "threadSummary": [
                "rootSeq": 3,
                "replyCount": 2,
                "participantNames": ["娃哥（分身）", "小雨"],
                "latestReplyAt": chatBranchTodayTimestamp(time: "08:06:00", suffix: "Z"),
                "boundTwinBotId": "gbot_branch_twin",
                "boundTwinName": "娃哥（分身）",
                "boundAi": false,
                "generating": true
            ] as Object
        ],
        [
            "seq": 4, "senderId": "demo", "author": "阿林",
            "body": "好的，纯人工分支我也一并核对完成。",
            "createdAt": chatBranchTodayTimestamp(time: "16:06:00"), "revision": 0, "recalled": false
        ]
    ]
    private static var chatBranchThreadRepliesByRoot: [Int: [Object]] = [
        2: [
            [
                "seq": 101, "senderId": "demo", "author": "阿林",
                "body": "SSE 增量推送回来后，主聊天的汇总胶囊和当前分支页都会原地刷新吗？",
                "createdAt": chatBranchTodayTimestamp(time: "07:59:00", suffix: "Z"), "revision": 0, "recalled": false,
                "threadRootSeq": 2
            ],
            [
                "seq": 102, "senderId": "bot:gbot_branch_twin", "author": "娃哥（分身）",
                "body": "是的，双路实时同步且自动去重：\n- **主聊天流**：汇总胶囊会原地刷新回复人数、条数与生成状态。\n- **分支详情页**：新回复实时合入当前分支流，无需手动下拉刷新。",
                "createdAt": chatBranchTodayTimestamp(time: "07:59:30", suffix: "Z"), "revision": 2, "recalled": false,
                "threadRootSeq": 2,
                "meta": [
                    "kind": "orca_twin",
                    "state": "succeeded",
                    "dispatchId": "disp_branch_reply_102",
                    "groupBotId": "gbot_branch_twin",
                    "orcaBotId": "bot_dev_1",
                    "botName": "娃哥（分身）",
                    "ownerMemberId": "demo",
                    "requesterId": "demo",
                    "targetSeq": 101,
                    "charCount": 112,
                    "collapsible": false
                ] as Object
            ],
            [
                "seq": 103, "senderId": "peer", "author": "小雨",
                "body": "如果我们在分支里只想自己先讨论两句，不想每次发消息都唤醒分身怎么办？",
                "createdAt": chatBranchTodayTimestamp(time: "08:00:00", suffix: "Z"), "revision": 0, "recalled": false,
                "threadRootSeq": 2
            ],
            [
                "seq": 104, "senderId": "bot:wao-ai", "author": "WAO AI",
                "body": "点击底部输入框上方的 **仅人工讨论** 即可一键切换，切换后本分支发言仅作人工交流，不会自动唤醒分身或 AI。",
                "createdAt": chatBranchTodayTimestamp(time: "16:01:00", suffix: "+08:00"), "revision": 2, "recalled": false,
                "threadRootSeq": 2
            ]
        ],
        3: [
            [
                "seq": 201, "senderId": "peer", "author": "小雨",
                "body": "正在生成状态在浅色模式下要保持克制柔和，并且遵循系统的减少动态效果设置。",
                "createdAt": chatBranchTodayTimestamp(time: "08:05:00", suffix: "Z"), "revision": 0, "recalled": false,
                "threadRootSeq": 3
            ],
            [
                "seq": 202, "senderId": "demo", "author": "阿林",
                "body": "收到，已经接入 Reduce Motion 开关，关闭动效时保持静止高亮状态。",
                "createdAt": chatBranchTodayTimestamp(time: "16:06:00", suffix: "+08:00"), "revision": 0, "recalled": false,
                "threadRootSeq": 3
            ]
        ]
    ]
    private static let directCallScene: String = {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-directCallScene"), idx + 1 < args.count {
            return args[idx + 1]
        }
        return "ended"
    }()
    private static let directCallMessages: [Object] = {
        if directCallScene == "active" {
            return [
                [
                    "seq": 1, "senderId": "peer", "author": "小雨",
                    "body": "我把新版交互稿打开了，电脑端先发起视频通话。",
                    "createdAt": "2026-12-30T14:26:00", "revision": 0, "recalled": false
                ],
                [
                    "seq": 2, "senderId": "peer", "author": "小雨",
                    "body": "[视频通话中]",
                    "createdAt": "2026-12-30T14:28:00", "revision": 0, "recalled": false,
                    "meta": [
                        "kind": "direct_call",
                        "version": 1,
                        "callId": "call-active-video-01",
                        "mode": "video",
                        "status": "active",
                        "startedAt": Int64(1_798_620_000_000),
                        "peerJoined": true,
                        "initiatorId": "peer"
                    ] as Object
                ],
                [
                    "seq": 3, "senderId": "demo", "author": "阿林",
                    "body": "收到，我顺便共享屏幕给你看下细节对齐。",
                    "createdAt": "2026-12-30T14:29:00", "revision": 0, "recalled": false
                ],
                [
                    "seq": 4, "senderId": "demo", "author": "阿林",
                    "body": "[共享屏幕中]",
                    "createdAt": "2026-12-30T14:30:00", "revision": 0, "recalled": false,
                    "meta": [
                        "kind": "direct_call",
                        "version": 1,
                        "callId": "call-active-screen-02",
                        "mode": "screen",
                        "status": "active",
                        "startedAt": Int64(1_798_620_087_000),
                        "peerJoined": true,
                        "initiatorId": "demo"
                    ] as Object
                ],
                [
                    "seq": 5, "senderId": "peer", "author": "小雨",
                    "body": "画面很清晰，我们直接看第三页的留白比例。",
                    "createdAt": "2026-12-30T14:31:00", "revision": 0, "recalled": false
                ]
            ]
        }
        return [
            [
                "seq": 1, "senderId": "peer", "author": "小雨",
                "body": "[视频通话 14:06]",
                "createdAt": "2026-12-30T10:15:00", "revision": 1, "recalled": false,
                "meta": [
                    "kind": "direct_call",
                    "version": 1,
                    "callId": "call-ended-video-01",
                    "mode": "video",
                    "status": "ended",
                    "startedAt": Int64(1_798_620_000_000),
                    "endedAt": Int64(1_798_620_846_000),
                    "durationSec": 846,
                    "peerJoined": true,
                    "initiatorId": "peer"
                ] as Object
            ],
            [
                "seq": 2, "senderId": "demo", "author": "阿林",
                "body": "[语音通话 05:20]",
                "createdAt": "2026-12-30T11:02:00", "revision": 1, "recalled": false,
                "meta": [
                    "kind": "direct_call",
                    "version": 1,
                    "callId": "call-ended-audio-02",
                    "mode": "audio",
                    "status": "ended",
                    "startedAt": Int64(1_798_621_000_000),
                    "endedAt": Int64(1_798_621_320_000),
                    "durationSec": 320,
                    "peerJoined": true,
                    "initiatorId": "demo"
                ] as Object
            ],
            [
                "seq": 3, "senderId": "peer", "author": "小雨",
                "body": "[共享屏幕 08:41]",
                "createdAt": "2026-12-30T13:18:00", "revision": 1, "recalled": false,
                "meta": [
                    "kind": "direct_call",
                    "version": 1,
                    "callId": "call-ended-screen-03",
                    "mode": "screen",
                    "status": "ended",
                    "startedAt": Int64(1_798_622_000_000),
                    "endedAt": Int64(1_798_622_521_000),
                    "durationSec": 521,
                    "peerJoined": true,
                    "initiatorId": "peer"
                ] as Object
            ],
            [
                "seq": 4, "senderId": "demo", "author": "阿林",
                "body": "[伴随视频 03:12]",
                "createdAt": "2026-12-30T14:05:00", "revision": 1, "recalled": false,
                "meta": [
                    "kind": "direct_call",
                    "version": 1,
                    "callId": "call-solo-video-04",
                    "mode": "video",
                    "status": "ended",
                    "startedAt": Int64(1_798_623_000_000),
                    "endedAt": Int64(1_798_623_192_000),
                    "durationSec": 192,
                    "peerJoined": false,
                    "initiatorId": "demo"
                ] as Object
            ],
            [
                "seq": 5, "senderId": "demo", "author": "阿林",
                "body": "[通话已取消]",
                "createdAt": "2026-12-30T14:16:00", "revision": 1, "recalled": false,
                "meta": [
                    "kind": "direct_call",
                    "version": 1,
                    "callId": "call-canceled-audio-05",
                    "mode": "audio",
                    "status": "canceled",
                    "startedAt": Int64(1_798_624_000_000),
                    "peerJoined": false,
                    "initiatorId": "demo"
                ] as Object
            ],
            [
                "seq": 6, "senderId": "peer", "author": "小雨",
                "body": "刚才方案聊得很透彻，我晚点整理成会议纪要。",
                "replySeq": 1, "quoteAuthor": "小雨", "quote": "[视频通话 14:06]",
                "createdAt": "2026-12-30T14:22:00", "revision": 0, "recalled": false
            ]
        ]
    }()
    private static let chatRichTextMdScene: String = {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-chatRichTextMdScene"), idx + 1 < args.count {
            return args[idx + 1]
        }
        return "markdown"
    }()
    private static let chatRichTextMdPreview: String = {
        if chatRichTextMdScene == "richtext" {
            return #"<p><span data-chat-size="lg"><strong>大号字（lg）版本播报</strong></span></p>"#
        }
        return "### 迭代发布检查清单\n已完成 **iOS 聊天富文本** 核对"
    }()
    private static let chatRichTextMdMessages: [Object] = {
        if chatRichTextMdScene == "richtext" {
            return [
                [
                    "seq": 1, "senderId": "peer", "author": "小雨",
                    "body": "大号字（lg）版本播报\n常规（md）：加粗 · 斜体 · 下划线 · 删除线\n小号字（sm）：辅助说明与内联样式已剥离",
                    "richBody": #"<p><span data-chat-size="lg" style="color:#ff00ff;font-size:48px"><strong>大号字（lg）版本播报</strong></span><script>alert('xss')</script></p><p><span data-chat-size="md">常规（md）：<strong>加粗</strong> · <em>斜体</em> · <u>下划线</u> · <s>删除线</s></span></p><p><span data-chat-size="sm">小号字（sm）：辅助说明与内联样式已剥离</span></p>"#,
                    "createdAt": "2026-12-30T09:10:00", "revision": 0, "recalled": false
                ],
                [
                    "seq": 2, "senderId": "peer", "author": "小雨",
                    "body": "六套浅色语义强调色\n灰色说明 gray 红色风险 red\n橙色提醒 orange 绿色通过 green\n蓝色链接 blue 紫色亮点 purple",
                    "richBody": #"<p><strong>六套浅色语义强调色</strong></p><p><span data-chat-color="gray">灰色说明 gray</span>　<span data-chat-color="red">红色风险 red</span><br><span data-chat-color="orange">橙色提醒 orange</span>　<span data-chat-color="green">绿色通过 green</span><br><span data-chat-color="blue">蓝色链接 blue</span>　<span data-chat-color="purple">紫色亮点 purple</span></p>"#,
                    "createdAt": "2026-12-30T09:12:00", "revision": 0, "recalled": false
                ],
                [
                    "seq": 3, "senderId": "demo", "author": "阿林",
                    "body": "收到，浅色对比度很清晰 · 斜体 · 下划线 · 旧值",
                    "richBody": #"<p>收到，<span data-chat-color="green"><strong>浅色对比度很清晰</strong></span> · <span data-chat-color="blue"><em>斜体</em></span> · <span data-chat-color="purple"><u>下划线</u></span> · <span data-chat-color="red"><s>旧值</s></span></p>"#,
                    "createdAt": "2026-12-30T09:14:00", "revision": 0, "recalled": false
                ]
            ]
        }
        return [
            [
                "seq": 1, "senderId": "peer", "author": "小雨",
                "body": "### 迭代发布检查清单\n请核对 **核心排版**、*斜体强调*、`code` 与 ~~旧文案~~。\n- 保留 393pt 浅色锁定\n- 参考 [设计规范](https://wao.wayuwa.cn/docs/spec)\n> 仅在命中严格结构时渲染 Markdown\n---\n1. 核对双模式复制\n2. 核对预览摘要去符号",
                "createdAt": "2026-12-30T09:10:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 2, "senderId": "demo", "author": "阿林",
                "body": "1. 先这样",
                "replySeq": 1, "quoteAuthor": "小雨",
                "quote": "### 迭代发布检查清单\n已完成 **iOS 聊天富文本** 核对",
                "createdAt": "2026-12-30T09:12:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 3, "senderId": "peer", "author": "小雨",
                "body": "- 好的，参数名保持 foo_bar_baz 不变",
                "createdAt": "2026-12-30T09:14:00", "revision": 0, "recalled": false
            ]
        ]
    }()
    private static let chatTypingScene: String = {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-chatTypingScene"), idx + 1 < args.count {
            return args[idx + 1]
        }
        return "dm"
    }()
    private static let chatTypingGroupMessages: [Object] = [
        [
            "seq": 1, "senderId": "peer", "author": "小雨",
            "body": "这周末的书单大家想先聊哪本？",
            "createdAt": "2026-12-30T09:12:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 2, "senderId": "demo", "author": "阿林",
            "body": "我想先聊《系统之美》第三章的反馈回路。",
            "createdAt": "2026-12-30T09:14:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 3, "senderId": "u3", "author": "陈默",
            "body": "没问题，我也顺便带上上次的读书笔记。",
            "createdAt": "2026-12-30T09:16:00", "revision": 0, "recalled": false
        ]
    ]
    private static var weReadBound = true
    private static var weReadKeyHint: String? = "wrk-••••3f9a"
    private static var weReadShareEnabled = true
    private static let weReadMessages: [Object] = [
        [
            "seq": 1, "senderId": "peer", "author": "小雨",
            "body": "晚上翻到《设计心理学》第一章，有一句话特别适合我们现在打磨的阅读书房。",
            "createdAt": "2026-12-29T21:10:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 2, "senderId": "peer", "author": "小雨",
            "body": "好的设计是无需解释的，坏的设计才需要贴满提示标签。",
            "createdAt": "2026-12-29T21:11:00", "revision": 0, "recalled": false,
            "meta": [
                "kind": "weread_quote",
                "bookId": "book_design",
                "bookTitle": "设计心理学",
                "chapterTitle": "第 1 章 · 日用品的心理病理学",
                "quote": "好的设计是无需解释的，坏的设计才需要贴满提示标签。",
                "thought": "克制、清晰，打开就能读懂，这才是舒服的移动体验。"
            ] as Object
        ],
        [
            "seq": 3, "senderId": "demo", "author": "阿林",
            "body": "太准了，先收藏到小记里。",
            "createdAt": "2026-12-29T21:12:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 4, "senderId": "peer", "author": "小雨",
            "body": "我也开了最近在读共享，私密书会自动藏起来。",
            "createdAt": "2026-12-29T21:13:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 5, "senderId": "demo", "author": "阿林",
            "body": "好呀，周末一起把这章划线也过一遍。",
            "createdAt": "2026-12-29T21:14:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 6, "senderId": "peer", "author": "小雨",
            "body": "没问题，周六下午老地方见。",
            "createdAt": "2026-12-29T21:15:00", "revision": 0, "recalled": false
        ]
    ]
    private static let weReadBooksFixture: [Object] = [
        [
            "bookId": "book_design", "title": "设计心理学", "author": "唐纳德·诺曼",
            "progress": 68, "readingTimeSec": 12600, "secret": false,
            "noteCount": 8, "reviewCount": 3, "bookmarkCount": 1, "totalNoteCount": 12,
            "readerLink": "https://weread.qq.com/web/reader/book_design"
        ],
        [
            "bookId": "book_secret", "title": "个人随笔与思考录", "author": "阿林",
            "progress": 42, "readingTimeSec": 6120, "secret": true,
            "noteCount": 3, "reviewCount": 1, "bookmarkCount": 0, "totalNoteCount": 4
        ],
        [
            "bookId": "book_clean", "title": "系统之美", "author": "德内拉·梅多斯",
            "progress": 27, "readingTimeSec": 4500, "secret": false,
            "noteCount": 0, "reviewCount": 0, "bookmarkCount": 0, "totalNoteCount": 0
        ],
        [
            "bookId": "book_write", "title": "风格的要素", "author": "威廉·斯特伦克",
            "progress": 91, "readingTimeSec": 8400, "secret": false,
            "noteCount": 5, "reviewCount": 2, "bookmarkCount": 0, "totalNoteCount": 7
        ]
    ]
    private static let weReadAlbumsFixture: [Object] = [
        [
            "albumId": "album_design_talk", "title": "设计心理学（精讲有声版）", "author": "得到听书",
            "secret": false,
            "readerLink": "https://weread.qq.com/web/reader/album_design_talk",
            "readUpdateTime": 1798548000
        ],
        [
            "albumId": "album_systems", "title": "系统思维与日常决策", "author": "极客播客",
            "secret": false,
            "readUpdateTime": 1798461600
        ]
    ]
    private static let voiceRecordingsFixture: [Object] = [
        [
            "id": "vr-wave2b-review",
            "folderId": NSNull(),
            "source": "mac_sync",
            "externalVoiceId": "ext-vr-101",
            "externalVersion": 2,
            "title": "Wave 2B iOS 体验拉齐评审纪要",
            "recordedAt": 1798611600000,
            "durationMs": 1104000,
            "excerpt": "明确了微信读书 4 档筛选与原生朗读条、查词内联卡片展开，以及小记页内轻查阅录音纪要的交互边界。",
            "hasRawHtml": false,
            "hasAnalysis": true,
            "userEdited": false,
            "waoTemplateId": "review",
            "archivedDocId": NSNull(),
            "transcriptText": "今天快速对齐一下 iOS Wave 2B 第二批体验拉齐。第一块是微信读书书房，顶部加上全部、电子书、有声书和有笔记四档轻筛选，进到书内笔记页支持关键词实时搜索，并做一个基于原生 AVSpeechSynthesizer 的朗读笔记迷你条，支持倍速切换和当前卡片高亮。\n\n第二块是查词体验，不要再多跳一层，结果直接在搜索框正下方以内联卡片展开，展示音标、发音、释义、例句和收藏切换，清空或折叠后下面历史记录保持干净。\n\n第三块是录音纪要轻查阅，记住底部依然保持五个 Tab，入口克制地放在小记页里面，点进去能看 AI 总结、把行动项一键转待办，还能一键复制完整转写原文。",
            "waoAnalysisJson": #"{"category":"需求评审","summary":"明确了 iOS Wave 2B 四项拉齐范围：保持浅色模式与 5 Tab 底栏不变，落地微信读书筛选与朗读、查词内联卡片及小记内录音纪要轻查阅。","sections":[{"id":"sec-1","type":"keypoints","title":"核心结论与要点","items":[{"id":"kp-1","text":"微信读书书房增加 4 档轻筛选，书内笔记支持搜索与原生 TTS 顺序连读"},{"id":"kp-2","text":"查词结果在搜索框下方内联展开，支持折叠与生词本一键收藏切换"},{"id":"kp-3","text":"录音纪要轻入口收口在小记页内，严格守住底部 5 Tab 基线"}]},{"id":"sec-2","type":"actions","title":"行动项与待办","actions":[{"id":"act-1","text":"完成 iPhone 16 浅色模式 4 张核心截图自检","done":false,"todoTaskId":null},{"id":"act-2","text":"核对 Todo 四象限浅底对比度与多选隐藏顺延按钮","done":false,"todoTaskId":null},{"id":"act-3","text":"提交 Wave 2B iOS 交付报告并交由设计经理过门禁","done":false,"todoTaskId":null}]}]}"#,
            "createdAt": "2026-12-30T14:20:00",
            "updatedAt": "2026-12-30T14:38:00"
        ],
        [
            "id": "vr-weekend-plan",
            "folderId": NSNull(),
            "source": "wetype",
            "externalVoiceId": "ext-vr-102",
            "externalVersion": 1,
            "title": "周末家庭出游与采购清单口述",
            "recordedAt": 1798534800000,
            "durationMs": 265000,
            "excerpt": "周六上午十点出发去植物园，提前备好野餐垫、保温杯和水果，晚上顺路补充下周咖啡豆。",
            "hasRawHtml": false,
            "hasAnalysis": true,
            "userEdited": false,
            "waoTemplateId": "idea",
            "archivedDocId": NSNull(),
            "transcriptText": "周六天气不错，打算上午十点出发去植物园走一走，记得带野餐垫、保温杯和洗好的草莓。回程顺路去咖啡馆买两袋浅烘手冲豆。",
            "waoAnalysisJson": #"{"category":"个人灵感","summary":"周六上午十点植物园轻出游，提前准备野餐物资并顺路补购手冲咖啡豆。","sections":[{"id":"sec-1","type":"actions","title":"行动项与待办","actions":[{"id":"act-w1","text":"准备野餐垫、保温杯和水果","done":false,"todoTaskId":null}]}]}"#,
            "createdAt": "2026-12-29T17:00:00",
            "updatedAt": "2026-12-29T17:05:00"
        ]
    ]
    private static let orcaReceiptData: (messages: [Object], conversions: [Object]) = {
        let msgs: [Object] = [
            [
                "seq": 1, "senderId": "peer", "author": "小雨",
                "body": "把结算页异常重试日志拉出来看看？",
                "createdAt": "2026-12-29T09:10:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 2, "senderId": "demo", "author": "阿林",
                "body": "已整理 PR 冲突清单，麻烦确认下发布窗口。",
                "createdAt": "2026-12-29T09:20:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 3, "senderId": "demo", "author": "阿林",
                "body": "iOS 回执胶囊方案 A 已对齐，待办与 Orca 同步验收。",
                "createdAt": "2026-12-29T09:40:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 4, "senderId": "peer", "author": "小雨",
                "body": "帮我同步跑一下夜间回归脚本。",
                "createdAt": "2026-12-29T09:48:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 5, "senderId": "peer", "author": "小雨",
                "body": "接口契约文档已让我的 Orca 整理完，你可以直接看结果。",
                "createdAt": "2026-12-29T09:56:00", "revision": 0, "recalled": false
            ]
        ]
        let convs: [Object] = [
            [
                "id": "conv-orca-1", "seq": 1, "kind": "orca", "status": "delivered",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": ["label": "研发负责人"],
                "createdAt": "2026-12-29T09:11:00", "updatedAt": "2026-12-29T09:12:00"
            ],
            [
                "id": "conv-orca-2", "seq": 2, "kind": "orca", "status": "needs_you",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": ["label": "研发负责人"],
                "createdAt": "2026-12-29T09:21:00", "updatedAt": "2026-12-29T09:22:00"
            ],
            [
                "id": "conv-todo-3", "seq": 3, "kind": "todo", "status": "active",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": true,
                "targetId": "tdemo", "targetTitle": "整理阅读笔记", "targetRoute": "/todo?task=tdemo",
                "createdAt": "2026-12-29T09:41:00", "updatedAt": "2026-12-29T09:41:00"
            ],
            [
                "id": "conv-orca-3", "seq": 3, "kind": "orca", "status": "done",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": [
                    "label": "研发负责人",
                    "doneAt": "2026-12-29T09:42:00",
                    "summary": "已完成方案 A 状态跃迁与详情层适配，单测与浅色快照全部通过。"
                ],
                "createdAt": "2026-12-29T09:41:00", "updatedAt": "2026-12-29T09:45:00"
            ],
            [
                "id": "conv-orca-4", "seq": 4, "kind": "orca", "status": "failed",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": ["label": "夜间值守", "errorCode": "NODE_OFFLINE"],
                "createdAt": "2026-12-29T09:49:00", "updatedAt": "2026-12-29T09:50:00"
            ],
            [
                "id": "conv-orca-5", "seq": 5, "kind": "orca", "status": "done",
                "creatorId": "peer", "creatorName": "小雨", "mine": false, "accessible": false,
                "meta": ["label": "产品顾问", "doneAt": "2026-12-29T09:58:00"],
                "createdAt": "2026-12-29T09:56:00", "updatedAt": "2026-12-29T09:58:00"
            ]
        ]
        return (msgs, convs)
    }()
    private static let orcaBadge6StateData: (messages: [Object], conversions: [Object]) = {
        let msgs: [Object] = [
            [
                "seq": 101, "senderId": "peer", "author": "小雨",
                "body": "拉一份本周回归清单，晚点核对。",
                "createdAt": "2026-12-31T14:05:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 102, "senderId": "demo", "author": "阿林",
                "body": "接口超时日志已同步给分身。",
                "createdAt": "2026-12-31T14:10:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 103, "senderId": "peer", "author": "小雨",
                "body": "正在跑 iOS 滚动帧率基线。",
                "createdAt": "2026-12-31T14:16:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 104, "senderId": "demo", "author": "阿林",
                "body": "这 3 条合并转交，请确认窗口。",
                "createdAt": "2026-12-31T14:22:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 105, "senderId": "demo", "author": "阿林",
                "body": "6 态低饱和胶囊已按规范收口。",
                "createdAt": "2026-12-31T14:28:00", "revision": 0, "recalled": false
            ],
            [
                "seq": 106, "senderId": "peer", "author": "小雨",
                "body": "夜间巡检触发重跑，留意节点。",
                "createdAt": "2026-12-31T14:35:00", "revision": 0, "recalled": false
            ]
        ]
        let convs: [Object] = [
            [
                "id": "conv-6s-101", "seq": 101, "kind": "orca", "status": "queued",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": ["label": "测试负责人", "batchCount": 1, "sourceSeqs": [101]],
                "createdAt": "2026-12-31T14:06:00", "updatedAt": "2026-12-31T14:06:00"
            ],
            [
                "id": "conv-6s-102", "seq": 102, "kind": "orca", "status": "delivered",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": ["label": "研发负责人"],
                "createdAt": "2026-12-31T14:11:00", "updatedAt": "2026-12-31T14:11:00"
            ],
            [
                "id": "conv-6s-103", "seq": 103, "kind": "orca", "status": "running",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": ["label": "性能专项"],
                "createdAt": "2026-12-31T14:17:00", "updatedAt": "2026-12-31T14:18:00"
            ],
            [
                "id": "conv-6s-104", "seq": 104, "kind": "orca", "status": "needs_you",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": [
                    "label": "研发负责人",
                    "batchCount": 3,
                    "sourceSeqs": [102, 103, 104],
                    "summary": "已汇总 3 条上线前检查项，待你拍板今日 18:00 发布窗口。"
                ],
                "createdAt": "2026-12-31T14:23:00", "updatedAt": "2026-12-31T14:25:00"
            ],
            [
                "id": "conv-6s-105", "seq": 105, "kind": "orca", "status": "done",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": [
                    "label": "视觉评审",
                    "doneAt": "2026-12-31T14:30:00",
                    "summary": "已完成 6 态低饱和胶囊与浅色对比度复核。"
                ],
                "createdAt": "2026-12-31T14:29:00", "updatedAt": "2026-12-31T14:30:00"
            ],
            [
                "id": "conv-6s-106", "seq": 106, "kind": "orca", "status": "failed",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                "meta": ["label": "夜间值守", "errorCode": "NODE_OFFLINE"],
                "createdAt": "2026-12-31T14:36:00", "updatedAt": "2026-12-31T14:37:00"
            ]
        ]
        return (msgs, convs)
    }()
    private static var messages: [Object] = chatBranchFixture ? chatBranchMessages : (directCallFixture ? directCallMessages : (chatRichTextMd ? chatRichTextMdMessages : (weReadFixture ? weReadMessages : (orcaBadge6State ? orcaBadge6StateData.messages : (orcaReceipt ? orcaReceiptData.messages : (hasInlineMediaFixture ? inlineMediaData.messages : [
        ["seq":1,"senderId":"peer","author":"小雨","body":"上次说的那家书店，这周末去吗？","quote":"",
         "createdAt":"2026-11-19T09:35:00","revision":1,"recalled":false],
        ["seq":2,"senderId":"demo","author":"阿林","body":"好呀，下午两点在河边见吧。",
         "replySeq":1,"quoteAuthor":"小雨","quote":"上次说的那家书店，这周末去吗？",
         "createdAt":"2026-11-19T09:37:00","revision":1,"recalled":false],
        ["seq":3,"senderId":"peer","author":"小雨","body":"没问题，我带上借你的书。","createdAt":"2026-11-19T09:38:00","revision":1,"recalled":false]
    ]))))))
    private static var deletedSeqsByRoom: [String: Set<Int>] = [:]
    private static let quoteDeletedFixture = ProcessInfo.processInfo.arguments.contains("-quoteDeleted")
    private static let groupOrcaTwin = ProcessInfo.processInfo.arguments.contains("-groupOrcaTwin")
    private static let groupOrcaTwinScene: String = {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-groupOrcaTwinScene"), idx + 1 < args.count {
            return args[idx + 1]
        }
        return "status"
    }()
    private static var groupBotsFixture: [Object] = [
        [
            "id": "gbot_online",
            "name": "娃哥·分身",
            "description": "Orca 数字分身 · 群内 @ 召唤",
            "avatarColor": "#4358d6",
            "avatarVersion": 0,
            "botKind": "orca_twin",
            "ownerMemberId": "demo",
            "ownerName": "阿林",
            "orcaBotId": "bot_dev_1",
            "preferredNodeId": "mac_home_1111",
            "preferredNodeLabel": "Home-Mac",
            "invokePolicy": "whitelist",
            "allowedMemberIds": ["peer"],
            "paused": false,
            "online": true,
            "onlineState": "online",
            "canInvoke": true
        ],
        [
            "id": "gbot_paused",
            "name": "设计·分身",
            "description": "Orca 数字分身 · 群内 @ 召唤",
            "avatarColor": "#6b7280",
            "avatarVersion": 0,
            "botKind": "orca_twin",
            "ownerMemberId": "peer",
            "ownerName": "小雨",
            "orcaBotId": "bot_design_1",
            "preferredNodeId": NSNull(),
            "preferredNodeLabel": NSNull(),
            "invokePolicy": "owner_only",
            "allowedMemberIds": NSNull(),
            "paused": true,
            "online": false,
            "onlineState": "offline",
            "canInvoke": false
        ]
    ]
    private static let groupOrcaTwinStatusMessages: [Object] = [
        [
            "seq": 1, "senderId": "m3", "author": "陈默",
            "body": "@设计·分身 帮我同步一下视觉规范",
            "createdAt": "2026-12-24T09:12:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 2, "senderId": "bot:gbot_paused", "author": "设计·分身",
            "body": "「设计·分身」当前仅对主人及授权成员开放",
            "createdAt": "2026-12-24T09:12:01", "revision": 0, "recalled": false,
            "meta": [
                "kind": "orca_twin_notice",
                "state": "unauthorized",
                "groupBotId": "gbot_paused",
                "botName": "设计·分身",
                "ownerMemberId": "peer",
                "requesterId": "m3",
                "targetSeq": 1
            ] as Object
        ],
        [
            "seq": 3, "senderId": "demo", "author": "阿林",
            "body": "@娃哥·分身 汇总一下昨天的接口回归结果",
            "createdAt": "2026-12-24T09:14:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 4, "senderId": "bot:gbot_online", "author": "娃哥·分身",
            "body": "目标节点连接中断，请稍后重试",
            "createdAt": "2026-12-24T09:14:05", "revision": 1, "recalled": false,
            "meta": [
                "kind": "orca_twin",
                "state": "failed",
                "dispatchId": "disp_fail_1",
                "groupBotId": "gbot_online",
                "orcaBotId": "bot_dev_1",
                "botName": "娃哥·分身",
                "ownerMemberId": "demo",
                "requesterId": "demo",
                "targetSeq": 3,
                "cancellable": false,
                "retryable": true,
                "errorCode": "NODE_DISCONNECTED",
                "errorMessage": "目标节点连接中断，请稍后重试"
            ] as Object
        ],
        [
            "seq": 5, "senderId": "demo", "author": "阿林",
            "body": "@娃哥·分身 继续核对 PR #306 权限隔离边界",
            "createdAt": "2026-12-24T09:16:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 6, "senderId": "bot:gbot_online", "author": "娃哥·分身",
            "body": "正在调研整理中…",
            "createdAt": "2026-12-24T09:16:02", "revision": 1, "recalled": false,
            "meta": [
                "kind": "orca_twin",
                "state": "running",
                "dispatchId": "disp_run_1",
                "groupBotId": "gbot_online",
                "orcaBotId": "bot_dev_1",
                "botName": "娃哥·分身",
                "ownerMemberId": "demo",
                "requesterId": "demo",
                "targetSeq": 5,
                "cancellable": true,
                "retryable": false,
                "nodeLabel": "Home-Mac"
            ] as Object
        ]
    ]
    private static let groupOrcaTwinCardBody = """
    ### PR #306 跨端验收清单与关键风险核对

    已完成群聊原生接入 Orca 数字分身的契约复核，核心要点如下：

    - **权限与属主隔离**：仅分身主人可调整唤醒白名单与暂停开关，非主人拉取机器人列表时节点与白名单字段严格返回 `null`。
    - **单一原地演化**：排队、离线排队（30 分钟有效）、执行中、失败与最终成果共用同一条消息 `seq`，通过 `message_updated` 原地刷新。
    - **防死循环硬熔断**：服务端仅在真人发送的消息上检测显式 `@` 与引用续聊，分身与机器人消息绝不触发二次唤醒。
    - **引用免 @ 续聊**：群友引用分身回复时自动携带上下文续聊，且预览文本剥离原始 Markdown 标记避免噪点符号泄露。
    - **隐私脱敏兜底**：回群正文在写入前统一过滤本机路径与疑似密钥令牌，确保多人共享群聊安全可控。
    - **离线超时自动收敛**：超过 30 分钟未被认领的排队任务自动温和收束为超时态，并支持主人或提问者一键重试。
    - **浅色克制视觉**：iOS 端维持全局浅色锁定，可折叠成果卡使用单层线框，无嵌套套壳。
    - **验证建议**：合入前在测试群分别走查在线召唤、暂停拒答、长文展开/收起与引用追问四条主路径。
    """
    private static let groupOrcaTwinCardMessages: [Object] = [
        [
            "seq": 1, "senderId": "demo", "author": "阿林",
            "body": "@娃哥·分身 输出一份 PR #306 跨端验收清单",
            "createdAt": "2026-12-24T09:20:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 2, "senderId": "bot:gbot_online", "author": "娃哥·分身",
            "body": groupOrcaTwinCardBody,
            "createdAt": "2026-12-24T09:20:18", "revision": 2, "recalled": false,
            "meta": [
                "kind": "orca_twin",
                "state": "succeeded",
                "dispatchId": "disp_card_1",
                "groupBotId": "gbot_online",
                "orcaBotId": "bot_dev_1",
                "botName": "娃哥·分身",
                "ownerMemberId": "demo",
                "requesterId": "demo",
                "targetSeq": 1,
                "autoFollowup": false,
                "cancellable": false,
                "retryable": false,
                "charCount": 428,
                "collapsible": true,
                "cardTitle": "PR #306 跨端验收清单与关键风险核对",
                "cardSummary": "覆盖权限隔离、单一状态演化、可折叠成果卡与引用免 @ 续聊 4 项核心契约"
            ] as Object
        ]
    ]
    private static let directOrcaTwin = ProcessInfo.processInfo.arguments.contains("-directOrcaTwin")
    private static let directOrcaTwinScene: String = {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-directOrcaTwinScene"), idx + 1 < args.count {
            return args[idx + 1]
        }
        return "status"
    }()
    private static var directBotsFixture: [Object] = [
        [
            "id": "dbot_mine",
            "name": "娃哥·分身",
            "description": "Orca 数字分身 · 私聊 @ 召唤",
            "avatarColor": "#4358d6",
            "avatarVersion": 0,
            "botKind": "orca_twin",
            "ownerMemberId": "demo",
            "ownerName": "阿林",
            "orcaBotId": "bot_dev_1",
            "preferredNodeId": "mac_home_1111",
            "preferredNodeLabel": "Home-Mac",
            "invokePolicy": "owner_only",
            "allowedMemberIds": [],
            "paused": false,
            "online": true,
            "onlineState": "online",
            "canInvoke": true
        ],
        [
            "id": "dbot_peer",
            "name": "设计·分身",
            "description": "Orca 数字分身 · 私聊 @ 召唤",
            "avatarColor": "#6b7280",
            "avatarVersion": 0,
            "botKind": "orca_twin",
            "ownerMemberId": "peer",
            "ownerName": "小雨",
            "orcaBotId": "bot_design_1",
            "preferredNodeId": NSNull(),
            "preferredNodeLabel": NSNull(),
            "invokePolicy": "owner_only",
            "allowedMemberIds": NSNull(),
            "paused": false,
            "online": true,
            "onlineState": "online",
            "canInvoke": false
        ],
        [
            "id": "dbot_webhook_hidden",
            "name": "普通通知机器人",
            "description": "不应在双人私聊暴露",
            "avatarColor": "#9ca3af",
            "avatarVersion": 0,
            "botKind": "webhook",
            "paused": false,
            "online": false,
            "canInvoke": false
        ]
    ]
    private static let directOrcaTwinStatusMessages: [Object] = [
        [
            "seq": 1, "senderId": "peer", "author": "小雨",
            "body": "下午我们把双人私聊数字分身的联调清单过一遍？",
            "createdAt": "2026-12-27T14:10:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 2, "senderId": "demo", "author": "阿林",
            "body": "@娃哥·分身 帮我整理一下本次双人私聊联调的 4 项验收要点",
            "createdAt": "2026-12-27T14:11:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 3, "senderId": "bot:dbot_mine", "author": "娃哥·分身",
            "body": "正在调研整理中…",
            "createdAt": "2026-12-27T14:11:03", "revision": 1, "recalled": false,
            "meta": [
                "kind": "orca_twin",
                "state": "running",
                "dispatchId": "disp_direct_run_1",
                "groupBotId": "dbot_mine",
                "orcaBotId": "bot_dev_1",
                "botName": "娃哥·分身",
                "ownerMemberId": "demo",
                "requesterId": "demo",
                "targetSeq": 2,
                "cancellable": true,
                "retryable": false,
                "nodeLabel": "Home-Mac"
            ] as Object
        ]
    ]
    private static let directOrcaTwinCardBody = """
    ### 双人私聊接入数字分身联调清单

    已结合服务端与 iOS 端契约核对完毕，双人私聊接入数字分身核心确认项如下：

    - **仅暴露数字分身**：双人私聊加载机器人列表时严格过滤仅保留 `orca_twin`，普通 Webhook 机器人绝不展示。
    - **顶栏平衡不挤压**：保留 PR #335 居中昵称、状态胶囊与「状态与节奏」弹窗，393pt 窄屏顶栏保持舒展。
    - **两档唤醒权限**：支持「仅我可唤醒（默认）」与「允许小雨一起唤醒」，仅分身主人可修改权限、暂停或移出。
    - **首次 @ 快捷引导**：当前会话尚无数字分身时输入 `@`，补全浮层底部直接展示「+ 接入我的 Orca 数字分身」。
    - **双方共享与免 @ 续聊**：执行状态气泡与 >300 字可折叠成果卡双方共享可见；授权方引用分身消息免 @ 续聊，未授权方引用按普通对话发送。
    - **隐私与零回归**：群聊数字分身、自我对话空间及状态与节奏弹窗均保持零回归，延续全局浅色锁定。
    """
    private static let directOrcaTwinCardMessages: [Object] = [
        [
            "seq": 1, "senderId": "demo", "author": "阿林",
            "body": "@娃哥·分身 输出一份双人私聊数字分身联调清单",
            "createdAt": "2026-12-27T14:15:00", "revision": 0, "recalled": false
        ],
        [
            "seq": 2, "senderId": "bot:dbot_mine", "author": "娃哥·分身",
            "body": directOrcaTwinCardBody,
            "createdAt": "2026-12-27T14:15:18", "revision": 2, "recalled": false,
            "meta": [
                "kind": "orca_twin",
                "state": "succeeded",
                "dispatchId": "disp_direct_card_1",
                "groupBotId": "dbot_mine",
                "orcaBotId": "bot_dev_1",
                "botName": "娃哥·分身",
                "ownerMemberId": "demo",
                "requesterId": "demo",
                "targetSeq": 1,
                "autoFollowup": false,
                "cancellable": false,
                "retryable": false,
                "charCount": 368,
                "collapsible": true,
                "cardTitle": "双人私聊接入数字分身联调清单",
                "cardSummary": "覆盖权限两档、首次引导、共享成果卡与引用免 @ 续聊"
            ] as Object
        ]
    ]
    private static let gallery = ProcessInfo.processInfo.arguments.contains("-gallery")
    private static let chatPhotos = ProcessInfo.processInfo.arguments.contains("-chatPhotos")
    private static let wave6VoiceGallery = ProcessInfo.processInfo.arguments.contains("-wave6VoiceGallery")
    private static var sentPhoto: ChatDraft?
    private static let anchorScenario: String? = {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-anchorScenario"), idx + 1 < args.count {
            return args[idx + 1]
        }
        return nil
    }()
    private static var anchorPreferenceRaw: String = {
        guard let scenario = anchorScenario else { return "" }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        func encode(_ cfg: CalendarTimeAnchorConfig) -> String {
            String(data: (try? encoder.encode(cfg)) ?? Data(), encoding: .utf8) ?? ""
        }
        switch scenario {
        case "empty", "notFound404":
            return ""
        case "configured", "conflict":
            return encode(CalendarTimeAnchorConfig(
                version: 1,
                enabled: true,
                respectHolidayAndWorkWeek: true,
                silenceOnLeave: true,
                anchors: CalendarTimeAnchor.recommendedTemplates,
                dismissed: [:]
            ))
        case "crowded":
            return encode(CalendarTimeAnchorConfig(
                version: 1,
                enabled: true,
                respectHolidayAndWorkWeek: true,
                silenceOnLeave: true,
                anchors: [
                    CalendarTimeAnchor.leaveHomeTemplate,
                    CalendarTimeAnchor.offWorkDDLTemplate,
                    CalendarTimeAnchor(
                        id: "night-stop",
                        title: "晚间停工",
                        time: "22:15",
                        kind: .deadline,
                        tone: .violet,
                        schedule: .workday,
                        customDays: [1, 2, 3, 4, 5],
                        enabled: true
                    )
                ],
                dismissed: [:]
            ))
        case "fiveLimitAndDismissed":
            return encode(CalendarTimeAnchorConfig(
                version: 1,
                enabled: true,
                respectHolidayAndWorkWeek: true,
                silenceOnLeave: true,
                anchors: [
                    CalendarTimeAnchor(id: "morning-read", title: "早间阅读", time: "08:30", kind: .node, tone: .mint, schedule: .daily, customDays: [1,2,3,4,5,6,7], enabled: true),
                    CalendarTimeAnchor.leaveHomeTemplate,
                    CalendarTimeAnchor(id: "lunch-end", title: "午休收尾", time: "13:30", kind: .node, tone: .mint, schedule: .workday, customDays: [1,2,3,4,5], enabled: true),
                    CalendarTimeAnchor.offWorkDDLTemplate,
                    CalendarTimeAnchor(id: "night-sleep", title: "最晚睡觉", time: "23:30", kind: .deadline, tone: .violet, schedule: .daily, customDays: [1,2,3,4,5,6,7], enabled: true)
                ],
                dismissed: ["lunch-end": "2026-12-23"]
            ))
        case "longTitleStress":
            return encode(CalendarTimeAnchorConfig(
                version: 1,
                enabled: true,
                respectHolidayAndWorkWeek: true,
                silenceOnLeave: true,
                anchors: [
                    CalendarTimeAnchor(
                        id: "stress-morning",
                        title: "跨端研发复盘与收尾检查",
                        time: "09:30",
                        kind: .node,
                        tone: .indigo,
                        schedule: .workday,
                        customDays: [1, 2, 3, 4, 5],
                        enabled: true
                    ),
                    CalendarTimeAnchor(
                        id: "stress-noon",
                        title: "每日核心事项午间同步线",
                        time: "13:30",
                        kind: .node,
                        tone: .mint,
                        schedule: .workday,
                        customDays: [1, 2, 3, 4, 5],
                        enabled: true
                    ),
                    CalendarTimeAnchor(
                        id: "stress-ddl",
                        title: "每日核心事项收尾确认线",
                        time: "22:00",
                        kind: .deadline,
                        tone: .amber,
                        schedule: .workday,
                        customDays: [1, 2, 3, 4, 5],
                        enabled: true
                    )
                ],
                dismissed: ["stress-noon": "2026-12-23"]
            ))
        default:
            return ""
        }
    }()
    private static var todos: [Object] = {
        if ProcessInfo.processInfo.arguments.contains("-todoBatch2Fixture") {
            let today = WorkDate.day()
            let yesterday = WorkDate.day(.now, offset: -1)
            let twoDaysAgo = WorkDate.day(.now, offset: -2)
            let tomorrow = WorkDate.day(.now, offset: 1)
            return [
                [
                    "id": "b2-overdue-1",
                    "title": "补齐 Q4 线上接口回归验收单",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "待办",
                    "pr": "P0",
                    "due": twoDaysAgo,
                    "editVersion": "v-b2-ov1"
                ],
                [
                    "id": "b2-overdue-2",
                    "title": "同步设计经理确认 393pt 浅色规范",
                    "owner": "demo",
                    "project": "",
                    "status": "待办",
                    "pr": "P1",
                    "due": yesterday,
                    "editVersion": "v-b2-ov2"
                ],
                [
                    "id": "b2-p0-1",
                    "title": "验收 iOS 待办 Batch 2 四象限拖拽",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "待办",
                    "pr": "P0",
                    "due": today,
                    "start": today,
                    "startAt": "\(today)T14:00",
                    "endAt": "\(today)T15:00",
                    "editVersion": "v-b2-p01"
                ],
                [
                    "id": "b2-p1-1",
                    "title": "梳理下周版本发布清单与人天基线",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "待办",
                    "pr": "P1",
                    "due": today,
                    "editVersion": "v-b2-p11"
                ],
                [
                    "id": "b2-p1-2",
                    "title": "准备产品评审演示脚本",
                    "owner": "demo",
                    "project": "",
                    "status": "待办",
                    "pr": "P1",
                    "due": tomorrow,
                    "editVersion": "v-b2-p12"
                ],
                [
                    "id": "b2-p2-1",
                    "title": "回复客户群关于离线同步的咨询",
                    "owner": "demo",
                    "project": "",
                    "status": "待办",
                    "pr": "P2",
                    "due": today,
                    "editVersion": "v-b2-p21"
                ],
                [
                    "id": "b2-p3-1",
                    "title": "整理本周读书摘录与灵感卡片",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "待办",
                    "pr": "P3",
                    "due": today,
                    "editVersion": "v-b2-p31"
                ],
                [
                    "id": "b2-done-1",
                    "title": "确认 PR #418 视觉走查清零",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "已完成",
                    "pr": "P2",
                    "due": today,
                    "completedAt": "\(today)T09:30:00",
                    "editVersion": "v-b2-done1"
                ]
            ]
        }
        if ProcessInfo.processInfo.arguments.contains("-todoTickTickFixture") {
            let today = WorkDate.day()
            return [
                [
                    "id": "t-root",
                    "title": "重构 iOS 待办层级树与嘀嗒体验",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "待办",
                    "pr": "P0",
                    "due": today,
                    "start": today,
                    "startAt": "\(today)T14:00",
                    "endAt": "\(today)T15:30",
                    "desc": "对标嘀嗒清单交互节奏，完成列表多级缩进、贴键盘 1 秒快添、4 秒撤回胶囊与原消息跳转。",
                    "editVersion": "v-root-1",
                    "subs": [
                        ["id": "s1", "text": "完成 4 维阶梯视觉与引导竖线", "done": true, "pr": "P1"] as Object,
                        ["id": "s2", "text": "落地子任务拖拽持久化排序", "done": false, "pr": "P0"] as Object,
                        ["id": "s2-1", "text": "同父级兄弟重排原子跟随子树", "done": true, "pr": "P1", "parentId": "s2"] as Object,
                        ["id": "s2-2", "text": "离线态禁拖与失败自动回滚", "done": false, "pr": "P2", "parentId": "s2"] as Object,
                        ["id": "s2-2-1", "text": "核对 ReorderSubtasksRequest 契约", "done": false, "pr": "P3", "parentId": "s2-2"] as Object,
                        ["id": "s3", "text": "补齐单测与 393pt 模拟器走查", "done": false, "pr": "P2"] as Object
                    ],
                    "comments": [
                        ["id": "c1", "who": "demo", "time": "\(today)T10:20:00", "text": "已核对服务端 subs/order 与 source-message 契约"] as Object
                    ]
                ],
                [
                    "id": "t-child-1",
                    "title": "核验原消息跳转与滚动高亮定位",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "待办",
                    "pr": "P1",
                    "due": today,
                    "parentTaskId": "t-root",
                    "editVersion": "v-child-1"
                ],
                [
                    "id": "t-simple-1",
                    "title": "同步 Q1 研发排期与人天基线",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "待办",
                    "pr": "P1",
                    "due": today,
                    "editVersion": "v-simple-1"
                ],
                [
                    "id": "t-simple-2",
                    "title": "回复产品经理交互走查意见",
                    "owner": "demo",
                    "project": "",
                    "status": "待办",
                    "pr": "P2",
                    "due": today,
                    "editVersion": "v-simple-2"
                ],
                [
                    "id": "t-done-1",
                    "title": "确认 iOS 待办视觉走查清单",
                    "owner": "demo",
                    "project": "p-read",
                    "status": "已完成",
                    "pr": "P2",
                    "due": today,
                    "completedAt": "\(today)T09:40:00",
                    "editVersion": "v-done-1"
                ]
            ]
        }
        return [
            ["id":"tdemo","title":"整理阅读笔记","owner":"demo","project":"","status":"待办","editVersion":"initial",
             "due": anchorScenario == nil ? WorkDate.day() : WorkDate.day(CalendarClock.now, offset: 1),
             "comments":[["text":"保留备注"]]],
            ["id":"hidden","title":"隐藏清单","owner":"demo","project":"hidden","status":"待办"],
            ["id":"other","title":"他人任务","owner":"other","project":"shared","status":"待办"]
        ]
    }()
    private static var operations: [String: Object] = [:]
    private static var agenda: [Object] = {
        guard anchorScenario != nil else { return [] }
        return [
            [
                "id": "ag-morning", "revision": 1, "part": 0, "occurrence": "2026-12-23",
                "entry": [
                    "title": "产品周会 · Q1 节奏对齐",
                    "start": "2026-12-23T10:00",
                    "end": "2026-12-23T11:00",
                    "allDay": false,
                    "location": "302 会议室",
                    "repeat": "NONE"
                ] as Object
            ] as Object,
            [
                "id": "ag-afternoon", "revision": 1, "part": 0, "occurrence": "2026-12-23",
                "entry": [
                    "title": "WAO 交互稿评审",
                    "start": "2026-12-23T14:30",
                    "end": "2026-12-23T15:45",
                    "allDay": false,
                    "location": "线上会议",
                    "repeat": "NONE"
                ] as Object
            ] as Object,
            [
                "id": "ag-night", "revision": 1, "part": 0, "occurrence": "2026-12-23",
                "entry": [
                    "title": anchorScenario == "longTitleStress" ? "WAO 全端发布联调与设计走查验收会议" : "收尾发布联调 & 跨端验收",
                    "start": "2026-12-23T21:30",
                    "end": "2026-12-23T22:30",
                    "allDay": false,
                    "location": "主协作区",
                    "repeat": "NONE"
                ] as Object
            ] as Object
        ]
    }()
    private static var orcaDispatches: [Object] = []
    private static var orcaConversions: [Object] = orcaBadge6State ? orcaBadge6StateData.conversions : (orcaReceipt ? orcaReceiptData.conversions : (hasInlineMediaFixture ? inlineMediaData.conversions : []))
    private static let flashcardDemoFixture = ProcessInfo.processInfo.arguments.contains("-flashcardDemo")
    private static var wordbook: [Object] = {
        var base: [Object] = [
            [
                "id": "11111111-1111-4111-8111-111111111111",
                "term": "idempotent",
                "meaning": "adj. 幂等的\n解释：重复执行多次与执行一次产生相同结果，常用于 API 与重试设计。\n搭配：idempotent request 幂等请求\n音标：/ˌaɪdɛmˈpoʊtənt/",
                "hits": 3,
                "revision": 1,
                "mastered": false,
                "firstSeen": "2026-12-20T09:00:00+08:00",
                "lastSeen": "2026-12-26T18:30:00+08:00"
            ]
        ]
        if flashcardDemoFixture {
            base.append(contentsOf: [
                [
                    "id": "22222222-2222-4222-8222-222222222222",
                    "term": "ephemeral",
                    "meaning": "adj. 短暂的，瞬时的\n解释：形容只存在很短时间的事物，如临时白板批注或短效令牌。\n搭配：ephemeral token 临时令牌\n音标：/ɪˈfɛmərəl/",
                    "hits": 5,
                    "revision": 1,
                    "mastered": false,
                    "firstSeen": "2026-12-21T10:15:00+08:00",
                    "lastSeen": "2026-12-28T11:20:00+08:00"
                ],
                [
                    "id": "33333333-3333-4333-8333-333333333333",
                    "term": "resilient",
                    "meaning": "adj. 有韧性的，可快速恢复的\n解释：指系统或人在遇到波动、故障后能迅速恢复正常状态。\n搭配：resilient architecture 弹性架构\n音标：/rɪˈzɪljənt/",
                    "hits": 2,
                    "revision": 1,
                    "mastered": false,
                    "firstSeen": "2026-12-22T14:00:00+08:00",
                    "lastSeen": "2026-12-29T09:40:00+08:00"
                ],
                [
                    "id": "44444444-4444-4444-8444-444444444444",
                    "term": "latency",
                    "meaning": "n. 延迟，时延\n解释：请求发出到收到响应之间经过的时间间隔。\n搭配：low latency 低延迟\n音标：/ˈleɪtənsi/",
                    "hits": 7,
                    "revision": 2,
                    "mastered": true,
                    "firstSeen": "2026-12-18T08:00:00+08:00",
                    "lastSeen": "2026-12-27T16:10:00+08:00"
                ]
            ])
        }
        return base
    }()
    private static var inboxLoads = 0
    private static var simulatedReadAt: Date?
    static var lastRequest: URLRequest?
    private static var reactions: [Object] = (hasInlineMediaFixture || orcaReceipt || orcaBadge6State || weReadFixture || chatRichTextMd || directCallFixture || chatBranchFixture) ? [] : [["memberId":"peer", "seq":2, "emoji":"👌"]]
    static var lastBody = Data()
    private static var lastBodiesByPath: [String: Data] = [:]

    static func lastBody(for path: String) -> Data {
        lock.lock()
        defer { lock.unlock() }
        return lastBodiesByPath[path] ?? Data()
    }
    private static var demoRhythmReadyAt: Int64?
    private static var demoRhythmOfflineAt: Int64?
    private static var demoRhythmWaterAt: Int64?
    private static var demoRhythmMeditateAt: Int64?
    private static var demoRhythmMeditateCount: Int = 0
    private static var rhythmSeeded = false

    private static func seedRhythmIfNeeded(args: [String], nowMs: Int64) {
        guard !rhythmSeeded else { return }
        rhythmSeeded = true
        if args.contains("-rhythmOfflineIdle") {
            demoRhythmReadyAt = nil
            demoRhythmOfflineAt = nil
            demoRhythmWaterAt = nowMs - 35 * 60_000
            demoRhythmMeditateAt = nowMs - 120 * 60_000
            demoRhythmMeditateCount = 1
        } else if args.contains("-rhythmReadyOverdue") {
            demoRhythmReadyAt = nowMs - 78 * 60_000
            demoRhythmOfflineAt = nil
            demoRhythmWaterAt = nowMs - 78 * 60_000
            demoRhythmMeditateAt = nowMs - 65 * 60_000
            demoRhythmMeditateCount = 2
        } else if args.contains("-rhythmCooldownReminded") {
            demoRhythmReadyAt = nowMs - 50 * 60_000
            demoRhythmOfflineAt = nil
            demoRhythmWaterAt = nowMs - 28_000
            demoRhythmMeditateAt = nowMs - 95_000
            demoRhythmMeditateCount = 2
        } else if args.contains("-rhythmOnlineDevices") {
            demoRhythmReadyAt = nowMs - 42 * 60_000
            demoRhythmOfflineAt = nil
            demoRhythmWaterAt = nowMs - 18 * 60_000
            demoRhythmMeditateAt = nowMs - 35 * 60_000
            demoRhythmMeditateCount = 1
        }
    }

    private static var failNextSend = ProcessInfo.processInfo.arguments.contains("-failSend")
    private static var failNextSave = ProcessInfo.processInfo.arguments.contains("-failFirstSave")
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        Self.lastRequest = request
        if ProcessInfo.processInfo.arguments.contains("-offlineAll") {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        if request.httpMethod == "GET", request.url?.path == "/api/conversations/chat/messages",
           ProcessInfo.processInfo.arguments.contains("-offlineMessages") {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        if request.httpMethod == "POST", request.url?.path == "/api/conversations/chat/messages", Self.failNextSend {
            Self.failNextSend = false
            DispatchQueue.global().asyncAfter(deadline: .now() + 3) { [self] in
                client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            }
            return
        }
        if request.url?.path == "/api/conversations/chat/files/4", ProcessInfo.processInfo.arguments.contains("-cards") {
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data("散步路线\n\n先去河边，最后到书店。".utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if let url = request.url, url.lastPathComponent == "latest.json" {
            let item: Object = ["version":"0.9.2", "build":"90", "bundle":Bundle.main.bundleIdentifier ?? "test",
                                "notes":"优化聊天图片加载", "size":1654321, "expires":4102444800]
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type":"application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: item))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        #if os(iOS)
        if Self.hasInlineMediaFixture, let url = request.url,
           let match = url.path.wholeMatch(of: #/\/api\/conversations\/chat\/files\/(\d+)(?:\/(\d+))?/#),
           let seq = Int(match.1) {
            let idx = match.2.flatMap { Int($0) } ?? 0
            if Self.inlineMediaCompat && seq == 3 && idx == 1 {
                let pdf = Data("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF".utf8)
                let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                               headerFields: ["Content-Type":"application/pdf"])!
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: pdf)
                client?.urlProtocolDidFinishLoading(self)
                return
            }
            let image = Self.syntheticFixtureImage(seq: seq, idx: idx)
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type":"image/png"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: image.pngData()!)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if let url = request.url, Self.wave6VoiceGallery, url.path == "/api/conversations/chat/files/2" {
            let wav = Self.syntheticSilentWav(seconds: 24)
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type": "audio/wav"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: wav)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if let url = request.url, Self.wave6VoiceGallery, url.path == "/api/conversations/chat/files/3" {
            let image = Self.syntheticFixtureImage(seq: 3, idx: 0)
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type": "image/png"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: image.pngData()!)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if let url = request.url, ["/api/conversations/chat/files/2", "/api/conversations/chat/files/3",
                                  "/api/conversations/chat/files/3/1", "/api/conversations/avatars/peer",
                                  "/api/images/mark/preview", "/api/images/mark/raw",
                                  "/api/images/colors/preview", "/api/images/colors/raw"].contains(url.path),
           let image = UIImage(named: "Mark") {
            let example = url.path.contains("/colors/") || url.path.hasSuffix("/files/3") ? image.withRenderingMode(.alwaysTemplate).withTintColor(.systemTeal, renderingMode: .alwaysOriginal) : image
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type":"image/png"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: example.pngData()!)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        #endif
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while true {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                body.append(buffer, count: count)
            }
        }
        if !body.isEmpty {
            Self.lastBody = body
            if let path = request.url?.path {
                Self.lastBodiesByPath[path] = body
            }
        }
        let json = (try? JSONSerialization.jsonObject(with: body)) as? Object ?? [:]
        let (status, data) = Self.route(request.url!.path, request.httpMethod!, json)
        let envelope: Object = ["code":status == 200 ? 0 : status, "data":data, "message":status == 200 ? "success" : "操作失败"]
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
                                       headerFields: ["Content-Type":"application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: envelope))
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func route(_ path: String, _ method: String, _ json: Object) -> (Int, Any) {
        let member: Object = ["id":"demo","name":"阿林","initial":"林","color":"#4358d6","role":"成员"]
        let account = ProcessInfo.processInfo.environment["WAO_FIXTURE_ACCOUNT"] ?? "fixture"
        let profile: Object = ["accountId":account, "member":member]
        let lastChatSeq = (messages.last?["seq"] as? Int) ?? 0
        let lastChatPreview: Any = directCallFixture ? "[视频通话中]" : (chatRichTextMd ? chatRichTextMdPreview : (messages.last?["body"] ?? NSNull()))
        var room: Object = ["id":"chat","title":"","updatedAt":directCallFixture ? "2026-12-30T14:32:00" : "2026-11-19T09:38:00","lastSeq":lastChatSeq,
                            "direct":true,"pinned":true,"muted":false,"readSeq":min(1, lastChatSeq),"unread":lastChatSeq > 1 ? 1 : 0,"preview":lastChatPreview]
        let group: Object = [
            "id": "group",
            "title": groupOrcaTwin ? "产品研发协同群" : "周末读书会",
            "ownerId": "demo",
            "updatedAt": groupOrcaTwin ? "2026-12-24T09:20:18" : "2026-11-18T20:35:00",
            "lastSeq": groupOrcaTwin ? (groupOrcaTwinScene == "card" ? groupOrcaTwinCardMessages.count : groupOrcaTwinStatusMessages.count) : 3,
            "direct": false, "pinned": false, "muted": false,
            "readSeq": groupOrcaTwin ? (groupOrcaTwinScene == "card" ? groupOrcaTwinCardMessages.count : groupOrcaTwinStatusMessages.count) : 3,
            "unread": 0,
            "preview": groupOrcaTwin ? "PR #306 跨端验收清单" : "提纲已经整理好了。"
        ]
        var person: Object = ["memberId":"peer","roomId":"chat","name":"小雨","joinedSeq":0,"readSeq":2]
        if chatPhotos { person["avatarVersion"] = 1 }
        let inboxPeople: [Object]
        if chatTyping && chatTypingScene == "group" {
            inboxPeople = [
                person,
                ["memberId": "demo", "roomId": "group", "name": "阿林", "joinedSeq": 0, "readSeq": 6, "groupAdmin": true],
                ["memberId": "peer", "roomId": "group", "name": "小雨", "joinedSeq": 0, "readSeq": 6],
                ["memberId": "u3", "roomId": "group", "name": "陈默", "joinedSeq": 0, "readSeq": 6]
            ]
        } else if groupOrcaTwin {
            inboxPeople = [
                person,
                ["memberId": "demo", "roomId": "group", "name": "阿林", "joinedSeq": 0, "readSeq": 6, "groupAdmin": true],
                ["memberId": "peer", "roomId": "group", "name": "小雨", "joinedSeq": 0, "readSeq": 6],
                ["memberId": "m3", "roomId": "group", "name": "陈默", "joinedSeq": 0, "readSeq": 6]
            ]
        } else if directCallFixture {
            inboxPeople = [
                person,
                ["memberId": "u3", "roomId": "chat-video", "name": "陈默", "joinedSeq": 0, "readSeq": 5],
                ["memberId": "u4", "roomId": "chat-screen", "name": "林溪", "joinedSeq": 0, "readSeq": 4]
            ]
        } else {
            inboxPeople = [person]
        }
        switch (method, path) {
        case ("GET", "/api/auth/session"):
            #if os(iOS)
            if (chatPhotos || gallery), let jpeg = UIImage(named: "Mark")?.jpegData(compressionQuality: 0.8) {
                let fixture = AuthSession(accountId: account + "-photos", member: Member(id: "demo", name: "阿林", initial: "林", color: "", role: "成员"))
                let draft = ChatDraft(text: "照片测试", media: gallery ? [DraftMedia(jpeg), DraftMedia(jpeg)] : [DraftMedia(jpeg)])
                try! DraftStore(profile: fixture).store(draft, in: "chat")
                sentPhoto = draft
                return (200, ["accountId":fixture.accountId, "member":member] as Object)
            }
            #endif
            return ProcessInfo.processInfo.arguments.contains("-login") ? (401, NSNull()) : (200, profile)
        case ("POST", "/api/auth/email/login"): return (200, profile)
        case ("POST", "/api/auth/logout"): return (200, NSNull())
        case ("GET", "/api/conversations"):
            inboxLoads += 1
            let args = ProcessInfo.processInfo.arguments
            let now = Date()
            let nowMs = DirectRhythmEngine.epochMillis(now)
            seedRhythmIfNeeded(args: args, nowMs: nowMs)
            if (args.contains("-newMessage") && inboxLoads >= 2) ||
                (args.contains("-editingMessage") && inboxLoads >= 4) {
                room["preview"] = "明天见"
                room["latestUnreadSeq"] = 4
                room["lastSeq"] = 4
                if messages.count == 3 {
                    messages.append(["seq":4,"senderId":"peer","author":"小雨","body":"明天见",
                                     "createdAt":"2026-11-19T09:39:00","revision":1,"recalled":false])
                }
            }
            if let simulatedReadAt, Date.now >= simulatedReadAt { person["readSeq"] = messages.count }
            var peopleList = inboxPeople
            let isRhythmFixture = args.contains("-rhythmOfflineIdle")
                || args.contains("-rhythmReadyOverdue")
                || args.contains("-rhythmCooldownReminded")
                || args.contains("-rhythmOnlineDevices")
            if isRhythmFixture {
                if args.contains("-rhythmOfflineIdle") {
                    person["lastOfflineAt"] = nowMs - 45 * 60_000
                    person["lastWaterAt"] = nowMs - 40 * 60_000
                    person["lastMeditateAt"] = nowMs - 90 * 60_000
                    person["meditateTodayCount"] = 1
                } else if args.contains("-rhythmReadyOverdue") {
                    person["lastReadyAt"] = nowMs - 90 * 60_000
                    person["lastWaterAt"] = nowMs - 22 * 60_000
                    person["lastMeditateAt"] = nowMs - 40 * 60_000
                    person["meditateTodayCount"] = 1
                } else if args.contains("-rhythmCooldownReminded") {
                    person["lastReadyAt"] = nowMs - 60 * 60_000
                    person["lastWaterAt"] = nowMs - 40 * 60_000
                    person["lastMeditateAt"] = nowMs - 80 * 60_000
                    person["meditateTodayCount"] = 1
                } else if args.contains("-rhythmOnlineDevices") {
                    person["lastReadyAt"] = nowMs - 55 * 60_000
                    person["lastWaterAt"] = nowMs - 24 * 60_000
                    person["lastMeditateAt"] = nowMs - 50 * 60_000
                    person["meditateTodayCount"] = 2
                }
                var mePerson: Object = ["memberId": "demo", "roomId": "chat", "name": "阿林", "joinedSeq": 0, "readSeq": 3]
                if let v = demoRhythmReadyAt { mePerson["lastReadyAt"] = v }
                if let v = demoRhythmOfflineAt { mePerson["lastOfflineAt"] = v }
                if let v = demoRhythmWaterAt { mePerson["lastWaterAt"] = v }
                if let v = demoRhythmMeditateAt { mePerson["lastMeditateAt"] = v }
                if demoRhythmMeditateCount > 0 { mePerson["meditateTodayCount"] = demoRhythmMeditateCount }
                peopleList = [person, mePerson]
            }
            var inboxRooms: [Object] = [room, group]
            if directCallFixture {
                let videoRoom: Object = [
                    "id": "chat-video", "title": "", "updatedAt": "2026-12-30T13:18:00",
                    "lastSeq": 5, "direct": true, "pinned": false, "muted": false,
                    "readSeq": 5, "unread": 0, "preview": "[视频通话 14:06]"
                ]
                let screenRoom: Object = [
                    "id": "chat-screen", "title": "", "updatedAt": "2026-12-30T11:45:00",
                    "lastSeq": 4, "direct": true, "pinned": false, "muted": false,
                    "readSeq": 4, "unread": 0, "preview": "[共享屏幕 08:41]"
                ]
                var callGroup = group
                callGroup["updatedAt"] = "2026-12-30T09:20:00"
                inboxRooms = [room, videoRoom, screenRoom, callGroup]
            }
            var result: Object = ["rooms": inboxRooms, "people": peopleList]
            let isoFormatter = ISO8601DateFormatter()
            isoFormatter.timeZone = TimeZone(identifier: "Asia/Shanghai")
            isoFormatter.formatOptions = [.withInternetDateTime]
            if args.contains("-presenceMultiDevice") || args.contains("-rhythmOnlineDevices") {
                let macSince = isoFormatter.string(from: now.addingTimeInterval(-105 * 60))
                let iosSince = isoFormatter.string(from: now.addingTimeInterval(-18 * 60))
                let prevOnline = isoFormatter.string(from: now.addingTimeInterval(-340 * 60))
                let lastSeen = isoFormatter.string(from: now.addingTimeInterval(-8))
                result["onlineByMember"] = ["peer": true]
                result["activityByMember"] = ["peer": "MOBILE"]
                result["presenceByMember"] = [
                    "peer": [
                        "memberId": "peer",
                        "online": true,
                        "activity": "MOBILE",
                        "devices": [
                            [
                                "deviceId": "ios-7f3a91c2",
                                "platform": "ios",
                                "label": "iOS 手机",
                                "activity": "MOBILE",
                                "onlineSince": iosSince,
                                "lastSeenAt": lastSeen
                            ] as Object,
                            [
                                "deviceId": "mac-2b90e4a1",
                                "platform": "mac",
                                "label": "Mac 电脑",
                                "activity": "WAO",
                                "onlineSince": macSince,
                                "lastSeenAt": lastSeen
                            ] as Object
                        ],
                        "onlineSince": macSince,
                        "previousOnlineAt": prevOnline,
                        "lastOnlineAt": prevOnline,
                        "lastPlatform": "mac"
                    ] as Object
                ]
            } else if args.contains("-presenceOfflineLast")
                || args.contains("-rhythmOfflineIdle")
                || args.contains("-rhythmReadyOverdue")
                || args.contains("-rhythmCooldownReminded") {
                let lastOnline = isoFormatter.string(from: now.addingTimeInterval(-12 * 60 - 15))
                result["onlineByMember"] = ["peer": false]
                result["activityByMember"] = ["peer": "OFFLINE"]
                result["presenceByMember"] = [
                    "peer": [
                        "memberId": "peer",
                        "online": false,
                        "activity": "OFFLINE",
                        "devices": [] as [Object],
                        "onlineSince": NSNull(),
                        "previousOnlineAt": NSNull(),
                        "lastOnlineAt": lastOnline,
                        "lastPlatform": "ios"
                    ] as Object
                ]
            } else if !args.contains("-legacyInbox") {
                result["onlineByMember"] = ["peer": !args.contains("-peerOffline")]
            }
            if directCallFixture {
                var onlineMap = (result["onlineByMember"] as? [String: Bool]) ?? [:]
                onlineMap["peer"] = true
                onlineMap["u3"] = true
                onlineMap["u4"] = false
                result["onlineByMember"] = onlineMap
            }
            if chatTyping {
                let expiresAt = nowMs + TypingConstants.localSafetyTTLMs
                if chatTypingScene == "group" {
                    result["typingByRoom"] = [
                        "group": [
                            ["memberId": "peer", "memberName": "小雨", "expiresAt": expiresAt] as Object,
                            ["memberId": "u3", "memberName": "陈默", "expiresAt": expiresAt] as Object
                        ]
                    ] as Object
                } else {
                    result["typingByRoom"] = [
                        "chat": [
                            ["memberId": "peer", "memberName": "小雨", "expiresAt": expiresAt] as Object
                        ]
                    ] as Object
                }
            }
            return (200, result)
        case ("POST", "/api/conversations/chat/ready"):
            let at = DirectRhythmEngine.epochMillis(Date())
            demoRhythmReadyAt = at
            return (200, at)
        case ("POST", "/api/conversations/chat/offline"):
            let at = DirectRhythmEngine.epochMillis(Date())
            demoRhythmOfflineAt = at
            return (200, at)
        case ("POST", "/api/conversations/chat/water"):
            let at = DirectRhythmEngine.epochMillis(Date())
            demoRhythmWaterAt = at
            return (200, at)
        case ("POST", "/api/conversations/chat/meditate"):
            let at = DirectRhythmEngine.epochMillis(Date())
            demoRhythmMeditateAt = at
            demoRhythmMeditateCount += 1
            return (200, ["lastMeditateAt": at, "todayCount": demoRhythmMeditateCount] as Object)
        case ("GET", "/api/conversations/chat/media/state"):
            if directCallFixture && directCallScene == "active" {
                return (200, [
                    "roomId": "chat",
                    "participants": [
                        [
                            "memberId": "peer",
                            "sessionId": "mac-peer-01",
                            "cameraOn": true,
                            "screenOn": true,
                            "audioOn": true,
                            "watching": false,
                            "updatedAt": Int64(1_798_620_190_000)
                        ] as Object
                    ],
                    "iceServers": [] as [Object],
                    "signalCursor": 12,
                    "transportMode": "livekit",
                    "callId": "call-active-screen-02",
                    "startedAt": Int64(1_798_620_087_000)
                ] as Object)
            }
            return (200, [
                "roomId": "chat",
                "participants": [] as [Object],
                "iceServers": [] as [Object],
                "signalCursor": 12,
                "transportMode": "livekit"
            ] as Object)
        case ("POST", "/api/conversations/chat/media/presence"):
            return (200, [
                "roomId": "chat",
                "participants": [
                    [
                        "memberId": "peer",
                        "sessionId": "mac-peer-01",
                        "cameraOn": true,
                        "screenOn": true,
                        "audioOn": true,
                        "watching": false,
                        "updatedAt": Int64(1_798_620_192_000)
                    ] as Object
                ],
                "iceServers": [] as [Object],
                "signalCursor": 13,
                "transportMode": "livekit",
                "callId": "call-active-screen-02",
                "startedAt": Int64(1_798_620_087_000)
            ] as Object)
        case ("POST", "/api/conversations/chat/media/livekit-token"):
            return (200, [
                "url": "wss://wao.wayuwa.cn/livekit-rtc",
                "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJkZW1vIn0.fixture-sig",
                "roomName": "wao-dm-chat",
                "identity": "demo",
                "expiresAt": Int64(1_798_623_600_000)
            ] as Object)
        case ("GET", "/api/conversations/presence"):
            return (200, ["mode": "FULL", "revision": "rev-1"])
        case ("POST", "/api/conversations/presence"):
            return (200, ["mode": "FULL", "revision": "rev-1"])
        case ("POST", "/api/conversations/presence/offline"):
            return (200, NSNull())
        case ("GET", "/api/weread/binding"):
            guard weReadFixture else {
                return (200, ["bound": false, "shareReadingEnabled": false] as Object)
            }
            var data: Object = ["bound": weReadBound, "shareReadingEnabled": weReadShareEnabled]
            if weReadBound {
                data["keyHint"] = weReadKeyHint ?? "wrk-••••3f9a"
                data["lastSyncedAt"] = "2026-12-29T21:05:00+08:00"
            }
            return (200, data)
        case ("PUT", "/api/weread/binding"):
            if let apiKey = json["apiKey"] as? String, !apiKey.trimmed.isEmpty {
                weReadBound = true
                weReadKeyHint = "wrk-••••" + String(apiKey.trimmed.suffix(4))
            }
            if let share = json["shareReadingEnabled"] as? Bool {
                weReadShareEnabled = share
            }
            var data: Object = ["bound": weReadBound, "shareReadingEnabled": weReadShareEnabled]
            if weReadBound {
                data["keyHint"] = weReadKeyHint ?? "wrk-••••3f9a"
                data["lastSyncedAt"] = "2026-12-29T21:18:00+08:00"
            }
            return (200, data)
        case ("DELETE", "/api/weread/binding"):
            weReadBound = false
            weReadKeyHint = nil
            weReadShareEnabled = false
            return (200, NSNull())
        case ("GET", "/api/weread/overview"):
            let today = WorkDate.day()
            let bars: [Object]
            if ProcessInfo.processInfo.arguments.contains("-dailyReview") {
                let offsets = [-6, -5, -4, -3, -2, -1, 0]
                let durations = [2400, 3120, 1860, 2700, 3600, 2940, 3480]
                bars = zip(offsets, durations).map { offset, dur in
                    let dayStr = WorkDate.day(.now, offset: offset)
                    let wd = WorkDate.weekdayShort(dayStr).replacingOccurrences(of: "周", with: "")
                    return ["date": dayStr, "label": wd.isEmpty ? "日" : wd, "durationSec": dur]
                }
            } else {
                bars = [
                    ["date": "2026-12-23", "label": "一", "durationSec": 1920],
                    ["date": "2026-12-24", "label": "二", "durationSec": 3480],
                    ["date": "2026-12-25", "label": "三", "durationSec": 1200],
                    ["date": "2026-12-26", "label": "四", "durationSec": 0],
                    ["date": "2026-12-27", "label": "五", "durationSec": 4320],
                    ["date": "2026-12-28", "label": "六", "durationSec": 3720],
                    ["date": today, "label": "日", "durationSec": 4080]
                ]
            }
            let weeklyTotal = ProcessInfo.processInfo.arguments.contains("-dailyReview") ? 20100 : 18720
            return (200, [
                "stale": false,
                "error": NSNull(),
                "weeklyDurationSec": weeklyTotal,
                "weeklyCompareSec": 4320,
                "weeklyActiveDays": 7,
                "streakDays": 14,
                "dailyBars": bars,
                "shelfTotalCount": 42,
                "ebookCount": 36,
                "albumCount": 5,
                "mpCount": 1,
                "topBooks": [weReadBooksFixture[0]],
                "books": weReadBooksFixture,
                "albums": weReadAlbumsFixture
            ] as Object)
        case ("POST", "/api/weread/import-file"):
            let sourceId = json["sourceId"] as? String ?? ""
            let matchedTitle = notes.first { ($0["id"] as? String) == sourceId }?["title"] as? String
                ?? Self.knowledgeDocsFixture.first { ($0["id"] as? String) == sourceId }?["title"] as? String
                ?? "WAO 文档"
            return (200, ["ok": true, "title": matchedTitle] as Object)
        case ("POST", "/api/weread/share-quote"):
            if (json["bookId"] as? String) == "book_secret" {
                return (403, NSNull())
            }
            return (200, ["ok": true, "seq": messages.count + 1, "roomId": json["roomId"] ?? "chat"] as Object)
        case ("GET", "/api/conversations/contacts"):
            return (200, [["id":"peer","name":"小雨","initial":"雨","color":"#4358d6","role":"成员"]])
        case ("POST", "/api/conversations"): return (200, "chat")
        case ("POST", "/api/conversations/self"): return (200, "self-chat")
        case ("GET", "/api/tasks"):
            if ProcessInfo.processInfo.arguments.contains("-dailyReview") {
                return (200, Self.dailyReviewTodosFixture() + todos)
            }
            return (200, todos)
        case ("GET", "/api/projects"):
            return (200, [
                ["id":"p-read","name":"阅读计划","area":"成长","status":"进行中","progress":40] as Object,
                ["id":"hidden","name":"隐藏项目","area":"其他","status":"进行中","progress":0] as Object
            ])
        case ("GET", "/api/preferences/smart-list/items"): return (200, ["hidden":"0"])
        case ("GET", "/api/preferences/calendar-time-anchors-v1"):
            if anchorScenario == "notFound404" { return (404, NSNull()) }
            return (200, ["value": anchorPreferenceRaw])
        case ("PUT", "/api/preferences/calendar-time-anchors-v1"):
            if anchorScenario == "notFound404" { return (404, NSNull()) }
            let incoming = json["value"] as? String ?? ""
            let expected = json["expected"] as? String ?? ""
            if anchorScenario == "conflict" {
                return (409, NSNull())
            }
            if incoming != anchorPreferenceRaw && expected != anchorPreferenceRaw {
                return (409, NSNull())
            }
            anchorPreferenceRaw = incoming
            return (200, NSNull())
        case ("GET", "/api/preferences/alternate-work-week"):
            let raw = #"{"enabled":true,"anchorWeek":"2026-12-21","anchorType":"small"}"#
            return (200, ["value": raw])
        case ("GET", "/api/calendar/holidays"):
            return (200, ["events": [] as [Object]])
        case ("GET", "/api/attendance"):
            return (200, ["days": [] as [Object]])
        case ("GET", "/api/calendar/agenda"): return (200, agenda)
        case ("GET", "/api/calendar/agenda/feeds"):
            return (200, [[
                "id":"feed-feishu", "provider":"FEISHU", "sourceType":"ICS_URL",
                "name":"工作日历", "color":"#3370FF", "accountName":"Feishu",
                "enabled":true, "sortOrder":0, "hideTitle":false,
                "events":[["key":"demo", "title":"阅读分享","allDay":false,
                           "start":"2026-12-16T14:30:00","end":"2026-12-16T15:30:00"] as Object]
            ] as Object])
        case ("GET", "/api/calendar/agenda/feeds/FEISHU"):
            return (200, ["events":[["key":"demo", "title":"阅读分享","allDay":false,
                                     "start":"2026-12-16T14:30:00","end":"2026-12-16T15:30:00"] as Object]])
        case ("GET", "/api/calendar/agenda/feeds/WECOM"): return (200, NSNull())
        case ("GET", "/api/vault"):
            return (200, [["id":"demo", "group":"示例分组", "items":[
                ["id":"item1", "name":"图书馆", "user":"reader", "hasSecret":true] as Object
            ]] as Object])
        case ("POST", "/api/vault/items/item1/reveal"): return (200, ["secret":"fixture-only"])
        case ("POST", "/api/vault/items"):
            return (200, ["id":"item2", "name":json["name"] ?? "", "hasSecret":true] as Object)
        case ("POST", "/api/tasks"):
            guard json["project"] as? String == "", json["owner"] == nil, json["title"] is String else { return (400, NSNull()) }
            return (200, ["id":"new", "project":""])
        case ("GET", "/api/conversations/chat/conversions"), ("GET", "/api/conversations/group/conversions"):
            if let url = lastRequest?.url,
               let seqsRaw = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "seqs" })?.value {
                let seqSet = Set(seqsRaw.split(separator: ",").compactMap { Int($0) })
                if !seqSet.isEmpty {
                    return (200, orcaConversions.filter { seqSet.contains($0["seq"] as? Int ?? -1) })
                }
            }
            return (200, orcaConversions)
        case ("POST", "/api/conversations/chat/conversions/batch"):
            let seqs = json["seqs"] as? [Int] ?? []
            let kind = json["kind"] as? String ?? "todo"
            let targetId = json["targetId"] as? String ?? "t1"
            let status = json["status"] as? String ?? "active"
            let created: [Object] = seqs.map { seq in
                var item: Object = [
                    "id": "batch-\(seq)-\(kind)", "seq": seq, "kind": kind, "status": status,
                    "creatorId": "demo", "creatorName": "阿林", "mine": true,
                    "accessible": kind != "orca",
                    "targetId": kind == "orca" ? NSNull() : targetId,
                    "targetTitle": kind == "orca" ? NSNull() : (kind == "note" ? "小记" : "待办"),
                    "targetRoute": kind == "orca" ? NSNull() : (kind == "note" ? "/notes?note=\(targetId)" : "/todo?task=\(targetId)")
                ]
                if let meta = json["meta"] { item["meta"] = meta }
                return item
            }
            return (200, created)
        case ("GET", "/api/orca/nodes"):
            if ProcessInfo.processInfo.arguments.contains("-orcaNotFound") {
                return (404, NSNull())
            }
            if ProcessInfo.processInfo.arguments.contains("-orcaEmptyNodes") {
                return (200, ["serverNow": "2026-12-19T09:38:00", "nodes": [] as [Object]])
            }
            let offline = ProcessInfo.processInfo.arguments.contains("-orcaOffline")
            let node: Object = [
                "deviceId": "mac_home_1111",
                "deviceLabel": "家中 Mac",
                "platform": "macos",
                "appVersion": "1.1.10",
                "orcaInstalled": true,
                "orcaRunning": !offline,
                "onlineState": offline ? "offline" : "online",
                "lastSeenAt": "2026-12-19T09:38:00",
                "bots": [[
                    "id": "bot_dev_1", "name": "研发负责人", "agent": "antigravity",
                    "paused": false, "specialty": "负责开发", "hasHomeChat": true
                ] as Object]
            ]
            return (200, ["serverNow": "2026-12-19T09:38:00", "nodes": [node]])
        case ("GET", "/api/orca/targets"):
            if ProcessInfo.processInfo.arguments.contains("-orcaNotFound")
                || ProcessInfo.processInfo.arguments.contains("-orcaTargetsNotFound") {
                return (404, NSNull())
            }
            let offline = ProcessInfo.processInfo.arguments.contains("-orcaOffline")
            let emptyNodes = ProcessInfo.processInfo.arguments.contains("-orcaEmptyNodes")
            let nodesList: [Object] = emptyNodes ? [] : [[
                "deviceId": "mac_home_1111",
                "deviceLabel": "家中 Mac",
                "platform": "macos",
                "appVersion": "1.1.10",
                "orcaInstalled": true,
                "orcaRunning": !offline,
                "onlineState": offline ? "offline" : "online",
                "lastSeenAt": "2026-12-19T09:38:00",
                "bots": [[
                    "id": "bot_dev_1", "name": "研发负责人", "agent": "antigravity",
                    "paused": false, "specialty": "负责开发", "hasHomeChat": true
                ] as Object]
            ] as Object]
            let requestedRoomId = lastRequest?.url.flatMap {
                URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "roomId" })?.value
            }
            let sharedTargetsList: [Object] = [
                [
                    "groupBotId": "gbot_shared_dev",
                    "orcaBotId": "bot_peer_24h",
                    "botName": "WAO-研发负责人（24h）",
                    "ownerMemberId": "peer",
                    "ownerName": "小雨",
                    "sourceRoomId": "chat",
                    "sourceRoomTitle": "私聊",
                    "inCurrentRoom": requestedRoomId == "chat",
                    "paused": false,
                    "online": true,
                    "onlineState": "online"
                ] as Object,
                [
                    "groupBotId": "gbot_shared_paused",
                    "orcaBotId": "bot_peer_paused",
                    "botName": "暂停中的分身",
                    "ownerMemberId": "peer",
                    "ownerName": "小雨",
                    "sourceRoomId": "group",
                    "sourceRoomTitle": "产品讨论群",
                    "inCurrentRoom": requestedRoomId == "group",
                    "paused": true,
                    "online": false,
                    "onlineState": "offline"
                ] as Object
            ]
            return (200, [
                "serverNow": "2026-12-19T09:38:00",
                "nodes": nodesList,
                "sharedTargets": sharedTargetsList
            ])
        case ("GET", "/api/orca/dispatches"):
            return (200, orcaDispatches)
        case ("POST", "/api/orca/dispatches"):
            let reqId = json["clientRequestId"] as? String ?? ""
            if let existing = orcaDispatches.first(where: { ($0["clientRequestId"] as? String) == reqId && !reqId.isEmpty }) {
                return (200, ["dispatch": existing, "conversions": [] as [Object]])
            }
            let groupBotId = (json["groupBotId"] as? String)?.trimmed ?? ""
            let isShared = !groupBotId.isEmpty
            if isShared {
                if groupBotId == "gbot_shared_paused" {
                    return (409, NSNull())
                }
                if let targetNode = json["targetNodeId"] as? String, !targetNode.trimmed.isEmpty {
                    return (400, NSNull())
                }
            }
            let id = "0123456789abcdef0123456789abcde\(orcaDispatches.count)"
            let seqs = json["seqs"] as? [Int] ?? []
            let botName = json["botName"] as? String ?? (isShared ? "WAO-研发负责人（24h）" : "研发负责人")
            let dispatch: Object = [
                "id": id,
                "clientRequestId": reqId,
                "targetNodeId": isShared ? NSNull() : (json["targetNodeId"] ?? "mac_home_1111"),
                "claimedNodeId": NSNull(),
                "botId": json["botId"] ?? (isShared ? "bot_peer_24h" : "bot_dev_1"),
                "botName": botName,
                "mode": json["mode"] ?? "home",
                "roomId": json["roomId"] ?? "chat",
                "seqs": seqs,
                "includeQuotes": json["includeQuotes"] as? Bool ?? true,
                "selectedAttachments": json["selectedAttachments"] ?? [],
                "status": "queued",
                "errorCode": NSNull(),
                "errorMessage": NSNull(),
                "createdAt": "2026-12-19T09:39:00",
                "updatedAt": "2026-12-19T09:39:00",
                "expiresAt": "2026-12-19T21:39:00",
                "finishedAt": NSNull(),
                "dispatchKind": "handoff",
                "targetChatId": NSNull(),
                "resultChatId": NSNull(),
                "groupBotId": isShared ? groupBotId : NSNull(),
                "statusMessageSeq": NSNull()
            ]
            orcaDispatches.insert(dispatch, at: 0)
            let createdConvs: [Object] = seqs.map { seq in
                [
                    "id": "conv-orca-\(id)-\(seq)", "seq": seq, "kind": "orca", "status": "queued",
                    "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                    "targetId": NSNull(), "targetTitle": NSNull(), "targetRoute": NSNull(),
                    "meta": ["label": botName],
                    "createdAt": "2026-12-19T09:39:00", "updatedAt": "2026-12-19T09:39:00"
                ]
            }
            orcaConversions.append(contentsOf: createdConvs)
            return (200, ["dispatch": dispatch, "conversions": createdConvs])
        case ("POST", "/api/conversations/chat/messages/1/conversions"),
             ("POST", "/api/conversations/chat/messages/2/conversions"),
             ("POST", "/api/conversations/chat/messages/3/conversions"):
            let kind = json["kind"] as? String ?? "todo"
            let targetId = json["targetId"] as? String ?? "t1"
            let seq = Int(path.split(separator: "/").dropLast().last ?? "1") ?? 1
            let item: Object = [
                "id": "conv-\(seq)-\(kind)", "seq": seq, "kind": kind, "status": "active",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": true,
                "targetId": targetId, "targetTitle": kind == "note" ? "小记" : "待办",
                "targetRoute": kind == "note" ? "/notes?note=\(targetId)" : "/todo?task=\(targetId)"
            ]
            orcaConversions.removeAll { ($0["id"] as? String) == "conv-\(seq)-\(kind)" }
            orcaConversions.append(item)
            return (200, orcaConversions.filter { ($0["seq"] as? Int) == seq })
        case ("GET", "/api/conversations/group/bots"):
            return (200, groupOrcaTwin ? groupBotsFixture : [])
        case ("GET", "/api/conversations/chat/bots"):
            if chatBranchFixture {
                return (200, [[
                    "id": "gbot_branch_twin",
                    "name": "娃哥（分身）",
                    "description": "Orca 数字分身 · 分支续聊",
                    "avatarColor": "#14748a",
                    "avatarVersion": 0,
                    "botKind": "orca_twin",
                    "ownerMemberId": "demo",
                    "ownerName": "阿林",
                    "orcaBotId": "bot_dev_1",
                    "preferredNodeId": "mac_home_1111",
                    "preferredNodeLabel": "Home-Mac",
                    "invokePolicy": "all_members",
                    "allowedMemberIds": [],
                    "paused": false,
                    "online": true,
                    "onlineState": "online",
                    "canInvoke": true
                ] as Object])
            }
            guard directOrcaTwin else { return (200, [] as [Object]) }
            if directOrcaTwinScene == "empty" {
                return (200, [
                    [
                        "id": "dbot_webhook_only",
                        "name": "普通通知机器人",
                        "botKind": "webhook",
                        "paused": false,
                        "online": false,
                        "canInvoke": false
                    ] as Object
                ])
            }
            return (200, directBotsFixture)
        case ("POST", "/api/conversations/group/bots"), ("POST", "/api/conversations/chat/bots"):
            let isDirectPath = path.contains("/chat/")
            let newId = (isDirectPath ? "dbot_new_" : "gbot_new_") + String((isDirectPath ? directBotsFixture.count : groupBotsFixture.count) + 1)
            let created: Object = [
                "id": newId,
                "name": json["name"] as? String ?? "新分身",
                "description": json["description"] as? String ?? (isDirectPath ? "Orca 数字分身 · 私聊 @ 召唤" : "Orca 数字分身 · 群内 @ 召唤"),
                "avatarColor": json["avatarColor"] as? String ?? "#4358d6",
                "avatarVersion": 0,
                "botKind": json["botKind"] as? String ?? "orca_twin",
                "ownerMemberId": "demo",
                "ownerName": "阿林",
                "orcaBotId": json["orcaBotId"] ?? "bot_dev_1",
                "preferredNodeId": json["preferredNodeId"] ?? "mac_home_1111",
                "preferredNodeLabel": "Home-Mac",
                "invokePolicy": json["invokePolicy"] as? String ?? "owner_only",
                "allowedMemberIds": json["allowedMemberIds"] ?? [],
                "paused": json["paused"] as? Bool ?? false,
                "online": true,
                "onlineState": "online",
                "canInvoke": true
            ]
            if isDirectPath { directBotsFixture.append(created) } else { groupBotsFixture.append(created) }
            return (200, ["id": newId, "token": NSNull(), "profile": created] as Object)
        case ("GET", "/api/conversations/chat/messages"), ("GET", "/api/conversations/group/messages"):
            if path.contains("/chat/"), directOrcaTwin {
                if directOrcaTwinScene == "card" {
                    return (200, ["messages": directOrcaTwinCardMessages, "attachments": [] as [Object], "reactions": [] as [Object], "conversions": [] as [Object]])
                }
                if directOrcaTwinScene == "status" {
                    return (200, ["messages": directOrcaTwinStatusMessages, "attachments": [] as [Object], "reactions": [] as [Object], "conversions": [] as [Object]])
                }
            }
            if path.contains("/group/"), groupOrcaTwin {
                let items = groupOrcaTwinScene == "card" ? groupOrcaTwinCardMessages : groupOrcaTwinStatusMessages
                return (200, ["messages": items, "attachments": [] as [Object], "reactions": [] as [Object], "conversions": [] as [Object]])
            }
            if path.contains("/group/"), chatTyping, chatTypingScene == "group" {
                return (200, ["messages": chatTypingGroupMessages, "attachments": [] as [Object], "reactions": [] as [Object], "conversions": [] as [Object]])
            }
            if path.contains("/chat/"), hasInlineMediaFixture {
                return (200, [
                    "messages": messages,
                    "attachments": inlineMediaData.attachments,
                    "reactions": reactions,
                    "conversions": orcaConversions
                ])
            }
            if path.contains("/group/"), ProcessInfo.processInfo.arguments.contains("-groupNotice") {
                let notice: Object = ["seq":1,"senderId":"bot:demo","author":"读书助手","body":"新书推荐\n周末共读",
                    "richBody":#"<p><strong>新书推荐</strong></p><p>周末共读</p><p><a href="https://example.test/book">查看书单</a> </p>"#,
                    "createdAt":"2026-11-19T10:00:00","revision":0,"recalled":false]
                return (200, ["messages":[notice]])
            }
            if let url = lastRequest?.url,
               let query = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems,
               let term = query.first(where: { $0.name == "query" })?.value {
                let before = Int(query.first(where: { $0.name == "before" })?.value ?? "") ?? Int.max
                let results = messages.filter { ($0["body"] as? String)?.contains(term) == true && ($0["seq"] as? Int ?? 0) < before }
                return (200, ["messages": results])
            }
            if ProcessInfo.processInfo.arguments.contains("-cards") {
                func row(_ seq: Int, _ text: String) -> Object {
                    ["seq":seq, "senderId":"peer","author":"小雨","body":text,
                     "createdAt":"2026-11-19T09:38:00","revision":1,"recalled":false]
                }
                var note = row(4, "[小记] 散步路线\n周末一起去散步，路上买一束花。")
                note["fileName"] = "wao-note-v1-sample.txt"
                let task = row(5, "https://wao.wayuwa.cn/todo?task=t1")
                let doc = row(6, "https://wao.wayuwa.cn/kb/work?doc=t2")
                return (200, ["messages":[note,task,doc]])
            }
            if wave6VoiceGallery {
                let wave6Msgs: [Object] = [
                    [
                        "seq": 1, "senderId": "peer", "author": "小雨",
                        "body": "今天复盘的语音纪要和设计图发你，语音支持 1.0x / 1.5x / 2.0x 倍速与进度拖拽了。",
                        "createdAt": "2026-12-31T09:12:00", "revision": 0, "recalled": false
                    ],
                    [
                        "seq": 2, "senderId": "peer", "author": "小雨",
                        "body": "",
                        "fileName": "voice-24s.wav", "mediaType": "audio/wav",
                        "createdAt": "2026-12-31T09:13:00", "revision": 0, "recalled": false
                    ],
                    [
                        "seq": 3, "senderId": "demo", "author": "阿林",
                        "body": "收到，我顺便看下大图双指缩放、保存相册和转发链路。",
                        "fileName": "wave6-preview.png", "mediaType": "image/png",
                        "createdAt": "2026-12-31T09:15:00", "revision": 0, "recalled": false
                    ]
                ]
                let wave6Atts: [Object] = [
                    ["seq": 2, "idx": 0, "fileName": "voice-24s.wav", "mediaType": "audio/wav"],
                    ["seq": 3, "idx": 0, "fileName": "wave6-preview.png", "mediaType": "image/png"]
                ]
                return (200, ["messages": wave6Msgs, "attachments": wave6Atts, "reactions": [] as [Object]])
            }
            if gallery {
                let pictures: [Object] = [
                    ["seq":2, "idx":0, "fileName":"first.png", "mediaType":"image/png"],
                    ["seq":3, "idx":0, "fileName":"second.png", "mediaType":"image/png"],
                    ["seq":3, "idx":1, "fileName":"third.png", "mediaType":"image/png"]
                ]
                return (200, ["messages":messages, "attachments":pictures, "reactions":reactions])
            }
            if quoteDeletedFixture {
                let sample: [Object] = [
                    [
                        "seq": 2, "senderId": "demo", "author": "阿林",
                        "body": "好呀，下午两点在河边见吧。",
                        "replySeq": 1, "quoteAuthor": "小雨",
                        "quote": "原消息已删除", "quoteDeleted": true,
                        "createdAt": "2026-11-19T09:37:00", "revision": 1, "recalled": false
                    ],
                    [
                        "seq": 3, "senderId": "peer", "author": "小雨",
                        "body": "没问题，我带上借你的书。",
                        "createdAt": "2026-11-19T09:38:00", "revision": 1, "recalled": false
                    ]
                ]
                return (200, ["messages": sample, "attachments": [] as [Object], "reactions": [] as [Object]])
            }
            let attachments: [Object] = chatPhotos ? [["seq":3, "idx":1, "fileName":"sample.png", "mediaType":"image/png"]] : []
            return (200, ["messages":messages,"attachments":attachments, "reactions":reactions, "conversions":orcaConversions])
        case ("POST", "/api/conversations/chat/messages"):
            if let rootSeq = (json["threadRootSeq"] as? Int) ?? (json["threadRootSeq"] as? NSNumber)?.intValue, rootSeq > 0 {
                guard let text = json["body"] as? String, let nonce = json["nonce"] as? String else { return (400, NSNull()) }
                var list = chatBranchThreadRepliesByRoot[rootSeq] ?? []
                if let existing = list.first(where: { ($0["nonce"] as? String) == nonce }), let existingSeq = existing["seq"] as? Int {
                    return (200, existingSeq)
                }
                let nextSeq = max((list.compactMap { $0["seq"] as? Int }.max() ?? (rootSeq * 100)) + 1, 300)
                let newMsg: Object = [
                    "seq": nextSeq, "senderId": "demo", "author": "阿林",
                    "body": text, "createdAt": chatBranchTodayTimestamp(time: "16:08:00"),
                    "revision": 0, "recalled": false, "nonce": nonce,
                    "threadRootSeq": rootSeq
                ]
                list.append(newMsg)
                chatBranchThreadRepliesByRoot[rootSeq] = list
                if let rootIdx = messages.firstIndex(where: { ($0["seq"] as? Int) == rootSeq }) {
                    var summary = (messages[rootIdx]["threadSummary"] as? Object) ?? [
                        "rootSeq": rootSeq,
                        "replyCount": 0,
                        "participantNames": [] as [String],
                        "boundAi": false,
                        "generating": false
                    ]
                    summary["replyCount"] = list.count
                    var names = (summary["participantNames"] as? [String]) ?? []
                    if !names.contains("阿林") { names.append("阿林") }
                    summary["participantNames"] = names
                    summary["latestReplyAt"] = chatBranchTodayTimestamp(time: "08:08:00", suffix: "Z")
                    messages[rootIdx]["threadSummary"] = summary
                }
                return (200, nextSeq)
            }
            if let old = messages.first(where: { $0["nonce"] as? String == json["nonce"] as? String }) {
                return (200, old["seq"]!)
            }
            guard let text = json["body"] as? String, let nonce = json["nonce"] as? String else { return (400, NSNull()) }
            if ProcessInfo.processInfo.arguments.contains("-peerReads") {
                simulatedReadAt = Date.now.addingTimeInterval(4)
            }
            messages.append(["seq":messages.count + 1,"senderId":"demo","author":"阿林","body":text,"quote":"",
                             "createdAt":"2026-11-19T09:40:00","revision":1,"recalled":false,"nonce":nonce])
            return (200, messages.count)
        case ("POST", "/api/conversations/self-chat/messages"):
            guard let text = json["body"] as? String, let nonce = json["nonce"] as? String else { return (400, NSNull()) }
            messages.append(["seq": messages.count + 1, "senderId": "demo", "author": "阿林", "body": text, "quote": "",
                             "createdAt": WorkDate.time(.now), "revision": 0, "recalled": false, "nonce": nonce])
            return (200, messages.count)
        case ("POST", "/api/conversations/self-chat/files"):
            return (200, 43)
        case ("POST", "/api/conversations/chat/files"):
            if chatPhotos, let draft = sentPhoto {
                // No GET fixture for this file. Its bubble must render from the local upload.
                messages.append(["seq":4,"senderId":"demo","author":"阿林","body":draft.text,"nonce":draft.nonce,
                                 "fileName":"photo.jpg","mediaType":"image/jpeg","createdAt":"2026-11-19T09:41:00",
                                 "revision":0,"recalled":false])
                return (200, 4)
            }
            return (200, 42)
        case ("GET", "/api/tasks/t1"):
            return (200, ["title":"准备读书会", "status":"进行中", "due":"2026-12-19", "desc":"请每人准备一本书。"])
        case ("GET", "/api/kbs"):
            return (200, Self.knowledgeBasesFixture)
        case ("GET", "/api/docs/catalog"):
            let baseNotes = ProcessInfo.processInfo.arguments.contains("-illustratedNotes") ? [illustrated] + notes : notes
            let reviewNotes = ProcessInfo.processInfo.arguments.contains("-dailyReview") ? Self.dailyReviewNotesFixture() : []
            return (200, reviewNotes + baseNotes + Self.knowledgeDocsCatalogFixture)
        case ("GET", "/api/docs/illustrated"): return (200, illustrated)
        case ("POST", "/api/lookup"):
            let text = (json["text"] as? String ?? "").trimmed
            let question = (json["question"] as? String ?? "").trimmed
            let translateOnly = json["translateOnly"] as? Bool ?? false
            if !question.isEmpty {
                let context = (json["context"] as? String ?? "").trimmed
                let suffix = context.isEmpty ? "" : "\n结合原句语境理解更自然。"
                return (200, [
                    "answer": "「\(text)」在常见语境中表示核心概念或表达方式，语气自然平实。\(suffix)\n例子：我们在评审中确认了「\(text)」的边界。",
                    "word": NSNull(),
                    "pending": false,
                    "ipa": NSNull()
                ] as Object)
            }
            if LookupDefinitionParser.isShortEnglish(text) {
                let meaning = "adj. 幂等的\n解释：重复执行多次结果保持一致。\n搭配：idempotent request 幂等请求\n音标：/ˌaɪdɛmˈpoʊtənt/"
                if translateOnly {
                    return (200, [
                        "answer": meaning,
                        "word": NSNull(),
                        "pending": false,
                        "ipa": "/ˌaɪdɛmˈpoʊtənt/"
                    ] as Object)
                }
                let entry: Object = [
                    "id": "22222222-2222-4222-8222-222222222222",
                    "term": text,
                    "meaning": meaning,
                    "hits": 1,
                    "revision": 1,
                    "mastered": false,
                    "firstSeen": "2026-12-28T09:00:00+08:00",
                    "lastSeen": "2026-12-28T09:00:00+08:00"
                ]
                wordbook.removeAll { ($0["term"] as? String)?.lowercased() == text.lowercased() }
                wordbook.insert(entry, at: 0)
                return (200, [
                    "answer": meaning,
                    "word": entry,
                    "pending": false,
                    "ipa": "/ˌaɪdɛmˈpoʊtənt/"
                ] as Object)
            }
            return (200, [
                "answer": "Translated: \(text)",
                "word": NSNull(),
                "pending": false,
                "ipa": NSNull()
            ] as Object)
        case ("POST", "/api/lookup/bookmark"):
            let term = (json["text"] as? String ?? "").trimmed
            let answer = (json["answer"] as? String ?? "").trimmed
            let id = UUID().uuidString.lowercased()
            let entry: Object = [
                "id": id,
                "term": term,
                "meaning": answer,
                "hits": 1,
                "revision": 1,
                "mastered": false,
                "firstSeen": "2026-12-28T09:00:00+08:00",
                "lastSeen": "2026-12-28T09:00:00+08:00"
            ]
            wordbook.removeAll { ($0["term"] as? String)?.lowercased() == term.lowercased() }
            wordbook.insert(entry, at: 0)
            return (200, entry)
        case ("POST", "/api/wordbook/search"):
            let search = (json["search"] as? String ?? "").trimmed.lowercased()
            let masteredFilter = json["mastered"] as? Bool
            let frequent = json["frequent"] as? Bool ?? false
            var list = wordbook.filter { item in
                let matchesTerm = search.isEmpty
                    || (item["term"] as? String ?? "").lowercased().contains(search)
                    || (item["meaning"] as? String ?? "").lowercased().contains(search)
                let matchesMastered = masteredFilter.map { (item["mastered"] as? Bool) == $0 } ?? true
                return matchesTerm && matchesMastered
            }
            if frequent {
                list.sort { ($0["hits"] as? Int ?? 0) > ($1["hits"] as? Int ?? 0) }
            }
            return (200, list)
        case ("GET", "/api/voice-recordings"):
            if ProcessInfo.processInfo.arguments.contains("-dailyReview") {
                return (200, Self.dailyReviewVoiceFixture())
            }
            return (200, Self.voiceRecordingsFixture)
        case ("GET", "/api/auto-evolve/current"):
            let recentRuns: [Object]
            if Self.wave6VoiceGallery && Self.autoEvolveRecent.isEmpty {
                recentRuns = Self.wave6AutoEvolveHistoryFixture()
            } else if ProcessInfo.processInfo.arguments.contains("-dailyReview") && Self.autoEvolveRecent.isEmpty {
                recentRuns = [Self.dailyReviewAutoEvolveFixture()]
            } else {
                recentRuns = Self.autoEvolveRecent
            }
            let payload: Object = [
                "active": Self.autoEvolveActive ?? NSNull(),
                "recent": recentRuns,
                "quotaHint": [
                    "agyWeeklyRemainPct": 68,
                    "agyFiveHourRemainPct": 82,
                    "codexRemainPct": 74
                ] as Object,
                "orcaOnline": true
            ]
            return (200, payload)
        case ("POST", "/api/auto-evolve/runs"):
            if Self.autoEvolveActive != nil {
                return (409, NSNull())
            }
            let scope = (json["scope"] as? String)?.lowercased() ?? "all"
            let maxRounds = json["maxRounds"] as? Int ?? 5
            let minQuotaPct = json["minQuotaPct"] as? Int ?? 15
            let autoDecide = json["autoDecide"] as? Bool ?? true
            let focus = (json["focusPrompt"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let requestedConcurrency = json["maxConcurrency"] as? Int ?? AutoEvolvePresentation.defaultMaxConcurrency
            let rawLaneMode = (json["laneMode"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let laneMode = rawLaneMode == AutoEvolveLaneMode.custom.rawValue
                ? AutoEvolveLaneMode.custom.rawValue
                : AutoEvolveLaneMode.auto.rawValue
            let requestedLanes = (json["lanes"] as? [String] ?? [])
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
                .filter { !$0.isEmpty }
            let startedAt = Self.autoEvolveTimestamp(addingMinutes: -28)
            let stopAt = Self.autoEvolveTimestamp(addingMinutes: 92)
            let updatedAt = Self.autoEvolveTimestamp(addingMinutes: 0)

            let effectiveConcurrency = AutoEvolvePresentation.effectiveConcurrency(
                requested: requestedConcurrency,
                laneMode: laneMode,
                selectedLanes: requestedLanes
            )
            let defaultOrder = ["ios_native", "web_ux", "server_sync", "perf_stability", "mac_desktop", "knowledge_tools"]
            let activeLaneIds: [String]
            if laneMode == AutoEvolveLaneMode.custom.rawValue && !requestedLanes.isEmpty {
                var seen = Set<String>()
                activeLaneIds = requestedLanes.filter { seen.insert($0).inserted }
            } else {
                activeLaneIds = Array(defaultOrder.prefix(max(1, min(defaultOrder.count, effectiveConcurrency))))
            }

            let laneTaskMap: [String: (task: String, prs: Int)] = [
                "ios_native": ("适配自进化并发泳道与 L2 视觉验证", 1),
                "web_ux": ("精简设置页与工作台视觉噪音", 1),
                "server_sync": ("补齐并发泳道状态心跳与急停事务", 0),
                "perf_stability": ("优化列表滚动与离线缓存读写耗时", 0),
                "mac_desktop": ("收敛桌面托盘状态同步与热更新检查", 0),
                "knowledge_tools": ("增强知识库双向引用与待办筛选性能", 0)
            ]

            let laneStates: [Object] = activeLaneIds.enumerated().map { idx, laneId in
                let def = AutoEvolvePresentation.laneDefinition(for: laneId)
                let meta = laneTaskMap[laneId] ?? ("执行目录互斥并行演进任务", 0)
                let laneStatus: String
                if idx < effectiveConcurrency {
                    laneStatus = "RUNNING"
                } else {
                    laneStatus = "QUEUED"
                }
                return [
                    "lane": laneId,
                    "label": def?.label ?? laneId,
                    "exclusivePaths": def?.exclusivePaths ?? [],
                    "status": laneStatus,
                    "currentTask": meta.task,
                    "mergedPrCount": meta.prs,
                    "updatedAt": updatedAt
                ] as Object
            }

            let run: Object = [
                "id": "ae-run-ios-v11",
                "ownerMemberId": "demo",
                "status": "RUNNING",
                "scope": scope,
                "focusPrompt": (focus?.isEmpty == false ? focus! : "优先推进个人域 WAO 体验抛光与测试门禁清零"),
                "autoDecide": autoDecide,
                "stopAt": stopAt,
                "maxRounds": maxRounds,
                "currentRound": min(2, maxRounds),
                "minQuotaPct": minQuotaPct,
                "dispatchId": "disp_ae_v11_001",
                "stopReason": NSNull(),
                "maxConcurrency": requestedConcurrency,
                "laneMode": laneMode,
                "lanes": activeLaneIds,
                "laneStates": laneStates,
                "deliveredPrs": [
                    [
                        "number": 429,
                        "title": "Wave 2B iOS 第 2 批核心体验拉齐",
                        "url": "https://github.com/wayuwadi/wao/pull/429",
                        "sha": "1a471736"
                    ] as Object,
                    [
                        "number": 428,
                        "title": "清零 Wave 2A/2C 视觉留档抛光",
                        "url": "https://github.com/wayuwadi/wao/pull/428",
                        "sha": "93fdf420"
                    ] as Object
                ] as [Object],
                "events": [
                    [
                        "at": startedAt,
                        "stage": "STARTED",
                        "summary": "已通过既有 Orca 中继下发至个人域 WAO 协调 Bot"
                    ] as Object,
                    [
                        "at": Self.autoEvolveTimestamp(addingMinutes: -14),
                        "stage": "ROUND_1",
                        "summary": "第 1 轮完成 Wave 2B 核心体验拉齐并通过全部单测"
                    ] as Object,
                    [
                        "at": Self.autoEvolveTimestamp(addingMinutes: -3),
                        "stage": "ROUND_2",
                        "summary": "第 2 轮完成视觉留档 P1/P2 清零，正在核验最终截图"
                    ] as Object
                ] as [Object],
                "summaryMarkdown": NSNull(),
                "startedAt": startedAt,
                "endedAt": NSNull(),
                "updatedAt": updatedAt,
                "orcaOnline": true,
                "notice": NSNull()
            ]
            Self.autoEvolveActive = run
            return (200, run)
        case (_, "/api/expired"): return (401, NSNull())
        default: break
        }
        if method == "POST",
           let match = path.wholeMatch(of: #/^\/api\/auto-evolve\/runs\/([^\/]+)\/stop$/#) {
            let runId = String(match.1)
            if runId == "forbidden-run" {
                return (403, NSNull())
            }
            guard var current = Self.autoEvolveActive, (current["id"] as? String) == runId else {
                return (404, NSNull())
            }
            let endedAt = Self.autoEvolveTimestamp(addingMinutes: 0)
            var events = (current["events"] as? [Object]) ?? []
            events.append([
                "at": endedAt,
                "stage": "MANUAL_STOP",
                "summary": "已触发一键急停，在途任务已安全收口并沉淀最终战报"
            ] as Object)
            let rounds = current["currentRound"] as? Int ?? 2
            let maxRounds = current["maxRounds"] as? Int ?? 5
            let minQuota = current["minQuotaPct"] as? Int ?? 15
            current["status"] = "STOPPED"
            current["stopReason"] = "MANUAL_STOP"
            current["endedAt"] = endedAt
            current["updatedAt"] = endedAt
            current["events"] = events
            if let existingLanes = current["laneStates"] as? [Object] {
                current["laneStates"] = existingLanes.map { laneObj -> Object in
                    var updated = laneObj
                    let status = (laneObj["status"] as? String)?.uppercased() ?? "QUEUED"
                    if status == "QUEUED" || status == "RUNNING" || status == "STOPPING" {
                        updated["status"] = "STOPPED"
                        updated["updatedAt"] = endedAt
                    }
                    return updated
                }
            }
            current["summaryMarkdown"] = """
            ### WAO 自进化收口战报
            - **状态**：已停止（手动一键急停）
            - **进度**：完成 \(rounds)/\(maxRounds) 轮，交付 2 个 PR（均已通过单测与视觉门禁）
            - **额度保护**：AGY 周余量 68% · Codex 周余量 74%（均高于 \(minQuota)% 底线）
            - **收口结论**：所有在途改动已安全收口，可随时点击「再次开启」继续下一批演进
            """
            Self.autoEvolveActive = nil
            Self.autoEvolveRecent.removeAll { ($0["id"] as? String) == runId }
            Self.autoEvolveRecent.insert(current, at: 0)
            return (200, current)
        }
        if method == "GET",
           let match = path.wholeMatch(of: #/^\/api\/docs\/([^\/]+)$/#) {
            let docId = String(match.1)
            if let found = Self.knowledgeDocsFixture.first(where: { ($0["id"] as? String) == docId }) {
                return (200, found)
            }
            if let note = notes.first(where: { ($0["id"] as? String) == docId }) {
                return (200, note)
            }
        }
        if method == "GET",
           let match = path.wholeMatch(of: #/^\/api\/voice-recordings\/([^\/]+)$/#) {
            let recId = String(match.1)
            if let found = Self.voiceRecordingsFixture.first(where: { ($0["id"] as? String) == recId }) {
                return (200, found)
            }
            return (404, NSNull())
        }
        if method == "GET",
           let match = path.wholeMatch(of: #/^\/api\/weread\/books\/([^\/]+)\/notes$/#) {
            let bookId = String(match.1)
            if bookId == "book_secret" {
                return (200, [
                    "book": weReadBooksFixture[1],
                    "chapters": [
                        [
                            "chapterUid": "ch1",
                            "chapterTitle": "第一章 · 安静的晨间笔记",
                            "items": [
                                [
                                    "id": "sn1",
                                    "type": "highlight",
                                    "markText": "真正持久的专注，从来不是靠强制提醒，而是减少无意义的界面噪音。",
                                    "thoughtText": "保留最需要的 5 个入口就足够了，剩下的交给呼吸感。",
                                    "createdAt": "2026-12-28T08:40:00+08:00"
                                ] as Object,
                                [
                                    "id": "sn2",
                                    "type": "thought",
                                    "markText": "把阅读摘录及时转成自己的行动或小记，才算真正读进去了。",
                                    "createdAt": "2026-12-29T07:55:00+08:00"
                                ] as Object
                            ]
                        ] as Object,
                        [
                            "chapterUid": "ch2",
                            "chapterTitle": "第二章 · 慢读与回流",
                            "items": [
                                [
                                    "id": "sn3",
                                    "type": "highlight",
                                    "markText": "零散的想法经过时间沉淀，会在某次写作里重新汇合。",
                                    "createdAt": "2026-12-29T20:15:00+08:00"
                                ] as Object
                            ]
                        ] as Object
                    ]
                ] as Object)
            }
            return (200, [
                "book": weReadBooksFixture[0],
                "chapters": [
                    [
                        "chapterUid": "ch1",
                        "chapterTitle": "第 1 章 · 日用品的心理病理学",
                        "items": [
                            [
                                "id": "dn1",
                                "type": "highlight",
                                "markText": "好的设计是无需解释的，坏的设计才需要贴满提示标签。",
                                "thoughtText": "移动端界面尤其要克制视觉层次。",
                                "createdAt": "2026-12-28T21:20:00+08:00"
                            ] as Object
                        ]
                    ] as Object
                ]
            ] as Object)
        }
        if method == "GET",
           let match = path.wholeMatch(of: #/^\/api\/weread\/peer\/([^\/]+)\/reading$/#) {
            let memberId = String(match.1)
            if weReadFixture && memberId == "peer" {
                let title = peerReadingLongTitle
                    ? "设计心理学（第一卷）：日常的设计与体验演进"
                    : "设计心理学"
                return (200, [
                    "visible": true,
                    "book": [
                        "bookId": "book_design",
                        "title": title,
                        "author": "唐纳德·诺曼",
                        "cover": NSNull(),
                        "progress": 68,
                        "readerLink": "https://weread.qq.com/web/reader/book_design",
                        "updatedAt": "2026-12-29T21:00:00+08:00"
                    ] as Object
                ] as Object)
            }
            return (200, ["visible": false, "book": NSNull()] as Object)
        }
        if method == "POST", path.hasPrefix("/api/lookup/"), path.hasSuffix("/retry") {
            let entry: Object = wordbook.first ?? [
                "id": "11111111-1111-4111-8111-111111111111",
                "term": "idempotent",
                "meaning": "adj. 幂等的",
                "hits": 1,
                "revision": 1,
                "mastered": false
            ]
            return (200, [
                "answer": entry["meaning"] ?? "adj. 幂等的",
                "word": entry,
                "pending": false,
                "ipa": "/ˌaɪdɛmˈpoʊtənt/"
            ] as Object)
        }
        if path.hasPrefix("/api/wordbook/") {
            let id = String(path.split(separator: "/").last ?? "")
            guard let index = wordbook.firstIndex(where: { ($0["id"] as? String) == id }) else {
                return (404, NSNull())
            }
            if method == "PATCH", let mastered = json["mastered"] as? Bool {
                var item = wordbook[index]
                let rev = (item["revision"] as? Int ?? 1)
                item["mastered"] = mastered
                item["revision"] = rev + 1
                wordbook[index] = item
                return (200, true)
            }
            if method == "DELETE" {
                wordbook.remove(at: index)
                return (200, true)
            }
        }
        if method == "PUT", (path.hasPrefix("/api/conversations/group/bots/") || path.hasPrefix("/api/conversations/chat/bots/")) {
            let isDirectPath = path.contains("/chat/")
            let botId = String(path.split(separator: "/").last ?? "")
            var list = isDirectPath ? directBotsFixture : groupBotsFixture
            guard let idx = list.firstIndex(where: { ($0["id"] as? String) == botId }) else {
                return (404, NSNull())
            }
            var item = list[idx]
            for key in ["name", "description", "avatarColor", "preferredNodeId", "invokePolicy", "allowedMemberIds", "paused"] {
                if let val = json[key] { item[key] = val }
            }
            list[idx] = item
            if isDirectPath { directBotsFixture = list } else { groupBotsFixture = list }
            return (200, item)
        }
        if method == "DELETE", (path.hasPrefix("/api/conversations/group/bots/") || path.hasPrefix("/api/conversations/chat/bots/")) {
            let isDirectPath = path.contains("/chat/")
            let botId = String(path.split(separator: "/").last ?? "")
            if isDirectPath {
                directBotsFixture.removeAll { ($0["id"] as? String) == botId }
            } else {
                groupBotsFixture.removeAll { ($0["id"] as? String) == botId }
            }
            return (200, NSNull())
        }
        if method == "GET",
           let match = path.wholeMatch(of: #/^\/api\/conversations\/([^\/]+)\/threads\/(\d+)\/messages$/#),
           let rootSeq = Int(match.2) {
            guard let rootMsg = messages.first(where: { ($0["seq"] as? Int) == rootSeq }) else {
                return (404, NSNull())
            }
            let replies = chatBranchThreadRepliesByRoot[rootSeq] ?? []
            let originSeq = ((rootMsg["meta"] as? Object)?["targetSeq"] as? Int) ?? (rootMsg["replySeq"] as? Int)
            let originMsg: Any = originSeq.flatMap { target in messages.first(where: { ($0["seq"] as? Int) == target }) } ?? NSNull()
            let summaryObj: Any = rootMsg["threadSummary"] ?? [
                "rootSeq": rootSeq,
                "replyCount": replies.count,
                "participantNames": [] as [String],
                "boundTwinBotId": NSNull(),
                "boundTwinName": NSNull(),
                "boundAi": false,
                "generating": false
            ] as Object
            return (200, [
                "rootMessage": rootMsg,
                "originQuestion": originMsg,
                "messages": replies,
                "hasMore": false,
                "threadSummary": summaryObj
            ] as Object)
        }
        if method == "POST",
           let match = path.wholeMatch(of: #/^\/api\/conversations\/([A-Za-z0-9_.:-]+)\/messages\/delete$/#) {
            let roomId = String(match.1)
            let rawSeqs = (json["seqs"] as? [Int]) ?? (json["seqs"] as? [NSNumber])?.map(\.intValue) ?? []
            let validSeqs = Array(Set(rawSeqs.filter { $0 > 0 })).sorted()
            guard !validSeqs.isEmpty, validSeqs.count <= 100 else {
                return (400, NSNull())
            }
            var alreadyDeleted: [Int] = []
            var deleted: [Int] = []
            var deletedSet = deletedSeqsByRoom[roomId] ?? []
            for seq in validSeqs {
                if deletedSet.contains(seq) {
                    alreadyDeleted.append(seq)
                } else if messages.contains(where: { ($0["seq"] as? Int) == seq }) {
                    deleted.append(seq)
                    deletedSet.insert(seq)
                } else {
                    return (404, NSNull())
                }
            }
            deletedSeqsByRoom[roomId] = deletedSet
            if !deleted.isEmpty {
                let removed = Set(deleted)
                messages.removeAll { removed.contains(($0["seq"] as? Int) ?? -1) }
                for idx in messages.indices {
                    if let replySeq = messages[idx]["replySeq"] as? Int, removed.contains(replySeq) {
                        messages[idx]["quoteDeleted"] = true
                        messages[idx]["quote"] = "原消息已删除"
                        messages[idx].removeValue(forKey: "quoteFileName")
                    }
                }
            }
            let latestVisible = messages.compactMap { $0["seq"] as? Int }.max() ?? 0
            return (200, [
                "roomId": roomId,
                "deletedSeqs": deleted,
                "alreadyDeletedSeqs": alreadyDeleted,
                "latestVisibleSeq": latestVisible
            ] as Object)
        }
        if method == "DELETE",
           let match = path.wholeMatch(of: #/^\/api\/conversations\/[^\/]+\/messages\/(\d+)\/conversions\/([^\/]+)$/#),
           let seq = Int(match.1) {
            let conversionId = String(match.2)
            orcaConversions.removeAll { conv in
                (conv["id"] as? String) == conversionId && (conv["seq"] as? Int) == seq
            }
            return (200, NSNull())
        }
        if method == "POST",
           let match = path.wholeMatch(of: #/^\/api\/conversations\/[^\/]+\/messages\/(\d+)\/conversions\/([^\/]+)\/receipt$/#),
           let seq = Int(match.1) {
            let conversionId = String(match.2)
            let newStatus = (json["status"] as? String)?.trimmed ?? "done"
            var found = false
            for idx in orcaConversions.indices {
                if (orcaConversions[idx]["id"] as? String) == conversionId,
                   (orcaConversions[idx]["seq"] as? Int) == seq {
                    orcaConversions[idx]["status"] = newStatus
                    orcaConversions[idx]["updatedAt"] = "2026-12-29T10:05:00"
                    var meta = (orcaConversions[idx]["meta"] as? Object) ?? [:]
                    if newStatus == "done" {
                        meta["doneAt"] = "2026-12-29T10:05:00"
                    }
                    orcaConversions[idx]["meta"] = meta
                    found = true
                }
            }
            guard found else { return (404, NSNull()) }
            return (200, orcaConversions.filter { ($0["seq"] as? Int) == seq })
        }
        if method == "POST",
           (path.hasPrefix("/api/conversations/group/orca-twins/dispatches/") || path.hasPrefix("/api/conversations/chat/orca-twins/dispatches/")),
           path.hasSuffix("/cancel") || path.hasSuffix("/retry") {
            let parts = path.split(separator: "/").map(String.init)
            let dispatchId = parts.count >= 6 ? parts[5] : "disp"
            let action = parts.last == "cancel" ? "cancelled" : "queued"
            return (200, [
                "id": dispatchId,
                "targetNodeId": "mac_home_1111",
                "claimedNodeId": NSNull(),
                "botId": "bot_dev_1",
                "botName": "娃哥·分身",
                "mode": "new_chat",
                "roomId": "group",
                "seqs": [5],
                "includeQuotes": true,
                "selectedAttachments": [],
                "status": action,
                "errorCode": NSNull(),
                "errorMessage": NSNull(),
                "createdAt": "2026-12-24T09:16:00",
                "updatedAt": "2026-12-24T09:16:10",
                "expiresAt": "2026-12-24T09:46:00",
                "finishedAt": NSNull(),
                "dispatchKind": "group_mention"
            ] as Object)
        }
        if method == "GET", path.hasPrefix("/api/orca/dispatches/") {
            let parts = path.split(separator: "/").map(String.init)
            if parts.count == 4 {
                let id = parts[3]
                guard let job = orcaDispatches.first(where: { ($0["id"] as? String) == id }) else {
                    return (404, NSNull())
                }
                return (200, job)
            }
        }
        if method == "POST", path.hasPrefix("/api/orca/dispatches/"), path.hasSuffix("/cancel") {
            let parts = path.split(separator: "/").map(String.init)
            guard parts.count == 5 else { return (404, NSNull()) }
            let id = parts[3]
            guard let idx = orcaDispatches.firstIndex(where: { ($0["id"] as? String) == id }) else {
                return (404, NSNull())
            }
            var job = orcaDispatches[idx]
            job["status"] = "cancelled"
            orcaDispatches[idx] = job
            let seqs = job["seqs"] as? [Int] ?? []
            orcaConversions.removeAll { conv in
                guard let cid = conv["id"] as? String, let cseq = conv["seq"] as? Int else { return false }
                return cid.hasPrefix("conv-orca-\(id)-") && seqs.contains(cseq)
            }
            return (200, job)
        }
        if method == "PATCH", path.hasPrefix("/api/conversations/chat/messages/"),
           let seq = Int(path.split(separator: "/").last ?? ""),
           let index = messages.firstIndex(where: { ($0["seq"] as? Int) == seq }) {
            if seq == 2, ProcessInfo.processInfo.arguments.contains("-editConflict"), messages[index]["revision"] as? Int == 1 {
                messages[index]["body"] = "电脑上的更新"
                messages[index]["revision"] = 2
                return (409, NSNull())
            }
            guard let rev = json["revision"] as? Int, rev == messages[index]["revision"] as? Int,
                  let recall = json["recall"] as? Bool else { return (409, NSNull()) }
            if !recall {
                let existingRich = (messages[index]["richBody"] as? String) ?? ""
                let incomingRich = (json["richBody"] as? String) ?? ""
                let required = existingRich.matches(of: #/\sdata-chat-attachment="([0-9]+)"/#).compactMap { Int($0.1) }
                if !required.isEmpty {
                    let submitted = incomingRich.matches(of: #/\sdata-chat-attachment="([0-9]+)"/#).compactMap { Int($0.1) }
                    let submittedSet = Set(submitted)
                    guard submitted.count == submittedSet.count,
                          submittedSet.isSuperset(of: Set(required)) else {
                        return (409, NSNull())
                    }
                }
                messages[index]["body"] = json["body"] ?? ""
                if let incomingRichObj = json["richBody"], !(incomingRichObj is NSNull) {
                    messages[index]["richBody"] = incomingRich
                } else {
                    messages[index].removeValue(forKey: "richBody")
                }
            } else {
                messages[index]["body"] = ""
            }
            messages[index]["revision"] = rev + 1
            messages[index]["recalled"] = recall
            return (200, NSNull())
        }
        if path.hasPrefix("/api/tasks/") {
            if method == "GET", path.hasSuffix("/source-message") {
                let parts = path.split(separator: "/").map(String.init)
                if parts.count >= 3 {
                    let taskId = parts[2]
                    if taskId == "t-root" || taskId == "tdemo" {
                        return (200, [
                            "accessible": true,
                            "roomId": "group",
                            "seq": 2,
                            "roomTitle": "产品研发核心群",
                            "snippet": "待办详情需要支持一键跳回原聊天消息并高亮定位",
                            "reason": NSNull()
                        ] as Object)
                    }
                    if taskId == "t-inaccessible" {
                        return (200, [
                            "accessible": false,
                            "roomId": NSNull(),
                            "seq": NSNull(),
                            "roomTitle": NSNull(),
                            "snippet": NSNull(),
                            "reason": "RECALLED"
                        ] as Object)
                    }
                    return (200, NSNull())
                }
            }
            if method == "PUT", path.hasSuffix("/subs/order"), let orderedIds = json["orderedIds"] as? [String] {
                let parts = path.split(separator: "/").map(String.init)
                if parts.count >= 3 {
                    let taskId = parts[2]
                    let parentSubId = json["parentSubId"] as? String
                    if let idx = todos.firstIndex(where: { $0["id"] as? String == taskId }) {
                        let rawSubs = (todos[idx]["subs"] as? [Object]) ?? []
                        var byId: [String: Object] = [:]
                        for item in rawSubs {
                            if let sid = item["id"] as? String { byId[sid] = item }
                        }
                        let orderedSet = Set(orderedIds)
                        var reordered: [Object] = []
                        var inserted = false
                        for item in rawSubs {
                            let sid = item["id"] as? String ?? ""
                            let pid = item["parentId"] as? String
                            let sameParent = (pid ?? "") == (parentSubId ?? "")
                            if sameParent && orderedSet.contains(sid) {
                                if !inserted {
                                    for oid in orderedIds {
                                        if let found = byId[oid] { reordered.append(found) }
                                    }
                                    inserted = true
                                }
                            } else {
                                reordered.append(item)
                            }
                        }
                        todos[idx]["subs"] = reordered
                        todos[idx]["editVersion"] = String.requestID
                        return (200, todos[idx])
                    }
                }
            }
            if method == "PUT", path.hasSuffix("/children/order"), let orderedIds = json["orderedIds"] as? [String] {
                let result = orderedIds.compactMap { cid in todos.first { $0["id"] as? String == cid } }
                return (200, result)
            }
            if method == "DELETE" {
                let id = String(path.split(separator: "/").last ?? "")
                todos.removeAll { $0["id"] as? String == id }
                return (200, NSNull())
            }
            if method == "POST", path.hasSuffix("/comments"), let text = json["text"] as? String {
                let parts = path.split(separator: "/").map(String.init)
                if parts.count >= 3 {
                    let taskId = parts[2]
                    let comment: Object = [
                        "id": "c" + String.requestID,
                        "who": "demo",
                        "time": WorkDate.time(.now) + ":00",
                        "text": text
                    ]
                    if let idx = todos.firstIndex(where: { $0["id"] as? String == taskId }) {
                        var list = (todos[idx]["comments"] as? [Object]) ?? []
                        list.append(comment)
                        todos[idx]["comments"] = list
                        todos[idx]["editVersion"] = String.requestID
                    }
                    return (200, comment)
                }
            }
            if method == "GET", path.contains("/operations/") {
                if let task = operations[path] { return (200, ["status":"COMMITTED", "task":task]) }
                return (200, ["status":"UNCONFIRMED"])
            }
            if method == "GET", let todo = todos.first(where: { $0["id"] as? String == path.split(separator: "/").last.map(String.init) }) {
                return (200, todo)
            }
            if method == "PUT", path.contains("/operations/"), json["accountId"] as? String == account,
               var todo = json["task"] as? Object, let id = todo["id"] as? String {
                if let receipt = operations[path] { return (200, receipt) }
                if let previous = todos.first(where: { $0["id"] as? String == id }),
                   previous["editVersion"] as? String != todo["editVersion"] as? String { return (409, NSNull()) }
                todo["editVersion"] = String.requestID
                if todo["status"] as? String == "已完成" { todo["completedAt"] = WorkDate.time(.now) }
                todos.removeAll { $0["id"] as? String == id }
                todos.append(todo)
                operations[path] = todo
                return (200, todo)
            }
        }
        if method == "PUT", path.hasPrefix("/api/calendar/agenda/"), let id = path.split(separator: "/").last.map(String.init),
           let revision = json["revision"] as? Int, let change = json["changeId"] as? String {
            if let receipt = operations[change] { return (200, receipt) }
            let current = agenda.first { $0["id"] as? String == id }
            guard (current?["revision"] as? Int ?? 0) == revision else { return (409, NSNull()) }
            agenda.removeAll { $0["id"] as? String == id }
            let receipt: Object = ["id":id, "revision":revision + 1]
            if json["action"] as? String == "SAVE" { agenda.append(json.merging(receipt) { _, new in new }) }
            operations[change] = receipt
            return (200, receipt)
        }
        if method == "PUT" && path.contains("/read/") { return (200, NSNull()) }
        if let match = path.wholeMatch(of: #/^\/api\/conversations\/([^\/]+)\/typing$/#) {
            let roomId = String(match.1)
            let nowMs = DirectRhythmEngine.epochMillis(Date())
            let expiresAt = nowMs + TypingConstants.localSafetyTTLMs
            if method == "POST" {
                let typing = json["typing"] as? Bool ?? false
                return (200, ["roomId": roomId, "typing": typing, "expiresAt": typing ? expiresAt : 0] as Object)
            }
            if method == "GET" {
                var typers: [Object] = []
                if chatTyping {
                    if chatTypingScene == "group" && roomId == "group" {
                        typers = [
                            ["memberId": "peer", "memberName": "小雨", "expiresAt": expiresAt] as Object,
                            ["memberId": "u3", "memberName": "陈默", "expiresAt": expiresAt] as Object
                        ]
                    } else if chatTypingScene != "group" && roomId == "chat" {
                        typers = [
                            ["memberId": "peer", "memberName": "小雨", "expiresAt": expiresAt] as Object
                        ]
                    }
                }
                return (200, ["roomId": roomId, "typers": typers] as Object)
            }
        }
        if method == "PUT", path.hasSuffix("/reaction"),
           let seq = Int(path.split(separator: "/").dropLast().last ?? ""),
           let url = lastRequest?.url,
           let query = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems,
           let emoji = query.first(where: { $0.name == "emoji" })?.value {
            reactions.removeAll { $0["seq"] as? Int == seq && $0["memberId"] as? String == "demo" && $0["emoji"] as? String == emoji }
            if query.first(where: { $0.name == "active" })?.value == "true" {
                reactions.append(["seq":seq, "memberId":"demo", "emoji":emoji])
            }
            return (200, NSNull())
        }
        if path.hasPrefix("/api/docs/"), let id = path.split(separator: "/").last.map(String.init) {
            let old = notes.first { $0["id"] as? String == id }
            if method == "DELETE" {
                guard let old, old["kbId"] as? String == "kb-notes", old["author"] as? String == "demo" else {
                    return (404, NSNull())
                }
                notes.removeAll { $0["id"] as? String == id }
                return (200, NSNull())
            }
            if method == "GET", let old { return (200, old) }
            if failNextSave {
                failNextSave = false
                return (503, NSNull())
            }
            if method == "PUT", let old { return (200, old) }
            if method == "PATCH" && (old?["rev"] as? Int != json["expectedRev"] as? Int ||
                ProcessInfo.processInfo.arguments.contains("-conflict")) { return (409, NSNull()) }
            var saved = json
            saved["id"] = id
            saved["author"] = "demo"
            saved["kbId"] = "kb-notes"
            saved["rev"] = (old?["rev"] as? Int ?? 0) + 1
            saved["updated"] = "2026-11-20T10:45:00"
            notes.removeAll { $0["id"] as? String == id }
            notes.insert(saved, at: 0)
            return (200, saved)
        }
        return (404, NSNull())
    }

    #if os(iOS)
    private static func syntheticFixtureImage(seq: Int, idx: Int) -> UIImage {
        let palettes: [(UIColor, UIColor, UIColor, CGSize, Int)] = [
            // (bgStart, bgEnd, accent, size, motif)
            (UIColor(red: 0.24, green: 0.34, blue: 0.84, alpha: 1), UIColor(red: 0.39, green: 0.49, blue: 0.96, alpha: 1), UIColor(red: 0.84, green: 0.90, blue: 1.0, alpha: 1), CGSize(width: 960, height: 640), 0),
            (UIColor(red: 0.94, green: 0.42, blue: 0.35, alpha: 1), UIColor(red: 0.98, green: 0.65, blue: 0.44, alpha: 1), UIColor(red: 1.0, green: 0.93, blue: 0.86, alpha: 1), CGSize(width: 720, height: 720), 1),
            (UIColor(red: 0.09, green: 0.56, blue: 0.47, alpha: 1), UIColor(red: 0.20, green: 0.76, blue: 0.64, alpha: 1), UIColor(red: 0.86, green: 0.99, blue: 0.95, alpha: 1), CGSize(width: 900, height: 600), 2),
            (UIColor(red: 0.44, green: 0.26, blue: 0.78, alpha: 1), UIColor(red: 0.68, green: 0.43, blue: 0.92, alpha: 1), UIColor(red: 0.95, green: 0.89, blue: 1.0, alpha: 1), CGSize(width: 760, height: 920), 3),
            (UIColor(red: 0.85, green: 0.55, blue: 0.14, alpha: 1), UIColor(red: 0.97, green: 0.76, blue: 0.28, alpha: 1), UIColor(red: 1.0, green: 0.96, blue: 0.84, alpha: 1), CGSize(width: 840, height: 630), 0),
            (UIColor(red: 0.16, green: 0.44, blue: 0.72, alpha: 1), UIColor(red: 0.31, green: 0.67, blue: 0.88, alpha: 1), UIColor(red: 0.86, green: 0.96, blue: 1.0, alpha: 1), CGSize(width: 800, height: 800), 1),
            (UIColor(red: 0.78, green: 0.23, blue: 0.44, alpha: 1), UIColor(red: 0.95, green: 0.45, blue: 0.62, alpha: 1), UIColor(red: 1.0, green: 0.89, blue: 0.93, alpha: 1), CGSize(width: 920, height: 620), 2),
            (UIColor(red: 0.24, green: 0.47, blue: 0.36, alpha: 1), UIColor(red: 0.42, green: 0.69, blue: 0.48, alpha: 1), UIColor(red: 0.89, green: 0.97, blue: 0.90, alpha: 1), CGSize(width: 720, height: 860), 3),
            (UIColor(red: 0.23, green: 0.27, blue: 0.36, alpha: 1), UIColor(red: 0.39, green: 0.46, blue: 0.60, alpha: 1), UIColor(red: 0.88, green: 0.92, blue: 0.98, alpha: 1), CGSize(width: 880, height: 660), 0)
        ]
        let slot = abs((seq - 1) * 3 + idx) % palettes.count
        let (startColor, endColor, accent, size, motif) = palettes[slot]
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            let cg = ctx.cgContext
            let grad = CGGradient(
                colorsSpace: CGColorSpaceCreateDeviceRGB(),
                colors: [startColor.cgColor, endColor.cgColor] as CFArray,
                locations: [0, 1]
            )!
            cg.drawLinearGradient(
                grad,
                start: .zero,
                end: CGPoint(x: size.width, y: size.height),
                options: []
            )
            let w = size.width
            let h = size.height
            accent.withAlphaComponent(0.24).setFill()
            cg.fillEllipse(in: CGRect(x: w * 0.62, y: -h * 0.14, width: w * 0.56, height: w * 0.56))
            accent.withAlphaComponent(0.16).setFill()
            cg.fillEllipse(in: CGRect(x: -w * 0.18, y: h * 0.56, width: w * 0.52, height: w * 0.52))

            // Clean geometric motif with zero fake UI copy
            accent.withAlphaComponent(0.92).setFill()
            switch motif {
            case 0:
                let bar = UIBezierPath(roundedRect: CGRect(x: w * 0.12, y: h * 0.22, width: w * 0.76, height: h * 0.16), cornerRadius: 24)
                bar.fill()
                accent.withAlphaComponent(0.55).setFill()
                UIBezierPath(roundedRect: CGRect(x: w * 0.12, y: h * 0.46, width: w * 0.36, height: h * 0.30), cornerRadius: 24).fill()
                UIBezierPath(roundedRect: CGRect(x: w * 0.52, y: h * 0.46, width: w * 0.36, height: h * 0.30), cornerRadius: 24).fill()
            case 1:
                cg.fillEllipse(in: CGRect(x: w * 0.18, y: h * 0.22, width: min(w, h) * 0.42, height: min(w, h) * 0.42))
                accent.withAlphaComponent(0.52).setFill()
                UIBezierPath(roundedRect: CGRect(x: w * 0.46, y: h * 0.42, width: w * 0.36, height: h * 0.36), cornerRadius: 28).fill()
            case 2:
                for i in 0..<4 {
                    let frac = [0.28, 0.54, 0.40, 0.70][i]
                    let bw = w * 0.13
                    let x = w * 0.14 + CGFloat(i) * (bw + w * 0.065)
                    let bh = h * CGFloat(frac)
                    accent.withAlphaComponent(0.45 + 0.12 * CGFloat(i)).setFill()
                    UIBezierPath(roundedRect: CGRect(x: x, y: h * 0.82 - bh, width: bw, height: bh), cornerRadius: 16).fill()
                }
            default:
                let diamond = UIBezierPath()
                diamond.move(to: CGPoint(x: w * 0.5, y: h * 0.16))
                diamond.addLine(to: CGPoint(x: w * 0.82, y: h * 0.5))
                diamond.addLine(to: CGPoint(x: w * 0.5, y: h * 0.84))
                diamond.addLine(to: CGPoint(x: w * 0.18, y: h * 0.5))
                diamond.close()
                accent.withAlphaComponent(0.48).setFill()
                diamond.fill()
                accent.withAlphaComponent(0.88).setFill()
                cg.fillEllipse(in: CGRect(x: w * 0.38, y: h * 0.5 - w * 0.12, width: w * 0.24, height: w * 0.24))
            }
        }
    }
    #endif

    // MARK: - Knowledge Base & Unified Search Fixtures (Wave 4)

    private static let knowledgeBasesFixture: [Object] = [
        [
            "id": "kb-notes",
            "name": "小记",
            "icon": "note",
            "color": "#4358D6",
            "desc": "日常灵感与速记",
            "notes": true,
            "folders": [] as [Object],
            "canCreateDoc": true
        ] as Object,
        [
            "id": "kb-product",
            "name": "产品与架构",
            "icon": "book",
            "color": "#4358D6",
            "desc": "WAO 双端架构设计、发版护栏与自进化工程手记",
            "notes": false,
            "directoryOrder": ["folder:f-arch", "folder:f-release"],
            "folders": [
                [
                    "id": "f-arch",
                    "name": "架构设计",
                    "docs": ["kb-doc-wave4-arch", "kb-doc-sync-protocol"]
                ] as Object,
                [
                    "id": "f-release",
                    "name": "发版与规范",
                    "docs": ["kb-doc-ios-baseline"]
                ] as Object
            ] as [Object],
            "canCreateDoc": true
        ] as Object,
        [
            "id": "kb-reading",
            "name": "读书与复盘",
            "icon": "bookmark",
            "color": "#1D5FA7",
            "desc": "长期主义书评、读书会提纲与季度复盘沉淀",
            "notes": false,
            "directoryOrder": ["folder:f-reading-notes"],
            "folders": [
                [
                    "id": "f-reading-notes",
                    "name": "读书会与书评",
                    "docs": ["kb-doc-reading-club"]
                ] as Object
            ] as [Object],
            "canCreateDoc": true
        ] as Object
    ]

    private static let wikiLinksDemoFixture = ProcessInfo.processInfo.arguments.contains("-wikiLinksDemo")

    private static var knowledgeDocsFixture: [Object] {
        if wikiLinksDemoFixture {
            return [
                [
                    "id": "kb-doc-wave4-arch",
                    "title": "WAO 跨端双链与知识库架构设计",
                    "author": "demo",
                    "created": "2026-12-28T10:20:00+08:00",
                    "updated": "2026-12-30T19:40:00+08:00",
                    "kbId": "kb-product",
                    "folderId": "f-arch",
                    "rev": 6,
                    "tags": ["双链", "架构", "iOS"],
                    "bodyLoaded": true,
                    "content": [
                        "markdown": """
                        ## 双向引用直达链路

                        iOS 端与 PC Wave 6B 共享内部引用协议，支持正文中点击直达 [离线草稿与同步协议](wao://doc/kb-doc-sync-protocol) 与 [周末散步路线](wao://note/sample)。

                        同时兼容纯文本手写 [[iOS 浅色基线与发版门禁核对清单]]，并关联待办 [补齐 Q4 线上接口回归验收单](wao://task/b2-overdue-1) 实现站内闭环。
                        """
                    ] as Object
                ] as Object,
                [
                    "id": "kb-doc-sync-protocol",
                    "title": "移动端离线草稿与幂等同步协议说明",
                    "author": "demo",
                    "created": "2026-12-22T15:00:00+08:00",
                    "updated": "2026-12-29T16:15:00+08:00",
                    "kbId": "kb-product",
                    "folderId": "f-arch",
                    "rev": 3,
                    "tags": ["同步", "离线"],
                    "bodyLoaded": true,
                    "content": [
                        "markdown": """
                        # 离线优先与幂等重放

                        双链索引构建完全基于已缓存正文，详见 [WAO 跨端双链与知识库架构设计](wao://doc/kb-doc-wave4-arch)。
                        """
                    ] as Object
                ] as Object,
                [
                    "id": "kb-doc-ios-baseline",
                    "title": "iOS 浅色基线与发版门禁核对清单",
                    "author": "demo",
                    "created": "2026-12-20T11:30:00+08:00",
                    "updated": "2026-12-30T11:05:00+08:00",
                    "kbId": "kb-product",
                    "folderId": "f-release",
                    "rev": 4,
                    "tags": ["规范", "发版"],
                    "bodyLoaded": true,
                    "content": [
                        "markdown": """
                        # iOS 视觉与工程硬基线

                        发版前对照 [[WAO 跨端双链与知识库架构设计]] 核查对比度与安全区。
                        """
                    ] as Object
                ] as Object
            ]
        }
        return baseKnowledgeDocsFixture
    }

    private static let baseKnowledgeDocsFixture: [Object] = [
        [
            "id": "kb-doc-wave4-arch",
            "title": "WAO 跨端统一秒搜与知识库轻查阅架构设计",
            "author": "demo",
            "created": "2026-12-28T10:20:00+08:00",
            "updated": "2026-12-30T19:40:00+08:00",
            "kbId": "kb-product",
            "folderId": "f-arch",
            "rev": 5,
            "tags": ["架构", "秒搜", "iOS"],
            "bodyLoaded": true,
            "content": [
                "markdown": """
                # 统一秒搜与知识库轻查阅方案

                为了让 iOS 端与 PC 端 `⌘K` 保持一致的检索直觉，Wave 4 将**消息、待办、小记、知识库、录音纪要、书摘**统一收口到同一套本地索引引擎中。

                > [!TIP]
                > 知识库与录音纪要并列收口在「小记」页顶，严格维持底部 5 Tab 栏清爽节奏，不引入第 6 个 Tab。

                ## 核心设计原则

                1. **零重型第三方 SDK**：使用原生 SwiftUI 与轻量 Markdown 解析器完成标题、列表、代码块与提示块排版。
                2. **复用现网 REST 契约**：直接调用 `GET /api/kbs`、`GET /api/docs/catalog`、`GET /api/docs/{id}` 与 `POST /api/weread/import-file`。
                3. **纯净浅色高对比度**：所有视图强制锁定 `.preferredColorScheme(.light)`，确保户外阅读清晰无眩光。

                ## 检索分类与路由映射

                - **消息**：匹配会话标题与最新预览，点击直达对应对话窗口。
                - **知识库**：支持按目录树与文件夹展开查阅，并可一键复制或送到微信读书。
                - **书摘**：复用微信读书书房缓存，屏蔽私密书目。

                ```swift
                let hits = UnifiedSearchEngine.search(query: "架构", corpus: corpus)
                let counts = UnifiedSearchEngine.counts(for: hits)
                ```

                > 注意：未绑定微信读书账号时，点击「送到微信读书」会给出清晰引导，不会静默失败。
                """
            ] as Object
        ] as Object,
        [
            "id": "kb-doc-sync-protocol",
            "title": "移动端离线草稿与幂等同步协议说明",
            "author": "demo",
            "created": "2026-12-22T15:00:00+08:00",
            "updated": "2026-12-29T16:15:00+08:00",
            "kbId": "kb-product",
            "folderId": "f-arch",
            "rev": 3,
            "tags": ["同步", "离线"],
            "bodyLoaded": true,
            "content": [
                "markdown": """
                # 离线优先与幂等重放

                移动端在地铁与弱网环境下必须保证用户输入不丢失：

                - 小记新建走 `PUT /api/docs/notes/{id}` 幂等写入。
                - 待办变更附带操作版本号与请求 ID，断网恢复后按序补发。
                """
            ] as Object
        ] as Object,
        [
            "id": "kb-doc-ios-baseline",
            "title": "iOS 浅色基线与发版门禁核对清单",
            "author": "demo",
            "created": "2026-12-20T11:30:00+08:00",
            "updated": "2026-12-30T11:05:00+08:00",
            "kbId": "kb-product",
            "folderId": "f-release",
            "rev": 4,
            "tags": ["规范", "发版"],
            "bodyLoaded": true,
            "content": [
                "markdown": """
                # iOS 视觉与工程硬基线

                > [!IMPORTANT]
                > 发版前必须确认 `UIUserInterfaceStyle = Light`、底部 5 Tab 栏及 `project.yml` 版本号未被意外改动。

                1. `swift test --package-path wao-ios --no-parallel` 100% 通过。
                2. Simulator `WAOTests` 与定向 `WAOUITests` 截图逐张目视核验。
                """
            ] as Object
        ] as Object,
        [
            "id": "kb-doc-reading-club",
            "title": "2026 冬季读书会：精要主义与专注架构复盘",
            "author": "demo",
            "created": "2026-12-18T20:10:00+08:00",
            "updated": "2026-12-29T21:30:00+08:00",
            "kbId": "kb-reading",
            "folderId": "f-reading-notes",
            "rev": 2,
            "tags": ["读书", "复盘"],
            "bodyLoaded": true,
            "content": [
                "markdown": """
                # 冬季读书会提纲

                本次读书会围绕「减少界面噪音、保持深度工作节奏」展开讨论。

                - 每个人准备一本书的 3 条核心划线，可直接通过微信读书金句卡分享到群聊。
                - 读书笔记同步沉淀在知识库，方便后续统一秒搜回顾。
                """
            ] as Object
        ] as Object
    ]

    private static var knowledgeDocsCatalogFixture: [Object] {
        knowledgeDocsFixture.map { doc in
            var copy = doc
            copy["bodyLoaded"] = true
            return copy
        }
    }

    // MARK: - Wave 5 Daily / Weekly Review Rich Chinese Fixtures

    private static func dailyReviewTodosFixture() -> [Object] {
        let today = WorkDate.day()
        let d1 = WorkDate.day(.now, offset: -1)
        let d2 = WorkDate.day(.now, offset: -2)
        let d4 = WorkDate.day(.now, offset: -4)
        return [
            [
                "id": "dr-todo-1",
                "title": "清零 PR #435 知识库阅读页 4 项 P2 体验精修",
                "owner": "demo",
                "project": "WAO iOS",
                "status": "已完成",
                "pr": "P0",
                "due": today,
                "completedAt": "\(today)T11:25:00",
                "updatedAt": "\(today)T11:25:00",
                "editVersion": "v-dr-1"
            ],
            [
                "id": "dr-todo-2",
                "title": "完成今日 / 本周复盘轻卡聚合与三动作导出联调",
                "owner": "demo",
                "project": "WAO iOS",
                "status": "已完成",
                "pr": "P1",
                "due": today,
                "completedAt": "\(today)T16:40:00",
                "updatedAt": "\(today)T16:40:00",
                "editVersion": "v-dr-2"
            ],
            [
                "id": "dr-todo-3",
                "title": "核对 iPhone 16 393pt 浅色锁定与 5 Tab 底栏基线",
                "owner": "demo",
                "project": "质量门禁",
                "status": "已完成",
                "pr": "P1",
                "due": today,
                "completedAt": "\(today)T18:10:00",
                "updatedAt": "\(today)T18:10:00",
                "editVersion": "v-dr-3"
            ],
            [
                "id": "dr-todo-4",
                "title": "验收 Wave 4 跨模块统一秒搜 7 分类高亮命中",
                "owner": "demo",
                "project": "WAO iOS",
                "status": "已完成",
                "pr": "P0",
                "due": d1,
                "completedAt": "\(d1)T20:15:00",
                "updatedAt": "\(d1)T20:15:00",
                "editVersion": "v-dr-4"
            ],
            [
                "id": "dr-todo-5",
                "title": "整理冬季读书会核心书摘并同步知识库目录树",
                "owner": "demo",
                "project": "阅读计划",
                "status": "已完成",
                "pr": "P2",
                "due": d2,
                "completedAt": "\(d2)T21:30:00",
                "updatedAt": "\(d2)T21:30:00",
                "editVersion": "v-dr-5"
            ],
            [
                "id": "dr-todo-6",
                "title": "梳理自进化控制台 V1.1 护栏与急停回执单测",
                "owner": "demo",
                "project": "自进化",
                "status": "已完成",
                "pr": "P1",
                "due": d4,
                "completedAt": "\(d4)T17:50:00",
                "updatedAt": "\(d4)T17:50:00",
                "editVersion": "v-dr-6"
            ]
        ]
    }

    private static func dailyReviewNotesFixture() -> [Object] {
        let today = WorkDate.day()
        let d1 = WorkDate.day(.now, offset: -1)
        let d3 = WorkDate.day(.now, offset: -3)
        return [
            [
                "id": "dr-note-1",
                "title": "Wave 5 收官设计手记",
                "created": "\(today)T10:15:00",
                "updated": "\(today)T10:20:00",
                "author": "demo",
                "kbId": "kb-notes",
                "rev": 2,
                "tags": ["iOS", "复盘"],
                "blocks": [["p": "复盘轻卡只展示有数据的模块，空模块优雅收折不留空白壳，底栏固定三枚高对比度一键动作。"]]
            ],
            [
                "id": "dr-note-2",
                "title": "关于减少移动端视觉噪音",
                "created": "\(today)T15:05:00",
                "updated": "\(today)T15:10:00",
                "author": "demo",
                "kbId": "kb-notes",
                "rev": 1,
                "tags": ["设计", "浅色"],
                "blocks": [["p": "统一品牌蓝胶囊与 SF Symbol 线宽后，文档查阅页的信息层次更克制、阅读呼吸感明显提升。"]]
            ],
            [
                "id": "dr-note-3",
                "title": "跨端统一秒搜命中排序观察",
                "created": "\(d1)T19:40:00",
                "updated": "\(d1)T19:45:00",
                "author": "demo",
                "kbId": "kb-notes",
                "rev": 1,
                "tags": ["秒搜"],
                "blocks": [["p": "标题完全命中置顶、正文片段居中截断，配合 7 分类计数徽标能让手机端单手 3 秒定位历史资料。"]]
            ],
            [
                "id": "dr-note-4",
                "title": "《深度工作》章节摘录",
                "created": "\(d3)T22:10:00",
                "updated": "\(d3)T22:12:00",
                "author": "demo",
                "kbId": "kb-notes",
                "rev": 1,
                "tags": ["阅读"],
                "blocks": [["p": "每天结束前用五分钟收口待办与笔记，大脑才能真正退出工作上下文，进入高质量休息。"]]
            ]
        ]
    }

    private static func dailyReviewVoiceFixture() -> [Object] {
        let nowMs = Int64(Date.now.timeIntervalSince1970 * 1000)
        let twoDaysAgoMs = Int64(Date.now.addingTimeInterval(-2 * 86400).timeIntervalSince1970 * 1000)
        let today = WorkDate.day()
        let d2 = WorkDate.day(.now, offset: -2)
        return [
            [
                "id": "vr-dr-today",
                "folderId": NSNull(),
                "source": "mac_sync",
                "externalVoiceId": "ext-vr-dr1",
                "externalVersion": 1,
                "title": "Wave 5 收官评审与视觉门禁对齐",
                "recordedAt": nowMs - 3600 * 1000,
                "durationMs": 840_000,
                "excerpt": "确认今日 / 本周复盘轻卡聚合口径与 PR #435 4 项 P2 清零标准，确保 393pt 浅色无截断。",
                "hasRawHtml": false,
                "hasAnalysis": true,
                "userEdited": false,
                "waoTemplateId": "review",
                "archivedDocId": NSNull(),
                "createdAt": "\(today)T14:20:00",
                "updatedAt": "\(today)T14:35:00"
            ],
            [
                "id": "vr-dr-week",
                "folderId": NSNull(),
                "source": "wetype",
                "externalVoiceId": "ext-vr-dr2",
                "externalVersion": 1,
                "title": "周中产品节奏与读书会主题口述",
                "recordedAt": twoDaysAgoMs,
                "durationMs": 420_000,
                "excerpt": "沉淀个人域自进化周报模板，周末读书会聚焦《如何阅读一本书》的主题阅读章节。",
                "hasRawHtml": false,
                "hasAnalysis": true,
                "userEdited": false,
                "waoTemplateId": "idea",
                "archivedDocId": NSNull(),
                "createdAt": "\(d2)T18:10:00",
                "updatedAt": "\(d2)T18:18:00"
            ]
        ]
    }

    private static func dailyReviewAutoEvolveFixture() -> Object {
        let today = WorkDate.day()
        return [
            "id": "ae-run-wave5-summary",
            "ownerMemberId": "demo",
            "status": "COMPLETED",
            "scope": "ios",
            "focusPrompt": "Wave 5 收官：原生今日/本周复盘轻卡与 PR #435 P2 清零",
            "autoDecide": true,
            "stopAt": "\(today)T23:00:00+08:00",
            "maxRounds": 5,
            "currentRound": 5,
            "minQuotaPct": 15,
            "dispatchId": "disp_ae_wave5",
            "stopReason": "ALL_ROUNDS_COMPLETED",
            "deliveredPrs": [
                [
                    "number": 436,
                    "title": "Wave 3E 视觉交互抛光清零",
                    "url": "https://github.com/wayuwadi/wao/pull/436",
                    "sha": "caa33d51"
                ] as Object,
                [
                    "number": 435,
                    "title": "跨模块统一秒搜与知识库轻查阅",
                    "url": "https://github.com/wayuwadi/wao/pull/435",
                    "sha": "caaef814"
                ] as Object
            ] as [Object],
            "events": [] as [Object],
            "summaryMarkdown": """
            ### WAO 自进化收口战报
            - **状态**：已完成（5/5 轮全部过门禁）
            - **覆盖**：iOS 浅色基线与 5 Tab 零回归
            """,
            "startedAt": "\(today)T09:00:00+08:00",
            "endedAt": "\(today)T18:30:00+08:00",
            "updatedAt": "\(today)T18:30:00+08:00",
            "orcaOnline": true,
            "notice": NSNull()
        ]
    }

    private static func syntheticSilentWav(seconds: Int) -> Data {
        let sampleRate: UInt32 = 8000
        let numChannels: UInt16 = 1
        let bitsPerSample: UInt16 = 8
        let byteRate = sampleRate * UInt32(numChannels) * UInt32(bitsPerSample / 8)
        let blockAlign = numChannels * (bitsPerSample / 8)
        let dataSize = sampleRate * UInt32(max(1, seconds))
        let chunkSize = 36 + dataSize

        var data = Data()
        data.reserveCapacity(Int(44 + dataSize))
        func appendLE<T: FixedWidthInteger>(_ value: T) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }
        data.append(contentsOf: "RIFF".utf8)
        appendLE(chunkSize)
        data.append(contentsOf: "WAVE".utf8)
        data.append(contentsOf: "fmt ".utf8)
        appendLE(UInt32(16))
        appendLE(UInt16(1))
        appendLE(numChannels)
        appendLE(sampleRate)
        appendLE(byteRate)
        appendLE(blockAlign)
        appendLE(bitsPerSample)
        data.append(contentsOf: "data".utf8)
        appendLE(dataSize)
        data.append(Data(repeating: 0x80, count: Int(dataSize)))
        return data
    }

    private static func wave6AutoEvolveHistoryFixture() -> [Object] {
        let today = WorkDate.day()
        let yesterday = WorkDate.day(.now, offset: -1)
        let twoDaysAgo = WorkDate.day(.now, offset: -2)
        return [
            [
                "id": "ae-run-wave6-01",
                "ownerMemberId": "demo",
                "status": "COMPLETED",
                "scope": "ios",
                "focusPrompt": "Wave 5 收官：原生今日/本周复盘轻卡与 PR #435 P2 清零",
                "autoDecide": true,
                "stopAt": "\(today)T23:00:00+08:00",
                "maxRounds": 5,
                "currentRound": 5,
                "minQuotaPct": 15,
                "dispatchId": "disp_ae_wave6_01",
                "stopReason": "MAX_ROUNDS_REACHED",
                "deliveredPrs": [
                    [
                        "number": 440,
                        "title": "Wave 5 原生今日/本周复盘轻卡与 P2 清零",
                        "url": "https://github.com/wayuwadi/wao/pull/440",
                        "sha": "9e8d7c6b"
                    ] as Object,
                    [
                        "number": 436,
                        "title": "Wave 3E 视觉交互抛光清零",
                        "url": "https://github.com/wayuwadi/wao/pull/436",
                        "sha": "caa33d51"
                    ] as Object
                ] as [Object],
                "events": [
                    ["at": "\(today)T09:05:00+08:00", "stage": "STARTED", "summary": "已下发至本机 Orca 编排引擎"] as Object,
                    ["at": "\(today)T11:20:00+08:00", "stage": "COMPLETED", "summary": "完成 5/5 轮验证，L2 视觉门禁零 P0 放行"] as Object
                ] as [Object],
                "summaryMarkdown": """
                ### WAO 自进化收口战报
                - **状态**：已完成（5/5 轮全部过门禁）
                - **交付**：合入 PR #440 与 PR #436，全量单测与 393pt 浅色验收通过
                - **基线**：浅色锁定、底部 5 Tab、project.yml 零破坏
                """,
                "startedAt": "\(today)T09:00:00+08:00",
                "endedAt": "\(today)T11:20:00+08:00",
                "updatedAt": "\(today)T11:20:00+08:00",
                "orcaOnline": true,
                "notice": NSNull()
            ],
            [
                "id": "ae-run-wave6-02",
                "ownerMemberId": "demo",
                "status": "STOPPED",
                "scope": "all",
                "focusPrompt": "跨模块统一秒搜与知识库轻查阅",
                "autoDecide": true,
                "stopAt": "\(yesterday)T23:30:00+08:00",
                "maxRounds": 6,
                "currentRound": 3,
                "minQuotaPct": 15,
                "dispatchId": "disp_ae_wave6_02",
                "stopReason": "MANUAL_STOP",
                "deliveredPrs": [
                    [
                        "number": 435,
                        "title": "跨模块统一秒搜与知识库轻查阅",
                        "url": "https://github.com/wayuwadi/wao/pull/435",
                        "sha": "caaef814"
                    ] as Object
                ] as [Object],
                "events": [
                    ["at": "\(yesterday)T20:10:00+08:00", "stage": "STARTED", "summary": "启动全端协同演进"] as Object,
                    ["at": "\(yesterday)T22:05:00+08:00", "stage": "MANUAL_STOP", "summary": "收到一键急停指令，已归档 PR #435"] as Object
                ] as [Object],
                "summaryMarkdown": """
                ### WAO 自进化收口战报
                - **状态**：已停止（手动一键急停）
                - **交付**：归档 PR #435，保留已通过单测与截图留档
                """,
                "startedAt": "\(yesterday)T20:10:00+08:00",
                "endedAt": "\(yesterday)T22:05:00+08:00",
                "updatedAt": "\(yesterday)T22:05:00+08:00",
                "orcaOnline": true,
                "notice": NSNull()
            ],
            [
                "id": "ae-run-wave6-03",
                "ownerMemberId": "demo",
                "status": "COMPLETED",
                "scope": "polish",
                "focusPrompt": "体验抛光与测试债清零",
                "autoDecide": false,
                "stopAt": "\(twoDaysAgo)T22:00:00+08:00",
                "maxRounds": 3,
                "currentRound": 3,
                "minQuotaPct": 20,
                "dispatchId": "disp_ae_wave6_03",
                "stopReason": "DEADLINE_REACHED",
                "deliveredPrs": [
                    [
                        "number": 429,
                        "title": "Wave 2B iOS 体验拉齐与待办四象限优化",
                        "url": "https://github.com/wayuwadi/wao/pull/429",
                        "sha": "1a471736"
                    ] as Object
                ] as [Object],
                "events": [] as [Object],
                "summaryMarkdown": """
                ### WAO 自进化收口战报
                - **状态**：已完成（到达截止时刻自动收口）
                - **交付**：合入 PR #429，清零历史视觉 P2 留档
                """,
                "startedAt": "\(twoDaysAgo)T19:30:00+08:00",
                "endedAt": "\(twoDaysAgo)T21:40:00+08:00",
                "updatedAt": "\(twoDaysAgo)T21:40:00+08:00",
                "orcaOnline": true,
                "notice": NSNull()
            ]
        ]
    }
}
#endif
