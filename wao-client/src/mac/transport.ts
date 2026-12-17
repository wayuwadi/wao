import { toRaw } from "vue";
import { clone, create, seconds, uid, type Row, type Kind } from "./sync";
import type {
  AxiosInstance,
  AxiosAdapter,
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
  localDrawings?(accountId: string, member: string): ReturnType<typeof import("./drawingCache").drawingCache> | undefined;
  cacheDrawingGroups?(index: import("../../../wao-web/src/types/drawingDirectory").DrawingGroupIndex): void;
  resumeLogin?(): Promise<Account | undefined>;
  lock(): Promise<void>;
  account?: Account;
  online: boolean;
  rows: Row[];
  preference(key: string, value?: string): Promise<string | null>;
  hasUnsaved?(key: string): boolean;
  persist(rows: Row[]): Promise<void>;
  offline: boolean;
  sync(): Promise<void>;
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
  "/api/schedule",
  "/api/suggestions",
  "/api/goals",
  "/api/jobs",
];
const visible = (row: Row) =>
  !row.deleted && (!row.deadline || row.deadline > seconds());
export function webRow(row: Row, rows: Row[], member: string): Data {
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
      (r) => visible(r) && r.value.parent === id && r.value.kind === "doc",
    );
    const ids = new Set([
      ...(raw.folders ?? []).map((folder: Data) => folder.id),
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
      project: null,
      perm: v.status || "仅自己",
      folders: [...ids].map((f, i) => ({
        id: f,
        name:
          raw.folders?.find((x: Data) => x.id === f)?.name ||
          "文档" + (i ? " " + (i + 1) : ""),
        docs: docs
          .filter((r) => (r.value.folder || v.folder || "f-" + id) === f)
          .map((r) => r.value.id),
      })),
    };
  }
  if (v.kind === "doc" || v.kind === "note")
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
      kbId: v.kind === "note" ? "kb-notes" : v.parent,
      folderId:
        v.folder || (v.kind === "note" ? "kb-notes-f" : "f-" + v.parent),
      rev: raw.rev || Number(v.version?.split(":")[0]) || 1,
    };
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
  return {
    revision: 1,
    updatedAt: updated,
    createdAt: updated,
    ...common,
    sceneJson: body,
    kbId: v.parent,
  };
}
// Only use versioned, clean snapshots as a first paint. They are never a server acknowledgement.
// Do not share mutable task arrays or editor objects with the native sync model.
export function localPreview(rows: Row[], member: string, domain: "notes" | "workspace") {
  const notes: Data[] = [], kbs: Data[] = [], projects: Data[] = [], tasks: Data[] = [];
  const now = seconds();
  for (const item of rows) {
    const r = toRaw(item);
    const v = r.value;
    if ((domain === "notes" ? v.kind !== "note" : !["kb", "project", "task"].includes(v.kind)) ||
        !r.base || !r.web || r.web.id !== v.id || r.dirty || r.deleted || r.purge || r.refresh ||
        r.blocked || r.flight || r.taskFlight || r.conflict || (v.shared && !r.deadline) ||
        (r.deadline && r.deadline <= now)) continue;
    if (v.kind === "note") {
      if (r.web.author !== member || v.shared || !r.web.rev) continue;
      notes.push({ ...webRow(r, [], member), detailLoaded: false });
    } else if (v.kind === "task") {
      if (r.web.editVersion && Array.isArray(r.web.subs)) tasks.push(r.web);
    } else if (v.kind === "project") projects.push(r.web);
    else if (Array.isArray(r.web.folders)) kbs.push(r.web);
  }
  const snapshot = { notes, tasks, projects, kbs };
  try { return structuredClone(snapshot); }
  catch { return clone(snapshot); } // Nested Vue proxies after a local commit.
}

