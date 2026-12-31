import { toRaw } from "vue";
import {
  clone,
  create,
  DRAWIO_SERVER_DROP_BLOCKED,
  emptyDrawingScene,
  normalizeDrawingEngine,
  seconds,
  uid,
  type Row,
  type Kind,
} from "./sync";
import type { LocalStore } from "./localStore";
import type {
  AxiosInstance,
  AxiosAdapter,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "../../../wao-web/node_modules/axios";

export type Account = {
  accountId: string;
  member: {
    id: string;
    name: string;
    initial: string;
    color: string;
    role: string;
  };
  identities: unknown[];
  createdAt: string;
};

export type Host = {
  open(args: object): Promise<Account>;
  localDrawings?(
    accountId: string,
    member: string,
  ): ReturnType<typeof import("./drawingCache").drawingCache> | undefined;
  cacheDrawingGroups?(
    index: import("../../../wao-web/src/types/drawingDirectory").DrawingGroupIndex,
  ): void;
  resumeLogin?(): Promise<Account | undefined>;
  lock(): Promise<void>;
  account?: Account;
  online: boolean;
  rows: Row[];
  preference(key: string, value?: string): Promise<string | null>;
  hasUnsaved?(key: string): boolean;
  persist(rows: Row[]): Promise<void>;
  hydrateRow?(key: string): Promise<Row | null>;
  replaceHydratedRow?(row: Row): void;
  readSearchDocs?(): Promise<Data[] | null>;
  offline: boolean;
  sync(): Promise<void>;
  localFirst?: boolean;
  canConnect?: boolean;
  domainStore?: LocalStore;
  ensureConnected?(): Promise<boolean>;
  evictMedia?(paths: string[]): Promise<void>;
};

type Data = Record<string, any>;
const kinds: Record<string, Kind[]> = {
  docs: ["doc", "note"],
  kbs: ["kb"],
  tasks: ["task"],
  projects: ["project"],
  drawings: ["drawing"],
};
const lists = [
  "/api/areas",
  "/api/kb-groups",
  "/api/docs/note-tags",
  "/api/docs/archived",
  "/api/files",
  "/api/images",
  "/api/reference-images",
  "/api/materials/files",
  "/api/materials/chat",
  "/api/materials/recent",
  "/api/task-labels",
  "/api/task-templates",
  "/api/doc-templates",
  "/api/favorites",
  "/api/vault",
  "/api/schedule",
  "/api/suggestions",
  "/api/goals",
  "/api/jobs",
];

const visible = (row: Row) =>
  !row.deleted && (!row.deadline || row.deadline > seconds());

function emptySpreadsheetContent() {
  return {
    version: 1,
    document: {
      type: "doc",
      content: [
        {
          type: "table",
          content: Array.from({ length: 20 }, () => ({
            type: "tableRow",
            content: Array.from({ length: 8 }, () => ({
              type: "tableCell",
              content: [{ type: "paragraph", content: [] }],
            })),
          })),
        },
      ],
    },
    markdown: "",
  };
}

function resolveAliasId(host: Host, id?: string | null): string | undefined {
  if (!id) return id ?? undefined;
  return host.domainStore?.resolveAlias(id) ?? id;
}

export async function upsertRemoteDocRow(
  host: Host,
  payload: Data,
  replaceLocalId?: string,
  options?: { selfConverged?: boolean },
): Promise<Row | null> {
  if (!payload || typeof payload !== "object" || typeof payload.id !== "string" || !payload.id) {
    return null;
  }
  const existing =
    host.rows.find(
      (r) =>
        !r.deleted &&
        (r.value.kind === "doc" || r.value.kind === "note") &&
        (r.value.id === payload.id || (replaceLocalId && r.value.id === replaceLocalId)),
    ) ?? null;
  const kind: Kind = payload.kbId === "kb-notes" ? "note" : "doc";
  const kb = host.rows.find(
    (r) => visible(r) && r.value.kind === "kb" && r.value.id === payload.kbId,
  );
  const member = host.account?.member.id || "";
  const owner = kind === "note" ? payload.author : kb?.web?.ownerId;
  const shared = !!owner && !!member && owner !== member;
  const rev = Number(payload.rev || 1);
  const prevLocalRev =
    options?.selfConverged && existing && !existing.dirty
      ? Math.max(Number(existing.web?.rev || 0), Number(existing.syncedFromRev || 0))
      : 0;
  const syncedFromRev =
    options?.selfConverged && existing && !existing.dirty && rev > 0 && prevLocalRev > rev
      ? prevLocalRev
      : undefined;
  const folder = payload.folderId ?? existing?.value.folder ?? null;
  const hasBody = payload.bodyLoaded !== false;
  const rich = hasBody
    ? (payload.content ?? existing?.value.rich ?? null)
    : (existing?.value.rich ?? payload.content ?? null);
  const body =
    (hasBody
      ? (payload.content?.markdown ??
        (Array.isArray(payload.blocks)
          ? payload.blocks.map((b: Data) => b.p || b.h || "").join("\n")
          : undefined))
      : undefined) ??
    existing?.value.body ??
    "";
  const remoteItem = {
    id: payload.id,
    kind,
    title: payload.title ?? existing?.value.title ?? "",
    body,
    shared,
    parent: payload.kbId ?? existing?.value.parent ?? null,
    folder,
    rich,
    version: `${rev}:${shared}:${folder ?? ""}`,
  };
  const nextRow: Row = {
    key: existing?.key || uid(),
    copies: existing?.copies,
    files: existing?.files || [],
    value: existing?.dirty ? { ...existing.value, id: payload.id, shared } : remoteItem,
    base: clone(remoteItem),
    web: existing?.dirty
      ? {
          ...(existing.web || {}),
          id: payload.id,
        }
      : {
          ...(existing?.web || {}),
          ...payload,
          id: payload.id,
          rev,
          ...(hasBody ? {} : existing?.web?.content ? { content: existing.web.content } : {}),
        },
    deadline: shared ? seconds() + 604800 : 0,
    dirty: !!existing?.dirty,
    ...(syncedFromRev !== undefined ? { syncedFromRev } : {}),
  };
  await host.persist([nextRow]);
  return nextRow;
}

function directoryParentsFromKbWeb(kbWeb: Data): Record<string, string> {
  const parents: Record<string, string> = {};
  const folders: Data[] = Array.isArray(kbWeb?.folders) ? kbWeb.folders : [];
  for (const folder of folders) {
    if (!folder?.id) continue;
    parents[`f:${folder.id}`] = "";
    const docs: string[] = Array.isArray(folder.docs) ? folder.docs : [];
    for (const docId of docs) {
      if (docId) parents[`d:${docId}`] = `f:${folder.id}`;
    }
  }
  const overrides: Record<string, string> =
    kbWeb?.directory && typeof kbWeb.directory === "object" ? kbWeb.directory : {};
  const order: string[] = Array.isArray(kbWeb?.directoryOrder) ? kbWeb.directoryOrder : [];
  if (order.length) {
    const ordered: Record<string, string> = {};
    for (const node of new Set([...order, ...Object.keys(parents)])) {
      if (!(node in parents)) continue;
      const parent = overrides[node];
      ordered[node] = parent !== undefined && (!parent || parent in parents) ? parent : parents[node]!;
    }
    return ordered;
  }
  for (const [node, parent] of Object.entries(overrides)) {
    if (node in parents && (!parent || parent in parents)) parents[node] = parent;
  }
  return parents;
}

function collectDirectorySubtreeKeys(parents: Record<string, string>, rootKey: string): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const [key, parent] of Object.entries(parents)) {
    const siblings = childrenByParent.get(parent);
    if (siblings) siblings.push(key);
    else childrenByParent.set(parent, [key]);
  }
  const subtree: string[] = [];
  const seen = new Set<string>();
  const stack = [rootKey];
  while (stack.length) {
    const current = stack.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    subtree.push(current);
    const children = childrenByParent.get(current) ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return subtree;
}

function folderOfDirectoryNode(node: string, parents: Record<string, string>): string | undefined {
  let cursor: string | undefined = parents[node];
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    if (cursor.startsWith("f:")) return cursor.slice(2);
    cursor = parents[cursor];
  }
  return undefined;
}

async function updateCachedFavoritesKb(
  host: Host,
  movedDocIds: string[],
  targetKbId: string,
): Promise<void> {
  if (!host.domainStore || !movedDocIds.length || !host.domainStore.has("favorites")) return;
  const movedSet = new Set(movedDocIds);
  const favorites = host.domainStore.get<Array<Record<string, any>>>("favorites") || [];
  let changed = false;
  const next = favorites.map((fav) => {
    if (fav?.type === "doc" && movedSet.has(fav.targetId) && fav.parentId !== targetKbId) {
      changed = true;
      return { ...fav, parentId: targetKbId };
    }
    return fav;
  });
  if (changed) {
    await host.domainStore.set("favorites", next);
  }
}

export async function applyRemoteDocMove(
  host: Host,
  payload: Data,
): Promise<{ docRow: Row | null; movedDocIds: string[] }> {
  if (!payload || typeof payload !== "object" || !payload.doc?.id) {
    return { docRow: null, movedDocIds: [] };
  }
  const movedDoc: Data = payload.doc;
  const targetKbData: Data | undefined = payload.targetKb;
  const sourceKbData: Data | undefined = payload.sourceKb;
  const targetKbId: string = targetKbData?.id || movedDoc.kbId;
  const movedDocIds: string[] = Array.isArray(payload.movedDocIds) && payload.movedDocIds.length
    ? payload.movedDocIds.filter((x: unknown): x is string => typeof x === "string" && !!x)
    : [movedDoc.id];
  const member = host.account?.member.id || "";
  const targetParents = targetKbData ? directoryParentsFromKbWeb(targetKbData) : {};
  const batch: Row[] = [];
  const touchedKeys = new Set<string>();

  const updateKbRow = (kbPayload?: Data) => {
    if (!kbPayload?.id) return;
    const existing = host.rows.find(
      (r) => !r.deleted && r.value.kind === "kb" && r.value.id === kbPayload.id,
    );
    if (!existing || touchedKeys.has(existing.key)) return;
    touchedKeys.add(existing.key);
    const copy = clone(existing);
    copy.web = {
      ...(copy.web || {}),
      ...kbPayload,
      id: kbPayload.id,
    };
    copy.value.folder = kbPayload.folders?.[0]?.id ?? copy.value.folder ?? null;
    copy.refresh = true;
    batch.push(copy);
  };
  updateKbRow(sourceKbData);
  updateKbRow(targetKbData);

  const targetOwner = targetKbData?.ownerId;
  const targetShared = !!targetOwner && !!member && targetOwner !== member;
  const targetDeadline = targetShared ? seconds() + 604800 : 0;

  for (const id of movedDocIds) {
    if (id === movedDoc.id) continue;
    const existing = host.rows.find(
      (r) => !r.deleted && r.value.kind === "doc" && r.value.id === id,
    );
    if (!existing || touchedKeys.has(existing.key)) continue;
    touchedKeys.add(existing.key);
    const copy = clone(existing);
    const newFolderId =
      folderOfDirectoryNode(`d:${id}`, targetParents) ??
      copy.value.folder ??
      movedDoc.folderId ??
      null;
    copy.value.parent = targetKbId;
    copy.value.folder = newFolderId;
    copy.value.shared = targetShared;
    copy.deadline = targetDeadline;
    copy.web = {
      ...(copy.web || {}),
      kbId: targetKbId,
      folderId: newFolderId,
    };
    copy.refresh = true;
    batch.push(copy);
  }

  const movedSet = new Set(movedDocIds);
  for (const row of host.rows) {
    if (row.deleted || row.value.kind !== "drawing" || touchedKeys.has(row.key)) continue;
    const linkedDocId = typeof row.web?.docId === "string" ? row.web.docId : undefined;
    const matchesDrawing =
      (linkedDocId && movedSet.has(linkedDocId)) ||
      (movedDoc.drawingId && row.value.id === movedDoc.drawingId);
    if (!matchesDrawing) continue;
    touchedKeys.add(row.key);
    const copy = clone(row);
    copy.value.parent = targetKbId;
    copy.value.shared = Boolean(targetKbId);
    copy.deadline = copy.value.shared ? seconds() + 604800 : 0;
    copy.web = {
      ...(copy.web || {}),
      kbId: targetKbId,
    };
    copy.refresh = true;
    batch.push(copy);
  }

  if (batch.length) {
    await host.persist(batch);
  }
  const docRow = await upsertRemoteDocRow(host, movedDoc, undefined, { selfConverged: true });
  await updateCachedFavoritesKb(host, movedDocIds, targetKbId);
  return { docRow, movedDocIds };
}

