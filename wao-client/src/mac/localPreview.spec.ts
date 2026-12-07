import { expect, it } from "vitest";
import { reactive } from "vue";
import { localPreview } from "./transport";
import { references } from "./attachments";
import { create, seconds, type Row } from "./sync";

function saved(kind: "task" | "note"): Row {
  const row = create(kind);
  row.value.version = "v1";
  row.value.body = "正文";
  row.base = { ...row.value };
  row.dirty = false;
  row.web = { id: row.value.id, author: "m", rev: 2, editVersion: "v1", subs: [{ text: "子任务" }] };
  return row;
}
it("只预览当前用户有权读取的已同步个人小记", () => {
  const note = saved("note");
  const rows = [note, { ...note, dirty: true }, { ...note, deleted: true },
    { ...note, deadline: seconds() - 1 }, { ...note, blocked: "撤权" }, { ...note, refresh: true },
    { ...note, web: { ...note.web, author: "other" } }, { ...note, web: undefined }];
  expect(localPreview(reactive(rows), "m", "notes").notes).toMatchObject([
    { id: note.value.id, kbId: "kb-notes", rev: 2, detailLoaded: false, content: { markdown: "正文" } },
  ]);
  expect(localPreview(rows, "other-user", "notes").notes).toEqual([]);
});
it("任务预览与同步副本隔离，共享授权失效后不再预览", () => {
  const task = saved("task");
  task.value.shared = true;
  expect(localPreview([task], "m", "workspace").tasks).toHaveLength(0);
  task.deadline = seconds() + 60;
  localPreview(reactive([task]), "m", "workspace").tasks[0]!.subs[0].text = "编辑";
  expect(task.web!.subs[0].text).toBe("子任务");
  task.deadline = seconds() - 1;
  expect(localPreview([task], "m", "workspace").tasks).toHaveLength(0);
});
it("同一版本的附件扫描复用路径，仍按最新下载和草稿状态计算", () => {
  const row = saved("note");
  row.value.body = "/api/images/a/raw";
  expect(references(row)).toEqual([row.value.body]);
  row.files.push({ name: "a", hash: "h", path: row.value.body });
  expect(references(row)).toEqual([]);
  row.dirty = true;
  row.value.body = "/api/images/b/raw";
  expect(references(row)).toEqual([row.value.body]);
});
