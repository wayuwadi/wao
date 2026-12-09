import { reactive, watch } from "vue";
import { relaunch } from "@tauri-apps/plugin-process";

// Stop scheduling new syncs before waiting for the current writer to finish.
export function waitForIdle(busy: () => boolean, timeout = 30000) {
  if (!busy()) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => { stop(); resolve(false); }, timeout);
    const stop = watch(busy, (active) => {
      if (!active) { clearTimeout(timer); stop(); resolve(true); }
    });
  });
}

export const upgradeSteps = [
  { id: "wait", label: "同步", message: "正在等待同步和备份完成…" },
  { id: "save", label: "保存", message: "正在保存工作内容…" },
  { id: "install", label: "安装", message: "正在安装更新…" },
  { id: "restart", label: "重启", message: "正在重新启动 WAO…" },
] as const;
export type UpgradeStep = typeof upgradeSteps[number]["id"];

export const updateInterval = 60_000;

type Release = { version: string; notes?: string };
export function autoUpdate(options: {
  online: () => boolean;
  prepareLocal?: () => Promise<Release | null>;
  prepare: () => Promise<Release | null>;
  save: () => Promise<boolean>;
  install: (version: string) => Promise<void>;
  wait?: () => Promise<boolean>;
}) {
  const state = reactive({
    step: "wait" as UpgradeStep,
    phase: "idle" as "idle" | "checking" | "ready" | "installing" | "error",
    version: "",
    notes: "",
    message: "联网登录后会自动检查并下载签名更新",
  });
  let epoch = 0,
    next = 0,
    nextLocal = 0,
    checking = false;
  let pending: Promise<void> | undefined;
  let installed = false;
  function reset() {
    epoch++;
    next = nextLocal = 0;
    checking = installed = false;
    Object.assign(state, {
      step: "wait",
      phase: "idle",
      version: "",
      notes: "",
      message: "联网登录后会自动检查并下载签名更新",
    });
  }
  function check(manual = false) {
    if (checking) return pending;
    return pending = refresh(manual);
  }
  const isInstalling = () => state.phase === "installing";
  async function refresh(manual: boolean) {
    if (installed || state.phase === "installing") return;
    const ready = state.phase === "ready";
    const local = options.prepareLocal && (manual || Date.now() >= nextLocal);
    const remote = options.online() && (manual || Date.now() >= next);
    if (!local && !remote) return;
    const run = epoch;
    checking = true;
    if (!ready && (manual || remote)) {
      state.phase = "checking";
      state.message = "正在后台检查、下载并验证更新…";
    }
    try {
      let release: Release | null = null;
      let localFailed = false;
      if (local) {
        nextLocal = Date.now() + updateInterval;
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
      // The native cache keeps the verified bytes until a newer signed release wins.
      if (!release && remote) {
        release = await options.prepare();
        if (run !== epoch) return;
        next = Date.now() + updateInterval;
      }
      if (ready && (!release || release.version === state.version)) return;
      if (!release && localFailed) {
        state.phase = "error";
        state.message = "本机更新未通过校验，请重新准备更新包。当前版本可继续使用。";
        return;
      }
      if (!release && !remote && !manual) return;
      state.version = release?.version || "";
      state.notes = release?.notes?.trim() || "";
      if (isInstalling()) return;
      state.phase = release ? "ready" : "idle";
      state.message = release
        ? "新版本已就绪 · " + release.version
        : "暂无可用更新";
    } catch {
      if (run !== epoch) return;
      if (remote) next = Date.now() + updateInterval;
      if (ready) return;
      state.phase = "error";
      state.message =
        "更新检查、下载或验签失败，将自动重试。当前版本可继续使用。";
    } finally {
      if (run === epoch) checking = false;
    }
  }
  function enter(step: UpgradeStep) {
    state.step = step;
    state.message = upgradeSteps.find(item => item.id === step)!.message;
  }
  async function restart() {
    if (state.phase !== "ready") return;
    const run = epoch;
    const requested = state.version;
    enter("wait");
    state.phase = "installing";
    let reason = "同步或备份仍在进行，请稍后重试。";
    try {
      if (checking) await pending;
      if (run !== epoch) return;
      if (requested !== state.version) {
        state.message = "检测到更新的版本，请确认版本后再次点击升级。";
        state.phase = "ready";
        return;
      }
      if (options.wait && !(await options.wait())) throw Error();
      if (run !== epoch) return;
      enter("save");
      reason = "当前内容尚未保存，请处理保存提示后重试。";
      if (!(await options.save())) throw Error();
      if (run !== epoch) return;
      reason = "安装失败，请在同步与备份中重新检查更新。";
      if (!installed) {
        enter("install");
        await options.install(requested);
        if (run !== epoch) return;
        installed = true;
      }
      reason = "新版本已写入，请正常退出后重新打开 WAO。";
      enter("restart");
      await relaunch();
    } catch (error) {
      if (run !== epoch) return;
      state.message = error instanceof UpdateBlocked ? error.message : reason;
      state.phase = "ready";
    }
  }
  return { state, reset, check, restart };
}

export class UpdateBlocked extends Error {}
