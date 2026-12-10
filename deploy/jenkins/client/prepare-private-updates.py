"""Stage both desktop manifests from a trusted, signed main build. Never handles private keys."""
import argparse
import hashlib
import os
import tempfile
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import re
import shutil


def verify(root, raw, extra=(), node=None):
    spec = importlib.util.spec_from_file_location("verification", Path(__file__).with_name("verify-signatures.py"))
    verification = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verification)
    verification.verify(root, raw, extra, node=node)


def version_of(root):
    configs = root / "wao-client/src-tauri"
    versions = {json.loads((configs / f"tauri.{os}.conf.json").read_text(encoding="utf-8"))["version"]
                for os in ("macos", "windows")}
    if len(versions) != 1:
        raise ValueError("平台版本不一致")
    version = versions.pop()
    rank(version)
    return version


def rank(version):
    number = "(0|[1-9][0-9]*)"
    match = re.fullmatch(f"{number}[.]{number}[.]{number}(?:-alpha[.]{number})?", version)
    if not match:
        raise ValueError("版本无效")
    return tuple(int(n) if n else float("inf") for n in match.groups())


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def payloads(version):
    return [f"WAO-{version}.app.tar.gz", f"WAO-{version}-setup.exe"]


def verify_pair(root, raw, sha, node=None, build_version=None):
    receipt = raw / "release.json"
    verify(root, raw, [receipt], node=node)
    record = json.loads(receipt.read_text(encoding="utf-8"))
    version = build_version or version_of(root)
    if record["commit"] != sha or record["version"] != version:
        raise ValueError("签名记录与 main 不匹配")
    if record["files"] != {name: digest(raw / name) for name in payloads(version)}:
        raise ValueError("制品与签名记录不匹配")
    if not isinstance(record["notes"], str) or len(record["notes"]) > 4096:
        raise ValueError("更新说明无效")
    return record


def prepare(root, raw, output, notes):
    verify(root, raw)
    stage(raw, output, version_of(root), notes)


def stage(raw, output, version, notes, commit=None):
    combined = {"version": version, "notes": notes, "pub_date": datetime.now(timezone.utc).isoformat(),
                "platforms": {}}
    if commit:
        combined["commit"] = commit
    output.mkdir(parents=True, exist_ok=False)
    for platform, target, suffix in (("mac", "darwin-aarch64", ".app.tar.gz"),
                                     ("windows", "windows-x86_64", "-setup.exe")):
        source, = raw.rglob("*" + suffix)
        if source.name != "WAO-" + version + suffix:
            raise ValueError("请在签名前按版本规范命名制品")
        directory = output / platform
        directory.mkdir()
        shutil.copyfile(source, directory / source.name)
        meta = {**combined, "platforms": {target: {
                    "url": f"https://wao.wayuwa.cn/api/desktop-updates/{platform}/{source.name}",
                    "signature": Path(str(source) + ".sig").read_text(encoding="utf-8").strip()}}}
        combined["platforms"].update(meta["platforms"])
        (directory / "latest.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")

    (output / "latest.json").write_text(json.dumps(combined, ensure_ascii=False), encoding="utf-8")
    return combined


def publish(root, raw, destination, sha, *, node=None, automatic=False):
    version = version_of(root)
    if automatic:
        candidate = json.loads((raw / "release.json").read_text(encoding="utf-8"))["version"]
        base = version.split("-")[0]
        if "-" not in version:
            major, minor, patch = base.split(".")
            base = f"{major}.{minor}.{int(patch) + 1}"
        if not (candidate == version and "-" not in version) and not re.fullmatch(re.escape(base) + r"-alpha\.[1-9][0-9]{0,8}", candidate):
            raise ValueError("Invalid automatic build version")
        version = candidate
    destination.mkdir(parents=True, exist_ok=True)
    manifest = destination / "latest.json"
    lock = destination / ".publishing"
    lock.mkdir()
    try:
        with tempfile.TemporaryDirectory(dir=destination) as work:
            snapshot = Path(work) / "raw"
            snapshot.mkdir()
            names = [*payloads(version), "release.json"]
            expected = set(names + [name + ".sig" for name in names])
            if raw.is_symlink() or {p.name for p in raw.iterdir()} != expected:
                raise ValueError("签名包内容不完整或包含额外文件")
            for name in expected:
                source = raw / name
                if source.is_symlink() or not source.is_file() or not source.stat().st_size:
                    raise ValueError("签名包文件异常")
                shutil.copyfile(source, snapshot / name)
            record = verify_pair(root, snapshot, sha, node=node, build_version=version)
            out = Path(work) / "stage"
            new = stage(snapshot, out, version, record["notes"], sha)
            previous = [manifest] if manifest.exists() else [
                destination / platform / "latest.json" for platform in ("mac", "windows")]
            unchanged = False
            for path in previous:
                if not path.exists():
                    continue
                old = json.loads(path.read_text(encoding="utf-8"))
                if rank(old["version"]) >= rank(version):
                    if path != manifest or any(old.get(k) != new[k] for k in ("version", "platforms", "notes", "commit")):
                        raise ValueError("禁止降级或覆盖已发布版本")
                    unchanged = True
                elif path == manifest:
                    history = destination / "history"
                    history.mkdir(exist_ok=True)
                    backup = history / (old["version"] + ".json")
                    if not backup.exists():
                        shutil.copyfile(manifest, backup)
            for platform, name in zip(("mac", "windows"), payloads(version)):
                target = destination / platform / name
                target.parent.mkdir(exist_ok=True)
                if target.parent.is_symlink() or target.is_symlink():
                    raise ValueError("发布路径异常")
                if target.exists():
                    if digest(target) != record["files"][name]:
                        raise ValueError("同版本文件冲突")
                else:
                    os.replace(out / platform / name, target)
            if not unchanged:
                os.replace(out / "latest.json", manifest)
                print("双端更新已发布", version, sha)
    finally:
        lock.rmdir()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("raw", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--notes", required=True)
    args = parser.parse_args()
    prepare(Path(__file__).resolve().parents[3], args.raw, args.output, args.notes)
