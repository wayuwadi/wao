import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ACTIONS = Path(__file__).resolve().parents[2] / "deploy/actions"
sys.path.insert(0, str(ACTIONS))
import receive
import package


class ActionsDelivery(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.base = self.root / "runtime"
        self.old_sha, self.sha = "a" * 40, "b" * 40
        self.old_id = self.old_sha + "-20261209120000000"
        self.old = self.base / "releases" / self.old_id
        self.old.mkdir(parents=True)
        (self.base / "queue").mkdir()
        legacy = self.root / receive.V33
        legacy.write_bytes(b"test migration")
        receive.atomic(self.base / "production-build.private.json", {
            "legacyMigrationsDirectory": str(self.root), "legacyMigrationSha256": receive.digest(legacy)})
        self.source = self.root / "source"
        for p in receive.REQUIRED | receive.PC_CONFIG:
            path = self.source / p.replace("web/", "wao-web/dist/").replace("games/", "wao-game/dist/")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("{}", encoding="utf8")
        for svc in ("server", "gateway"):
            target = self.source / f"wao-{svc}/target/wao-{svc}-0.1.0-SNAPSHOT.jar"
            target.parent.mkdir(parents=True)
            with zipfile.ZipFile(target, "w") as jar:
                jar.writestr("BOOT-INF/classes/db/migration/" + receive.V33, legacy.read_bytes())
            (self.old / f"{svc}.jar").write_bytes(target.read_bytes())
        receive.atomic(self.base / "active.json", dict(
            sha=self.old_sha, id=self.old_id, serverHash=receive.digest(self.old / "server.jar"),
            gatewayHash=receive.digest(self.old / "gateway.jar")))

    def stage(self, changed=False, tamper=False, baseline=None):
        output = self.root / "release.zip"
        package.package(self.source, output, changed, baseline)
        if tamper:
            with zipfile.ZipFile(output, "a") as jar:
                jar.writestr("web/../other", "x")
        binary = output.read_bytes()
        return receive.stage(self.base, self.sha, self.old_sha, "1", changed,
                             hashlib.sha256(binary).hexdigest(), io.BytesIO(binary))

    def test_static_stage_reuses_verified_jars_and_does_not_queue(self):
        release = self.stage()
        meta = receive.read(self.base / "staged.json")
        self.assertEqual((meta["id"], meta["backendSha"], meta["backendChanged"]),
                         (release, self.old_sha, False))
        self.assertFalse((self.base / "queue/request.json").exists())
        self.assertEqual(receive.read(self.base / "active.json")["id"], self.old_id)

    def test_publish_waits_for_matching_active_and_receipt(self):
        release = self.stage(changed=True)

        def acknowledge(_):
            request = receive.read(self.base / "queue/request.json")
            self.assertEqual((request["id"], request["backendSha"]), (release, self.sha))
            receive.atomic(self.base / "active.json", request)
            receive.atomic(self.base / "queue/result.json", {"id": release, "status": "SUCCESS"})

        with patch.object(receive.time, "sleep", side_effect=acknowledge):
            receive.promote(self.base, release)
            receive.promote(self.base, release)
        self.assertFalse((self.base / "actions-pending.json").exists())

    def test_reuse_requires_matching_commit_base_and_immutable_manifest(self):
        release = self.stage()
        self.assertEqual(receive.staged_release(self.base, self.sha), release)
        self.assertEqual(receive.staged_release(self.base, self.old_sha), "none")
        receipt = self.base / "queue/result.json"
        receive.atomic(receipt, {"id": release, "status": "FAILED"})
        self.assertEqual(receive.staged_release(self.base, self.sha), "none")
        receipt.unlink()
        staged = receive.read(self.base / "staged.json")
        receive.atomic(self.base / "staged.json", {**staged, "previousId": "superseded"})
        self.assertEqual(receive.staged_release(self.base, self.sha), "none")
        receive.atomic(self.base / "staged.json", {**staged, "serverHash": "unexpected"})
        with self.assertRaisesRegex(ValueError, "immutable manifest"):
            receive.staged_release(self.base, self.sha)

    def test_static_delta_rebuilds_complete_release_and_rejects_corrupt_baseline(self):
        name = "web/index.html"
        prior = self.old / name
        prior.parent.mkdir()
        prior.write_bytes((self.source / "wao-web/dist/index.html").read_bytes())
        hashes = {name: receive.digest(prior).upper()}
        active = receive.read(self.base / "active.json")
        receive.atomic(self.base / "active.json", {**active, "files": hashes})
        release = self.stage(baseline=hashes)
        archive = self.root / "release.zip"
        with zipfile.ZipFile(archive) as z:
            self.assertNotIn(name, z.namelist())
            self.assertEqual(json.loads(z.read(receive.REUSE_INDEX))[name], hashes[name].lower())
        self.assertEqual((self.base / "releases" / release / name).read_bytes(), prior.read_bytes())
        archive.unlink()
        prior.write_bytes(b"modified")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.stage(baseline=hashes)
        self.assertEqual(receive.read(self.base / "staged.json")["id"], release)

    def test_upload_leaves_lock_free_and_rechecks_base_at_completion(self):
        base = self.base

        class ChangingStream(io.BytesIO):
            def read(self, size):
                with receive.release_lock(base):
                    receive.atomic(base / "active.json", {"sha": "c" * 40})
                return super().read(size)

        data = b"in flight"
        with self.assertRaisesRegex(ValueError, "Active release changed"):
            receive.stage(base, self.sha, self.old_sha, "1", False, hashlib.sha256(data).hexdigest(),
                          ChangingStream(data))
        self.assertFalse((base / "staged.json").exists())

    def test_retry_after_interrupted_handoff_delivers_the_same_request(self):
        release = self.stage()
        request = self.base / "queue/request.json"
        manifest = receive.read(self.base / "staged.json")
        receive.atomic(self.base / "actions-prepared.json", manifest)
        receive.atomic(self.base / "actions-pending.json", {"id": release})

        def acknowledge(_):
            self.assertEqual(receive.read(request)["id"], release)
            receive.atomic(self.base / "active.json", manifest)
            receive.atomic(self.base / "queue/result.json", {"id": release, "status": "SUCCESS"})

        with patch.object(receive.time, "sleep", side_effect=acknowledge):
            receive.promote(self.base, release)
        self.assertFalse((self.base / "actions-prepared.json").exists())

    def test_outstanding_request_blocks_overwrite(self):
        release = self.stage()
        receive.atomic(self.base / "queue/request.json", {"id": "previous"})
        with self.assertRaisesRegex(ValueError, "confirmation"):
            receive.promote(self.base, release)
        self.assertEqual(receive.read(self.base / "queue/request.json")["id"], "previous")

    def test_refuses_modified_legacy(self):
        (self.root / receive.V33).write_bytes(b"unexpected")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.stage(changed=True)
        self.assertFalse((self.base / "staged.json").exists())

    def test_refuses_unsafe_archive(self):
        with self.assertRaisesRegex(ValueError, "member"):
            self.stage(tamper=True)
        self.assertFalse((self.base / "staged.json").exists())
