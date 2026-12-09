"""Package only released application files and desktop verification metadata."""
import argparse
from pathlib import Path
import zipfile

from receive import PC_CONFIG, REQUIRED


def package(root, target, backend):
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
        for name, path in inputs.items():
            archive.write(path, name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    parser.add_argument("--backend", action="store_true")
    args = parser.parse_args()
    package(Path.cwd(), args.destination, args.backend)