export async function upsertRemoteTaskRow(
  host: Host,
  payload: Data,
): Promise<Row | null> {
  if (!payload || typeof payload !== "object" || typeof payload.id !== "string" || !payload.id) {
    return null;
  }
  const existing =
    host.rows.find(
      (r) => !r.deleted && r.value.kind === "task" && r.value.id === payload.id,
    ) ?? null;
  const member = host.account?.member.id || "";
  const project = typeof payload.project === "string" && payload.project.trim() ? payload.project.trim() : null;
  const shared =
    Boolean(project) ||
    (!!payload.owner && !!member && payload.owner !== member) ||
    (Array.isArray(payload.sharedMembers) && payload.sharedMembers.length > 1);
  const remoteItem = {
    id: payload.id,
    kind: "task" as const,
    title: payload.title ?? existing?.value.title ?? "",
    body: payload.desc ?? existing?.value.body ?? "",
    status: payload.status ?? existing?.value.status ?? "待办",
    parent: project,
    folder: payload.parentTaskId ?? existing?.value.folder ?? null,
    rich: null,
    version: payload.editVersion || existing?.value.version || "remote",
    shared,
    due: payload.due || null,
  };
  const nextRow: Row = {
    key: existing?.key || uid(),
    copies: existing?.copies,
    files: existing?.files || [],
    value: existing?.dirty ? { ...existing.value, shared } : remoteItem,
    base: clone(remoteItem),
    web: existing?.dirty
      ? {
          ...(existing.web || {}),
          id: payload.id,
        }
      : {
          ...(existing?.web || {}),
          ...payload,
          id: payload.id,
        },
    deadline: shared ? seconds() + 604800 : 0,
    dirty: !!existing?.dirty,
    refresh: false,
  };
  await host.persist([nextRow]);
  return nextRow;
}

function buildQueryString(config: InternalAxiosRequestConfig): string {
  const rawUrl = config.url || "";
  const qIndex = rawUrl.indexOf("?");
  const params = new URLSearchParams(qIndex >= 0 ? rawUrl.slice(qIndex + 1) : "");
  if (config.params && typeof config.params === "object") {
    for (const [k, v] of Object.entries(config.params as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        params.delete(k);
        for (const item of v) params.append(k, String(item));
      } else {
        params.set(k, String(v));
      }
    }
  }
  return params.toString();
}

function normalizeHeaders(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === "x-wao-account-id" && typeof v === "string") {
      out["X-WAO-Account-Id"] = v;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export async function upsertRemoteDrawingRow(
  host: Host,
  payload: Data,
  options?: { forceClean?: boolean },
): Promise<Row | null> {
  if (!payload || typeof payload !== "object" || typeof payload.id !== "string" || !payload.id) {
    return null;
  }
  const resolvedId = resolveAliasId(host, payload.id) || payload.id;
  const existing =
    host.rows.find(
      (r) =>
        !r.deleted &&
        r.value.kind === "drawing" &&
        (r.value.id === resolvedId || r.value.id === payload.id),
    ) ?? null;
  const body = typeof payload.sceneJson === "string" ? payload.sceneJson : (existing?.value.body ?? "");
  const engine = normalizeDrawingEngine(payload.engine ?? existing?.web?.engine ?? existing?.value.engine, body);
  const revision = Number(payload.revision || existing?.web?.revision || 1);
  const shared = Boolean(payload.kbId);
  const keepLocalDirty = Boolean(existing?.dirty) && !options?.forceClean;
  const remoteItem = {
    id: payload.id,
    kind: "drawing" as const,
    title: payload.title ?? existing?.value.title ?? "",
    body,
    shared,
    engine,
    parent: payload.kbId ?? null,
    folder: null,
    rich: null,
    version: existing?.base?.version,
  };
  const nextRow: Row = {
    key: existing?.key || uid(),
    copies: existing?.copies,
    files: existing?.files || [],
    value: keepLocalDirty
      ? { ...existing!.value, id: payload.id, shared, engine }
      : remoteItem,
    base: existing?.base,
    web: keepLocalDirty
      ? {
          ...(existing?.web || {}),
          id: payload.id,
          engine,
        }
      : {
          ...(existing?.web || {}),
          ...payload,
          id: payload.id,
          engine,
          revision,
          sceneJson: body,
        },
    deadline: shared ? seconds() + 604800 : 0,
    dirty: keepLocalDirty,
    flight: keepLocalDirty ? existing?.flight : undefined,
    blocked: options?.forceClean ? undefined : existing?.blocked,
    conflict: options?.forceClean ? undefined : existing?.conflict,
    refresh: options?.forceClean || !keepLocalDirty,
  };
  await host.persist([nextRow]);
  return nextRow;
}

function hasHeaderFlag(headers: unknown, headerName: string): boolean {
  if (!headers || typeof headers !== "object") return false;
  const lower = headerName.toLowerCase();
  const getter = (headers as { get?: (name: string) => unknown }).get;
  if (typeof getter === "function") {
    const val = getter.call(headers, headerName);
    if (val === "1" || val === 1 || val === true || val === "true") return true;
  }
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (
      k.toLowerCase() === lower &&
      (v === "1" || v === 1 || v === true || v === "true")
    ) {
      return true;
    }
  }
  return false;
}

function hasBypassLocalCacheHeader(headers: unknown): boolean {
  return hasHeaderFlag(headers, "X-WAO-Bypass-Local-Cache");
}

function hasResetLocalHeader(headers: unknown): boolean {
  return hasHeaderFlag(headers, "X-WAO-Reset-Local");
}

export function webRow(
  row: Row,
  rows: Row[],
  member: string,
  catalogOnly = false,
): Data {
  const v = row.value,
    raw = row.web || {};
  const id = v.id,
    title = v.title,
    body = v.body || "",
    updated = raw.updated || "",
    owner = v.shared ? raw.ownerId || raw.owner || "" : member;
  const common = { ...raw, id, title };
  if (v.kind === "kb") {
    const docs = rows.filter(
      (r) =>
        visible(r) &&
        r.value.parent === id &&
        r.value.kind === "doc" &&
        !r.web?.archived,
    );
    const drawingDocSet = new Set(
      rows
        .filter(
          (r) =>
            visible(r) &&
            r.value.kind === "drawing" &&
            r.value.parent === id &&
            typeof r.web?.docId === "string" &&
            !r.web?.trashed,
        )
        .map((r) => r.web!.docId as string),
    );
    const rawFolders: Data[] = Array.isArray(raw.folders) ? raw.folders : [];
    const ids = new Set([
      ...rawFolders.map((folder: Data) => folder.id),
      ...(v.folder ? [v.folder] : []),
      ...docs.map((r) => r.value.folder || v.folder || "f-" + id),
    ]);
    return {
      ...common,
      name: title,
      desc: body,
      ownerId: owner,
      icon: raw.icon || "ri-book-2-line",
      color: raw.color || "#4358d6",
      project: raw.project ?? null,
      perm: v.status || "仅自己",
      canCreateDoc:
        typeof raw.canCreateDoc === "boolean"
          ? raw.canCreateDoc && !raw.notes && id !== "kb-notes"
          : !raw.notes &&
            id !== "kb-notes" &&
            (!owner ||
              owner === member ||
              (v.status || raw.perm) === "成员可编辑" ||
              (v.status || raw.perm) === `双人:${member}`),
      folders: [...ids].map((f, i) => {
        const meta = rawFolders.find((x: Data) => x.id === f);
        const existingOrder: string[] = Array.isArray(meta?.docs) ? meta.docs : [];
        const docIds = docs
          .filter((r) => (r.value.folder || v.folder || "f-" + id) === f)
          .map((r) => r.value.id);
        const docSet = new Set(docIds);
        const ordered = [
          ...existingOrder.filter((did) => docSet.has(did) || drawingDocSet.has(did)),
          ...docIds.filter((did) => !existingOrder.includes(did)),
        ];
        return {
          id: f,
          name: meta?.name || "文档" + (i ? " " + (i + 1) : ""),
          docs: ordered,
        };
      }),
    };
  }
  if (v.kind === "doc" || v.kind === "note") {
    if ((catalogOnly || row.bodyDeferred) && v.kind === "doc") {
      const {
        blocks: _ignoredBlocks,
        content: _ignoredContent,
        ...catalogCommon
      } = common as Data;
      return {
        links: [],
        backlinks: [],
        tags: [],
        created: updated,
        updated,
        ...catalogCommon,
        author: raw.author || owner,
        blocks: [],
        bodyLoaded: false,
        detailLoaded: false,
        kbId: v.parent,
        folderId: v.folder || "f-" + v.parent,
        rev: raw.rev || Number(v.version?.split(":")[0]) || 1,
      };
    }
    if (row.bodyDeferred && v.kind === "note") {
      const {
        blocks: _ignoredBlocks,
        content: _ignoredContent,
        ...deferredNoteCommon
      } = common as Data;
      return {
        links: [],
        backlinks: [],
        tags: [],
        created: updated,
        updated,
        ...deferredNoteCommon,
        author: raw.author || owner,
        blocks: [],
        content: { version: 1, document: null, markdown: body },
        bodyLoaded: false,
        detailLoaded: false,
        kbId: "kb-notes",
        folderId: v.folder || "kb-notes-f",
        rev: raw.rev || Number(v.version?.split(":")[0]) || 1,
      };
    }
    return {
      links: [],
      backlinks: [],
      tags: [],
      created: updated,
      updated,
      ...common,
      author: raw.author || owner,
      blocks: raw.blocks || [{ p: body }],
      content: v.rich || { version: 1, document: null, markdown: body },
      bodyLoaded: true,
      detailLoaded: true,
      kbId: v.kind === "note" ? "kb-notes" : v.parent,
      folderId:
        v.folder || (v.kind === "note" ? "kb-notes-f" : "f-" + v.parent),
      rev: raw.rev || Number(v.version?.split(":")[0]) || 1,
    };
  }
  if (v.kind === "task")
    return {
      parts: [],
      steps: [],
      subs: [],
      files: [],
      docs: [],
      linkTasks: [],
      comments: [],
      custom: [],
      activity: [],
      images: [],
      pr: "P2",
      owner,
      ...common,
      project: v.parent || "",
      parentTaskId: v.folder,
      status: v.status || "待办",
      desc: body,
      due: v.due || "",
    };
  if (v.kind === "project")
    return {
      area: "",
      status: "进行中",
      health: "正常",
      progress: 0,
      owner,
      members: [member],
      start: "",
      due: "",
      visibility: "私有",
      updated,
      milestones: [],
      msDates: [],
      trend: [],
      blockers: [],
      docs: [],
      files: [],
      activity: [],
      ...common,
      name: title,
      goal: body,
    };
  const drawingBase = {
    revision: 1,
    updatedAt: updated,
    createdAt: updated,
    ...common,
    engine: normalizeDrawingEngine(raw.engine ?? v.engine, body),
    kbId: v.parent,
    ...(row.syncedFromRevision != null ? { syncedFromRevision: row.syncedFromRevision } : {}),
  };
  if (catalogOnly || row.bodyDeferred) {
    const { sceneJson: _ignoredSceneJson, ...catalogDrawing } = drawingBase as Data;
    return catalogDrawing;
  }
  return {
    ...drawingBase,
    sceneJson: body,
  };
}

