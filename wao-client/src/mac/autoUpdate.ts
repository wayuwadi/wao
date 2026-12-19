import { buildStages, type BuildStage } from "../../../wao-web/src/utils/updateProgress";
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

type Release = {
  version: string; notes?: string; current?: string; behind?: number;
  changes?: string[]; changeTimes?: number[]; changeAuthors?: string[]; needsBuild?: boolean; preparationFailed?: boolean;
};
const emptyDetails = { buildStartedAt: 0, buildStage: "prepare" as BuildStage, current: "", behind: 0, changes: [] as string[], changeTimes: [] as number[], changeAuthors: [] as string[], problem: "" };
export function autoUpdate(options: {
  online: () => boolean;
  buildMain?: (report: (stage: BuildStage) => void) => Promise<Release>;
  prepareLocal?: () => Promise<Release | null>;
  prepare: () => Promise<Release | null>;
  beforeSave?: () => Promise<boolean>;
  save: () => Promise<boolean>;
  confirmSkipSave?: () => Promise<boolean>;
  withSavedWindows?: (install: () => Promise<void>) => Promise<void>;
  install: (version: string) => Promise<void>;
  wait?: () => Promise<boolean>;
}) {
  const state = reactive({
    step: "wait" as UpgradeStep,
    ...emptyDetails,
    phase: "idle" as "idle" | "available" | "building" | "checking" | "ready" | "installing" | "error",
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
  let needsBuild = false;
  let preparationFailed = false;
  function reset() {
    epoch++;
    next = nextLocal = 0;
    checking = installed = needsBuild = preparationFailed = false;
    Object.assign(state, {
      ...emptyDetails,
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
  const active = () => state.phase === "installing" || state.phase === "building";
  async function refresh(manual: boolean) {
    if (installed || active()) return;
    const ready = state.phase === "ready" || state.phase === "available";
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
      const hasNewTimes = Boolean(release?.changeTimes?.length && !state.changeTimes.length);
      const hasNewAuthors = Boolean(release?.changeAuthors?.length && !state.changeAuthors.length);
      if (ready && (!release || (release.version === state.version &&
          !!release.needsBuild === needsBuild && !!release.preparationFailed === preparationFailed && !hasNewTimes && !hasNewAuthors))) return;
      if (!release && localFailed) {
        state.phase = "error";
        state.message = "本机更新未通过校验，请重新准备更新包。当前版本可继续使用。";
        return;
      }
      if (!release && !remote && !manual) return;
      needsBuild = !!release?.needsBuild;
      preparationFailed = !!release?.preparationFailed;
      state.current = release?.current || "";
      state.behind = release?.behind || 0;
      state.changes = release?.changes || [];
      state.changeTimes = release?.changeTimes || [];
      state.changeAuthors = release?.changeAuthors || [];
      state.problem = "";
      state.version = release?.version || "";
      state.notes = release?.notes?.trim() || "";
      if (active()) return;
      if (release?.needsBuild) {
        state.phase = "available";
        state.problem = release.preparationFailed ? "后台准备失败，稍后会自动重试，也可以点击重试。" : "";
        state.message = state.problem || `正在后台准备 ${state.version}，就绪后可一键升级。`;
        return;
      }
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
    if (state.phase !== "ready" && state.phase !== "available") return;
    const run = epoch;
    if (state.phase === "available") {
      state.phase = "building";
      state.problem = "";
      state.buildStartedAt = Date.now();
      const report = (stage: BuildStage) => {
        if (run !== epoch || state.phase !== "building" || !Object.hasOwn(buildStages, stage)) return;
        state.buildStage = stage;
        state.message = buildStages[stage].title + "，可继续使用 WAO。完成后将自动保存并重启。";
      };
      report("prepare");
      try {
        if (checking) await pending;
        if (run !== epoch) return;
        // The agent may have finished since the last poll. Reuse verified local bytes even offline.
        const local = needsBuild ? await options.prepareLocal?.() : null;
        if (run !== epoch) return;
        const built = !needsBuild ? { version: state.version, notes: state.notes }
          : local?.version === state.version && !local.needsBuild ? local : await options.buildMain?.(report);
        if (run !== epoch) return;
        if (!built?.version || built.needsBuild) throw Error();
        if (built.version !== state.version) Object.assign(state, emptyDetails);
        needsBuild = preparationFailed = false;
        state.version = built.version;
        state.notes = built.notes || "";
      } catch (error) {
        if (run !== epoch) return;
        state.phase = "available";
        state.problem = error instanceof UpdateBlocked ? error.message : "本机构建未完成，请重试。当前版本可继续使用。";
        state.message = state.problem;
        return;
      }
    }
    state.problem = "";
    const requested = state.version;
    enter("wait");
    state.phase = "installing";
    let reason = "同步或备份仍在进行，请稍后重试。";
    try {
      if (checking) await pending;
      if (run !== epoch) return;
      if (needsBuild || requested !== state.version) {
        state.message = "检测到更新的版本，请确认版本后再次点击升级。";
        state.phase = needsBuild ? "available" : "ready";
        return;
      }
      if (!installed && options.beforeSave) {
        reason = "无法确认当前窗口状态，请重试升级。";
        const proceed = await options.beforeSave();
        if (run !== epoch) return;
        if (!proceed) {
          state.message = "更新包已就绪，可稍后重启升级。";
          state.phase = "ready";
          return;
        }
      }
      reason = "同步或备份仍在进行，请稍后重试。";
      if (options.wait && !(await options.wait())) throw Error();
      if (run !== epoch) return;
      enter("save");
      reason = "当前内容尚未保存，请处理保存提示后重试。";
      if (!(await options.save())) {
        if (!options.confirmSkipSave) throw Error();
        const proceed = await options.confirmSkipSave();
        if (run !== epoch) return;
        if (!proceed) {
          state.message = "更新包已就绪，请处理未保存内容后再次升级。";
          state.phase = "ready";
          return;
        }
      }
      if (run !== epoch) return;
      if (!installed) {
        const install = async () => {
          if (run !== epoch) return;
          reason = "安装失败，请在同步与备份中重新检查更新。";
          enter("install");
          await options.install(requested);
          if (run === epoch) installed = true;
        };
        reason = "无法确认其他窗口的保存状态，请重试升级。";
        if (options.withSavedWindows) await options.withSavedWindows(install);
        else await install();
        if (run !== epoch) return;
        if (!installed) {
          state.message = "更新包已就绪，可稍后重启升级。";
          state.phase = "ready";
          return;
        }
      }
      reason = "新版本已写入，请正常退出后重新打开 WAO。";
      enter("restart");
      await relaunch();
    } catch (error) {
      if (run !== epoch) return;
      state.message = error instanceof UpdateBlocked ? error.message : reason;
      state.problem = state.message;
      state.phase = "ready";
    }
  }
  return { state, reset, check, restart };
}

export class UpdateBlocked extends Error {}
