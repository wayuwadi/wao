// @vitest-environment jsdom
import { flushPromises, mount } from "@vue/test-utils";
import { relaunch } from "@tauri-apps/plugin-process";
import { it, expect, vi, afterEach } from "vitest";
import Workspace from "./Workspace.vue";
import { clearToasts, useToastHost } from "../../../wao-web/src/composables/toast";
import { clone, type Row } from "./sync";
import { readLocal, writeLocal, type Host } from "./transport";
const native = vi.hoisted(() => vi.fn(() => false));
const remote = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: remote,
  isTauri: native,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "1.1.10"),
}));
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({
  register: vi.fn(async () => {}),
  unregisterAll: vi.fn(async () => {}),
}));
afterEach(() => {
  native.mockReturnValue(false);
  clearToasts();
  vi.clearAllMocks();
  localStorage.clear();
});
it("网页小记、知识库、待办和草图经同一接口离线提交，锁定并重新打开后可读", async () => {
  const data = new Map<string, Row>();
  let fail = false;
  remote.mockImplementation(async (_cmd: string, { action, args }) => {
    if (action === "update_windows") return [];
    if (action === "open") return { profile: "local", online: false };
    if (_cmd === "workspace_snapshot") return new TextEncoder().encode(JSON.stringify([...data.values()])).buffer;
    if (action === "commit") {
      if (fail) throw Error("磁盘空间不足");
      for (const row of args.rows)
        if (row.purge) data.delete(row.key);
        else data.set(row.key, clone(row));
    }
  });
  const view = mount(Workspace);
  const host = view.vm as unknown as Host;
  await host.open({ profile: "local" });
  expect(view.text()).not.toContain("网页版");
  const note = {
    title: "离线小记",
    blocks: [{ p: "正文" }],
    content: { version: 1, document: null, markdown: "正文" },
  };
  await writeLocal(host, "put", "/api/docs/notes/n1", note);
  await writeLocal(host, "put", "/api/docs/notes/n1", note);
  const kb = await writeLocal(host, "post", "/api/kbs", { name: "文档库" });
  expect(kb!.folders).toEqual([]);
  await expect(writeLocal(host, "post", "/api/docs", {
    kbId: kb!.id,
    ...note,
  })).rejects.toThrow("请先创建或选择知识库分组");
  const path = "/api/kbs/" + kb!.id + "/folders";
  const folder = await writeLocal(host, "post", path, { name: "分组" });
  await writeLocal(host, "patch", path + "/" + folder!.id, { name: "资料" });
  await writeLocal(host, "post", "/api/docs", {
    kbId: kb!.id,
    folderId: folder!.id,
    ...note,
  });
  await writeLocal(host, "put", "/api/tasks/t1/operations/op1", {
    accountId: "local",
    task: { id: "t1", pr: "P1", title: "买菜", status: "待办" },
  });
  await writeLocal(host, "post", "/api/drawings", {
    title: "画板",
    sceneJson: "{}",
  });
  expect(data.size).toBe(5);
  await host.lock();
  expect(host.rows).toHaveLength(0);
  await host.open({ profile: "local" });
  expect(readLocal(host, "/api/kbs/" + kb!.id)).toMatchObject({
    folders: [{ id: folder!.id, name: "资料", docs: [expect.any(String)] }],
  });
  expect(readLocal(host, "/api/docs/catalog")).toHaveLength(2);
  expect(readLocal(host, "/api/docs/n1")).toMatchObject({
    title: "离线小记",
    content: note.content,
  });
  expect(readLocal(host, "/api/tasks")).toMatchObject([
    { id: "t1", pr: "P1", title: "买菜" },
  ]);
  expect(readLocal(host, "/api/drawings")).toMatchObject([{ title: "画板" }]);
  fail = true;
  await expect(
    writeLocal(host, "patch", "/api/docs/n1", { title: "失败输入" }),
  ).rejects.toThrow("磁盘空间不足");
  expect([...data.values()][0].value.title).toBe("离线小记");
  expect(remote.mock.calls.some(([, p]) => p.action?.startsWith("sync/"))).toBe(
    false,
  );
  view.unmount();
});

it("设置直达 Mac 对应分区，普通入口仍从顶部打开", async () => {
  remote.mockImplementation(async (cmd, { action }) => {
    if (action === "open") return { profile: "local", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
  });
  const view = mount(Workspace, { attachTo: document.body });
  await view.vm.open({ profile: "local" });
  const popup = view.findAll("dialog").find(item => !item.attributes("aria-label"))!.element;
  Object.assign(popup, { showModal: vi.fn(), close: vi.fn() });
  for (const id of ["mac-sync", "mac-startup", "mac-keys", "mac-capture", "mac-update", "mac-backup"]) {
    await view.vm.details(id);
    expect(document.activeElement?.getAttribute("data-mac-setting")).toBe(id);
  }
  popup.scrollTop = 150;
  await view.vm.details();
  expect(popup.scrollTop).toBe(0);
  view.unmount();
});

it("独立空间重开四象限偏好，不把失败的线上请求伪装成空数据", async () => {
  const { installTransport } = await import("./transport");
  const axios = (await import("../../../wao-web/node_modules/axios/index.js"))
    .default;
  const network = vi.fn();
  const http = axios.create();
  const prefs = new Map<string, string>();
  const host = {
    account: { accountId: "local", member: { id: "local" } },
    rows: [],
    online: false,
    offline: true,
    async preference(key: string, value?: string) {
      if (value !== undefined) prefs.set(key, value);
      return prefs.get(key) ?? null;
    },
  } as unknown as Host;
  installTransport(http, host, network);
  const path = "/api/preferences/todo-display-v1";
  await http.put(path, { value: "quadrant" });
  expect((await http.get(path)).data.data.value).toBe("quadrant");
  await expect(http.get("/api/unknown")).rejects.toThrow("联网");
  expect(network).not.toHaveBeenCalled();
});

it.each([false, true])(
  "首次备份可取消，确认后只写入已配置的目标，配置文件夹 %s",
  async (folder) => {
    const session = {
      profile: "a".repeat(64),
      account: "a",
      member: "m",
      online: true,
      folder: folder ? "demo" : undefined,
      lastBackup: String(Math.floor(Date.now() / 1000)),
    };
    const backup = vi.fn();
    remote.mockImplementation(async (_cmd: string, { action, args }) => {
      if (action === "open" || action === "info") return session;
      if (_cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
      if (action === "sync/status") return { protocol: 1, partner: "other" };
      if (action === "sync/bootstrap")
        return { items: [], removed: [], more: false, total: 0 };
      if (action === "backup") {
        backup(args);
        return folder ? "已写入文件夹 · 服务器已校验" : "服务器已校验";
      }
    });
    const view = mount(Workspace);
    for (const dialog of view.findAll("dialog")) {
      Object.assign(dialog.element, { showModal: vi.fn(), close: vi.fn() });
    }
    const host = view.vm as unknown as Host & { details(): Promise<void> };
    await host.open({ email: "a@example.invalid" });
    await host.details();
    const click = async (text: string) =>
      view
        .findAll("button")
        .find((b) => b.text() === text)!
        .trigger("click");
    if (!folder) expect(view.text()).toContain("无需选文件夹");
    await click("立即备份");
    expect(view.get(".decision").text()).toContain("单独保存恢复密钥");
    await click("取消");
    expect(backup).not.toHaveBeenCalled();
    await click("立即备份");
    await click("确认继续");
    await (await import("@vue/test-utils")).flushPromises();
    expect(backup).toHaveBeenCalledExactlyOnceWith({
      cloud: folder,
      server: true,
      manual: true,
    });
    expect(view.text()).toContain(
      folder ? "已写入文件夹 · 服务器已校验" : "服务器已校验",
    );
    view.unmount();
  },
);

it("本机落库失败不能返回已确认，磁盘恢复后自动补存", async () => {
  vi.useFakeTimers();
  let full = true;
  const committed: Row[] = [];
  remote.mockImplementation(async (_cmd: string, { action, args }) => {
    if (action === "open") return { profile: "local", online: false };
    if (_cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "commit") {
      if (full) throw Error("磁盘空间不足");
      committed.push(...args.rows);
    }
  });
  const view = mount(Workspace);
  try {
    const host = view.vm as unknown as Host;
    await host.open({ profile: "local" });
    const path = "/api/tasks/t2/operations/op2";
    await expect(writeLocal(host, "put", path, {
      accountId: "local",
      task: { id: "t2", title: "等待磁盘恢复", status: "待办" },
    })).rejects.toThrow("磁盘空间不足");
    expect(() => readLocal(host, path)).toThrow("等待本机保存");
    full = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(committed).toHaveLength(1);
    expect(readLocal(host, path)).toMatchObject({
      status: "COMMITTED", task: { title: "等待磁盘恢复" },
    });
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("启动后到期的服务器备份只请求静默访问钥匙串", async () => {
  const session = {
    profile: "a".repeat(64), account: "a", member: "m", online: true, serverEnabled: "1",
  };
  const backup = vi.fn();
  remote.mockImplementation(async (cmd: string, { action, args }) => {
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "open" || action === "info") return session;
    if (action === "sync/status") return { protocol: 1, partner: "other" };
    if (action === "sync/bootstrap") return { items: [], removed: [], more: false, total: 0 };
    if (action === "backup") {
      backup(args);
      throw "备份密钥需要钥匙串授权，请点击「立即备份」";
    }
  });
  const view = mount(Workspace);
  await view.vm.open({ email: "demo@example.invalid" });
  await flushPromises();
  expect(backup).toHaveBeenCalledExactlyOnceWith({ cloud: false, server: true, manual: false });
  for (const dialog of view.findAll("dialog")) {
    Object.assign(dialog.element, { showModal: vi.fn(), close: vi.fn() });
  }
  await view.vm.details();
  expect(view.text()).toContain("备份密钥需要钥匙串授权");
  view.unmount();
});

it.each(["success", "failed", "keychain", "consent", "legacy", "paused"])(
  "Mac 启动自动登录只尝试一次，退出后不自动重入：%s",
  async (mode) => {
    const email = "example@example.invalid";
    const calls: object[] = [];
    remote.mockImplementation(async (_cmd: string, { action, args }) => {
      if (action === "update_windows") return [];
      if (action === "login_hint") return { email, auto: mode !== "paused" };
      if (action === "open") {
        calls.push(args);
        if (mode === "failed") throw Error("网络异常");
        if (mode === "keychain") throw "钥匙串需要授权";
        if (mode === "consent") throw "需要手动授权登录钥匙串";
        if (mode === "legacy") throw "旧版钥匙串需要分别授权，请输入一次 WAO 账号密码以更新登录凭据";
        return { profile: "test", member: "sample", account: "sample", online: false };
      }
      if (_cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    });
    const view = mount(Workspace);
    const host = view.vm as unknown as Host;
    const result = await host.resumeLogin!();
    if (mode === "success") {
      expect(result?.accountId).toBe("sample");
      await host.lock();
    } else expect(result).toBeUndefined();
    expect(view.vm.savedLogin.passwordRequired).toBe(mode === "keychain" || mode === "legacy");
    if (mode === "legacy") expect(view.vm.savedLogin.notice).toContain("输入一次");
    if (mode === "keychain") expect(view.vm.savedLogin.notice).toContain("输入 WAO 账号密码");
    if (mode === "consent") {
      expect(view.vm.savedLogin.notice).toContain("点击「登录」");
      expect(view.vm.savedLogin.notice).toContain("始终允许");
    }
    expect(await host.resumeLogin!()).toBeUndefined();
    expect(calls).toEqual(mode === "paused" ? [] : [{ email, saved: true, automatic: true, localFirst: true }]);
    expect(JSON.stringify(localStorage)).not.toContain(email);
    view.unmount();
  },
);

it.each(["Windows NT 10.0", "Macintosh"])("%s 可读取本机首屏、加密草稿、系统登录和闹钟，拒绝跨账号访问", async (ua) => {
  const agent = vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(ua);
  remote.mockImplementation(async (cmd, { action }) => {
    if (action === "open") return { profile: "local", online: false };
    if (action === "task_drafts") return [["sample", "draft"]];
    if (action === "task_alarm") return { items: {} };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
  });
  const view = mount(Workspace);
  try {
    const host = view.vm;
    await host.open({ profile: "local" });
    expect(host.savedLogin.hint).toBeTypeOf("function");
    expect(host.taskStorage("local", "local")?.copies.get("sample")).toBe("draft");
    expect(host.taskStorage("another", "local")).toBeUndefined();
    expect(host.previewRows("local", "local", "workspace")).toBeDefined();
    expect(host.previewRows("local", "another", "workspace")).toBeUndefined();
    expect(await host.taskAlarm("local", "local")).toEqual({ items: {} });
    expect(() => host.taskAlarm("another", "local")).toThrow("账号已切换");
  } finally {
    view.unmount();
    agent.mockRestore();
  }
});

it("最后一条读完时，清零必须在旧的未读图标更新完成之后送达", async () => {
  let finish!: () => void;
  const room = "a".repeat(32);
  const tray: { unread: number; room?: string; message?: number }[] = [];
  remote.mockImplementation(async (cmd, { action, args }) => {
    if (action === "open") return { profile: "local", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "tray") {
      tray.push({ unread: args.unread, room: args.room, message: args.message });
      if (args.unread === 2) await new Promise<void>(resolve => { finish = resolve; });
    }
  });
  const view = mount(Workspace);
  const host = view.vm as unknown as Host & { setCommunicationUnread(n: number, room?: string, message?: number): void };
  await host.open({ profile: "local" });
  native.mockReturnValue(true);
  host.setCommunicationUnread(2, room, 19);
  await flushPromises();
  host.setCommunicationUnread(0);
  await flushPromises();
  expect(tray).toEqual([{ unread: 2, room, message: 19 }]);
  finish();
  await flushPromises();
  expect(tray).toEqual([{ unread: 2, room, message: 19 }, { unread: 0 }]);
  view.unmount();
});

it("Mac 窗口重新获得焦点时，即使未读数仍为零也重新同步角标", async () => {
  native.mockReturnValue(true);
  const tray: number[] = [];
  remote.mockImplementation(async (cmd, { action, args }) => {
    if (action === "open") return { profile: "local", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "tray") tray.push(args.unread);
  });
  const view = mount(Workspace);
  try {
    const host = view.vm as unknown as Host;
    await host.open({ profile: "local" });
    await flushPromises();
    expect(tray.at(-1)).toBe(0);
    tray.length = 0;
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(tray).toEqual([0]);
  } finally {
    view.unmount();
  }
});

it("404 附件只请求一次即归入失效附件，不阻塞备份提示且支持重试与忽略", async () => {
  const note = {
    key: "k1",
    value: {
      id: "n1",
      kind: "note",
      title: "失效图片小记",
      body: "![缺失图](/api/images/missing-a/raw)",
      shared: false,
      version: "1:false:f",
    },
    base: {
      id: "n1",
      kind: "note",
      title: "失效图片小记",
      body: "![缺失图](/api/images/missing-a/raw)",
      shared: false,
      version: "1:false:f",
    },
    deadline: 0,
    files: [],
  } as unknown as Row;
  let fetchCount = 0;
  let fixed = false;
  const prefs = new Map<string, string>();
  remote.mockImplementation(async (cmd: string, { action, args }) => {
    if (action === "open") return { profile: "p1", account: "a1", member: "m1", online: true };
    if (cmd === "workspace_snapshot") {
      return new TextEncoder().encode(JSON.stringify([note])).buffer;
    }
    if (action === "preference") {
      if (args.value !== undefined) prefs.set(args.key, args.value);
      return prefs.get(args.key) ?? null;
    }
    if (action === "sync/status") {
      return {
        protocol: 1,
        fingerprints: { kb: "1", project: "1", note: "1", doc: "1", task: "1", drawing: "1" },
      };
    }
    if (action === "sync/bootstrap" || action === "sync/pull") {
      return { items: [], removed: [], more: false, total: 0 };
    }
    if (action === "fetch_asset") {
      fetchCount++;
      if (!fixed) throw "附件不存在 (404)";
      return "hash-ok";
    }
    if (action === "commit") return;
  });

  const view = mount(Workspace);
  for (const dialog of view.findAll("dialog")) {
    Object.assign(dialog.element, { showModal: vi.fn(), close: vi.fn() });
  }
  const host = view.vm as unknown as Host & { details(): Promise<void> };
  await host.open({ email: "a@example.invalid" });
  await flushPromises();
  expect(fetchCount).toBe(1);

  await host.sync();
  await flushPromises();
  expect(fetchCount).toBe(1);

  await host.details();
  const text = view.text();
  expect(text).toContain("待下载附件 0 个");
  expect(text).toContain("失效附件 1 个");
  expect(text).not.toContain("下载完成后请再次备份");
  expect(text).toContain("失效图片小记");
  expect(text).toContain("远端附件不存在（可能已删除）");

  const ignoreBtn = view.findAll("button").find((b) => b.text() === "忽略")!;
  await ignoreBtn.trigger("click");
  await flushPromises();
  expect(view.text()).toContain("异常附件（已忽略 1 个）");

  const restoreBtn = view.findAll("button").find((b) => b.text().startsWith("恢复显示"))!;
  fixed = true;
  await restoreBtn.trigger("click");
  await flushPromises();
  expect(fetchCount).toBe(2);
  expect(view.text()).not.toContain("失效附件");
  view.unmount();
});

it("本地优先模式下自动防抖静默同步、聚焦按冷却同步，且顶部菜单栏不再显示待同步箭头", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
  native.mockReturnValue(true);
  const calls: string[] = [];
  const trayPayloads: { title: string; menuTitle: string }[] = [];
  remote.mockImplementation(async (cmd: string, { action, args } = {}) => {
    if (action === "open") return { profile: "p1", account: "a1", member: "m1", online: true };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "preference" || action === "startup") return action === "startup" ? false : null;
    if (action === "media_cache_stats") return { count: 0, totalBytes: 0, diskBytes: 0 };
    if (action === "tray") {
      trayPayloads.push({ title: String(args?.title || ""), menuTitle: String(args?.menuTitle || "") });
      return;
    }
    if (action === "sync/status") {
      calls.push("status");
      return {
        protocol: 1,
        fingerprints: { kb: "k1", project: "p1", note: "n1", doc: "d1", task: "t1", drawing: "r1" },
      };
    }
    if (action === "sync/bootstrap" || action === "sync/pull") {
      calls.push("pull");
      return { items: [], removed: [], more: false, total: 0 };
    }
    if (action === "sync/push") {
      return [{ operation: args?.changes?.[0]?.operation || "op-1", id: "n-dirty", version: "1:false:f" }];
    }
  });

  const view = mount(Workspace);
  try {
    for (const dialog of view.findAll("dialog")) {
      Object.assign(dialog.element, { showModal: vi.fn(), close: vi.fn() });
    }
    const host = view.vm as unknown as Host & { details(): Promise<void> };
    await host.open({ email: "a@example.invalid" });
    await flushPromises();
    expect(calls.filter((c) => c === "status")).toHaveLength(1);
    expect(calls.filter((c) => c === "pull")).toHaveLength(6);

    // 冷却期内 focus 不重复触发同步，冷却期（60s）后自动静默同步
    calls.length = 0;
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(calls).toEqual([]);

    vi.advanceTimersByTime(65_000);
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(calls).toContain("status");

    // 写入本机待同步队列后，约 2.5s 防抖自动静默同步（无需等长空闲或手动点同步）
    calls.length = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: 0, data: { id: "vg-new" } }), { status: 200 }),
    );
    try {
      await host.domainStore!.enqueue({
        domain: "vault",
        method: "post",
        path: "/api/vault/groups",
        body: { name: "自动同步分组" },
      });
      // 同时写入一条本机 dirty 行，确认菜单栏绝不出现 "↑" 提示
      await host.persist([
        {
          key: "k-dirty",
          value: { id: "n-dirty", kind: "note", title: "自动同步小记", body: "内容", shared: false },
          dirty: true,
          deadline: 0,
          files: [],
        } as unknown as Row,
      ]);
      await flushPromises();
      expect(trayPayloads.every((p) => !p.title.includes("↑") && !p.menuTitle.includes("↑"))).toBe(true);

      vi.advanceTimersByTime(3_000);
      await flushPromises();
      expect(calls).toContain("status");
      expect(fetchSpy).toHaveBeenCalled();
      expect(useToastHost().items).toEqual([]);

      // 在线恢复触发后台同步保持完全静默，不弹出同步状态 toast
      calls.length = 0;
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
      await flushPromises();
      expect(calls).toContain("status");
      expect(useToastHost().items).toEqual([]);

      // 手动点击「立即同步」仍可强制全量校验，并在设置页内更新状态且不弹出主界面 toast
      calls.length = 0;
      await host.details();
      const syncBtn = view.findAll("button").find((b) => b.text() === "立即同步")!;
      await syncBtn.trigger("click");
      await flushPromises();
      expect(calls.filter((c) => c === "status")).toHaveLength(1);
      expect(calls.filter((c) => c === "pull")).toHaveLength(6);
      expect(view.text()).toContain("上次同步");
      expect(view.text()).toContain("本地媒体缓存");
      expect(useToastHost().items).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("本地优先启动在已有本机数据时零网络请求秒开，并支持清理媒体缓存", async () => {
  const cachedNote: Row = {
    key: "k-local",
    value: { id: "n-local", kind: "note", title: "已有小记", body: "内容", shared: false, version: "1:false:f" },
    base: { id: "n-local", kind: "note", title: "已有小记", body: "内容", shared: false, version: "1:false:f" },
    web: { id: "n-local", title: "已有小记", author: "m1", rev: 1 },
    deadline: 0,
    files: [],
  };
  let cleared = false;
  native.mockReturnValue(true);
  remote.mockImplementation(async (cmd: string, { action } = {}) => {
    if (action === "login_hint") return { email: "u@example.invalid", auto: true };
    if (action === "open") return { profile: "a".repeat(64), account: "a1", member: "m1", online: false, canConnect: true };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode(JSON.stringify([cachedNote])).buffer;
    if (action === "media_cache_stats") {
      return cleared
        ? { count: 0, totalBytes: 0, diskBytes: 0 }
        : { count: 12, totalBytes: 20480, diskBytes: 20480 };
    }
    if (action === "media_cache_clear") {
      cleared = true;
      return { clearedCount: 12, clearedBytes: 20480 };
    }
    if (action === "startup") return false;
  });

  const view = mount(Workspace);
  try {
    for (const dialog of view.findAll("dialog")) {
      Object.assign(dialog.element, { showModal: vi.fn(), close: vi.fn() });
    }
    const host = view.vm as unknown as Host & { details(): Promise<void> };
    const opened = await host.resumeLogin!();
    expect(opened?.accountId).toBe("a1");
    await flushPromises();
    expect(remote.mock.calls.some(([, p]) => String(p?.action || "").startsWith("sync/"))).toBe(false);

    await host.details();
    expect(view.text()).toContain("12 项");
    const clearBtn = view.findAll("button").find((b) => b.text() === "清理本地媒体缓存")!;
    await clearBtn.trigger("click");
    await flushPromises();
    const confirmBtn = view.findAll("button").find((b) => b.text() === "确认继续")!;
    await confirmBtn.trigger("click");
    await flushPromises();
    expect(cleared).toBe(true);
    expect(view.text()).toContain("已清理 12 项");
  } finally {
    view.unmount();
  }
});

it("前台功能键遵循用户偏好，忽略长按、组合键、输入法和已停用的键", async () => {
  native.mockReturnValue(true);
  remote.mockImplementation(async () => undefined);
  const view = mount(Workspace);
  const key = (key: string, init: KeyboardEventInit = {}) =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, ...init }));
  try {
    key("F1");
    key("F1", { repeat: true });
    key("F1", { metaKey: true });
    key("F3", { isComposing: true });
    key("F3");
    key("F4");
    localStorage.setItem("wao-quick-pin", "");
    localStorage.setItem("wao-quick-screenshot", "F8");
    key("F3");
    key("F1");
    key("F8");
    await flushPromises();
    expect(remote.mock.calls.filter(([cmd]) => cmd.startsWith("screenshot_") && cmd !== "screenshot_permission_status")
      .map(([cmd]) => cmd)).toEqual(["screenshot_start", "screenshot_pin_clipboard", "screenshot_manage", "screenshot_start"]);
    expect(remote).toHaveBeenCalledWith("screenshot_manage", { action: "togglePins" });
  } finally { view.unmount(); }
});

