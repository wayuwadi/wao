export const labels = {
  note: "小记",
  kb: "知识库",
  doc: "文档",
  project: "项目",
  task: "任务",
  drawing: "草图",
  ai: "AI 草稿",
};
export type Kind = keyof typeof labels;
export type DrawingEngine = "excalidraw" | "drawio";
export const EMPTY_EXCALIDRAW_SCENE = JSON.stringify({
  type: "excalidraw",
  version: 2,
  elements: [],
  files: {},
  appState: {},
});
export const EMPTY_DRAWIO_SCENE =
  '{"type":"wao-drawio","version":1,"xml":"<mxfile host=\\"wao\\" compressed=\\"false\\"><diagram id=\\"page-1\\" name=\\"Page-1\\"><mxGraphModel><root><mxCell id=\\"0\\"/><mxCell id=\\"1\\" parent=\\"0\\"/></root></mxGraphModel></diagram></mxfile>","previewSvg":"","previewPng":"","stats":{"nodeCount":0,"edgeCount":0,"pageCount":1},"extractedText":[],"appState":{"viewBackgroundColor":"#ffffff"},"elements":[],"files":{}}';

export function normalizeDrawingEngine(
  engine?: unknown,
  sceneJson?: string | null,
): DrawingEngine {
  if (engine === "drawio") return "drawio";
  if (engine === "excalidraw") return "excalidraw";
  if (typeof sceneJson === "string" && sceneJson.includes('"wao-drawio"')) {
    try {
      const parsed = JSON.parse(sceneJson) as { type?: unknown };
      if (parsed?.type === "wao-drawio") return "drawio";
    } catch {
      /* ignore invalid JSON */
    }
  }
  return "excalidraw";
}

export const DRAWIO_SERVER_DROP_BLOCKED = "云端服务尚未支持 Draw.io 更新，本机修改已保留";

const VOLATILE_MXFILE_ATTRS = new Set([
  "modified",
  "etag",
  "agent",
  "useragent",
  "version",
  "host",
  "editor",
  "type",
]);

function canonicalizeDrawioXml(xml: string): string {
  const trimmed = xml.trim();
  if (!trimmed) return "";
  const openMatch = /^<mxfile(\s[^>]*?)?(\/?)>/i.exec(trimmed);
  if (!openMatch) return trimmed;
  const rawAttrs = openMatch[1] ?? "";
  const selfClosing = openMatch[2] ?? "";
  const attrs: Array<[string, string]> = [];
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(rawAttrs)) !== null) {
    const name = m[1]!;
    if (VOLATILE_MXFILE_ATTRS.has(name.toLowerCase())) continue;
    attrs.push([name, m[2] ?? m[3] ?? ""]);
  }
  attrs.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()) || a[0].localeCompare(b[0]));
  const serializedAttrs = attrs.map(([k, v]) => ` ${k}="${v}"`).join("");
  return `<mxfile${serializedAttrs}${selfClosing}>${trimmed.slice(openMatch[0].length)}`;
}

function sameDrawioSceneBody(left?: string | null, right?: string | null): boolean {
  if ((left ?? "") === (right ?? "")) return true;
  if (!left || !right) return false;
  try {
    const a = JSON.parse(left) as Record<string, any>;
    const b = JSON.parse(right) as Record<string, any>;
    if (a?.type !== "wao-drawio" || b?.type !== "wao-drawio") return false;
    return (
      canonicalizeDrawioXml(typeof a.xml === "string" ? a.xml : "") ===
        canonicalizeDrawioXml(typeof b.xml === "string" ? b.xml : "") &&
      (typeof a.previewSvg === "string" ? a.previewSvg : "") ===
        (typeof b.previewSvg === "string" ? b.previewSvg : "") &&
      (typeof a.previewPng === "string" ? a.previewPng : "") ===
        (typeof b.previewPng === "string" ? b.previewPng : "") &&
      (a.appState?.viewBackgroundColor ?? "#ffffff") ===
        (b.appState?.viewBackgroundColor ?? "#ffffff")
    );
  } catch {
    return false;
  }
}

export function emptyDrawingScene(engine: DrawingEngine = "excalidraw"): string {
  return engine === "drawio" ? EMPTY_DRAWIO_SCENE : EMPTY_EXCALIDRAW_SCENE;
}

