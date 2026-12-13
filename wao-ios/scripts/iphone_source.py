import subprocess


def checkout(root, folder, ref):
    folder.mkdir(parents=True, exist_ok=True)
    archive = folder / "source.tar"
    subprocess.run(["git", "archive", "-o", archive, ref, "--", "wao-ios",
                    "wao-web/public/brand/wao-soft-loop-512-v4.png", "wao-web/public/brand/wao-soft-loop-v4.svg",
                    "wao-web/src/assets/chat-emoji/default-emoji.png", "wao-web/src/assets/chat-emoji/index.json"],
                   cwd=root, check=True)
    subprocess.run(["tar", "-xf", archive], cwd=folder, check=True)
    archive.unlink()
