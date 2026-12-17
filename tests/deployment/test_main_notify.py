import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[2] / "scripts/main_notify.py"
spec = importlib.util.spec_from_file_location("main_notify", SOURCE)
notify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notify)


class MainNotifyTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "测试维护者")
        self.git("config", "user.email", "author@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.before = self.commit("README", "初始化")

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.repo), *args], text=True).strip()

    def commit(self, path, title):
        file = self.repo / path
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(title)
        self.git("add", path)
        self.git("commit", "-qm", title, "-m", "改动：测试内容\n原因：验证\n验收：已检查")
        return self.git("rev-parse", "HEAD")

    def event(self, *commits):
        return dict(ref="refs/heads/main", repository={"full_name": "wayuwadi/wao"},
                    before=self.before, after=commits[-1], deleted=False,
                    commits=[{"id": sha} for sha in commits])

    def prepare(self, *commits):
        event = self.repo / "push.json"
        event.write_text(json.dumps(self.event(*commits)))
        out = subprocess.check_output(
            ["python3", "-I", str(SOURCE), "prepare"], cwd=self.repo,
            env=dict(os.environ, GITHUB_SHA=commits[-1], GITHUB_EVENT_PATH=str(event)))
        return json.loads(out)["card"]["elements"]

    def test_direct_push_and_squash(self):
        head = self.commit("docs/example.md", "调整文档 $(echo test) (#12)")
        elements = self.prepare(head)
        self.assertEqual(elements[0]["text"]["content"], "调整文档 $(echo test) (#12)")
        self.assertIn(head[:8], elements[1]["text"]["content"])
        self.assertIn("验收：已检查", str(elements))
        self.assertIn("无需更新", elements[-2]["text"]["content"])
        self.assertTrue(elements[-1]["actions"][1]["url"].endswith("/pull/12"))

    def test_one_card_for_multiple_commits_covers_entire_push(self):
        first = self.commit("wao-web/example.ts", "修改网页")
        head = self.commit("README", "说明")
        elements = self.prepare(first, head)
        self.assertIn("升级", elements[-2]["text"]["content"])
        self.assertIn("发布状态", elements[-2]["text"]["content"])
        self.assertTrue(elements[-1]["actions"][-1]["url"].endswith(f"/compare/{self.before}...{head}"))

    def test_previous_main_can_be_second_parent(self):
        self.git("checkout", "-qb", "local")
        local = self.commit("wao-client/feature.ts", "本地改动")
        self.git("checkout", "-q", "main")
        self.before = self.commit("remote", "已投递的远端改动")
        self.git("checkout", "-q", "local")
        self.git("merge", "-q", "main", "-m", "Merge pull request #55 from example/main")
        head = self.git("rev-parse", "HEAD")
        elements = self.prepare(local, head)
        self.assertIn("升级", elements[-2]["text"]["content"])
        self.assertTrue(elements[-1]["actions"][1]["url"].endswith("/pull/55"))

    def test_only_official_main_push(self):
        head = "1" * 40
        for change in [dict(ref="refs/heads/feature"), dict(deleted=True),
                       dict(repository={"full_name": "other/wao"}), dict(after=self.before),
                       dict(before=head), dict(before="--help")]:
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
        conn.request.assert_called_once_with("POST", "/api/public/group-hook/" + "a" * 64,
                                             b"{}", {"Content-Type": "application/json"})

    @patch.object(notify.http.client, "HTTPSConnection")
    def test_no_automatic_resend_or_secret_logging(self, connect):
        conn = connect.return_value
        response = conn.getresponse.return_value
        for status, body in [(429, b""), (200, b'{"code":0,"data":false}'),
                             (200, b'{"code":1,"data":5}'), (200, b'{"code":0,"data":0}'),
                             (200, self.webhook.encode()), (200, TimeoutError(self.webhook))]:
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