it("小记无响应时短暂等待后直接安装并重启，不弹确认框也不弹升级未完成", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const install = vi.fn();
  const labels = ["quick-note-secret"];
  remote.mockImplementation(async (_cmd, { action, args }) => {
    if (action === "update_windows") return labels;
    if (action === "install_update") install(args);
  });
  const view = mount(Workspace);
  try {
    for (const { element } of view.findAll<HTMLDialogElement>("dialog")) {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    const host = view.vm;
    host.bindUpdateGuard(async () => true);
    Object.assign(host.update, { phase: "ready", version: "2.0.1" });
    const pending = host.restartUpdate();
    await vi.advanceTimersByTimeAsync(1499);
    expect(view.find(".decision[open]").exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(view.find(".decision[open]").exists()).toBe(false);
    expect(view.find('dialog[aria-label="升级未完成"][open]').exists()).toBe(false);
    expect(install).toHaveBeenCalledExactlyOnceWith({ version: "2.0.1", windows: labels });
    expect(relaunch).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("存在工具窗口时点击升级不弹二次确认框，静默通知后直接安装并重启", async () => {
  const labels = ["screenshot-pin-1", "lookup-test", "screenshot-overlay-id-0"];
  const install = vi.fn();
  const save = vi.fn(async () => true);
  const peer = new BroadcastChannel("wao-ui-activation-v1");
  const prepared = vi.fn();
  peer.onmessage = ({ data }) => {
    if (data.type !== "prepare") return;
    prepared(data);
    for (const label of labels) peer.postMessage({ type: "answer", token: data.token, label, saved: true });
  };
  remote.mockImplementation(async (_cmd, { action, args }) => {
    if (action === "update_windows") return labels;
    if (action === "install_update") install(args);
  });
  const view = mount(Workspace);
  try {
    for (const { element } of view.findAll<HTMLDialogElement>("dialog")) {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    const host = view.vm;
    host.bindUpdateGuard(save);
    Object.assign(host.update, { phase: "ready", version: "2.0.1" });
    await host.restartUpdate();
    expect(view.find(".decision[open]").exists()).toBe(false);
    expect(view.find('dialog[aria-label="升级未完成"][open]').exists()).toBe(false);
    expect(prepared).toHaveBeenCalledWith(expect.objectContaining({ labels, upgrade: true }));
    expect(save).toHaveBeenCalledBefore(prepared);
    expect(install).toHaveBeenCalledExactlyOnceWith({ version: "2.0.1", windows: labels });
    expect(relaunch).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    peer.close();
  }
});

it("快速小记复用解锁会话的小窗，不唤醒主窗口，锁定后释放连接", async () => {
  native.mockReturnValue(true);
  const { listen } = await import("@tauri-apps/api/event");
  const tokens: string[] = [];
  const close = vi.fn();
  const serveQuickNote = vi.fn(() => close);
  remote.mockImplementation(async (cmd, { action, args }) => {
    if (action === "open") return { profile: "local", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "quick_note") tokens.push(args.token);
    if (action === "update_windows") return [];
  });
  const view = mount(Workspace, { props: { serveQuickNote } });
  try {
    const host = view.vm as unknown as Host;
    await host.open({ profile: "local" });
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "quick")![1];
    for (let i = 0; i < 2; i++) {
      trigger({ event: "quick", id: i, payload: "note" });
      await flushPromises();
    }
    expect(serveQuickNote).toHaveBeenCalledTimes(1);
    expect(tokens).toEqual([expect.any(String), tokens[0]]);
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);
    await host.lock();
    expect(close).toHaveBeenCalledOnce();
  } finally { view.unmount(); }
});

it.each([false, true])("升级后重新读取已卡住的任务，原子保留子任务草稿且不重复提交（首次写盘失败 %s）", async (failOnce) => {
  vi.useFakeTimers();
  const base = { kind: "task" as const, id: "t1", title: "示例任务", body: "原文", shared: false, version: "v1" };
  const latest = { ...base, version: "v2" };
  const task = { id: "t1", editVersion: "e2", subs: [{ text: "其他设备的子任务" }] };
  const old: Row = {
    key: "k1", base, value: base, deadline: 0, files: [], dirty: true,
    blocked: "版本冲突", conflict: latest,
    web: { id: "t1", localOperation: "pending", editVersion: "e1", subs: [{ text: "我的子任务" }] },
  };
  let disk = old;
  const known: string[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("不应发出请求"));
  let writes = 0;
  remote.mockImplementation(async (cmd, { action, args }) => {
    if (action === "open") return { profile: "p1", account: "a1", member: "m1", online: true };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode(JSON.stringify([disk])).buffer;
    if (action === "sync/status") return { protocol: 1 };
    if (action === "sync/bootstrap" || action === "sync/pull") {
      const page = { items: [], removed: [], more: false, total: 0 };
      if (args.kind !== "task") return page;
      known.push(args.known.t1);
      if (args.known.t1 === "v2") return page;
      return { ...page, items: [latest], web: { t1: task }, total: 1 };
    }
    if (action === "commit") {
      if (++writes === 1 && failOnce) throw Error("磁盘空间不足");
      disk = args.rows[0];
    }
  });
  const view = mount(Workspace);
  try {
    for (const dialog of view.findAll("dialog")) Object.assign(dialog.element, { showModal: vi.fn() });
    await view.vm.open({ profile: "p1" });
    await flushPromises();
    expect(known).toEqual([""]);
    if (failOnce) {
      expect(disk).toBe(old);
      expect(view.vm.status).toContain("保存失败");
      expect(useToastHost().items.some((item) => item.text.includes("本机保存失败") && item.tone === "error")).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(view.vm.status).not.toContain("保存失败");
      expect(useToastHost().items.some((item) => item.text.includes("本机保存失败"))).toBe(false);
    }
    expect(disk).toMatchObject({ value: latest, web: task, copies: [{ web: old.web }] });
    expect(disk.dirty).toBeFalsy();
    expect(disk.blocked).toBeUndefined();
    expect(useToastHost().items).toEqual([]);
    expect(view.text()).not.toContain("版本冲突");
    await view.vm.sync();
    expect(known).toEqual(["", "v2"]);
    expect(disk.copies).toHaveLength(1);
    expect(useToastHost().items).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(remote.mock.calls.some(([, p]) => p.action === "sync/push")).toBe(false);
    await view.vm.details("mac-sync");
    expect(view.text()).toContain("自动保留的本机副本（1）");
    expect(view.text()).toContain("我的子任务");
    expect(view.text()).not.toContain("采用远端");
  } finally {
    fetch.mockRestore();
    vi.useRealTimers();
    view.unmount();
  }
});

it.each([true, false])("跨应用划词按权限启用，保留手动关闭设置，初始授权 %s", async (granted) => {
  native.mockReturnValue(true);
  let rejectEnable = false;
  remote.mockImplementation(async (cmd, { action, args } = {}) => {
    if (cmd === "screenshot_permission_status") return { platform: "macos", accessibility: granted };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "open") return { profile: "p1", account: "a1", member: "m1", online: true };
    if (action === "sync/status") return { protocol: 1 };
    if (action === "sync/bootstrap" || action === "sync/pull") return { items: [], removed: [], more: false, total: 0 };
    if (action === "lookup_toolbar" && args.enabled && rejectEnable) throw Error("启用失败");
  });
  const view = mount(Workspace);
  const calls = () => remote.mock.calls.filter(([, p]) => p?.action === "lookup_toolbar").map(([, p]) => p.args.enabled);
  const notices = () => useToastHost().items.filter(t => t.text.includes("跨应用划词"));
  try {
    await view.vm.open({});
    await flushPromises();
    const settings = view.vm.lookupSettings!;
    expect(settings.read().enabled).toBe(true);
    expect(calls()).toEqual([granted]);
    expect(notices()).toHaveLength(granted ? 0 : 1);
    if (!granted) {
      await notices()[0]!.action!.run();
      expect(remote).toHaveBeenCalledWith("screenshot_open_permission_settings", { kind: "accessibility" });
      window.dispatchEvent(new Event("focus"));
      await flushPromises();
      expect(notices()).toHaveLength(1);
      granted = true;
      window.dispatchEvent(new Event("focus"));
      await flushPromises();
      expect(notices()).toHaveLength(0);
      expect(calls()).toEqual([false, true]);
    }
    await settings.toggle(false);
    expect(calls().at(-1)).toBe(false);
    await view.vm.open({});
    await flushPromises();
    expect(settings.read().enabled).toBe(false);
    expect(calls().at(-1)).toBe(false);
    rejectEnable = true;
    await expect(settings.toggle(true)).rejects.toThrow("启用失败");
    expect(settings.read().enabled).toBe(false);
    expect(localStorage.getItem("lookup-bar:p1")).toBe("0");
  } finally {
    view.unmount();
    clearToasts();
  }
});

it("独立消息窗口确认已读时只刷新未读数，不显示、恢复或聚焦主窗口", async () => {
  native.mockReturnValue(true);
  const { listen } = await import("@tauri-apps/api/event");
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open") return { profile: "p1", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "update_windows") return [];
  });
  const refresh = vi.fn();
  window.addEventListener("wao-local-quick", refresh);
  const view = mount(Workspace);
  try {
    await view.vm.open({});
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "quick")![1];
    const receipt = () => trigger({ event: "quick", id: 1, payload: "chat-receipt-confirmed" });
    receipt();
    receipt();
    await flushPromises();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ detail: "chat-receipt-confirmed" }));
    await view.vm.lock();
    receipt();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);
  } finally {
    window.removeEventListener("wao-local-quick", refresh);
    view.unmount();
  }
});

