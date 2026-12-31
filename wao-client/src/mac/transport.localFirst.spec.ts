// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import axios from "../../../wao-web/node_modules/axios/index.js";
import { createLocalStore } from "./localStore";
import { references } from "./attachments";
import {
  acknowledge,
  cascadeAliasesInRows,
  clone,
  create,
  dehydrateCleanRow,
  EMPTY_DRAWIO_SCENE,
  outgoing,
  reconcile,
  taskEnvelope,
  taskSaved,
  type Row,
} from "./sync";
import {
  applyRemoteDocMove,
  installTransport,
  localPreview,
  readLocal,
  upsertRemoteDocRow,
  type Host,
} from "./transport";

function makeHost(localFirst = true) {
  const rows: Row[] = [];
  const prefs = new Map<string, string>();
  const domainStore = createLocalStore();
  domainStore.hydrate(
    {
      "kb-groups": { payload: [{ id: "g1", name: "常用" }], updatedAt: 1 },
      "vault:groups": { payload: [{ id: "vg1", group: "常用", items: [], isDefault: true }], updatedAt: 1 },
      "calendar:agenda": {
        payload: {
          items: [
            {
              id: "ag1",
              revision: 1,
              occurrence: "2026-12-18",
              part: 0,
              entry: {
                title: "本地日程",
                start: "2026-12-18T10:00",
                end: "2026-12-18T11:00",
                allDay: false,
                location: "",
                notes: "",
                repeat: "NONE",
                until: null,
                remind: null,
              },
            },
          ],
          ranges: [{ from: "2026-12-01", to: "2026-12-31" }],
        },
        updatedAt: 1,
      },
      "files:list": { payload: [{ id: "f1", name: "设计.pdf", projectId: "p1" }], updatedAt: 1 },
    },
    [],
  );

  const kb = create("kb");
  kb.value.id = "kb1";
  kb.value.title = "工程知识库";
  kb.value.folder = "fld1";
  kb.base = clone(kb.value);
  kb.dirty = false;
  kb.web = { id: "kb1", name: "工程知识库", folders: [{ id: "fld1", name: "默认", docs: ["doc1"] }] };
  const doc = create("doc", kb);
  doc.value.id = "doc1";
  doc.value.title = "架构文档";
  doc.value.body = "正文";
  doc.value.version = "2:false:fld1";
  doc.base = clone(doc.value);
  doc.dirty = false;
  doc.web = { id: "doc1", title: "架构文档", kbId: "kb1", folderId: "fld1", rev: 2, pageType: "document" };
  rows.push(kb, doc);

  const syncSpy = vi.fn(async () => {});
  const ensureConnectedSpy = vi.fn(async () => {
    host.online = true;
    return true;
  });
  const evictMediaSpy = vi.fn(async () => {});

  const host: Host = {
    account: {
      accountId: "acc1",
      member: { id: "m1", name: "娃哥", initial: "娃", color: "#4358d6", role: "admin" },
      identities: [],
      createdAt: "2026-01-01",
    },
    online: true,
    offline: false,
    localFirst,
    canConnect: true,
    rows,
    domainStore,
    sync: syncSpy,
    ensureConnected: ensureConnectedSpy,
    evictMedia: evictMediaSpy,
    open: vi.fn(),
    lock: vi.fn(),
    async preference(key: string, value?: string) {
      if (value !== undefined) prefs.set(key, value);
      return prefs.get(key) ?? null;
    },
    async persist(batch: Row[]) {
      const byKey = new Map(batch.map((r) => [r.key, r]));
      const next = [
        ...batch.filter((r) => !r.purge && r.deadline >= 0),
        ...rows.filter((r) => !byKey.has(r.key)),
      ];
      rows.splice(0, rows.length, ...next);
    },
  };

  return { host, syncSpy, ensureConnectedSpy, evictMediaSpy, prefs };
}