// Only use versioned, clean snapshots as a first paint unless localFirst is explicitly requested.
// Do not share mutable task arrays or editor objects with the native sync model.
export function localPreview(
  rows: Row[],
  member: string,
  domain: "notes" | "workspace",
  includeLocalEdits = false,
) {
  const notes: Data[] = [],
    docs: Data[] = [],
    kbs: Data[] = [],
    projects: Data[] = [],
    tasks: Data[] = [];
  const now = seconds();
  for (const item of rows) {
    const r = toRaw(item);
    const v = r.value;
    if (
      (domain === "notes"
        ? v.kind !== "note"
        : !["kb", "project", "task", "doc"].includes(v.kind)) ||
      r.deleted ||
      r.purge ||
      (v.shared && !r.deadline) ||
      (r.deadline && r.deadline <= now)
    )
      continue;
    if (!includeLocalEdits) {
      if (
        !r.base ||
        !r.web ||
        r.web.id !== v.id ||
        r.dirty ||
        r.refresh ||
        r.blocked ||
        r.flight ||
        r.taskFlight ||
        r.conflict
      )
        continue;
      if (v.kind === "doc") continue;
    }
    if (v.kind === "note") {
      if (!includeLocalEdits && (r.web?.author !== member || v.shared || !r.web?.rev))
        continue;
      if (v.shared && !includeLocalEdits) continue;
      notes.push({
        ...webRow(r, [], member),
        detailLoaded: includeLocalEdits ? true : false,
      });
    } else if (v.kind === "doc") {
      if (!r.web?.archived) docs.push(webRow(r, [], member, true));
    } else if (v.kind === "task") {
      const built = r.web && !includeLocalEdits ? r.web : webRow(r, [], member);
      if ((includeLocalEdits || r.web?.editVersion) && Array.isArray(built.subs))
        tasks.push(built);
    } else if (v.kind === "project") {
      projects.push(includeLocalEdits ? webRow(r, [], member) : r.web!);
    } else if (v.kind === "kb") {
      const built = includeLocalEdits ? webRow(r, rows, member) : r.web;
      if (built && Array.isArray(built.folders)) kbs.push(built);
    }
  }
  const snapshot = { notes, docs, tasks, projects, kbs };
  try {
    return structuredClone(snapshot);
  } catch {
    return clone(snapshot);
  } // Nested Vue proxies after a local commit.
}

function offlineFallback(host: Host, path: string, queryString = ""): Data | undefined {
  const user = host.account!.member;
  if (path === "/api/members") return [user];
  if (path === "/api/org") return { id: "local", name: "本机", memberCount: 1 };
  if (path === "/api/drawings/groups") {
    return (
      host.localDrawings?.(host.account!.accountId, user.id)?.groups ?? {
        groups: [],
        assignments: [],
      }
    );
  }
  if (path === "/api/docs/archived") {
    const params = new URLSearchParams(queryString);
    const kbId = params.get("kbId") || "";
    const catalogOnly = params.get("catalog") === "true";
    return host.rows
      .filter((r) => visible(r) && r.value.kind === "doc" && r.value.parent === kbId && r.web?.archived)
      .map((r) => webRow(r, host.rows, user.id, catalogOnly));
  }
  if (path === "/api/calendar/agenda") {
    return host.domainStore?.readRoute(path, queryString, { offline: true }) ?? [];
  }
  if (lists.includes(path)) return [];
  return undefined;
}

export function readLocal(host: Host, path: string, queryString = "") {
  const user = host.account!.member;
  const isLocalFirstReal = !!host.localFirst && host.account!.accountId !== "local";
  if (host.domainStore) {
    const cached = host.domainStore.readRoute(path, queryString, {
      offline: host.offline || !host.online || !navigator.onLine,
    });
    if (cached !== undefined) return cached;
  }
  if (!isLocalFirstReal) {
    const fallback = offlineFallback(host, path, queryString);
    if (fallback !== undefined) return fallback;
  }
  const [, , domain, id, extra, operation] = path.split("/");
  if (domain === "tasks" && extra === "operations" && operation) {
    const row = host.rows.find(
      (r) => visible(r) && r.value.kind === "task" && r.value.id === id,
    );
    if (row && host.hasUnsaved?.(row.key)) throw Error("等待本机保存");
    return row?.web?.localOperation === operation
      ? { status: "COMMITTED", task: webRow(row, host.rows, user.id) }
      : { status: "UNCONFIRMED", task: null };
  }
  if (!kinds[domain] || extra) return undefined;
  const rows = host.rows.filter(
    (r) => visible(r) && kinds[domain].includes(r.value.kind),
  );
  const isDocsCatalog = domain === "docs" && id === "catalog";
  const isDrawingsList = domain === "drawings" && !id;
  if (id && !isDocsCatalog) {
    const resolvedId = resolveAliasId(host, id) || id;
    const found = rows.find((r) => r.value.id === resolvedId);
    if (!found) return undefined;
    const built = webRow(found, host.rows, user.id);
    return resolvedId !== id ? { ...built, id } : built;
  }
  const activeRows =
    domain === "docs"
      ? rows.filter((r) => !r.web?.archived)
      : domain === "drawings"
        ? rows.filter((r) => !r.web?.trashed)
        : rows;
  if (domain === "kbs" && !id) {
    const rowsByKb = new Map<string, Row[]>();
    const noteIds: string[] = [];
    for (const r of host.rows) {
      if (!visible(r)) continue;
      if (r.value.kind === "note") {
        noteIds.push(r.value.id);
        continue;
      }
      if (
        (r.value.kind === "doc" && !r.web?.archived) ||
        (r.value.kind === "drawing" && !r.web?.trashed)
      ) {
        const parent = r.value.parent;
        if (!parent) continue;
        const bucket = rowsByKb.get(parent);
        if (bucket) bucket.push(r);
        else rowsByKb.set(parent, [r]);
      }
    }
    const result = activeRows.map((r) =>
      webRow(r, rowsByKb.get(r.value.id) || [], user.id, false),
    );
    result.push({
      id: "kb-notes",
      notes: true,
      name: "小记",
      icon: "ri-sticky-note-line",
      color: "#7A5CC6",
      project: null,
      desc: "",
      perm: "仅自己",
      ownerId: user.id,
      canCreateDoc: false,
      folders: [
        {
          id: "kb-notes-f",
          name: "小记",
          docs: noteIds,
        },
      ],
    });
    return result;
  }
  const result = activeRows.map((r) =>
    webRow(r, host.rows, user.id, isDocsCatalog || isDrawingsList),
  );
  return result;
}

