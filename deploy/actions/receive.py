"""Forced-command SSH endpoint on Windows2. Requires Python 3.11+."""
import contextlib
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

V33 = "V33__task_completed_at_and_webhook_switch.sql"
SHA = r"[a-f0-9]{40}"
IDENTIFIER = SHA + r"-[0-9]{17}"
REQUIRED = {"web/index.html", "web/edge-bootstrap.js", *(
    f"games/{game}/index.html" for game in ("dino", "rift", "starfield", "beasts", "camp"))}
PC_CONFIG = {f"wao-client/src-tauri/{name}" for name in
             ("tauri.conf.json", "tauri.windows.conf.json", "tauri.macos.conf.json")}
REUSE_INDEX = "static-reuse.json"


def read(path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except PermissionError:
        if os.name != "nt" or path.name != "active.json":
            raise
    # The coordinator replaces active.json atomically. Ask the fixed host task
    # to restore read permission on that one file after its identity changes.
    task = Path(os.environ["SystemRoot"]) / "System32/schtasks.exe"
    subprocess.run([str(task), "/Run", "/TN", "WAO-Actions-ReadActive"],
                   check=True, stdout=subprocess.DEVNULL)
    for _ in range(20):
        try:
            return json.loads(path.read_text(encoding="utf-8-sig"))
        except PermissionError:
            time.sleep(0.25)
    raise PermissionError("Coordinator active manifest is not readable")


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
    try:
        temp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def legacy(base):
    conf = read(base / "production-build.private.json")
    path = Path(conf["legacyMigrationsDirectory"]) / V33
    if digest(path) != conf["legacyMigrationSha256"].lower():
        raise ValueError("Protected migration checksum mismatch")
    return path


@contextlib.contextmanager
def release_lock(base):
    # Existing Jenkins opens this file with FileShare.None. Windows denies
    # our open while Jenkins holds it and denies Jenkins while we hold it.
    with (base / "deploy.lock").open("a+b") as f:
        f.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def safe_member(name):
    parts = name.split("/")
    if any(not p or p in (".", "..") or p.endswith((" ", ".")) or
           re.search(r'[<>:"\\|?*\x00-\x1f]', p) or
           re.fullmatch(r"(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?", p) for p in parts):
        return False
    return name in PC_CONFIG | {"server.jar", "gateway.jar"} or parts[0] in ("web", "games") and len(parts) > 1


def unpack(archive, dest, previous_dir, previous_hashes):
    names = set()
    total = 0
    with zipfile.ZipFile(archive) as z:
        if REUSE_INDEX in z.namelist():
            if z.namelist().count(REUSE_INDEX) != 1 or z.getinfo(REUSE_INDEX).file_size > 8 * 1024**2:
                raise ValueError("Invalid static reuse index")
            for name, expected in json.loads(z.read(REUSE_INDEX)).items():
                if (not name.startswith(("web/", "games/")) or not safe_member(name)
                        or name.casefold() in names or not re.fullmatch("[a-f0-9]{64}", expected)
                        or previous_hashes.get(name, "").lower() != expected):
                    raise ValueError("Invalid reference to previous static file")
                old = previous_dir / name
                total += old.stat().st_size
                if total > 3 * 1024**3:
                    raise ValueError("Release is too large")
                path = dest / name
                path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(old, path)
                if digest(path) != expected:
                    raise ValueError("Reused static file checksum mismatch")
                names.add(name.casefold())
        for member in z.infolist():
            name = member.filename
            if name == REUSE_INDEX:
                continue
            folded = name.casefold()
            total += member.file_size
            if not safe_member(name) or folded in names or total > 3 * 1024**3:
                raise ValueError("Unexpected release archive member")
            names.add(folded)
            path = dest / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with z.open(member) as src, path.open("xb") as out:
                shutil.copyfileobj(src, out)
    if any(not (dest / name).is_file() for name in REQUIRED | PC_CONFIG):
        raise ValueError("Incomplete web, game or desktop metadata")


def stage(base, sha, previous, build_number, changed, checksum, stream):
    releases = base / "releases"
    with tempfile.TemporaryDirectory(dir=releases) as work, contextlib.ExitStack() as locks:
        temp = Path(work)
        archive = temp / "upload.zip"
        with archive.open("xb") as out:
            while chunk := stream.read(1024**2):
                out.write(chunk)
                if out.tell() > 2 * 1024**3:
                    raise ValueError("Release archive is too large")
        if digest(archive) != checksum:
            raise ValueError("Release transfer checksum mismatch")
        # A slow network upload must not block Jenkins or an operator's release.
        locks.enter_context(release_lock(base))
        active = read(base / "active.json")
        if active["sha"] != previous or not re.fullmatch(IDENTIFIER, active["id"]):
            raise ValueError("Active release changed; rebuild from current main")
        payload = temp / "payload"
        payload.mkdir()
        unpack(archive, payload, releases / active["id"], active.get("files", {}))
        for service in ("server", "gateway"):
            jar = payload / f"{service}.jar"
            if changed and not jar.is_file():
                raise ValueError("Missing backend artifact")
            if not changed:
                old = releases / active["id"] / jar.name
                if jar.exists() or digest(old) != active[service + "Hash"].lower():
                    raise ValueError("Static release requires the verified active backend")
                shutil.copyfile(old, jar)
        with zipfile.ZipFile(payload / "server.jar") as jar:
            name = "BOOT-INF/classes/db/migration/" + V33
            if jar.namelist().count(name) != 1 or hashlib.sha256(jar.read(name)).hexdigest() != digest(legacy(base)):
                raise ValueError("Packaged Flyway migration changed")
        hashes = {p.relative_to(payload).as_posix(): digest(p).upper()
                  for p in payload.rglob("*") if p.is_file()}
        now = datetime.now(timezone.utc)
        release_id = sha + "-" + now.strftime("%Y%m%d%H%M%S%f")[:17]
        manifest = dict(id=release_id, sha=sha, created=now.isoformat(), serverHash=hashes["server.jar"],
                        gatewayHash=hashes["gateway.jar"], files=hashes, javaTests="passed",
                        source="GitHub main", buildNumber=build_number, backendChanged=changed,
                        backendSha=sha if changed else active.get("backendSha") or previous,
                        previousId=active["id"])
        atomic(payload / "manifest.json", manifest)
        payload.rename(releases / release_id)
        atomic(base / "staged.json", manifest)
        return release_id


def staged_release(base, sha):
    path = base / "staged.json"
    if not path.exists():
        return "none"
    staged = read(path)
    release_id = staged.get("id", "")
    if staged.get("sha") != sha or not re.fullmatch(sha + r"-[0-9]{17}", release_id):
        return "none"
    active = read(base / "active.json")
    if not staged.get("previousId") or (staged["previousId"] != active["id"] and release_id != active["id"]):
        return "none"
    receipt = base / "queue/result.json"
    last = read(receipt) if receipt.exists() else {}
    if last.get("id") == release_id and last.get("status") != "SUCCESS":
        return "none"
    if staged != read(base / "releases" / release_id / "manifest.json"):
        raise ValueError("Staging record differs from immutable manifest")
    return release_id


def promote(base, release_id):
    active = read(base / "active.json")
    already_active = active["id"] == release_id
    manifest = read(base / "releases" / release_id / "manifest.json")
    if manifest["id"] != release_id or (not already_active and manifest["previousId"] != active["id"]):
        raise ValueError("Staged release no longer matches the active base")
    queue = base / "queue"
    request, result = queue / "request.json", queue / "result.json"
    # Persist the unresolved ID even if the coordinator consumes request.json.
    marker = base / "actions-pending.json"
    for path in (marker, request):
        if path.exists():
            other = read(path)["id"]
            if other != release_id and (not result.exists() or read(result)["id"] != other):
                raise ValueError("An earlier deployment still needs confirmation")
    prior = read(result) if result.exists() else {}
    if not already_active and prior.get("id") != release_id:
        resume = marker.exists() and read(marker)["id"] == release_id
        prepared = base / "actions-prepared.json"
        if not resume:
            atomic(prepared, manifest)
            atomic(marker, {"id": release_id})
        # A process may stop between preparing the request and handing it off.
        # Its disappearance from this private path proves the rename happened.
        if prepared.exists():
            if read(prepared)["id"] != release_id:
                raise ValueError("Prepared request belongs to another release")
            os.replace(prepared, request)
    for _ in range(180):
        if result.exists():
            receipt = read(result)
            if receipt.get("id") == release_id:
                if receipt.get("status") != "SUCCESS":
                    raise ValueError("Coordinator rejected the release")
                actual = read(base / "active.json")
                if actual["id"] == release_id and actual["sha"] == manifest["sha"]:
                    marker.unlink(missing_ok=True)
                    return
        time.sleep(2)
    raise TimeoutError("Coordinator confirmation pending; inspect before retry")


class NoDownloadRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch_desktop(config, sha, run, platform, address):
    # Accept only GitHub Actions' short-lived, artifact-specific Azure download capability.
    url = urllib.parse.urlsplit(address)
    if (url.scheme != "https" or not re.fullmatch(r"productionresults[a-z0-9]*\.blob\.core\.windows\.net",
                                                  url.netloc) or not url.path.startswith("/") or not url.query
            or url.fragment or len(address) > 8192):
        raise ValueError("Invalid GitHub artifact download address")
    try:
        with urllib.request.build_opener(NoDownloadRedirect()).open(address, timeout=60) as response:
            desktop_bundle(config, sha, run, platform, response)
    except (urllib.error.URLError, TimeoutError) as error:
        # HTTP error messages include the private, expiring download address.
        raise RuntimeError("GitHub artifact download failed") from None


def desktop_bundle(config, sha, run, platform, source):
    queue = Path(config["desktopQueue"])
    if platform == "ui":
        queue = queue / "ui"
    queue = queue / sha / run
    queue.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=queue, delete=False) as archive:
        incoming = Path(archive.name)
    try:
        size = 0
        with incoming.open("wb") as f:
            while chunk := source.read(1024 * 1024):
                size += len(chunk)
                if size > 512 * 1024 * 1024:
                    raise ValueError("Desktop artifact too large")
                f.write(chunk)
        if not size:
            raise ValueError("Missing desktop artifact")
        os.replace(incoming, queue / (platform + ".zip"))
    finally:
        incoming.unlink(missing_ok=True)


