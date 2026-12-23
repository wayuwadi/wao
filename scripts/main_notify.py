"""One concise, human-readable WAO group card per push to the official main branch."""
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

CONVENTIONAL_RE = re.compile(
    r"^(feat|fix|style|refactor|perf|docs|chore|test|build|ci|revert)"
    r"(?:\(([^)]+)\))?!?[\s]*[:：]\s*(.+)$",
    re.IGNORECASE,
)
PR_NUMBER_RE = re.compile(r"(?:^Merge pull request #([0-9]{1,12}) from |\(#([0-9]{1,12})\)\s*$)")
MERGE_PR_RE = re.compile(r"^Merge pull request #([0-9]{1,12}) from ", re.IGNORECASE)
MERGE_BRANCH_RE = re.compile(r"^Merge (?:remote-tracking )?branch ", re.IGNORECASE)
TRAILER_RE = re.compile(
    r"^(?:Co-authored-by|Signed-off-by|Reviewed-by|Tested-by|Change-Id|Acked-by)\s*:",
    re.IGNORECASE,
)
SUMMARY_HEADER_RE = re.compile(r"^(?:摘要|更新要点|用户可见|亮点|重点)[：:]\s*(.*)$")
CHANGE_HEADER_RE = re.compile(r"^(?:改动|变更|变更内容)[：:]\s*(.*)$")
SKIP_SECTION_RE = re.compile(r"^(?:原因|背景|验收|测试|验证|验证结果|备注|风险|回滚)[：:]\s*")
SQUASH_BULLET_RE = re.compile(r"^\*\s+(.+)$")
LIST_MARKER_RE = re.compile(r"^(?:[-*•·]|(?:\d+[.)、]))\s+")

BUSINESS_SCOPE_LABELS = {
    "chat": "聊天",
    "im": "聊天",
    "communication": "聊天",
    "conversation": "聊天",
    "conversations": "聊天",
    "message": "聊天",
    "messages": "聊天",
    "nav": "导航",
    "navigation": "导航",
    "sidebar": "导航",
    "notes": "小记",
    "note": "小记",
    "quick-note": "小记",
    "knowledge": "知识库",
    "kb": "知识库",
    "knowledge-base": "知识库",
    "todo": "待办",
    "task": "待办",
    "tasks": "待办",
    "project": "待办",
    "projects": "待办",
    "board": "待办",
    "quadrant": "待办",
    "calendar": "日程",
    "schedule": "日程",
    "agenda": "日程",
    "vault": "密码本",
    "password": "密码本",
    "drawing": "草图",
    "drawings": "草图",
    "drawio": "草图",
    "whiteboard": "草图",
    "screenshot": "截图",
    "capture": "截图",
    "lookup": "查词",
    "dict": "查词",
    "file": "资料",
    "files": "资料",
    "material": "资料",
    "materials": "资料",
    "reference-images": "资料",
    "notify": "通知",
    "notification": "通知",
    "notifications": "通知",
    "alerts": "通知",
    "bot": "通知",
    "bots": "通知",
    "settings": "设置",
    "setting": "设置",
    "pref": "设置",
    "preferences": "设置",
    "ai": "AI",
    "agent": "AI",
    "memory": "AI",
    "orca": "AI",
    "quota": "AI",
    "music": "休闲",
    "game": "休闲",
    "pet": "休闲",
    "auth": "账号",
    "login": "账号",
    "security": "账号",
    "sync": "同步",
    "offline": "同步",
}

PLATFORM_SCOPE_LABELS = {
    "ios": "iOS",
    "iphone": "iOS",
    "mac": "Mac",
    "macos": "Mac",
    "desktop": "Mac",
    "client": "Mac",
    "tauri": "Mac",
    "web": "网页",
    "ui": "网页",
    "frontend": "网页",
    "server": "服务端",
    "backend": "服务端",
    "api": "服务端",
    "gateway": "服务端",
    "db": "服务端",
    "migration": "服务端",
    "cli": "CLI",
    "mcp": "CLI",
    "deploy": "运维",
    "ci": "运维",
    "cd": "运维",
    "ops": "运维",
    "infra": "运维",
    "backup": "运维",
    "scripts": "运维",
    "docker": "运维",
    "docs": "文档",
    "doc": "文档",
    "readme": "文档",
}

ALLOWED_PRODUCT_WORDS = {
    "iOS", "iPhone", "iPad", "macOS", "MacBook", "GitHub", "Draw", "WeKnora",
    "OneDrive", "YouTube", "WeChat", "TypeScript", "Markdown", "PDF", "PNG", "SVG",
}

