import { reactive } from "vue";
import { relaunch } from "@tauri-apps/plugin-process";

type Release = { version: string; notes?: string };
export function autoUpdate(options: {
  online: () => boolean;
  prepare: () => Promise<Release | null>;
  save: () => Promise<boolean>;
  install: () => Promise<void>;
}) {
  const state = reactive({
    phase: "idle" as "idle" | "checking" | "ready" | "installing" | "error",
    version: "",
    notes: "",
    message: "联网登录后会自动检查并下载签名更新",
  });
  let epoch = 0,
    next = 0;
  function reset() {
    epoch++;
    next = 0;
    Object.assign(state, {
      phase: "idle",
      version: "",
      notes: "",
      message: "联网登录后会自动检查并下载签名更新",
    });
  }
  async function check(manual = false) {
    if (
      !options.online() ||
      (!manual && Date.now() < next) ||
      !["idle", "error"].includes(state.phase)
    )
      return;
    const run = epoch;
    state.phase = "checking";
    state.message = "正在后台检查、下载并验证更新…";
    try {
      const release = await options.prepare();
      if (run !== epoch) return;
      next = Date.now() + 4 * 3600000;
      state.phase = release ? "ready" : "idle";
      state.version = release?.version || "";
      state.notes = release?.notes?.trim() || "";
      state.message = release
        ? "新版本已就绪 · " + release.version
        : "暂无可用更新";
    } catch {
      if (run !== epoch) return;
      next = Date.now() + 15 * 60000;
      state.phase = "error";
      state.message =
        "更新检查、下载或验签失败，将自动重试。当前版本可继续使用。";
    }
  }
  async function restart() {
    if (state.phase !== "ready") return;
    const run = epoch;
    state.phase = "installing";
    state.message = "正在保存工作内容…";
    let installing = false;
    try {
      if (!(await options.save())) throw Error();
      if (run !== epoch) return;
      installing = true;
      state.message = "正在安装更新…";
      await options.install();
      await relaunch();
    } catch {
      if (run !== epoch) return;
      state.phase = installing ? "error" : "ready";
      state.message = installing
        ? "升级未完成，请重新打开应用并检查版本"
        : "请等待保存、同步或备份完成后重试";
      if (installing) next = 0;
    }
  }
  return { state, reset, check, restart };
}