def desktop(base, config, sha):
    active = read(base / "active.json")
    if active["sha"] != sha or not re.fullmatch(IDENTIFIER, active["id"]):
        raise ValueError("Desktop release must match the active website")
    root = base / "releases" / active["id"]
    helper = Path(__file__).with_name("prepare-private-updates.py")
    spec = importlib.util.spec_from_file_location("updates", helper)
    updates = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(updates)
    destination = Path(config["desktopReleaseDirectory"])
    raw = Path(config["desktopInbox"]) / sha
    updates.publish(root, raw, destination, sha, node=config.get("verificationNode"),
                    automatic=bool(config.get("desktopQueue")))


def main():
    # Administrator-owned absolute paths. This account has no interactive shell.
    config = read(Path(__file__).with_name("delivery.private.json"))
    base = Path(config["runtimeRoot"]) / "deploy/data/windows-server"
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    if command == "base":
        active = read(base / "active.json")
        if not re.fullmatch(SHA, active["sha"]):
            raise ValueError("Invalid active SHA")
        print(active["sha"])
    elif command == "legacy":
        sys.stdout.buffer.write(legacy(base).read_bytes())
    elif match := re.fullmatch(f"inventory ({SHA})", command):
        active = read(base / "active.json")
        if active["sha"] != match[1]:
            raise ValueError("Active release changed before packaging")
        print(json.dumps({name: value for name, value in active.get("files", {}).items()
                          if name.startswith(("web/", "games/"))}, separators=(",", ":")))
    elif match := re.fullmatch(f"stage ({SHA}) ({SHA}) ([0-9]+) ([01]) ([a-f0-9]{{64}})", command):
        sha, previous, build, changed, checksum = match.groups()
        print(stage(base, sha, previous, build, changed == "1", checksum, sys.stdin.buffer))
    elif match := re.fullmatch(f"resume ({SHA})", command):
        with release_lock(base):
            marker = base / "actions-pending.json"
            pending = read(marker)["id"] if marker.exists() else ""
            if pending and not re.fullmatch(IDENTIFIER, pending):
                raise ValueError("Invalid pending release")
            if pending.startswith(match[1] + "-"):
                receipt = base / "queue/result.json"
                last = read(receipt) if receipt.exists() else {}
                if (last.get("id") == pending and last.get("status") == "FAILED"
                        and read(base / "active.json")["id"] != pending):
                    marker.unlink()
                    print("none")
                else:
                    promote(base, pending)
                    print(pending)
            else:
                print("none")
    elif match := re.fullmatch(f"staged ({SHA})", command):
        with release_lock(base):
            print(staged_release(base, match[1]))
    elif match := re.fullmatch(f"publish ({IDENTIFIER})", command):
        with release_lock(base):
            promote(base, match[1])
    elif match := re.fullmatch(f"ui-fetch ({SHA}) ([1-9][0-9]{{0,19}})", command):
        address = sys.stdin.buffer.read(8194).decode("ascii").strip()
        fetch_desktop(config, *match.groups(), "ui", address)
    elif match := re.fullmatch(f"ui-publish ({SHA})", command):
        import ui_channel
        from sign_desktop import github
        with release_lock(base):
            status = ui_channel.publish(base, config, match[1], github)
        if status in {"published", "superseded"}:
            queued = Path(config["desktopQueue"]) / "ui" / match[1]
            if queued.is_dir():
                shutil.rmtree(queued)
        print(status)
    elif match := re.fullmatch(f"ui-timing ({SHA})", command):
        timing = read(Path(config["desktopInbox"]) / "ui" / match[1] / "timing.json")
        print(float(timing["signSeconds"]))
    elif match := re.fullmatch(f"ui-export ([a-f0-9]{{64}}) ({SHA})", command):
        import ui_channel
        with release_lock(base):
            active = read(base / "active.json")
            if not re.fullmatch(IDENTIFIER, active["id"]):
                raise ValueError("Invalid active release")
            key = read(base / "releases" / active["id"] / "wao-client/src-tauri/tauri.conf.json")["plugins"]["updater"]["pubkey"]
            ui_channel.export(config, *match.groups(), sys.stdout.buffer, key)
    elif match := re.fullmatch(f"desktop-fetch ({SHA}) ([1-9][0-9]{{0,19}}) (mac|windows)", command):
        if read(base / "active.json")["sha"] != match[1]:
            raise ValueError("Wait for the matching website before delivering desktop artifacts")
        address = sys.stdin.buffer.read(8194).decode("ascii").strip()
        fetch_desktop(config, *match.groups(), address)
    elif match := re.fullmatch(f"desktop-state ({SHA})", command):
        manifest = Path(config["desktopReleaseDirectory"]) / "latest.json"
        if manifest.is_file() and read(manifest).get("commit") == match[1]:
            # Transport copies belong to the receiver; keep the signed inbox and released files.
            queue = Path(config["desktopQueue"]) / match[1]
            if queue.is_dir():
                shutil.rmtree(queue)
            print("published")
        elif (Path(config["desktopInbox"]) / match[1] / "release.json").is_file():
            print("ready")
        else:
            print("pending")
    elif match := re.fullmatch(f"desktop ({SHA})", command):
        with release_lock(base):
            desktop(base, config, match[1])
    else:
        raise ValueError("Unknown deployment operation")


if __name__ == "__main__":
    main()
