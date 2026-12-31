// @vitest-environment jsdom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import axios from "../../../wao-web/node_modules/axios/index.js";
import { createLocalStore, type LocalStoreBridge, type OutboxItem } from "./localStore";
import { clone, dehydrateCleanRow, EMPTY_DRAWIO_SCENE, type Row } from "./sync";
import { installTransport, type Host } from "./transport";

const native = vi.hoisted(() => vi.fn(() => true));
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

import Workspace from "./Workspace.vue";

function makeGuardHost(): Host {
  const rows: Row[] = [];
  const prefs = new Map<string, string>();
  const domainStore = createLocalStore();
  domainStore.hydrate({}, []);
  return {
    account: {
      accountId: "acc-guard",
      member: { id: "m1", name: "守卫测试", initial: "守", color: "#4358d6", role: "owner" },
      identities: [],
      createdAt: "2026-12-31T00:00:00Z",
    },
    online: true,
    offline: false,
    localFirst: true,
    canConnect: true,
    rows,
    domainStore,
    open: vi.fn(),
    lock: vi.fn(),
    sync: vi.fn(async () => {}),
    preference: vi.fn(async (k: string, v?: string) => {
      if (v !== undefined) {
        prefs.set(k, v);
        return v;
      }
      return prefs.get(k) ?? null;
    }),
    persist: vi.fn(async (batch: Row[]) => {
      for (const item of batch) {
        const idx = rows.findIndex((r) => r.key === item.key);
        if (idx >= 0) rows[idx] = item;
        else rows.push(item);
      }
    }),
  };
}