LEADING_FILE_PREFIX_RE = re.compile(
    r"^(?:(?:在|修改|更新|调整|新增|优化)\s+)?"
    r"`?[A-Za-z0-9_./-]+\.(?:vue|ts|tsx|js|mjs|cjs|css|scss|java|py|rs|swift|m|sh|ps1|sql|yml|yaml|json|md)`?"
    r"(?:\s*[、,，与和]\s*`?[A-Za-z0-9_./-]+(?:\.[a-z0-9]+)?`?)*"
    r"\s*[：:]\s*",
    re.IGNORECASE,
)

FILE_PATH_RE = re.compile(
    r"(?:^|[\s（(「`])[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+"
    r"|(?:^|[\s（(「`])/[a-z][a-z0-9_./{}:-]*"
    r"|\b[A-Za-z0-9_.-]+\.(?:vue|tsx?|jsx?|mjs|cjs|css|scss|java|py|rs|swift|sh|ps1|sql|ya?ml|json|md|plist|car|app|spec\.ts|spec\.mjs)\b",
    re.IGNORECASE,
)
CSS_OR_HTML_RE = re.compile(
    r"--wao-[a-z0-9-]+"
    r"|(?:^|[\s（(、/「`])\.[a-z][a-z0-9_-]{2,}"
    r"|<[a-z/][^>]*>"
    r"|\b(?:aria-[a-z-]+|data-[a-z-]+|v-(?:if|else-if|else|show|model|for|bind)|role\s*=|class\s*=)"
    r"|\b(?:inline-flex|min-width|max-width|min-height|max-height|line-height|border-box|tabular-nums|flex:\s*\d|display:\s*none)\b"
    r"|#[0-9a-fA-F]{6}\b"
    r"|\b\d+(?:\.\d+)?px\b"
    r"|\b\d{3,4}x\d{3,4}(?:@\dx)?\b",
    re.IGNORECASE,
)
CODE_SYMBOL_RE = re.compile(
    r"\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s+/[A-Za-z0-9_./{}:-]+"
    r"|\b[A-Za-z_][A-Za-z0-9_]*\([^)]*\)"
    r"|\b[a-z][a-z0-9_]*\s*=\s*(?:true|false|null|none|undefined|\d+|\"[^\"]*\"|'[^']*')"
    r"|\b[a-z]+-[a-z0-9*]+(?:-[a-z0-9*]+)*\b"
    r"|\b[a-z]+_[a-z0-9_]+\b"
    r"|\b[A-Z]{2,}_[A-Z0-9_]+\b",
)
DANGLING_CLAUSE_RE = re.compile(r"^(?:不破坏|不影响|不改变|不新增|未改动|未影响|仍沿用|沿用既有|保持既有)")
CAMEL_OR_PASCAL_RE = re.compile(r"\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z]+[A-Z][A-Za-z0-9]*)\b")
NOISE_KEYWORDS_RE = re.compile(
    r"(?:vitest|jest|pytest|unittest|junit|swift\s*test|cargo\s+(?:test|check)|mvn\b|npm\s+(?:run|test|--prefix)|"
    r"type-check|vue-tsc|eslint|ui:check|test:ui-rules|build-only|edge\s+headless|playwright|cypress|"
    r"before/after|ui-review|verdict|xcodebuild|xcodegen|xctest|postbuildscripts|lipo\b|"
    r"0\s*违规|新增例外|\d+\s*个用例|\d+/\d+\s*(?:通过|用例)|单测|单元测试|回归测试|回归单测|测试文件|断言|"
    r"语义令牌|语义变量|选择器|状态机|幂等|\bnonce\b|兜底|回源|透传|门禁|已排查|未改动|P[012]-\d|"
    r"origin/main|worktree|localFirst)",
    re.IGNORECASE,
)
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
MIGRATION_RE = re.compile(r"^wao-server/src/main/resources/db/migration/V\d+__.*\.sql$")


def git(*args):
    return subprocess.check_output(["git", *args], timeout=60).decode("utf-8", "replace")


def has_cjk(text):
    return bool(CJK_RE.search(text))


def cjk_bigrams(text):
    chars = CJK_RE.findall(text)
    if len(chars) < 2:
        return set(chars)
    return {chars[i] + chars[i + 1] for i in range(len(chars) - 1)}