export async function writeLocal(
  host: Host,
  method: string,
  path: string,
  data: Data,
  queryString = "",
  headers?: Record<string, string>,
): Promise<Data | null> {
  const m = method.toLowerCase();
  if (host.domainStore) {
    const handled = await host.domainStore.writeRoute(m, path, queryString, data, headers);
    if (handled.handled) {
      if (
        path === "/api/drawings/groups" ||
        /^\/api\/drawings\/groups\/[^/]+$/.test(path) ||
        /^\/api\/drawings\/[^/]+\/group$/.test(path) ||
        path === "/api/drawings/order"
      ) {
        const updated = host.domainStore.readRoute("/api/drawings/groups");
        if (updated && typeof updated === "object") {
          host.cacheDrawingGroups?.(
            updated as import("../../../wao-web/src/types/drawingDirectory").DrawingGroupIndex,
          );
        }
      }
      if (handled.evictedMediaPaths?.length) {
        await host.evictMedia?.(handled.evictedMediaPaths);
      }
      return (handled.data as Data | null) ?? null;
    }
  }
  const user = host.account!.member;
  const isRealAccount = host.account!.accountId !== "local";
  const isLocalFirstReal = !!host.localFirst && isRealAccount;
  const [, , domain, id, extra, op] = path.split("/");
  const note = domain === "docs" && id === "notes" && extra && m === "put";
  const taskOp =
    domain === "tasks" && extra === "operations" && op && m === "put";
  const kbFolder =
    domain === "kbs" &&
    extra === "folders" &&
    (host.account!.accountId === "local" || isLocalFirstReal) &&
    ((m === "post" && !op) || ((m === "patch" || m === "delete") && !!op));
  const kbOrder =
    isLocalFirstReal &&
    domain === "kbs" &&
    extra === "document-order" &&
    m === "put";
  const kbDirMove =
    isLocalFirstReal &&
    domain === "kbs" &&
    extra === "directory-parent" &&
    m === "put";
  const docArchive =
    isLocalFirstReal &&
    domain === "docs" &&
    id &&
    extra === "archive" &&
    (m === "post" || m === "delete");
  const docMove =
    (host.account!.accountId === "local" || isLocalFirstReal) &&
    domain === "docs" &&
    !!id &&
    extra === "move" &&
    m === "post";
  const drawingTrash =
    isLocalFirstReal &&
    domain === "drawings" &&
    id &&
    extra === "trash" &&
    m === "post";
  const drawingCopy =
    isLocalFirstReal &&
    domain === "drawings" &&
    id &&
    extra === "copy" &&
    m === "post";

  if (
    !kinds[domain] ||
    (extra &&
      !note &&
      !taskOp &&
      !kbFolder &&
      !kbOrder &&
      !kbDirMove &&
      !docArchive &&
      !docMove &&
      !drawingTrash &&
      !drawingCopy)
  )
    throw Error("此操作需要联网，输入已保留");

  const rawTargetId = note ? extra : id;
  const targetId = resolveAliasId(host, rawTargetId);
  const old = host.rows.find(
    (r) =>
      visible(r) &&
      kinds[domain].includes(r.value.kind) &&
      r.value.id === targetId,
  );

  // ---- 知识库分组 / 排序 / 目录迁移 ----
  if (kbFolder) {
    if (!old) throw Error("未找到知识库");
    const row = clone(old);
    const folders: Data[] = webRow(row, host.rows, user.id).folders;
    if (m === "delete") {
      row.web = { ...row.web, folders: folders.filter((f) => f.id !== op) };
      if (row.value.folder === op) row.value.folder = row.web.folders[0]?.id ?? null;
      if (!isRealAccount) row.dirty = true;
      await host.persist([row]);
      if (isRealAccount && host.domainStore) {
        await host.domainStore.enqueue({ domain: "knowledge", method: "delete", path });
      }
      return null;
    }
    const name = data.name?.trim();
    if (!name || name.length > 120) throw Error("请输入 1 到 120 个字符的分组名称");
    const folder = op
      ? folders.find((item) => item.id === op)
      : { id: isRealAccount ? `local-${uid()}` : uid(), name, docs: [] };
    if (!folder) throw Error("未找到分组");
    folder.name = name;
    if (!op) folders.push(folder);
    row.value.folder ??= folder.id;
    row.web = { ...row.web, folders };
    if (!isRealAccount) row.dirty = true;
    await host.persist([row]);
    if (isRealAccount && host.domainStore) {
      await host.domainStore.enqueue({
        domain: "knowledge",
        method: m,
        path,
        body: { name },
        localId: !op ? folder.id : undefined,
      });
    }
    return folder;
  }

  if (kbOrder) {
    if (!old) throw Error("未找到知识库");
    const row = clone(old);
    const folders: Data[] = webRow(row, host.rows, user.id).folders;
    const orderList: Array<{ folderId: string; docIds: string[] }> = Array.isArray(data.folders)
      ? data.folders
      : [];
    for (const item of orderList) {
      const folder = folders.find((f) => f.id === item.folderId);
      if (folder && Array.isArray(item.docIds)) folder.docs = [...item.docIds];
    }
    row.web = { ...row.web, folders };
    await host.persist([row]);
    if (host.domainStore) {
      await host.domainStore.enqueue({
        domain: "knowledge",
        method: "put",
        path,
        body: data,
        coalesceKey: `kb-order:${id}`,
      });
    }
    return null;
  }

  if (kbDirMove) {
    if (!old) throw Error("未找到知识库");
    const row = clone(old);
    const directory = { ...(row.web?.directory || {}) };
    if (data.node && data.parent !== undefined) {
      directory[data.node] = data.parent;
    }
    const folders: Data[] = clone(webRow(row, host.rows, user.id).folders);
    const batch: Row[] = [row];
    if (typeof data.node === "string" && data.node.startsWith("d:")) {
      const movedDocId = resolveAliasId(host, data.node.slice(2));
      const movedDoc = movedDocId
        ? host.rows.find(
            (r) => visible(r) && r.value.kind === "doc" && r.value.id === movedDocId,
          )
        : undefined;
      let targetFolderId: string | undefined;
      if (typeof data.parent === "string" && data.parent.startsWith("f:")) {
        targetFolderId = resolveAliasId(host, data.parent.slice(2));
      } else if (typeof data.parent === "string" && data.parent.startsWith("d:")) {
        const parentDocId = resolveAliasId(host, data.parent.slice(2));
        const parentDoc = parentDocId
          ? host.rows.find(
              (r) => visible(r) && r.value.kind === "doc" && r.value.id === parentDocId,
            )
          : undefined;
        targetFolderId = parentDoc?.value.folder || parentDoc?.web?.folderId || undefined;
      }
      if (movedDoc && targetFolderId && movedDoc.value.folder !== targetFolderId) {
        const docCopy = clone(movedDoc);
        const docBefore = webRow(docCopy, host.rows, user.id);
        docCopy.value.folder = targetFolderId;
        docCopy.web = {
          ...(docCopy.web || {}),
          folderId: targetFolderId,
          rev: docBefore.rev + 1,
        };
        delete docCopy.syncedFromRev;
        batch.push(docCopy);
        for (const folder of folders) {
          if (Array.isArray(folder.docs)) {
            folder.docs = folder.docs.filter((docId: string) => docId !== movedDoc.value.id);
          }
        }
        const dest = folders.find((f) => f.id === targetFolderId);
        if (dest) {
          dest.docs = [...(Array.isArray(dest.docs) ? dest.docs : []), movedDoc.value.id];
        }
      }
    }
    row.web = { ...row.web, directory, folders };
    await host.persist(batch);
    if (host.domainStore) {
      await host.domainStore.enqueue({ domain: "knowledge", method: "put", path, body: data });
    }
    return webRow(row, host.rows, user.id);
  }

  // ---- 文档同库 / 跨知识库移动 ----
  if (docMove) {
    const movedDocId = resolveAliasId(host, id)!;
    const movedDocRow = host.rows.find(
      (r) => visible(r) && r.value.kind === "doc" && r.value.id === movedDocId,
    );
    const linkedDrawingRow = host.rows.find(
      (r) =>
        visible(r) &&
        r.value.kind === "drawing" &&
        (r.web?.docId === movedDocId ||
          (movedDocRow?.web?.drawingId && r.value.id === movedDocRow.web.drawingId)),
    );
    if (!movedDocRow && !linkedDrawingRow) {
      throw Error("请先联网下载此内容");
    }
    if (movedDocRow?.web?.archived) {
      throw Error("已归档文档不支持移动，请先取消归档");
    }
    const sourceKbId = movedDocRow?.value.parent || linkedDrawingRow?.value.parent || "";
    if (sourceKbId === "kb-notes") {
      throw Error("小记文档不支持移动");
    }
    const targetKbId = resolveAliasId(host, data.targetKbId || sourceKbId) || sourceKbId;
    if (targetKbId === "kb-notes") {
      throw Error("不能将文档移动到小记知识库");
    }
    const sourceKbRow = host.rows.find(
      (r) => visible(r) && r.value.kind === "kb" && r.value.id === sourceKbId,
    );
    const targetKbRow =
      targetKbId === sourceKbId
        ? sourceKbRow
        : host.rows.find(
            (r) => visible(r) && r.value.kind === "kb" && r.value.id === targetKbId,
          );
    if (!sourceKbRow || !targetKbRow) {
      throw Error("请先联网下载此内容");
    }
    const crossKb = sourceKbId !== targetKbId;
    const sourceKbWeb = webRow(sourceKbRow, host.rows, user.id);
    const targetKbWeb = crossKb ? webRow(targetKbRow, host.rows, user.id) : sourceKbWeb;
    const sourceParents = directoryParentsFromKbWeb(sourceKbWeb);
    const rootKey = `d:${movedDocId}`;
    if (!(rootKey in sourceParents)) {
      const fallbackFolderId =
        movedDocRow?.value.folder || sourceKbWeb.folders?.[0]?.id || "";
      if (fallbackFolderId) {
        sourceParents[rootKey] = `f:${fallbackFolderId}`;
      }
    }
    const subtreeKeys = collectDirectorySubtreeKeys(sourceParents, rootKey);
    const subtreeSet = new Set(subtreeKeys);
    const movedDocIds = subtreeKeys
      .filter((k) => k.startsWith("d:"))
      .map((k) => k.slice(2));
    const movedFolderIds = subtreeKeys
      .filter((k) => k.startsWith("f:"))
      .map((k) => k.slice(2));

    const targetParents = crossKb ? directoryParentsFromKbWeb(targetKbWeb) : { ...sourceParents };
    const targetFolders: Data[] = clone(targetKbWeb.folders || []);
    const rawTargetParent = String(data.targetParent ?? data.targetParentId ?? "").trim();
    const resolveNodeRef = (raw: string): string => {
      if (raw.startsWith("f:")) return `f:${resolveAliasId(host, raw.slice(2))}`;
      if (raw.startsWith("d:")) return `d:${resolveAliasId(host, raw.slice(2))}`;
      const resolved = resolveAliasId(host, raw) || raw;
      if (`f:${resolved}` in targetParents) return `f:${resolved}`;
      if (`d:${resolved}` in targetParents) return `d:${resolved}`;
      return resolved;
    };

    let targetParentNode: string;
    if (!rawTargetParent) {
      const firstRootFolder = Object.entries(targetParents).find(
        ([k, p]) => k.startsWith("f:") && p === "",
      )?.[0];
      if (firstRootFolder) {
        targetParentNode = firstRootFolder;
      } else if (targetFolders.length) {
        targetParentNode = `f:${targetFolders[0].id}`;
      } else {
        const autoFolder = {
          id: isRealAccount ? `local-${uid()}` : uid(),
          name: "文档",
          docs: [] as string[],
        };
        targetFolders.push(autoFolder);
        targetParentNode = `f:${autoFolder.id}`;
        targetParents[targetParentNode] = "";
      }
    } else {
      targetParentNode = resolveNodeRef(rawTargetParent);
      if (!(targetParentNode in targetParents)) {
        throw Error("目标父目录不存在或已删除");
      }
      if (targetParentNode.startsWith("d:")) {
        const parentDocId = targetParentNode.slice(2);
        const parentDocRow = host.rows.find(
          (r) => visible(r) && r.value.kind === "doc" && r.value.id === parentDocId,
        );
        if (parentDocRow?.web?.archived) {
          throw Error("目标父文档已归档，无法移入");
        }
      }
    }
    if (subtreeSet.has(targetParentNode)) {
      throw Error("不能移动到自身或后代节点中");
    }

    let beforeKey: string | undefined;
    if (typeof data.beforeSibling === "string" && data.beforeSibling.trim()) {
      beforeKey = resolveNodeRef(data.beforeSibling.trim());
      if (!(beforeKey in targetParents) || subtreeSet.has(beforeKey) || targetParents[beforeKey] !== targetParentNode) {
        throw Error("目标位置不在同一层目录中");
      }
    } else if (typeof data.sortOrder === "number" && data.sortOrder >= 0) {
      const siblings = Object.entries(targetParents)
        .filter(([k, p]) => p === targetParentNode && !subtreeSet.has(k))
        .map(([k]) => k);
      if (data.sortOrder < siblings.length) {
        beforeKey = siblings[data.sortOrder];
      }
    }

    const nextTargetParents: Record<string, string> = {};
    let insertedRoot = false;
    for (const [key, parent] of Object.entries(targetParents)) {
      if (!crossKb && key === rootKey) continue;
      if (beforeKey && key === beforeKey) {
        nextTargetParents[rootKey] = targetParentNode;
        insertedRoot = true;
      }
      nextTargetParents[key] = parent;
    }
    if (!insertedRoot) {
      nextTargetParents[rootKey] = targetParentNode;
    }
    if (crossKb) {
      for (const key of subtreeKeys) {
        if (key === rootKey) continue;
        nextTargetParents[key] = sourceParents[key]!;
      }
    }

    const nextSourceParents: Record<string, string> = {};
    if (crossKb) {
      for (const [key, parent] of Object.entries(sourceParents)) {
        if (!subtreeSet.has(key)) nextSourceParents[key] = parent;
      }
    }

    const movedDocSet = new Set(movedDocIds);
    const movedFolderSet = new Set(movedFolderIds);
    const sourceFolders: Data[] = clone(sourceKbWeb.folders || []);
    const movedFolderObjects = crossKb
      ? sourceFolders.filter((f) => movedFolderSet.has(f.id))
      : [];
    const remainingSourceFolders: Data[] = crossKb
      ? sourceFolders
          .filter((f) => !movedFolderSet.has(f.id))
          .map((f) => ({
            ...f,
            docs: (Array.isArray(f.docs) ? f.docs : []).filter((did: string) => !movedDocSet.has(did)),
          }))
      : [];

    const nextTargetFolders: Data[] = [
      ...targetFolders.map((f) => ({
        ...f,
        docs: (Array.isArray(f.docs) ? f.docs : []).filter((did: string) => !movedDocSet.has(did)),
      })),
      ...movedFolderObjects.map((f) => ({
        ...f,
        docs: (Array.isArray(f.docs) ? f.docs : []).filter((did: string) => !movedDocSet.has(did)),
      })),
    ];
    for (const mid of movedDocIds) {
      const destFolderId = folderOfDirectoryNode(`d:${mid}`, nextTargetParents);
      const destFolder = nextTargetFolders.find((f) => f.id === destFolderId);
      if (destFolder) {
        destFolder.docs = [...(Array.isArray(destFolder.docs) ? destFolder.docs : []), mid];
      }
    }

    const batch: Row[] = [];
    const nextSourceKbRow = clone(sourceKbRow);
    const nextTargetKbRow = crossKb ? clone(targetKbRow) : nextSourceKbRow;
    if (crossKb) {
      nextSourceKbRow.web = {
        ...(nextSourceKbRow.web || {}),
        folders: remainingSourceFolders,
        directory: nextSourceParents,
        directoryOrder: Object.keys(nextSourceParents),
      };
      nextSourceKbRow.value.folder = remainingSourceFolders[0]?.id ?? null;
      if (!isRealAccount) nextSourceKbRow.dirty = true;
      batch.push(nextSourceKbRow);
    }
    nextTargetKbRow.web = {
      ...(nextTargetKbRow.web || {}),
      folders: nextTargetFolders,
      directory: nextTargetParents,
      directoryOrder: Object.keys(nextTargetParents),
    };
    nextTargetKbRow.value.folder = nextTargetFolders[0]?.id ?? null;
    if (!isRealAccount) nextTargetKbRow.dirty = true;
    batch.push(nextTargetKbRow);

    const targetShared = Boolean(nextTargetKbRow.value.shared);
    const targetDeadline = targetShared ? seconds() + 604800 : 0;
    const nowIso = new Date().toISOString();
    const updatedDocRows = new Map<string, Row>();
    for (const mid of movedDocIds) {
      const existingDoc = host.rows.find(
        (r) => visible(r) && r.value.kind === "doc" && r.value.id === mid,
      );
      if (!existingDoc) continue;
      const docCopy = clone(existingDoc);
      const docBefore = webRow(docCopy, host.rows, user.id);
      const newFolderId = folderOfDirectoryNode(`d:${mid}`, nextTargetParents) || docCopy.value.folder;
      docCopy.value.parent = targetKbId;
      docCopy.value.folder = newFolderId;
      docCopy.value.shared = targetShared;
      docCopy.deadline = targetDeadline;
      docCopy.web = {
        ...(docCopy.web || {}),
        kbId: targetKbId,
        folderId: newFolderId,
        rev: docBefore.rev + 1,
        updated: nowIso,
      };
      delete docCopy.syncedFromRev;
      if (!isRealAccount) docCopy.dirty = true;
      updatedDocRows.set(mid, docCopy);
      batch.push(docCopy);
    }

    for (const row of host.rows) {
      if (!visible(row) || row.value.kind !== "drawing") continue;
      const linkedDocId = typeof row.web?.docId === "string" ? row.web.docId : undefined;
      const matches =
        (linkedDocId && movedDocSet.has(linkedDocId)) ||
        (movedDocRow?.web?.drawingId && row.value.id === movedDocRow.web.drawingId);
      if (!matches) continue;
      const drawingCopy = clone(row);
      drawingCopy.value.parent = targetKbId;
      drawingCopy.value.shared = Boolean(targetKbId);
      drawingCopy.deadline = drawingCopy.value.shared ? seconds() + 604800 : 0;
      drawingCopy.web = {
        ...(drawingCopy.web || {}),
        kbId: targetKbId,
      };
      if (!isRealAccount) drawingCopy.dirty = true;
      batch.push(drawingCopy);
    }

    await host.persist(batch);
    await updateCachedFavoritesKb(host, movedDocIds, targetKbId);
    if (isRealAccount && host.domainStore) {
      await host.domainStore.enqueue({
        domain: "knowledge",
        method: "post",
        path: `/api/docs/${movedDocId}/move`,
        body: data,
      });
    }

    const byKey = new Map(batch.map((r) => [r.key, r]));
    const nextRows = host.rows.map((r) => byKey.get(r.key) ?? r);
    const updatedRootDoc = updatedDocRows.get(movedDocId);
    const rootFolderId =
      folderOfDirectoryNode(rootKey, nextTargetParents) ||
      updatedRootDoc?.value.folder ||
      nextTargetFolders[0]?.id ||
      "";
    const docPayload = updatedRootDoc
      ? webRow(updatedRootDoc, nextRows, user.id)
      : {
          id: movedDocId,
          title: linkedDrawingRow?.value.title || "",
          author: user.id,
          created: linkedDrawingRow?.web?.createdAt || nowIso,
          updated: nowIso,
          auto: false,
          links: [],
          blocks: [],
          content: null,
          backlinks: [],
          kbId: targetKbId,
          folderId: rootFolderId,
          rev: 1,
          tags: [],
          bodyLoaded: true,
          systemGenerated: false,
          pageType: "drawing",
          drawingId: linkedDrawingRow?.value.id ?? null,
        };
    return {
      doc: docPayload,
      sourceKb: webRow(nextSourceKbRow, nextRows, user.id),
      targetKb: webRow(nextTargetKbRow, nextRows, user.id),
      movedDocIds,
    };
  }

  // ---- 文档归档 / 取消归档 ----
  if (docArchive) {
    if (!old) throw Error("未找到文档");
    const row = clone(old);
    const archived = m === "post";
    row.web = { ...row.web, archived };
    row.dirty = false;
    await host.persist([row]);
    const kbId = row.value.parent || "";
    if (host.domainStore) {
      const key = `docs:archived:${kbId}`;
      if (host.domainStore.has(key)) {
        const list = host.domainStore.get<Data[]>(key) || [];
        const docObj = webRow(row, host.rows, user.id);
        await host.domainStore.set(
          key,
          archived
            ? [docObj, ...list.filter((d) => d.id !== id)]
            : list.filter((d) => d.id !== id),
        );
      }
      await host.domainStore.enqueue({ domain: "docs", method: m, path });
    }
    return webRow(row, host.rows, user.id);
  }

  // ---- 草图移入回收站 / 复制 ----
  if (drawingTrash) {
    if (!old) throw Error("未找到草图");
    const row = clone(old);
    row.deleted = true;
    row.dirty = false;
    row.purge = !old.base && !old.flight;
    await host.persist([row]);
    if (host.domainStore) {
      await host.domainStore.enqueue({ domain: "drawings", method: "post", path });
    }
    return null;
  }

  if (drawingCopy) {
    if (!old) throw Error("未找到草图");
    const copyEngine = normalizeDrawingEngine(old.web?.engine ?? old.value.engine, old.value.body);
    const copyBody = old.value.body || emptyDrawingScene(copyEngine);
    const copy = create(
      "drawing",
      old.value.parent ? host.rows.find((r) => r.value.id === old.value.parent) : undefined,
      { engine: copyEngine, sceneJson: copyBody },
    );
    const now = new Date().toISOString();
    copy.value.title = `${old.value.title} 副本`;
    copy.value.body = copyBody;
    copy.value.engine = copyEngine;
    copy.value.parent = old.value.parent ?? null;
    copy.web = {
      ...copy.web,
      id: copy.value.id,
      title: copy.value.title,
      engine: copyEngine,
      sceneJson: copyBody,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      kbId: old.value.parent ?? null,
    };
    copy.dirty = false;
    await host.persist([copy]);
    if (host.domainStore) {
      await host.domainStore.enqueue({
        domain: "drawings",
        method: "post",
        path,
        body: { engine: copyEngine },
        localId: copy.value.id,
      });
    }
    return webRow(copy, host.rows, user.id);
  }

  if (note && old) return webRow(old, host.rows, user.id);
  let rawTaskOpBody: Data | null = null;
  if (taskOp) {
    if (data.accountId !== host.account!.accountId || data.task?.id !== id)
      throw Error("任务账号或编号不匹配");
    if (old?.base && !old.web?.editVersion) throw Error("请先联网更新任务版本");
    if (old?.web?.localOperation === op) {
      if (host.hasUnsaved?.(old.key)) await host.persist([old]);
      return webRow(old, host.rows, user.id);
    }
    rawTaskOpBody = {
      accountId: data.accountId,
      task: {
        ...data.task,
        ...(old?.web?.editVersion ? { editVersion: old.web.editVersion } : {}),
        ...(old?.web?.subtaskVersion ? { subtaskVersion: old.web.subtaskVersion } : {}),
        ...(data.task?.sourceConversation === undefined && old?.web?.sourceConversation !== undefined
          ? { sourceConversation: old.web.sourceConversation }
          : {}),
      },
    };
    data = { ...data.task, localOperation: op };
  }
  if (!old && !(note || taskOp || (!id && m === "post")))
    throw Error("请先联网下载此内容");
  if (old && !["put", "patch", "delete"].includes(m))
    throw Error("此操作需要联网");

  if (m === "delete") {
    if (!old) throw Error("未找到内容");
    if (domain === "docs") {
      await host.persist([
        { ...old, deleted: true, dirty: true, purge: !old.base && !old.flight },
      ]);
      return null;
    }
    if (isLocalFirstReal && ["tasks", "projects", "kbs"].includes(domain)) {
      const purged = !old.base && !old.flight;
      await host.persist([
        { ...old, deleted: true, dirty: false, purge: purged },
      ]);
      if (host.domainStore) {
        await host.domainStore.enqueue({ domain, method: "delete", path });
      }
      return null;
    }
    throw Error("此删除操作需要联网");
  }

  const kind = old?.value.kind || (note ? "note" : kinds[domain][0]);
  const parentId = resolveAliasId(host, data.kbId || data.project || old?.value.parent);
  const resolvedFolderId = resolveAliasId(host, data.folderId);
  const parent = host.rows.find((r) => visible(r) && r.value.id === parentId);
  if (kind === "doc" && !old && data.pageType === "drawing") {
    throw Error("此操作需要联网，输入已保留");
  }
  if (kind === "doc" && !old) {
    if (parent?.value.kind !== "kb") throw Error("请先下载所属知识库");
    const folders: Data[] = webRow(parent, host.rows, user.id).folders;
    if (
      !folders.some(
        (folder) => folder.id === (resolvedFolderId ?? parent.value.folder),
      )
    )
      throw Error("请先创建或选择知识库分组");
  }
  if (kind === "doc" && !old && data.pageType === "spreadsheet" && !data.content) {
    data = { ...data, content: emptySpreadsheetContent() };
  }
  if (old?.blocked && old.blocked !== DRAWIO_SERVER_DROP_BLOCKED)
    throw Error("本机修改已保留，正在等待同步，请稍后重试");
  if (kind === "kb" && old && !isLocalFirstReal)
    throw Error("知识库权限和目录管理需要联网");

  const hasExtendedDocFields =
    isRealAccount &&
    !taskOp &&
    (data.tags !== undefined ||
      data.links !== undefined ||
      data.images?.length ||
      data.sourceInputIds?.length ||
      data.sourceConversation !== undefined ||
      data.pageType === "spreadsheet" ||
      old?.web?.pageType === "spreadsheet" ||
      (kind === "doc" &&
        ((resolvedFolderId || old?.value.folder || "").startsWith("local-") ||
          (parentId || "").startsWith("local-"))));

  if (
    !isLocalFirstReal &&
    isRealAccount &&
    !taskOp &&
    (data.tags?.length ||
      data.links?.length ||
      data.images?.length ||
      data.sourceInputIds?.length)
  )
    throw Error("此项含需要联网的字段，输入已保留");

  const requestedDrawingScene =
    kind === "drawing" && typeof data.sceneJson === "string" && data.sceneJson.length > 0
      ? data.sceneJson
      : undefined;
  const requestedDrawingEngine =
    kind === "drawing"
      ? normalizeDrawingEngine(
          data.engine ?? old?.web?.engine ?? old?.value.engine,
          requestedDrawingScene ?? old?.value.body,
        )
      : undefined;
  const row = old
    ? clone(old)
    : create(
        kind,
        parent,
        kind === "drawing"
          ? { engine: requestedDrawingEngine, sceneJson: requestedDrawingScene }
          : undefined,
      );
  const before = webRow(row, host.rows, user.id);
  const matchedSyncedDocRev =
    (kind === "doc" || kind === "note") &&
    old?.syncedFromRev != null &&
    data.expectedRev === old.syncedFromRev;
  const matchedSyncedDrawingRev =
    kind === "drawing" &&
    old?.syncedFromRevision != null &&
    data.revision === old.syncedFromRevision;
  if (
    old &&
    ((data.expectedRev != null &&
      data.expectedRev !== before.rev &&
      !matchedSyncedDocRev) ||
      (kind === "drawing" &&
        data.revision != null &&
        data.revision !== before.revision &&
        !matchedSyncedDrawingRev))
  )
    throw Object.assign(Error("内容已修改，请刷新后重试"), { status: 409 });

  const effectiveContent =
    data.content &&
    (data.pageType === "spreadsheet" || old?.web?.pageType === "spreadsheet") &&
    !data.content.document
      ? (old?.value.rich?.document ? old.value.rich : emptySpreadsheetContent())
      : data.content;
  const normalizedData =
    effectiveContent !== data.content ? { ...data, content: effectiveContent } : data;
  const isDrawingRename =
    kind === "drawing" && m === "patch" && data.sceneJson === undefined;
  const nextDocRev = !old
    ? 1
    : Math.max(
        before.rev,
        matchedSyncedDocRev ? old.syncedFromRev! : before.rev,
      ) + 1;
  const nextDrawingRevision = !old
    ? 1
    : isDrawingRename
      ? before.revision
      : Math.max(
          before.revision,
          matchedSyncedDrawingRev ? old.syncedFromRevision! : before.revision,
        ) + 1;
  if (kind === "drawing" && !isDrawingRename) {
    delete row.syncedFromRevision;
  }
  if (kind === "doc" || kind === "note") {
    delete row.syncedFromRev;
  }
  const preservedTaskVersions =
    taskOp && old?.web
      ? {
          ...(old.web.editVersion ? { editVersion: old.web.editVersion } : {}),
          ...(old.web.subtaskVersion ? { subtaskVersion: old.web.subtaskVersion } : {}),
        }
      : undefined;
  const now = new Date().toISOString();
  const nextDrawingBody =
    kind === "drawing"
      ? !old
        ? (requestedDrawingScene ?? row.value.body ?? emptyDrawingScene(requestedDrawingEngine))
        : (data.sceneJson ?? row.value.body)
      : undefined;
  const resolvedDrawingEngine =
    kind === "drawing"
      ? normalizeDrawingEngine(
          data.engine ?? old?.web?.engine ?? old?.value.engine,
          nextDrawingBody,
        )
      : undefined;
  row.web = {
    ...row.web,
    ...normalizedData,
    ...(preservedTaskVersions || {}),
    ...(parentId && kind === "doc" ? { kbId: parentId } : {}),
    ...(resolvedFolderId && kind === "doc" ? { folderId: resolvedFolderId } : {}),
    ...(resolvedDrawingEngine
      ? { engine: resolvedDrawingEngine, sceneJson: nextDrawingBody }
      : {}),
    updated: now,
    updatedAt: now,
    created: old?.web?.created || now,
    createdAt: old?.web?.createdAt || now,
    rev: kind === "doc" || kind === "note" ? nextDocRev : old ? before.rev + 1 : 1,
    revision: kind === "drawing" ? nextDrawingRevision : old ? before.revision + 1 : 1,
  };
  const v = row.value;
  if (resolvedDrawingEngine) v.engine = resolvedDrawingEngine;
  if (note) v.id = extra;
  if (taskOp) {
    v.id = id;
    v.parent = data.project || null;
    v.folder = data.parentTaskId || null;
    if (v.parent && !parent) throw Error("请先下载所属项目");
    if (v.parent && !v.parent.startsWith("local-") && isRealAccount) {
      v.shared = true;
      row.deadline = old?.deadline || parent?.deadline || seconds() + 604800;
    }
  }
  if (effectiveContent) v.rich = effectiveContent;
  v.body =
    kind === "drawing"
      ? nextDrawingBody ?? v.body
      : effectiveContent?.markdown ??
        data.sceneJson ??
        data.desc ??
        data.goal ??
        data.blocks?.map((b: Data) => b.p || b.h || "").join("\n") ??
        v.body;
  const fallbackTitle =
    !old && kind === "doc" && data.pageType === "spreadsheet" ? "未命名表格" : v.title;
  v.title =
    (data.title ?? data.name ?? (old ? v.title : "")).trim() ||
    (kind === "drawing" ? "" : v.body?.split("\n")[0]?.slice(0, 60)) ||
    fallbackTitle;
  v.status = data.status ?? data.perm ?? v.status;
  v.due = data.due ?? v.due;
  v.folder = resolvedFolderId ?? data.parentTaskId ?? v.folder;

  const existingDocOutbox =
    isLocalFirstReal && host.domainStore && (kind === "doc" || kind === "note")
      ? host.domainStore.getOutbox().find(
          (o) =>
            o.id === `coalesce:doc:${v.id}` ||
            o.id === `coalesce:note:${v.id}` ||
            (o.domain === "docs" && o.path === `/api/docs/${v.id}`),
        )
      : undefined;

  const useOutbox =
    isLocalFirstReal &&
    host.domainStore &&
    (kind === "kb" ||
      (kind === "project" &&
        (!old ||
          data.area !== undefined ||
          data.status !== undefined ||
          data.due !== undefined ||
          data.icon !== undefined ||
          data.visAll !== undefined ||
          data.taskGroups !== undefined ||
          data.members !== undefined ||
          data.notifyEnabled !== undefined)) ||
      hasExtendedDocFields ||
      Boolean(existingDocOutbox) ||
      (kind === "doc" && old && !old.base && !old.dirty) ||
      (kind === "task" &&
        taskOp &&
        ((!old && data.sourceConversation !== undefined) ||
          (old && !old.base && !old.dirty && old.web?.sourceConversation !== undefined))));

  const formatResult = () => {
    const built = webRow(row, host.rows, user.id);
    return rawTargetId && targetId && rawTargetId !== targetId
      ? { ...built, id: rawTargetId }
      : built;
  };

  if (useOutbox && host.domainStore) {
    row.dirty = false;
    await host.persist([row]);
    const outboxPath =
      rawTargetId && targetId && rawTargetId !== targetId
        ? path.replace(rawTargetId, targetId)
        : path;
    if (!old && m === "post") {
      await host.domainStore.enqueue({
        domain,
        method: "post",
        path: outboxPath,
        body: normalizedData,
        localId: v.id,
      });
    } else if (note) {
      await host.domainStore.enqueue({
        domain: "notes",
        method: "put",
        path: outboxPath,
        body: normalizedData,
        coalesceKey: `note:${extra}`,
      });
    } else if (taskOp && rawTaskOpBody) {
      await host.domainStore.enqueue({
        domain: "tasks",
        method: "put",
        path: outboxPath,
        body: rawTaskOpBody,
        coalesceKey: `task:${v.id}`,
      });
    } else {
      const existingQueued =
        domain === "docs"
          ? host.domainStore
              .getOutbox()
              .find((o) => o.id === `coalesce:doc:${v.id}`)
          : undefined;
      const existingBody =
        existingQueued?.body && typeof existingQueued.body === "object"
          ? (existingQueued.body as Data)
          : undefined;
      const patchBody: Data = {
        ...(existingBody || {}),
        ...normalizedData,
      };
      if (domain === "docs") {
        if (
          Array.isArray(existingBody?.sourceInputIds) &&
          Array.isArray(normalizedData.sourceInputIds)
        ) {
          patchBody.sourceInputIds = [
            ...new Set([...existingBody.sourceInputIds, ...normalizedData.sourceInputIds]),
          ];
        }
        if (old?.base?.version) {
          const baseRev = Number(old.base.version.split(":")[0]);
          patchBody.expectedRev = existingBody?.expectedRev ?? (baseRev || undefined);
        } else {
          delete patchBody.expectedRev;
        }
        if (old?.dirty && patchBody.content === undefined && v.rich) {
          patchBody.content = v.rich;
          patchBody.title = patchBody.title ?? v.title;
        }
        if (old?.dirty && patchBody.blocks === undefined && Array.isArray(row.web?.blocks)) {
          patchBody.blocks = row.web.blocks;
        }
      }
      await host.domainStore.enqueue({
        domain,
        method: m,
        path: outboxPath,
        body: patchBody,
        coalesceKey: domain === "docs" ? `doc:${v.id}` : undefined,
      });
    }
    return formatResult();
  }

  row.dirty = true;
  await host.persist([row]);
  return formatResult();
}

