"""Collect a green main build on the private signing machine. Publish through the configured private receiver."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "wao-client/node_modules/@tauri-apps/cli/tauri.js"
REPO = "wayuwadi/wao"
PLATFORMS = {"mac": ("WAO-Mac-arm64-internal", ".app.tar.gz"),
             "windows": ("WAO-Windows-x64-internal", "-setup.exe")}
spec = importlib.util.spec_from_file_location("updates", Path(__file__).with_name("prepare-private-updates.py"))
updates = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updates)


def public_env():
    return {key: value for key, value in os.environ.items() if not key.startswith("TAURI_SIGNING_")}


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/actions/{path}"], env=public_env()))


def collect(raw, sha, version):
    runs = api(f"workflows/desktop-windows.yml/runs?branch=main&head_sha={sha}&status=success")["workflow_runs"]
    run = next((r for r in runs if r["event"] in ("push", "workflow_dispatch")
                and r["head_branch"] == "main" and r["head_sha"] == sha and r["conclusion"] == "success"
                and r["head_repository"]["full_name"] == REPO), None)
    if not run:
        raise ValueError("当前 main 尚无双端成功构建，请等待 PC desktop 或在 main 手动运行该工作流")
    artifacts = api(f'runs/{run["id"]}/artifacts')["artifacts"]
    for platform, (name, suffix) in PLATFORMS.items():
        artifact, = [a for a in artifacts if a["name"] == name and not a["expired"]]
        archive = raw / (platform + ".zip")
        with archive.open("xb") as output:
            subprocess.run(["gh", "api", f'repos/{REPO}/actions/artifacts/{artifact["id"]}/zip'],
                           stdout=output, check=True, env=public_env())
        if artifact["digest"] != "sha256:" + updates.digest(archive):
            raise ValueError("下载制品摘要不一致")
        with zipfile.ZipFile(archive) as bundle:
            entry, = bundle.infolist()
            expected = "WAO.app.tar.gz" if platform == "mac" else f"WAO Desktop_{version}_x64-setup.exe"
            if entry.filename != expected or not 0 < entry.file_size <= 512 * 1024 * 1024:
                raise ValueError("制品名称、版本或大小异常")
            with bundle.open(entry) as source, (raw / f"WAO-{version}{suffix}").open("xb") as target:
                shutil.copyfileobj(source, target)
        archive.unlink()


def sign(inbox, sha, version, notes):
    if not os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PATH") or os.environ.get("TAURI_SIGNING_PRIVATE_KEY"):
        raise ValueError("请在私有签名机设置原 Tauri 签名密钥路径 TAURI_SIGNING_PRIVATE_KEY_PATH")
    if not CLI.is_file() or not shutil.which("minisign"):
        raise ValueError("请先安装 wao-client 的 npm 依赖及 minisign")
    inbox.mkdir(parents=True, exist_ok=True)
    target = inbox / sha
    if target.exists():
        raise ValueError("该提交已有签名包，请勿重复提交")
    with tempfile.TemporaryDirectory(dir=inbox) as work:
        raw = Path(work) / "raw"
        raw.mkdir()
        collect(raw, sha, version)
        files = sorted(raw.iterdir())
        record = {"commit": sha, "version": version, "notes": notes,
                  "files": {p.name: updates.digest(p) for p in files}}
        receipt = raw / "release.json"
        receipt.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
        for path in [*files, receipt]:
            subprocess.run(["node", str(CLI), "signer", "sign", str(path)], check=True, stdout=subprocess.DEVNULL)
        updates.verify_pair(ROOT, raw, sha)
        raw.rename(target)
    print(f"双端签名包已就绪 {version} · {sha}，等待生产交付任务发布")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["sign", "publish"])
    parser.add_argument("--inbox", required=True, type=Path)
    parser.add_argument("--notes", default="")
    parser.add_argument("--release-dir", type=Path)
    args = parser.parse_args()
    os.chdir(ROOT)

    def git(*args):
        return subprocess.check_output(["git", *args], encoding="utf-8", env=public_env()).strip()

    sha = git("rev-parse", "HEAD")
    if git("remote", "get-url", "origin").removesuffix(".git") not in (
            f"https://github.com/{REPO}", f"git@github.com:{REPO}"):
        raise ValueError("请在 WAO 主仓库运行")
    if not re.fullmatch("[0-9a-f]{40}", sha) or git("rev-parse", "origin/main") != sha or git("status", "--porcelain", "--untracked-files=no"):
        raise ValueError("需要检出干净的最新 origin/main")
    inbox = args.inbox.resolve()
    if inbox.is_relative_to(ROOT) or (args.release_dir and args.release_dir.resolve().is_relative_to(ROOT)):
        raise ValueError("请将私有目录放在源码目录之外")
    if args.action == "sign":
        sign(inbox, sha, updates.version_of(ROOT), args.notes or git("log", "-1", "--format=%s"))
    else:
        if not args.release_dir or not os.environ.get("JENKINS_URL") or os.environ.get("CHANGE_ID"):
            raise ValueError("发布仅允许私有 Jenkins main 任务，并须指定 --release-dir")
        target = args.release_dir.resolve()
        if target.is_relative_to(inbox) or inbox.is_relative_to(target):
            raise ValueError("签名收件目录和发布目录必须独立")
        raw = inbox / sha
        manifest = target / "latest.json"
        if manifest.is_file() and json.loads(manifest.read_text(encoding="utf-8")).get("commit") == sha:
            print("双端已发布该提交")
        elif raw.is_dir():
            updates.publish(ROOT, raw, target, sha)
        else:
            print("该提交尚无签名包，更新清单保持不变")


if __name__ == "__main__":
    main()