def is_similar(a, b):
    na = re.sub(r"\s+", "", a).lower()
    nb = re.sub(r"\s+", "", b).lower()
    if not na or not nb:
        return True
    if na in nb or nb in na:
        return True
    ba, bb = cjk_bigrams(a), cjk_bigrams(b)
    if not ba or not bb:
        return False
    overlap = len(ba & bb) / min(len(ba), len(bb))
    return overlap >= 0.65


def truncate(text, limit):
    text = text.strip()
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip("，、；：,;: ") + "…"


def extract_pr_number(subject):
    match = PR_NUMBER_RE.search(subject.strip())
    return (match[1] or match[2]) if match else None


def format_title(subject, body=""):
    raw = (subject or "").strip()
    if MERGE_PR_RE.match(raw):
        pr_num = extract_pr_number(raw)
        fallback = ""
        for line in (body or "").splitlines():
            candidate = line.strip()
            if (candidate and not TRAILER_RE.match(candidate)
                    and not SQUASH_BULLET_RE.match(candidate)
                    and not SUMMARY_HEADER_RE.match(candidate)
                    and not CHANGE_HEADER_RE.match(candidate)
                    and not SKIP_SECTION_RE.match(candidate)):
                fallback = candidate
                break
        raw = fallback or f"合并 PR #{pr_num}"

    # Remove trailing PR reference because the card provides a dedicated PR button.
    raw = re.sub(r"\s*\(#\d{1,12}\)\s*$", "", raw).strip()
    if not raw:
        return "更新 main"

    match = CONVENTIONAL_RE.match(raw)
    if not match:
        return truncate(raw, 120)

    raw_scope = (match.group(2) or "").strip()
    desc = match.group(3).strip()
    if not desc:
        return truncate(raw, 120)

    if not raw_scope:
        return truncate(desc, 120)

    parts = [part.strip() for part in re.split(r"[,/、\s]+", raw_scope) if part.strip()]
    biz_labels = []
    platform_labels = []
    other_cjk_labels = []
    for part in parts:
        key = part.lower()
        if key in BUSINESS_SCOPE_LABELS:
            label = BUSINESS_SCOPE_LABELS[key]
            if label not in biz_labels:
                biz_labels.append(label)
        elif key in PLATFORM_SCOPE_LABELS:
            label = PLATFORM_SCOPE_LABELS[key]
            if label not in platform_labels:
                platform_labels.append(label)
        elif has_cjk(part) and part not in other_cjk_labels:
            other_cjk_labels.append(part)

    if biz_labels:
        tag = " · ".join(biz_labels[:2])
        return truncate(f"[{tag}] {desc}", 120)
    if other_cjk_labels:
        tag = " · ".join(other_cjk_labels[:2])
        return truncate(f"[{tag}] {desc}", 120)
    if len(platform_labels) == 1:
        return truncate(f"[{platform_labels[0]}] {desc}", 120)
    # Multiple platform-only scopes (e.g. web,client,server) are shown in the affected-ends line.
    return truncate(desc, 120)


def is_doc_path(path):
    lower = path.lower()
    return (lower.endswith(".md") or lower.startswith("docs/")
            or lower in ("readme", "license", "third_party_notices.md", "security.md", "contributing.md"))


def is_test_path(path):
    lower = path.lower()
    return (
        "/__tests__/" in lower
        or "/src/test/" in lower
        or lower.startswith(("tests/", "wao-ios/tests/"))
        or lower.endswith((
            ".spec.ts", ".spec.tsx", ".spec.js", ".spec.mjs",
            ".test.ts", ".test.tsx", ".test.js", ".test.mjs",
            "tests.swift", "test.java", ".tests.ps1",
        ))
        or re.search(r"(?:^|/)test[_-][^/]+\.(?:py|sh|ps1)$", lower) is not None
    )