// WKWebView's custom scheme can drop streamed file parts. Keep the boundary
// generated with the bytes, including all conversation fields used on retry.
export async function prepareDesktopUpload(config: InternalAxiosRequestConfig) {
  const path = config.url ?? "";
  if (
    config.method !== "post" ||
    !(config.data instanceof FormData) ||
    !(
      path === "/api/images" ||
      path === "/api/reference-images" ||
      /^\/api\/materials\/files(?:\/[a-f0-9]{32}\/versions)?$/.test(path) ||
      /^\/api\/conversations\/[^/]+\/(?:files|messages\/\d+\/images)$/.test(path) ||
      /^\/api\/tasks\/[^/]+\/comments\/images$/.test(path)
    )
  )
    return;
  const form = new Response(config.data);
  config.headers.setContentType(form.headers.get("Content-Type")!);
  config.data = await form.arrayBuffer();
}

const ALWAYS_ONLINE_RE =
  /^\/api\/(?:conversations|orca|ai|lookup|assistant|tianren|share|client|updates|agy-quota|presence)\b|^\/api\/materials\/shares\b|^\/api\/docs\/[^/]+\/public-shares\b|^\/api\/docs\/notes\/(?:ai-|polish-|visual-recap|originals)|^\/api\/drawings\/(?:photo-jobs|layout-jobs)|^\/api\/tasks\/[^/]+\/nl|^\/api\/calendar\/important-dates\/date-conversion$/;