it("Mac 开启画板悬浮模式时触发 drawing 快捷键只派发画板墙悬浮切换，不显示或聚焦主窗口；锁屏后静默忽略", async () => {
  native.mockReturnValue(true);
  const { listen } = await import("@tauri-apps/api/event");
  const { createDefaultQuickOpenConfig, writeQuickOpenConfig } = await import(
    "../../../wao-web/src/utils/globalQuickShortcuts"
  );
  const cfg = createDefaultQuickOpenConfig();
  cfg.drawing.floating = true;
  writeQuickOpenConfig(cfg, localStorage);
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open") return { profile: "p1", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "update_windows") return [];
  });
  const onQuick = vi.fn();
  window.addEventListener("wao-local-quick", onQuick);
  const view = mount(Workspace);
  try {
    await view.vm.open({});
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "quick")![1];
    trigger({ event: "quick", id: 1, payload: "drawing" });
    await flushPromises();
    expect(onQuick).toHaveBeenCalledTimes(1);
    expect(onQuick).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { kind: "drawing", floating: true } }),
    );
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);
    await view.vm.lock();
    trigger({ event: "quick", id: 2, payload: "drawing" });
    await flushPromises();
    expect(onQuick).toHaveBeenCalledTimes(1);
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);
  } finally {
    window.removeEventListener("wao-local-quick", onQuick);
    view.unmount();
  }
});

it("触发 todo 快捷键会拉起并聚焦主窗口后派发跳转；锁屏后仅显示主窗不派发", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  const { listen } = await import("@tauri-apps/api/event");
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open") return { profile: "p1", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "update_windows") return [];
  });
  const onQuick = vi.fn();
  window.addEventListener("wao-local-quick", onQuick);
  const view = mount(Workspace);
  try {
    await view.vm.open({});
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "quick")![1];
    trigger({ event: "quick", id: 1, payload: "todo" });
    await flushPromises();
    expect(onQuick).toHaveBeenCalledTimes(1);
    expect(onQuick).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { kind: "todo", floating: false } }),
    );
    expect(remote.mock.calls.some(([cmd]) => cmd === "plugin:window|show")).toBe(true);
    expect(remote.mock.calls.some(([cmd]) => cmd === "plugin:window|unminimize")).toBe(true);
    expect(remote.mock.calls.some(([cmd]) => cmd === "plugin:window|set_focus")).toBe(true);
    await view.vm.lock();
    trigger({ event: "quick", id: 2, payload: "todo" });
    await flushPromises();
    expect(onQuick).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("wao-local-quick", onQuick);
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("独立消息窗口转存变化时仅在登录后转发事件，不激活、恢复或聚焦主窗口", async () => {
  native.mockReturnValue(true);
  const { listen } = await import("@tauri-apps/api/event");
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open") return { profile: "p1", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "update_windows") return [];
  });
  const onChanged = vi.fn();
  window.addEventListener("wao-chat-conversions-changed", onChanged);
  const view = mount(Workspace);
  try {
    await view.vm.open({});
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "chat-conversions-changed")![1];
    trigger({ event: "chat-conversions-changed", id: 1, payload: { roomId: "r1", seqs: [3251] } });
    await flushPromises();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ detail: { roomId: "r1", seqs: [3251] } }));
    await view.vm.lock();
    trigger({ event: "chat-conversions-changed", id: 2, payload: { roomId: "r1", seqs: [3252] } });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);
  } finally {
    window.removeEventListener("wao-chat-conversions-changed", onChanged);
    view.unmount();
  }
});

it("查词浮窗请求唤起主面板时仅在已登录且非更新态转发事件并在卸载时解绑监听", async () => {
  native.mockReturnValue(true);
  const { listen } = await import("@tauri-apps/api/event");
  const unlistenLookup = vi.fn();
  vi.mocked(listen).mockImplementation(async (name) =>
    name === "lookup-open-panel" ? unlistenLookup : () => {},
  );
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open") return { profile: "p1", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "update_windows") return [];
  });
  const onOpenPanel = vi.fn();
  window.addEventListener("wao-lookup-open-panel", onOpenPanel);
  const view = mount(Workspace);
  try {
    for (const { element } of view.findAll<HTMLDialogElement>("dialog")) {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    await flushPromises();
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "lookup-open-panel")![1];

    // 未登录不转发
    trigger({ event: "lookup-open-panel", id: 1, payload: { text: "locked" } });
    expect(onOpenPanel).not.toHaveBeenCalled();

    // 登录后正常转发，缺省 text 归一化为空字符串
    await view.vm.open({});
    trigger({ event: "lookup-open-panel", id: 2, payload: { text: "take for granted" } });
    expect(onOpenPanel).toHaveBeenCalledTimes(1);
    expect(onOpenPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: { text: "take for granted" } }),
    );
    trigger({ event: "lookup-open-panel", id: 3, payload: {} });
    trigger({ event: "lookup-open-panel", id: 4, payload: { text: undefined } });
    expect(onOpenPanel).toHaveBeenCalledTimes(3);
    expect(onOpenPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: { text: "" } }),
    );

    // 更新态不转发，退出更新态后恢复
    Object.assign(view.vm.update, { phase: "installing" });
    trigger({ event: "lookup-open-panel", id: 5, payload: { text: "updating" } });
    expect(onOpenPanel).toHaveBeenCalledTimes(3);
    Object.assign(view.vm.update, { phase: "idle" });
    trigger({ event: "lookup-open-panel", id: 6, payload: { text: "resumed" } });
    expect(onOpenPanel).toHaveBeenCalledTimes(4);
    expect(onOpenPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: { text: "resumed" } }),
    );

    // 锁屏后不再转发
    await view.vm.lock();
    trigger({ event: "lookup-open-panel", id: 7, payload: { text: "relocked" } });
    expect(onOpenPanel).toHaveBeenCalledTimes(4);
  } finally {
    window.removeEventListener("wao-lookup-open-panel", onOpenPanel);
    view.unmount();
  }
  expect(unlistenLookup).toHaveBeenCalledOnce();
});

it("快速小记请求打开全部小记时仅在已登录且非更新态转发 wao-open-notes 并在卸载时解绑监听", async () => {
  native.mockReturnValue(true);
  const { listen } = await import("@tauri-apps/api/event");
  const unlistenNotes = vi.fn();
  vi.mocked(listen).mockImplementation(async (name) =>
    name === "quick-note-open-notes" ? unlistenNotes : () => {},
  );
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open") return { profile: "p1", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "update_windows") return [];
  });
  const onOpenNotes = vi.fn();
  window.addEventListener("wao-open-notes", onOpenNotes);
  const view = mount(Workspace);
  try {
    for (const { element } of view.findAll<HTMLDialogElement>("dialog")) {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    await flushPromises();
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "quick-note-open-notes")![1];

    // 未登录不转发
    trigger({ event: "quick-note-open-notes", id: 1, payload: undefined });
    expect(onOpenNotes).not.toHaveBeenCalled();

    // 登录后正常转发
    await view.vm.open({});
    trigger({ event: "quick-note-open-notes", id: 2, payload: undefined });
    expect(onOpenNotes).toHaveBeenCalledTimes(1);

    // 更新态不转发，退出更新态后恢复
    Object.assign(view.vm.update, { phase: "installing" });
    trigger({ event: "quick-note-open-notes", id: 3, payload: undefined });
    expect(onOpenNotes).toHaveBeenCalledTimes(1);
    Object.assign(view.vm.update, { phase: "idle" });
    trigger({ event: "quick-note-open-notes", id: 4, payload: undefined });
    expect(onOpenNotes).toHaveBeenCalledTimes(2);

    // 锁屏后不再转发
    await view.vm.lock();
    trigger({ event: "quick-note-open-notes", id: 5, payload: undefined });
    expect(onOpenNotes).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener("wao-open-notes", onOpenNotes);
    view.unmount();
  }
  expect(unlistenNotes).toHaveBeenCalledOnce();
});

it("同步进行中调用 sync('conversion') 会排队补跑一轮并在补跑完成后才 resolve", async () => {
  native.mockReturnValue(true);
  let releaseFirstStatus!: (value: { protocol: number; partner: string }) => void;
  let statusCalls = 0;
  let secondStarted = false;
  let releaseSecondStatus!: (value: { protocol: number; partner: string }) => void;
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open" || action === "info") return { profile: "p1", online: true, account: "a", member: "m" };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "sync/status") {
      statusCalls += 1;
      if (statusCalls === 1) {
        return new Promise((resolve) => {
          releaseFirstStatus = resolve;
        });
      }
      secondStarted = true;
      return new Promise((resolve) => {
        releaseSecondStatus = resolve;
      });
    }
    if (action === "sync/bootstrap") return { items: [], removed: [], more: false, total: 0 };
  });
  const view = mount(Workspace);
  try {
    await view.vm.open({ email: "demo@example.invalid" });
    await flushPromises();
    expect(statusCalls).toBe(1);

    let conversionResolved = false;
    const convPromise = view.vm.sync("conversion").then(() => {
      conversionResolved = true;
    });

    releaseFirstStatus({ protocol: 1, partner: "other" });
    await flushPromises();
    expect(secondStarted).toBe(true);
    expect(conversionResolved).toBe(false);

    releaseSecondStatus({ protocol: 1, partner: "other" });
    await convPromise;
    expect(conversionResolved).toBe(true);
    expect(statusCalls).toBe(2);
  } finally {
    view.unmount();
  }
});

