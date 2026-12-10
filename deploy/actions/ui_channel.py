"""Signed desktop UI handoff between the isolated Windows2 signer and receiver."""
import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import zipfile

import receive

CHANNEL = "wao-ui/dev"
HASH = r"[a-f0-9]{64}"
LIMIT = 128 * 1024 * 1024


def directory(config):
    return Path(config["desktopReleaseDirectory"]) / "ui/dev"


def payload(envelope):
    value = json.loads(base64.b64decode(envelope["payload"], validate=True))
    if (value["channel"] != CHANNEL or not re.fullmatch(HASH, value["sha256"])
            or not re.fullmatch(receive.SHA, value["commit"])
            or not re.fullmatch(receive.SHA, value["ui"]["commit"])
            or not re.fullmatch(HASH, value["ui"]["abi"])
            or not 0 < value["ui"]["version"] <= value["sequence"]):
        raise ValueError("Invalid desktop UI manifest")
    return value


def verifier():
    installed = Path(__file__).with_name("verify-tauri-signature.mjs")
    return installed if installed.is_file() else Path(__file__).parents[1] / "jenkins/client/verify-tauri-signature.mjs"


def verify(config, envelope, key):
    record = payload(envelope)
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        for name, data in (("public", key), ("record", envelope["payload"]), ("sig", envelope["signature"])):
            (temp / name).write_bytes(base64.b64decode(data, validate=True))
        subprocess.run([config["verificationNode"], str(verifier()),
                        str(temp / "public"), str(temp / "record"), str(temp / "sig")], check=True, capture_output=True)
    return record


def ancestor(github, older, newer):
    return older == newer or github(f"compare/{older}...{newer}")["status"] == "ahead"


def sign(config, private, github, sha, run, artifact):
    started = time.monotonic()
    dst = Path(config["desktopInbox"]) / "ui" / sha
    if dst.is_dir():
        return
    info = github("actions/runs/" + run)
    if (info["path"] != ".github/workflows/desktop-windows.yml" or info["head_branch"] != "main"
            or info["head_sha"] != sha or info["event"] not in {"push", "workflow_dispatch"}
            or info["head_repository"]["full_name"] != "wayuwadi/wao" or info["conclusion"] != "success"
            or not ancestor(github, sha, github("commits/main")["sha"])):
        raise ValueError("UI artifact requires a verified main build")
    checks = github(f"actions/workflows/source-check.yml/runs?event=push&branch=main&head_sha={sha}")["workflow_runs"]
    if not any(c["conclusion"] == "success" and c["head_sha"] == sha for c in checks):
        return
    entry, = [e for e in github(f"actions/runs/{run}/artifacts")["artifacts"]
              if e["name"] == "WAO-desktop-ui" and not e["expired"]]
    dst.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dst.parent) as folder:
        work = Path(folder)
        snapshot = work / "snapshot.zip"
        if artifact.stat().st_size > LIMIT:
            raise ValueError("UI artifact too large")
        shutil.copyfile(artifact, snapshot)
        if "sha256:" + receive.digest(snapshot) != entry["digest"]:
            raise ValueError("Build artifact digest mismatch")
        # Create outside the private temp dir to inherit receiver read permission.
        raw = dst.parent / (".handoff-" + work.name)
        raw.mkdir()
        try:
            with zipfile.ZipFile(snapshot) as outer:
                request = json.loads(outer.read("candidate.json"))
                if request["commit"] != sha:
                    raise ValueError("Invalid source commit")
                if request["route"] == "rollback":
                    digest = request["pin"]["sha256"]
                    if not re.fullmatch(HASH, digest):
                        raise ValueError("Invalid rollback digest")
                    source = directory(config) / (digest + ".zip")
                    shutil.copyfile(source, raw / "ui.zip")
                else:
                    item = outer.getinfo("ui.zip")
                    if item.file_size > LIMIT:
                        raise ValueError("UI archive too large")
                    with outer.open(item) as source, (raw / "ui.zip").open("xb") as target:
                        shutil.copyfileobj(source, target)
            digest = receive.digest(raw / "ui.zip")
            with zipfile.ZipFile(raw / "ui.zip") as archive:
                ui = json.loads(archive.read("wao-ui.json"))
            if request["route"] == "rollback":
                if ui["commit"] != request["pin"]["commit"] or digest != request["pin"]["sha256"]:
                    raise ValueError("Rollback resource mismatch")
            elif ui["commit"] != sha or ui["version"] != request["sequence"]:
                raise ValueError("UI archive must match its build")
            record = {"channel": CHANNEL, "sequence": request["sequence"], "commit": sha, "ui": ui,
                      "sha256": digest, "requires": request["requires"]}
            meta = raw / "record"
            meta.write_bytes(json.dumps(record, separators=(",", ":")).encode())
            public = json.loads(base64.b64decode(github(f"contents/wao-client/src-tauri/tauri.conf.json?ref={sha}")["content"]))["plugins"]["updater"]["pubkey"]
            if public != (private / "updater.key.pub").read_text().strip():
                raise ValueError("Signer does not match main")
            subprocess.run([config["verificationNode"], str(config.get("uiSigningCli", private / "node_modules/@tauri-apps/cli/tauri.js")),
                            "signer", "sign", "--private-key-path", str(private / "updater.key"),
                            "--password", "", str(meta)], check=True, stdout=subprocess.DEVNULL)
            receive.atomic(raw / "latest.json", {"payload": base64.b64encode(meta.read_bytes()).decode(),
                           "signature": (raw / "record.sig").read_text().strip()})
            receive.atomic(raw / "timing.json", {"signSeconds": round(time.monotonic() - started, 2)})
            raw.rename(dst)
        finally:
            if raw.exists():
                shutil.rmtree(raw)


