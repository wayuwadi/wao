import { expect, it } from "vitest";
import {
  acknowledge,
  create,
  outgoing,
  reconcile,
  clone,
  type Row,
} from "./sync";
it("重发同一快照，旧回执不得覆盖后续输入", () => {
  const row = create("note");
  row.flight = outgoing(row);
  row.value.body = "第二次输入";
  expect(outgoing(row).value.body).toBe("");
  const [saved] = acknowledge([], row, {
    id: "server",
    version: "1",
    operation: row.flight.operation,
  });
  expect(saved.value.body).toBe("第二次输入");
  expect(saved.dirty).toBe(true);
  expect(saved.base?.body).toBe("");
});
it("新建知识库后在同一事务重定向离线文档", () => {
  const row = create("kb"),
    child = create("doc", row);
  row.flight = outgoing(row);
  const [, doc] = acknowledge([child], row, {
    id: "server",
    folder: "f",
    version: "1",
    operation: row.flight.operation,
  });
  expect(doc.value).toMatchObject({ parent: "server", folder: "f" });
});
it("撤权清缓存并隔离共享草稿，文档冲突保留两份", () => {
  const row: Row = create("doc");
  row.value.shared = true;
  row.deadline = 100;
  row.base = clone({ ...row.value, version: "1" });
  const item = { ...row.value, version: "2", body: "对方的修改" };
  const page = { items: [item], removed: [], more: false, total: 1 };
  expect(reconcile([row], "doc", page)[0].conflict).toEqual(item);
  const gone = { ...page, items: [], removed: [item.id] };
  expect(reconcile([row], "doc", gone)[0].deadline).toBe(-1);
  expect(reconcile([{ ...row, dirty: false }], "doc", gone)[0].purge).toBe(
    true,
  );
});
it("离线子任务在项目和父任务分配编号后保留两级归属", () => {
  const p = create("project"),
    t = create("task", p),
    child = create("task", t);
  p.flight = outgoing(p);
  const [, parent, sub] = acknowledge([t, child], p, {
    id: "p",
    version: "1",
    operation: p.flight.operation,
  });
  parent.flight = outgoing(parent);
  const [, saved] = acknowledge([sub], parent, {
    id: "t",
    version: "1",
    operation: parent.flight.operation,
  });
  expect(saved.value).toMatchObject({ parent: "p", folder: "t" });
});
it("共享授权重新验证后保留本机过期待同步草稿", () => {
  const row = create("doc");
  row.base = { ...row.value, version: "1", shared: true };
  row.value.body = "离线草稿";
  row.deadline = -1;
  const [saved] = reconcile([], "doc", {
    items: [row.base],
    renewed: [row],
    removed: [],
    more: false,
    total: 1,
  });
  expect(saved.value.body).toBe("离线草稿");
  expect(saved.deadline).toBeGreaterThan(Date.now() / 1000);
});

it("同步页保留真实任务字段，撤权移除同一行的网页数据", () => {
  const item = {
    ...create("task").value,
    id: "t",
    version: "v1",
    shared: true,
  };
  const web = {
    t: { id: "t", pr: "P0", editVersion: "1", subs: [{ text: "子任务" }] },
  };
  const rows = reconcile([], "task", {
    items: [item],
    web,
    removed: [],
    more: false,
    total: 1,
  });
  expect(rows[0].web).toEqual(web.t);
  expect(
    reconcile(rows, "task", {
      items: [],
      web: {},
      removed: ["t"],
      more: false,
      total: 0,
    })[0].purge,
  ).toBe(true);
});
it("超时重放原任务快照，迟到回执只推进版本且不覆盖离线新修改", async () => {
  const { taskEnvelope, taskSaved } = await import("./sync");
  const row = create("task");
  row.value.id = "t";
  row.web = { id: "t", pr: "P0", localOperation: "first", title: "初稿" };
  row.taskFlight = taskEnvelope(row);
  row.web.title = "后续";
  row.web.localOperation = "next";
  expect(taskEnvelope(row)).toMatchObject({
    operation: "first",
    task: { title: "初稿", pr: "P0" },
  });
  const later = taskSaved(row, {
    id: "t",
    title: "初稿",
    editVersion: "version1",
  });
  expect(later.dirty).toBe(true);
  expect(taskEnvelope(later)).toMatchObject({
    operation: "next",
    task: { title: "后续", editVersion: "version1" },
  });
  expect(() => taskSaved(row, { id: "different", editVersion: "v" })).toThrow();
});

it("相同图片只拉取一次，失败项下轮保留，过期、删除或已落库的引用不再下载", async () => {
  const { attachmentQueue } = await import("./attachments");
  const first = create("doc"),
    second = create("note");
  const path = "/api/images/image-a/raw";
  first.value.body = second.value.body =
    path + " " + path + " /api/files/f/download";
  first.value.parent = "library";
  const rows = [
    first,
    second,
    { ...first, key: "expired", deadline: 1 },
    { ...first, key: "deleted", deleted: true },
  ];
  expect([...attachmentQueue(rows, [])]).toEqual([
    [path, [first.key, second.key]],
  ]);
  expect(attachmentQueue(rows, ["library"]).size).toBe(2);
  first.files.push({ path, name: "a", hash: "hash" });
  expect(attachmentQueue(rows, []).get(path)).toEqual([second.key]);
  second.files.push({ path, name: "a", hash: "hash" });
  expect(attachmentQueue(rows, []).size).toBe(0);
});
