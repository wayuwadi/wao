// @vitest-environment jsdom
import { flushPromises, mount } from "@vue/test-utils";
import { it, expect, vi, afterEach } from "vitest";
import Workspace from "./Workspace.vue";
import { clone, type Row } from "./sync";
import { readLocal, writeLocal, type Host } from "./transport";
const native = vi.hoisted(() => vi.fn(() => false));
const remote = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: remote,
  isTauri: native,
}));
afterEach(() => {
  native.mockReturnValue(false);
  vi.clearAllMocks();
  localStorage.clear();
});
it("网页小记、知识库、待办和草图经同一接口离线提交，锁定并重新打开后可读", async () => {
  const data = new Map<string, Row>();
  let fail = false;
  remote.mockImplementation(async (_cmd: string, { action, args }) => {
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
  await writeLocal(host, "post", "/api/docs", {
    kbId: kb!.id,
    folderId: kb!.folders[0].id,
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

it.each(["success", "failed", "paused"])(
  "Mac 启动自动登录只尝试一次，退出后不自动重入：%s",
  async (mode) => {
    const email = "example@example.invalid";
    const calls: object[] = [];
    remote.mockImplementation(async (_cmd: string, { action, args }) => {
      if (action === "login_hint") return { email, auto: mode !== "paused" };
      if (action === "open") {
        calls.push(args);
        if (mode === "failed") throw Error("网络异常");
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
    expect(await host.resumeLogin!()).toBeUndefined();
    expect(calls).toEqual(mode === "paused" ? [] : [{ email, saved: true, automatic: true }]);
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
  const tray: number[] = [];
  remote.mockImplementation(async (cmd, { action, args }) => {
    if (action === "open") return { profile: "local", online: false };
    if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
    if (action === "tray") {
      tray.push(args.unread);
      if (args.unread === 2) await new Promise<void>(resolve => { finish = resolve; });
    }
  });
  const view = mount(Workspace);
  const host = view.vm as unknown as Host & { setCommunicationUnread(n: number): void };
  await host.open({ profile: "local" });
  native.mockReturnValue(true);
  host.setCommunicationUnread(2);
  await flushPromises();
  host.setCommunicationUnread(0);
  await flushPromises();
  expect(tray).toEqual([2]);
  finish();
  await flushPromises();
  expect(tray).toEqual([2, 0]);
  view.unmount();
});