export type Item = {
  id: string;
  kind: Kind;
  title: string;
  body: string | null;
  shared: boolean;
  engine?: DrawingEngine;
  version?: string;
  parent?: string | null;
  folder?: string | null;
  status?: string | null;
  due?: string | null;
  rich?: { version: number; document: object | null; markdown: string } | null;
};
export type Change = {
  operation: string;
  value: Item;
  base?: Item;
  deleted?: boolean;
};
export type Row = {
  // Stored with the encrypted record and subject to the same access lease.
  // Never part of a sync operation, a task envelope or the search index.
  copies?: LocalCopy[];
  web?: Record<string, any>;
  key: string;
  value: Item;
  base?: Item;
  deadline: number;
  files: { name: string; hash: string; path?: string }[];
  refresh?: boolean;
  dirty?: boolean;
  deleted?: boolean;
  taskFlight?: { operation: string; task: Record<string, any> };
  flight?: Change;
  conflict?: Item | null;
  blocked?: string;
  purge?: boolean;
  // Local-first drawing saves can advance row.web.revision multiple times before
  // a single sync/push + sync/pull converges it back to the server revision.
  // Preserve the previous local revision only on self-convergence so an editor
  // still holding that local revision is not falsely rejected as a 409 conflict.
  syncedFromRevision?: number;
  // Local-first doc/note saves can advance row.web.rev multiple times before
  // a single sync/push + sync/pull (or outbox PATCH) converges it back to the
  // server rev. Preserve the previous local rev only on self-convergence so an
  // editor still holding that local rev is not falsely rejected as a 409 conflict.
  syncedFromRev?: number;
  // Set on clean snapshots dehydrated by Rust or post-commit slimming to keep
  // multi-GB SQLite payloads out of WebKit memory until opened on demand.
  bodyDeferred?: boolean;
  deferredAssetRefs?: string[];
};

export const OVERSIZED_NOTE_DEFER_BYTES = 256 * 1024;
const NOTE_PREVIEW_MAX_CHARS = 500;
const DEFERRED_ASSET_PATH_RE = /\/api\/(?:images\/[a-zA-Z0-9_-]+\/raw|files\/[a-zA-Z0-9_-]+\/download)/g;
const BASE64_DATA_URL_RE = /data:[a-zA-Z0-9/+.-]+;base64,[A-Za-z0-9+/=]+/g;

function stripBase64DataUrls(text: string): string {
  return text.includes(";base64,") ? text.replace(BASE64_DATA_URL_RE, "") : text;
}

