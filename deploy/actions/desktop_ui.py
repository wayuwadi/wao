"""Route desktop builds and package immutable Vite output. No production credentials."""
import argparse
import os
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

from receive import safe_member

PIN = "wao-client/ui-release.json"
BACKEND = ("wao-server/", "wao-gateway/", "deploy/ai-runner/")
SHA = r"[0-9a-f]{40}"
HASH = r"[0-9a-f]{64}"


def git(*args):
    return subprocess.check_output(["git", *args], text=True, encoding="utf-8").strip()


def abi():
    # Bumping the marketing version alone keeps the native interface compatible.
    items = []
    for row in git("ls-tree", "-r", "HEAD", "--", "wao-client/src-tauri", "wao-client/package-lock.json").splitlines():
        record, name = row.split("\t", 1)
        if name.endswith(("/tauri.macos.conf.json", "/tauri.windows.conf.json")):
            config = json.loads(git("show", "HEAD:" + name))
            config.pop("version", None)
            record = json.dumps(config, sort_keys=True)
        items.append([name, record])
    return hashlib.sha256(json.dumps(items, separators=(",", ":")).encode()).hexdigest()


def classify(paths, enabled, manual=False, pin=None):
    if PIN in paths:
        if not pin or pin.get("operation") not in {"freeze", "rollback"} or not (
            re.fullmatch(SHA, pin.get("commit", "")) and re.fullmatch(HASH, pin.get("sha256", ""))
        ):
            raise ValueError("Expected an accepted UI commit and digest")
        if pin["operation"] == "freeze":
            return "freeze"
        if set(paths) != {PIN}:
            raise ValueError("Rollback must be an isolated channel change")
        return "rollback"
    if manual or not enabled:
        return "full"
    ui = False
    for path in paths:
        if path.startswith(("docs/", "tests/", "wao-cli/", *BACKEND)) or path in {"pom.xml", "README.md", "AGENTS.md"}:
            continue
        if path.startswith(("wao-web/src/", "wao-web/public/", "wao-client/src/", "wao-game/src/")):
            ui = True
        else:
            return "full"
    return "ui" if ui else "none"


def pack(dist, destination):
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for file in sorted(dist.rglob("*")):
            if file.is_symlink():
                raise ValueError("Unexpected linked resource")
            if file.is_file():
                info = zipfile.ZipInfo(file.relative_to(dist).as_posix(), (1980, 1, 1, 0, 0, 0))
                archive.writestr(info, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)


def unpack(archive, dist, pin):
    with archive.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if digest != pin["sha256"]:
        raise ValueError("Frozen resource digest mismatch")
    with zipfile.ZipFile(archive) as bundle:
        meta = json.loads(bundle.read("wao-ui.json"))
        if meta["commit"] != pin["commit"] or meta["abi"] != abi():
            raise ValueError("Pinned UI does not match the selected commit or shell ABI")
        seen = set()
        for entry in bundle.infolist():
            name = entry.filename
            if (name.casefold() in seen or not safe_member("web/" + name)
                    or (entry.external_attr >> 16) & 0o170000 == 0o120000):
                raise ValueError("Unexpected UI resource path")
            seen.add(name.casefold())
        if not {"index.html", "wao-ui.json"} <= seen:
            raise ValueError("Incomplete UI archive")
        with tempfile.TemporaryDirectory(dir=dist.parent) as folder:
            incoming = Path(folder) / "dist"
            bundle.extractall(incoming)
            if dist.exists():
                dist.rename(Path(folder) / "previous")
            try:
                incoming.rename(dist)
            except OSError:
                previous = Path(folder) / "previous"
                if previous.exists():
                    previous.rename(dist)
                raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["route", "pack", "unpack", "metadata", "candidate"])
    parser.add_argument("--base")
    parser.add_argument("--enabled", default="false")
    parser.add_argument("--manual", action="store_true")
    parser.add_argument("--archive", type=Path, default=Path("ui.zip"))
    args = parser.parse_args()
    dist = Path("wao-client/dist")
    if args.operation == "candidate":
        commit = git("rev-parse", "HEAD")
        route = os.environ["UI_ROUTE"]
        record = {"commit": commit, "route": route, "sequence": int(git("rev-list", "--first-parent", "--count", "HEAD")),
                  "requires": git("log", "-1", "--format=%H", "--", "pom.xml", *BACKEND)}
        if route == "rollback":
            record["pin"] = json.loads(Path(PIN).read_text())
        else:
            pack(dist, args.archive)
        Path("candidate.json").write_text(json.dumps(record), encoding="utf-8")
    elif args.operation == "metadata":
        print(json.dumps({"commit": git("rev-parse", "HEAD"), "abi": abi(),
                          "version": int(git("rev-list", "--first-parent", "--count", "HEAD"))}))
    elif args.operation == "route":
        # Use raw NUL-separated Git paths. Rename detection off includes both sides.
        paths = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", args.base, "HEAD"]).decode().split("\0")[:-1]
        pin = json.loads(Path(PIN).read_text()) if PIN in paths and Path(PIN).is_file() else None
        print(classify(paths, args.enabled == "true", args.manual, pin))
    elif args.operation == "pack":
        pack(dist, args.archive)
    else:
        unpack(args.archive, dist, json.loads(Path(PIN).read_text()))
