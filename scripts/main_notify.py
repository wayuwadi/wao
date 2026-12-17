"""One designated Mac delivers main updates to the WAO group bot, independently of builds."""
import argparse
import fcntl
import getpass
import http.client
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile

LABEL = "cn.wayuwa.wao-main-notify"
ROOT = Path.home() / "Library/Application Support/WAO-Main-Notify"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
DOMAIN = f"gui/{os.getuid()}"
REPO = "https://github.com/wayuwadi/wao"
HOST = "wao.wayuwa.cn"
HOOK = f"https://{HOST}/api/public/group-hook/"
KEY = ["-s", LABEL, "-a", "github"]
SHA = re.compile("[0-9a-f]{40}")


def write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, path)


def git(*args):
    return subprocess.check_output(
        ["/usr/bin/git", "-C", str(ROOT / "source.git"), *args],
        timeout=100, stderr=subprocess.DEVNULL, env=dict(os.environ, GIT_TERMINAL_PROMPT="0")
    ).decode("utf-8", "replace").strip()


def fetch():
    git("fetch", "--quiet", "--no-tags", REPO + ".git", "refs/heads/main:refs/heads/main")
    return git("rev-parse", "refs/heads/main")


def card(sha):
    author, subject, body = git("show", "-s", "--format=%an%x00%s%x00%b", sha).split("\0", 2)
    paths = git("diff", "--no-renames", "--name-only", sha + "^1", sha).splitlines()
    mac = any(p.startswith(("wao-client/", "wao-web/", "wao-game/")) and not p.endswith(".md")
              or p in ("deploy/actions/desktop_ui.py", "deploy/actions/receive.py") for p in paths)
    hint = ("涉及 Mac 客户端，更新就绪后可从左下角重启并升级。" if mac
            else "本次无需更新 Mac 客户端。")
    if any(p.startswith(("wao-web/", "wao-server/", "wao-gateway/")) for p in paths):
        hint += " 网页和服务端发布状态另行确认。"

    def plain(text):
        return {"tag": "plain_text", "content": text}

    paragraphs = [subject[:240], f"{sha[:8]} · {author[:100]}"]
    # Keep card fields within WAO limits even for UTF-16 surrogate pairs.
    for line in re.split(r"(?m)(?=^(?:改动|原因|验收)[：:])", body):
        text = " ".join(line.split())
        if text:
            paragraphs.append(text[:460] + ("…" if len(text) > 460 else ""))
    elements = [{"tag": "div", "text": plain(p)} for p in paragraphs[:6] + [hint]]
    actions = [{"tag": "button", "text": plain("查看提交"), "url": f"{REPO}/commit/{sha}"}]
    pr = re.search(r"(?:^Merge pull request #([0-9]+) from |\(#([0-9]+)\)$)", subject)
    if pr:
        number = pr[1] or pr[2]
        actions.append({"tag": "button", "text": plain(f"查看 PR #{number}"), "url": f"{REPO}/pull/{number}"})
    elements.append({"tag": "action", "actions": actions})
    return {"msg_type": "interactive", "card": {
        "header": {"title": plain("WAO · main 更新")}, "elements": elements}}


def token(value):
    secret = value.strip().removeprefix(HOOK)
    if not re.fullmatch("[a-f0-9]{64}", secret):
        raise ValueError("无效的 WAO 机器人地址")
    return secret


def read_key():
    return token(subprocess.check_output(
        ["/usr/bin/security", "find-generic-password", *KEY, "-w"],
        stderr=subprocess.DEVNULL, timeout=15, text=True))


