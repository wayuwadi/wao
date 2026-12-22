import { expect, it } from "vitest";
import {
  acknowledge,
  create,
  DRAWIO_SERVER_DROP_BLOCKED,
  EMPTY_DRAWIO_SCENE,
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
  row.value.body = "我的修改";
  row.files = [{ name: "草稿附件", hash: "hash" }];
  const [resolved] = reconcile([row], "doc", page);
  expect(resolved.value).toEqual(item);
  expect(resolved.copies?.[0]).toMatchObject({ value: row.value, files: row.files });
  expect(resolved.files).toEqual([]);
  expect(resolved.blocked).toBeUndefined();
  expect(resolved.dirty).toBeFalsy();
  expect(reconcile([resolved], "doc", page)[0].copies).toEqual(resolved.copies);
  expect(outgoing(resolved)).not.toHaveProperty("copies");
  const gone = { ...page, items: [], removed: [item.id] };
  expect(reconcile([row], "doc", gone)[0].deadline).toBe(-1);
  expect(reconcile([resolved], "doc", gone)[0].purge).toBe(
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

it("忽略代码块与行内代码中的示例附件路径，仍准确提取正文和富文本图片引用", async () => {
  const { references } = await import("./attachments");
  const note = create("note");
  note.value.body = [
    "示例 `GET /api/images/inline-code/raw`",
    "```md",
    "![示例](/api/images/fenced-code/raw)",
    "```",
    "真实图片：![图](/api/images/real-body/raw)",
  ].join("\n");
  note.value.rich = {
    version: 1,
    markdown: "`/api/images/inline-md/raw`\n~~~\n/api/images/tilde-code/raw\n~~~\n/api/images/real-md/raw",
    document: {
      type: "doc",
      content: [
        { type: "codeBlock", content: [{ type: "text", text: "/api/images/doc-codeblock/raw" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "/api/images/doc-codemarks/raw", marks: [{ type: "code" }] },
            { type: "image", attrs: { src: "/api/images/doc-image/raw" } },
          ],
        },
      ],
    },
  };
  expect(references(note)).toEqual([
    "/api/images/real-body/raw",
    "/api/images/real-md/raw",
    "/api/images/doc-image/raw",
  ]);
});

it("附件错误按永久/临时分级退避，达上限停止并支持忽略、恢复与陈旧清理", async () => {
  const {
    ASSET_BACKOFF_SECONDS,
    MAX_TRANSIENT_ASSET_ATTEMPTS,
    classifyAssetError,
    clearTransientFailures,
    parsePersistedFailures,
    planAttachments,
    pruneAssetFailures,
    recordAssetFailure,
    serializePersistedFailures,
  } = await import("./attachments");
  expect(classifyAssetError("附件不存在 (404)")).toEqual({
    permanent: true,
    reason: "远端附件不存在（可能已删除）",
  });
  expect(classifyAssetError("无权访问该附件 (403)")).toEqual({
    permanent: true,
    reason: "无权访问该附件",
  });
  expect(classifyAssetError("下载超时")).toEqual({
    permanent: false,
    reason: "下载超时",
  });

  const note = create("note");
  note.value.title = "带失效图的小记";
  const p404 = "/api/images/missing-404/raw";
  const pTimeout = "/api/images/slow-timeout/raw";
  note.value.body = `${p404} ${pTimeout}`;

  let failures = recordAssetFailure({}, p404, "附件不存在 (404)", 1000);
  expect(failures[p404].permanent).toBe(true);
  expect(failures[p404].nextRetryAt).toBe(0);

  for (let i = 0; i < ASSET_BACKOFF_SECONDS.length; i++) {
    failures = recordAssetFailure(failures, pTimeout, "下载超时", 1000);
    expect(failures[pTimeout].nextRetryAt).toBe(1000 + ASSET_BACKOFF_SECONDS[i]);
  }
  const planRetrying = planAttachments([note], [], failures, 1010);
  expect(planRetrying.due).toEqual([]);
  expect(planRetrying.failed).toHaveLength(1);
  expect(planRetrying.failed[0].sources[0]).toMatchObject({ kind: "note", title: "带失效图的小记" });
  expect(planRetrying.retrying).toHaveLength(1);

  const planDue = planAttachments([note], [], failures, 1000 + ASSET_BACKOFF_SECONDS[2]);
  expect(planDue.due.map(([p]) => p)).toEqual([pTimeout]);

  failures = recordAssetFailure(failures, pTimeout, "下载超时", 3000);
  expect(failures[pTimeout].attempts).toBe(MAX_TRANSIENT_ASSET_ATTEMPTS);
  expect(failures[pTimeout].nextRetryAt).toBe(0);

  const raw = serializePersistedFailures(failures);
  const restored = parsePersistedFailures(raw);
  expect(restored[p404]).toMatchObject({ permanent: true });
  expect(restored[pTimeout]).toMatchObject({ attempts: MAX_TRANSIENT_ASSET_ATTEMPTS, nextRetryAt: 0 });
  expect(parsePersistedFailures(undefined)).toEqual({});

  const ignored = { ...failures, [p404]: { ...failures[p404], ignored: true } };
  const planIgnored = planAttachments([note], [], ignored, 3000);
  expect(planIgnored.ignoredCount).toBe(1);
  expect(planIgnored.failed.map((x) => x.path)).toEqual([pTimeout]);

  const cleared = clearTransientFailures(ignored);
  expect(cleared[p404]).toBeDefined();
  expect(cleared[pTimeout]).toBeUndefined();

  const pruned = pruneAssetFailures(ignored, new Set([pTimeout]));
  expect(pruned[p404]).toBeUndefined();
  expect(pruned[pTimeout]).toBeDefined();
});

it("自动合并标题和富文本，按新基线重试，同一版本再次拒绝时保留副本", () => {
  const row = create("note");
  const base = { ...row.value, id: "n", version: "v1" };
  row.base = base;
  row.value = { ...base, title: "本机标题" };
  row.blocked = "版本冲突";
  const rich = { version: 1, document: { type: "doc" }, markdown: "新正文" };
  const remote = { ...base, rich, body: rich.markdown, version: "v2" };
  const page = { items: [remote], removed: [], more: false, total: 1, web: { n: { rev: 2 } } };
  const [merged] = reconcile([row], "note", page);
  expect(merged).toMatchObject({ base: remote, dirty: true, web: { rev: 2 } });
  expect(merged.blocked).toBeUndefined();
  expect(merged.copies).toBeUndefined();
  expect(outgoing(merged).value).toEqual({ ...remote, title: "本机标题" });
  const [rejected] = reconcile([{ ...merged, blocked: "版本冲突" }], "note", page);
  expect(rejected.dirty).toBeFalsy();
  expect(rejected.copies?.[0].value.title).toEqual("本机标题");
  const [same] = reconcile([{ ...row, value: remote }], "note", page);
  expect(same.dirty).toBeFalsy();
  expect(same.copies).toBeUndefined();
});

it("删除、共享变化和归属变化不能自动覆盖，冻结中的请求继续等待回执", () => {
  const base = { ...create("doc").value, id: "d", version: "v1", folder: "f" };
  const row = { ...create("doc"), base, value: { ...base, title: "修改" } };
  const page = { removed: [], more: false, total: 1 };
  const remote = { ...base, version: "v2", body: "新正文" };
  for (const item of [{ ...remote, shared: true }, { ...remote, folder: "g" }]) {
    const [saved] = reconcile([row], "doc", { ...page, items: [item] });
    expect(saved.value).toEqual(item);
    expect(saved.copies?.[0].value).toEqual(row.value);
  }
  const [saved] = reconcile([{ ...row, deleted: true }], "doc", { ...page, items: [remote] });
  expect(saved.copies?.[0].deleted).toBe(true);
  expect(saved.deleted).toBeFalsy();
  const flight = outgoing(row);
  const [waiting] = reconcile([{ ...row, flight }], "doc", { ...page, items: [remote] });
  expect(waiting.flight).toEqual(flight);
  expect(waiting.copies).toBeUndefined();
});

it("任务 409 冲突拉取时互不冲突字段自动三方合并，同字段冲突保留副本供提醒", () => {
  const base = {
    ...create("task").value,
    id: "t-merge",
    title: "原标题",
    body: "原正文",
    status: "待办",
    due: "2026-12-20",
    version: "ev1",
  };
  const localRow: Row = {
    ...create("task"),
    base,
    dirty: true,
    blocked: "版本冲突",
    value: { ...base, body: "我补充的正文", status: "已完成" },
    web: {
      id: "t-merge",
      title: "原标题",
      desc: "我补充的正文",
      status: "已完成",
      due: "2026-12-20",
      pr: "P2",
      owner: "m1",
      subs: [],
      editVersion: "ev1",
      subtaskVersion: "sv1",
      localOperation: "op-old",
    },
  };
  // 远端仅修改了截止日期和新增评论（与本地修改的 body/status 互不冲突）
  const remoteDisjoint = { ...base, due: "2026-12-25", version: "ev2" };
  const [merged] = reconcile([localRow], "task", {
    items: [remoteDisjoint],
    web: {
      "t-merge": {
        id: "t-merge",
        title: "原标题",
        desc: "原正文",
        status: "待办",
        due: "2026-12-25",
        pr: "P2",
        owner: "m1",
        subs: [],
        comments: [{ id: "c1", text: "远端评论" }],
        editVersion: "ev2",
        subtaskVersion: "sv1",
      },
    },
    removed: [],
    more: false,
    total: 1,
  });
  expect(merged.dirty).toBe(true);
  expect(merged.blocked).toBeUndefined();
  expect(merged.copies).toBeUndefined();
  expect(merged.value.body).toBe("我补充的正文");
  expect(merged.value.status).toBe("已完成");
  expect(merged.value.due).toBe("2026-12-25");
  expect(merged.web?.editVersion).toBe("ev2");
  expect(merged.web?.comments).toEqual([{ id: "c1", text: "远端评论" }]);
  expect(merged.web?.localOperation).not.toBe("op-old");

  // 远端与本地同时修改了正文 body（真实同字段冲突）-> 保留本地副本 copies
  const remoteConflict = { ...base, body: "别人改的正文", version: "ev3" };
  const [conflicted] = reconcile([localRow], "task", {
    items: [remoteConflict],
    web: {
      "t-merge": {
        id: "t-merge",
        title: "原标题",
        desc: "别人改的正文",
        status: "待办",
        due: "2026-12-20",
        pr: "P2",
        owner: "m1",
        subs: [],
        editVersion: "ev3",
        subtaskVersion: "sv1",
      },
    },
    removed: [],
    more: false,
    total: 1,
  });
  expect(conflicted.dirty).toBeFalsy();
  expect(conflicted.value.body).toBe("别人改的正文");
  expect(conflicted.copies).toHaveLength(1);
  expect(conflicted.copies?.[0].value.body).toBe("我补充的正文");
});

it("create 与 reconcile 完整支持 drawio 引擎默认空场景、自定义场景及版本冲突副本保留", () => {
  const blank = create("drawing", undefined, { engine: "drawio" });
  expect(blank.value.engine).toBe("drawio");
  expect(blank.web?.engine).toBe("drawio");
  expect(blank.value.body).toBe(EMPTY_DRAWIO_SCENE);

  const customScene = EMPTY_DRAWIO_SCENE.replace("Page-1", "架构页");
  const custom = create("drawing", undefined, { engine: "drawio", sceneJson: customScene });
  expect(custom.value.body).toBe(customScene);
  expect(outgoing(custom).value.engine).toBe("drawio");

  const base = { ...blank.value, id: "dr-dio-1", version: "v1", body: EMPTY_DRAWIO_SCENE };
  const localRow: Row = {
    ...blank,
    base,
    dirty: true,
    value: { ...base, body: customScene },
    web: { id: "dr-dio-1", engine: "drawio", revision: 2 },
  };
  const remoteScene = EMPTY_DRAWIO_SCENE.replace("Page-1", "他人修改页");
  const [conflicted] = reconcile([localRow], "drawing", {
    items: [{ ...base, body: remoteScene, version: "v2" }],
    web: { "dr-dio-1": { id: "dr-dio-1", revision: 2 } },
    removed: [],
    more: false,
    total: 1,
  });
  expect(conflicted.dirty).toBeFalsy();
  expect(conflicted.value.engine).toBe("drawio");
  expect(conflicted.web?.engine).toBe("drawio");
  expect(conflicted.value.body).toBe(remoteScene);
  expect(conflicted.copies).toHaveLength(1);
  expect(conflicted.copies?.[0].value.body).toBe(customScene);
});

it("acknowledge 拦截旧版服务端静默丢弃 Draw.io 更新，避免后续 sync/pull 覆写清空本机图形", () => {
  const baseScene = EMPTY_DRAWIO_SCENE;
  const editedScene = EMPTY_DRAWIO_SCENE.replace("Page-1", "SAP架构图");
  const base = {
    id: "dr-old-srv",
    kind: "drawing" as const,
    title: "未命名草图",
    body: baseScene,
    engine: "drawio" as const,
    shared: false,
    version: "v1-same",
  };
  const row: Row = {
    key: "k-old-srv",
    base,
    value: { ...base, body: editedScene },
    web: { id: "dr-old-srv", engine: "drawio", revision: 2 },
    dirty: true,
    files: [],
    deadline: 0,
  };
  const flight = outgoing(row);
  const [acked] = acknowledge([row], { ...row, flight }, {
    operation: flight.operation,
    id: "dr-old-srv",
    version: "v1-same",
  });
  expect(acked.dirty).toBe(true);
  expect(acked.refresh).toBeFalsy();
  expect(acked.blocked).toBe(DRAWIO_SERVER_DROP_BLOCKED);
  expect(acked.value.body).toBe(editedScene);

  // 仅 <mxfile> 易变属性变化时服务端返回同一 version 属于合法空操作，不应误拦
  const volatileOnlyScene = baseScene.replace(
    'host=\\"wao\\"',
    'host=\\"tauri.localhost\\" modified=\\"2026-12-22T06:45:00Z\\" etag=\\"e1\\" version=\\"33.0.7\\"',
  );
  const volatileRow: Row = { ...row, value: { ...base, body: volatileOnlyScene } };
  const volatileFlight = outgoing(volatileRow);
  const [volatileAcked] = acknowledge([volatileRow], { ...volatileRow, flight: volatileFlight }, {
    operation: volatileFlight.operation,
    id: "dr-old-srv",
    version: "v1-same",
  });
  expect(volatileAcked.dirty).toBe(false);
  expect(volatileAcked.blocked).toBeUndefined();
});