afterEach(() => {
  native.mockReturnValue(true);
  vi.clearAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

describe("wao-client 永久性能防回归门禁", () => {
  it("guard: catalog/preview/drawings 剥离重正文，单文档与搜索无损按需水合且不膨胀 host.rows", async () => {
    const host = makeGuardHost();
    const fullDoc: Row = {
      key: "doc-guard-1",
      deadline: 0,
      files: [],
      value: {
        id: "doc-1",
        kind: "doc",
        title: "性能红线文档",
        body: "完整正文不可丢失",
        parent: "kb-1",
        folder: "f1",
        shared: false,
        version: "1:false:f1",
        rich: { version: 1, document: { type: "doc", content: [] }, markdown: "完整正文不可丢失" },
      },
      base: {
        id: "doc-1",
        kind: "doc",
        title: "性能红线文档",
        body: "完整正文不可丢失",
        parent: "kb-1",
        folder: "f1",
        shared: false,
        version: "1:false:f1",
      },
      web: { id: "doc-1", rev: 1, content: { version: 1, document: null, markdown: "完整正文不可丢失" } },
    };
    const fullDrawing: Row = {
      key: "drw-guard-1",
      deadline: 0,
      files: [],
      value: {
        id: "drw-1",
        kind: "drawing",
        title: "性能红线画板",
        body: EMPTY_DRAWIO_SCENE,
        engine: "drawio",
        shared: false,
        version: "1:false:",
      },
      web: { id: "drw-1", engine: "drawio", revision: 1, sceneJson: EMPTY_DRAWIO_SCENE },
    };

    const slimDoc = dehydrateCleanRow(fullDoc);
    const slimDrawing = dehydrateCleanRow(fullDrawing);
    expect(slimDoc.bodyDeferred).toBe(true);
    expect(slimDrawing.bodyDeferred).toBe(true);

    host.rows.push(slimDoc, slimDrawing);
    host.hydrateRow = vi.fn(async (key: string) =>
      key === "doc-guard-1" ? clone(fullDoc) : key === "drw-guard-1" ? clone(fullDrawing) : null,
    );
    host.readSearchDocs = vi.fn(async () => [
      {
        id: "doc-1",
        title: "性能红线文档",
        content: { version: 1, document: null, markdown: "完整正文不可丢失" },
        bodyLoaded: true,
        detailLoaded: false,
      },
    ]);

    const http = axios.create();
    const network = vi.fn(async () => {
      throw new Error("should stay local");
    });
    installTransport(http, host, network as any);

    const catalog = await http.get("/api/docs/catalog");
    expect(catalog.data.data[0].bodyLoaded).toBe(false);
    expect(catalog.data.data[0].content).toBeUndefined();

    const drawings = await http.get("/api/drawings");
    expect(drawings.data.data[0].sceneJson).toBeUndefined();

    const detail = await http.get("/api/docs/doc-1");
    expect(detail.data.data.bodyLoaded).toBe(true);
    expect(detail.data.data.content.markdown).toBe("完整正文不可丢失");
    expect(host.rows.find((r) => r.key === "doc-guard-1")?.bodyDeferred).toBe(true);

    const search = await http.get("/api/docs");
    expect(search.data.data[0].content.markdown).toBe("完整正文不可丢失");
    expect(network).not.toHaveBeenCalled();
  });

  it("guard: transport 在线 GET 单飞去重并克隆返回体，bypass header 与 AbortSignal 正确绕过", async () => {
    const host = makeGuardHost();
    let calls = 0;
    const network = vi.fn(async (config: any) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return {
        data: { code: 0, message: "success", data: { seq: calls } },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    });
    const http = axios.create();
    installTransport(http, host, network as any);

    const [a, b] = await Promise.all([
      http.get("/api/conversations"),
      http.get("/api/conversations"),
    ]);
    expect(calls).toBe(1);
    a.data.data.seq = 999;
    expect(b.data.data.seq).toBe(1);

    const controller = new AbortController();
    await Promise.all([
      http.get("/api/conversations", { headers: { "X-WAO-Bypass-Local-Cache": "1" } }),
      http.get("/api/conversations", { signal: controller.signal }),
    ]);
    expect(calls).toBe(3);
  });

  it("guard: localStore getUpdatedAt 与 setManyIfChanged 跳过未变更载荷 IPC 写入", async () => {
    const cache: Record<string, { payload: unknown; updatedAt: number }> = {};
    const outbox: OutboxItem[] = [];
    const bridge: LocalStoreBridge = {
      putCache: vi.fn(async (entries) => {
        for (const e of entries) cache[e.key] = { payload: e.payload, updatedAt: e.updatedAt };
      }),
      deleteCache: vi.fn(async () => {}),
      enqueueOutbox: vi.fn(async () => {}),
      removeOutbox: vi.fn(async () => {}),
      failOutbox: vi.fn(async () => {}),
    };
    const store = createLocalStore(bridge);
    store.hydrate({ members: { payload: [{ id: "m1" }], updatedAt: 42 } }, outbox);

    expect(store.getUpdatedAt("members")).toBe(42);
    expect(await store.setManyIfChanged([{ key: "members", payload: [{ id: "m1" }], updatedAt: 99 }])).toBe(0);
    expect(bridge.putCache).not.toHaveBeenCalled();
    expect(store.getUpdatedAt("members")).toBe(99);
    expect(await store.setManyIfChanged([{ key: "members", payload: [{ id: "m2" }], updatedAt: 100 }])).toBe(1);
    expect(bridge.putCache).toHaveBeenCalledTimes(1);
  });

  it("guard: Workspace readSearchDocs 缓存与并发单飞、提交失效、非设置态跳过 media_cache_stats 扫盘及 focus 权限节流同时保留 Dock 零未读同步", async () => {
    let searchSnapshotCalls = 0;
    let mediaStatsCalls = 0;
    let permCalls = 0;
    let trayCalls = 0;

    let resolveSearch!: (val: unknown) => void;
    remote.mockImplementation(async (cmd: string, payload?: { action?: string; args?: any }) => {
      const action = payload?.action;
      if (action === "open") return { profile: "p-guard", account: "a1", member: "m1", online: true };
      if (cmd === "workspace_snapshot") return new TextEncoder().encode("[]").buffer;
      if (action === "domain_cache_all") return {};
      if (action === "outbox_list") return [];
      if (action === "task_drafts") return [];
      if (action === "preference") return null;
      if (action === "sync/status") return { protocol: 1 };
      if (action === "sync/bootstrap" || action === "sync/pull") {
        return { items: [], removed: [], more: false, total: 0 };
      }
      if (action === "commit") return null;
      if (action === "search_docs_snapshot") {
        searchSnapshotCalls += 1;
        return new Promise((resolve) => {
          resolveSearch = resolve;
        });
      }
      if (action === "media_cache_stats") {
        mediaStatsCalls += 1;
        return { count: 0, totalBytes: 0, diskBytes: 0 };
      }
      if (cmd === "screenshot_permissions") {
        permCalls += 1;
        return { screenRecording: true, accessibility: true };
      }
      if (action === "tray") {
        trayCalls += 1;
        return null;
      }
      if (action === "update_windows") return [];
      return null;
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ code: 0, data: [] }), { status: 200 }),
    ) as typeof fetch;

    const view = mount(Workspace, { attachTo: document.body });
    try {
      const host = view.vm as unknown as Host & {
        readSearchDocs(): Promise<Record<string, unknown>[] | null>;
        sync(trigger?: string): Promise<void>;
      };
      await host.open({ profile: "p-guard" });
      await flushPromises();

      // 1. Concurrent readSearchDocs calls coalesce into 1 IPC; repeat hits memory cache.
      const p1 = host.readSearchDocs();
      const p2 = host.readSearchDocs();
      expect(searchSnapshotCalls).toBe(1);
      resolveSearch([{ id: "doc-1", title: "缓存文档", content: { version: 1, document: null, markdown: "ok" } }]);
      const [s1, s2] = await Promise.all([p1, p2]);
      expect(s1).toHaveLength(1);
      expect(s2).toHaveLength(1);
      const s3 = await host.readSearchDocs();
      expect(s3).toHaveLength(1);
      expect(searchSnapshotCalls).toBe(1);

      // Committing a doc invalidates searchDocsCache.
      await host.persist([
        {
          key: "doc-inv",
          deadline: 0,
          files: [],
          value: { id: "doc-2", kind: "doc", title: "新文档", body: "x", shared: false },
        },
      ]);
      const p4 = host.readSearchDocs();
      expect(searchSnapshotCalls).toBe(2);
      resolveSearch([{ id: "doc-1" }, { id: "doc-2" }]);
      expect(await p4).toHaveLength(2);

      // 2. Non-settings sync() must NOT trigger media_cache_stats disk scan.
      const mediaBeforeSync = mediaStatsCalls;
      await host.sync("idle");
      await flushPromises();
      expect(mediaStatsCalls).toBe(mediaBeforeSync);

      // 3. Focus within 30s cooldown skips repeat screenshot_permissions probe,
      //    while still re-emitting tray update to preserve Dock zero-unread sync.
      const permsBeforeFocus = permCalls;
      const trayBeforeFocus = trayCalls;
      window.dispatchEvent(new Event("focus"));
      await flushPromises();
      expect(permCalls).toBe(permsBeforeFocus);
      expect(trayCalls).toBe(trayBeforeFocus + 1);
    } finally {
      globalThis.fetch = originalFetch;
      view.unmount();
    }
  });
});