export function readLocal(host: Host, path: string) {
  const user = host.account!.member;
  if (path === "/api/members") return [user];
  if (path === "/api/org") return { id: "local", name: "本机", memberCount: 1 };
  if (path === "/api/drawings/groups") return host.localDrawings?.(host.account!.accountId, user.id)?.groups ?? { groups: [], assignments: [] };
  if (lists.includes(path)) return [];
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
  if (id && !(domain === "docs" && id === "catalog")) {
    const found = rows.find((r) => r.value.id === id);
    return found ? webRow(found, host.rows, user.id) : undefined;
  }
  const result = rows.map((r) => webRow(r, host.rows, user.id));
  if (domain === "kbs")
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
      folders: [
        {
          id: "kb-notes-f",
          name: "小记",
          docs: host.rows
            .filter((r) => visible(r) && r.value.kind === "note")
            .map((r) => r.value.id),
        },
      ],
    });
  return result;
}
export async function writeLocal(
  host: Host,
  method: string,
  path: string,
  data: Data,
) {
  const user = host.account!.member;
  const [, , domain, id, extra, op] = path.split("/");
  const note = domain === "docs" && id === "notes" && extra && method === "put";
  const taskOp =
    domain === "tasks" && extra === "operations" && op && method === "put";
  const localFolder = host.account!.accountId === "local" &&
    domain === "kbs" && extra === "folders" &&
    ((method === "post" && !op) || (method === "patch" && !!op));
  if (!kinds[domain] || (extra && !note && !taskOp && !localFolder))
    throw Error("此操作需要联网，输入已保留");
  const old = host.rows.find(
    (r) =>
      visible(r) &&
      kinds[domain].includes(r.value.kind) &&
      r.value.id === (note ? extra : id),
  );
  if (localFolder) {
    if (!old) throw Error("未找到知识库");
    const name = data.name?.trim();
    if (!name || name.length > 120) throw Error("请输入 1 到 120 个字符的分组名称");
    const row = clone(old);
    const folders: Data[] = webRow(row, host.rows, user.id).folders;
    const folder = op ? folders.find((item) => item.id === op) : { id: uid(), name, docs: [] };
    if (!folder) throw Error("未找到分组");
    folder.name = name;
    if (!op) folders.push(folder);
    row.value.folder ??= folder.id;
    row.web = { ...row.web, folders };
    row.dirty = true;
    await host.persist([row]);
    return folder;
  }
  if (note && old) return webRow(old, host.rows, user.id);
  if (taskOp) {
    if (data.accountId !== host.account!.accountId || data.task?.id !== id)
      throw Error("任务账号或编号不匹配");
    if (old?.base && !old.web?.editVersion) throw Error("请先联网更新任务版本");
    if (old?.web?.localOperation === op) {
      if (host.hasUnsaved?.(old.key)) await host.persist([old]);
      return webRow(old, host.rows, user.id);
    }
    data = { ...data.task, localOperation: op };
  }
  if (!old && !(note || taskOp || (!id && method === "post")))
    throw Error("请先联网下载此内容");
  if (old && !["put", "patch", "delete"].includes(method))
    throw Error("此操作需要联网");
  if (method === "delete") {
    if (!old || domain !== "docs") throw Error("此删除操作需要联网");
    await host.persist([
      { ...old, deleted: true, dirty: true, purge: !old.base && !old.flight },
    ]);
    return null;
  }
  const kind = old?.value.kind || (note ? "note" : kinds[domain][0]);
  const parentId = data.kbId || data.project || old?.value.parent;
  const parent = host.rows.find((r) => visible(r) && r.value.id === parentId);
  if (kind === "doc" && !old) {
    if (parent?.value.kind !== "kb") throw Error("请先下载所属知识库");
    const folders: Data[] = webRow(parent, host.rows, user.id).folders;
    if (!folders.some((folder) => folder.id === (data.folderId ?? parent.value.folder)))
      throw Error("请先创建或选择知识库分组");
  }
  if (old?.blocked) throw Error("本机修改已保留，正在等待同步，请稍后重试");
  if (kind === "kb" && old) throw Error("知识库权限和目录管理需要联网");
  if (
    host.account!.accountId !== "local" &&
    !taskOp &&
    (data.tags?.length ||
      data.links?.length ||
      data.images?.length ||
      data.sourceInputIds?.length)
  )
    throw Error("此项含需要联网的字段，输入已保留");
  const row = old ? clone(old) : create(kind, parent);
  const before = webRow(row, host.rows, user.id);
  if (
    old &&
    ((data.expectedRev != null && data.expectedRev !== before.rev) ||
      (kind === "drawing" &&
        data.revision != null &&
        data.revision !== before.revision))
  )
    throw Error("内容已修改，请刷新后重试");
  const now = new Date().toISOString();
  row.web = {
    ...row.web,
    ...data,
    updated: now,
    updatedAt: now,
    created: old?.web?.created || now,
    createdAt: old?.web?.createdAt || now,
    rev: old ? before.rev + 1 : 1,
    revision: old ? before.revision + 1 : 1,
  };
  const v = row.value;
  if (note) v.id = extra;
  if (taskOp) {
    v.id = id;
    v.parent = data.project || null;
    v.folder = data.parentTaskId || null;
    if (v.parent && !parent) throw Error("请先下载所属项目");
    if (
      v.parent &&
      !v.parent.startsWith("local-") &&
      host.account!.accountId !== "local"
    ) {
      v.shared = true;
      row.deadline = old?.deadline || parent?.deadline || seconds() + 604800;
    }
  }
  if (data.content) v.rich = data.content;
  v.body =
    data.content?.markdown ??
    data.sceneJson ??
    data.desc ??
    data.goal ??
    data.blocks?.map((b: Data) => b.p || b.h || "").join("\n") ??
    v.body;
  v.title =
    (data.title ?? data.name ?? (old ? v.title : "")).trim() ||
    v.body?.split("\n")[0]?.slice(0, 60) ||
    v.title;
  v.status = data.status ?? v.status;
  v.due = data.due ?? v.due;
  v.folder = data.folderId ?? data.parentTaskId ?? v.folder;
  row.dirty = true;
  await host.persist([row]);
  return webRow(row, host.rows, user.id);
}
// WKWebView's custom scheme can drop streamed file parts. Keep the boundary
// generated with the bytes, including all conversation fields used on retry.
export async function prepareDesktopUpload(config: InternalAxiosRequestConfig) {
  const path = config.url ?? "";
  if (config.method !== "post" || !(config.data instanceof FormData) ||
      !(path === "/api/images" ||
        path === "/api/reference-images" ||
        /^\/api\/materials\/files(?:\/[a-f0-9]{32}\/versions)?$/.test(path) ||
        /^\/api\/conversations\/[^/]+\/(?:files|messages\/\d+\/images)$/.test(path) ||
        /^\/api\/tasks\/[^/]+\/comments\/images$/.test(path))) return;
  const form = new Response(config.data);
  config.headers.setContentType(form.headers.get("Content-Type")!);
  config.data = await form.arrayBuffer();
}