def analyze_paths(paths):
    clean = [p for p in paths if p]
    has_web = any(
        p.startswith(("wao-web/", "wao-game/", "agent-web/"))
        and not is_doc_path(p) and not is_test_path(p)
        for p in clean
    )
    has_mac_embedded_web = any(
        p.startswith(("wao-web/", "wao-game/"))
        and not is_doc_path(p) and not is_test_path(p)
        for p in clean
    )
    has_client = any(
        (p.startswith("wao-client/") and not is_doc_path(p) and not is_test_path(p))
        or p in ("deploy/actions/desktop_ui.py", "deploy/actions/receive.py")
        for p in clean
    )
    has_mac = has_client or has_mac_embedded_web
    has_ios = any(
        p.startswith("wao-ios/") and not is_doc_path(p) and not is_test_path(p)
        for p in clean
    )
    has_server = any(
        (p.startswith(("wao-server/", "wao-gateway/", "agent-server/"))
         and not is_doc_path(p) and not is_test_path(p))
        or p == "pom.xml"
        for p in clean
    )
    has_migration = any(MIGRATION_RE.match(p) for p in clean)
    has_cli = any(
        p.startswith("wao-cli/") and not is_doc_path(p) and not is_test_path(p)
        for p in clean
    )
    has_ops = any(
        p.startswith(("deploy/", ".github/", "scripts/"))
        and not is_doc_path(p) and not is_test_path(p)
        for p in clean
    )

    surfaces = []
    if has_web:
        surfaces.append("网页")
    if has_mac:
        surfaces.append("Mac")
    if has_ios:
        surfaces.append("iOS")
    if has_server:
        surfaces.append("服务端")
    if has_cli:
        surfaces.append("CLI")

    if surfaces:
        scope_text = " · ".join(surfaces)
    elif has_ops:
        scope_text = "运维与脚本"
    elif clean and all(is_doc_path(p) for p in clean):
        scope_text = "仅文档"
    elif clean and all(is_doc_path(p) or is_test_path(p) for p in clean):
        scope_text = "仅测试"
    else:
        scope_text = "仓库配置"

    hints = []
    if has_mac:
        hints.append("Mac 端更新就绪后可左下角升级")
    if has_ios:
        hints.append("涉及 iOS 需重新打包")
    if has_migration:
        hints.append("含数据库迁移")

    return {
        "scope_text": scope_text,
        "hint": ("提示：" + "；".join(hints)) if hints else "",
        "mac": has_mac,
        "ios": has_ios,
        "migration": has_migration,
    }


def is_technical_noise(text):
    if not text or len(text) < 6:
        return True
    if DANGLING_CLAUSE_RE.match(text):
        return True
    if FILE_PATH_RE.search(text) or CSS_OR_HTML_RE.search(text) or CODE_SYMBOL_RE.search(text):
        return True
    if NOISE_KEYWORDS_RE.search(text):
        return True
    if "`" in text:
        return True
    for token in CAMEL_OR_PASCAL_RE.findall(text):
        if token not in ALLOWED_PRODUCT_WORDS:
            return True
    cjk_count = len(CJK_RE.findall(text))
    if cjk_count < 6:
        return True
    ascii_letters = sum(1 for ch in text if ch.isascii() and ch.isalpha())
    if ascii_letters > cjk_count * 1.2:
        return True
    return False


def clean_candidate_text(text):
    text = " ".join(text.split()).strip()
    text = LIST_MARKER_RE.sub("", text).strip()
    text = LEADING_FILE_PREFIX_RE.sub("", text).strip()
    # Drop trailing period to keep bullet style uniform.
    text = text.rstrip("。.;； ")
    return text


def add_unique_bullet(bullets, candidate, headline, limit=3):
    if len(bullets) >= limit:
        return
    cleaned = clean_candidate_text(candidate)
    if not cleaned or is_technical_noise(cleaned):
        return
    cleaned = truncate(cleaned, 72)
    if is_similar(cleaned, headline):
        return
    if any(is_similar(cleaned, existing) for existing in bullets):
        return
    bullets.append(cleaned)


def parse_body_sections(body):
    summary_items = []
    squash_titles = []
    change_items = []
    unlabeled_items = []
    section = None

    for raw_line in (body or "").splitlines():
        line = raw_line.strip()
        if not line or TRAILER_RE.match(line):
            continue

        squash = SQUASH_BULLET_RE.match(line)
        if squash and (CONVENTIONAL_RE.match(squash.group(1).strip()) or section is None):
            squash_titles.append(squash.group(1).strip())
            section = None
            continue

        m_sum = SUMMARY_HEADER_RE.match(line)
        if m_sum:
            section = "summary"
            if m_sum.group(1).strip():
                summary_items.append(m_sum.group(1).strip())
            continue

        m_chg = CHANGE_HEADER_RE.match(line)
        if m_chg:
            section = "change"
            if m_chg.group(1).strip():
                change_items.append(m_chg.group(1).strip())
            continue

        if SKIP_SECTION_RE.match(line):
            section = "skip"
            continue

        if section == "skip":
            continue
        if section == "summary":
            summary_items.append(line)
        elif section == "change":
            change_items.append(line)
        else:
            unlabeled_items.append(line)

    return summary_items, squash_titles, change_items, unlabeled_items


