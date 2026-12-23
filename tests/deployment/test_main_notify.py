import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[2] / "scripts/main_notify.py"
spec = importlib.util.spec_from_file_location("main_notify", SOURCE)
notify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notify)

PR_291_SUBJECT = "fix(chat): 会话列表置顶与免打扰标识并排显示不再互相覆盖 (#291)"
PR_291_BODY = """* fix(chat): 会话列表置顶与免打扰标识并排显示不再互相覆盖

改动：
- wao-web/src/views/CommunicationView.vue：会话行右侧元信息由「时间 + 未读角标 / 置顶 / 免打扰 三选一」改为「时间 + 状态槽」，状态槽按 置顶 · 免打扰 · 未读 从左到右并排渲染；两个图标补 role="img"、aria-label 与 title（已置顶、消息免打扰），未读角标补 aria-label。
- wao-web/src/styles/communication.css：.im-end 不参与收缩，新增 .im-status/.im-flag；免打扰会话的未读角标（数字或手动未读圆点）用 --wao-bg-hover、--wao-line-control、--wao-text-2 弱化，图标使用 --wao-text-3 与 --wao-font-body，全部为语义令牌。
- 新增 wao-web/src/__tests__/CommunicationRoomBadges.spec.ts（10 个用例）并在 docs/design/wao-ui-system.md 补充会话行右侧元信息规则。
- iOS InboxView 已排查：置顶与免打扰各自独立渲染、不互斥，未改动。

原因：
老板反馈「置顶和消息免打扰的标识不能同时出现，会互相覆盖」。根因是原模板 <i v-else-if="r.pinned || r.muted" :class="r.pinned ? 'ri-pushpin-line' : 'ri-notification-off-line'"> 与未读角标互斥，且三元表达式让置顶永远优先，免打扰图标在置顶时不会渲染，有未读时置顶也被角标顶掉。

验收：
- wao-web：type-check 通过；ui:check -- --base origin/main 0 违规、0 新增例外；test:ui-rules 8/8；build-only 通过。
- vitest：CommunicationRoomBadges 10/10，CommunicationSidebarCollapse 与 NavChatPreviewPopover 通过；全量 16 个文件 41 个用例失败，与未改动的 origin/main 完全一致（任务/项目/知识库等无关用例），本次无新增失败。
- 真实浏览器（Edge headless，1440x900@2x）同数据成对 Before/After 截图，覆盖浅色、夜幕赛博、标准深色、窄栏最小宽度。

* fix(chat): 会话行改为上下两行并修正未读角标几何

改动：
- wao-web/src/views/CommunicationView.vue：会话行头像右侧改为上下两行，上行「标题 · 时间」（.im-contact-head），下行「预览 · 状态槽」（.im-contact-foot）；移除右侧整列 .im-end。手动未读改为独立的 .im-badge-dot 圆点（保留 role="img" 与 aria-label="标记为未读"），数字未读保持 aria-label。
- wao-web/src/styles/communication.css：标题与预览各自 flex:1 并省略，时间与状态槽 flex:none 且右缘对齐；.im-status 高 18px；.im-badge 设为 inline-flex、min-width/height 18px、line-height:1、tabular-nums。

原因：
UI-Review 第 1 轮（NEEDS_REVISION）指出：状态槽把右侧整列撑到约 70px，反向挤压标题。

验收：
- wao-web：type-check、ui:check -- --base origin/main（0 违规、0 新增例外）、test:ui-rules 8/8、build-only 均通过。
Co-authored-by: Bot <bot@example.invalid>
"""


class MainNotifyTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "测试维护者")
        self.git("config", "user.email", "author@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.before = self.commit("README.md", "初始化", body="")

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-C", str(self.repo), *args],
            encoding="utf-8",
            errors="replace",
        ).strip()

    def commit(self, paths, title, body=""):
        if isinstance(paths, str):
            paths = [paths]
        for path in paths:
            file = self.repo / path
            file.parent.mkdir(exist_ok=True, parents=True)
            file.write_text(f"{title}\n{path}\n", encoding="utf-8")
            self.git("add", path)
        cmd = ["commit", "-qm", title]
        if body:
            cmd += ["-m", body]
        self.git(*cmd)
        return self.git("rev-parse", "HEAD")

    def event(self, *commits, messages=None):
        items = []
        for idx, sha in enumerate(commits):
            item = {"id": sha}
            if messages and idx < len(messages):
                item["message"] = messages[idx]
            items.append(item)
        return dict(
            ref="refs/heads/main",
            repository={"full_name": "wayuwadi/wao"},
            before=self.before,
            after=commits[-1],
            deleted=False,
            commits=items,
        )

    def prepare(self, *commits, messages=None):
        event = self.repo / "push.json"
        event.write_text(json.dumps(self.event(*commits, messages=messages), ensure_ascii=False), encoding="utf-8")
        out = subprocess.check_output(
            [sys.executable, "-I", str(SOURCE), "prepare"],
            cwd=self.repo,
            env=dict(os.environ, GITHUB_SHA=commits[-1], GITHUB_EVENT_PATH=str(event)),
        )
        return json.loads(out.decode("utf-8"))["card"]

    def divs(self, card):
        return [el["text"]["content"] for el in card["elements"] if el["tag"] == "div"]

    def actions(self, card):
        return card["elements"][-1]["actions"]

    def test_pr_291_squash_commit_is_concise_and_noise_free(self):
        head = self.commit(
            [
                "wao-web/src/views/CommunicationView.vue",
                "wao-web/src/styles/communication.css",
                "wao-web/src/__tests__/CommunicationRoomBadges.spec.ts",
                "docs/design/wao-ui-system.md",
            ],
            PR_291_SUBJECT,
            body=PR_291_BODY,
        )
        card = self.prepare(head)
        texts = self.divs(card)
        joined = "\n".join(texts)

        self.assertEqual(card["header"]["title"]["content"], "WAO · main 更新")
        self.assertEqual(texts[0], "[聊天] 会话列表置顶与免打扰标识并排显示不再互相覆盖")
        self.assertEqual(texts[1], f"影响端：网页 · Mac｜{head[:8]} · 测试维护者")
        self.assertEqual(texts[2], "• 会话行改为上下两行并修正未读角标几何")
        self.assertEqual(texts[3], "提示：Mac 端更新就绪后可左下角升级")
        self.assertEqual(len(texts), 4)

        for forbidden in (
            "CommunicationView.vue",
            ".im-end",
            "--wao-",
            "vitest",
            "type-check",
            "ui:check",
            "0 违规",
            "Edge headless",
            "1440x900",
            "UI-Review",
            "Co-authored-by",
            "发布状态另行确认",
            "无需更新",
            "* fix(chat):",
        ):
            self.assertNotIn(forbidden, joined)

        buttons = self.actions(card)
        self.assertEqual([b["text"]["content"] for b in buttons], ["查看提交", "查看 PR #291"])
        self.assertTrue(buttons[1]["url"].endswith("/pull/291"))

    def test_single_line_commit_without_body_omits_bullets_and_boilerplate(self):
        head = self.commit("docs/example.md", "调整文档 $(echo test) (#12)", body="")
        card = self.prepare(head)
        texts = self.divs(card)
        self.assertEqual(texts[0], "调整文档 $(echo test)")
        self.assertEqual(texts[1], f"影响端：仅文档｜{head[:8]} · 测试维护者")
        self.assertEqual(len(texts), 2)
        self.assertNotIn("无需更新", "\n".join(texts))
        self.assertNotIn("发布状态", "\n".join(texts))
        self.assertTrue(self.actions(card)[1]["url"].endswith("/pull/12"))

    def test_pure_technical_refactor_commit_emits_no_jargon_bullets(self):
        body = """改动：
- 在 wao-server/src/main/java/cn/wayuwa/wao/service/FooService.java 抽取 buildPayload() 并调整 GET /api/foo 路由。
- 新增 FooServiceTest.java（12 个用例）覆盖 localFirst 与 canCreateDoc 透传断言。

原因：
- 消除重复代码，满足单测覆盖率要求。

验收：
- mvn -pl wao-server test：全部通过。
Co-authored-by: Helper <helper@example.invalid>
"""
        head = self.commit("wao-server/src/main/java/cn/wayuwa/wao/service/FooService.java",
                           "refactor(server): 整理通知拼装逻辑", body=body)
        card = self.prepare(head)
        texts = self.divs(card)
        self.assertEqual(texts, [
            "[服务端] 整理通知拼装逻辑",
            f"影响端：服务端｜{head[:8]} · 测试维护者",
        ])

    def test_explicit_summary_and_clean_plain_chinese_changes(self):
        summary_body = """摘要：
- 群更新卡片不再堆砌文件路径、样式令牌和测试流水账
- 仅在需要 Mac 升级、iOS 打包或数据库迁移时给出操作提示

改动：
- 修改 scripts/main_notify.py 的解析逻辑。
"""
        head = self.commit("scripts/main_notify.py", "feat(notify): 精简消息通知群更新卡片", body=summary_body)
        card = self.prepare(head)
        texts = self.divs(card)
        self.assertEqual(texts[0], "[通知] 精简消息通知群更新卡片")
        self.assertEqual(texts[1], f"影响端：运维与脚本｜{head[:8]} · 测试维护者")
        self.assertEqual(
            texts[2],
            "• 群更新卡片不再堆砌文件路径、样式令牌和测试流水账\n"
            "• 仅在需要 Mac 升级、iOS 打包或数据库迁移时给出操作提示",
        )
        self.assertEqual(len(texts), 3)

        self.before = head
        clean_change_body = """改动：
- 文字工具点击已有文字优先命中选中并支持直接拖动、修改颜色或删除
- 点击空白处仍照常新建草稿，避免误触吞掉点击
- 新增 wao-web/src/__tests__/screenshot.spec.ts（15 个用例）
"""
        head2 = self.commit("wao-web/src/views/ShotView.vue", "fix(web): 优化截图文字标注交互", body=clean_change_body)
        card2 = self.prepare(head2)
        texts2 = self.divs(card2)
        self.assertIn("文字工具点击已有文字优先命中选中", texts2[2])
        self.assertIn("点击空白处仍照常新建草稿", texts2[2])
        self.assertNotIn("screenshot.spec.ts", texts2[2])

    def test_multi_commit_push_lists_cleaned_commits_and_compare_link(self):
        first = self.commit("wao-web/src/views/ChatView.vue", "fix(chat): 修复消息列表滚动位置跳动")
        second = self.commit("wao-ios/Sources/Views/NotesView.swift", "feat(ios): 支持小记一键分享到聊天")
        third = self.commit("wao-server/src/main/resources/db/migration/V230__sample.sql",
                            "feat(server): 新增通知偏好存储结构")
        card = self.prepare(
            first,
            second,
            third,
            messages=[
                "fix(chat): 修复消息列表滚动位置跳动",
                "feat(ios): 支持小记一键分享到聊天",
                "feat(server): 新增通知偏好存储结构",
            ],
        )
        texts = self.divs(card)
        self.assertEqual(texts[0], "[服务端] 新增通知偏好存储结构（共 3 项提交）")
        self.assertEqual(texts[1], f"影响端：网页 · Mac · iOS · 服务端｜{third[:8]} · 测试维护者")
        self.assertEqual(texts[2], "• [iOS] 支持小记一键分享到聊天\n• [聊天] 修复消息列表滚动位置跳动")
        self.assertEqual(texts[3], "提示：Mac 端更新就绪后可左下角升级；涉及 iOS 需重新打包；含数据库迁移")
        self.assertTrue(self.actions(card)[-1]["url"].endswith(f"/compare/{self.before}...{third}"))

    def test_affected_surfaces_and_action_hints_matrix(self):
        cases = [
            (["wao-client/src/mac/sync.ts"], "Mac", "提示：Mac 端更新就绪后可左下角升级"),
            (["wao-ios/Sources/App.swift"], "iOS", "提示：涉及 iOS 需重新打包"),
            (["wao-cli/src/index.ts"], "CLI", ""),
            (["wao-web/src/__tests__/OnlyTest.spec.ts"], "仅测试", ""),
            (["wao-server/src/main/resources/db/migration/V231__init.sql"], "服务端", "提示：含数据库迁移"),
        ]
        for paths, expected_scope, expected_hint in cases:
            with self.subTest(paths=paths):
                head = self.commit(paths, "chore: 示例变更")
                card = self.prepare(head)
                texts = self.divs(card)
                self.assertTrue(texts[1].startswith(f"影响端：{expected_scope}｜"))
                if expected_hint:
                    self.assertEqual(texts[-1], expected_hint)
                else:
                    self.assertFalse(any(t.startswith("提示：") for t in texts))
                self.before = head

    def test_previous_main_can_be_second_parent_and_merge_pr_uses_body_title(self):
        self.git("checkout", "-qb", "local")
        local = self.commit("wao-client/feature.ts", "feat(client): 本地改动")
        self.git("checkout", "-q", "main")
        self.before = self.commit("README.md", "docs: 已投递的远端改动")
        self.git("checkout", "-q", "local")
        self.git("merge", "-q", "main", "-m", "Merge pull request #55 from example/main\n\nfix(client): 修复悬浮窗失焦问题")
        head = self.git("rev-parse", "HEAD")
        card = self.prepare(local, head)
        texts = self.divs(card)
        self.assertEqual(texts[0], "[Mac] 修复悬浮窗失焦问题（共 2 项提交）")
        self.assertEqual(texts[-1], "提示：Mac 端更新就绪后可左下角升级")
        self.assertTrue(self.actions(card)[1]["url"].endswith("/pull/55"))

    def test_only_official_main_push(self):
        head = "1" * 40
        for change in [
            dict(ref="refs/heads/feature"),
            dict(deleted=True),
            dict(repository={"full_name": "other/wao"}),
            dict(after=self.before),
            dict(before=head),
            dict(before="--help"),
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                notify.card({**self.event(head), **change}, head)


class DeliveryTest(unittest.TestCase):
    webhook = notify.HOOK + "a" * 64

    @patch.object(notify.http.client, "HTTPSConnection")
    def test_wao_only_and_positive_receipt(self, connect):
        for invalid in ["", "https://example.invalid/" + "b" * 64, self.webhook + "/extra"]:
            with self.assertRaises(SystemExit):
                notify.send(b"{}", invalid)
        connect.assert_not_called()
        conn = connect.return_value
        response = conn.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"code":0,"data":17}'
        notify.send(b"{}", self.webhook)
        connect.assert_called_once_with("wao.wayuwa.cn", timeout=15)
        conn.request.assert_called_once_with(
            "POST",
            "/api/public/group-hook/" + "a" * 64,
            b"{}",
            {"Content-Type": "application/json"},
        )

    @patch.object(notify.http.client, "HTTPSConnection")
    def test_no_automatic_resend_or_secret_logging(self, connect):
        conn = connect.return_value
        response = conn.getresponse.return_value
        for status, body in [
            (429, b""),
            (200, b'{"code":0,"data":false}'),
            (200, b'{"code":1,"data":5}'),
            (200, b'{"code":0,"data":0}'),
            (200, self.webhook.encode()),
            (200, TimeoutError(self.webhook)),
        ]:
            conn.reset_mock()
            response.status = status
            response.read.side_effect = [body]
            with self.assertRaises(SystemExit) as error:
                notify.send(b"{}", self.webhook)
            self.assertNotIn("a" * 64, str(error.exception))
            conn.request.assert_called_once()
            conn.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