function readHeaderString(headers: unknown, headerName: string): string {
  if (!headers || typeof headers !== "object") return "";
  const lower = headerName.toLowerCase();
  const getter = (headers as { get?: (name: string) => unknown }).get;
  if (typeof getter === "function") {
    const val = getter.call(headers, headerName);
    if (typeof val === "string") return val;
  }
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === lower && typeof v === "string") return v;
  }
  return "";
}

function cloneResponseData<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    return clone(value);
  }
}

export function installTransport(
  http: AxiosInstance,
  host: Host,
  network: AxiosAdapter,
) {
  const inFlightOnlineGets = new Map<
    string,
    Promise<{
      data: unknown;
      status: number;
      statusText: string;
      headers: AxiosResponse["headers"];
    }>
  >();

  http.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const path = (config.url || "").split("?")[0],
      method = (config.method || "get").toLowerCase(),
      queryString = buildQueryString(config);
    const ok = (data: unknown) => ({
      data: { code: 0, message: "success", data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const body = () =>
      typeof config.data === "string"
        ? JSON.parse(config.data)
        : config.data || {};
    if (path === "/api/auth/email/login") return ok(await host.open(body()));
    if (path === "/api/auth/session") {
      const current = host.account ?? (await host.resumeLogin?.());
      if (current) return ok(current);
      throw Object.assign(Error("请登录"), { status: 401 });
    }
    if (path === "/api/auth/logout") {
      await host.lock();
      return ok(null);
    }
    if (!host.account || !path.startsWith("/api/")) return network(config);

    const session = host.account;
    const isolated = session.accountId === "local";
    const isLocalFirst = !!host.localFirst && !isolated;
    const preference = /^\/api\/preferences\/[^/]+$/.test(path);

    const checkAccount = () => {
      if (
        session.accountId !== host.account?.accountId ||
        session.member.id !== host.account?.member.id
      )
        throw Error("账号已切换");
    };

    const connectIfNeeded = async () => {
      if (!host.online && host.canConnect && navigator.onLine && !host.offline) {
        await host.ensureConnected?.();
        checkAccount();
      }
    };

    const sendOnline = async () => {
      const canDedup =
        method === "get" &&
        !config.signal &&
        !hasBypassLocalCacheHeader(config.headers) &&
        (!config.responseType || config.responseType === "json");
      const dedupKey = canDedup
        ? `${session.accountId}:${session.member.id}:${path}?${queryString}:${readHeaderString(config.headers, "If-None-Match")}`
        : "";
      if (canDedup) {
        const pending = inFlightOnlineGets.get(dedupKey);
        if (pending) {
          const shared = await pending;
          checkAccount();
          return {
            ...shared,
            data: cloneResponseData(shared.data),
            config,
          };
        }
      }
      const execute = async () => {
        await connectIfNeeded();
        await prepareDesktopUpload(config);
        checkAccount();
        const result = await network(config);
        checkAccount();
        return result;
      };
      if (!canDedup) {
        return execute();
      }
      const promise = execute().then((result) => ({
        data: result.data,
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
      }));
      inFlightOnlineGets.set(dedupKey, promise);
      try {
        const shared = await promise;
        checkAccount();
        return {
          ...shared,
          data: cloneResponseData(shared.data),
          config,
        };
      } finally {
        if (inFlightOnlineGets.get(dedupKey) === promise) {
          inFlightOnlineGets.delete(dedupKey);
        }
      }
    };

    const findVisibleByRoute = (routePath: string): { row: Row; rawId: string; resolvedId: string } | undefined => {
      const [, , domain, id, extra] = routePath.split("/");
      if (!id || extra || (domain !== "docs" && domain !== "drawings")) return undefined;
      if (domain === "docs" && (id === "catalog" || id === "archived" || id === "note-tags")) {
        return undefined;
      }
      if (domain === "drawings" && (id === "groups" || id === "library" || id === "order")) {
        return undefined;
      }
      const rawId = decodeURIComponent(id);
      const resolvedId = resolveAliasId(host, rawId) || rawId;
      const row = host.rows.find(
        (r) =>
          visible(r) &&
          kinds[domain].includes(r.value.kind) &&
          r.value.id === resolvedId,
      );
      return row ? { row, rawId, resolvedId } : undefined;
    };

    const readHydratedSingle = async (routePath: string): Promise<Data | undefined> => {
      const match = findVisibleByRoute(routePath);
      if (!match || !match.row.bodyDeferred || !host.hydrateRow) return undefined;
      const full = await host.hydrateRow(match.row.key);
      checkAccount();
      if (!full) return undefined;
      const built = webRow(full, host.rows, session.member.id, false);
      return match.resolvedId !== match.rawId ? { ...built, id: match.rawId } : built;
    };

    const readHydratedDocsSearch = async (): Promise<Data[] | undefined> => {
      if (!host.readSearchDocs) return undefined;
      const hasDeferredDoc = host.rows.some(
        (r) =>
          visible(r) &&
          (r.value.kind === "doc" || r.value.kind === "note") &&
          !r.web?.archived &&
          r.bodyDeferred,
      );
      if (!hasDeferredDoc) return undefined;
      const baseDocs = await host.readSearchDocs();
      checkAccount();
      if (!baseDocs) return undefined;
      const byId = new Map<string, Data>();
      for (const doc of baseDocs) {
        if (doc && typeof doc.id === "string") {
          byId.set(doc.id, doc);
        }
      }
      for (const r of host.rows) {
        if (r.value.kind !== "doc" && r.value.kind !== "note") continue;
        if (r.deleted || r.purge || (r.deadline && r.deadline <= seconds()) || r.web?.archived) {
          byId.delete(r.value.id);
          continue;
        }
        if (!r.bodyDeferred || r.dirty) {
          byId.set(r.value.id, webRow(r, host.rows, session.member.id, false));
        }
      }
      return [...byId.values()];
    };

    const hydrateTargetForWrite = async (routeMethod: string, routePath: string) => {
      if (!host.hydrateRow) return;
      const [, , domain, id, extra] = routePath.split("/");
      let targetDomain: "docs" | "drawings" | undefined;
      let rawId: string | undefined;
      if (domain === "docs" && id && !extra && routeMethod === "patch") {
        targetDomain = "docs";
        rawId = decodeURIComponent(id);
      } else if (domain === "docs" && id === "notes" && extra && routeMethod === "put") {
        targetDomain = "docs";
        rawId = decodeURIComponent(extra);
      } else if (
        domain === "drawings" &&
        id &&
        id !== "order" &&
        id !== "groups" &&
        id !== "library" &&
        ((!extra && (routeMethod === "put" || routeMethod === "patch")) ||
          (extra === "copy" && routeMethod === "post"))
      ) {
        targetDomain = "drawings";
        rawId = decodeURIComponent(id);
      }
      if (!targetDomain || !rawId) return;
      const resolvedId = resolveAliasId(host, rawId) || rawId;
      const targetRow = host.rows.find(
        (r) =>
          visible(r) &&
          kinds[targetDomain!].includes(r.value.kind) &&
          r.value.id === resolvedId,
      );
      if (!targetRow?.bodyDeferred) return;
      const full = await host.hydrateRow(targetRow.key);
      checkAccount();
      if (!full) return;
      if (host.replaceHydratedRow) {
        host.replaceHydratedRow(full);
      } else {
        const idx = host.rows.findIndex((r) => r.key === full.key);
        if (idx >= 0) host.rows[idx] = full;
      }
    };

    // ---- 本地优先模式（7 大模块全本地读写 + 按需静默连网） ----
    if (isLocalFirst) {
      // 1. 文档协同在场本地 0ms 短路
      if (/^\/api\/docs\/[^/]+\/presence$/.test(path)) {
        if (method === "post") {
          return ok({ peers: [], rev: body()?.rev ?? 1, doc: null });
        }
        return ok(null);
      }

      // 2. 始终直连远端的实时接口（消息、AI、划词、分享、外部日历连接/更新/快照/断开等）
      const feedWrite =
        /^\/api\/calendar\/agenda\/feeds(?:\/[^/]+(?:\/snapshot)?)?$/.test(path) &&
        method !== "get";
      if (ALWAYS_ONLINE_RE.test(path) || feedWrite) {
        const result = await sendOnline();
        if (feedWrite && result.status === 200) {
          const envelope =
            typeof result.data === "string" ? JSON.parse(result.data) : result.data;
          if (envelope?.code === 0) {
            await host.domainStore?.syncCacheFromResponse(
              method,
              path,
              queryString,
              undefined,
              method === "delete" ? null : envelope.data,
            );
          }
        }
        return result;
      }

      // 3. 偏好设置：读先看本机 SQLCipher，写直接落盘 + 幂等入队
      if (preference) {
        if (method === "get") {
          const saved = await host.preference(path);
          if (saved !== null) return ok({ value: saved });
          if (!host.offline && navigator.onLine && (host.online || host.canConnect)) {
            try {
              const result = await sendOnline();
              const envelope =
                typeof result.data === "string" ? JSON.parse(result.data) : result.data;
              if (envelope?.code === 0) {
                await host.preference(path, envelope.data?.value ?? "");
              }
              return result;
            } catch {
              return ok({ value: "" });
            }
          }
          return ok({ value: "" });
        }
        const value = body()?.value ?? "";
        await host.preference(path, value);
        await host.domainStore?.enqueue({
          domain: "preferences",
          method: "put",
          path,
          body: { value },
          coalesceKey: `pref:${path}`,
        });
        return ok(null);
      }

      // 4. 二进制文件/图片上传（在线执行，完成后回写本地列表缓存）
      if (method === "post" && config.data instanceof FormData) {
        if (host.offline || !navigator.onLine) {
          throw Error("上传文件需要联网");
        }
        const result = await sendOnline();
        if (result.status >= 200 && result.status < 300) {
          const envelope =
            typeof result.data === "string" ? JSON.parse(result.data) : result.data;
          if (envelope?.code === 0) {
            await host.domainStore?.syncCacheFromResponse(
              method,
              path,
              queryString,
              undefined,
              envelope.data,
            );
          }
        }
        return result;
      }

      // 5. GET：本地优先命中，未命中、外部日历或显式绕过缓存时回源一次并写入本地缓存
      if (method === "get") {
        const bypassLocalCache = hasBypassLocalCacheHeader(config.headers);
        const isExternalFeedRead =
          path === "/api/calendar/agenda/feeds" ||
          /^\/api\/calendar\/agenda\/feeds\/[^/]+$/.test(path);
        const drawingGetMatch = /^\/api\/drawings\/([^/]+)$/.exec(path);
        const drawingGetRawId =
          drawingGetMatch &&
          drawingGetMatch[1] !== "groups" &&
          drawingGetMatch[1] !== "library" &&
          drawingGetMatch[1] !== "order"
            ? decodeURIComponent(drawingGetMatch[1])
            : undefined;
        const drawingGetResolvedId = drawingGetRawId
          ? resolveAliasId(host, drawingGetRawId) || drawingGetRawId
          : undefined;
        const isUnsyncedLocalDrawing =
          Boolean(drawingGetResolvedId && drawingGetResolvedId.startsWith("local-"));

        if (!isExternalFeedRead && (!bypassLocalCache || isUnsyncedLocalDrawing)) {
          if (path === "/api/docs") {
            const searchDocs = await readHydratedDocsSearch();
            if (searchDocs !== undefined) return ok(searchDocs);
          } else {
            const hydratedSingle = await readHydratedSingle(path);
            if (hydratedSingle !== undefined) return ok(hydratedSingle);
          }
        }

        const saved = readLocal(host, path, queryString);
        const allowEmptyCollection =
          Array.isArray(saved) &&
          saved.length === 0 &&
          host.rows.length === 0 &&
          !host.offline &&
          navigator.onLine &&
          (host.online || host.canConnect) &&
          /^\/api\/(docs|kbs|tasks|projects|drawings)/.test(path);

        if (
          saved !== undefined &&
          !allowEmptyCollection &&
          !isExternalFeedRead &&
          (!bypassLocalCache || isUnsyncedLocalDrawing)
        ) {
          return ok(saved);
        }

        if (!host.offline && navigator.onLine && (host.online || host.canConnect)) {
          try {
            if (drawingGetRawId && drawingGetResolvedId && drawingGetResolvedId !== drawingGetRawId && config.url) {
              config = { ...config, url: config.url.replace(drawingGetRawId, drawingGetResolvedId) };
            }
            const result = await sendOnline();
            if (result.status === 200) {
              const envelope =
                typeof result.data === "string" ? JSON.parse(result.data) : result.data;
              if (envelope?.code === 0) {
                if (path === "/api/drawings/groups")
                  host.cacheDrawingGroups?.(envelope.data);
                if (
                  /^\/api\/docs\/[^/]+$/.test(path) &&
                  path !== "/api/docs/catalog" &&
                  path !== "/api/docs/archived" &&
                  path !== "/api/docs/note-tags" &&
                  envelope.data?.id
                ) {
                  await upsertRemoteDocRow(host, envelope.data);
                }
                if (/^\/api\/tasks\/[^/]+$/.test(path) && envelope.data?.id) {
                  await upsertRemoteTaskRow(host, envelope.data);
                }
                if (drawingGetRawId && envelope.data?.id) {
                  await upsertRemoteDrawingRow(host, envelope.data, {
                    forceClean: hasResetLocalHeader(config.headers),
                  });
                }
                await host.domainStore?.syncCacheFromResponse(
                  method,
                  path,
                  queryString,
                  undefined,
                  envelope.data,
                );
              }
            }
            return result;
          } catch (e) {
            const httpStatus =
              (e as { response?: { status?: number }; status?: number })?.response?.status ??
              (e as { status?: number })?.status;
            // 真正的 404 表示服务端未部署该接口或资源不存在，不可伪装成离线空列表
            if (httpStatus === 404) {
              const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
              if (taskMatch) {
                const taskId = resolveAliasId(host, decodeURIComponent(taskMatch[1]));
                const staleRow = host.rows.find(
                  (r) => !r.dirty && !r.deleted && r.value.kind === "task" && r.value.id === taskId,
                );
                if (staleRow) {
                  await host.persist([{ ...staleRow, purge: true }]);
                }
              }
              throw e;
            }
            if (saved !== undefined) return ok(saved);
            const fallback = offlineFallback(host, path, queryString);
            if (fallback !== undefined) return ok(fallback);
            throw e;
          }
        }

        if (saved !== undefined) return ok(saved);
        const fallback = offlineFallback(host, path, queryString);
        if (fallback !== undefined) return ok(fallback);
        throw Object.assign(Error("当前离线，此内容尚未缓存到本地"), {
          code: "OFFLINE_UNCACHED",
        });
      }

      // 6. 写操作：优先写本地 SQLCipher + outbox，不再立即触发 sync()
      // 显式绕过本地缓存的画板保存（例如「以本机覆盖云端」）直连远端确认，成功后立即清理本机脏态/冲突态。
      const drawingPutMatch = method === "put" ? /^\/api\/drawings\/([^/]+)$/.exec(path) : null;
      const drawingPutRawId =
        drawingPutMatch && drawingPutMatch[1] !== "order"
          ? decodeURIComponent(drawingPutMatch[1])
          : undefined;
      if (drawingPutRawId && hasBypassLocalCacheHeader(config.headers)) {
        const resolvedDrawingId = resolveAliasId(host, drawingPutRawId) || drawingPutRawId;
        if (!resolvedDrawingId.startsWith("local-")) {
          if (host.offline || !navigator.onLine || (!host.online && !host.canConnect)) {
            throw Error("当前离线，无法覆盖云端版本，本机草稿已保留");
          }
          if (resolvedDrawingId !== drawingPutRawId && config.url) {
            config = { ...config, url: config.url.replace(drawingPutRawId, resolvedDrawingId) };
          }
          const result = await sendOnline();
          if (result.status >= 200 && result.status < 300) {
            const envelope =
              typeof result.data === "string"
                ? (() => {
                    try {
                      return JSON.parse(result.data);
                    } catch {
                      return null;
                    }
                  })()
                : result.data;
            if (envelope?.code === 0 && envelope.data?.id) {
              await upsertRemoteDrawingRow(host, envelope.data, { forceClean: true });
            }
          }
          return result;
        }
      }

      try {
        await hydrateTargetForWrite(method, path);
        const localResult = await writeLocal(
          host,
          method,
          path,
          body(),
          queryString,
          normalizeHeaders(config.headers),
        );
        return ok(localResult);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const canPassthrough =
          msg === "此操作需要联网，输入已保留" ||
          msg === "此删除操作需要联网" ||
          (msg === "请先联网下载此内容" && !/\/local-[0-9a-f]{32}\b/.test(path));
        if (
          canPassthrough &&
          !host.offline &&
          navigator.onLine &&
          (host.online || host.canConnect)
        ) {
          const result = await sendOnline();
          if (result.status >= 200 && result.status < 300) {
            const envelope =
              typeof result.data === "string"
                ? (() => {
                    try {
                      return JSON.parse(result.data);
                    } catch {
                      return null;
                    }
                  })()
                : result.data;
            if (envelope?.code === 0) {
              if (method === "post" && /^\/api\/docs\/[^/]+\/move$/.test(path) && envelope.data?.doc?.id) {
                await applyRemoteDocMove(host, envelope.data);
              } else if (/^\/api\/docs(?:\/[^/]+)?$/.test(path) && envelope.data?.id) {
                await upsertRemoteDocRow(host, envelope.data);
              } else if (/^\/api\/(?:tasks|todo)\b/.test(path)) {
                let upsertedTask = false;
                const payloadData = envelope.data;
                if (payloadData && typeof payloadData === "object") {
                  if (payloadData.task && typeof payloadData.task === "object" && payloadData.task.id) {
                    await upsertRemoteTaskRow(host, payloadData.task);
                    upsertedTask = true;
                  }
                  if (Array.isArray(payloadData.tasks)) {
                    for (const item of payloadData.tasks) {
                      if (item && typeof item === "object" && item.id) {
                        await upsertRemoteTaskRow(host, item);
                        upsertedTask = true;
                      }
                    }
                  }
                  if (Array.isArray(payloadData)) {
                    for (const item of payloadData) {
                      if (item && typeof item === "object" && item.id && typeof item.editVersion === "string") {
                        await upsertRemoteTaskRow(host, item);
                        upsertedTask = true;
                      }
                    }
                  } else if (
                    !upsertedTask &&
                    typeof payloadData.id === "string" &&
                    typeof payloadData.editVersion === "string"
                  ) {
                    await upsertRemoteTaskRow(host, payloadData);
                    upsertedTask = true;
                  }
                }
                if (!upsertedTask) {
                  const taskIdMatch = /^\/api\/tasks\/([^/]+)/.exec(path);
                  const targetTaskId = taskIdMatch
                    ? resolveAliasId(host, decodeURIComponent(taskIdMatch[1]))
                    : undefined;
                  const targetRow = targetTaskId
                    ? host.rows.find(
                        (r) =>
                          visible(r) &&
                          r.value.kind === "task" &&
                          r.value.id === targetTaskId,
                      )
                    : undefined;
                  if (targetRow) {
                    await host.persist([{ ...targetRow, refresh: true }]);
                  }
                  if (!host.offline && navigator.onLine) {
                    void host.sync();
                  }
                }
              }
            }
          }
          return result;
        }
        throw err;
      }
    }

    // ---- 非本地优先（兼容原有在线优先 / 独立本地空间模式） ----
    const local = () => readLocal(host, path, queryString);
    const offlinePreference = async () => {
      if (method === "get") return ok({ value: await host.preference(path) });
      if (method === "put" && isolated) {
        await host.preference(path, body().value);
        return ok(null);
      }
      // Existing web preference composables keep a per-account pending marker on failed writes.
      throw Error("偏好已暂存在本机，联网后请重试同步");
    };
    if (preference && (!host.online || host.offline || !navigator.onLine))
      return offlinePreference();
    if (
      method === "put" &&
      /^\/api\/tasks\/[^/]+\/operations\/[^/]+$/.test(path) &&
      (host.offline ||
        !navigator.onLine ||
        host.rows.some(
          (r) =>
            r.dirty &&
            r.value.kind === "task" &&
            r.value.id === body().task?.id,
        ))
    ) {
      const result = await writeLocal(host, method, path, body(), queryString);
      if (host.online && !host.offline) void host.sync();
      return ok(result);
    }
    if (host.online && !host.offline && navigator.onLine) {
      try {
        const result = await sendOnline();
        if (method === "get" && path === "/api/drawings/groups" && result.status === 200) {
          const envelope =
            typeof result.data === "string" ? JSON.parse(result.data) : result.data;
          if (envelope?.code === 0) host.cacheDrawingGroups?.(envelope.data);
        }
        if (preference && result.status === 200) {
          const envelope =
            typeof result.data === "string"
              ? JSON.parse(result.data)
              : result.data;
          if (envelope?.code === 0)
            await host.preference(
              path,
              method === "put" ? body().value : (envelope.data?.value ?? ""),
            );
        }
        if (
          method !== "get" &&
          /^\/api\/(docs|tasks|drawings|projects|kbs)\b/.test(path)
        )
          void host.sync();
        return result;
      } catch (e) {
        const status = (e as { response?: { status?: number } }).response
          ?.status;
        if (
          session.accountId !== host.account?.accountId ||
          session.member.id !== host.account?.member.id ||
          method !== "get" ||
          (status && status !== 503)
        )
          throw e;
        if (preference) return offlinePreference();
        const saved = local();
        if (saved === undefined) throw e;
        return ok(saved);
      }
    }
    if (method !== "get") {
      await hydrateTargetForWrite(method, path);
      return ok(await writeLocal(host, method, path, body(), queryString));
    }
    if (path === "/api/docs") {
      const searchDocs = await readHydratedDocsSearch();
      if (searchDocs !== undefined) return ok(searchDocs);
    } else {
      const hydratedSingle = await readHydratedSingle(path);
      if (hydratedSingle !== undefined) return ok(hydratedSingle);
    }
    const saved = local();
    if (saved === undefined) throw Error("当前离线，此功能需要联网");
    return ok(saved);
  };
}