def extract_highlights(subject, body, headline, event_commits):
    bullets = []

    # 1. Explicit user-facing summary section always wins.
    summary_items, squash_titles, change_items, unlabeled_items = parse_body_sections(body)
    for item in summary_items:
        add_unique_bullet(bullets, item, headline)
    if bullets:
        return bullets

    # 2. Multi-commit push with commit messages: surface up to 3 distinct commit titles.
    commit_messages = [
        (c.get("message") or "").splitlines()[0].strip()
        for c in (event_commits or [])
        if isinstance(c, dict) and (c.get("message") or "").strip()
    ]
    if len(commit_messages) > 1:
        for msg in reversed(commit_messages):
            if MERGE_BRANCH_RE.match(msg):
                continue
            conv = CONVENTIONAL_RE.match(msg)
            if conv and conv.group(1).lower() in ("test", "ci", "build"):
                continue
            formatted = format_title(msg)
            # Strip module tag only if identical to headline's tag? Keep tag for multi-commit clarity.
            if formatted and not is_technical_noise(formatted) and not is_similar(formatted, headline):
                if not any(is_similar(formatted, b) for b in bullets):
                    bullets.append(truncate(formatted, 72))
                    if len(bullets) >= 3:
                        break
        if bullets:
            return bullets

    # 3. Squash PR sub-commit titles (e.g. "* fix(chat): 会话行改为上下两行并修正未读角标几何").
    if squash_titles:
        for sub in squash_titles:
            conv = CONVENTIONAL_RE.match(sub)
            if conv and conv.group(1).lower() in ("test", "ci", "build"):
                continue
            cleaned_sub = format_title(sub)
            # Remove leading [module] prefix inside sub-bullets for cleaner reading.
            cleaned_sub = re.sub(r"^\[[^\]]+\]\s*", "", cleaned_sub).strip()
            add_unique_bullet(bullets, cleaned_sub, headline)
        if bullets:
            return bullets

    # 4. Fallback: extract genuinely non-technical plain-Chinese clauses from 改动： (or unlabeled bullets).
    # Only keep bullets that survive strict noise filtering — empty is better than jargon.
    source_items = change_items or unlabeled_items
    for item in source_items:
        stripped = clean_candidate_text(item)
        if not stripped:
            continue
        # If the whole bullet already has file paths/code/test jargon after stripping a leading file prefix,
        # check clause-by-clause (split by ； or 。) and keep only clean user-visible clauses.
        for clause in re.split(r"[；;。]", stripped):
            clause = clause.strip()
            if clause:
                add_unique_bullet(bullets, clause, headline)
                if len(bullets) >= 3:
                    return bullets

    return bullets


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

    event_commits = event.get("commits") or []
    commit_count = len(event_commits)
    headline = format_title(subject, body)
    display_headline = f"{headline}（共 {commit_count} 项提交）" if commit_count > 1 else headline

    info = analyze_paths(paths)
    highlights = extract_highlights(subject, body, headline, event_commits)

    def plain(text):
        return {"tag": "plain_text", "content": text}

    paragraphs = [
        display_headline,
        f"影响端：{info['scope_text']}｜{sha[:8]} · {author[:100]}",
    ]
    if highlights:
        paragraphs.append("\n".join(f"• {item}" for item in highlights))
    if info["hint"]:
        paragraphs.append(info["hint"])

    elements = [{"tag": "div", "text": plain(p)} for p in paragraphs]
    actions = [{"tag": "button", "text": plain("查看提交"), "url": f"{REPO}/commit/{sha}"}]
    pr_number = extract_pr_number(subject)
    if pr_number:
        actions.append({"tag": "button", "text": plain(f"查看 PR #{pr_number}"),
                        "url": f"{REPO}/pull/{pr_number}"})
    if before != "0" * 40 and commit_count > 1:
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
        sys.stdout.buffer.write(
            (json.dumps(card(event, os.environ["GITHUB_SHA"]), ensure_ascii=False) + "\n").encode("utf-8")
        )
    elif sys.argv[1:] == ["send"]:
        send(sys.stdin.buffer.read(), os.environ.get("WAO_MAIN_NOTIFY_WEBHOOK", ""))
    else:
        sys.exit("仅供 main 通知工作流使用，旧版 Mac 任务停用方式见 docs/ci-cd.md")
