import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location("pc", Path(__file__).with_name("pc-release.py"))
pc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pc)
updates = pc.updates


class PairedRelease(unittest.TestCase):
    sha = "b" * 40
    version = "2.0.0-alpha.10"

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.run_info = dict(head_branch="main", head_sha=self.sha, conclusion="success", id=1,
                             event="push", head_repository={"full_name": pc.REPO})
        self.artifacts = []
        for platform, (name, suffix) in pc.PLATFORMS.items():
            path = self.root / (platform + ".zip")
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("WAO.app.tar.gz" if platform == "mac" else
                                 f"WAO Desktop_{self.version}_x64-setup.exe", platform)
            self.artifacts.append(dict(name=name, id=platform, expired=False, digest="sha256:" + updates.digest(path)))

    def api(self, path):
        if path.startswith("workflows/"):
            return {"workflow_runs": [self.run_info]}
        return {"artifacts": self.artifacts}

    def download(self, cmd, **kwargs):
        if cmd[0] == "gh":
            kwargs["stdout"].write((self.root / (cmd[-1].split("/")[-2] + ".zip")).read_bytes())
            return
        return self.original_run(cmd, **kwargs)

    def test_untrusted_build_and_bad_digest(self):
        with patch.object(pc, "api", self.api), patch.object(subprocess, "run", self.download):
            self.run_info["event"] = "pull_request"
            with self.assertRaisesRegex(ValueError, "main"):
                pc.collect(self.root, self.sha, self.version)
            self.run_info["event"] = "push"
            self.artifacts[0]["digest"] = "wrong"
            raw = self.root / "download"
            raw.mkdir()
            with self.assertRaisesRegex(ValueError, "摘要"):
                pc.collect(raw, self.sha, self.version)

    def test_tauri_signed_pair_and_interrupted_switch(self):
        cli = pc.ROOT / "wao-client/node_modules/@tauri-apps/cli/tauri.js"
        if not cli.is_file():
            self.skipTest("requires npm ci --prefix wao-client")
        self.original_run = subprocess.run
        config = self.root / "wao-client/src-tauri"
        config.mkdir(parents=True)
        key = self.root / "temporary.key"
        env = {k: v for k, v in os.environ.items() if not k.startswith("TAURI_SIGNING_")}
        subprocess.run(["node", cli, "signer", "generate", "--ci", "-w", key, "-p", "temporary"],
                       env=env, check=True, capture_output=True)
        public = Path(str(key) + ".pub").read_text().strip()
        (config / "tauri.conf.json").write_text(json.dumps({"plugins": {"updater": {"pubkey": public}}}))
        for platform in ["macos", "windows"]:
            (config / f"tauri.{platform}.conf.json").write_text(json.dumps({"version": self.version}))
        env.update(TAURI_SIGNING_PRIVATE_KEY_PATH=str(key), TAURI_SIGNING_PRIVATE_KEY_PASSWORD="temporary")
        inbox = self.root / "inbox"
        raw = inbox / self.sha
        with patch.dict(os.environ, env, clear=True), patch.object(pc, "api", self.api), \
                patch.object(subprocess, "run", self.download), patch.object(pc, "ROOT", self.root), \
                patch.object(pc, "CLI", cli):
            pc.sign(inbox, self.sha, self.version, "测试")
        live = self.root / "live"
        live.mkdir()
        manifest = live / "latest.json"
        old = '{"version":"2.0.0-alpha.9"}'
        manifest.write_text(old)
        with self.assertRaisesRegex(ValueError, "main"):
            updates.publish(self.root, raw, live, "a" * 40)
        replace = os.replace

        def interrupt(source, target):
            if target == manifest:
                raise PermissionError("in use")
            replace(source, target)

        with patch.object(os, "replace", interrupt), self.assertRaises(PermissionError):
            updates.publish(self.root, raw, live, self.sha)
        self.assertEqual(manifest.read_text(), old)
        updates.publish(self.root, raw, live, self.sha)
        updates.publish(self.root, raw, live, self.sha, node="node")
        receipt_signature = raw / "release.json.sig"
        original = receipt_signature.read_bytes()
        try:
            receipt_signature.write_bytes(next(raw.glob("*-setup.exe.sig")).read_bytes())
            with self.assertRaises(subprocess.CalledProcessError):
                updates.publish(self.root, raw, live, self.sha, node="node")
        finally:
            receipt_signature.write_bytes(original)
        current = manifest.read_bytes()
        self.assertEqual(set(json.loads(current)["platforms"]), {"darwin-aarch64", "windows-x86_64"})
        self.assertEqual((live / "history/2.0.0-alpha.9.json").read_text(), old)
        updates.publish(self.root, raw, live, self.sha)
        self.assertEqual(manifest.read_bytes(), current)
        manifest.write_text('{"version":"2.0.0"}')
        with self.assertRaisesRegex(ValueError, "降级"):
            updates.publish(self.root, raw, live, self.sha)
        (raw / "release.json.sig").unlink()
        with self.assertRaisesRegex(ValueError, "不完整"):
            updates.publish(self.root, raw, live, self.sha)
