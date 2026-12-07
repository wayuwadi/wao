import { reactive } from "vue";
import { relaunch } from "@tauri-apps/plugin-process";

type Release = { version: string; notes?: string };
export function autoUpdate(options: {
  online: () => boolean;
  prepareLocal?: () => Promise<Release | null>;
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
    next = 0,
    nextLocal = 0,
    checking = false;
  function reset() {
    epoch++;
    next = nextLocal = 0;
    checking = false;
    Object.assign(state, {
      phase: "idle",
      version: "",
      notes: "",
      message: "联网登录后会自动检查并下载签名更新",
    });
  }
  async function check(manual = false) {
    if (checking || !["idle", "error"].includes(state.phase)) return;
    const local = options.prepareLocal && (manual || Date.now() >= nextLocal);
    const remote = options.online() && (manual || Date.now() >= next);
    if (!local && !remote) return;
    const run = epoch;
    checking = true;
    if (manual || remote) {
      state.phase = "checking";
      state.message = "正在后台检查、下载并验证更新…";
    }
    try {
      let release: Release | null = null;
      let localFailed = false;
      if (local) {
        nextLocal = Date.now() + 60000;
        try {
          release = await options.prepareLocal!();
        } catch {
          if (run !== epoch) return;
          localFailed = true;
          // A damaged local package must not block the signed server channel.
          nextLocal = Date.now() + 15 * 60000;
        }
        if (run !== epoch) return;
      }
      if (!release && remote) {
        release = await options.prepare();
        if (run !== epoch) return;
        next = Date.now() + 4 * 3600000;
      }
      if (!release && localFailed) {
        state.phase = "error";
        state.message = "本机更新未通过校验，请重新准备更新包。当前版本可继续使用。";
        return;
      }
      if (!release && !remote && !manual) return;
      state.phase = release ? "ready" : "idle";
      state.version = release?.version || "";
      state.notes = release?.notes?.trim() || "";
      state.message = release
        ? "新版本已就绪 · " + release.version
        : "暂无可用更新";
    } catch {
      if (run !== epoch) return;
      if (remote) next = Date.now() + 15 * 60000;
      if (local) nextLocal = Date.now() + 15 * 60000;
      state.phase = "error";
      state.message =
        "更新检查、下载或验签失败，将自动重试。当前版本可继续使用。";
    } finally {
      if (run === epoch) checking = false;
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
      if (installing) next = nextLocal = 0;
    }
  }
  return { state, reset, check, restart };
}
