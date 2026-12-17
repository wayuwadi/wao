import json
import plistlib
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from zipfile import ZipFile

from iphone_ota import BUNDLE, profile_info, signing_rights, stage, unpack, verify


class OTATests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.app = self.home / "WAO.app"
        self.app.mkdir()
        (self.app / "WAO").write_bytes(b"fixture")
        (self.app / "Info.plist").write_bytes(plistlib.dumps(dict(
            CFBundleShortVersionString="1.0.0", CFBundleVersion="7", CFBundleIdentifier=BUNDLE,
            CFBundleExecutable="WAO", CFBundleSupportedPlatforms=["iPhoneOS"])))
        self.profile = dict(Platform=["iOS"], ProvisionedDevices=["one", "two", "three"],
                            ExpirationDate=datetime(2099, 1, 1), TeamIdentifier=["TEAM"],
                            ApplicationIdentifierPrefix=["PREFIX"],
                            Entitlements={"application-identifier": "PREFIX.cn.wayuwa.*"})

    def test_device_count_and_identity(self):
        self.assertEqual(profile_info(self.profile, BUNDLE)[3], 3)
        self.profile["ProvisionedDevices"] = ["one"]
        self.assertEqual(profile_info(self.profile, BUNDLE)[3], 1)
        with self.assertRaises(ValueError):
            profile_info(self.profile, "cn.other.app")

    def test_push_rights_follow_profile(self):
        team, app_id, _, _ = profile_info(self.profile, BUNDLE)
        self.assertNotIn("aps-environment", signing_rights(self.profile, team, app_id))
        for value in ("development", "production"):
            self.profile["Entitlements"]["aps-environment"] = value
            self.assertEqual(signing_rights(self.profile, team, app_id)["aps-environment"], value)
        self.profile["Entitlements"]["aps-environment"] = "unknown"
        with self.assertRaises(ValueError):
            signing_rights(self.profile, team, app_id)

    def test_reject_invalid_profiles(self):
        for override in [dict(ExpirationDate=datetime(2000, 1, 1)), dict(ProvisionedDevices=[]),
                         dict(Platform=["tvOS"]), dict(ProvisionsAllDevices=True)]:
            with self.assertRaises(ValueError):
                profile_info({**self.profile, **override}, BUNDLE)

    def test_unsigned_or_wrong_app(self):
        for bundle in [BUNDLE, "org.test.another"]:
            with self.assertRaises(ValueError):
                verify(self.app, self.home, bundle)

    def test_unsafe_archive(self):
        path = self.home / "invalid.ipa"
        with ZipFile(path, "w") as archive:
            archive.writestr("Payload/WAO.app/../../outside", "bad")
        with self.assertRaises(ValueError):
            unpack(path, self.home)

    def release(self, build="7", team="TEAM", base="https://test.example/ios"):
        item = dict(version="1.0.0", build=build, notes="<unsafe>", bundle=BUNDLE, expires=4070908800)
        return stage(self.home, base, item, team, "PREFIX." + BUNDLE, self.app, self.app / "WAO")

    def test_embedded_framework_executable(self):
        binary = Path("Frameworks/Example.framework/Example")
        (self.app / binary).parent.mkdir(parents=True)
        (self.app / binary).write_bytes(b"test")
        root, _ = self.release()
        app = unpack(root / "7/WAO.ipa", self.home)
        self.assertEqual((app / binary).stat().st_mode & 0o777, 0o755)

    def test_release_layout(self):
        root, address = self.release()
        self.assertRegex(address, r"^https://test\.example/ios/[a-f0-9]{32}$")
        record = json.loads((root / "latest.json").read_text())
        package = root / "7/WAO.ipa"
        self.assertEqual(record["size"], package.stat().st_size)
        self.assertNotIn("<unsafe>", (root / "7/index.html").read_text())
        self.assertIn(address + "/7/manifest.plist", (root / "7/index.html").read_text())
        manifest = plistlib.loads((root / "7/manifest.plist").read_bytes())["items"][0]
        self.assertEqual(manifest["assets"][0]["url"], address + "/7/WAO.ipa")
        self.assertEqual(manifest["metadata"]["bundle-identifier"], BUNDLE)
        self.assertEqual(manifest["metadata"]["bundle-version"], "7")
        self.assertEqual((unpack(package, self.home) / "WAO").read_bytes(), b"fixture")
        self.assertEqual(self.release(build="8")[1], address)
        self.assertNotEqual(self.release(team="OTHER")[1], address)
        for n in ("7", "8"):
            with self.assertRaises(ValueError):
                self.release(build=n)
        self.assertEqual(json.loads((root / "latest.json").read_text())["build"], "8")

    def test_reject_invalid_base(self):
        for base in ("http://test.example", "https://test.example/../", "https://user@test.example"):
            with self.assertRaises(ValueError):
                self.release(base=base)


if __name__ == "__main__":
    unittest.main()
