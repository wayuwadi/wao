import { seconds, type Kind, type Row } from "./sync";

const ASSET_PATH_RE = /\/api\/(?:images\/[a-zA-Z0-9_-]+\/raw|files\/[a-zA-Z0-9_-]+\/download)/g;

function stripMarkdownCode(text: string): string {
  // 先移除围栏代码块（``` 或 ~~~），再移除行内反引号代码，防止示例代码里的路径进入下载队列。
  const withoutFences = text.replace(
    /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g,
    "$1",
  );
  return withoutFences.replace(/`[^`\n]+`/g, "");
}

function collectFromStrings(value: unknown, found: Set<string>) {
  if (typeof value === "string") {
    for (const match of value.match(ASSET_PATH_RE) || []) found.add(match);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFromStrings(item, found);
    return;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectFromStrings(entry, found);
    }
  }
}

function collectFromDocument(node: unknown, found: Set<string>) {
  if (Array.isArray(node)) {
    for (const child of node) collectFromDocument(child, found);
    return;
  }
  if (!node || typeof node !== "object") return;
  const current = node as {
    type?: unknown;
    attrs?: unknown;
    marks?: Array<{ type?: unknown; attrs?: unknown }>;
    text?: unknown;
    content?: unknown;
  };
  if (current.type === "codeBlock") return;
  const hasCodeMark = Array.isArray(current.marks) && current.marks.some((m) => m?.type === "code");
  if (hasCodeMark) return;
  if (current.attrs) collectFromStrings(current.attrs, found);
  if (Array.isArray(current.marks)) {
    for (const mark of current.marks) {
      if (mark?.attrs) collectFromStrings(mark.attrs, found);
    }
  }
  if (typeof current.text === "string") {
    for (const match of stripMarkdownCode(current.text).match(ASSET_PATH_RE) || []) {
      found.add(match);
    }
  }
  if (current.content) collectFromDocument(current.content, found);
}

// Sync replaces snapshots on commit. Never cache a mutable draft or the set of downloaded files.
const paths = new WeakMap<Row["value"], string[]>();
export function references(row: Row) {
  if (row.bodyDeferred) {
    const present = new Set(row.files.map((f) => f.path));
    return (row.deferredAssetRefs || []).filter((path) => !present.has(path));
  }
  const cacheable = row.base?.version === row.value.version && !!row.value.version && !row.dirty;
  let links = cacheable ? paths.get(row.value) : undefined;
  if (!links) {
    const found = new Set<string>();
    if (typeof row.value.body === "string" && row.value.body) {
      for (const match of stripMarkdownCode(row.value.body).match(ASSET_PATH_RE) || []) {
        found.add(match);
      }
    }
    if (typeof row.value.rich?.markdown === "string" && row.value.rich.markdown) {
      for (const match of stripMarkdownCode(row.value.rich.markdown).match(ASSET_PATH_RE) || []) {
        found.add(match);
      }
    }
    if (row.value.rich?.document) {
      collectFromDocument(row.value.rich.document, found);
    }
    links = [...found];
    if (cacheable) paths.set(row.value, links);
  }
  const present = new Set(row.files.map((f) => f.path));
  return links.filter((path) => !present.has(path));
}

// One network read per path. Keep all currently authorized references for the local commit.
export function attachmentQueue(rows: Row[], pins: string[]) {
  const missing = new Map<string, string[]>();
  for (const row of rows) {
    if (
      row.deleted ||
      (row.deadline && row.deadline <= seconds()) ||
      !["doc", "note", "task", "project"].includes(row.value.kind)
    )
      continue;
    for (const path of references(row)) {
      if (
        !path.startsWith("/api/images/") &&
        !pins.includes(row.value.parent || row.value.id)
      )
        continue;
      const keys = missing.get(path) || [];
      keys.push(row.key);
      missing.set(path, keys);
    }
  }
  return missing;
}

export const ASSET_BACKOFF_SECONDS = [60, 300, 1800] as const;
export const MAX_TRANSIENT_ASSET_ATTEMPTS = 4;

export type AssetFailure = {
  attempts: number;
  permanent: boolean;
  reason: string;
  lastErrorAt: number;
  nextRetryAt: number;
  ignored?: boolean;
};

export type AssetFailureMap = Record<string, AssetFailure>;

export type AssetSource = {
  key: string;
  kind: Kind;
  title: string;
};

export type AssetIssue = {
  path: string;
  failure: AssetFailure;
  keys: string[];
  sources: AssetSource[];
};

export function classifyAssetError(error: unknown): { permanent: boolean; reason: string } {
  const raw = String(error ?? "").trim();
  const lower = raw.toLowerCase();
  if (/\b404\b|\b410\b|附件不存在|not found/i.test(raw)) {
    return { permanent: true, reason: "远端附件不存在（可能已删除）" };
  }
  if (/\b403\b|无权访问|forbidden/i.test(raw)) {
    return { permanent: true, reason: "无权访问该附件" };
  }
  if (/\b400\b|附件地址无效|bad request/i.test(raw)) {
    return { permanent: true, reason: "附件地址无效" };
  }
  if (/附件不可用/.test(raw)) {
    return { permanent: true, reason: "附件不可用" };
  }
  if (/\b401\b|会话过期|重新登录|unauthorized/i.test(raw)) {
    return { permanent: false, reason: "会话已过期，重新登录后重试" };
  }
  if (/超时|timeout|timed out/i.test(raw)) {
    return { permanent: false, reason: "下载超时" };
  }
  if (/\b429\b|too many requests/i.test(lower)) {
    return { permanent: false, reason: "请求过于频繁，稍后重试" };
  }
  if (/\b5\d{2}\b|服务端返回错误/.test(raw)) {
    return { permanent: false, reason: "服务端暂时异常" };
  }
  if (/网络连接失败|error sending request|网络不可用|连接失败|network/i.test(raw)) {
    return { permanent: false, reason: "网络连接失败" };
  }
  return {
    permanent: false,
    reason: raw ? raw.slice(0, 80) : "下载失败",
  };
}

export function recordAssetFailure(
  map: AssetFailureMap,
  path: string,
  error: unknown,
  now = seconds(),
): AssetFailureMap {
  const prev = map[path];
  const { permanent, reason } = classifyAssetError(error);
  const attempts = (prev?.attempts || 0) + 1;
  const exhausted = permanent || attempts >= MAX_TRANSIENT_ASSET_ATTEMPTS;
  const delay = ASSET_BACKOFF_SECONDS[Math.min(attempts - 1, ASSET_BACKOFF_SECONDS.length - 1)];
  return {
    ...map,
    [path]: {
      attempts,
      permanent,
      reason,
      lastErrorAt: now,
      nextRetryAt: exhausted ? 0 : now + delay,
      ignored: false,
    },
  };
}

export function clearTransientFailures(map: AssetFailureMap): AssetFailureMap {
  const next: AssetFailureMap = {};
  for (const [path, entry] of Object.entries(map)) {
    if (entry.ignored || entry.permanent) {
      next[path] = entry;
    }
  }
  return next;
}

export function pruneAssetFailures(map: AssetFailureMap, activePaths: Set<string>): AssetFailureMap {
  const next: AssetFailureMap = {};
  for (const [path, entry] of Object.entries(map)) {
    if (activePaths.has(path)) {
      next[path] = entry;
    }
  }
  return next;
}

export function parsePersistedFailures(raw: string | null | undefined): AssetFailureMap {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const next: AssetFailureMap = {};
    for (const [path, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!path.startsWith("/api/") || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Partial<AssetFailure>;
      if (typeof item.reason !== "string" || typeof item.attempts !== "number") continue;
      const permanent = Boolean(item.permanent);
      const ignored = Boolean(item.ignored);
      const attempts = Math.max(1, Math.floor(item.attempts));
      if (!permanent && !ignored && attempts < MAX_TRANSIENT_ASSET_ATTEMPTS) continue;
      next[path] = {
        attempts,
        permanent,
        reason: item.reason.slice(0, 80),
        lastErrorAt: typeof item.lastErrorAt === "number" ? item.lastErrorAt : 0,
        nextRetryAt: 0,
        ignored,
      };
    }
    return next;
  } catch {
    return {};
  }
}

export function serializePersistedFailures(map: AssetFailureMap): string {
  const persisted: AssetFailureMap = {};
  for (const [path, entry] of Object.entries(map)) {
    if (entry.permanent || entry.ignored || entry.attempts >= MAX_TRANSIENT_ASSET_ATTEMPTS) {
      persisted[path] = {
        attempts: entry.attempts,
        permanent: entry.permanent,
        reason: entry.reason,
        lastErrorAt: entry.lastErrorAt,
        nextRetryAt: 0,
        ignored: Boolean(entry.ignored),
      };
    }
  }
  return JSON.stringify(persisted);
}

export function planAttachments(
  rows: Row[],
  pins: string[],
  failures: AssetFailureMap,
  now = seconds(),
): {
  due: [string, string[]][];
  retrying: AssetIssue[];
  failed: AssetIssue[];
  ignoredCount: number;
  allPaths: Set<string>;
} {
  const queue = attachmentQueue(rows, pins);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const due: [string, string[]][] = [];
  const retrying: AssetIssue[] = [];
  const failed: AssetIssue[] = [];
  let ignoredCount = 0;

  for (const [path, keys] of queue.entries()) {
    const failure = failures[path];
    if (!failure) {
      due.push([path, keys]);
      continue;
    }
    if (failure.ignored) {
      ignoredCount++;
      continue;
    }
    const sources: AssetSource[] = [];
    for (const key of keys) {
      const row = byKey.get(key);
      if (row) {
        sources.push({
          key: row.key,
          kind: row.value.kind,
          title: row.value.title || "未命名",
        });
      }
    }
    const issue: AssetIssue = { path, failure, keys, sources };
    if (failure.permanent || failure.attempts >= MAX_TRANSIENT_ASSET_ATTEMPTS || failure.nextRetryAt <= 0) {
      failed.push(issue);
      continue;
    }
    if (failure.nextRetryAt <= now) {
      due.push([path, keys]);
    } else {
      retrying.push(issue);
    }
  }

  return {
    due,
    retrying,
    failed,
    ignoredCount,
    allPaths: new Set(queue.keys()),
  };
}