def sign_pending(config, private, github):
    queue = Path(config["desktopQueue"]) / "ui"
    if queue.is_dir():
        for candidate in sorted(queue.glob("*/*/ui.zip"), key=lambda f: f.stat().st_mtime, reverse=True):
            sha, run = candidate.parents[1].name, candidate.parent.name
            if re.fullmatch(receive.SHA, sha) and re.fullmatch(r"[1-9][0-9]{0,19}", run):
                sign(config, private, github, sha, run, candidate)


def publish(base, config, sha, github):
    raw = Path(config["desktopInbox"]) / "ui" / sha
    if not (raw / "latest.json").is_file():
        return "pending"
    active = receive.read(base / "active.json")
    if not re.fullmatch(receive.IDENTIFIER, active["id"]):
        raise ValueError("Invalid active release")
    key = receive.read(base / "releases" / active["id"] / "wao-client/src-tauri/tauri.conf.json")["plugins"]["updater"]["pubkey"]
    envelope = receive.read(raw / "latest.json")
    record = verify(config, envelope, key)
    if record["commit"] != sha or not re.fullmatch(receive.SHA, record["requires"]):
        raise ValueError("Signed release does not match the requested commit")
    root = directory(config)
    root.mkdir(parents=True, exist_ok=True)
    latest = root / "latest.json"
    compatible = root / "compatible"
    compatible.mkdir(exist_ok=True)
    selected = compatible / (record["ui"]["abi"] + ".json")
    if latest.is_file():
        current = verify(config, receive.read(latest), key)
        if current["sequence"] >= record["sequence"]:
            if current["sequence"] == record["sequence"] and current != record:
                raise ValueError("UI release sequence collision")
            return "published" if current == record else "superseded"
    if not ancestor(github, record["requires"], active["sha"]):
        return "waiting-backend"
    digest = record["sha256"]
    target = root / (digest + ".zip")
    if not target.is_file():
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as handle:
            tmp = Path(handle.name)
        try:
            shutil.copyfile(raw / "ui.zip", tmp)
            if receive.digest(tmp) != digest:
                raise ValueError("UI handoff digest mismatch")
            os.replace(tmp, target)
        finally:
            tmp.unlink(missing_ok=True)
    elif receive.digest(target) != digest:
        raise ValueError("Damaged published archive")
    history = root / "history"
    history.mkdir(exist_ok=True)
    receive.atomic(history / f'{record["sequence"]}.json', envelope)
    receive.atomic(selected, envelope)
    receive.atomic(latest, envelope)
    prune(root)
    return "published"


def prune(root):
    history = sorted((root / "history").glob("[0-9]*.json"), key=lambda p: int(p.stem), reverse=True)
    keep = {p.stem for p in (root / "pins").glob("*.json")}
    keep.update(payload(receive.read(p))["sha256"] for p in (root / "compatible").glob("*.json"))
    for index, path in enumerate(history):
        digest = payload(receive.read(path))["sha256"]
        if index < 20 or digest in keep:
            keep.add(digest)
        else:
            path.unlink()
    for path in root.glob("*.zip"):
        if re.fullmatch(HASH, path.stem) and path.stem not in keep:
            path.unlink()


def export(config, digest, commit, sink, key):
    root = directory(config)
    for record in (root / "history").glob("*.json"):
        envelope = receive.read(record)
        data = payload(envelope)
        if data["sha256"] == digest and data["ui"]["commit"] == commit:
            verify(config, envelope, key)
            archive = root / (digest + ".zip")
            if receive.digest(archive) != digest:
                raise ValueError("Frozen archive digest mismatch")
            pins = root / "pins"
            pins.mkdir(exist_ok=True)
            receive.atomic(pins / (digest + ".json"), envelope)
            with archive.open("rb") as stream:
                shutil.copyfileobj(stream, sink)
            return
    raise ValueError("Requested UI has no accepted release record")