export function installTransport(
  http: AxiosInstance,
  host: Host,
  network: AxiosAdapter,
) {
  http.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const path = (config.url || "").split("?")[0],
      method = config.method || "get";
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
      const current = host.account ?? await host.resumeLogin?.();
      if (current) return ok(current);
      throw Object.assign(Error("请登录"), { status: 401 });
    }
    if (path === "/api/auth/logout") {
      await host.lock();
      return ok(null);
    }
    if (!host.account || !path.startsWith("/api/")) return network(config);
    const local = () => readLocal(host, path);
    const preference = /^\/api\/preferences\/[^/]+$/.test(path);
    const session = host.account;
    const isolated = session.accountId === "local";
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
      const result = await writeLocal(host, method, path, body());
      if (host.online && !host.offline) void host.sync();
      return ok(result);
    }
    if (host.online && !host.offline && navigator.onLine) {
      try {
        await prepareDesktopUpload(config);
        if (session.accountId !== host.account?.accountId || session.member.id !== host.account?.member.id)
          throw Error("账号已切换");
        const result = await network(config);
        if (
          session.accountId !== host.account?.accountId ||
          session.member.id !== host.account?.member.id
        )
          throw Error("账号已切换");
        if (method === "get" && path === "/api/drawings/groups" && result.status === 200) {
          const envelope = typeof result.data === "string" ? JSON.parse(result.data) : result.data;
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
    if (method !== "get")
      return ok(await writeLocal(host, method, path, body()));
    const saved = local();
    if (saved === undefined) throw Error("当前离线，此功能需要联网");
    return ok(saved);
  };
}