describe("transport localFirst", () => {
  it("在线状态下面向核心域和 7 大扩展域全走本地读写，零网络、零自动 sync，presence 本地短路", async () => {
    const { host, syncSpy } = makeHost(true);
    const network = vi.fn(async (cfg) => ({
      data: { code: 0, message: "success", data: { fromNetwork: cfg.url } },
      status: 200,
      statusText: "OK",
      headers: {},
      config: cfg,
    }));
    const http = axios.create();
    installTransport(http, host, network);

    // 1. 知识库与文档正文秒读本地
    const docsRes = await http.get("/api/docs/catalog");
    expect(docsRes.data.data).toHaveLength(1);
    const docRes = await http.get("/api/docs/doc1");
    expect(docRes.data.data.bodyLoaded).toBe(true);
    expect(docRes.data.data.content.markdown).toBe("正文");

    // 2. 协同在场本地 0ms 短路
    const presence = await http.post("/api/docs/doc1/presence", { line: 1, editing: true, rev: 2 });
    expect(presence.data.data).toEqual({ peers: [], rev: 2, doc: null });

    // 3. 日程通过 Axios config.params 查询本地缓存，零网络
    const agendaRes = await http.get("/api/calendar/agenda", {
      params: { from: "2026-12-01", to: "2026-12-31" },
    });
    expect(agendaRes.data.data).toHaveLength(1);
    expect(agendaRes.data.data[0].entry.title).toBe("本地日程");

    // 4. 资料库按 projectId 查询
    const filesRes = await http.get("/api/files", { params: { projectId: "p1" } });
    expect(filesRes.data.data).toHaveLength(1);

    // 5. 偏好设置写本地并入队，不触发网络或 sync
    await http.put("/api/preferences/todo-display-v1", { value: "quadrant" });
    expect((await http.get("/api/preferences/todo-display-v1")).data.data.value).toBe("quadrant");

    // 6. 知识库新建分组 + 新建表格文档 + 添加标签 + 归档全本地完成
    const folderRes = await http.post("/api/kbs/kb1/folders", { name: "表格" });
    const folderId = folderRes.data.data.id;
    const sheetDoc = await http.post("/api/docs", {
      kbId: "kb1",
      folderId,
      pageType: "spreadsheet",
      title: "排期表",
      content: { version: 1, document: { type: "spreadsheet" }, markdown: "{}" },
    });
    expect(sheetDoc.data.data.pageType).toBe("spreadsheet");
    await http.patch(`/api/docs/${sheetDoc.data.data.id}`, { tags: ["Q4"] });
    await http.post("/api/docs/doc1/archive");
    expect((await http.get("/api/docs/catalog")).data.data.map((d: { id: string }) => d.id)).toEqual([
      sheetDoc.data.data.id,
    ]);

    // 7. 密码本离线写 + 本地 reveal
    const vItem = await http.post("/api/vault/items", {
      groupId: "vg1",
      name: "阿里云",
      user: "dev",
      secret: "pass123",
    });
    const rev = await http.post(`/api/vault/items/${vItem.data.data.id}/reveal`);
    expect(rev.data.data).toEqual({ secret: "pass123" });

    expect(network).not.toHaveBeenCalled();
    expect(syncSpy).not.toHaveBeenCalled();
    expect(host.domainStore!.outboxCount()).toBeGreaterThan(0);
  });

  it("缓存未命中或聊天/AI 等实时接口按需静默连网，并回写缓存", async () => {
    const { host, ensureConnectedSpy } = makeHost(true);
    host.online = false; // 启动时本地秒开未建立在线 client
    const network = vi.fn(async (cfg) => {
      if (cfg.url === "/api/doc-templates") {
        return {
          data: { code: 0, message: "success", data: [{ id: "tpl1", name: "周报模板" }] },
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
        };
      }
      return {
        data: { code: 0, message: "success", data: [{ id: "room1" }] },
        status: 200,
        statusText: "OK",
        headers: {},
        config: cfg,
      };
    });
    const http = axios.create();
    installTransport(http, host, network);

    // 首次未缓存的模板列表按需连网拉取一次并缓存，第二次零网络秒读
    const t1 = await http.get("/api/doc-templates");
    expect(t1.data.data).toEqual([{ id: "tpl1", name: "周报模板" }]);
    const t2 = await http.get("/api/doc-templates");
    expect(t2.data.data).toEqual([{ id: "tpl1", name: "周报模板" }]);
    expect(ensureConnectedSpy).toHaveBeenCalledTimes(1);
    expect(network).toHaveBeenCalledTimes(1);

    // 聊天接口始终走远端
    const chatRes = await http.get("/api/conversations");
    expect(chatRes.data.data).toEqual([{ id: "room1" }]);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("关闭 localFirst 开关时退回原有在线优先与写后 sync 行为", async () => {
    const { host, syncSpy } = makeHost(false);
    const network = vi.fn(async (cfg) => ({
      data: { code: 0, message: "success", data: { id: "doc1", title: "线上" } },
      status: 200,
      statusText: "OK",
      headers: {},
      config: cfg,
    }));
    const http = axios.create();
    installTransport(http, host, network);

    await http.get("/api/docs/doc1");
    await http.patch("/api/docs/doc1", { title: "修改" });
    expect(network).toHaveBeenCalledTimes(2);
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it("服务端返回 404 时不把 /api/calendar/agenda 误吞成空数组，且多来源外部日程接口按区间缓存与透传", async () => {
    const { host } = makeHost(true);
    // 清空 agenda 缓存模拟首次访问未部署该接口的线上服务端
    host.domainStore!.reset();
    const network = vi.fn(async (cfg) => {
      if (cfg.url === "/api/calendar/agenda") {
        throw Object.assign(new Error("Not Found"), { status: 404, response: { status: 404 } });
      }
      if (cfg.url === "/api/calendar/agenda/feeds" && cfg.method === "get") {
        const from = (cfg.params as { from?: string })?.from;
        return {
          data: {
            code: 0,
            message: "success",
            data: [{ id: "f1", name: `来源-${from}`, events: [] }],
          },
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
        };
      }
      if (
        (cfg.url === "/api/calendar/agenda/feeds" && cfg.method === "post") ||
        (cfg.url === "/api/calendar/agenda/feeds/f1/snapshot" && cfg.method === "put")
      ) {
        return {
          data: { code: 0, message: "success", data: { id: "f1", revision: "r2", events: [] } },
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
        };
      }
      throw new Error("unexpected " + cfg.url);
    });
    const http = axios.create();
    installTransport(http, host, network);

    // 1. 真正的 404 必须透出，不可被 offlineFallback 掩盖为 200 []
    await expect(
      http.get("/api/calendar/agenda", { params: { from: "2026-12-01", to: "2026-12-31" } }),
    ).rejects.toMatchObject({ status: 404 });

    // 2. 多来源列表按 from/to 独立缓存
    const dec = await http.get("/api/calendar/agenda/feeds", {
      params: { from: "2026-12-01", to: "2026-12-31" },
    });
    const jan = await http.get("/api/calendar/agenda/feeds", {
      params: { from: "2027-01-01", to: "2027-01-31" },
    });
    expect(dec.data.data[0].name).toBe("来源-2026-12-01");
    expect(jan.data.data[0].name).toBe("来源-2027-01-01");

    // 离线时命中对应区间缓存，未缓存区间抛出 OFFLINE_UNCACHED
    host.offline = true;
    const decCached = await http.get("/api/calendar/agenda/feeds", {
      params: { from: "2026-12-01", to: "2026-12-31" },
    });
    expect(decCached.data.data[0].name).toBe("来源-2026-12-01");
    await expect(
      http.get("/api/calendar/agenda/feeds", { params: { from: "2027-02-01", to: "2027-02-28" } }),
    ).rejects.toMatchObject({ code: "OFFLINE_UNCACHED" });

    // 3. POST /feeds 与 PUT /feeds/{id}/snapshot 在线透传并失效旧缓存
    host.offline = false;
    const created = await http.post("/api/calendar/agenda/feeds", { name: "飞书" });
    expect(created.data.data.id).toBe("f1");
    const snap = await http.put("/api/calendar/agenda/feeds/f1/snapshot", { events: [] });
    expect(snap.data.data.revision).toBe("r2");
    expect(
      host.domainStore!.readRoute("/api/calendar/agenda/feeds", "from=2026-12-01&to=2026-12-31"),
    ).toBeUndefined();
  });

  it("localFirst 下新建带 sourceConversation 的小记必须进入 outbox 且保留来源会话", async () => {
    const { host, syncSpy } = makeHost(true);
    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network);

    const payload = {
      title: "聊天讨论记录",
      blocks: [{ p: "来自聊天" }],
      content: { version: 1, document: null, markdown: "来自聊天" },
      sourceConversation: { roomId: "r1", seqs: [10] },
    };
    const res = await http.put("/api/docs/notes/n-from-chat", payload);
    expect(res.data.data.id).toBe("n-from-chat");
    expect(network).not.toHaveBeenCalled();
    expect(syncSpy).not.toHaveBeenCalled();

    const row = host.rows.find((r) => r.value.id === "n-from-chat");
    expect(row?.dirty).toBe(false);
    const outboxItem = host.domainStore!
      .getOutbox()
      .find((item) => item.domain === "notes" && item.path === "/api/docs/notes/n-from-chat");
    expect(outboxItem).toBeDefined();
    expect((outboxItem?.body as { sourceConversation?: unknown })?.sourceConversation).toEqual({
      roomId: "r1",
      seqs: [10],
    });
  });

  it("localFirst 新建表格带合法空表基线，回放后保留别名前后编辑均不误报请先联网下载", async () => {
    const { host } = makeHost(true);
    const network = vi.fn(async (cfg) => {
      throw new Error("unexpected network " + cfg.url);
    });
    const http = axios.create();
    installTransport(http, host, network);

    // 1. 新建空白表格：默认标题为「未命名表格」且初始化合法 20x8 空表结构，不会因 document=null 被后端拒收
    const created = await http.post("/api/docs", {
      kbId: "kb1",
      folderId: "fld1",
      title: "",
      pageType: "spreadsheet",
    });
    const localId = created.data.data.id as string;
    expect(localId.startsWith("local-")).toBe(true);
    expect(created.data.data.title).toBe("未命名表格");
    expect(created.data.data.content?.document?.type).toBe("doc");

    // 2. 紧接着修改标题（即使前端未修改单元格，传入无 document 的占位也不破坏合法表格结构）
    const renamed = await http.patch(`/api/docs/${localId}`, {
      title: "测试表格",
      content: { version: 1, document: null, markdown: "" },
      expectedRev: 1,
    });
    expect(renamed.data.data.title).toBe("测试表格");
    expect(renamed.data.data.content?.document?.type).toBe("doc");

    // 3. 模拟后台自动同步回放完所有 outbox（outbox 清空），replay 仍返回 aliases 与 createdPayloads
    const summary = await host.domainStore!.replay(async (req) => {
      if (req.method === "post" && req.url === "/api/docs") {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: "doc_sheet_real",
              kbId: "kb1",
              folderId: "fld1",
              title: "未命名表格",
              pageType: "spreadsheet",
              rev: 1,
              content: created.data.data.content,
              bodyLoaded: true,
              detailLoaded: true,
            },
          },
        };
      }
      if (req.method === "patch" && req.url === "/api/docs/doc_sheet_real") {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: "doc_sheet_real",
              kbId: "kb1",
              folderId: "fld1",
              title: "测试表格",
              pageType: "spreadsheet",
              rev: 2,
              content: renamed.data.data.content,
              bodyLoaded: true,
              detailLoaded: true,
            },
          },
        };
      }
      return { status: 404, data: { message: "not found" } };
    });

    expect(summary.synced).toBe(2);
    expect(summary.aliases[localId]).toBe("doc_sheet_real");
    expect(host.domainStore!.resolveAlias(localId)).toBe("doc_sheet_real");

    // 4. 原地替换为真实远端 ID 行后，即使页面尚未切换 URL 仍用旧 localId 发起 PATCH，也通过别名解析成功，不误报「请先联网下载此内容」
    await upsertRemoteDocRow(
      host,
      summary.createdPayloads![localId]!.data as Record<string, unknown>,
      localId,
    );
    expect(host.rows.some((r) => r.value.id === "doc_sheet_real")).toBe(true);
    expect(host.rows.some((r) => r.value.id === localId)).toBe(false);

    const racePatch = await http.patch(`/api/docs/${localId}`, {
      title: "测试表格-二次编辑",
      expectedRev: 1,
    });
    expect(racePatch.data.data.id).toBe(localId);
    expect(racePatch.data.data.title).toBe("测试表格-二次编辑");

    const realPatch = await http.patch("/api/docs/doc_sheet_real", {
      title: "测试表格-正式ID编辑",
      expectedRev: 2,
    });
    expect(realPatch.data.data.id).toBe("doc_sheet_real");
    expect(realPatch.data.data.title).toBe("测试表格-正式ID编辑");
    expect(network).not.toHaveBeenCalled();
  });

  it("localFirst 在线新建画板与编辑未缓存远端文档时透传并写入本地基线，仅离线未缓存才提示联网下载", async () => {
    const { host } = makeHost(true);
    const network = vi.fn(async (cfg) => {
      if (cfg.method === "post" && cfg.url === "/api/docs") {
        return {
          data: {
            code: 0,
            message: "success",
            data: {
              id: "doc_draw_1",
              kbId: "kb1",
              folderId: "fld1",
              title: "未命名画板",
              pageType: "drawing",
              drawingId: "drw_1",
              rev: 1,
              bodyLoaded: true,
              detailLoaded: true,
            },
          },
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
        };
      }
      if (cfg.method === "patch" && cfg.url === "/api/docs/remote_sheet_9") {
        return {
          data: {
            code: 0,
            message: "success",
            data: {
              id: "remote_sheet_9",
              kbId: "kb1",
              folderId: "fld1",
              title: "远端表格",
              pageType: "spreadsheet",
              rev: 3,
              bodyLoaded: true,
              detailLoaded: true,
            },
          },
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
        };
      }
      throw new Error("unexpected " + cfg.url);
    });
    const http = axios.create();
    installTransport(http, host, network);

    // 1. 新建知识库画板：在线透传创建 drawingId，并回写本地 rows
    const drawRes = await http.post("/api/docs", {
      kbId: "kb1",
      folderId: "fld1",
      title: "",
      pageType: "drawing",
    });
    expect(drawRes.data.data.drawingId).toBe("drw_1");
    expect(host.rows.some((r) => r.value.id === "doc_draw_1")).toBe(true);

    // 2. 在线编辑尚未拉入 host.rows 的远端表格：透传保存并写入本地基线，不误报「请先联网下载此内容」
    const remotePatch = await http.patch("/api/docs/remote_sheet_9", { title: "远端表格" });
    expect(remotePatch.data.data.id).toBe("remote_sheet_9");
    expect(host.rows.some((r) => r.value.id === "remote_sheet_9")).toBe(true);

    // 3. 真正离线时编辑未缓存文档才报「请先联网下载此内容」
    host.offline = true;
    await expect(http.patch("/api/docs/never_cached_doc", { title: "离线" })).rejects.toThrow(
      "请先联网下载此内容",
    );
  });

  it("localFirst 下聊天图片物化接口直连远端且已存待办与小记中的图片路径会被离线缓存引用扫描", async () => {
    const { host } = makeHost(true);
    const network = vi.fn(async (cfg) => ({
      data: {
        code: 0,
        message: "success",
        data: [
          {
            seq: 12,
            idx: 0,
            id: "imgabc123",
            url: "/api/images/imgabc123/raw",
            previewUrl: "/api/images/imgabc123/preview",
            name: "image.png",
          },
        ],
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config: cfg,
    }));
    const http = axios.create();
    installTransport(http, host, network);

    const res = await http.post("/api/conversations/room1/images/materialize", {
      target: "todo",
      attachments: [{ seq: 12, idx: 0 }],
    });
    expect(network).toHaveBeenCalledTimes(1);
    expect(res.data.data[0].url).toBe("/api/images/imgabc123/raw");
    expect(host.domainStore!.getOutbox()).toHaveLength(0);

    const { references } = await import("./attachments");
    const taskRow = {
      key: "k-task",
      files: [],
      dirty: false,
      deleted: false,
      deadline: 0,
      value: {
        id: "t1",
        kind: "task" as const,
        title: "检查界面",
        body: "娃哥 · 2026-12-20\n\n![image.png](/api/images/imgabc123/raw)",
        shared: false,
        parent: null,
        folder: null,
        rich: null,
        version: "1",
      },
    };
    const noteRow = {
      ...taskRow,
      key: "k-note",
      value: {
        ...taskRow.value,
        id: "n1",
        kind: "note" as const,
        rich: { version: 1, document: null, markdown: "![image.png](/api/images/imgabc123/raw)" },
      },
    };
    expect(references(taskRow)).toEqual(["/api/images/imgabc123/raw"]);
    expect(references(noteRow)).toEqual(["/api/images/imgabc123/raw"]);
  });

  it("localFirst 下 /api/orca/nodes、/api/orca/bots 与 /api/orca/dispatches 直连远端不走本地读写", async () => {
    const { host } = makeHost(true);
    const network = vi.fn(async (cfg) => ({
      data: {
        code: 0,
        message: "success",
        data:
          cfg.url === "/api/orca/nodes"
            ? { nodes: [] }
            : cfg.url === "/api/orca/bots"
              ? [{ botId: "bot_wao", botName: "WAO负责人", nodeId: "mac_1", onlineState: "online" }]
              : { dispatch: { id: "d1" }, conversions: [] },
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config: cfg,
    }));
    const http = axios.create();
    installTransport(http, host, network);

    const nodes = await http.get("/api/orca/nodes");
    expect(nodes.data.data).toEqual({ nodes: [] });
    const bots = await http.get("/api/orca/bots");
    expect(bots.data.data).toEqual([
      { botId: "bot_wao", botName: "WAO负责人", nodeId: "mac_1", onlineState: "online" },
    ]);
    const dispatch = await http.post("/api/orca/dispatches", { roomId: "r1", seqs: [1] });
    expect(dispatch.data.data).toEqual({ dispatch: { id: "d1" }, conversions: [] });
    expect(network).toHaveBeenCalledTimes(3);
    expect(network).toHaveBeenNthCalledWith(1, expect.objectContaining({ url: "/api/orca/nodes", method: "get" }));
    expect(network).toHaveBeenNthCalledWith(2, expect.objectContaining({ url: "/api/orca/bots", method: "get" }));
    expect(network).toHaveBeenNthCalledWith(3, expect.objectContaining({ url: "/api/orca/dispatches", method: "post" }));
  });

  it("localFirst 下多选长文多图合并转小记、转任务及批量转存标识均完整保留包体与 seqs", async () => {
    const { host } = makeHost(true);
    const network = vi.fn(async (cfg) => ({
      data: { code: 0, message: "success", data: [] },
      status: 200,
      statusText: "OK",
      headers: {},
      config: cfg,
    }));
    const http = axios.create();
    installTransport(http, host, network);

    const longMarkdown = [
      "[10] 娃哥",
      "第一段长文".repeat(200),
      "![shot1.png](/api/images/img1/raw)",
      "[11] 娃弟",
      "第二段长文".repeat(200),
      "![shot2.png](/api/images/img2/raw)",
    ].join("\n\n");

    const noteRes = await http.put("/api/docs/notes/n-multi-chat", {
      title: "项目群 · 讨论记录",
      blocks: [{ p: longMarkdown }],
      content: { version: 1, document: null, markdown: longMarkdown },
      sourceConversation: { roomId: "r1", seqs: [10, 11, 12] },
    });
    expect(noteRes.data.data.id).toBe("n-multi-chat");
    const noteOutbox = host.domainStore!
      .getOutbox()
      .find((item) => item.domain === "notes" && item.path === "/api/docs/notes/n-multi-chat");
    expect((noteOutbox?.body as { sourceConversation?: unknown })?.sourceConversation).toEqual({
      roomId: "r1",
      seqs: [10, 11, 12],
    });
    expect((noteOutbox?.body as { content?: { markdown?: string } })?.content?.markdown).toBe(longMarkdown);

    const taskRes = await http.put("/api/tasks/t-multi-chat/operations/op-1", {
      accountId: host.account!.accountId,
      task: {
        id: "t-multi-chat",
        title: "第一段长文",
        desc: longMarkdown,
        owner: "wg",
        project: "",
        status: "待办",
        pr: "P2",
        due: "",
      },
    });
    expect(taskRes.data.data.id).toBe("t-multi-chat");
    const taskRow = host.rows.find((r) => r.value.id === "t-multi-chat");
    expect(taskRow?.value.body).toBe(longMarkdown);

    await http.post("/api/conversations/r1/conversions/batch", {
      seqs: [10, 11, 12],
      kind: "todo",
      targetId: "t-multi-chat",
    });
    expect(network).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/conversations/r1/conversions/batch",
        method: "post",
      }),
    );
  });

  it("localFirst 下带 sourceConversation 的聊天待办进入 outbox 保留来源会话，且另一方回源拉取共享待办正常落库", async () => {
    const { host } = makeHost(true);
    const network = vi.fn(async (cfg: { url?: string }) => {
      if (cfg.url === "/api/tasks/t-peer-chat") {
        return {
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
          data: {
            code: 0,
            message: "success",
            data: {
              id: "t-peer-chat",
              title: "群里对方转的待办",
              project: "",
              status: "待办",
              pr: "P2",
              owner: "wd",
              sharedMembers: ["wd", "wg"],
              editVersion: "v1",
              subs: [],
              desc: "讨论正文",
              due: "",
            },
          },
        };
      }
      throw new Error("unexpected network " + cfg.url);
    });
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 新建带 sourceConversation 的聊天待办必须入 outbox 并保留 sourceConversation
    await http.put("/api/tasks/t-chat-shared/operations/op-1", {
      accountId: host.account!.accountId,
      task: {
        id: "t-chat-shared",
        title: "群聊待办",
        desc: "正文",
        owner: "wg",
        project: "",
        status: "待办",
        pr: "P2",
        due: "",
        sourceConversation: { roomId: "grp1", seqs: [5, 6] },
      },
    });
    // 2. 尚未回放前紧接着编辑标题，不能丢失 sourceConversation
    await http.put("/api/tasks/t-chat-shared/operations/op-2", {
      accountId: host.account!.accountId,
      task: {
        id: "t-chat-shared",
        title: "群聊待办（已补充）",
        desc: "正文",
        owner: "wg",
        project: "",
        status: "待办",
        pr: "P2",
        due: "",
      },
    });
    const row = host.rows.find((r) => r.value.id === "t-chat-shared");
    expect(row?.dirty).toBe(false);
    const outbox = host.domainStore!
      .getOutbox()
      .find((item) => item.domain === "tasks" && item.path === "/api/tasks/t-chat-shared/operations/op-2");
    expect(outbox).toBeDefined();
    expect((outbox?.body as { task?: { sourceConversation?: unknown } })?.task?.sourceConversation).toEqual({
      roomId: "grp1",
      seqs: [5, 6],
    });

    // 3. 另一方点开共享待办触发单条回源，应自动落入本机 rows 且保留 owner 与 sharedMembers
    const fetched = await http.get("/api/tasks/t-peer-chat");
    expect(fetched.data.data.sharedMembers).toEqual(["wd", "wg"]);
    const cachedPeer = host.rows.find((r) => r.value.id === "t-peer-chat");
    expect(cachedPeer?.value.shared).toBe(true);
    expect(cachedPeer?.web?.owner).toBe("wd");
    expect(cachedPeer?.web?.sharedMembers).toEqual(["wd", "wg"]);
    const listed = await http.get("/api/tasks");
    expect((listed.data.data as Array<{ id: string; owner: string; sharedMembers?: string[] }>).find((t) => t.id === "t-peer-chat")).toMatchObject({
      id: "t-peer-chat",
      owner: "wd",
      sharedMembers: ["wd", "wg"],
    });
  });

  it("删除草图分组同步清理本地缓存与 cacheDrawingGroups，且不删除组内画板", async () => {
    const { host } = makeHost(true);
    const cacheDrawingGroups = vi.fn();
    host.cacheDrawingGroups = cacheDrawingGroups;
    host.domainStore!.hydrate(
      {
        "drawings:groups": {
          payload: {
            groups: [
              { id: "dg1", name: "Amer" },
              { id: "dg2", name: "ELC" },
            ],
            assignments: [
              { fileId: "dr1", groupId: "dg1" },
              { fileId: "dr2", groupId: "dg2" },
            ],
            order: ["g:dg1", "g:dg2", "f:dr1", "f:dr2"],
            revision: 3,
          },
          updatedAt: 1,
        },
      },
      [],
    );
    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    await http.delete("/api/drawings/groups/dg1");
    expect(network).not.toHaveBeenCalled();

    const groupsRes = await http.get("/api/drawings/groups");
    expect(groupsRes.data.data).toEqual({
      groups: [{ id: "dg2", name: "ELC" }],
      assignments: [{ fileId: "dr2", groupId: "dg2" }],
      order: ["g:dg2", "f:dr1", "f:dr2"],
      revision: 3,
    });
    expect(cacheDrawingGroups).toHaveBeenCalledWith({
      groups: [{ id: "dg2", name: "ELC" }],
      assignments: [{ fileId: "dr2", groupId: "dg2" }],
      order: ["g:dg2", "f:dr1", "f:dr2"],
      revision: 3,
    });
  });

  it("localFirst 下画板连续保存 2 次经 sync/push 与 sync/pull 回写后再保存不误报冲突，真实远端并发修改仍报 409", async () => {
    const { host } = makeHost(true);
    const drawing = create("drawing");
    drawing.value.id = "dr-sap";
    drawing.value.title = "SAP 入湖流程";
    drawing.value.body = '{"elements":[],"appState":{}}';
    drawing.value.version = "v10";
    drawing.base = clone(drawing.value);
    drawing.dirty = false;
    drawing.web = {
      id: "dr-sap",
      title: "SAP 入湖流程",
      revision: 10,
      createdAt: "2026-12-18T10:00:00Z",
      updatedAt: "2026-12-18T10:00:00Z",
      kbId: null,
    };
    host.rows.push(drawing);

    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 连续本地自动保存 2 次：revision 从 10 -> 11 -> 12
    const s1 = '{"elements":[{"id":"a"}],"appState":{}}';
    const s2 = '{"elements":[{"id":"a"},{"id":"b"}],"appState":{}}';
    const res1 = await http.put("/api/drawings/dr-sap", { sceneJson: s1, revision: 10 });
    expect(res1.data.data.revision).toBe(11);
    const res2 = await http.put("/api/drawings/dr-sap", { sceneJson: s2, revision: 11 });
    expect(res2.data.data.revision).toBe(12);

    // 2. 模拟后台 2.5s sync/push 将两次本地修改合并成一次服务端保存（10 -> 11），随后 sync/pull 回写 revision=11
    const dirtyRow = host.rows.find((r) => r.value.id === "dr-sap")!;
    const flight = outgoing(dirtyRow);
    await host.persist([{ ...dirtyRow, flight }]);
    const acked = acknowledge(host.rows, host.rows.find((r) => r.value.id === "dr-sap")!, {
      operation: flight.operation,
      id: "dr-sap",
      version: "v11",
    });
    await host.persist(acked);
    const pulled = reconcile(host.rows, "drawing", {
      items: [{ ...dirtyRow.value, version: "v11" }],
      web: {
        "dr-sap": {
          id: "dr-sap",
          title: "SAP 入湖流程",
          revision: 11,
          createdAt: "2026-12-18T10:00:00Z",
          updatedAt: "2026-12-18T10:01:00Z",
          kbId: null,
        },
      },
      removed: [],
      more: false,
      total: 1,
    });
    await host.persist(pulled);
    const syncedRow = host.rows.find((r) => r.value.id === "dr-sap")!;
    expect(syncedRow.web?.revision).toBe(11);
    expect(syncedRow.syncedFromRevision).toBe(12);

    // 3. 即使保活编辑器尚未对齐版本仍携带 revision=12 发起第 3 次保存，也应无缝成功并推进版本
    const s3 = '{"elements":[{"id":"a"},{"id":"b"},{"id":"c"}],"appState":{}}';
    const res3 = await http.put("/api/drawings/dr-sap", { sceneJson: s3, revision: 12 });
    expect(res3.data.data.revision).toBe(13);

    // 4. 模拟另一台设备在远端并发修改（base.version 变为 v12，非自收敛）后，旧版本编辑器提交必须报 409
    const currentRow = host.rows.find((r) => r.value.id === "dr-sap")!;
    await host.persist([{ ...currentRow, dirty: false }]);
    const remotePulled = reconcile(host.rows, "drawing", {
      items: [{ ...currentRow.value, body: '{"elements":[{"id":"remote"}],"appState":{}}', version: "v12-remote" }],
      web: {
        "dr-sap": {
          id: "dr-sap",
          title: "SAP 入湖流程",
          revision: 12,
          createdAt: "2026-12-18T10:00:00Z",
          updatedAt: "2026-12-18T10:02:00Z",
          kbId: null,
        },
      },
      removed: [],
      more: false,
      total: 1,
    });
    await host.persist(remotePulled);
    expect(host.rows.find((r) => r.value.id === "dr-sap")?.syncedFromRevision).toBeUndefined();
    await expect(
      http.put("/api/drawings/dr-sap", { sceneJson: '{"elements":[{"id":"stale"}],"appState":{}}', revision: 13 }),
    ).rejects.toMatchObject({ message: "内容已修改，请刷新后重试", status: 409 });
    expect(network).not.toHaveBeenCalled();
  });

  it("localFirst 下画板改名不递增 revision，改名后紧接着保存画布正常成功", async () => {
    const { host } = makeHost(true);
    const drawing = create("drawing");
    drawing.value.id = "dr-rename";
    drawing.value.title = "旧名称";
    drawing.value.body = '{"elements":[],"appState":{}}';
    drawing.value.version = "v4";
    drawing.base = clone(drawing.value);
    drawing.dirty = false;
    drawing.web = {
      id: "dr-rename",
      title: "旧名称",
      revision: 4,
      createdAt: "2026-12-18T10:00:00Z",
      updatedAt: "2026-12-18T10:00:00Z",
      kbId: null,
    };
    host.rows.push(drawing);

    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    const renamed = await http.patch("/api/drawings/dr-rename", { title: "ADF02 入湖 pipeline" });
    expect(renamed.data.data.title).toBe("ADF02 入湖 pipeline");
    expect(renamed.data.data.revision).toBe(4);

    const saved = await http.put("/api/drawings/dr-rename", {
      sceneJson: '{"elements":[{"id":"n1"}],"appState":{}}',
      revision: 4,
    });
    expect(saved.data.data.revision).toBe(5);
    expect(saved.data.data.title).toBe("ADF02 入湖 pipeline");
    expect(network).not.toHaveBeenCalled();
  });

  it("localFirst 下 doc 连续保存 3 次（rev 5->6->7->8）经单次 sync 收敛回 6 后，第 4 次编辑带 expectedRev=8 不报 409，真实远端并发仍报 409", async () => {
    const { host } = makeHost(true);
    const doc = host.rows.find((r) => r.value.id === "doc1")!;
    doc.value.version = "5:false:fld1";
    doc.base = clone(doc.value);
    doc.web = { ...doc.web, rev: 5 };

    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 连续本地保存 3 次：rev 5 -> 6 -> 7 -> 8
    const r1 = await http.patch("/api/docs/doc1", {
      title: "架构文档",
      content: { version: 1, document: null, markdown: "第1次" },
      expectedRev: 5,
    });
    expect(r1.data.data.rev).toBe(6);
    const r2 = await http.patch("/api/docs/doc1", {
      title: "架构文档",
      content: { version: 1, document: null, markdown: "第2次" },
      expectedRev: 6,
    });
    expect(r2.data.data.rev).toBe(7);
    const r3 = await http.patch("/api/docs/doc1", {
      title: "架构文档",
      content: { version: 1, document: null, markdown: "第3次" },
      expectedRev: 7,
    });
    expect(r3.data.data.rev).toBe(8);

    // 2. 后台单次 sync/push（5 -> 6）+ sync/pull 回写 rev=6
    const dirtyDoc = host.rows.find((r) => r.value.id === "doc1")!;
    const flight = outgoing(dirtyDoc);
    await host.persist([{ ...dirtyDoc, flight }]);
    const acked = acknowledge(host.rows, host.rows.find((r) => r.value.id === "doc1")!, {
      operation: flight.operation,
      id: "doc1",
      folder: "fld1",
      version: "6:false:fld1",
    });
    await host.persist(acked);
    const pulled = reconcile(host.rows, "doc", {
      items: [{ ...dirtyDoc.value, version: "6:false:fld1" }],
      web: {
        doc1: {
          id: "doc1",
          kbId: "kb1",
          folderId: "fld1",
          title: "架构文档",
          rev: 6,
          pageType: "document",
        },
      },
      removed: [],
      more: false,
      total: 1,
    });
    await host.persist(pulled);
    const syncedDoc = host.rows.find((r) => r.value.id === "doc1")!;
    expect(syncedDoc.web?.rev).toBe(6);
    expect(syncedDoc.syncedFromRev).toBe(8);

    // 3. 编辑器仍持有本地 rev=8 发起第 4 次编辑，不应误报 409，并清除 syncedFromRev
    const r4 = await http.patch("/api/docs/doc1", {
      title: "架构文档",
      content: { version: 1, document: null, markdown: "第4次" },
      expectedRev: 8,
    });
    expect(r4.data.data.rev).toBe(9);
    expect(host.rows.find((r) => r.value.id === "doc1")?.syncedFromRev).toBeUndefined();

    // 4. 模拟另一台设备远端修改（base.version 变化，非自收敛）后，旧版本保存仍正确报 409
    const currentDoc = host.rows.find((r) => r.value.id === "doc1")!;
    await host.persist([{ ...currentDoc, dirty: false }]);
    const remotePulled = reconcile(host.rows, "doc", {
      items: [{ ...currentDoc.value, body: "他人修改", version: "7:false:fld1" }],
      web: {
        doc1: {
          id: "doc1",
          kbId: "kb1",
          folderId: "fld1",
          title: "架构文档",
          rev: 7,
          pageType: "document",
        },
      },
      removed: [],
      more: false,
      total: 1,
    });
    await host.persist(remotePulled);
    expect(host.rows.find((r) => r.value.id === "doc1")?.syncedFromRev).toBeUndefined();
    await expect(
      http.patch("/api/docs/doc1", {
        title: "架构文档",
        content: { version: 1, document: null, markdown: "过期提交" },
        expectedRev: 9,
      }),
    ).rejects.toMatchObject({ message: "内容已修改，请刷新后重试", status: 409 });
    expect(network).not.toHaveBeenCalled();
  });

  it("localFirst 下 doc 混用普通编辑与 extended fields（tags/sourceInputIds）统一收口 outbox，同轮同步不自我冲突", async () => {
    const { host } = makeHost(true);
    const doc = host.rows.find((r) => r.value.id === "doc1")!;
    doc.value.version = "5:false:fld1";
    doc.base = clone(doc.value);
    doc.web = { ...doc.web, rev: 5 };

    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 普通编辑 -> row.dirty = true
    await http.patch("/api/docs/doc1", {
      title: "架构文档",
      content: { version: 1, document: null, markdown: "正文A" },
      expectedRev: 5,
    });
    expect(host.rows.find((r) => r.value.id === "doc1")?.dirty).toBe(true);

    // 2. 带 sourceInputIds + tags 的编辑 -> 切换为 outbox 收口，dirty = false，保留上一步正文
    await http.patch("/api/docs/doc1", {
      tags: ["同步"],
      sourceInputIds: ["ai-1"],
      expectedRev: 6,
    });
    expect(host.rows.find((r) => r.value.id === "doc1")?.dirty).toBe(false);

    // 3. 同步前又进行普通正文编辑 -> 检测到已有 doc outbox，继续合并进同一 outbox，绝不重新置 dirty=true
    await http.patch("/api/docs/doc1", {
      title: "架构文档-更新",
      content: { version: 1, document: null, markdown: "正文B" },
      expectedRev: 7,
    });
    const rowBeforeSync = host.rows.find((r) => r.value.id === "doc1")!;
    expect(rowBeforeSync.dirty).toBe(false);
    expect(rowBeforeSync.web?.rev).toBe(8);
    const queued = host.domainStore!.getOutbox().filter((o) => o.id === "coalesce:doc:doc1");
    expect(queued).toHaveLength(1);
    expect(queued[0]!.body).toMatchObject({
      expectedRev: 5,
      tags: ["同步"],
      sourceInputIds: ["ai-1"],
      title: "架构文档-更新",
      content: { version: 1, document: null, markdown: "正文B" },
    });

    // 4. replay 成功后以 selfConverged 更新行：base.version 推进为 6，且记录 syncedFromRev = 8，不触发 sync/push 冲突
    const replayedPayloads: Array<Record<string, unknown>> = [];
    const summary = await host.domainStore!.replay(async (req) => {
      const resp = {
        id: "doc1",
        kbId: "kb1",
        folderId: "fld1",
        title: "架构文档-更新",
        content: { version: 1, document: null, markdown: "正文B" },
        tags: ["同步"],
        rev: 6,
        bodyLoaded: true,
        detailLoaded: true,
      };
      replayedPayloads.push(resp);
      return { status: 200, data: { code: 0, data: resp } };
    });
    expect(summary.synced).toBe(1);
    await upsertRemoteDocRow(host, replayedPayloads[0]!, undefined, { selfConverged: true });
    const rowAfterReplay = host.rows.find((r) => r.value.id === "doc1")!;
    expect(rowAfterReplay.dirty).toBe(false);
    expect(rowAfterReplay.base?.version).toBe("6:false:fld1");
    expect(rowAfterReplay.web?.rev).toBe(6);
    expect(rowAfterReplay.syncedFromRev).toBe(8);

    // 5. 编辑器仍携带 rev=8 继续保存不会误报 409
    const nextSave = await http.patch("/api/docs/doc1", {
      title: "架构文档-更新",
      content: { version: 1, document: null, markdown: "正文C" },
      expectedRev: 8,
    });
    expect(nextSave.data.data.rev).toBe(9);
    expect(network).not.toHaveBeenCalled();
  });

  it("localFirst 下 task 版本推进 ev1->ev2 后带旧 ev1 编辑不倒退覆写，透传写与 SSE 强制回源均即时同步本地行", async () => {
    const { host, syncSpy } = makeHost(true);
    const task = create("task");
    task.value.id = "t-sync-1";
    task.value.title = "打字防丢测试";
    task.value.body = "初稿";
    task.value.status = "待办";
    task.value.version = "ev1";
    task.base = clone(task.value);
    task.dirty = false;
    task.web = {
      id: "t-sync-1",
      title: "打字防丢测试",
      desc: "初稿",
      status: "待办",
      project: "",
      owner: "m1",
      pr: "P2",
      due: "",
      subs: [],
      editVersion: "ev1",
      subtaskVersion: "sv1",
    };
    host.rows.push(task);

    const network = vi.fn(async (cfg: { method?: string; url?: string }) => {
      if (cfg.method === "put" && cfg.url === "/api/tasks/t-sync-1/menu-operations/mop-1") {
        return {
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
          data: {
            code: 0,
            message: "success",
            data: {
              selectedId: "t-sync-1",
              tasks: [
                {
                  ...task.web,
                  title: "打字防丢测试",
                  desc: "第一段文字",
                  status: "已完成",
                  editVersion: "ev3",
                  subtaskVersion: "sv2",
                },
              ],
            },
          },
        };
      }
      if (cfg.method === "post" && cfg.url === "/api/tasks/t-sync-1/comments") {
        return {
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
          data: {
            code: 0,
            message: "success",
            data: { id: "c1", who: "m1", time: "2026-12-21T10:00:00Z", text: "补充说明" },
          },
        };
      }
      if (cfg.method === "get" && cfg.url === "/api/tasks/t-sync-1") {
        return {
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
          data: {
            code: 0,
            message: "success",
            data: {
              ...task.web,
              status: "已完成",
              editVersion: "ev4",
              subtaskVersion: "sv2",
              comments: [{ id: "c1", who: "m1", time: "2026-12-21T10:00:00Z", text: "补充说明" }],
            },
          },
        };
      }
      throw new Error("unexpected " + cfg.method + " " + cfg.url);
    });
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 第一次本地编辑并模拟 pushTask 成功推进 editVersion: ev1 -> ev2
    await http.put("/api/tasks/t-sync-1/operations/op1", {
      accountId: "acc1",
      task: { ...task.web, desc: "第一段文字", editVersion: "ev1" },
    });
    const dirtyRow = host.rows.find((r) => r.value.id === "t-sync-1")!;
    const flight = taskEnvelope(dirtyRow);
    const savedRow = taskSaved(
      { ...dirtyRow, taskFlight: flight },
      { ...dirtyRow.web, editVersion: "ev2", subtaskVersion: "sv2" },
    );
    await host.persist([savedRow]);
    expect(host.rows.find((r) => r.value.id === "t-sync-1")?.web?.editVersion).toBe("ev2");

    // 2. 前端仍在 20s 保护窗口内拿着旧 ev1 二次编辑与勾选完成 -> 绝不能倒退覆写 ev2 -> ev1
    const res2 = await http.put("/api/tasks/t-sync-1/operations/op2", {
      accountId: "acc1",
      task: {
        ...task.web,
        desc: "第一段文字 + 第二段文字",
        status: "已完成",
        editVersion: "ev1",
        subtaskVersion: "sv1",
      },
    });
    expect(res2.data.data.editVersion).toBe("ev2");
    expect(res2.data.data.subtaskVersion).toBe("sv2");
    const rowAfterOp2 = host.rows.find((r) => r.value.id === "t-sync-1")!;
    expect(rowAfterOp2.web?.editVersion).toBe("ev2");
    expect(rowAfterOp2.web?.subtaskVersion).toBe("sv2");
    expect(rowAfterOp2.web?.status).toBe("已完成");
    expect(rowAfterOp2.web?.desc).toBe("第一段文字 + 第二段文字");

    // 3. 置为干净态后测试透传写（返回 tasks 数组）立即 upsertRemoteTaskRow 到 ev3
    await host.persist([{ ...rowAfterOp2, dirty: false }]);
    await http.put("/api/tasks/t-sync-1/menu-operations/mop-1", { action: "complete" });
    expect(host.rows.find((r) => r.value.id === "t-sync-1")?.web?.editVersion).toBe("ev3");

    // 4. 透传评论接口不返回完整任务 -> 标记行 refresh=true 并触发 sync
    await http.post("/api/tasks/t-sync-1/comments", { text: "补充说明" });
    expect(host.rows.find((r) => r.value.id === "t-sync-1")?.refresh).toBe(true);
    expect(syncSpy).toHaveBeenCalled();

    // 5. SSE 收到远端变更后携带 X-WAO-Bypass-Local-Cache: 1 拉单任务 -> 绕过本地缓存并顺手更新本地行到 ev4
    const bypassed = await http.get("/api/tasks/t-sync-1", {
      headers: { "X-WAO-Bypass-Local-Cache": "1" },
    });
    expect(bypassed.data.data.editVersion).toBe("ev4");
    expect(bypassed.data.data.status).toBe("已完成");
    expect(host.rows.find((r) => r.value.id === "t-sync-1")?.web?.editVersion).toBe("ev4");
    expect(host.rows.find((r) => r.value.id === "t-sync-1")?.refresh).toBe(false);
  });

  it("localFirst 新建清单 local-* 后立即建任务，domainStore.replay 级联迁移任务 parent/project 至真实 ID 不出现未知清单", async () => {
    const { host } = makeHost(true);
    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 离线/本地优先新建清单（生成 local-* 并入 outbox）
    const projRes = await http.post("/api/projects", {
      name: "Amer开发",
      area: "a1",
      goal: "同步修复",
      visAll: true,
    });
    const localProjId = projRes.data.data.id as string;
    expect(localProjId.startsWith("local-")).toBe(true);

    // 2. 尚未同步前立即在该新清单下新建任务
    await http.put("/api/tasks/t-under-local-proj/operations/op-create", {
      accountId: "acc1",
      task: {
        id: "t-under-local-proj",
        title: "测试",
        desc: "在新建清单里创建的任务",
        project: localProjId,
        status: "待办",
        pr: "P2",
        owner: "m1",
        due: "",
        subs: [],
      },
    });
    const beforeTask = host.rows.find((r) => r.value.id === "t-under-local-proj")!;
    expect(beforeTask.value.parent).toBe(localProjId);
    expect(beforeTask.web?.project).toBe(localProjId);

    // 3. domainStore.replay 确认清单真实 ID 为 p_real_amer
    const summary = await host.domainStore!.replay(async (req) => {
      if (req.method === "post" && req.url === "/api/projects") {
        return {
          status: 200,
          data: { code: 0, data: { id: "p_real_amer", name: "Amer开发", area: "a1" } },
        };
      }
      return { status: 404, data: { message: "not found" } };
    });
    expect(summary.aliases[localProjId]).toBe("p_real_amer");

    // 4. 在 purge 旧本地清单行之前级联迁移所有引用行
    const cascaded = cascadeAliasesInRows(host.rows, summary.aliases, true);
    expect(cascaded).toHaveLength(1);
    await host.persist(cascaded);
    const toPurge = host.rows
      .filter((r) => !r.dirty && r.value.id === localProjId)
      .map((r) => ({ ...r, purge: true }));
    await host.persist(toPurge);

    const migratedTask = host.rows.find((r) => r.value.id === "t-under-local-proj")!;
    expect(migratedTask.value.parent).toBe("p_real_amer");
    expect(migratedTask.web?.project).toBe("p_real_amer");
    expect(migratedTask.value.shared).toBe(true);
    expect(migratedTask.deadline).toBeGreaterThan(0);
    // 任务不再以 local- 开头，可直接构造 taskEnvelope 正常推送
    expect(taskEnvelope(migratedTask).task.project).toBe("p_real_amer");
    expect(network).not.toHaveBeenCalled();
  });

  it("localFirst 下 Draw.io 画板离线创建、自定义场景保留、连续编辑、同步自收敛防误冲突与远端 409 冲突保护全链路一致", async () => {
    const { host } = makeHost(true);
    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 离线新建空白 Draw.io 画板：使用精确 EMPTY_DRAWIO_SCENE，且空标题回退「未命名草图」而非 JSON 文本
    host.offline = true;
    const created = await http.post("/api/drawings", { title: "", engine: "drawio" });
    const localId = created.data.data.id as string;
    expect(localId.startsWith("local-")).toBe(true);
    expect(created.data.data.title).toBe("未命名草图");
    expect(created.data.data.engine).toBe("drawio");
    expect(created.data.data.revision).toBe(1);
    expect(created.data.data.sceneJson).toBe(EMPTY_DRAWIO_SCENE);

    // 2. 离线新建带自定义 sceneJson 的 Draw.io 画板：优先保留自定义 sceneJson
    const customScene = EMPTY_DRAWIO_SCENE.replace("Page-1", "核心链路");
    const createdCustom = await http.post("/api/drawings", {
      title: "导入架构图",
      engine: "drawio",
      sceneJson: customScene,
    });
    expect(createdCustom.data.data.engine).toBe("drawio");
    expect(createdCustom.data.data.sceneJson).toBe(customScene);

    // 3. 离线连续编辑 2 次（revision 1 -> 2 -> 3）+ 改名（revision 不变），列表与详情均返回 engine='drawio'
    const edit1 = EMPTY_DRAWIO_SCENE.replace("Page-1", "编辑1");
    const edit2 = EMPTY_DRAWIO_SCENE.replace("Page-1", "编辑2");
    const saved1 = await http.put(`/api/drawings/${localId}`, { sceneJson: edit1, revision: 1 });
    expect(saved1.data.data).toMatchObject({ engine: "drawio", revision: 2, sceneJson: edit1 });
    const saved2 = await http.put(`/api/drawings/${localId}`, { sceneJson: edit2, revision: 2 });
    expect(saved2.data.data).toMatchObject({ engine: "drawio", revision: 3, sceneJson: edit2 });
    const renamed = await http.patch(`/api/drawings/${localId}`, { title: "订单系统架构" });
    expect(renamed.data.data).toMatchObject({ title: "订单系统架构", engine: "drawio", revision: 3 });

    const listed = await http.get("/api/drawings");
    expect(
      (listed.data.data as Array<{ id: string; engine: string }>).find((d) => d.id === localId),
    ).toMatchObject({ id: localId, engine: "drawio" });

    // 4. 模拟重启恢复后断网重连：outgoing 携带 engine='drawio'，acknowledge 分配正式 ID，reconcile 自收敛记录 syncedFromRevision=3
    host.offline = false;
    const dirtyRow = host.rows.find((r) => r.value.id === localId)!;
    const flight = outgoing(dirtyRow);
    expect(flight.value.engine).toBe("drawio");
    expect(flight.value.body).toBe(edit2);
    await host.persist([{ ...dirtyRow, flight }]);
    const acked = acknowledge(host.rows, host.rows.find((r) => r.value.id === localId)!, {
      operation: flight.operation,
      id: "drw-real-drawio",
      version: "v1",
    });
    await host.persist(acked);
    const pulled = reconcile(host.rows, "drawing", {
      items: [{ ...dirtyRow.value, id: "drw-real-drawio", version: "v1" }],
      web: {
        "drw-real-drawio": {
          id: "drw-real-drawio",
          title: "订单系统架构",
          engine: "drawio",
          revision: 1,
          createdAt: "2026-12-22T00:00:00Z",
          updatedAt: "2026-12-22T00:01:00Z",
          kbId: null,
        },
      },
      removed: [],
      more: false,
      total: 1,
    });
    await host.persist(pulled);
    const syncedRow = host.rows.find((r) => r.value.id === "drw-real-drawio")!;
    expect(syncedRow.web?.engine).toBe("drawio");
    expect(syncedRow.web?.revision).toBe(1);
    expect(syncedRow.syncedFromRevision).toBe(3);

    // 5. 编辑器仍携带旧本地 revision=3 继续保存不误报 409，并推进到 revision=4
    const edit3 = EMPTY_DRAWIO_SCENE.replace("Page-1", "编辑3");
    const saved3 = await http.put("/api/drawings/drw-real-drawio", { sceneJson: edit3, revision: 3 });
    expect(saved3.data.data).toMatchObject({ engine: "drawio", revision: 4, sceneJson: edit3 });

    // 6. 复制 Draw.io 画板保留 engine='drawio' 与 sceneJson 并在 outbox 透传 engine
    const copied = await http.post("/api/drawings/drw-real-drawio/copy");
    expect(copied.data.data).toMatchObject({
      title: "订单系统架构 副本",
      engine: "drawio",
      sceneJson: edit3,
    });
    const copyOutbox = host.domainStore!
      .getOutbox()
      .find((item) => item.domain === "drawings" && item.path === "/api/drawings/drw-real-drawio/copy");
    expect(copyOutbox?.body).toEqual({ engine: "drawio" });

    // 7. 远端并发修改拉回后（非自收敛），编辑器携带旧 revision=4 必须报 409
    const currentRow = host.rows.find((r) => r.value.id === "drw-real-drawio")!;
    await host.persist([{ ...currentRow, dirty: false }]);
    const remotePulled = reconcile(host.rows, "drawing", {
      items: [
        {
          ...currentRow.value,
          body: EMPTY_DRAWIO_SCENE.replace("Page-1", "远端并发修改"),
          version: "v2-remote",
        },
      ],
      web: {
        "drw-real-drawio": {
          id: "drw-real-drawio",
          title: "订单系统架构",
          engine: "drawio",
          revision: 2,
          createdAt: "2026-12-22T00:00:00Z",
          updatedAt: "2026-12-22T00:02:00Z",
          kbId: null,
        },
      },
      removed: [],
      more: false,
      total: 1,
    });
    await host.persist(remotePulled);
    expect(host.rows.find((r) => r.value.id === "drw-real-drawio")?.syncedFromRevision).toBeUndefined();
    await expect(
      http.put("/api/drawings/drw-real-drawio", { sceneJson: edit3, revision: 4 }),
    ).rejects.toMatchObject({ message: "内容已修改，请刷新后重试", status: 409 });
    expect(network).not.toHaveBeenCalled();

    // 8. 自收敛行通过 GET 暴露 syncedFromRevision，且显式 X-WAO-Bypass-Local-Cache 覆盖云端直连远端并清理脏态
    host.domainStore!.rememberAlias(localId, "drw-real-drawio");
    expect(host.domainStore!.aliasesFor("drw-real-drawio")).toContain(localId);
    const localWithConv = host.rows.find((r) => r.value.id === "drw-real-drawio")!;
    await host.persist([{ ...localWithConv, syncedFromRevision: 4, dirty: false }]);
    const readWithConv = await http.get(`/api/drawings/${localId}`);
    expect(readWithConv.data.data.syncedFromRevision).toBe(4);

    network.mockImplementation(async (cfg: any) => {
      if (cfg.method === "get" && cfg.url === "/api/drawings/drw-real-drawio") {
        return {
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
          data: {
            code: 0,
            message: "success",
            data: {
              id: "drw-real-drawio",
              title: "订单系统架构",
              engine: "drawio",
              revision: 5,
              sceneJson: EMPTY_DRAWIO_SCENE,
            },
          },
        };
      }
      if (cfg.method === "put" && cfg.url === "/api/drawings/drw-real-drawio") {
        const payload = typeof cfg.data === "string" ? JSON.parse(cfg.data) : cfg.data;
        expect(payload.revision).toBe(5);
        return {
          status: 200,
          statusText: "OK",
          headers: {},
          config: cfg,
          data: {
            code: 0,
            message: "success",
            data: {
              id: "drw-real-drawio",
              title: "订单系统架构",
              engine: "drawio",
              revision: 6,
              sceneJson: payload.sceneJson,
            },
          },
        };
      }
      throw new Error("unexpected " + cfg.method + " " + cfg.url);
    });
    const bypassedGet = await http.get(`/api/drawings/${localId}`, {
      headers: { "X-WAO-Bypass-Local-Cache": "1" },
    });
    expect(bypassedGet.data.data.revision).toBe(5);
    const bypassedPut = await http.put(
      `/api/drawings/${localId}`,
      { sceneJson: edit3, revision: 5 },
      { headers: { "X-WAO-Bypass-Local-Cache": "1" } },
    );
    expect(bypassedPut.data.data.revision).toBe(6);
    const afterOverwrite = host.rows.find((r) => r.value.id === "drw-real-drawio")!;
    expect(afterOverwrite.dirty).toBe(false);
    expect(afterOverwrite.web?.revision).toBe(6);
    expect(afterOverwrite.value.body).toBe(edit3);
  });

  it("localFirst 跨知识库移动文档（含多级子文档与画板文档）：源库零幽灵副本、目标库立即可见、outbox 回放收敛", async () => {
    const { host } = makeHost(true);
    const domainStore = host.domainStore!;
    host.rows.length = 0;
    const kb1 = create("kb");
    kb1.value.id = "kb1";
    kb1.value.title = "源知识库";
    kb1.value.folder = "f1";
    kb1.value.version = "kbv1";
    kb1.base = clone(kb1.value);
    kb1.dirty = false;
    kb1.web = {
      id: "kb1",
      name: "源知识库",
      ownerId: "m1",
      perm: "仅自己",
      canCreateDoc: true,
      folders: [{ id: "f1", name: "主目录", docs: ["doc-root", "doc-child", "doc-draw", "doc-stay"] }],
      directory: {
        "f:f1": "",
        "d:doc-root": "f:f1",
        "d:doc-child": "d:doc-root",
        "d:doc-draw": "d:doc-root",
        "d:doc-stay": "f:f1",
      },
      directoryOrder: ["f:f1", "d:doc-root", "d:doc-child", "d:doc-draw", "d:doc-stay"],
    };

    const kb2 = create("kb");
    kb2.value.id = "kb2";
    kb2.value.title = "目标共享库";
    kb2.value.folder = "tf1";
    kb2.value.shared = true;
    kb2.value.version = "kbv2";
    kb2.deadline = Math.floor(Date.now() / 1000) + 604800;
    kb2.base = clone(kb2.value);
    kb2.dirty = false;
    kb2.web = {
      id: "kb2",
      name: "目标共享库",
      ownerId: "m2",
      perm: "成员可编辑",
      canCreateDoc: true,
      folders: [{ id: "tf1", name: "目标分组", docs: ["doc-existing"] }],
      directory: { "f:tf1": "", "d:doc-existing": "f:tf1" },
      directoryOrder: ["f:tf1", "d:doc-existing"],
    };

    const makeDoc = (id: string, kb: string, folder: string, title: string, rev: number) => {
      const d = create("doc");
      d.value.id = id;
      d.value.title = title;
      d.value.parent = kb;
      d.value.folder = folder;
      d.value.version = `${rev}:false:${folder}`;
      d.base = clone(d.value);
      d.dirty = false;
      d.web = { id, title, kbId: kb, folderId: folder, rev, pageType: "document" };
      return d;
    };
    const docRoot = makeDoc("doc-root", "kb1", "f1", "父文档", 2);
    const docChild = makeDoc("doc-child", "kb1", "f1", "子文档", 1);
    const docStay = makeDoc("doc-stay", "kb1", "f1", "留守文档", 1);
    const docExisting = makeDoc("doc-existing", "kb2", "tf1", "目标已有", 1);
    docExisting.value.shared = true;
    docExisting.deadline = Math.floor(Date.now() / 1000) + 604800;

    // 关联画板行（MacSync 跳过 doc 拉取，仅保留 drawing 行 + kb 目录项）
    const drawing = create("drawing", undefined, { engine: "drawio", sceneJson: EMPTY_DRAWIO_SCENE });
    drawing.value.id = "dr-1";
    drawing.value.title = "子画板";
    drawing.value.parent = "kb1";
    drawing.value.shared = true;
    drawing.deadline = Math.floor(Date.now() / 1000) + 604800;
    drawing.value.version = "dv1";
    drawing.base = clone(drawing.value);
    drawing.dirty = false;
    drawing.web = {
      id: "dr-1",
      title: "子画板",
      engine: "drawio",
      revision: 3,
      kbId: "kb1",
      docId: "doc-draw",
      sceneJson: EMPTY_DRAWIO_SCENE,
    };

    host.rows.push(kb1, kb2, docRoot, docChild, docStay, docExisting, drawing);
    await domainStore.set("favorites", [
      { type: "doc", targetId: "doc-root", label: "父文档", parentId: "kb1" },
      { type: "doc", targetId: "doc-stay", label: "留守文档", parentId: "kb1" },
    ]);

    const network = vi.fn();
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. 拒绝移入自身/后代与 kb-notes
    await expect(
      http.post("/api/docs/doc-root/move", { targetKbId: "kb1", targetParent: "d:doc-child" }),
    ).rejects.toThrow("后代");
    await expect(
      http.post("/api/docs/doc-root/move", { targetKbId: "kb-notes", targetParent: null }),
    ).rejects.toThrow("小记");

    // 2. 执行跨知识库移动（插入到目标库 d:doc-existing 之前）
    const moveRes = await http.post("/api/docs/doc-root/move", {
      targetKbId: "kb2",
      targetParent: "f:tf1",
      beforeSibling: "d:doc-existing",
    });
    expect(network).not.toHaveBeenCalled();
    const body = moveRes.data.data;
    expect(body.doc.kbId).toBe("kb2");
    expect(body.doc.folderId).toBe("tf1");
    expect(body.movedDocIds).toEqual(["doc-root", "doc-child", "doc-draw"]);
    expect(body.sourceKb.folders[0].docs).toEqual(["doc-stay"]);
    expect(body.targetKb.directory["d:doc-root"]).toBe("f:tf1");
    expect(body.targetKb.directory["d:doc-child"]).toBe("d:doc-root");
    expect(body.targetKb.directory["d:doc-draw"]).toBe("d:doc-root");
    expect(body.targetKb.directoryOrder.indexOf("d:doc-root")).toBeLessThan(
      body.targetKb.directoryOrder.indexOf("d:doc-existing"),
    );

    // 3. 本地读路径验证：源库不留幽灵副本、目标库立即可见、子文档与画板 kbId 全部同步、收藏同步
    const kbsAfter = readLocal(host, "/api/kbs") as Array<Record<string, any>>;
    const localKb1 = kbsAfter.find((k) => k.id === "kb1")!;
    const localKb2 = kbsAfter.find((k) => k.id === "kb2")!;
    const localNotesKb = kbsAfter.find((k) => k.id === "kb-notes")!;
    expect(localKb1.canCreateDoc).toBe(true);
    expect(localKb2.canCreateDoc).toBe(true);
    expect(localNotesKb.canCreateDoc).toBe(false);
    expect(localKb1.folders[0].docs).toEqual(["doc-stay"]);
    expect(localKb2.folders[0].docs).toEqual(
      expect.arrayContaining(["doc-root", "doc-child", "doc-draw", "doc-existing"]),
    );

    const docsAfter = readLocal(host, "/api/docs") as Array<Record<string, any>>;
    expect(docsAfter.find((d) => d.id === "doc-root")?.kbId).toBe("kb2");
    expect(docsAfter.find((d) => d.id === "doc-child")?.kbId).toBe("kb2");
    expect(docsAfter.find((d) => d.id === "doc-child")?.folderId).toBe("tf1");
    expect(docsAfter.find((d) => d.id === "doc-stay")?.kbId).toBe("kb1");
    expect(host.rows.find((r) => r.value.id === "dr-1")?.value.parent).toBe("kb2");
    expect(host.rows.find((r) => r.value.id === "dr-1")?.web?.kbId).toBe("kb2");

    const favsAfter = domainStore.get<Array<Record<string, any>>>("favorites")!;
    expect(favsAfter.find((f) => f.targetId === "doc-root")?.parentId).toBe("kb2");
    expect(favsAfter.find((f) => f.targetId === "doc-stay")?.parentId).toBe("kb1");

    // 4. outbox 正确入队并回放，applyRemoteDocMove 收敛且标记 refresh 供后续 pull 对齐
    const outbox = domainStore.getOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.method).toBe("post");
    expect(outbox[0]!.path).toBe("/api/docs/doc-root/move");

    const replayedMoves: Array<Record<string, any>> = [];
    const summary = await domainStore.replay(async (req) => {
      expect(req.method).toBe("post");
      expect(req.url).toBe("/api/docs/doc-root/move");
      const serverData = {
        doc: { ...body.doc, rev: 3 },
        sourceKb: body.sourceKb,
        targetKb: body.targetKb,
        movedDocIds: ["doc-root", "doc-child", "doc-draw"],
      };
      replayedMoves.push(serverData);
      return { status: 200, data: { code: 0, message: "success", data: serverData } };
    });
    expect(summary.synced).toBe(1);
    expect(domainStore.outboxCount()).toBe(0);

    await applyRemoteDocMove(host, replayedMoves[0]!);
    expect(host.rows.find((r) => r.value.id === "doc-root")?.base?.version).toBe("3:true:tf1");
    expect(host.rows.find((r) => r.value.id === "doc-child")?.refresh).toBe(true);
    expect(host.rows.find((r) => r.value.id === "dr-1")?.refresh).toBe(true);
    expect(host.rows.find((r) => r.value.id === "kb1")?.refresh).toBe(true);
    expect(host.rows.find((r) => r.value.id === "kb2")?.refresh).toBe(true);

    // 5. cascadeAliasesInRows 同步改写 directoryOrder 中的本地节点别名
    const aliased = cascadeAliasesInRows(
      [
        {
          ...kb1,
          web: {
            ...kb1.web,
            directory: { "f:local-f": "", "d:local-d": "f:local-f" },
            directoryOrder: ["f:local-f", "d:local-d"],
          },
        },
      ],
      { "local-f": "f-real", "local-d": "d-real" },
    );
    expect(aliased).toHaveLength(1);
    expect(aliased[0]!.web?.directoryOrder).toEqual(["f:f-real", "d:d-real"]);
  });

  it("localFirst 跨库移动到空白目标知识库根目录时自动建立兜底分组", async () => {
    const { host } = makeHost(true);
    host.rows.length = 0;
    const kb1 = create("kb");
    kb1.value.id = "kb1";
    kb1.value.folder = "f1";
    kb1.dirty = false;
    kb1.web = { id: "kb1", name: "源库", ownerId: "m1", folders: [{ id: "f1", name: "默认", docs: ["d1"] }] };
    const kbEmpty = create("kb");
    kbEmpty.value.id = "kb-empty";
    kbEmpty.value.folder = null;
    kbEmpty.dirty = false;
    kbEmpty.web = { id: "kb-empty", name: "空库", ownerId: "m1", folders: [] };
    const doc1 = create("doc");
    doc1.value.id = "d1";
    doc1.value.parent = "kb1";
    doc1.value.folder = "f1";
    doc1.dirty = false;
    doc1.web = { id: "d1", title: "单篇", kbId: "kb1", folderId: "f1", rev: 1 };
    host.rows.push(kb1, kbEmpty, doc1);

    const http = axios.create();
    installTransport(http, host, vi.fn() as any);
    const res = await http.post("/api/docs/d1/move", { targetKbId: "kb-empty", targetParent: null });
    expect(res.data.data.doc.kbId).toBe("kb-empty");
    expect(res.data.data.targetKb.folders).toHaveLength(1);
    expect(res.data.data.targetKb.folders[0].docs).toEqual(["d1"]);
  });

  it("localFirst 下会话在线心跳与显式离线请求直连远端且保留 X-WAO-* 请求头不入本地队列", async () => {
    const { host } = makeHost(true);
    const seen: Array<{ url: string; method: string; headers: Record<string, unknown>; data: unknown }> = [];
    const network = vi.fn(async (config: any) => {
      seen.push({
        url: config.url,
        method: (config.method || "get").toLowerCase(),
        headers: typeof config.headers?.toJSON === "function" ? config.headers.toJSON() : { ...config.headers },
        data: config.data,
      });
      return {
        data: { code: 0, message: "ok", data: null },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    });
    const http = axios.create();
    installTransport(http, host, network as any);

    await http.post(
      "/api/conversations/presence",
      { member: "m1", window: "win-1", state: "WAO", revision: "1", deviceId: "mac-dev-1", platform: "mac" },
      { headers: { "X-WAO-Device-Id": "mac-dev-1", "X-WAO-Client-Platform": "mac", "X-WAO-Window-Id": "win-1" } },
    );
    await http.post(
      "/api/conversations/presence/offline",
      { deviceId: "mac-dev-1", platform: "mac", reason: "background_timeout" },
      { headers: { "X-WAO-Device-Id": "mac-dev-1", "X-WAO-Client-Platform": "mac" } },
    );

    expect(network).toHaveBeenCalledTimes(2);
    expect(host.domainStore!.outboxCount()).toBe(0);
    expect(seen[0]?.url).toBe("/api/conversations/presence");
    expect(seen[0]?.headers["X-WAO-Device-Id"]).toBe("mac-dev-1");
    expect(seen[1]?.url).toBe("/api/conversations/presence/offline");
    expect(seen[1]?.headers["X-WAO-Device-Id"]).toBe("mac-dev-1");
    expect(seen[1]?.headers["X-WAO-Client-Platform"]).toBe("mac");
  });

  it("localFirst 下 /api/docs/catalog 仅返回知识库文档轻量目录、保留小记正文，单篇与全文搜索仍本地秒读完整正文", async () => {
    const { host } = makeHost(true);
    const kb = create("kb");
    kb.value.id = "kb-catalog";
    kb.value.title = "研发库";
    kb.dirty = false;
    kb.web = { id: "kb-catalog", name: "研发库", folders: [{ id: "f1", name: "默认", docs: ["doc-catalog-heavy"] }] };

    const doc = create("doc", kb);
    doc.value.id = "doc-catalog-heavy";
    doc.value.title = "大型架构设计";
    doc.value.parent = "kb-catalog";
    doc.value.folder = "f1";
    doc.value.body = "很长的知识库正文";
    doc.value.rich = {
      version: 1,
      document: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "很长的知识库正文" }] }],
      },
      markdown: "很长的知识库正文",
    };
    doc.dirty = false;
    doc.web = {
      id: "doc-catalog-heavy",
      title: "大型架构设计",
      kbId: "kb-catalog",
      folderId: "f1",
      rev: 3,
      tags: ["架构"],
      content: doc.value.rich,
      blocks: [{ p: "很长的知识库正文" }],
    };

    const note = create("note");
    note.value.id = "note-catalog-1";
    note.value.title = "今日灵感小记";
    note.value.body = "小记完整正文";
    note.value.rich = { version: 1, document: null, markdown: "小记完整正文" };
    note.dirty = false;
    note.web = { id: "note-catalog-1", title: "今日灵感小记", kbId: "kb-notes", folderId: "kb-notes-f", rev: 2 };

    host.rows.push(kb, doc, note);

    const network = vi.fn(async () => {
      throw new Error("should stay local");
    });
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. /api/docs/catalog：知识库文档剥离重型 content/blocks（与服务端契约一致），小记保留完整正文
    const catalogRes = await http.get("/api/docs/catalog");
    const catalogDoc = catalogRes.data.data.find((d: any) => d.id === "doc-catalog-heavy");
    const catalogNote = catalogRes.data.data.find((d: any) => d.id === "note-catalog-1");
    expect(catalogDoc).toMatchObject({
      id: "doc-catalog-heavy",
      title: "大型架构设计",
      kbId: "kb-catalog",
      folderId: "f1",
      rev: 3,
      tags: ["架构"],
      bodyLoaded: false,
      detailLoaded: false,
      blocks: [],
    });
    expect(catalogDoc.content).toBeUndefined();
    expect(catalogNote).toMatchObject({
      id: "note-catalog-1",
      bodyLoaded: true,
      detailLoaded: true,
      content: { markdown: "小记完整正文" },
    });

    // 2. 打开单篇文档 /api/docs/:id：0ms 本地返回完整正文与 Tiptap JSON
    const detailRes = await http.get("/api/docs/doc-catalog-heavy");
    expect(detailRes.data.data.bodyLoaded).toBe(true);
    expect(detailRes.data.data.detailLoaded).toBe(true);
    expect(detailRes.data.data.content.markdown).toBe("很长的知识库正文");
    expect(detailRes.data.data.content.document.type).toBe("doc");

    // 3. 全局搜索快照 /api/docs：仍本地返回全部完整正文
    const searchRes = await http.get("/api/docs");
    const searchDoc = searchRes.data.data.find((d: any) => d.id === "doc-catalog-heavy");
    expect(searchDoc.bodyLoaded).toBe(true);
    expect(searchDoc.content.markdown).toBe("很长的知识库正文");

    // 4. 工作区首屏预览同样不把知识库文档完整 AST 注入前端响应式池
    const preview = localPreview(host.rows, "m1", "workspace", true);
    const previewDoc = preview.docs.find((d: any) => d.id === "doc-catalog-heavy");
    expect(previewDoc).toBeDefined();
    expect(previewDoc!.bodyLoaded).toBe(false);
    expect(previewDoc!.content).toBeUndefined();
    expect(network).not.toHaveBeenCalled();
  });

  it("瘦身草图/归档目录列表、按需水合延迟正文/写前水合、searchDocs 叠加脏改与在线 GET 单飞去重", async () => {
    const { host } = makeHost(true);
    const fullDoc: Row = {
      key: "doc-key-1",
      deadline: 0,
      files: [{ name: "a.png", hash: "h1", path: "/api/images/img1/raw" }],
      value: {
        id: "doc-def-1",
        kind: "doc",
        title: "延迟文档",
        body: "完整正文 /api/images/inline2/raw",
        parent: "kb-1",
        folder: "f1",
        shared: false,
        version: "2:false:f1",
        rich: { version: 1, document: { type: "doc", content: [] }, markdown: "完整正文 /api/images/inline2/raw" },
      },
      base: {
        id: "doc-def-1",
        kind: "doc",
        title: "延迟文档",
        body: "完整正文 /api/images/inline2/raw",
        parent: "kb-1",
        folder: "f1",
        shared: false,
        version: "2:false:f1",
        rich: { version: 1, document: null, markdown: "完整正文 /api/images/inline2/raw" },
      },
      web: {
        id: "doc-def-1",
        rev: 2,
        archived: false,
        content: { version: 1, document: null, markdown: "完整正文 /api/images/inline2/raw" },
        blocks: [{ p: "完整正文" }],
      },
    };
    const fullDrawing: Row = {
      key: "drw-key-1",
      deadline: 0,
      files: [],
      value: {
        id: "drw-def-1",
        kind: "drawing",
        title: "延迟画板",
        body: EMPTY_DRAWIO_SCENE,
        engine: "drawio",
        shared: false,
        version: "3:false:",
      },
      base: {
        id: "drw-def-1",
        kind: "drawing",
        title: "延迟画板",
        body: EMPTY_DRAWIO_SCENE,
        engine: "drawio",
        shared: false,
        version: "3:false:",
      },
      web: { id: "drw-def-1", engine: "drawio", revision: 3, sceneJson: EMPTY_DRAWIO_SCENE },
    };
    const archivedDoc: Row = {
      key: "doc-arch-1",
      deadline: 0,
      files: [],
      value: {
        id: "doc-arch",
        kind: "doc",
        title: "归档文档",
        body: "不应出现在 catalog",
        parent: "kb-1",
        folder: "f1",
        shared: false,
        version: "1:false:f1",
        rich: { version: 1, document: { type: "doc", content: [] }, markdown: "不应出现在 catalog" },
      },
      web: { id: "doc-arch", rev: 1, archived: true },
    };
    const dirtyNote: Row = {
      key: "note-dirty",
      deadline: 0,
      dirty: true,
      files: [],
      value: {
        id: "note-local",
        kind: "note",
        title: "脏改小记",
        body: "最新本地修改",
        shared: false,
      },
      web: { id: "note-local", rev: 1 },
    };

    const slimDoc = dehydrateCleanRow(fullDoc);
    const slimDrawing = dehydrateCleanRow(fullDrawing);
    expect(slimDoc.bodyDeferred).toBe(true);
    expect(slimDrawing.bodyDeferred).toBe(true);
    expect(references(slimDoc)).toEqual(["/api/images/inline2/raw"]);

    const disk = new Map<string, Row>([
      [fullDoc.key, clone(fullDoc)],
      [fullDrawing.key, clone(fullDrawing)],
    ]);
    const replaceSpy = vi.fn((hydrated: Row) => {
      const idx = host.rows.findIndex((r) => r.key === hydrated.key);
      if (idx >= 0) host.rows[idx] = hydrated;
    });
    host.rows.push(slimDoc, slimDrawing, archivedDoc, dirtyNote);
    host.hydrateRow = vi.fn(async (key: string) => (disk.has(key) ? clone(disk.get(key)!) : null));
    host.replaceHydratedRow = replaceSpy;
    host.readSearchDocs = vi.fn(async () => [
      { id: "doc-def-1", title: "延迟文档", content: { version: 1, document: null, markdown: "全文索引" }, bodyLoaded: true, detailLoaded: false },
      { id: "doc-arch", title: "归档文档", content: { version: 1, document: null, markdown: "旧归档" }, bodyLoaded: true, detailLoaded: false },
    ]);

    let onlineCalls = 0;
    const network = vi.fn(async (config: any) => {
      onlineCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return {
        data: { code: 0, message: "success", data: { call: onlineCalls, url: config.url } },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    });
    const http = axios.create();
    installTransport(http, host, network as any);

    // 1. /api/drawings 列表剔除 sceneJson
    const drawingsList = await http.get("/api/drawings");
    expect(drawingsList.data.data[0].id).toBe("drw-def-1");
    expect(drawingsList.data.data[0].sceneJson).toBeUndefined();
    expect(drawingsList.data.data[0].engine).toBe("drawio");

    // 2. /api/docs/:id 与 /api/drawings/:id 按需水合，不污染 host.rows
    const singleDoc = await http.get("/api/docs/doc-def-1");
    expect(singleDoc.data.data.bodyLoaded).toBe(true);
    expect(singleDoc.data.data.content.markdown).toBe("完整正文 /api/images/inline2/raw");
    expect(host.rows.find((r) => r.key === "doc-key-1")?.bodyDeferred).toBe(true);

    const singleDrw = await http.get("/api/drawings/drw-def-1");
    expect(singleDrw.data.data.sceneJson).toBe(EMPTY_DRAWIO_SCENE);
    expect(host.rows.find((r) => r.key === "drw-key-1")?.bodyDeferred).toBe(true);

    // 3. 离线回退 /api/docs/archived?kbId=kb-1&catalog=true 剥离 content/blocks
    host.offline = true;
    const archRes = await http.get("/api/docs/archived?kbId=kb-1&catalog=true");
    host.offline = false;
    expect(archRes.data.data).toHaveLength(1);
    expect(archRes.data.data[0].bodyLoaded).toBe(false);
    expect(archRes.data.data[0].content).toBeUndefined();

    // 4. /api/docs 全局搜索调用 readSearchDocs 并叠加本地脏改、剔除已归档
    const searchRes = await http.get("/api/docs");
    const ids = searchRes.data.data.map((d: any) => d.id);
    expect(ids).toContain("doc-def-1");
    expect(ids).toContain("note-local");
    expect(ids).not.toContain("doc-arch");
    expect(searchRes.data.data.find((d: any) => d.id === "note-local").content.markdown).toBe("最新本地修改");

    // 5. 写前水合：PATCH 文档 / PUT 画板 / 复制画板不会丢失正文/画布
    await http.patch("/api/docs/doc-def-1", { title: "延迟文档-已改", expectedRev: 2 });
    expect(replaceSpy).toHaveBeenCalled();
    expect(host.rows.find((r) => r.key === "doc-key-1")?.value.body).toBe("完整正文 /api/images/inline2/raw");

    await http.put("/api/drawings/drw-def-1", { title: "延迟画板-改名", revision: 3 });
    expect(host.rows.find((r) => r.key === "drw-key-1")?.value.body).toBe(EMPTY_DRAWIO_SCENE);

    // 6. 并发在线 GET 单飞去重且克隆返回体；bypass header 与 AbortSignal 绕过去重
    const [r1, r2] = await Promise.all([
      http.get("/api/conversations"),
      http.get("/api/conversations"),
    ]);
    expect(onlineCalls).toBe(1);
    r1.data.data.mutated = true;
    expect(r2.data.data.mutated).toBeUndefined();

    const controller = new AbortController();
    await Promise.all([
      http.get("/api/conversations", { headers: { "X-WAO-Bypass-Local-Cache": "1" } }),
      http.get("/api/conversations", { signal: controller.signal }),
    ]);
    expect(onlineCalls).toBe(3);
  });
});
