"""Package only released application files and desktop verification metadata."""
import argparse
import json
from pathlib import Path
import zipfile

from receive import PC_CONFIG, REQUIRED, REUSE_INDEX, digest


def package(root, target, backend, baseline=None):
    inputs = {name: root / name for name in sorted(PC_CONFIG)}
    for source, prefix in (("wao-web/dist", "web"), ("wao-game/dist", "games")):
        dist = root / source
        for path in sorted(dist.rglob("*")):
            if path.is_file():
                inputs[f"{prefix}/{path.relative_to(dist).as_posix()}"] = path
    if not REQUIRED.issubset(inputs):
        raise ValueError("Missing built web or game entry")
    if backend:
        for name in ("server", "gateway"):
            inputs[f"{name}.jar"] = root / f"wao-{name}/target/wao-{name}-0.1.0-SNAPSHOT.jar"
    with zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
        reused = {}
        for name, path in inputs.items():
            if baseline and name.startswith(("web/", "games/")) and name in baseline:
                checksum = digest(path)
                if checksum == baseline[name].lower():
                    reused[name] = checksum
                    continue
            archive.write(path, name)
        if reused:
            archive.writestr(REUSE_INDEX, json.dumps(reused, separators=(",", ":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    parser.add_argument("--backend", action="store_true")
    parser.add_argument("--baseline", type=Path)
    args = parser.parse_args()
    baseline = json.loads(args.baseline.read_text()) if args.baseline else None
    package(Path.cwd(), args.destination, args.backend, baseline)
