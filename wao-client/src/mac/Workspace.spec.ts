// @vitest-environment jsdom
import { mount, flushPromises } from "@vue/test-utils";
import { it, expect, vi, afterEach } from "vitest";
import Workspace from "./Workspace.vue";
import { clone, type Row } from "./sync";
const remote = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: remote,
  isTauri: () => false,
}));
afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
it("独立空间写入、锁定、重新打开、磁盘失败与重试", async () => {
  const data = new Map<string, Row>();
  let fail = false;
  remote.mockImplementation(async (_cmd: string, { action, args }) => {
    if (action === "open") return { profile: "local", online: false };
    if (action === "list") return clone([...data.values()]);
    if (action === "commit") {
      if (fail) throw Error("磁盘空间不足");
      for (const r of args.rows) data.set(r.key, clone(r));
    }
  });
  const view = mount(Workspace, {
    global: { stubs: { Editor: true, Canvas: true } },
  });
  const click = async (text: string) => {
    const btn = view.findAll("button").find((b) => b.text().includes(text));
    expect(btn, text).toBeTruthy();
    await btn!.trigger("click");
    await flushPromises();
  };
  await click("独立本地空间");
  await click("新建小记");
  await view.get(".title").setValue("断网记录");
  await flushPromises();
  expect(view.text()).toContain("已保存到本机");
  await click("切换账号");
  expect(view.text()).not.toContain("断网记录");
  await click("独立本地空间");
  expect((view.get(".title").element as HTMLInputElement).value).toBe(
    "断网记录",
  );
  fail = true;
  await view.get(".title").setValue("保留失败输入");
  await flushPromises();
  expect(view.text()).toContain("磁盘空间不足");
  expect([...data.values()][0].value.title).toBe("断网记录");
  fail = false;
  await click("重试");
  expect([...data.values()][0].value.title).toBe("保留失败输入");
  expect(remote.mock.calls.some(([, p]) => p.action.startsWith("sync/"))).toBe(
    false,
  );
  view.unmount();
});
