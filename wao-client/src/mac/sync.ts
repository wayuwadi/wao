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
};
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
export function reconcile(rows: Row[], kind: Kind, page: Page): Row[] {
  const local = [...rows, ...(page.renewed || [])].filter(
    (r) => r.value.kind === kind && r.base,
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
    if (old?.dirty) {
      if (
        old.base?.version === item.version ||
        old.flight ||
        (!old.blocked && kind === "task" && !old.deleted)
      ) {
        changes.push({
          ...old,
          deadline,
          value: { ...old.value, shared: item.shared },
        });
      } else
        changes.push({ ...old, deadline, conflict: item, blocked: "版本冲突" });
    } else
      changes.push({
        key: old?.key || uid(),
        files:
          old?.files.filter(
            (f) => !f.path || (serialized ??= JSON.stringify(item)).includes(f.path),
          ) || [],
        web: page.web?.[item.id],
        base: item,
        value: item,
        deadline,
      });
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