it("7 项全局快捷打开遵循各自悬浮配置：聊天、任务、画板、小记、密码本、日程与查词双链路生效且锁定态保护密码本", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  const { listen } = await import("@tauri-apps/api/event");
  const { createDefaultQuickOpenConfig, writeQuickOpenConfig } = await import(
    "../../../wao-web/src/utils/globalQuickShortcuts"
  );
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open" || action === "info") return { profile: "p1", online: true, account: "a", member: "m" };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "sync/status") return { protocol: 1, partner: "other" };
    if (action === "sync/bootstrap") return { items: [], removed: [], more: false, total: 0 };
  });
  const dispatched: unknown[] = [];
  const onQuick = (e: Event) => dispatched.push((e as CustomEvent).detail);
  window.addEventListener("wao-local-quick", onQuick);
  const view = mount(Workspace);
  try {
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "quick")![1];

    // 锁定态下按密码本快捷键绝不派发业务事件
    trigger({ event: "quick", id: 0, payload: "vault" });
    await flushPromises();
    expect(dispatched).toEqual([]);

    await view.vm.open({ email: "demo@example.invalid" });
    remote.mockClear();

    // 默认配置下：toggle-chat 为主窗口模式（floating: false），lookup 为悬浮模式（floating: true）
    trigger({ event: "quick", id: 1, payload: "toggle-chat" });
    await flushPromises();
    expect(dispatched).toContainEqual({ kind: "toggle-chat", floating: false });
    expect(remote.mock.calls.some(([, arg]) => arg?.action === "open_communication")).toBe(false);

    trigger({ event: "quick", id: 2, payload: "lookup" });
    await flushPromises();
    expect(remote.mock.calls.some(([, arg]) => arg?.action === "lookup")).toBe(true);

    // 将聊天与待办、密码本切为悬浮模式后立即生效且不激活主窗口
    const cfg = createDefaultQuickOpenConfig();
    cfg["toggle-chat"].floating = true;
    cfg.todo.floating = true;
    cfg.vault.floating = true;
    cfg.lookup.floating = false;
    writeQuickOpenConfig(cfg, localStorage);
    remote.mockClear();
    dispatched.length = 0;

    for (let i = 0; i < 2; i++) {
      trigger({ event: "quick", id: 10 + i, payload: "toggle-chat" });
      await flushPromises();
    }
    const chatCalls = remote.mock.calls.filter(([, arg]) => arg?.action === "open_communication");
    expect(chatCalls).toHaveLength(2);
    expect(chatCalls[0]![1]).toMatchObject({ profile: "p1", args: { toggle: true, floating: true } });
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);

    trigger({ event: "quick", id: 12, payload: "todo" });
    trigger({ event: "quick", id: 13, payload: "vault" });
    await flushPromises();
    expect(dispatched).toContainEqual({ kind: "todo", floating: true });
    expect(dispatched).toContainEqual({ kind: "vault", floating: true });
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);

    // 查词切回主窗口模式（floating: false）后唤起主窗口并派发主窗事件
    trigger({ event: "quick", id: 14, payload: "lookup" });
    await flushPromises();
    expect(dispatched).toContainEqual({ kind: "lookup", floating: false });
  } finally {
    window.removeEventListener("wao-local-quick", onQuick);
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("存在保存失败、flush 抛错或超时时，点击升级仍直接关闭并安装重启，不弹确认框也不报错", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const install = vi.fn();
  remote.mockImplementation(async (_cmd, { action, args } = {}) => {
    if (action === "update_windows") return [];
    if (action === "install_update") install(args);
  });
  localStorage.setItem("wao-doc-draft-test", "local-draft-preserved");
  const view = mount(Workspace);
  try {
    for (const { element } of view.findAll<HTMLDialogElement>("dialog")) {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    const host = view.vm as unknown as {
      bindUpdateGuard: (
        save?: () => Promise<boolean>,
        inspect?: () => {
          docs: Array<{ id: string; title: string; conflict: boolean; error: string }>;
          tasks: Array<{ id: string; title: string }>;
        },
      ) => void;
      update: { phase: string; version: string; problem?: string };
      restartUpdate: () => Promise<void>;
    };

    // 1. 保存返回 false 且存在未保存文档
    host.bindUpdateGuard(
      async () => false,
      () => ({
        docs: [{ id: "local-1", title: "测试表格", conflict: false, error: "请先联网下载此内容" }],
        tasks: [],
      }),
    );
    Object.assign(host.update, { phase: "ready", version: "2.0.2" });
    await host.restartUpdate();
    expect(view.find(".decision[open]").exists()).toBe(false);
    expect(view.find('dialog[aria-label="升级未完成"][open]').exists()).toBe(false);
    expect(host.update.problem).toBe("");
    expect(useToastHost().items.some(t => t.text.includes("保存失败"))).toBe(false);
    expect(localStorage.getItem("wao-doc-draft-test")).toBe("local-draft-preserved");
    expect(install).toHaveBeenCalledExactlyOnceWith({ version: "2.0.2", windows: [] });
    expect(relaunch).toHaveBeenCalledOnce();
  } finally {
    localStorage.removeItem("wao-doc-draft-test");
    clearToasts();
    view.unmount();
    vi.useRealTimers();
  }
});

it("flush 抛错或超时时点击升级仍直接触发安装与重启", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const install = vi.fn();
  remote.mockImplementation(async (_cmd, { action, args } = {}) => {
    if (action === "update_windows") return [];
    if (action === "install_update") install(args);
  });
  const view = mount(Workspace);
  try {
    for (const { element } of view.findAll<HTMLDialogElement>("dialog")) {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    const host = view.vm as unknown as {
      bindUpdateGuard: (save?: () => Promise<boolean>) => void;
      update: { phase: string; version: string; problem?: string };
      restartUpdate: () => Promise<void>;
    };
    host.bindUpdateGuard(() => new Promise<boolean>(() => {}));
    Object.assign(host.update, { phase: "ready", version: "2.0.3" });
    const pending = host.restartUpdate();
    await vi.advanceTimersByTimeAsync(1500);
    await pending;
    expect(view.find(".decision[open]").exists()).toBe(false);
    expect(view.find('dialog[aria-label="升级未完成"][open]').exists()).toBe(false);
    expect(host.update.problem).toBe("");
    expect(install).toHaveBeenCalledExactlyOnceWith({ version: "2.0.3", windows: [] });
    expect(relaunch).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("全局快捷键二次按下主窗模式完整状态机：后台/隐藏唤起、异模块切换不隐藏、同模块隐藏、悬浮模式切换与录制态抑制", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  const { register } = await import("@tauri-apps/plugin-global-shortcut");
  const { createDefaultQuickOpenConfig } = await import(
    "../../../wao-web/src/utils/globalQuickShortcuts"
  );

  // 模拟原生 macOS 窗口焦点状态机
  let appActive = false;
  let mainVisible = false;
  let mainKey = false;
  let hasOtherVisiblePins = false;
  let nativeRecordingPaused = false;
  const hiddenEvents: Array<{ kind: string; hideMainOnly: boolean }> = [];
  const syncedModules: Array<{ module: string | null; path: string }> = [];

  remote.mockImplementation(async (cmd, { action, args } = {}) => {
    if (action === "open" || action === "info") {
      return { profile: "p1", online: true, account: "a", member: "m" };
    }
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "sync/status") return { protocol: 1, partner: "other" };
    if (action === "sync/bootstrap") return { items: [], removed: [], more: false, total: 0 };
    if (action === "quick_active_module") {
      syncedModules.push({ module: args.module ?? null, path: args.path ?? "" });
      return null;
    }
    if (action === "quick_recording_paused") {
      nativeRecordingPaused = Boolean(args.paused);
      return null;
    }
    if (action === "quick_main_toggle") {
      if (nativeRecordingPaused) return { action: "ignore" };
      const routeMatches =
        (args.kind === "toggle-chat" && args.activeModule === "communication") ||
        (args.kind === "todo" && args.activeModule === "todo");
      if (args.toggle && appActive && mainVisible && mainKey && !args.settingsOpen && routeMatches) {
        mainVisible = false;
        mainKey = false;
        if (!hasOtherVisiblePins) appActive = false;
        hiddenEvents.push({ kind: args.kind, hideMainOnly: hasOtherVisiblePins });
        return { action: "hidden", hideMainOnly: hasOtherVisiblePins, fullScreen: false };
      }
      appActive = true;
      mainVisible = true;
      mainKey = true;
      return { action: "show" };
    }
  });

  const dispatched: unknown[] = [];
  const onQuick = (e: Event) => dispatched.push((e as CustomEvent).detail);
  window.addEventListener("wao-local-quick", onQuick);
  const view = mount(Workspace);
  try {
    const host = view.vm as unknown as {
      open: (args: { email: string }) => Promise<void>;
      syncActiveModule: (payload: { module: string | null; path: string }) => void;
      quickShortcuts: {
        save: (next: ReturnType<typeof createDefaultQuickOpenConfig>) => Promise<{ ok: boolean }>;
        setRecordingPaused: (paused: boolean) => Promise<void>;
      };
    };
    await host.open({ email: "demo@example.invalid" });
    // 注册全部全局快捷键（测试环境下通过恢复录制态触发一次完整原生注册）
    await host.quickShortcuts.setRecordingPaused(true);
    const saveRes = await host.quickShortcuts.save(createDefaultQuickOpenConfig());
    expect(saveRes.ok).toBe(true);

    const getHandler = (key: string) =>
      vi.mocked(register).mock.calls.find(([shortcut]) => shortcut === key)![1];
    const pressAndRelease = async (key: string) => {
      const handler = getHandler(key);
      handler({ state: "Pressed", id: 1, shortcut: key });
      handler({ state: "Released", id: 1, shortcut: key });
      await flushPromises();
    };

    // 1. 隐藏态下按 ⌘⇧L -> 显示聚焦并乐观同步 communication，携带 jumpLatest 标记；即使路由尚未完成异步跳转，连按第二次立即隐藏
    await pressAndRelease("CommandOrControl+Shift+L");
    expect(appActive).toBe(true);
    expect(mainVisible).toBe(true);
    expect(dispatched).toEqual([{ kind: "toggle-chat", floating: false, jumpLatest: true }]);
    expect(hiddenEvents).toEqual([]);
    expect(syncedModules.at(-1)).toEqual({ module: "communication", path: "/communication" });

    // 连按第二次 ⌘⇧L（未等待额外 syncActiveModule）应直接隐藏并归还焦点，绝不派发 jumpLatest
    dispatched.length = 0;
    await pressAndRelease("CommandOrControl+Shift+L");
    expect(mainVisible).toBe(false);
    expect(appActive).toBe(false);
    expect(hiddenEvents).toEqual([{ kind: "toggle-chat", hideMainOnly: false }]);
    expect(dispatched).toEqual([]);

    // 再次按 ⌘⇧L 唤起聊天后，再测试异模块切换
    hiddenEvents.length = 0;
    await pressAndRelease("CommandOrControl+Shift+L");
    expect(appActive).toBe(true);
    expect(mainVisible).toBe(true);
    expect(dispatched).toEqual([{ kind: "toggle-chat", floating: false, jumpLatest: true }]);

    // 路由切换完成后同步当前模块为 communication
    host.syncActiveModule({ module: "communication", path: "/communication" });
    expect(syncedModules.at(-1)).toEqual({ module: "communication", path: "/communication" });

    // 2. 前台聚焦但处于不同模块：在聊天页按 ⌘⇧T -> 切到任务，绝不隐藏
    dispatched.length = 0;
    await pressAndRelease("CommandOrControl+Shift+T");
    expect(mainVisible).toBe(true);
    expect(hiddenEvents).toEqual([]);
    expect(dispatched).toEqual([{ kind: "todo", floating: false }]);

    // 模拟手动或跳转后停留在任务页
    host.syncActiveModule({ module: "todo", path: "/todo" });

    // 3. 后台未聚焦（appActive=false）时即使当前已在任务页，按 ⌘⇧T -> 聚焦唤起，不隐藏
    appActive = false;
    dispatched.length = 0;
    await pressAndRelease("CommandOrControl+Shift+T");
    expect(appActive).toBe(true);
    expect(mainVisible).toBe(true);
    expect(hiddenEvents).toEqual([]);
    expect(dispatched).toEqual([{ kind: "todo", floating: false }]);

    // 4. 前台聚焦且已在同一模块（任务页），再按 ⌘⇧T -> 隐藏并归还焦点（不派发导航）
    dispatched.length = 0;
    await pressAndRelease("CommandOrControl+Shift+T");
    expect(mainVisible).toBe(false);
    expect(appActive).toBe(false);
    expect(hiddenEvents).toEqual([{ kind: "todo", hideMainOnly: false }]);
    expect(dispatched).toEqual([]);

    // 5. 存在置顶贴图/其他可见悬浮窗时，再唤起并二次按下 -> 仅隐藏主窗（hideMainOnly=true）
    hasOtherVisiblePins = true;
    await pressAndRelease("CommandOrControl+Shift+T");
    expect(mainVisible).toBe(true);
    dispatched.length = 0;
    await pressAndRelease("CommandOrControl+Shift+T");
    expect(mainVisible).toBe(false);
    expect(hiddenEvents.at(-1)).toEqual({ kind: "todo", hideMainOnly: true });
    expect(dispatched).toEqual([]);

    // 6. 悬浮模式查词快捷键带 toggle: true
    remote.mockClear();
    await pressAndRelease("CommandOrControl+Shift+C");
    expect(
      remote.mock.calls.some(
        ([cmd, arg]) => cmd === "workspace" && arg?.action === "lookup" && arg?.args?.toggle === true,
      ),
    ).toBe(true);

    // 7. 快捷键录制态抑制：录制期间即使收到残留全局热键回调也绝不触发隐藏或切换
    hasOtherVisiblePins = false;
    appActive = true;
    mainVisible = true;
    mainKey = true;
    const staleTodoHandler = getHandler("CommandOrControl+Shift+T");
    await host.quickShortcuts.setRecordingPaused(true);
    expect(nativeRecordingPaused).toBe(true);
    const hiddenBefore = hiddenEvents.length;
    dispatched.length = 0;
    staleTodoHandler({ state: "Pressed", id: 99, shortcut: "CommandOrControl+Shift+T" });
    await flushPromises();
    expect(hiddenEvents.length).toBe(hiddenBefore);
    expect(dispatched).toEqual([]);
    await host.quickShortcuts.setRecordingPaused(false);
    expect(nativeRecordingPaused).toBe(false);
  } finally {
    window.removeEventListener("wao-local-quick", onQuick);
    delete (window as Window & { __WAO_LAST_GLOBAL_SHORTCUT_AT__?: number }).__WAO_LAST_GLOBAL_SHORTCUT_AT__;
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("⌘⇧L 跨模式仲裁：主窗已在聊天页时即使 floating=true 也隐藏主窗并对称恢复，独立窗在前台时即使 floating=false 也隐藏独立窗，且修正过时 activeMainRoute", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  const { register } = await import("@tauri-apps/plugin-global-shortcut");
  const { createDefaultQuickOpenConfig, writeQuickOpenConfig } = await import(
    "../../../wao-web/src/utils/globalQuickShortcuts"
  );

  let mainFocused = false;
  let mainRouteModule: string | null = null;
  let detachedAlive = false;
  let detachedFrontmost = false;
  let lastHiddenSurface: "main" | "detached" | null = null;
  const toggleCalls: Array<Record<string, unknown>> = [];
  const openCommCalls: Array<Record<string, unknown>> = [];

  remote.mockImplementation(async (cmd, { action, args } = {}) => {
    if (action === "open" || action === "info") {
      return { profile: "p1", online: true, account: "a", member: "m" };
    }
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "sync/status") return { protocol: 1, partner: "other" };
    if (action === "sync/bootstrap") return { items: [], removed: [], more: false, total: 0 };
    if (action === "quick_active_module") {
      mainRouteModule = args.module ?? null;
      return null;
    }
    if (action === "open_communication") {
      openCommCalls.push(args);
      detachedAlive = true;
      detachedFrontmost = true;
      mainFocused = false;
      return null;
    }
    if (action === "quick_main_toggle") {
      toggleCalls.push(args);
      const onChatRoute =
        args.activeModule === "communication" ||
        (!args.activeModule && String(args.activePath || "").startsWith("/communication"));
      if (detachedAlive && detachedFrontmost) {
        detachedFrontmost = false;
        lastHiddenSurface = "detached";
        return { action: "hidden", target: "detached" };
      }
      if (mainFocused && onChatRoute) {
        mainFocused = false;
        lastHiddenSurface = "main";
        return { action: "hidden", target: "main", hideMainOnly: false, fullScreen: false };
      }
      if (lastHiddenSurface === "main" && onChatRoute && !mainFocused) {
        lastHiddenSurface = null;
        mainFocused = true;
        return { action: "show", floating: false };
      }
      if (lastHiddenSurface === "detached" && detachedAlive) {
        lastHiddenSurface = null;
        detachedFrontmost = true;
        return { action: "detached_shown" };
      }
      if (args.floating) {
        return { action: "open_detached", floating: true };
      }
      mainFocused = true;
      return { action: "show", floating: false };
    }
  });

  const dispatched: unknown[] = [];
  const onQuick = (e: Event) => dispatched.push((e as CustomEvent).detail);
  window.addEventListener("wao-local-quick", onQuick);
  const originalPath = window.location.pathname;
  const view = mount(Workspace);
  try {
    const host = view.vm as unknown as {
      open: (args: { email: string }) => Promise<void>;
      syncActiveModule: (payload: { module: string | null; path: string }) => void;
      quickShortcuts: {
        save: (next: ReturnType<typeof createDefaultQuickOpenConfig>) => Promise<{ ok: boolean }>;
        setRecordingPaused: (paused: boolean) => Promise<void>;
      };
    };
    await host.open({ email: "demo@example.invalid" });
    await host.quickShortcuts.setRecordingPaused(true);
    const cfg = createDefaultQuickOpenConfig();
    cfg["toggle-chat"].floating = true;
    expect((await host.quickShortcuts.save(cfg)).ok).toBe(true);

    const chatHandler = vi
      .mocked(register)
      .mock.calls.find(([shortcut]) => shortcut === "CommandOrControl+Shift+L")![1];
    const pressChat = async () => {
      chatHandler({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+L" });
      chatHandler({ state: "Released", id: 1, shortcut: "CommandOrControl+Shift+L" });
      await flushPromises();
    };

    // 场景 A：floating=true，但主窗已在 /communication 且前台聚焦 -> 隐藏主窗，绝不调用 open_communication；再按对称恢复主窗且 floating: false
    host.syncActiveModule({ module: "communication", path: "/communication" });
    mainFocused = true;
    await pressChat();
    expect(mainFocused).toBe(false);
    expect(openCommCalls).toEqual([]);
    expect(dispatched).toEqual([]);

    await pressChat();
    expect(mainFocused).toBe(true);
    expect(openCommCalls).toEqual([]);
    expect(dispatched).toEqual([{ kind: "toggle-chat", floating: false, jumpLatest: true }]);

    // 场景 C：floating=true 且主窗在 /todo -> 返回 open_detached 并调用 open_communication
    host.syncActiveModule({ module: "todo", path: "/todo" });
    mainFocused = true;
    await pressChat();
    expect(openCommCalls).toEqual([{ toggle: true, floating: true }]);
    expect(detachedAlive).toBe(true);
    expect(detachedFrontmost).toBe(true);

    // 场景 B：切回 floating=false 后，独立窗仍在前台 -> 隐藏独立窗且不拉起主窗；再按对称恢复 detached_shown
    cfg["toggle-chat"].floating = false;
    writeQuickOpenConfig(cfg, localStorage);
    dispatched.length = 0;
    await pressChat();
    expect(detachedFrontmost).toBe(false);
    expect(mainFocused).toBe(false);
    expect(dispatched).toEqual([]);

    await pressChat();
    expect(detachedFrontmost).toBe(true);
    expect(mainFocused).toBe(false);
    expect(dispatched).toEqual([]);

    // activeMainRoute 过时为 /login（module=null）时，以 location.pathname="/communication" 兜底
    detachedAlive = false;
    detachedFrontmost = false;
    lastHiddenSurface = null;
    host.syncActiveModule({ module: null, path: "/login" });
    window.history.replaceState(null, "", "/communication");
    mainFocused = true;
    toggleCalls.length = 0;
    await pressChat();
    expect(toggleCalls.at(-1)).toMatchObject({
      activeModule: null,
      activePath: "/communication",
    });
    expect(mainFocused).toBe(false);
    expect(mainRouteModule).toBeNull();
  } finally {
    window.history.replaceState(null, "", originalPath);
    window.removeEventListener("wao-local-quick", onQuick);
    delete (window as Window & { __WAO_LAST_GLOBAL_SHORTCUT_AT__?: number }).__WAO_LAST_GLOBAL_SHORTCUT_AT__;
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("localFirst 回放 PATCH 文档与新建清单 alias 时刷新 base 版本、派发 wao-doc-revisions 与 wao-id-aliases，且 pushTask 真 409 弹出冲突提醒", async () => {
  localStorage.setItem("wao-local-first", "1");
  const docRow: Row = {
    key: "k-doc",
    value: {
      id: "doc1",
      kind: "doc",
      title: "架构文档",
      body: "第2次正文",
      shared: false,
      parent: "kb1",
      folder: "fld1",
      version: "5:false:fld1",
    },
    base: {
      id: "doc1",
      kind: "doc",
      title: "架构文档",
      body: "旧正文",
      shared: false,
      parent: "kb1",
      folder: "fld1",
      version: "5:false:fld1",
    },
    deadline: 0,
    files: [],
    dirty: false,
    web: { id: "doc1", kbId: "kb1", folderId: "fld1", title: "架构文档", rev: 7, pageType: "document" },
  };
  const projRow: Row = {
    key: "k-proj",
    value: {
      id: "local-proj1",
      kind: "project",
      title: "Amer开发",
      body: "",
      shared: false,
    },
    deadline: 0,
    files: [],
    dirty: false,
    web: { id: "local-proj1", name: "Amer开发" },
  };
  const childTaskRow: Row = {
    key: "k-child-task",
    value: {
      id: "t-child",
      kind: "task",
      title: "新清单任务",
      body: "我的修改",
      status: "待办",
      shared: false,
      parent: "local-proj1",
      version: "ev1",
    },
    base: {
      id: "t-child",
      kind: "task",
      title: "新清单任务",
      body: "初始正文",
      status: "待办",
      shared: false,
      parent: "local-proj1",
      version: "ev1",
    },
    deadline: 0,
    files: [],
    dirty: true,
    web: {
      id: "t-child",
      title: "新清单任务",
      desc: "我的修改",
      status: "待办",
      project: "local-proj1",
      subs: [],
      editVersion: "ev1",
      subtaskVersion: "sv1",
      localOperation: "op-child-1",
    },
  };
  let diskRows: Row[] = [docRow, projRow, childTaskRow];
  const outbox = [
    {
      id: "op:proj-create",
      domain: "projects",
      method: "post",
      path: "/api/projects",
      query: "",
      body: { name: "Amer开发" },
      createdAt: 1,
      attempts: 0,
      lastError: null,
    },
    {
      id: "coalesce:doc:doc1",
      domain: "docs",
      method: "patch",
      path: "/api/docs/doc1",
      query: "",
      body: { title: "架构文档", expectedRev: 5, tags: ["同步"] },
      createdAt: 2,
      attempts: 0,
      lastError: null,
    },
  ];
  const domainCache = {
    "_meta:outbox": {
      payload: {
        localIds: { "op:proj-create": "local-proj1" },
        aliases: {},
        headers: {},
      },
      updatedAt: 1,
    },
  };

  const docRevisionsEvents: Array<Record<string, { rev: number; syncedFromRev?: number }>> = [];
  const aliasEvents: Array<{ docs?: Record<string, string>; projects?: Record<string, string> }> = [];
  const onDocRev = (e: Event) => docRevisionsEvents.push((e as CustomEvent).detail);
  const onAliases = (e: Event) => aliasEvents.push((e as CustomEvent).detail);
  window.addEventListener("wao-doc-revisions", onDocRev);
  window.addEventListener("wao-id-aliases", onAliases);

  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (method === "POST" && url === "/api/projects") {
      return new Response(
        JSON.stringify({ code: 0, data: { id: "p_real_1", name: "Amer开发" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (method === "PATCH" && url === "/api/docs/doc1") {
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            id: "doc1",
            kbId: "kb1",
            folderId: "fld1",
            title: "架构文档",
            content: { version: 1, document: null, markdown: "第2次正文" },
            rev: 6,
            bodyLoaded: true,
            detailLoaded: true,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (method === "PUT" && url.startsWith("/api/tasks/t-child/operations/")) {
      const sent = JSON.parse(String(init?.body || "{}"));
      expect(sent.task.project).toBe("p_real_1");
      return new Response(
        JSON.stringify({ code: 1, message: "版本冲突" }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ code: 0, data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  remote.mockImplementation(async (cmd, { action, args } = {}) => {
    if (action === "open") return { profile: "p1", account: "a1", member: "m1", online: true };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode(JSON.stringify(diskRows)).buffer;
    if (action === "domain_cache_all") return domainCache;
    if (action === "outbox_list") return outbox;
    if (action === "sync/status") return { protocol: 1 };
    if (action === "sync/bootstrap" || action === "sync/pull") {
      if (args.kind === "task") {
        const remoteTaskItem = {
          id: "t-child",
          kind: "task",
          title: "新清单任务",
          body: "他人并发修改",
          status: "待办",
          shared: true,
          parent: "p_real_1",
          version: "ev2",
        };
        return {
          items: [remoteTaskItem],
          web: {
            "t-child": {
              id: "t-child",
              title: "新清单任务",
              desc: "他人并发修改",
              status: "待办",
              project: "p_real_1",
              subs: [],
              editVersion: "ev2",
              subtaskVersion: "sv1",
            },
          },
          removed: [],
          more: false,
          total: 1,
        };
      }
      return { items: [], removed: [], more: false, total: 0 };
    }
    if (action === "commit") {
      const batch = args.rows as Row[];
      const byKey = new Map(batch.map((r) => [r.key, r]));
      diskRows = [
        ...batch.filter((r) => !r.purge && r.deadline >= 0),
        ...diskRows.filter((r) => !byKey.has(r.key)),
      ];
    }
  });

  const view = mount(Workspace);
  try {
    for (const dialog of view.findAll("dialog")) Object.assign(dialog.element, { showModal: vi.fn() });
    await view.vm.open({ profile: "p1" });
    await flushPromises();

    // 1. project alias 级联迁移并派发 wao-id-aliases({ projects })
    expect(aliasEvents.some((ev) => ev.projects?.["local-proj1"] === "p_real_1")).toBe(true);
    // 2. PATCH /api/docs/doc1 回放后收敛 rev 7->6，更新 base.version 并派发 wao-doc-revisions
    expect(docRevisionsEvents.some((ev) => ev.doc1?.rev === 6 && ev.doc1?.syncedFromRev === 7)).toBe(true);
    const savedDoc = diskRows.find((r) => r.value.id === "doc1");
    expect(savedDoc?.base?.version).toBe("6:false:fld1");
    expect(savedDoc?.syncedFromRev).toBe(7);
    // 3. t-child 迁移到 p_real_1 后尝试推送遭遇真实同字段 409 -> 保留 copies 且弹出可见冲突提醒
    const savedTask = diskRows.find((r) => r.value.id === "t-child");
    expect(savedTask?.value.parent).toBe("p_real_1");
    expect(savedTask?.copies).toHaveLength(1);
    expect(savedTask?.copies?.[0]?.value.body).toBe("我的修改");
    expect(
      useToastHost().items.some(
        (item) => item.key === "sync-conflict:t-child" && item.text.includes("存在版本冲突"),
      ),
    ).toBe(true);
  } finally {
    window.removeEventListener("wao-doc-revisions", onDocRev);
    window.removeEventListener("wao-id-aliases", onAliases);
    fetchSpy.mockRestore();
    view.unmount();
  }
});

it("settings 状态与 dialog 未打开脱节时，⌘⇧L 与 ⌘⇧T 传 settingsOpen: false 并清理卡死状态，真打开弹窗与失败兜底均成对收敛", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  const { register } = await import("@tauri-apps/plugin-global-shortcut");
  const { createDefaultQuickOpenConfig } = await import(
    "../../../wao-web/src/utils/globalQuickShortcuts"
  );

  let mainFocused = true;
  const toggleCalls: Array<Record<string, unknown>> = [];
  remote.mockImplementation(async (cmd, { action, args } = {}) => {
    if (action === "open" || action === "info") {
      return { profile: "p1", online: true, account: "a", member: "m" };
    }
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "sync/status") return { protocol: 1, partner: "other" };
    if (action === "sync/bootstrap") return { items: [], removed: [], more: false, total: 0 };
    if (action === "quick_active_module" || action === "quick_recording_paused") return null;
    if (action === "quick_main_toggle") {
      toggleCalls.push({ ...args });
      const routeMatches =
        (args.kind === "toggle-chat" && args.activeModule === "communication") ||
        (args.kind === "todo" && args.activeModule === "todo");
      if (args.toggle && mainFocused && !args.settingsOpen && routeMatches) {
        mainFocused = false;
        return { action: "hidden", target: "main" };
      }
      mainFocused = true;
      return { action: "show", floating: false };
    }
  });

  const view = mount(Workspace);
  try {
    const popupEl = view
      .findAll("dialog")
      .find((item) => !item.attributes("aria-label"))!.element as HTMLDialogElement;
    const host = view.vm as unknown as {
      open: (args: { email: string }) => Promise<void>;
      details: (section?: string) => Promise<void>;
      syncActiveModule: (payload: { module: string | null; path: string }) => void;
      quickShortcuts: {
        save: (next: ReturnType<typeof createDefaultQuickOpenConfig>) => Promise<{ ok: boolean }>;
        setRecordingPaused: (paused: boolean) => Promise<void>;
      };
    };
    await host.open({ email: "demo@example.invalid" });
    await host.quickShortcuts.setRecordingPaused(true);
    await host.quickShortcuts.save(createDefaultQuickOpenConfig());

    const press = async (key: string) => {
      const handler = vi.mocked(register).mock.calls.find(([shortcut]) => shortcut === key)![1];
      handler({ state: "Pressed", id: 1, shortcut: key });
      handler({ state: "Released", id: 1, shortcut: key });
      await flushPromises();
    };

    // 1. showModal 抛出异常时，details() 立即回退 settings=false，绝不卡死
    Object.assign(popupEl, {
      showModal: vi.fn(() => {
        throw new Error("dialog not connected");
      }),
      close: vi.fn(),
    });
    await host.details();
    await flushPromises();
    expect(popupEl.open).toBe(false);
    expect(popupEl.querySelector("header")).toBeNull();

    // 2. 模拟 settings.value=true 但 <dialog> 实际未打开（popup.open === false）的卡死态
    Object.assign(popupEl, { showModal: vi.fn(), close: vi.fn() });
    await host.details();
    await flushPromises();
    expect(popupEl.querySelector("header")?.textContent).toContain("同步与备份");
    expect(popupEl.open).toBe(false);

    // 按 ⌘⇧L：传给 Rust 的 settingsOpen 必须为 false，允许隐藏并同步清理卡死状态
    host.syncActiveModule({ module: "communication", path: "/communication" });
    mainFocused = true;
    await press("CommandOrControl+Shift+L");
    expect(toggleCalls.at(-1)).toMatchObject({ kind: "toggle-chat", settingsOpen: false });
    expect(mainFocused).toBe(false);
    expect(popupEl.querySelector("header")).toBeNull();

    // 同理验证非聊天主窗快捷键 ⌘⇧T：卡死态下也传 settingsOpen: false 并清理状态
    await host.details();
    await flushPromises();
    expect(popupEl.querySelector("header")?.textContent).toContain("同步与备份");
    host.syncActiveModule({ module: "todo", path: "/todo" });
    mainFocused = true;
    await press("CommandOrControl+Shift+T");
    expect(toggleCalls.at(-1)).toMatchObject({ kind: "todo", settingsOpen: false });
    expect(mainFocused).toBe(false);
    expect(popupEl.querySelector("header")).toBeNull();

    // 3. 真实打开/关闭 <dialog> 成对行为：弹窗真打开时 ⌘⇧L 传 settingsOpen: true 并关闭弹窗，再按隐藏主窗
    const showModalSpy = vi.fn(() => {
      popupEl.setAttribute("open", "");
    });
    const closeSpy = vi.fn(() => {
      if (!popupEl.open) return;
      popupEl.removeAttribute("open");
      popupEl.dispatchEvent(new Event("close"));
    });
    Object.assign(popupEl, { showModal: showModalSpy, close: closeSpy });

    host.syncActiveModule({ module: "communication", path: "/communication" });
    mainFocused = true;
    await host.details();
    await flushPromises();
    expect(popupEl.open).toBe(true);
    expect(popupEl.querySelector("header")?.textContent).toContain("同步与备份");

    await press("CommandOrControl+Shift+L");
    expect(toggleCalls.at(-1)).toMatchObject({ kind: "toggle-chat", settingsOpen: true });
    expect(mainFocused).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(popupEl.open).toBe(false);
    expect(popupEl.querySelector("header")).toBeNull();

    await press("CommandOrControl+Shift+L");
    expect(toggleCalls.at(-1)).toMatchObject({ kind: "toggle-chat", settingsOpen: false });
    expect(mainFocused).toBe(false);
  } finally {
    delete (window as Window & { __WAO_LAST_GLOBAL_SHORTCUT_AT__?: number })
      .__WAO_LAST_GLOBAL_SHORTCUT_AT__;
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("同步受阻与同步冲突 toast 操作触发 details() 成对打开并关闭设置弹窗", async () => {
  localStorage.setItem("wao-local-first", "1");
  const blockedTaskRow: Row = {
    key: "k-blocked",
    value: {
      id: "t-blocked",
      kind: "task",
      title: "待核对任务",
      body: "本机修改",
      status: "待办",
      shared: false,
      version: "ev1",
    },
    base: {
      id: "t-blocked",
      kind: "task",
      title: "待核对任务",
      body: "旧内容",
      status: "待办",
      shared: false,
      version: "ev1",
    },
    deadline: 0,
    files: [],
    dirty: true,
    web: {
      id: "t-blocked",
      title: "待核对任务",
      desc: "本机修改",
      status: "待办",
      subs: [],
      editVersion: "ev1",
      subtaskVersion: "sv1",
      localOperation: "op-blocked-1",
    },
  };
  const conflictTaskRow: Row = {
    key: "k-conflict",
    value: {
      id: "t-conflict",
      kind: "task",
      title: "冲突任务",
      body: "我方正文",
      status: "待办",
      shared: true,
      version: "ev1",
    },
    base: {
      id: "t-conflict",
      kind: "task",
      title: "冲突任务",
      body: "原始正文",
      status: "待办",
      shared: true,
      version: "ev1",
    },
    deadline: 0,
    files: [],
    dirty: true,
    web: {
      id: "t-conflict",
      title: "冲突任务",
      desc: "我方正文",
      status: "待办",
      subs: [],
      editVersion: "ev1",
      subtaskVersion: "sv1",
      localOperation: "op-conflict-1",
    },
  };
  let diskRows: Row[] = [blockedTaskRow, conflictTaskRow];

  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/api/tasks/t-blocked/operations/")) {
      return new Response(JSON.stringify({ code: 1, message: "字段校验未通过" }), {
        status: 422,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/tasks/t-conflict/operations/")) {
      return new Response(JSON.stringify({ code: 1, message: "版本冲突" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ code: 0, data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  remote.mockImplementation(async (cmd, { action, args } = {}) => {
    if (action === "open") return { profile: "p1", account: "a1", member: "m1", online: true };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode(JSON.stringify(diskRows)).buffer;
    if (action === "domain_cache_all") return {};
    if (action === "outbox_list") return [];
    if (action === "sync/status") return { protocol: 1 };
    if (action === "sync/bootstrap" || action === "sync/pull") {
      if (args.kind === "task") {
        return {
          items: [
            {
              id: "t-conflict",
              kind: "task",
              title: "冲突任务",
              body: "他人并发修改",
              status: "待办",
              shared: true,
              version: "ev2",
            },
          ],
          web: {
            "t-conflict": {
              id: "t-conflict",
              title: "冲突任务",
              desc: "他人并发修改",
              status: "待办",
              subs: [],
              editVersion: "ev2",
              subtaskVersion: "sv1",
            },
          },
          removed: [],
          more: false,
          total: 1,
        };
      }
      return { items: [], removed: [], more: false, total: 0 };
    }
    if (action === "commit") {
      const batch = args.rows as Row[];
      const byKey = new Map(batch.map((r) => [r.key, r]));
      diskRows = [
        ...batch.filter((r) => !r.purge && r.deadline >= 0),
        ...diskRows.filter((r) => !byKey.has(r.key)),
      ];
    }
  });

  const view = mount(Workspace);
  try {
    const popupEl = view
      .findAll("dialog")
      .find((item) => !item.attributes("aria-label"))!.element as HTMLDialogElement;
    const showModalSpy = vi.fn(() => {
      popupEl.setAttribute("open", "");
    });
    const closeSpy = vi.fn(() => {
      if (!popupEl.open) return;
      popupEl.removeAttribute("open");
      popupEl.dispatchEvent(new Event("close"));
    });
    Object.assign(popupEl, { showModal: showModalSpy, close: closeSpy });

    await view.vm.open({ profile: "p1" });
    await flushPromises();

    const blockedToast = useToastHost().items.find((item) => item.key === "sync-blocked:t-blocked");
    const conflictToast = useToastHost().items.find((item) => item.key === "sync-conflict:t-conflict");
    expect(blockedToast?.action?.label).toBe("查看详情");
    expect(conflictToast?.action?.label).toBe("查看副本");

    // 同步受阻 toast -> details() 真正调用 showModal() 打开，关闭后成对重置 settings
    blockedToast!.action!.run();
    await flushPromises();
    expect(showModalSpy).toHaveBeenCalledTimes(1);
    expect(popupEl.open).toBe(true);
    expect(popupEl.querySelector("header")?.textContent).toContain("同步与备份");

    popupEl.close();
    await flushPromises();
    expect(popupEl.open).toBe(false);
    expect(popupEl.querySelector("header")).toBeNull();

    // 同步冲突 toast -> details() 真正调用 showModal() 打开，关闭后成对重置 settings
    conflictToast!.action!.run();
    await flushPromises();
    expect(showModalSpy).toHaveBeenCalledTimes(2);
    expect(popupEl.open).toBe(true);
    expect(popupEl.querySelector("header")?.textContent).toContain("同步与备份");

    popupEl.close();
    await flushPromises();
    expect(popupEl.open).toBe(false);
    expect(popupEl.querySelector("header")).toBeNull();
  } finally {
    fetchSpy.mockRestore();
    view.unmount();
  }
});

it("Workspace 注入 window.waoVoiceSync 并在登录、监听事件、锁屏与卸载时正确维护生命周期", async () => {
  const { listen } = await import("@tauri-apps/api/event");
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation((async (event: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(event, cb);
    return () => {
      listeners.delete(event);
    };
  }) as unknown as typeof listen);

  native.mockReturnValue(true);
  let enabled = false;
  const marked: Array<Record<string, unknown>> = [];
  remote.mockImplementation(async (cmd: string, payload?: { action?: string; args?: Record<string, unknown> }) => {
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    const action = payload?.action;
    if (action === "open") {
      return {
        profile: "p-voice-1",
        online: true,
        account: "acc-1",
        member: "mem-1",
        name: "测试用户",
      };
    }
    if (action === "update_windows") return [];
    if (action === "lock") return null;
    if (action === "wetype_voice_status") {
      return { available: true, enabled, totalFinal: 3, pendingCount: enabled ? 2 : 3 };
    }
    if (action === "wetype_voice_set_enabled") {
      enabled = Boolean(payload?.args?.enabled);
      return { available: true, enabled };
    }
    if (action === "wetype_voice_read_record") {
      return {
        available: true,
        enabled,
        syncedVersion: null,
        record: {
          source: "wetype_mac",
          externalVoiceId: "v-live-1",
          externalVersion: 7,
          title: "会议录音",
          recordedAt: 1798000500000,
          durationMs: 32000,
          transcriptText: "完整转写",
          rawHtml: "<p>摘要</p>",
        },
      };
    }
    if (action === "wetype_voice_mark_synced") {
      marked.push(payload?.args ?? {});
      return { syncedVersion: 7, lastSyncAt: 1798000501000 };
    }
    return null;
  });

  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "/api/voice-recordings/sync") {
      return new Response(
        JSON.stringify({
          code: 0,
          message: "ok",
          data: {
            id: "voice-doc-1",
            status: "updated",
            externalVersion: 7,
            userEditedProtected: true,
            title: "用户编辑后的标题",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ code: 0, message: "ok", data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  const view = mount(Workspace);
  try {
    expect(window.waoVoiceSync).toBeDefined();
    // 未登录守卫
    await expect(window.waoVoiceSync!.getStatus()).resolves.toEqual({
      available: false,
      enabled: false,
      totalFinal: 0,
      pendingCount: 0,
      syncing: false,
    });
    await expect(window.waoVoiceSync!.setEnabled(true)).rejects.toThrow("请先登录");

    await view.vm.open({ profile: "p-voice-1" });
    await flushPromises();

    await window.waoVoiceSync!.setEnabled(true);
    await flushPromises();
    await expect(window.waoVoiceSync!.getStatus()).resolves.toMatchObject({
      available: true,
      enabled: true,
      totalFinal: 3,
      pendingCount: 2,
      syncing: false,
    });

    const syncedEvents: Array<{
      id: string;
      title: string;
      status: "created" | "updated";
      userEditedProtected: boolean;
    }> = [];
    window.waoVoiceSync!.onSynced((evt) => syncedEvents.push(evt));

    // 模拟 Rust 监听线程触发新录音定稿事件
    const handler = listeners.get("wetype-voice-candidate");
    expect(handler).toBeTypeOf("function");
    handler?.({
      payload: { profile: "p-voice-1", externalVoiceId: "v-live-1", externalVersion: 7 },
    });
    await vi.waitFor(() => expect(syncedEvents).toHaveLength(1));
    expect(syncedEvents[0]).toEqual({
      id: "voice-doc-1",
      title: "用户编辑后的标题",
      status: "updated",
      userEditedProtected: true,
      mode: "live",
      silent: false,
    });
    expect(marked).toHaveLength(1);

    // 锁屏/登出后清理监听并重置为不可用态
    await view.vm.lock();
    await expect(window.waoVoiceSync!.getStatus()).resolves.toEqual({
      available: false,
      enabled: false,
      totalFinal: 0,
      pendingCount: 0,
      syncing: false,
    });
    handler?.({
      payload: { profile: "p-voice-1", externalVoiceId: "v-live-1", externalVersion: 8 },
    });
    await flushPromises();
    expect(syncedEvents).toHaveLength(1);
  } finally {
    fetchSpy.mockRestore();
    view.unmount();
  }
  expect(window.waoVoiceSync).toBeUndefined();
});

it("录音纪要全局快捷键在登录且非更新态唤起聚焦 main 主窗并派发 wao-open-voice-recordings，未登录或更新态不误触发", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  const { listen } = await import("@tauri-apps/api/event");
  remote.mockImplementation(async (cmd, { action } = {}) => {
    if (action === "open") return { profile: "p-voice-shortcut", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "update_windows") return [];
  });
  const onOpenVoiceRecordings = vi.fn();
  window.addEventListener("wao-open-voice-recordings", onOpenVoiceRecordings);
  const view = mount(Workspace);
  try {
    for (const { element } of view.findAll<HTMLDialogElement>("dialog")) {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    await flushPromises();
    const trigger = vi.mocked(listen).mock.calls.find(([name]) => name === "quick")![1];

    // 1. 未登录态：不派发 wao-open-voice-recordings
    trigger({ event: "quick", id: 1, payload: "voice-recordings" });
    await flushPromises();
    expect(onOpenVoiceRecordings).not.toHaveBeenCalled();

    // 2. 登录且非更新态：唤起并聚焦 main 主窗，随后派发 wao-open-voice-recordings
    await view.vm.open({ profile: "p-voice-shortcut" });
    remote.mockClear();
    trigger({ event: "quick", id: 2, payload: "voice-recordings" });
    await flushPromises();
    const windowCmds = remote.mock.calls
      .map(([cmd]) => String(cmd))
      .filter((cmd) => cmd.startsWith("plugin:window|"));
    expect(windowCmds).toEqual([
      "plugin:window|show",
      "plugin:window|unminimize",
      "plugin:window|set_focus",
    ]);
    expect(onOpenVoiceRecordings).toHaveBeenCalledTimes(1);

    // 3. 更新态（updating === true）：不唤起主窗也不派发事件；退出更新态后恢复
    remote.mockClear();
    Object.assign(view.vm.update, { phase: "installing" });
    trigger({ event: "quick", id: 3, payload: "voice-recordings" });
    await flushPromises();
    expect(remote.mock.calls.some(([cmd]) => String(cmd).startsWith("plugin:window|"))).toBe(false);
    expect(onOpenVoiceRecordings).toHaveBeenCalledTimes(1);

    Object.assign(view.vm.update, { phase: "idle" });
    trigger({ event: "quick", id: 4, payload: "voice-recordings" });
    await flushPromises();
    expect(onOpenVoiceRecordings).toHaveBeenCalledTimes(2);

    // 4. 锁屏/退出登录后不再派发
    await view.vm.lock();
    trigger({ event: "quick", id: 5, payload: "voice-recordings" });
    await flushPromises();
    expect(onOpenVoiceRecordings).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener("wao-open-voice-recordings", onOpenVoiceRecordings);
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("主窗口挂载 window.waoDirectMedia 完整 7 方法、同步可信源、广播帧与系统停流并在登出时释放", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  const { listen } = await import("@tauri-apps/api/event");
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    listeners.set(name, handler as (event: { payload: unknown }) => void);
    return () => {
      listeners.delete(name);
    };
  });

  const stoppedIds: Array<string | null> = [];
  const syncedOrigins: string[] = [];
  remote.mockImplementation(async (cmd, payload: Record<string, unknown> = {}) => {
    if (cmd === "workspace") {
      if (payload.action === "open") return { profile: "p-media-1", online: true };
      if (payload.action === "update_windows") return [];
      if (payload.action === "lock") return null;
      return null;
    }
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (cmd === "direct_media_capabilities") {
      return {
        nativeScreenCapture: true,
        cameraPermission: "granted",
        screenPermission: "granted",
      };
    }
    if (cmd === "direct_media_list_sources") {
      return [
        {
          id: "display:1",
          kind: "display",
          title: "主显示器",
          width: 1920,
          height: 1080,
        },
      ];
    }
    if (cmd === "direct_media_start_capture") {
      return { captureId: "cap-main-1", width: 1920, height: 1080 };
    }
    if (cmd === "direct_media_stop_capture") {
      stoppedIds.push((payload.captureId as string | null) ?? null);
      return null;
    }
    if (cmd === "direct_media_open_privacy_settings") {
      return null;
    }
    if (cmd === "direct_media_set_trusted_origin") {
      syncedOrigins.push(String(payload.origin ?? ""));
      return true;
    }
    return null;
  });

  const view = mount(Workspace);
  try {
    await flushPromises();
    expect(window.waoDirectMedia).toBeDefined();

    // 1. 未登录守卫
    await expect(window.waoDirectMedia!.getCapabilities()).resolves.toEqual({
      nativeScreenCapture: false,
    });
    await expect(window.waoDirectMedia!.listScreenSources()).rejects.toThrow("请先登录");
    await expect(window.waoDirectMedia!.openPrivacySettings("camera")).rejects.toThrow("请先登录");

    // 2. 登录后同步可信源并放行能力与采集
    await view.vm.open({ profile: "p-media-1" });
    await flushPromises();
    expect(syncedOrigins).toContain("https://wao.wayuwa.cn");

    await expect(window.waoDirectMedia!.getCapabilities()).resolves.toEqual({
      nativeScreenCapture: true,
      cameraPermission: "granted",
      screenPermission: "granted",
    });
    await expect(window.waoDirectMedia!.listScreenSources()).resolves.toHaveLength(1);
    await expect(
      window.waoDirectMedia!.startScreenCapture({ sourceId: "display:1", fps: 12 }),
    ).resolves.toEqual({
      captureId: "cap-main-1",
      width: 1920,
      height: 1080,
    });

    // 3. 接收 Tauri 屏幕帧与系统休眠停流事件
    const frames: unknown[] = [];
    const stops: string[] = [];
    const unsubFrame = window.waoDirectMedia!.onScreenFrame((frame) => frames.push(frame));
    const unsubStop = window.waoDirectMedia!.onSystemStopRequested((reason) => stops.push(reason));

    const frameHandler = listeners.get("direct-media-frame");
    const stopHandler = listeners.get("direct-media-system-stop");
    expect(frameHandler).toBeTypeOf("function");
    expect(stopHandler).toBeTypeOf("function");

    frameHandler?.({
      payload: {
        captureId: "cap-main-1",
        width: 1920,
        height: 1080,
        mime: "image/jpeg",
        dataBase64: "RkFNRQ==",
        ts: 1700000000555,
      },
    });
    expect(frames).toHaveLength(1);

    stopHandler?.({ payload: { reason: "sleep" } });
    expect(stops).toEqual(["sleep"]);

    // 重新启动后执行 lock 登出：自动触发 logout 停流、停止原生流并恢复未登录守卫
    await window.waoDirectMedia!.startScreenCapture({ sourceId: "display:1" });
    await view.vm.lock();
    expect(stops).toEqual(["sleep", "logout"]);
    expect(stoppedIds).toContain(null);
    await expect(window.waoDirectMedia!.getCapabilities()).resolves.toEqual({
      nativeScreenCapture: false,
    });

    // 登出后不再转发帧
    frameHandler?.({
      payload: {
        captureId: "cap-main-1",
        width: 1920,
        height: 1080,
        mime: "image/jpeg",
        dataBase64: "QUZURVI=",
        ts: 1700000000999,
      },
    });
    expect(frames).toHaveLength(1);

    unsubFrame();
    unsubStop();
  } finally {
    vi.unstubAllGlobals();
    view.unmount();
  }
  expect(window.waoDirectMedia).toBeUndefined();
});

it("主窗口挂载 window.waoAppIcon 并正确转发 applyIcon/resetIcon/getPersistedIcon，卸载后清理且非主窗口不挂载", async () => {
  native.mockReturnValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });
  remote.mockImplementation(async (cmd: string) => {
    if (cmd === "apply_app_icon") return { applied: true };
    if (cmd === "reset_app_icon") return null;
    if (cmd === "get_persisted_icon") {
      return { mode: "custom", presetId: "indigo", hasCustomFile: true };
    }
    return null;
  });

  const mainView = mount(Workspace);
  try {
    await flushPromises();
    expect(window.waoAppIcon).toBeDefined();
    await expect(
      window.waoAppIcon!.applyIcon({
        mode: "custom",
        presetId: "indigo",
        pngBase64: "data:image/png;base64,iVBORw0KGgo=",
      }),
    ).resolves.toEqual({ applied: true });
    expect(remote).toHaveBeenCalledWith("apply_app_icon", {
      payload: {
        mode: "custom",
        presetId: "indigo",
        pngBase64: "data:image/png;base64,iVBORw0KGgo=",
      },
    });
    await expect(window.waoAppIcon!.getPersistedIcon()).resolves.toEqual({
      mode: "custom",
      presetId: "indigo",
      hasCustomFile: true,
    });
    expect(remote).toHaveBeenCalledWith("get_persisted_icon");
    await expect(window.waoAppIcon!.resetIcon()).resolves.toBeUndefined();
    expect(remote).toHaveBeenCalledWith("reset_app_icon");
  } finally {
    vi.unstubAllGlobals();
    mainView.unmount();
  }
  expect(window.waoAppIcon).toBeUndefined();

  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "drawing-1" } },
  });
  const peerView = mount(Workspace);
  try {
    await flushPromises();
    expect(window.waoAppIcon).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    peerView.unmount();
  }
  expect(window.waoAppIcon).toBeUndefined();
});

it("desktop-shortcuts-v2: ⌘⇧1 首页、⌘⇧2 阅读全局派发与 ⌘0 仅聊天窗口内跳最新（含 IME 保护与独立窗配置同步）", async () => {
  native.mockReturnValue(true);
  const { register } = await import("@tauri-apps/plugin-global-shortcut");
  const registered = new Map<string, (event: { state: string; id: number; shortcut: string }) => void>();
  vi.mocked(register).mockImplementation(async (shortcut, handler) => {
    for (const key of Array.isArray(shortcut) ? shortcut : [shortcut]) {
      registered.set(key, handler as (event: { state: string; id: number; shortcut: string }) => void);
    }
  });

  const syncedConfigs: unknown[] = [];
  const toggleCalls: Array<{ kind: string; activeModule: string | null; activePath: string }> = [];
  let mainFocused = false;

  remote.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (cmd !== "workspace") return null;
    const action = args?.action;
    const payload = (args?.args ?? {}) as Record<string, unknown>;
    if (action === "open") {
      return { profile: "p1", account: "a1", member: "m1", name: "Tester", online: true, canConnect: true };
    }
    if (action === "rows" || action === "preferences" || action === "task_drafts" || action === "domain_cache_list" || action === "outbox_list") {
      return action === "preferences" ? {} : [];
    }
    if (action === "quick_shortcut_config") {
      syncedConfigs.push(payload);
      return null;
    }
    if (action === "quick_main_toggle") {
      toggleCalls.push({
        kind: String(payload.kind ?? ""),
        activeModule: (payload.activeModule as string | null) ?? null,
        activePath: String(payload.activePath ?? ""),
      });
      if (mainFocused && (
        (payload.kind === "home" && payload.activeModule === "home") ||
        (payload.kind === "reading" && payload.activePath === "/reading")
      )) {
        mainFocused = false;
        return { action: "hidden" };
      }
      mainFocused = true;
      return { action: "show" };
    }
    return null;
  });

  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });

  const quickEvents: unknown[] = [];
  const jumpLatestEvents: unknown[] = [];
  const onQuick = (e: Event) => quickEvents.push((e as CustomEvent).detail);
  const onJumpLatest = (e: Event) => jumpLatestEvents.push((e as CustomEvent).detail);
  window.addEventListener("wao-local-quick", onQuick);
  window.addEventListener("wao-chat-jump-latest", onJumpLatest);

  const view = mount(Workspace);
  try {
    await flushPromises();
    const host = view.vm as unknown as {
      open(args: object): Promise<void>;
      syncActiveModule(payload: { module: string | null; path: string }): void;
      desktopShortcuts: {
        read(): Array<{ id: string; scope: string; shortcut: string }>;
        save(patch: Record<string, string>): Promise<{ ok: boolean }>;
        reset(id?: string): Promise<{ ok: boolean }>;
        setRecordingPaused(paused: boolean): Promise<void>;
      };
    };

    await host.open({ profile: "p1" });
    await flushPromises();
    // Pause then reset via desktopShortcuts to force full native registration in test env
    await host.desktopShortcuts.setRecordingPaused(true);
    expect((await host.desktopShortcuts.reset()).ok).toBe(true);
    await flushPromises();

    // 1. home (⌘⇧1) & reading (⌘⇧2) registered globally; chat_latest (⌘0) NEVER registered globally
    expect(registered.has("CommandOrControl+Shift+1")).toBe(true);
    expect(registered.has("CommandOrControl+Shift+2")).toBe(true);
    expect(registered.has("CommandOrControl+0")).toBe(false);

    // Trigger ⌘⇧1 -> show & dispatch home
    registered.get("CommandOrControl+Shift+1")!({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+1" });
    await flushPromises();
    expect(quickEvents.at(-1)).toEqual({ kind: "home", route: "/", floating: false });
    expect(toggleCalls.at(-1)?.kind).toBe("home");

    // Second ⌘⇧1 while focused on home -> hides without re-dispatching
    registered.get("CommandOrControl+Shift+1")!({ state: "Released", id: 1, shortcut: "CommandOrControl+Shift+1" });
    registered.get("CommandOrControl+Shift+1")!({ state: "Pressed", id: 1, shortcut: "CommandOrControl+Shift+1" });
    await flushPromises();
    expect(quickEvents).toHaveLength(1);
    expect(mainFocused).toBe(false);

    // Trigger ⌘⇧2 -> show & dispatch reading (/reading)
    registered.get("CommandOrControl+Shift+2")!({ state: "Pressed", id: 2, shortcut: "CommandOrControl+Shift+2" });
    await flushPromises();
    expect(quickEvents.at(-1)).toEqual({ kind: "reading", route: "/reading", floating: false });
    expect(toggleCalls.at(-1)?.kind).toBe("reading");

    // 2. ⌘0 outside chat (currently on /reading) -> ignored
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit0", key: "0", metaKey: true, cancelable: true }));
    expect(jumpLatestEvents).toHaveLength(0);

    // 3. Switch to /communication -> ⌘0 during IME composition is ignored
    host.syncActiveModule({ module: "communication", path: "/communication" });
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "Digit0", key: "0", metaKey: true, isComposing: true, cancelable: true }),
    );
    expect(jumpLatestEvents).toHaveLength(0);

    // 4. Normal ⌘0 inside /communication -> dispatches wao-chat-jump-latest & sets pending flag
    const ev = new KeyboardEvent("keydown", { code: "Digit0", key: "0", metaKey: true, cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(jumpLatestEvents).toHaveLength(1);
    expect(jumpLatestEvents[0]).toEqual({ source: "in-app-shortcut", id: "chat_latest" });
    expect((window as Window & { waoPendingChatJumpLatest?: boolean }).waoPendingChatJumpLatest).toBe(true);

    // 5. Updating chat_latest via desktopShortcuts.save syncs inApp config to native (for detached chat window)
    syncedConfigs.length = 0;
    const saveRes = await host.desktopShortcuts.save({ chat_latest: "CommandOrControl+Alt+0" });
    expect(saveRes.ok).toBe(true);
    expect(registered.has("CommandOrControl+Alt+0")).toBe(false);
    expect(syncedConfigs.at(-1)).toMatchObject({ inApp: { chat_latest: "CommandOrControl+Alt+0" } });
  } finally {
    delete (window as Window & { waoPendingChatJumpLatest?: boolean }).waoPendingChatJumpLatest;
    window.removeEventListener("wao-local-quick", onQuick);
    window.removeEventListener("wao-chat-jump-latest", onJumpLatest);
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("weread-reader-v1: 主窗口挂载 window.waoWeReadReader、转发同步笔记事件并支持老板键无抢焦点切换", async () => {
  native.mockReturnValue(true);
  const { register } = await import("@tauri-apps/plugin-global-shortcut");
  const registered = new Map<string, (event: { state: string; id: number; shortcut: string }) => void>();
  vi.mocked(register).mockImplementation(async (key, handler) => {
    const k = Array.isArray(key) ? key[0]! : key;
    registered.set(k, handler as (event: { state: string; id: number; shortcut: string }) => void);
  });

  const tauriListeners = new Map<string, (event: { payload: unknown }) => void>();
  const { listen } = await import("@tauri-apps/api/event");
  vi.mocked(listen).mockImplementation(async (eventName, cb) => {
    tauriListeners.set(eventName, cb as (event: { payload: unknown }) => void);
    return () => {
      tauriListeners.delete(eventName);
    };
  });

  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });

  let bossHideCount = 0;
  remote.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (cmd === "weread_reader_open") return { opened: true };
    if (cmd === "weread_reader_toggle_boss_hide") {
      bossHideCount += 1;
      return { hidden: bossHideCount % 2 === 1 };
    }
    if (cmd === "weread_reader_is_open") {
      return { open: true, hidden: bossHideCount % 2 === 1 };
    }
    if (cmd === "workspace") {
      const action = args?.action;
      if (action === "open") {
        return {
          profile: "local",
          name: "测试空间",
          online: false,
          canConnect: false,
        };
      }
      if (
        action === "rows" ||
        action === "preferences" ||
        action === "task_drafts" ||
        action === "domain_cache_list" ||
        action === "outbox_list"
      ) {
        return action === "preferences" ? {} : [];
      }
    }
    return null;
  });

  const focusNotesEvents: unknown[] = [];
  const onFocusNotes = (event: Event) => {
    focusNotesEvents.push((event as CustomEvent).detail);
  };
  window.addEventListener("wao-weread-focus-notes", onFocusNotes);

  const mainView = mount(Workspace);
  try {
    await flushPromises();
    expect(window.waoWeReadReader).toBeDefined();

    await expect(
      window.waoWeReadReader!.open({
        bookId: "book-101",
        title: "认知觉醒",
        url: "https://weread.qq.com/web/reader/book101",
        mode: "read",
        dockBesideMain: true,
      }),
    ).resolves.toEqual({ opened: true });
    expect(remote).toHaveBeenCalledWith("weread_reader_open", {
      options: {
        bookId: "book-101",
        title: "认知觉醒",
        url: "https://weread.qq.com/web/reader/book101",
        mode: "read",
        dockBesideMain: true,
      },
    });

    await expect(window.waoWeReadReader!.toggleBossHide()).resolves.toEqual({ hidden: true });
    await expect(window.waoWeReadReader!.isOpen()).resolves.toEqual({ open: true, hidden: true });
    await expect(
      window.waoWeReadReader!.open({
        bookId: "bad",
        title: "Evil",
        url: "https://weread.qq.com.evil.com/",
      }),
    ).rejects.toThrow();

    // Unlock session and trigger native weread-focus-notes event -> dispatches wao-weread-focus-notes
    const host = mainView.vm as unknown as {
      open: (args: object) => Promise<void>;
      desktopShortcuts: {
        reset: () => Promise<{ ok: boolean }>;
        setRecordingPaused: (paused: boolean) => Promise<void>;
      };
    };
    await host.open({ profile: "local" });
    await flushPromises();

    tauriListeners.get("weread-focus-notes")?.({ payload: { bookId: "book-101" } });
    expect(focusNotesEvents).toEqual([{ bookId: "book-101" }]);

    // Register global shortcuts and trigger ⌘⇧B -> toggles boss hide without focusing main window
    await host.desktopShortcuts.setRecordingPaused(true);
    expect((await host.desktopShortcuts.reset()).ok).toBe(true);
    expect(registered.has("CommandOrControl+Shift+B")).toBe(true);
    const beforeCalls = bossHideCount;
    registered.get("CommandOrControl+Shift+B")!({
      state: "Pressed",
      id: 42,
      shortcut: "CommandOrControl+Shift+B",
    });
    await flushPromises();
    expect(bossHideCount).toBe(beforeCalls + 1);
  } finally {
    window.removeEventListener("wao-weread-focus-notes", onFocusNotes);
    vi.unstubAllGlobals();
    mainView.unmount();
  }
  expect(window.waoWeReadReader).toBeUndefined();

  // Secondary window must NOT mount window.waoWeReadReader
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "drawing-1" } },
  });
  const peerView = mount(Workspace);
  try {
    await flushPromises();
    expect(window.waoWeReadReader).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    peerView.unmount();
  }
  expect(window.waoWeReadReader).toBeUndefined();
});

it("wave5: 托盘「全局搜索（⌘K）」与「今日复盘」安全聚焦主窗、派发兼容事件并在未解锁或无监听时静默降级", async () => {
  native.mockReturnValue(true);
  const tauriListeners = new Map<string, (event: { payload: unknown }) => void>();
  const { listen } = await import("@tauri-apps/api/event");
  vi.mocked(listen).mockImplementation(async (eventName, cb) => {
    tauriListeners.set(eventName, cb as (event: { payload: unknown }) => void);
    return () => {
      tauriListeners.delete(eventName);
    };
  });

  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: remote,
    metadata: { currentWindow: { label: "main" } },
  });

  const nativeActions: string[] = [];
  remote.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (cmd === "workspace") {
      const action = String(args?.action || "");
      nativeActions.push(action);
      if (action === "open") {
        return {
          profile: "local",
          name: "测试空间",
          online: false,
          canConnect: false,
        };
      }
      if (
        action === "rows" ||
        action === "preferences" ||
        action === "task_drafts" ||
        action === "domain_cache_list" ||
        action === "outbox_list"
      ) {
        return action === "preferences" ? {} : [];
      }
      if (action === "quick_shortcut_reset_defaults") {
        return { ok: true, inApp: { chat_latest: "CommandOrControl+0" } };
      }
    }
    return null;
  });

  const searchEvents: Event[] = [];
  const reviewEvents: unknown[] = [];
  const quickEvents: unknown[] = [];
  const keydownKs: KeyboardEvent[] = [];

  const onSearch = (e: Event) => {
    searchEvents.push(e);
  };
  const onReview = (e: Event) => {
    reviewEvents.push((e as CustomEvent).detail);
  };
  const onQuick = (e: Event) => {
    quickEvents.push((e as CustomEvent).detail);
  };
  const onKeydown = (e: KeyboardEvent) => {
    if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
      keydownKs.push(e);
    }
  };

  window.addEventListener("wao-open-global-search", onSearch);
  window.addEventListener("wao-open-daily-review", onReview);
  window.addEventListener("wao-local-quick", onQuick);
  window.addEventListener("keydown", onKeydown);

  const view = mount(Workspace);
  try {
    await flushPromises();
    const host = view.vm as unknown as {
      open: (args: object) => Promise<void>;
      resetAllShortcuts: () => Promise<void>;
    };

    // 1. 未解锁时触发托盘直达项：仅安全聚焦主窗，不派发业务事件
    const lockedAutoEvolveEvents: Event[] = [];
    const onLockedAutoEvolve = (e: Event) => lockedAutoEvolveEvents.push(e);
    window.addEventListener("wao-open-auto-evolve", onLockedAutoEvolve);
    tauriListeners.get("quick")?.({ payload: "global-search" });
    tauriListeners.get("quick")?.({ payload: "daily-review" });
    tauriListeners.get("quick")?.({ payload: "auto-evolve" });
    await flushPromises();
    window.removeEventListener("wao-open-auto-evolve", onLockedAutoEvolve);
    expect(searchEvents).toHaveLength(0);
    expect(reviewEvents).toHaveLength(0);
    expect(lockedAutoEvolveEvents).toHaveLength(0);
    expect(keydownKs).toHaveLength(0);

    // 2. 解锁后触发「全局搜索（⌘K）」：派发 wao-open-global-search、wao-local-quick 与兼容 ⌘K keydown
    await host.open({ profile: "local" });
    await flushPromises();

    tauriListeners.get("quick")?.({ payload: "global-search" });
    await flushPromises();
    expect(searchEvents).toHaveLength(1);
    expect(quickEvents.at(-1)).toEqual({ kind: "global-search" });
    expect(keydownKs).toHaveLength(1);

    // 3. 触发「今日复盘」：派发 wao-open-daily-review 与 wao-local-quick
    tauriListeners.get("quick")?.({ payload: "daily-review" });
    await flushPromises();
    expect(reviewEvents).toEqual([{ route: "/workday-rhythm", section: "today-review" }]);
    expect(quickEvents.at(-1)).toEqual({
      kind: "daily-review",
      route: "/workday-rhythm",
      floating: false,
    });

    // 3.5 触发「✨ 开启自进化…」：派发 wao-open-auto-evolve 与 wao-local-quick
    const autoEvolveEvents: Event[] = [];
    const onAutoEvolve = (e: Event) => {
      autoEvolveEvents.push(e);
    };
    window.addEventListener("wao-open-auto-evolve", onAutoEvolve);
    try {
      tauriListeners.get("quick")?.({ payload: "auto-evolve" });
      await flushPromises();
      expect(autoEvolveEvents).toHaveLength(1);
      expect(quickEvents.at(-1)).toEqual({ kind: "auto-evolve" });
    } finally {
      window.removeEventListener("wao-open-auto-evolve", onAutoEvolve);
    }

    // 4. 移除全部前端监听后再次触发：静默降级无报错
    window.removeEventListener("wao-open-global-search", onSearch);
    window.removeEventListener("wao-open-daily-review", onReview);
    window.removeEventListener("wao-local-quick", onQuick);
    window.removeEventListener("keydown", onKeydown);
    expect(() => {
      tauriListeners.get("quick")?.({ payload: "global-search" });
      tauriListeners.get("quick")?.({ payload: "daily-review" });
      tauriListeners.get("quick")?.({ payload: "auto-evolve" });
    }).not.toThrow();
    await flushPromises();

    // 5. 一键恢复全部默认快捷键调用原生 quick_shortcut_reset_defaults
    await host.resetAllShortcuts();
    await flushPromises();
    expect(nativeActions).toContain("quick_shortcut_reset_defaults");
  } finally {
    window.removeEventListener("wao-open-global-search", onSearch);
    window.removeEventListener("wao-open-daily-review", onReview);
    window.removeEventListener("wao-local-quick", onQuick);
    window.removeEventListener("keydown", onKeydown);
    vi.unstubAllGlobals();
    view.unmount();
  }
});

it("桌面设置区按需展示克制健康状态行，并支持温和重载界面及冷却反馈", async () => {
  native.mockReturnValue(true);
  let reloadCalls = 0;
  remote.mockImplementation(async (cmd: string, payload?: { action?: string }) => {
    if (cmd === "desktop_health_status") {
      return {
        currentVersion: "2.0.0-alpha.2015",
        currentCommit: "1111111111111111111111111111111111111111",
        updateState: "ready",
        targetVersion: "2.0.0-alpha.2016",
        behind: 1,
        relayOnline: true,
        orcaRelayOnline: true,
        autoEvolveStatus: "idle",
        summary: "v2.0.0-alpha.2015 · 新包待更新（落后 1） · 中继在线",
      };
    }
    if (cmd === "soft_reload_main_webview") {
      reloadCalls += 1;
      if (reloadCalls === 1) {
        return {
          reloaded: true,
          message: "已温和重载界面，登录态与后台中继保持运行",
        };
      }
      return {
        reloaded: false,
        message: "重载冷却中，请 3 秒后再试",
      };
    }
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (payload?.action === "open" || payload?.action === "info") {
      return { profile: "local", online: true };
    }
    if (payload?.action === "update_windows") return [];
    if (payload?.action === "media_cache_stats") {
      return { count: 0, totalBytes: 0, diskBytes: 0 };
    }
  });

  const view = mount(Workspace, { attachTo: document.body });
  try {
    for (const dialog of view.findAll("dialog")) {
      Object.assign(dialog.element, { showModal: vi.fn(), close: vi.fn() });
    }
    const host = view.vm as unknown as Host & { details(section?: string): Promise<void> };
    await host.open({ profile: "local" });
    await host.details("mac-update");
    await flushPromises();

    const row = view.get('[data-testid="desktop-health-row"]');
    expect(row.text()).toContain("v2.0.0-alpha.2015 · 新包待更新（落后 1） · 中继在线");

    const reloadBtn = row.findAll("button").find((b) => b.text().includes("温和重载界面"));
    expect(reloadBtn).toBeTruthy();

    await reloadBtn!.trigger("click");
    await flushPromises();
    expect(reloadCalls).toBe(1);
    expect(view.text()).toContain("已温和重载界面，登录态与后台中继保持运行");

    await reloadBtn!.trigger("click");
    await flushPromises();
    expect(reloadCalls).toBe(2);
    expect(view.text()).toContain("重载冷却中，请 3 秒后再试");
  } finally {
    view.unmount();
  }
});

it("Workspace 在 Tauri 模式下提交后瘦身洁净行、缓存 hydrateRow LRU 并跳过新鲜/未变更领域快照写入", async () => {
  native.mockReturnValue(true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const nowSec = Math.floor(Date.now() / 1000);
  const putCacheCalls: unknown[] = [];
  const recordGetCalls: string[] = [];
  const fetchUrls: string[] = [];
  const dataChangedEvents: unknown[] = [];
  const onDataChanged = (e: Event) => {
    dataChangedEvents.push((e as CustomEvent).detail);
  };
  window.addEventListener("wao-data-changed", onDataChanged);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    fetchUrls.push(url);
    return new Response(JSON.stringify({ code: 0, data: [{ id: "g1" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const domainCache: Record<string, { payload: unknown; updatedAt: number }> = {
    "kb-groups": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "doc-templates": { payload: [{ id: "g1" }], updatedAt: nowSec - 700 },
    favorites: { payload: [{ id: "g1" }], updatedAt: nowSec },
    "note-tags": { payload: [{ id: "g1" }], updatedAt: nowSec },
    areas: { payload: [{ id: "g1" }], updatedAt: nowSec },
    members: { payload: [{ id: "g1" }], updatedAt: nowSec },
    org: { payload: [{ id: "g1" }], updatedAt: nowSec },
    "task-labels": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "task-templates": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "drawings:groups": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "drawings:library": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "calendar:agenda": { payload: { items: [], ranges: [] }, updatedAt: nowSec },
    "calendar:holiday-settings": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "calendar:important-dates": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "vault:groups": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "files:list": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "images:list": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "reference-images:list": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "materials:files": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "materials:chat": { payload: [{ id: "g1" }], updatedAt: nowSec },
    "materials:recent": { payload: [{ id: "g1" }], updatedAt: nowSec },
  };
  const nowDate = new Date();
  const fromDate = new Date(nowDate.getTime() - 90 * 86400_000).toLocaleDateString("sv-SE");
  const toDate = new Date(nowDate.getTime() + 180 * 86400_000).toLocaleDateString("sv-SE");
  domainCache[`calendar:holidays:${fromDate}:${toDate}`] = { payload: [{ id: "g1" }], updatedAt: nowSec };

  const diskRows = new Map<string, Row>();
  remote.mockImplementation(async (cmd: string, payload?: { action?: string; args?: any }) => {
    const action = payload?.action;
    const args = payload?.args;
    if (action === "open") return { profile: "p-perf", account: "a1", member: "m1", online: true };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "domain_cache_all") return domainCache;
    if (action === "domain_cache_put") {
      putCacheCalls.push(args.entries);
      return null;
    }
    if (action === "outbox_list") return [];
    if (action === "task_drafts") return [];
    if (action === "preference") return null;
    if (action === "sync/status") return { protocol: 1 };
    if (action === "sync/bootstrap" || action === "sync/pull") {
      return { items: [], removed: [], more: false, total: 0 };
    }
    if (action === "commit") {
      for (const row of args.rows as Row[]) {
        diskRows.set(row.key, clone(row));
      }
      return null;
    }
    if (action === "record_get") {
      recordGetCalls.push(args.key);
      return diskRows.has(args.key) ? clone(diskRows.get(args.key)!) : null;
    }
    if (action === "media_cache_stats") return { count: 0, totalBytes: 0, diskBytes: 0 };
    if (action === "update_windows") return [];
    return null;
  });

  const view = mount(Workspace, { attachTo: document.body });
  try {
    const host = view.vm as unknown as Host & {
      hydrateRow(key: string): Promise<Row | null>;
      sync(trigger?: string): Promise<void>;
    };
    await host.open({ profile: "p-perf" });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(200);

    // 仅过期项 /api/doc-templates 被重新拉取；载荷未变化时不写 domain_cache_put 也不发 wao-data-changed
    expect(fetchUrls).toEqual(["/api/doc-templates"]);
    expect(putCacheCalls).toHaveLength(0);
    expect(dataChangedEvents).toHaveLength(0);

    // 提交洁净文档后内存行自动瘦身，且磁盘保留完整正文
    const docRow: Row = {
      key: "doc-lru-0",
      deadline: 0,
      files: [],
      value: {
        id: "d-0",
        kind: "doc",
        title: "文档 0",
        body: "完整正文 0",
        parent: "kb-1",
        folder: "f1",
        shared: false,
        version: "1:false:f1",
        rich: { version: 1, document: { type: "doc", content: [] }, markdown: "完整正文 0" },
      },
      base: {
        id: "d-0",
        kind: "doc",
        title: "文档 0",
        body: "完整正文 0",
        parent: "kb-1",
        folder: "f1",
        shared: false,
        version: "1:false:f1",
      },
      web: { id: "d-0", rev: 1, content: { version: 1, document: null, markdown: "完整正文 0" } },
    };
    await host.persist([docRow]);
    const inMemory = host.rows.find((r) => r.key === "doc-lru-0")!;
    expect(inMemory.bodyDeferred).toBe(true);
    expect(inMemory.value.body).toBe("");
    expect(diskRows.get("doc-lru-0")?.value.body).toBe("完整正文 0");

    // hydrateRow LRU 上限 8：读取 0..8 共 9 条后淘汰最早的 0，再次读 0 会重新触发 record_get
    for (let i = 1; i <= 8; i++) {
      diskRows.set(`doc-lru-${i}`, { ...clone(docRow), key: `doc-lru-${i}`, value: { ...docRow.value, id: `d-${i}` } });
    }
    for (let i = 0; i <= 8; i++) {
      const hydrated = await host.hydrateRow(`doc-lru-${i}`);
      expect(hydrated?.value.body).toBe("完整正文 0");
    }
    expect(recordGetCalls).toHaveLength(9);
    // 命中 LRU 尾部 doc-lru-8 不重复查 IPC
    await host.hydrateRow("doc-lru-8");
    expect(recordGetCalls).toHaveLength(9);
    // 已被淘汰的 doc-lru-0 会再次查 IPC
    await host.hydrateRow("doc-lru-0");
    expect(recordGetCalls).toHaveLength(10);

    // 重新提交 doc-lru-0 后使对应 LRU 缓存失效
    await host.persist([{ ...clone(docRow), value: { ...docRow.value, body: "更新后正文" } }]);
    const updated = await host.hydrateRow("doc-lru-0");
    expect(updated?.value.body).toBe("更新后正文");
    expect(recordGetCalls).toHaveLength(11);
  } finally {
    window.removeEventListener("wao-data-changed", onDataChanged);
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    view.unmount();
  }
});
