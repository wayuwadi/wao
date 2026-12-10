import base64
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import shutil
import subprocess
import zipfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "deploy/actions"))
import desktop_ui
import receive
import ui_channel


class DesktopUiTest(unittest.TestCase):
    def test_routing_and_promotion(self):
        pin = {"operation": "freeze", "commit": "a"*40, "sha256": "b"*64}
        for paths, expected in [
            (["wao-web/src/views/X.vue"], "ui"),
            (["wao-server/X.java"], "none"),
            (["wao-web/src/a.ts", "wao-server/X.java"], "ui"),
            (["wao-client/src-tauri/Cargo.lock"], "full"),
            (["wao-web/package.json"], "full"),
            ([desktop_ui.PIN], "freeze"),
        ]:
            self.assertEqual(desktop_ui.classify(paths, True, pin=pin), expected)
        self.assertEqual(desktop_ui.classify(["wao-web/src/a.ts"], False), "full")
        with self.assertRaises(ValueError):
            desktop_ui.classify([desktop_ui.PIN, "wao-web/src/x.ts"], True, pin={**pin, "operation": "rollback"})

    def test_frozen_output_replaces_earlier_resources(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            build, dist, archive = root/"source", root/"dist", root/"ui.zip"
            build.mkdir()
            dist.mkdir()
            (dist/"stale.js").write_text("old")
            meta = {"abi":"a"*64, "commit":"b"*40, "version":42}
            (build/"wao-ui.json").write_text(json.dumps(meta))
            (build/"index.html").write_text("accepted UI")
            desktop_ui.pack(build, archive)
            pin = {"sha256":receive.digest(archive), "commit":meta["commit"]}
            with patch.object(desktop_ui, "abi", return_value=meta["abi"]):
                desktop_ui.unpack(archive, dist, pin)
                self.assertFalse((dist/"stale.js").exists())
                self.assertEqual((dist/"index.html").read_text(), "accepted UI")
                with self.assertRaisesRegex(ValueError, "digest"):
                    desktop_ui.unpack(archive, dist, {**pin, "sha256": "0"*64})

    def test_publish_orders_rollbacks_and_preserves_pins(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = {"desktopReleaseDirectory":str(root/"released"), "desktopInbox":str(root/"inbox")}
            base = root/"runtime"
            base.mkdir()
            backend = "f"*40
            active = {"id":backend+"-"+"1"*17,"sha":backend}
            receive.atomic(base/"active.json",active)
            conf = base/"releases"/active["id"]/"wao-client/src-tauri/tauri.conf.json"
            conf.parent.mkdir(parents=True)
            receive.atomic(conf, {"plugins":{"updater":{"pubkey":"key"}}})
            channel = ui_channel.directory(cfg)
            def stage(seq, content):
                sha = f"{seq:040x}"
                raw = root/"inbox/ui"/sha
                raw.mkdir(parents=True)
                data = content.encode()
                digest = hashlib.sha256(data).hexdigest()
                (raw/"ui.zip").write_bytes(data)
                value = {"channel":ui_channel.CHANNEL,"sequence":seq,"commit":sha,"requires":backend,
                         "ui":{"abi":"f"*64,"version":1,"commit":"a"*40},"sha256":digest}
                receive.atomic(raw/"latest.json",{"payload":base64.b64encode(json.dumps(value).encode()).decode()})
                return sha, digest
            # Native signing tests verify actual signatures separately.
            with patch.object(ui_channel,"verify",side_effect=lambda cfg,e,key:ui_channel.payload(e)):
                for seq in range(1,24):
                    sha, digest = stage(seq,str(seq))
                    self.assertEqual(ui_channel.publish(base,cfg,sha,None),"published")
                    if seq == 1:
                        (channel/"pins").mkdir()
                        receive.atomic(channel/"pins"/(digest+".json"),{})
                        first = digest
                self.assertTrue((channel/(first+".zip")).exists())
                self.assertEqual(len(list(channel.glob("*.zip"))),21)
                self.assertEqual(ui_channel.publish(base,cfg,f"{4:040x}",None),"superseded")
                sha, digest = stage(24,"1")
                self.assertEqual(ui_channel.publish(base,cfg,sha,None),"published")
                self.assertEqual(ui_channel.publish(base,cfg,sha,None),"published")
                self.assertEqual(ui_channel.payload(receive.read(channel/"latest.json"))["sha256"], first)
                self.assertEqual(receive.read(channel/"latest.json"),receive.read(channel/"compatible"/("f"*64+".json")))

    @unittest.skipUnless((ROOT / "wao-client/node_modules/@tauri-apps/cli/tauri.js").exists(), "desktop dependencies required")
    def test_official_artifact_to_signed_channel_and_frozen_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            sha = "1"*40
            abi = "4"*64
            source = work/"dist"
            source.mkdir()
            meta = {"commit":sha, "abi":abi, "version":42}
            receive.atomic(source/"wao-ui.json", meta)
            (source/"index.html").write_text("<html>fixture</html>")
            desktop_ui.pack(source,work/"ui.zip")
            candidate = {"route":"ui","commit":sha,"sequence":42,"requires":sha}
            outer = work/"artifact.zip"
            with zipfile.ZipFile(outer,"w") as artifact:
                artifact.write(work/"ui.zip","ui.zip")
                artifact.writestr("candidate.json",json.dumps(candidate))
            cli = ROOT/"wao-client/node_modules/@tauri-apps/cli/tauri.js"
            subprocess.run(["node",str(cli),"signer","generate","--ci","--password","","--write-keys",str(work/"updater.key")],
                           check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            key = (work/"updater.key.pub").read_text().strip()
            client = {"plugins":{"updater":{"pubkey":key}}}
            def github(path):
                if path == "actions/runs/12":
                    return dict(path=".github/workflows/desktop-windows.yml",head_branch="main",head_sha=sha,
                                event="push",head_repository={"full_name":"wayuwadi/wao"},conclusion="success")
                if path == "actions/runs/12/artifacts":
                    return {"artifacts":[dict(name="WAO-desktop-ui", expired=False,digest="sha256:"+receive.digest(outer))]}
                if path.startswith("actions/workflows/"):
                    return {"workflow_runs":[dict(head_sha=sha,conclusion="success")]}
                if path.startswith("contents/"):
                    return {"content":base64.b64encode(json.dumps(client).encode()).decode()}
                if path == "commits/main":
                    return {"sha":sha}
                self.fail(path)
            base = work/"runtime"
            config = {"desktopReleaseDirectory":str(work/"released"),"desktopInbox":str(work/"inbox"),
                      "verificationNode":shutil.which("node"),"uiSigningCli":str(cli)}
            (work/"inbox").mkdir()
            release_id = sha+"-"+"1"*17
            pc = base/"releases"/release_id/"wao-client/src-tauri"
            pc.mkdir(parents=True)
            receive.atomic(pc/"tauri.conf.json",client)
            receive.atomic(base/"active.json", {"sha":sha, "id":release_id})
            ui_channel.sign(config,work,github,sha,"12",outer)
            self.assertEqual(ui_channel.publish(base,config,sha,github),"published")
            latest = receive.read(ui_channel.directory(config)/"latest.json")
            record = ui_channel.verify(config,latest,key)
            self.assertEqual(record["ui"],meta)
            with (work/"frozen.zip").open("wb") as target:
                ui_channel.export(config,record["sha256"],sha,target,key)
            self.assertEqual((work/"frozen.zip").read_bytes(),(work/"ui.zip").read_bytes())
            damaged = dict(latest,payload=base64.b64encode(json.dumps({**record,"sequence":44}).encode()).decode())
            with self.assertRaises(subprocess.CalledProcessError):
                ui_channel.verify(config,damaged,key)