def save_key(value):
    # Pass the validated hexadecimal value through stdin, never argv or the launch agent.
    command = "add-generic-password -U " + " ".join(KEY) + " -w " + token(value) + "\n"
    subprocess.run(["/usr/bin/security", "-i"], input=command, text=True, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if read_key() != token(value):
        raise RuntimeError("钥匙串保存失败")


def save(state):
    write(ROOT / "state.json", json.dumps(state, ensure_ascii=False).encode())


def deliver(state, sha):
    payload = json.dumps(card(sha), ensure_ascii=False).encode()
    key = read_key()
    conn = http.client.HTTPSConnection(HOST, timeout=15)
    try:
        conn.connect()
        # The group hook has no idempotency key. Persist before writing to the socket.
        state["pending"] = sha
        save(state)
        conn.request("POST", "/api/public/group-hook/" + key, payload, {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status in (400, 401, 403, 404, 413, 429):
            state.pop("pending")
            save(state)
            raise RuntimeError("机器人拒绝请求")
        result = json.loads(response.read(16384))
        if (response.status != 200 or result.get("code") != 0
                or type(result.get("data")) is not int or result["data"] <= 0):
            raise RuntimeError("投递未确认")
        state.update(last=sha, seq=result["data"])
        state.pop("pending")
        save(state)
    finally:
        conn.close()


def run(state):
    if state.get("pending"):
        raise RuntimeError("需要核对上次发送结果")
    head = fetch()
    last = state["last"]
    if head == last:
        return
    if not SHA.fullmatch(last) or git("merge-base", last, head) != last:
        raise RuntimeError("main 历史不连续")
    # Concurrent pushes can make the previously notified tip a merge's second
    # parent. The ancestry check above still protects against unrelated history.
    # Walk the new first-parent chain, excluding everything reachable from last.
    commits = git("rev-list", "--first-parent", "--reverse", last + ".." + head).splitlines()
    for sha in commits[:5]:
        deliver(state, sha)


def install(stdin):
    value = sys.stdin.readline() if stdin else getpass.getpass("WAO 群机器人 Webhook（隐藏输入） ")
    save_key(value)
    if not (ROOT / "state.json").exists():
        subprocess.run(["/usr/bin/git", "init", "--quiet", "--bare", str(ROOT / "source.git")], check=True)
        save({"last": fetch()})  # Establish a baseline without flooding the group.
    target = ROOT / "main_notify.py"
    write(target, Path(__file__).read_bytes())
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    write(PLIST, plistlib.dumps({
        "Label": LABEL, "ProgramArguments": ["/usr/bin/python3", "-I", str(target), "run"],
        "RunAtLoad": True, "StartInterval": 60, "ProcessType": "Background",
    }))
    if not loaded():
        subprocess.run(["launchctl", "bootstrap", DOMAIN, str(PLIST)], check=True)
    print("WAO main 通知已启用")


def loaded():
    return subprocess.run(["launchctl", "print", DOMAIN + "/" + LABEL],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["install", "status", "run", "resolve", "uninstall"])
    parser.add_argument("--token-stdin", action="store_true")
    parser.add_argument("--sha")
    parser.add_argument("--result", choices=["delivered", "retry"])
    args = parser.parse_args()
    os.umask(0o077)
    ROOT.mkdir(parents=True, exist_ok=True)
    if args.action == "status":
        print("运行中" if loaded() else "未启用")
        for name in ("state.json", "status"):
            if (ROOT / name).exists():
                print((ROOT / name).read_text())
        return
    with (ROOT / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action == "install":
            install(args.token_stdin)
        elif args.action == "uninstall":
            if loaded():
                subprocess.run(["launchctl", "bootout", DOMAIN + "/" + LABEL], check=True)
            PLIST.unlink(missing_ok=True)
            subprocess.run(["/usr/bin/security", "delete-generic-password", *KEY],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            state = json.loads((ROOT / "state.json").read_text())
            if args.action == "resolve":
                if not args.sha or state.get("pending") != args.sha or not args.result:
                    parser.error("核对待确认的完整 SHA 和群内投递结果")
                if args.result == "delivered":
                    state["last"] = args.sha
                    state.pop("seq", None)
                state.pop("pending")
                save(state)
            else:
                run(state)
            write(ROOT / "status", b"OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Never log URLs, server responses, tokens or subprocess arguments.
        error = "通知检查失败 " + type(exc).__name__
        if isinstance(exc, RuntimeError):
            error += " " + str(exc)
        if ROOT.is_dir():
            write(ROOT / "status", error.encode())
        sys.exit(error)
