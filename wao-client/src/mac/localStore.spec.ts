import { describe, expect, it, vi } from "vitest";
import { createLocalStore, type LocalStoreBridge, type OutboxItem } from "./localStore";

function memoryBridge() {
  const cache: Record<string, { payload: unknown; updatedAt: number }> = {};
  let outbox: OutboxItem[] = [];
  const bridge: LocalStoreBridge = {
    async putCache(entries) {
      for (const e of entries) cache[e.key] = { payload: e.payload, updatedAt: e.updatedAt };
    },
    async deleteCache(keys) {
      for (const k of keys) delete cache[k];
    },
    async enqueueOutbox(item) {
      const full: OutboxItem = { ...item, attempts: 0, lastError: null };
      const idx = outbox.findIndex((o) => o.id === item.id);
      if (idx >= 0) outbox[idx] = full;
      else outbox.push(full);
    },
    async removeOutbox(ids) {
      const set = new Set(ids);
      outbox = outbox.filter((o) => !set.has(o.id));
    },
    async failOutbox(id, error) {
      outbox = outbox.map((o) =>
        o.id === id ? { ...o, attempts: o.attempts + 1, lastError: error } : o,
      );
    },
  };
  return { bridge, cache, getOutbox: () => outbox };
}

describe("localStore", () => {
  it("支持知识库分组、收藏、小记标签、任务标签与模板、草图分组与素材库的本地读写", async () => {
    const { bridge } = memoryBridge();
    const store = createLocalStore(bridge);
    store.hydrate(
      {
        "kb-groups": { payload: [{ id: "g1", name: "默认" }], updatedAt: 1 },
        favorites: { payload: [], updatedAt: 1 },
        "note-tags": { payload: ["灵感"], updatedAt: 1 },
        "task-labels": { payload: [], updatedAt: 1 },
        "task-templates": { payload: [], updatedAt: 1 },
        "drawings:groups": { payload: { groups: [], assignments: [], order: [], revision: 1 }, updatedAt: 1 },
        "drawings:library": { payload: [], updatedAt: 1 },
      },
      [],
    );

    const gRes = await store.writeRoute("post", "/api/kb-groups", "", { name: "技术" });
    expect((gRes.data as { name: string }).name).toBe("技术");
    expect((store.readRoute("/api/kb-groups") as Array<{ name: string }>).map((g) => g.name)).toEqual([
      "默认",
      "技术",
    ]);

    await store.writeRoute("put", "/api/favorites/doc/d1", "", {});
    expect(store.readRoute("/api/favorites")).toHaveLength(1);
    await store.writeRoute("delete", "/api/favorites/doc/d1", "", {});
    expect(store.readRoute("/api/favorites")).toEqual([]);

    await store.writeRoute("post", "/api/docs/note-tags", "", { name: "复盘" });
    expect(store.readRoute("/api/docs/note-tags")).toEqual(["灵感", "复盘"]);
    await store.writeRoute("delete", "/api/docs/note-tags", "name=%E7%81%B5%E6%84%9F", {});
    expect(store.readRoute("/api/docs/note-tags")).toEqual(["复盘"]);

    await store.writeRoute("put", "/api/task-labels/t1", "", {
      taskId: "t1",
      subId: "",
      revision: 0,
      tags: ["高优"],
    });
    await store.writeRoute("put", "/api/task-labels/t1", "", {
      taskId: "t1",
      subId: "",
      revision: 1,
      tags: ["高优", "本地"],
    });
    expect(store.readRoute("/api/task-labels")).toEqual([
      { taskId: "t1", subId: "", revision: 2, tags: ["高优", "本地"] },
    ]);

    await store.writeRoute("put", "/api/task-templates/tpl1", "", {
      accountId: "a1",
      content: { name: "模板", title: "周报", description: "", steps: [] },
    });
    expect(store.readRoute("/api/task-templates")).toHaveLength(1);
    await store.writeRoute("delete", "/api/task-templates/tpl1", "", {}, { "X-WAO-Account-Id": "a1" });
    expect(store.readRoute("/api/task-templates")).toEqual([]);

    const dg = await store.writeRoute("post", "/api/drawings/groups", "", { name: "架构" });
    const dgId = (dg.data as { id: string }).id;
    const dgKeep = await store.writeRoute("post", "/api/drawings/groups", "", { name: "保留" });
    const dgKeepId = (dgKeep.data as { id: string }).id;
    await store.writeRoute("put", "/api/drawings/dr1/group", "", { groupId: dgId });
    await store.writeRoute("put", "/api/drawings/dr2/group", "", { groupId: dgKeepId });
    await store.writeRoute("put", "/api/drawings/order", "", { order: [`g:${dgId}`, `g:${dgKeepId}`, "f:dr1"], revision: 1 });
    await store.writeRoute("patch", "/api/drawings/library", "", {
      upsert: [{ id: "lib1", elements: [] }],
      remove: [],
    });
    expect((store.readRoute("/api/drawings/groups") as { order: string[]; revision: number }).order).toEqual([`g:${dgId}`, `g:${dgKeepId}`, "f:dr1"]);
    expect(store.readRoute("/api/drawings/library")).toHaveLength(1);

    // 删除草图分组：保留画板且移至未分组，清理排序键，拒绝虚拟分组
    await expect(store.writeRoute("delete", "/api/drawings/groups/__all__", "", {})).rejects.toThrow("系统默认分组不可删除");
    await expect(store.writeRoute("delete", "/api/drawings/groups/__ungrouped__", "", {})).rejects.toThrow("系统默认分组不可删除");
    await store.writeRoute("delete", `/api/drawings/groups/${dgId}`, "", {});
    const afterDelete = store.readRoute("/api/drawings/groups") as {
      groups: Array<{ id: string; name: string }>;
      assignments: Array<{ fileId: string; groupId: string }>;
      order: string[];
    };
    expect(afterDelete.groups).toEqual([{ id: dgKeepId, name: "保留" }]);
    expect(afterDelete.assignments).toEqual([{ fileId: "dr2", groupId: dgKeepId }]);
    expect(afterDelete.order).toEqual([`g:${dgKeepId}`, "f:dr1"]);

    // coalesceKey 幂等合并：两次 task-labels 合并为一条，两次 favorites 合并为一条
    const outbox = store.getOutbox();
    expect(outbox.filter((o) => o.path === "/api/task-labels/t1")).toHaveLength(1);
    expect(outbox.filter((o) => o.path === "/api/favorites/doc/d1")).toHaveLength(1);
    expect(outbox.filter((o) => o.method === "delete" && o.path === `/api/drawings/groups/${dgId}`)).toHaveLength(1);
  });

  it("支持日程本地区间查询、重复展开、单次修改与撤销，以及资料库路径清理", async () => {
    const { bridge } = memoryBridge();
    const store = createLocalStore(bridge);
    store.hydrate(
      {
        "calendar:agenda": { payload: { items: [], ranges: [{ from: "2026-12-01", to: "2026-12-31" }] }, updatedAt: 1 },
        "files:list": { payload: [{ id: "f1", name: "a.pdf", projectId: "p1" }, { id: "f2", name: "b.pdf", projectId: null }], updatedAt: 1 },
        "images:list": { payload: [{ id: "i1", name: "1.png", projectId: "p1" }], updatedAt: 1 },
      },
      [],
    );

    const saved = await store.writeRoute("put", "/api/calendar/agenda/ev1", "", {
      id: "ev1",
      revision: 0,
      occurrence: "2026-12-10",
      part: 0,
      changeId: "c1",
      action: "SAVE",
      future: true,
      entry: {
        title: "每日站会",
        start: "2026-12-10T09:30",
        end: "2026-12-10T10:00",
        allDay: false,
        location: "",
        notes: "",
        repeat: "DAILY",
        until: "2026-12-12",
        remind: null,
      },
    });
    expect(saved.data).toEqual({ id: "ev1", revision: 1 });
    const rangeItems = store.readRoute("/api/calendar/agenda", "from=2026-12-10&to=2026-12-12") as Array<{ occurrence: string }>;
    expect(rangeItems.map((i) => i.occurrence)).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
    // 超出缓存区间在线返回 undefined，离线仍返回本地匹配项
    expect(store.readRoute("/api/calendar/agenda", "from=2027-02-01&to=2027-02-28")).toBeUndefined();
    expect(store.readRoute("/api/calendar/agenda", "from=2026-12-10&to=2026-12-12", { offline: true })).toHaveLength(3);

    await store.writeRoute("put", "/api/calendar/agenda/ev1", "", {
      id: "ev1",
      revision: 1,
      occurrence: "2026-12-11",
      part: 0,
      changeId: "c2",
      action: "DELETE",
      future: false,
      entry: {} as never,
    });
    expect((store.readRoute("/api/calendar/agenda", "from=2026-12-10&to=2026-12-12") as Array<{ occurrence: string }>).map((i) => i.occurrence)).toEqual([
      "2026-12-10",
      "2026-12-12",
    ]);

    await store.writeRoute("put", "/api/calendar/agenda/ev1", "", {
      id: "ev1",
      revision: 2,
      occurrence: "2026-12-11",
      part: 0,
      changeId: "c3",
      action: "UNDO",
      future: false,
      entry: {} as never,
    });
    expect((store.readRoute("/api/calendar/agenda", "from=2026-12-10&to=2026-12-12") as unknown[])).toHaveLength(3);

    expect(store.readRoute("/api/files", "projectId=p1")).toHaveLength(1);
    const delImg = await store.writeRoute("delete", "/api/images/i1", "", {});
    expect(delImg.evictedMediaPaths).toEqual(["/api/images/i1/raw", "/api/images/i1/preview"]);
    expect(store.readRoute("/api/images")).toEqual([]);
  });

  it("支持密码本离线建组建条目、本地 reveal 与 idAliases 顺序重放", async () => {
    const { bridge } = memoryBridge();
    const store = createLocalStore(bridge);
    store.hydrate({ "vault:groups": { payload: [], updatedAt: 1 } }, []);

    const g = await store.writeRoute("post", "/api/vault/groups", "", { name: "个人" });
    const localGroupId = (g.data as { id: string }).id;
    const item = await store.writeRoute("post", "/api/vault/items", "", {
      groupId: localGroupId,
      name: "GitHub",
      user: "wage",
      secret: "s3cr3t",
    });
    const localItemId = (item.data as { id: string }).id;

    const revealed = await store.writeRoute("post", `/api/vault/items/${localItemId}/reveal`, "", {});
    expect(revealed).toEqual({ handled: true, data: { secret: "s3cr3t" } });

    await store.writeRoute("patch", `/api/vault/items/${localItemId}`, "", { note: "补充备注" });

    const sent: Array<{ method: string; url: string; body: unknown }> = [];
    const summary = await store.replay(async (req) => {
      sent.push(req);
      if (req.method === "post" && req.url === "/api/vault/groups") {
        return { status: 200, data: { code: 0, data: { id: "real-g1", group: "个人", items: [] } } };
      }
      if (req.method === "post" && req.url === "/api/vault/items") {
        return { status: 200, data: { code: 0, data: { id: "real-it1", name: "GitHub" } } };
      }
      return { status: 200, data: { code: 0, data: { id: "real-it1" } } };
    });

    expect(summary.synced).toBe(3);
    expect(summary.failed).toBe(0);
    expect(store.outboxCount()).toBe(0);
    expect(sent[1].body).toMatchObject({ groupId: "real-g1", name: "GitHub" });
    expect(sent[2].url).toBe("/api/vault/items/real-it1");
    // 密码明文已迁移到真实 ID 下
    expect(await store.writeRoute("post", "/api/vault/items/real-it1/reveal", "", {})).toEqual({
      handled: true,
      data: { secret: "s3cr3t" },
    });
  });

  it("持久性错误跳过并记录失败信息，瞬时网络错误中止本轮等待重试", async () => {
    const { bridge } = memoryBridge();
    const store = createLocalStore(bridge);
    store.hydrate({}, []);
    await store.enqueue({ domain: "knowledge", method: "patch", path: "/api/kb-groups/g1", body: { name: "A" } });
    await store.enqueue({ domain: "vault", method: "delete", path: "/api/vault/items/missing" });
    await store.enqueue({ domain: "calendar", method: "put", path: "/api/calendar/agenda/ev1", body: {} });

    const summary = await store.replay(async (req) => {
      if (req.url === "/api/kb-groups/g1") {
        return { status: 409, data: { code: 409, message: "名称冲突" } };
      }
      if (req.method === "delete") {
        return { status: 404, data: { code: 404, message: "不存在" } };
      }
      throw new Error("network timeout");
    });

    expect(summary.synced).toBe(1); // 404 on DELETE is treated as already deleted
    expect(summary.failed).toBe(2);
    expect(summary.stopped).toBe(true);
    const remaining = store.getOutbox();
    expect(remaining.map((r) => r.path)).toEqual(["/api/kb-groups/g1", "/api/calendar/agenda/ev1"]);
    expect(remaining[0].lastError).toBe("名称冲突");
    expect(remaining[1].lastError).toBe("network timeout");
  });

  it("getUpdatedAt 返回时间戳且 setManyIfChanged 跳过未变化载荷的 IPC 写入", async () => {
    const { bridge } = memoryBridge();
    const putCache = vi.spyOn(bridge, "putCache");
    const store = createLocalStore(bridge);
    store.hydrate(
      {
        "kb-groups": { payload: [{ id: "g1", name: "常用" }], updatedAt: 100 },
        areas: { payload: [{ id: "a1", name: "工作" }], updatedAt: 100 },
      },
      [],
    );

    expect(store.getUpdatedAt("kb-groups")).toBe(100);
    expect(store.getUpdatedAt("missing")).toBeUndefined();

    // 载荷完全相同：不触发 putCache IPC，但更新内存 updatedAt
    const unchangedCount = await store.setManyIfChanged([
      { key: "kb-groups", payload: [{ id: "g1", name: "常用" }], updatedAt: 250 },
      { key: "areas", payload: [{ id: "a1", name: "工作" }], updatedAt: 250 },
    ]);
    expect(unchangedCount).toBe(0);
    expect(putCache).not.toHaveBeenCalled();
    expect(store.getUpdatedAt("kb-groups")).toBe(250);

    // 仅变化项触发 putCache IPC
    const changedCount = await store.setManyIfChanged([
      { key: "kb-groups", payload: [{ id: "g1", name: "常用" }], updatedAt: 300 },
      { key: "areas", payload: [{ id: "a1", name: "生活" }], updatedAt: 300 },
    ]);
    expect(changedCount).toBe(1);
    expect(putCache).toHaveBeenCalledTimes(1);
    expect(putCache).toHaveBeenCalledWith([
      { key: "areas", payload: [{ id: "a1", name: "生活" }], updatedAt: 300 },
    ]);
    expect(store.getUpdatedAt("areas")).toBe(300);
  });
});
