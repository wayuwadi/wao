"""One WAO group card per push to the official main branch."""
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys

REPO = "https://github.com/wayuwadi/wao"
HOST = "wao.wayuwa.cn"
HOOK = f"https://{HOST}/api/public/group-hook/"
SHA = re.compile("[0-9a-f]{40}")


def git(*args):
    return subprocess.check_output(["git", *args], timeout=60).decode("utf-8", "replace")


def card(event, sha):
    before = event["before"]
    if (event["repository"]["full_name"] != "wayuwadi/wao" or event["ref"] != "refs/heads/main"
            or event["deleted"] or not SHA.fullmatch(sha) or event["after"] != sha
            or not SHA.fullmatch(before) or before == sha):
        raise ValueError("不是官方 main 更新")

    author, subject, body = git("show", "-s", "--format=%an%x00%s%x00%b", sha).split("\0", 2)
    # Compare push endpoints even when the previous main is a merge's second parent.
    if before == "0" * 40:
        paths = git("ls-tree", "-rz", "--name-only", sha).split("\0")
    else:
        paths = git("diff", "--no-renames", "--name-only", "-z", before, sha).split("\0")
    mac = any(p.startswith(("wao-client/", "wao-web/", "wao-game/")) and not p.endswith(".md")
              or p in ("deploy/actions/desktop_ui.py", "deploy/actions/receive.py") for p in paths)
    hint = ("涉及 Mac 客户端，更新就绪后可从左下角重启并升级。" if mac
            else "本次无需更新 Mac 客户端。")
    if any(p.startswith(("wao-web/", "wao-server/", "wao-gateway/")) for p in paths):
        hint += " 网页和服务端发布状态另行确认。"

    def plain(text):
        return {"tag": "plain_text", "content": text}

    paragraphs = [subject[:240] or "更新 main", f"{sha[:8]} · {author[:100]}"]
    for line in re.split(r"(?m)(?=^(?:改动|原因|验收)[：:])", body):
        text = " ".join(line.split())
        if text:
            paragraphs.append(text[:460] + ("…" if len(text) > 460 else ""))
    elements = [{"tag": "div", "text": plain(p)} for p in paragraphs[:6] + [hint]]
    actions = [{"tag": "button", "text": plain("查看提交"), "url": f"{REPO}/commit/{sha}"}]
    pr = re.search(r"(?:^Merge pull request #([0-9]{1,12}) from |\(#([0-9]{1,12})\)$)", subject)
    if pr:
        number = pr[1] or pr[2]
        actions.append({"tag": "button", "text": plain(f"查看 PR #{number}"), "url": f"{REPO}/pull/{number}"})
    if before != "0" * 40 and len(event["commits"]) > 1:
        actions.append({"tag": "button", "text": plain("查看全部改动"),
                        "url": f"{REPO}/compare/{before}...{sha}"})
    elements.append({"tag": "action", "actions": actions})
    return {"msg_type": "interactive", "card": {
        "header": {"title": plain("WAO · main 更新")}, "elements": elements}}


def send(payload, webhook):
    webhook = webhook.strip()
    if not re.fullmatch(re.escape(HOOK) + "[a-f0-9]{64}", webhook):
        sys.exit("请检查 WAO_MAIN_NOTIFY_WEBHOOK 配置")
    conn = http.client.HTTPSConnection(HOST, timeout=15)
    try:
        conn.request("POST", webhook.removeprefix("https://" + HOST), payload,
                     {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            sys.exit(f"群机器人返回 HTTP {response.status}，请核对群记录后再重跑")
        result = json.loads(response.read(16384))
        if (not isinstance(result, dict) or type(result.get("code")) is not int or result["code"] != 0
                or type(result.get("data")) is not int or result["data"] <= 0):
            sys.exit("群机器人回执无效，请核对群记录后再重跑")
    except Exception as exc:
        # Never print the request URL, raw response or exception text.
        sys.exit(f"投递未确认（{type(exc).__name__}），请核对群记录后再重跑")
    finally:
        conn.close()
    print("群机器人已确认收到 main 更新")


if __name__ == "__main__":
    if sys.argv[1:] == ["prepare"]:
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
        print(json.dumps(card(event, os.environ["GITHUB_SHA"]), ensure_ascii=False))
    elif sys.argv[1:] == ["send"]:
        send(sys.stdin.buffer.read(), os.environ.get("WAO_MAIN_NOTIFY_WEBHOOK", ""))
    else:
        sys.exit("仅供 main 通知工作流使用，旧版 Mac 任务停用方式见 docs/ci-cd.md")
