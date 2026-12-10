"""Run as a separate private Windows scheduled task. No credentials on build runners."""
import base64
from contextlib import ExitStack
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import receive

REPO = "wayuwadi/wao"
NAMES = {"mac": "WAO-Mac-arm64-internal", "windows": "WAO-Windows-x64-internal"}
LIMIT = 512 * 1024 * 1024


def github(path):
    request = urllib.request.Request("https://api.github.com/repos/" + REPO + "/" + path,
                                     headers={"User-Agent": "WAO-private-desktop-publisher"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def trusted_run(sha, run):
    info = github("actions/runs/" + run)
    if not (str(info["id"]) == run and info["head_sha"] == sha and info["head_branch"] == "main"
            and info["head_repository"]["full_name"] == REPO and info["event"] in ("push", "workflow_dispatch")
            and info["path"] == ".github/workflows/desktop-windows.yml" and info["conclusion"] == "success"):
        raise ValueError("Expected a successful official main desktop build")
    artifacts = github(f"actions/runs/{run}/artifacts")["artifacts"]
    expected = {}
    for platform, name in NAMES.items():
        entry, = [a for a in artifacts if a["name"] == name and not a["expired"]]
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", entry["digest"]) or not 0 < entry["size_in_bytes"] <= LIMIT:
            raise ValueError("Invalid GitHub artifact metadata")
        expected[platform] = entry
    return expected


def extract_pair(queue, work, raw, expected, base_version, stable=None):
    version = None
    for platform in ("windows", "mac"):
        # Verify the private snapshot, then extract from that exact copy.
        copy = work / (platform + ".zip")
        with (queue / copy.name).open("rb") as source, copy.open("xb") as target:
            length = expected[platform]["size_in_bytes"]
            while length:
                chunk = source.read(min(length, 1024 * 1024))
                if not chunk:
                    raise ValueError("Truncated artifact")
                target.write(chunk)
                length -= len(chunk)
            if source.read(1):
                raise ValueError("Unexpected artifact size")
        if "sha256:" + receive.digest(copy) != expected[platform]["digest"]:
            raise ValueError("GitHub artifact digest mismatch")
        with zipfile.ZipFile(copy) as archive:
            item, = archive.infolist()
            if not 0 < item.file_size <= LIMIT:
                raise ValueError("Unexpected extracted size")
            if platform == "windows":
                version_pattern = re.escape(base_version) + r"-alpha\.[1-9][0-9]*"
                if stable:
                    version_pattern += "|" + re.escape(stable)
                match = re.fullmatch(r"WAO Desktop_(" + version_pattern + r")_x64-setup\.exe", item.filename)
                if not match:
                    raise ValueError("Unexpected Windows build version")
                version = match[1]
                name = f"WAO-{version}-setup.exe"
            else:
                if item.filename != "WAO.app.tar.gz":
                    raise ValueError("Unexpected Mac artifact")
                name = f"WAO-{version}.app.tar.gz"
            with archive.open(item) as source, (raw / name).open("xb") as target:
                shutil.copyfileobj(source, target)
    return version


def sign_pending(config, private):
    queue = Path(config["desktopQueue"])
    inbox = Path(config["desktopInbox"])
    pending = [p for p in queue.iterdir() if re.fullmatch(receive.SHA, p.name) and not (inbox / p.name).exists()]
    if not pending:
        return
    sha = github("commits/main")["sha"]
    if not re.fullmatch(receive.SHA, sha):
        raise ValueError("Invalid main commit")
    parent = queue / sha
    if parent not in pending:
        return
    candidates = sorted((p for p in parent.iterdir() if re.fullmatch(r"[1-9][0-9]{0,19}", p.name)
                         and all((p / (k + ".zip")).is_file() for k in NAMES)), key=lambda p: int(p.name))
    if not candidates:
        return
    source = candidates[-1]
    expected = trusted_run(sha, source.name)
    def tracked_json(name):
        entry = github(f"contents/wao-client/src-tauri/{name}?ref={sha}")
        return json.loads(base64.b64decode(entry["content"]))
    key = private / "updater.key"
    public = tracked_json("tauri.conf.json")["plugins"]["updater"]["pubkey"]
    if base64.b64decode(public, validate=True) != base64.b64decode(
            (private / "updater.key.pub").read_text().strip(), validate=True):
        raise ValueError("Signer does not match the client trust root in this main commit")
    configured = tracked_json("tauri.windows.conf.json")["version"]
    stable = configured if "-" not in configured else None
    base_version = configured.split("-")[0]
    if stable:
        major, minor, patch = stable.split(".")
        base_version = f"{major}.{minor}.{int(patch) + 1}"
    with ExitStack() as cleanup:
        work = Path(cleanup.enter_context(tempfile.TemporaryDirectory(dir=inbox)))
        # Windows protects TemporaryDirectory with an owner-only ACL. Build the signed
        # handoff under its actual parent so it inherits the receiver's read access.
        raw = inbox / (".signing-" + work.name)
        raw.mkdir()
        cleanup.callback(shutil.rmtree, raw, ignore_errors=True)
        version = extract_pair(source, work, raw, expected, base_version, stable)
        notes = github("commits/" + sha)["commit"]["message"].splitlines()[0][:512]
        files = sorted(raw.iterdir())
        record = raw / "release.json"
        receive.atomic(record, {"commit": sha, "version": version, "notes": notes,
                                "files": {p.name: receive.digest(p) for p in files}})
        cli = private / "node_modules/@tauri-apps/cli/tauri.js"
        for path in [*files, record]:
            subprocess.run([config["verificationNode"], str(cli), "signer", "sign", "--private-key-path",
                            str(key), "--password", "", str(path)], check=True, stdout=subprocess.DEVNULL)
        # The separate receiver verifies the signed receipt and both packages against the active release.
        raw.rename(inbox / sha)


if __name__ == "__main__":
    directory = Path(__file__).resolve().parent
    config = receive.read(directory / "delivery.private.json")
    try:
        sign_pending(config, directory)
    finally:
        if (Path(config["desktopQueue"]) / "ui").is_dir():
            import ui_channel
            ui_channel.sign_pending(config, directory, github)
