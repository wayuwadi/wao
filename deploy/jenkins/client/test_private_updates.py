import base64
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("updates", Path(__file__).with_name("prepare-private-updates.py"))
updates = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updates)


class PrivateUpdates(unittest.TestCase):
    def test_signed_platforms_match_client_paths_and_tampering_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / "wao-client/src-tauri"
            config.mkdir(parents=True)
            key = root / "key"
            public = root / "key.pub"
            subprocess.run(["minisign", "-G", "-W", "-p", public, "-s", key], check=True, capture_output=True)
            (config / "tauri.conf.json").write_text(json.dumps({
                "plugins": {"updater": {"pubkey": base64.b64encode(public.read_bytes()).decode()}}
            }))
            version = "2.0.0-alpha.99"
            for platform in ("macos", "windows"):
                (config / f"tauri.{platform}.conf.json").write_text(json.dumps({"version": version}))
            raw = root / "raw"
            raw.mkdir()
            targets = {"mac": ("darwin-aarch64", ".app.tar.gz"), "windows": ("windows-x86_64", "-setup.exe")}
            for target, suffix in targets.values():
                artifact = raw / ("WAO-" + version + suffix)
                artifact.write_bytes(target.encode())
                sig = Path(str(artifact) + ".sig")
                subprocess.run(["minisign", "-S", "-s", key, "-m", artifact, "-x", sig], check=True, capture_output=True)
                sig.write_bytes(base64.b64encode(sig.read_bytes()))
            updates.prepare(root, raw, root / "stage", "测试")
            for platform, (target, suffix) in targets.items():
                stage = root / "stage" / platform
                manifest = json.loads((stage / "latest.json").read_text())
                name = "WAO-" + version + suffix
                self.assertEqual(manifest["version"], version)
                self.assertEqual(manifest["platforms"][target]["url"],
                                 f"https://wao.wayuwa.cn/api/desktop-updates/{platform}/{name}")
                self.assertEqual((stage / name).read_bytes(), target.encode())
            artifact.write_bytes(b"tampered")
            with self.assertRaises(subprocess.CalledProcessError):
                updates.prepare(root, raw, root / "bad", "测试")
            self.assertFalse((root / "bad").exists())
