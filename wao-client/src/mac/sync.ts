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
export type Item = {
  id: string;
  kind: Kind;
  title: string;
  body: string | null;
  shared: boolean;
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
};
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
export function create(kind: Kind, parent?: Row): Row {
  const key = uid();
  const value: Item = {
    kind,
    id: "local-" + key,
    title: "未命名" + labels[kind],
    body:
      kind === "drawing"
        ? JSON.stringify({
            type: "excalidraw",
            version: 2,
            elements: [],
            files: {},
            appState: {},
          })
        : "",
    shared: !!parent?.value.shared,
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
      (r.value.parent === op.value.id || r.value.folder === op.value.id),
  );
  return [
    result,
    ...children.map((r) => ({
      ...r,
      value: {
        ...r.value,
        parent: r.value.parent === op.value.id ? receipt.id : r.value.parent,
        folder:
          r.value.folder === op.value.id
            ? receipt.id
            : r.value.kind === "doc"
              ? receipt.folder
              : r.value.folder,
      },
    })),
  ];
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

function resolveVersion(old: Row, fresh: Row): Row {
  const merged = mergeDraft(old, fresh);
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
    const nextRemoteRev = Number(freshWeb?.revision || 0);
    const syncedFromRevision =
      selfConvergedDrawing && nextRemoteRev > 0 && prevLocalRev > nextRemoteRev
        ? prevLocalRev
        : undefined;
    const fresh: Row = {
      key: old?.key || uid(),
      copies: old?.copies,
      files: old?.files.filter(
        (f) => f.path ? (serialized ??= JSON.stringify(item)).includes(f.path) : !old.dirty,
      ) || [],
      web: freshWeb,
      base: item,
      value: item,
      deadline,
      ...(syncedFromRevision !== undefined ? { syncedFromRevision } : {}),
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
    version: "",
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
