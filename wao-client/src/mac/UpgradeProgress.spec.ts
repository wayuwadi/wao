// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { watch } from "vue";
import { relaunch } from "@tauri-apps/plugin-process";
import UpgradeProgress from "./UpgradeProgress.vue";
import { autoUpdate, type UpgradeStep } from "./autoUpdate";

vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));

it("每步只标记一个当前阶段，不预报未完成的步骤或百分比", async () => {
  const view = mount(UpgradeProgress, { props: { step: "wait", version: "2.0.1" } });
  expect(view.text()).toContain("2.0.1");
  const stages = [["wait", "同步", "等待同步和备份"], ["save", "保存", "保存工作内容"],
    ["install", "安装", "安装更新"], ["restart", "重启", "重新启动"]] as const;
  for (const [index, [step, label, message]] of stages.entries()) {
    await view.setProps({ step });
    expect(view.findAll('[aria-current="step"]').map(el => el.text())).toEqual([label]);
    expect(view.findAll("li.done")).toHaveLength(index);
    expect(view.get('[role="status"]').text()).toContain(message);
    expect(view.text()).not.toContain("%");
  }
  view.unmount();
});

it("等待或保存返回未完成时仍直接进入安装和重启，安装失败重试从同步开始且不重复安装", async () => {
  const install = vi.fn().mockRejectedValueOnce(Error("install failed")).mockResolvedValue(undefined);
  const u = autoUpdate({
    online: () => true, prepare: async () => ({ version: "2.0.1" }),
    wait: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    save: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true), install,
  });
  const steps: UpgradeStep[] = [];
  const stop = watch(() => [u.state.phase, u.state.step] as const, ([phase, step]) => {
    if (phase === "installing") steps.push(step);
  }, { flush: "sync" });
  await u.check();
  await u.restart();
  expect(steps.splice(0)).toEqual(["wait", "save", "install"]);
  expect(u.state.phase).toBe("ready");
  expect(install).toHaveBeenCalledOnce();
  expect(relaunch).not.toHaveBeenCalled();
  await Promise.all([u.restart(), u.restart()]);
  expect(steps).toEqual(["wait", "save", "install", "restart"]);
  expect(install).toHaveBeenCalledTimes(2);
  expect(relaunch).toHaveBeenCalledOnce();
  stop();
});
