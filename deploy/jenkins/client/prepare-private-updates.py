"""Stage both desktop manifests from a trusted, signed main build. Never handles private keys."""
import argparse
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import re
import shutil


def prepare(root, raw, output, notes):
    spec = importlib.util.spec_from_file_location("verification", Path(__file__).with_name("verify-signatures.py"))
    verification = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verification)
    verification.verify(root, raw)
    configs = root / "wao-client/src-tauri"
    versions = {json.loads((configs / f"tauri.{os}.conf.json").read_text())["version"]
                for os in ("macos", "windows")}
    if len(versions) != 1:
        raise ValueError("平台版本不一致")
    version = versions.pop()
    if not re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+(-[a-zA-Z0-9.-]+)?", version):
        raise ValueError("版本无效")
    output.mkdir(parents=True, exist_ok=False)
    for platform, target, suffix in (("mac", "darwin-aarch64", ".app.tar.gz"),
                                     ("windows", "windows-x86_64", "-setup.exe")):
        source, = raw.rglob("*" + suffix)
        if source.name != "WAO-" + version + suffix:
            raise ValueError("请在签名前按版本规范命名制品")
        directory = output / platform
        directory.mkdir()
        shutil.copyfile(source, directory / source.name)
        meta = {"version": version, "notes": notes, "pub_date": datetime.now(timezone.utc).isoformat(),
                "platforms": {target: {
                    "url": f"https://wao.wayuwa.cn/api/desktop-updates/{platform}/{source.name}",
                    "signature": Path(str(source) + ".sig").read_text().strip()}}}
        (directory / "latest.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("raw", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--notes", required=True)
    args = parser.parse_args()
    prepare(Path(__file__).resolve().parents[3], args.raw, args.output, args.notes)