function stripMarkdownCodeForRefs(text: string): string {
  const withoutFences = text.replace(
    /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g,
    "$1",
  );
  return withoutFences.replace(/`[^`\n]+`/g, "");
}

function collectDeferredAssetStrings(value: unknown, found: Set<string>) {
  if (typeof value === "string") {
    for (const match of value.match(DEFERRED_ASSET_PATH_RE) || []) found.add(match);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDeferredAssetStrings(item, found);
    return;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectDeferredAssetStrings(entry, found);
    }
  }
}

function collectDeferredAssetDoc(node: unknown, found: Set<string>) {
  if (Array.isArray(node)) {
    for (const child of node) collectDeferredAssetDoc(child, found);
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
  if (Array.isArray(current.marks) && current.marks.some((m) => m?.type === "code")) return;
  if (current.attrs) collectDeferredAssetStrings(current.attrs, found);
  if (Array.isArray(current.marks)) {
    for (const mark of current.marks) {
      if (mark?.attrs) collectDeferredAssetStrings(mark.attrs, found);
    }
  }
  if (typeof current.text === "string") {
    for (const match of stripMarkdownCodeForRefs(current.text).match(DEFERRED_ASSET_PATH_RE) || []) {
      found.add(match);
    }
  }
  if (current.content) collectDeferredAssetDoc(current.content, found);
}

function extractDeferredAssetRefs(row: Row): string[] {
  const found = new Set<string>();
  if (typeof row.value.body === "string" && row.value.body) {
    for (const match of stripMarkdownCodeForRefs(row.value.body).match(DEFERRED_ASSET_PATH_RE) || []) {
      found.add(match);
    }
  }
  if (typeof row.value.rich?.markdown === "string" && row.value.rich.markdown) {
    for (const match of stripMarkdownCodeForRefs(row.value.rich.markdown).match(DEFERRED_ASSET_PATH_RE) || []) {
      found.add(match);
    }
  }
  if (row.value.rich?.document) {
    collectDeferredAssetDoc(row.value.rich.document, found);
  }
  for (const f of row.files || []) {
    if (f?.path) found.add(f.path);
  }
  return [...found].sort().slice(0, 500);
}

function extractPlainPreviewFromDoc(node: unknown, out: string[], remaining: { count: number }) {
  if (remaining.count <= 0 || !node) return;
  if (Array.isArray(node)) {
    for (const child of node) {
      extractPlainPreviewFromDoc(child, out, remaining);
      if (remaining.count <= 0) break;
    }
    return;
  }
  if (typeof node !== "object") return;
  const current = node as { type?: unknown; text?: unknown; content?: unknown };
  if (typeof current.text === "string") {
    const clean = stripBase64DataUrls(current.text);
    const slice = clean.slice(0, remaining.count);
    out.push(slice);
    remaining.count -= slice.length;
    return;
  }
  if (current.type === "hardBreak") {
    out.push("\n");
    remaining.count -= 1;
    return;
  }
  if (current.content) {
    extractPlainPreviewFromDoc(current.content, out, remaining);
    if (
      remaining.count > 0 &&
      (current.type === "paragraph" || current.type === "heading" || current.type === "listItem")
    ) {
      out.push("\n");
      remaining.count -= 1;
    }
  }
}

function estimateRowHeavyBytes(row: Row): number {
  let total = (row.value.body?.length ?? 0) + (row.base?.body?.length ?? 0);
  if (row.value.rich) total += JSON.stringify(row.value.rich).length;
  if (row.web?.content) total += JSON.stringify(row.web.content).length;
  if (Array.isArray(row.web?.blocks) && row.web.blocks.length) {
    total += JSON.stringify(row.web.blocks).length;
  }
  if (typeof row.web?.sceneJson === "string") total += row.web.sceneJson.length;
  return total;
}

export function dehydrateCleanRow(row: Row): Row {
  if (row.bodyDeferred) return row;
  if (
    row.dirty ||
    row.deleted ||
    row.purge ||
    row.flight ||
    row.taskFlight ||
    row.conflict ||
    row.blocked ||
    (row.copies?.length ?? 0) > 0
  ) {
    return row;
  }
  const kind = row.value.kind;
  if (kind !== "doc" && kind !== "drawing" && kind !== "note") return row;
  const hasHeavyPayload =
    Boolean(row.value.body) ||
    row.value.rich != null ||
    row.web?.content != null ||
    (Array.isArray(row.web?.blocks) && row.web.blocks.length > 0) ||
    Boolean(row.web?.sceneJson) ||
    Boolean(row.base?.body) ||
    row.base?.rich != null;
  if (!hasHeavyPayload) return row;
  if (kind === "note" && estimateRowHeavyBytes(row) <= OVERSIZED_NOTE_DEFER_BYTES) {
    return row;
  }

  let nextBody = "";
  let nextEngine = row.value.engine;
  let nextWeb = row.web ? { ...row.web } : undefined;
  if (kind === "drawing") {
    nextEngine = normalizeDrawingEngine(row.web?.engine ?? row.value.engine, row.value.body ?? row.web?.sceneJson);
    if (nextWeb) nextWeb.engine = nextEngine;
  } else if (kind === "note") {
    const parts: string[] = [];
    if (row.value.rich?.document) {
      extractPlainPreviewFromDoc(row.value.rich.document, parts, { count: NOTE_PREVIEW_MAX_CHARS });
    }
    const rawPreview = parts.join("").trim() || stripBase64DataUrls(row.value.rich?.markdown || row.value.body || "");
    nextBody = rawPreview.slice(0, NOTE_PREVIEW_MAX_CHARS);
  }

  if (nextWeb) {
    delete nextWeb.content;
    delete nextWeb.blocks;
    delete nextWeb.sceneJson;
  }
  const deferredAssetRefs = kind === "drawing" ? [] : extractDeferredAssetRefs(row);
  const nextValue: Item = {
    ...row.value,
    body: nextBody,
    rich: null,
    ...(kind === "drawing" && nextEngine ? { engine: nextEngine } : {}),
  };
  const nextBase = row.base
    ? {
        ...row.base,
        body: "",
        rich: null,
        ...(kind === "drawing" && nextEngine ? { engine: nextEngine } : {}),
      }
    : undefined;
  return {
    ...row,
    value: nextValue,
    ...(nextBase ? { base: nextBase } : {}),
    ...(nextWeb ? { web: nextWeb } : {}),
    bodyDeferred: true,
    ...(deferredAssetRefs.length ? { deferredAssetRefs } : {}),
  };
}
type LocalCopy = Pick<Row, "value" | "web" | "files" | "deleted"> & { savedAt: number };
export type Page = {
  web?: Record<string, Record<string, any>>;
  items: Item[];
  renewed?: Row[];
  removed: string[];
  more: boolean;
  total: number;
};
export type Receipt = {
  shared?: boolean;
  operation: string;
  id: string;
  version: string;
  folder?: string;
  error?: string;
};
export const uid = () => crypto.randomUUID().replaceAll("-", "");
export const seconds = () => Math.floor(Date.now() / 1000);
export const lease = (v: Item) => (v.shared ? seconds() + 604800 : 0);
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
export function create(
  kind: Kind,
  parent?: Row,
  options?: { engine?: DrawingEngine; sceneJson?: string },
): Row {
  const key = uid();
  const drawingEngine =
    kind === "drawing"
      ? normalizeDrawingEngine(options?.engine, options?.sceneJson)
      : undefined;
  const drawingBody =
    kind === "drawing"
      ? typeof options?.sceneJson === "string" && options.sceneJson.length > 0
        ? options.sceneJson
        : emptyDrawingScene(drawingEngine)
      : "";
  const value: Item = {
    kind,
    id: "local-" + key,
    title: "未命名" + labels[kind],
    body: drawingBody,
    shared: !!parent?.value.shared,
    ...(drawingEngine ? { engine: drawingEngine } : {}),
    parent: parent?.value.id,
    folder: parent?.value.folder,
    status: kind === "task" ? "待办" : null,
  };
  if (kind === "task" && parent?.value.kind === "task") {
    value.parent = parent.value.parent;
    value.folder = parent.value.id;
  }
  return {
    key,
    value,
    ...(drawingEngine ? { web: { engine: drawingEngine } } : {}),
    deadline: parent?.deadline || 0,
    dirty: true,
    files: [],
  };
}
export function outgoing(row: Row): Change {
  return (
    row.flight ||
    clone({
      operation: uid(),
      value: row.value,
      base: row.base,
      deleted: row.deleted,
    })
  );
}
export function acknowledge(rows: Row[], row: Row, receipt: Receipt): Row[] {
  const op = row.flight;
  if (!op || receipt.operation !== op.operation)
    throw Error("回执与原操作不匹配");
  if (op.deleted) return [{ ...row, purge: true }];
  // 旧版服务端（未部署 V255）的 DrawingFileService.sameScene 仅比较 elements/appState/files，
  // 对 wao-drawio 信封恒返回 true 并静默丢弃更新（version 不变）。拦截此类假成功，
  // 防止后续 sync/pull 用远端旧空白画布覆盖本机最新 Draw.io 图形。
  if (
    op.value.kind === "drawing" &&
    op.base?.version &&
    receipt.version === op.base.version &&
    normalizeDrawingEngine(op.value.engine ?? row.web?.engine, op.value.body) === "drawio"
  ) {
    const titleChanged = op.value.title !== op.base.title;
    const bodyChanged = !sameDrawioSceneBody(op.base.body, op.value.body);
    if (titleChanged || bodyChanged) {
      return [
        {
          ...row,
          dirty: true,
          flight: undefined,
          blocked: DRAWIO_SERVER_DROP_BLOCKED,
        },
      ];
    }
  }
  const shared = receipt.shared ?? row.value.shared;
  const base = {
    ...op.value,
    shared,
    id: receipt.id,
    folder: receipt.folder,
    version: receipt.version,
  };
  const dirty =
    JSON.stringify(row.value) !== JSON.stringify(op.value) || !!row.deleted;
  // Force a canonical re-read after server field merges and server-side defaults.
  const result: Row = {
    ...row,
    base,
    deadline: lease(base),
    value: {
      ...row.value,
      shared,
      id: receipt.id,
      folder: receipt.folder,
      version: receipt.version,
    },
    dirty,
    flight: undefined,
    blocked: undefined,
    conflict: undefined,
  };
  result.refresh = !dirty;
  const children = rows.filter(
    (r) =>
      op.value.id.startsWith("local-") &&
      (r.value.parent === op.value.id ||
        r.value.folder === op.value.id ||
        r.web?.project === op.value.id ||
        r.web?.kbId === op.value.id ||
        r.web?.folderId === op.value.id),
  );
  return [
    result,
    ...children.map((r) => {
      const nextParent =
        r.value.parent === op.value.id ? receipt.id : r.value.parent;
      const nextFolder =
        r.value.folder === op.value.id
          ? receipt.id
          : r.value.kind === "doc" && r.value.parent === op.value.id
            ? (receipt.folder ?? r.value.folder)
            : r.value.folder;
      const nextWeb = r.web
        ? {
            ...r.web,
            ...(r.web.project === op.value.id ? { project: receipt.id } : {}),
            ...(r.web.kbId === op.value.id ? { kbId: receipt.id } : {}),
            ...(r.web.folderId === op.value.id
              ? { folderId: receipt.id }
              : r.value.kind === "doc" &&
                  r.value.parent === op.value.id &&
                  receipt.folder
                ? { folderId: receipt.folder }
                : {}),
          }
        : r.web;
      return {
        ...r,
        value: {
          ...r.value,
          parent: nextParent,
          folder: nextFolder,
        },
        ...(nextWeb !== r.web ? { web: nextWeb } : {}),
      };
    }),
  ];
}

export function cascadeAliasesInRows(
  rows: Row[],
  aliases: Record<string, string>,
  realAccount = true,
): Row[] {
  if (!Object.keys(aliases).length) return [];
  const resolve = (id: string | null | undefined): string | null | undefined =>
    id && aliases[id] ? aliases[id] : id;
  const changed: Row[] = [];
  for (const row of rows) {
    if (row.value.id in aliases) continue;
    let mutated = false;
    const nextValue = { ...row.value };
    const nextParent = resolve(row.value.parent);
    if (nextParent !== row.value.parent) {
      nextValue.parent = nextParent;
      mutated = true;
    }
    const nextFolder = resolve(row.value.folder);
    if (nextFolder !== row.value.folder) {
      nextValue.folder = nextFolder;
      mutated = true;
    }
    let nextWeb = row.web;
    if (row.web) {
      const patchedWeb: Record<string, any> = { ...row.web };
      let webMutated = false;
      if (typeof row.web.project === "string" && aliases[row.web.project]) {
        patchedWeb.project = aliases[row.web.project];
        webMutated = true;
      }
      if (typeof row.web.kbId === "string" && aliases[row.web.kbId]) {
        patchedWeb.kbId = aliases[row.web.kbId];
        webMutated = true;
      }
      if (typeof row.web.folderId === "string" && aliases[row.web.folderId]) {
        patchedWeb.folderId = aliases[row.web.folderId];
        webMutated = true;
      }
      if (row.value.kind === "kb" && Array.isArray(row.web.folders)) {
        let foldersMutated = false;
        const nextFolders = row.web.folders.map((folder: Record<string, any>) => {
          const folderId =
            typeof folder.id === "string" && aliases[folder.id]
              ? aliases[folder.id]
              : folder.id;
          const docs = Array.isArray(folder.docs)
            ? folder.docs.map((docId: string) => aliases[docId] ?? docId)
            : folder.docs;
          if (
            folderId !== folder.id ||
            (Array.isArray(folder.docs) &&
              docs.some((docId: string, i: number) => docId !== folder.docs[i]))
          ) {
            foldersMutated = true;
            return { ...folder, id: folderId, docs };
          }
          return folder;
        });
        if (foldersMutated) {
          patchedWeb.folders = nextFolders;
          webMutated = true;
        }
      }
      if (row.value.kind === "kb" && row.web.directory && typeof row.web.directory === "object") {
        let dirMutated = false;
        const rewriteNode = (node: unknown) => {
          if (typeof node !== "string") return node;
          for (const [localId, remoteId] of Object.entries(aliases)) {
            if (node === `f:${localId}`) return `f:${remoteId}`;
            if (node === `d:${localId}`) return `d:${remoteId}`;
          }
          return node;
        };
        const nextDir: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row.web.directory)) {
          const nk = rewriteNode(k) as string;
          const nv = rewriteNode(v);
          if (nk !== k || nv !== v) dirMutated = true;
          nextDir[nk] = nv;
        }
        if (dirMutated) {
          patchedWeb.directory = nextDir;
          webMutated = true;
        }
        if (Array.isArray(row.web.directoryOrder)) {
          let orderMutated = false;
          const nextOrder = row.web.directoryOrder.map((entry: unknown) => {
            const rewritten = rewriteNode(entry);
            if (rewritten !== entry) orderMutated = true;
            return rewritten;
          });
          if (orderMutated) {
            patchedWeb.directoryOrder = nextOrder;
            webMutated = true;
          }
        }
      }
      if (webMutated) {
        nextWeb = patchedWeb;
        mutated = true;
      }
    }
    if (!mutated) continue;
    const nextRow: Row = {
      ...row,
      value: nextValue,
      ...(nextWeb !== row.web ? { web: nextWeb } : {}),
    };
    if (
      row.value.kind === "task" &&
      nextValue.parent &&
      nextValue.parent !== row.value.parent &&
      !nextValue.parent.startsWith("local-") &&
      realAccount
    ) {
      nextRow.value = { ...nextValue, shared: true };
      nextRow.deadline = nextRow.deadline || seconds() + 604800;
      if (nextRow.blocked === "任务未获确认") {
        nextRow.blocked = undefined;
      }
    }
    changed.push(nextRow);
  }
  return changed;
}
export function needsConflictPull(row: Row) {
  return !!row.dirty && row.blocked === "版本冲突";
}

// Rich text and its markdown are one field. Never infer a full task update
// from its projection, or replay a deletion or permission change on a new base.
function mergeDraft(old: Row, fresh: Row): Row | undefined {
  const { value, base } = old;
  const remote = fresh.value;
  if (!base?.version || !remote.version || old.deleted ||
      !["note", "doc", "drawing", "project"].includes(value.kind)) return;
  for (const key of ["shared", "parent", "folder", "status", "due"] as const) {
    if ((value[key] ?? null) !== (base[key] ?? null) ||
        (remote[key] ?? null) !== (base[key] ?? null)) return;
  }
  if (value.kind === "project") {
    // Project sync can write only name and goal. Preserve other offline
    // changes (including membership) as a copy instead of dropping them.
    if (!old.web || !fresh.web || !old.web.owner || !old.web.members || !old.web.visibility) return;
    const ignored = new Set(["name", "goal", "updated", "updatedAt", "created", "createdAt", "rev", "revision"]);
    for (const key of Object.keys(old.web)) {
      if (!ignored.has(key) && JSON.stringify(old.web[key]) !== JSON.stringify(fresh.web[key])) return;
    }
  }
  const sameBody = (a: Item, b: Item) => a.body === b.body &&
    JSON.stringify(a.rich ?? null) === JSON.stringify(b.rich ?? null);
  const localTitle = value.title !== base.title && value.title !== remote.title;
  const localBody = !sameBody(value, base) && !sameBody(value, remote);
  if ((localTitle && remote.title !== base.title) ||
      (localBody && !sameBody(remote, base))) return;
  if (!localTitle && !localBody && !old.files.some(f => !f.path)) return fresh;
  // A rejection against this exact base cannot be fixed by sending it again.
  if (remote.version === base.version) return;
  return {
    ...fresh,
    dirty: true,
    files: old.files,
    value: {
      ...remote,
      title: localTitle ? value.title : remote.title,
      body: localBody ? value.body : remote.body,
      rich: localBody ? value.rich : remote.rich,
    },
  };
}

// Safely 3-way merge disjoint task edits against a newer server editVersion.
// Returns undefined if both sides edited the same field or non-projected fields
// differ so genuine conflicts preserve a local copy and alert the user.
function mergeTaskDraft(old: Row, fresh: Row): Row | undefined {
  const { value, base } = old;
  const remote = fresh.value;
  if (
    value.kind !== "task" ||
    old.deleted ||
    !base ||
    !old.web ||
    !fresh.web ||
    !fresh.web.editVersion
  ) {
    return;
  }
  // A rejection against this exact editVersion cannot be fixed by sending it again.
  if (old.web.editVersion && fresh.web.editVersion === old.web.editVersion) return;
  for (const key of ["shared", "parent", "folder"] as const) {
    if (
      (value[key] ?? null) !== (base[key] ?? null) ||
      (remote[key] ?? null) !== (base[key] ?? null)
    ) {
      return;
    }
  }
  const extraFields = [
    "pr",
    "owner",
    "groupId",
    "waiting",
    "start",
    "startAt",
    "endAt",
    "schedulePeriod",
  ] as const;
  for (const key of extraFields) {
    if (JSON.stringify(old.web[key] ?? null) !== JSON.stringify(fresh.web[key] ?? null)) {
      return;
    }
  }
  const sameSubs =
    JSON.stringify(old.web.subs ?? []) === JSON.stringify(fresh.web.subs ?? []);
  const localSubs = !sameSubs;
  if (localSubs) {
    if (
      !old.web.subtaskVersion ||
      !fresh.web.subtaskVersion ||
      old.web.subtaskVersion !== fresh.web.subtaskVersion
    ) {
      return;
    }
  }
  const localTitle = value.title !== base.title && value.title !== remote.title;
  const remoteTitle = remote.title !== base.title;
  const localBody =
    (value.body ?? "") !== (base.body ?? "") &&
    (value.body ?? "") !== (remote.body ?? "");
  const remoteBody = (remote.body ?? "") !== (base.body ?? "");
  const localStatus =
    (value.status ?? null) !== (base.status ?? null) &&
    (value.status ?? null) !== (remote.status ?? null);
  const remoteStatus = (remote.status ?? null) !== (base.status ?? null);
  const localDue =
    (value.due ?? "") !== (base.due ?? "") &&
    (value.due ?? "") !== (remote.due ?? "");
  const remoteDue = (remote.due ?? "") !== (base.due ?? "");
  if (
    (localTitle && remoteTitle) ||
    (localBody && remoteBody) ||
    (localStatus && remoteStatus) ||
    (localDue && remoteDue)
  ) {
    return;
  }
  if (!localTitle && !localBody && !localStatus && !localDue && !localSubs) {
    return fresh;
  }
  const mergedValue: Item = {
    ...remote,
    title: localTitle ? value.title : remote.title,
    body: localBody ? value.body : remote.body,
    status: localStatus ? value.status : remote.status,
    due: localDue ? value.due : remote.due,
  };
  const mergedWeb: Record<string, any> = {
    ...clone(fresh.web),
    title: mergedValue.title,
    desc: mergedValue.body ?? "",
    status: mergedValue.status ?? "待办",
    due: mergedValue.due ?? "",
    ...(localStatus && old.web.completedAt !== undefined
      ? { completedAt: old.web.completedAt }
      : {}),
    ...(localSubs ? { subs: clone(old.web.subs) } : {}),
    localOperation: uid(),
  };
  return {
    ...fresh,
    dirty: true,
    blocked: undefined,
    conflict: undefined,
    taskFlight: undefined,
    files: old.files,
    value: mergedValue,
    web: mergedWeb,
  };
}

function resolveVersion(old: Row, fresh: Row): Row {
  const merged =
    old.value.kind === "task" ? mergeTaskDraft(old, fresh) : mergeDraft(old, fresh);
  if (merged) return merged;
  const { value, web, files, deleted } = old;
  return {
    ...fresh,
    copies: [{ value, web, files, deleted, savedAt: seconds() }, ...(old.copies || [])],
  };
}

export function reconcile(rows: Row[], kind: Kind, page: Page): Row[] {
  const local = [...rows, ...(page.renewed || [])].filter(
    (r) => r.value.kind === kind && (r.base || needsConflictPull(r)),
  );
  const byId = new Map(local.map((r) => [r.value.id, r]));
  const changes: Row[] = [];
  for (const id of page.removed) {
    const old = byId.get(id);
    if (!old) continue;
    if (!old.dirty) changes.push({ ...old, purge: true });
    else if (old.deadline)
      changes.push({
        ...old,
        deadline: -1,
        blocked: "权限待复核",
        conflict: undefined,
      });
    else changes.push({ ...old, conflict: null, blocked: "远端已删除或撤权" });
  }
  for (const item of page.items) {
    const old = byId.get(item.id);
    let serialized: string | undefined;
    const deadline = lease(item);
    const keepDraft = old && !needsConflictPull(old) && (
      old.blocked || old.base?.version === item.version || (kind === "task" && !old.deleted)
    );
    if (old?.dirty && (old.flight || old.taskFlight || keepDraft)) {
      changes.push({
        ...old,
        deadline,
        value: { ...old.value, shared: item.shared },
      });
      continue;
    }
    const freshWeb = page.web?.[item.id];
    const resolvedDrawingEngine =
      kind === "drawing"
        ? normalizeDrawingEngine(
            item.engine ?? freshWeb?.engine ?? old?.web?.engine ?? old?.value.engine,
            item.body,
          )
        : undefined;
    const normalizedItem: Item = resolvedDrawingEngine
      ? { ...item, engine: resolvedDrawingEngine }
      : item;
    const normalizedWeb =
      resolvedDrawingEngine && freshWeb
        ? { ...freshWeb, engine: resolvedDrawingEngine }
        : freshWeb;
    const selfConvergedDrawing =
      kind === "drawing" &&
      old &&
      !old.dirty &&
      old.base?.version === item.version;
    const prevLocalRev = selfConvergedDrawing
      ? Math.max(
          Number(old.web?.revision || 0),
          Number(old.syncedFromRevision || 0),
        )
      : 0;
    const nextRemoteRev = Number(normalizedWeb?.revision || 0);
    const syncedFromRevision =
      selfConvergedDrawing && nextRemoteRev > 0 && prevLocalRev > nextRemoteRev
        ? prevLocalRev
        : undefined;
    const selfConvergedDoc =
      (kind === "doc" || kind === "note") &&
      old &&
      !old.dirty &&
      old.base?.version === item.version;
    const prevLocalDocRev = selfConvergedDoc
      ? Math.max(Number(old.web?.rev || 0), Number(old.syncedFromRev || 0))
      : 0;
    const nextRemoteDocRev = Number(
      normalizedWeb?.rev || Number(item.version?.split(":")[0]) || 0,
    );
    const syncedFromRev =
      selfConvergedDoc && nextRemoteDocRev > 0 && prevLocalDocRev > nextRemoteDocRev
        ? prevLocalDocRev
        : undefined;
    const fresh: Row = {
      key: old?.key || uid(),
      copies: old?.copies,
      files: old?.files.filter(
        (f) => f.path ? (serialized ??= JSON.stringify(normalizedItem)).includes(f.path) : !old.dirty,
      ) || [],
      web: normalizedWeb,
      base: normalizedItem,
      value: normalizedItem,
      deadline,
      ...(syncedFromRevision !== undefined ? { syncedFromRevision } : {}),
      ...(syncedFromRev !== undefined ? { syncedFromRev } : {}),
    };
    changes.push(old?.dirty ? resolveVersion(old, fresh) : fresh);
  }
  return changes;
}

// A task may have been edited again while the previous frozen request was in flight.
export function taskEnvelope(row: Row) {
  if (row.taskFlight) return row.taskFlight;
  const { localOperation, ...task } = row.web!;
  if (!localOperation || task.id !== row.value.id)
    throw Error("缺少原始任务操作");
  return clone({
    operation: localOperation as string,
    task: {
      ...task,
      project: row.value.parent || "",
      parentTaskId: row.value.folder || null,
    },
  });
}
export function taskSaved(row: Row, saved: Record<string, any>): Row {
  const sent = row.taskFlight;
  if (!sent || !saved.editVersion || saved.id !== row.value.id)
    throw Error("任务回执无效，原操作已保留");
  const dirty = row.web?.localOperation !== sent.operation;
  const web = dirty
    ? {
        ...row.web,
        editVersion: saved.editVersion,
        subtaskVersion: saved.subtaskVersion,
        number: saved.number,
        createdBy: saved.createdBy,
        createdAt: saved.createdAt,
      }
    : saved;
  const base = {
    ...row.value,
    title: saved.title,
    body: saved.desc,
    status: saved.status,
    parent: saved.project,
    folder: saved.parentTaskId,
    due: saved.due,
    shared: !!saved.project,
    version: saved.editVersion,
  };
  return {
    ...row,
    web,
    taskFlight: undefined,
    base,
    value: dirty ? row.value : base,
    deadline: lease(base),
    dirty,
    refresh: true,
  };
}
