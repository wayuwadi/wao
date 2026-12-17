import importlib.util
import json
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
        root = Path(tmp.name)
        self.repo = root / "upstream"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "测试维护者")
        self.git("config", "user.email", "author@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.commit("README", "初始化")
        self.git("init", "--bare", "-q", str(root / "source.git"))
        for key, value in [("ROOT", root), ("REPO", str(root / "remote"))]:
            ctx = patch.object(notify, key, value)
            ctx.start()
            self.addCleanup(ctx.stop)
        (root / "remote.git").symlink_to(self.repo, target_is_directory=True)
        self.state = {"last": notify.fetch()}
        notify.save(self.state)
        secret = patch.object(notify, "read_key", return_value="a" * 64)
        secret.start()
        self.addCleanup(secret.stop)
        client = patch.object(notify.http.client, "HTTPSConnection")
        self.http = client.start().return_value
        self.addCleanup(client.stop)
        self.response = self.http.getresponse.return_value
        self.response.status = 200
        self.response.read.return_value = b'{"code":0,"data":17}'

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.repo), *args], text=True).strip()

    def commit(self, path, title):
        file = self.repo / path
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(title)
        self.git("add", path)
        self.git("commit", "-qm", title, "-m", "改动：测试内容\n原因：验证\n验收：已检查")
        return self.git("rev-parse", "HEAD")

    def read(self):
        return json.loads((notify.ROOT / "state.json").read_text())

    def test_main_only_merge_order_and_restart(self):
        notify.run(self.state)
        self.git("checkout", "-qb", "feature")
        self.commit("wao-web/src/example.ts", "普通分支")
        notify.run(self.state)
        self.http.request.assert_not_called()
        self.git("checkout", "-q", "main")
        first = self.commit("docs/example.md", "调整文档")
        self.git("merge", "-q", "--no-ff", "feature", "-m", "Merge pull request #12 from example/feature")
        head = self.git("rev-parse", "main")
        notify.run(self.state)
        notify.run(self.read())
        self.assertEqual(self.http.request.call_count, 2)
        calls = [json.loads(c.args[2])["card"]["elements"] for c in self.http.request.call_args_list]
        self.assertIn(first[:8], calls[0][1]["text"]["content"])
        self.assertIn("无需更新", calls[0][-2]["text"]["content"])
        self.assertIn("验收：已检查", str(calls[0]))
        self.assertIn("升级", calls[1][-2]["text"]["content"])
        self.assertTrue(calls[1][-1]["actions"][1]["url"].endswith("/pull/12"))
        self.assertEqual(self.read(), {"last": head, "seq": 17})

    def test_previous_main_can_be_second_parent_and_resume_across_batches(self):
        # A maintainer merges a concurrent remote update into their local work.
        self.git("checkout", "-qb", "local")
        local = self.commit("wao-client/feature.ts", "本地改动")
        self.git("checkout", "-q", "main")
        previous = self.commit("remote", "已投递的远端改动")
        notify.run(self.state)
        self.assertEqual(self.read()["last"], previous)
        self.http.request.reset_mock()
        self.git("checkout", "-q", "local")
        self.git("merge", "-q", "main", "-m", "同步远端 main")
        merge = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", "main")
        self.git("merge", "-q", "--ff-only", "local")
        expected = [local, merge] + [self.commit("next", "后续更新 %d" % i) for i in range(5)]

        notify.run(self.read())
        self.assertEqual(self.read()["last"], expected[4])
        self.assertEqual(self.http.request.call_count, 5)
        notify.run(self.read())
        notify.run(self.read())
        urls = [json.loads(call.args[2])["card"]["elements"][-1]["actions"][0]["url"]
                for call in self.http.request.call_args_list]
        self.assertEqual([url.split("/")[-1] for url in urls], expected)
        self.assertEqual(self.read(), {"last": expected[-1], "seq": 17})

    def test_unrelated_checkpoint_is_not_advanced(self):
        self.git("checkout", "-qb", "other")
        unrelated = self.commit("extra", "另一分支")
        self.git("checkout", "-q", "main")
        self.commit("main-file", "主线更新")
        notify.git("fetch", "--quiet", str(self.repo), "refs/heads/other")
        notify.save({"last": unrelated})
        with self.assertRaisesRegex(RuntimeError, "main 历史不连续"):
            notify.run(self.read())
        self.http.request.assert_not_called()
        self.assertEqual(self.read(), {"last": unrelated})

    def test_unconfirmed_write_is_not_replayed(self):
        head = self.commit("other", "等待确认")
        self.response.read.return_value = b'{"code":0,"data":false}'
        with self.assertRaises(RuntimeError):
            notify.run(self.state)
        self.assertEqual(self.read()["pending"], head)
        with self.assertRaises(RuntimeError):
            notify.run(self.read())
        self.http.request.assert_called_once()

    def test_connect_failure_and_rejection_do_not_advance(self):
        last = self.state["last"]
        head = self.commit("file", "可以重试")
        self.http.connect.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            notify.run(self.state)
        self.assertEqual(self.read(), {"last": last})
        self.http.connect.side_effect = None
        self.response.status = 429
        with self.assertRaises(RuntimeError):
            notify.run(self.read())
        self.assertEqual(self.read(), {"last": last})
        self.response.status = 200
        notify.run(self.read())
        self.assertEqual(self.read()["last"], head)

    def test_key_stays_out_of_process_arguments(self):
        value = "b" * 64
        with self.assertRaises(ValueError):
            notify.token("https://example.invalid/" + value)
        with patch.object(notify, "read_key", return_value=value), patch.object(subprocess, "run") as command:
            notify.save_key(notify.HOOK + value)
            self.assertNotIn(value, repr(command.call_args.args))
            self.assertIn(value, command.call_args.kwargs["input"])


if __name__ == "__main__":
    unittest.main()
