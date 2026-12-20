import { expect, it, vi, beforeEach } from "vitest";
import { autoUpdate } from "./autoUpdate";
import { relaunch } from "@tauri-apps/plugin-process";
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
function setup() {
  const opts = {
    online: vi.fn(() => true),
    prepare: vi.fn(async () => ({ version: "2.0.1", notes: "优化体验" })),
    save: vi.fn(async () => true),
    install: vi.fn(async () => {}),
  };
  return { ...opts, ...autoUpdate(opts) };
}
it("离线时不检查，后台验证通过才就绪，只有点击后才安装和重启", async () => {
  const u = setup();
  u.online.mockReturnValueOnce(false);
  await u.check();
  expect(u.prepare).not.toHaveBeenCalled();
  const p = u.check();
  expect(u.state.phase).toBe("checking");
  await u.check(true);
  await p;
  expect(u.state.phase).toBe("ready");
  expect(u.prepare).toHaveBeenCalledTimes(1);
  expect(u.install).not.toHaveBeenCalled();
  await Promise.all([u.restart(), u.restart()]);
  expect(u.install).toHaveBeenCalledOnce();
  expect(relaunch).toHaveBeenCalledOnce();
});
it("升级等待已经开始的保存，完成后直接安装重启一次", async () => {
  const u = setup();
  const saving = Promise.withResolvers<boolean>();
  u.save.mockReturnValueOnce(saving.promise);
  await u.check();
  const upgrading = u.restart();
  await u.restart();
  expect(u.save).toHaveBeenCalledOnce();
  expect(u.install).not.toHaveBeenCalled();
  saving.resolve(true);
  await upgrading;
  expect(u.install).toHaveBeenCalledOnce();
  expect(relaunch).toHaveBeenCalledOnce();
});
it("验签失败不升级，手动重试后保存失败也不阻断升级，安装失败才不重启", async () => {
  const u = setup();
  u.prepare.mockRejectedValueOnce(Error("signature"));
  await u.check();
  await u.restart();
  await u.check();
  expect(u.prepare).toHaveBeenCalledTimes(1);
  expect(u.state.phase).toBe("error");
  await u.check(true);
  u.install.mockRejectedValueOnce(Error("install failed"));
  await u.restart();
  expect(u.state.phase).toBe("ready");
  expect(relaunch).not.toHaveBeenCalled();
  u.save.mockResolvedValueOnce(false);
  await u.restart();
  expect(u.state.problem).toBe("");
  expect(u.install).toHaveBeenCalledTimes(2);
  expect(relaunch).toHaveBeenCalledOnce();
});
it("换账号时丢弃前一个会话的下载结果和安装请求", async () => {
  const u = setup();
  const pending = u.check();
  u.reset();
  await pending;
  expect(u.state.phase).toBe("idle");
  await u.check();
  const retry = u.restart();
  u.reset();
  await retry;
  expect(u.install).not.toHaveBeenCalled();
});
it("本机更新不受服务器轮询影响，离线也可提醒，点击前不安装", async () => {
  vi.useFakeTimers();
  try {
    const prepare = vi.fn(async () => null);
    const prepareLocal = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({version: "2.0.0-alpha.20"});
    const opts = setup();
    const u = autoUpdate({ ...opts, prepareLocal, prepare });
    await u.check();
    expect(prepare).toHaveBeenCalledOnce();
    opts.online.mockReturnValue(false);
    await u.check();
    expect(prepareLocal).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60000);
    await u.check();
    expect(u.state.phase).toBe("ready");
    expect(prepare).toHaveBeenCalledOnce();
    expect(opts.install).not.toHaveBeenCalled();
    await u.restart();
    expect(opts.install).toHaveBeenCalledOnce();
    expect(relaunch).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it("本机包验签失败不能安装，也不阻塞官方更新", async () => {
  const opts = setup();
  const prepareLocal = vi.fn().mockRejectedValue(Error("invalid"));
  const u = autoUpdate({ ...opts, prepareLocal });
  opts.online.mockReturnValueOnce(false);
  await u.check();
  expect(u.state.phase).toBe("error");
  await u.restart();
  expect(opts.install).not.toHaveBeenCalled();
  await u.check(true);
  expect(u.state.version).toBe("2.0.1");
});

it("点击后等待同步完成再保存，期间只处理一次", async () => {
  const { ref } = await import("vue");
  const { waitForIdle } = await import("./autoUpdate");
  const busy = ref(true);
  const opts = setup();
  const u = autoUpdate({ ...opts, wait: () => waitForIdle(() => busy.value) });
  await u.check();
  const first = u.restart();
  await u.restart();
  expect(opts.save).not.toHaveBeenCalled();
  busy.value = false;
  await first;
  expect(opts.save).toHaveBeenCalledOnce();
  expect(opts.install).toHaveBeenCalledWith("2.0.1");
  expect(relaunch).toHaveBeenCalledOnce();
});

it("等待同步超时或保存抛错超时时，仍直接安装并重启，不阻断升级", async () => {
  vi.useFakeTimers();
  try {
    const { waitForIdle } = await import("./autoUpdate");
    const opts = setup();
    opts.save.mockReturnValueOnce(new Promise<boolean>(() => {}));
    const u = autoUpdate({ ...opts, wait: () => waitForIdle(() => true, 1500), saveTimeoutMs: 1500 });
    await u.check();
    const pending = u.restart();
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(1500);
    await pending;
    expect(u.state.problem).toBe("");
    expect(opts.install).toHaveBeenCalledExactlyOnceWith("2.0.1");
    expect(relaunch).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("保存返回失败或抛错时直接安装重启，不写入未保存报错", async () => {
  const opts = setup();
  opts.save.mockRejectedValueOnce(Error("flush failed"));
  const u = autoUpdate(opts);
  await u.check();
  await u.restart();
  expect(u.state.problem).toBe("");
  expect(opts.install).toHaveBeenCalledExactlyOnceWith("2.0.1");
  expect(relaunch).toHaveBeenCalledOnce();
});

it("已就绪仍检查本机新包，检查期间点击不能静默换版", async () => {
  const opts = setup();
  const prepareLocal = vi.fn().mockResolvedValueOnce({version: "2.0.2"}).mockResolvedValueOnce({version: "2.0.3"}).mockResolvedValue(null);
  // The native server channel returns null when it has no release above the cached one.
  const prepare = vi.fn(async () => null);
  const u = autoUpdate({ ...opts, prepareLocal, prepare });
  await u.check();
  const refresh = u.check(true);
  await Promise.all([refresh, u.restart()]);
  expect(opts.install).not.toHaveBeenCalled();
  expect(u.state.version).toBe("2.0.3");
  await u.check(true);
  expect(prepare).toHaveBeenCalledOnce();
  expect(u.state.version).toBe("2.0.3");
  await u.restart();
  expect(opts.install).toHaveBeenCalledWith("2.0.3");
});

it("安装完成但重启失败时只重试重启，不会再次替换应用", async () => {
  const u = setup();
  await u.check();
  vi.mocked(relaunch).mockRejectedValueOnce(Error("restart"));
  await u.restart();
  expect(u.state.message).toContain("正常退出");
  await u.restart();
  expect(u.install).toHaveBeenCalledOnce();
  expect(relaunch).toHaveBeenCalledTimes(2);
});

it("Windows 每分钟检查新包，断网、无更新或验签失败时保留已验证版本", async () => {
  vi.useFakeTimers();
  try {
    const opts = setup();
    const prepare = vi.fn().mockResolvedValueOnce({ version: "2.0.0-alpha.36" })
      .mockResolvedValueOnce(null).mockRejectedValueOnce(Error("signature"))
      .mockResolvedValue({ version: "2.0.0-alpha.37" });
    const u = autoUpdate({ ...opts, prepare });
    await u.check();
    vi.advanceTimersByTime(59_999);
    await u.check();
    expect(prepare).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    await u.check();
    expect(prepare).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    await u.check();
    expect(u.state).toMatchObject({ phase: "ready", version: "2.0.0-alpha.36" });
    opts.online.mockReturnValue(false);
    vi.advanceTimersByTime(60_000);
    await u.check();
    expect(prepare).toHaveBeenCalledTimes(3);
    opts.online.mockReturnValue(true);
    await u.check();
    expect(u.state.version).toBe("2.0.0-alpha.37");
    expect(opts.install).not.toHaveBeenCalled();
    await u.restart();
    expect(opts.install).toHaveBeenCalledExactlyOnceWith("2.0.0-alpha.37");
  } finally { vi.useRealTimers(); }
});

const mainTip = {
  version: "2.0.0-alpha.25", current: "2.0.0-alpha.23",
  behind: 2, changes: ["优化小记工具", "修复聊天滚动"], changeTimes: [1700000200, 1700000100], changeAuthors: ["wage", "娃弟"], needsBuild: true,
};
it("更新包仍在准备时，点击加入构建，验签成功才等待保存、安装与重启", async () => {
  const opts = setup();
  let finish!: (v: {version: string}) => void;
  const buildMain = vi.fn(() => new Promise<{version:string}>(resolve => { finish = resolve }));
  const wait = vi.fn(async () => true);
  const u = autoUpdate({ ...opts, wait, prepareLocal: async () => mainTip, buildMain });
  await u.check();
  expect(u.state).toMatchObject({ phase: "available", behind: 2, changes: mainTip.changes, changeTimes: mainTip.changeTimes, changeAuthors: mainTip.changeAuthors });
  expect(buildMain).not.toHaveBeenCalled();
  const update = u.restart();
  await u.restart();
  await u.check(true);
  expect(u.state.phase).toBe("building");
  expect(buildMain).toHaveBeenCalledOnce();
  expect(wait).not.toHaveBeenCalled();
  expect(opts.save).not.toHaveBeenCalled();
  finish({ version: "2.0.0-alpha.26" });
  await update;
  expect(wait).toHaveBeenCalledBefore(opts.save);
  expect(opts.save).toHaveBeenCalledBefore(opts.install);
  expect(opts.install).toHaveBeenCalledExactlyOnceWith("2.0.0-alpha.26");
  expect(relaunch).toHaveBeenCalledOnce();
});
it("构建失败可重试，重试构建成功后即使保存返回失败也直接安装重启", async () => {
  const opts = setup();
  const buildMain = vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue({version:mainTip.version});
  const u = autoUpdate({ ...opts, prepareLocal: async () => mainTip, buildMain });
  await u.check();
  await u.restart();
  expect(u.state.phase).toBe("available");
  expect(u.state.problem).toContain("重试");
  opts.save.mockResolvedValueOnce(false);
  await u.restart();
  expect(buildMain).toHaveBeenCalledTimes(2);
  expect(u.state.problem).toBe("");
  expect(opts.install).toHaveBeenCalledOnce();
  expect(relaunch).toHaveBeenCalledOnce();
});
it("构建期间退出账号不会在下一会话自动重启", async () => {
  const opts = setup();
  const u = autoUpdate({ ...opts, prepareLocal: async () => mainTip, buildMain: async () => ({ version: mainTip.version }) });
  await u.check();
  const upgrade = u.restart();
  u.reset();
  await upgrade;
  expect(u.state).toMatchObject({ phase:"idle", changes:[], changeTimes:[], changeAuthors:[], behind:0 });
  expect(opts.install).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
});
it("同一版本手动构建就绪时更新入口，未点击绝不重启", async () => {
  const opts = setup();
  const prepareLocal = vi.fn().mockResolvedValueOnce(mainTip).mockResolvedValue({...mainTip, needsBuild:false});
  const u = autoUpdate({ ...opts, prepareLocal });
  await u.check();
  await u.check(true);
  expect(u.state.phase).toBe("ready");
  expect(opts.install).not.toHaveBeenCalled();
});

it("暂缓关闭工具后保留已验签包，继续时只构建一次并先保存再重启", async () => {
  const opts = setup();
  const buildMain = vi.fn(async () => ({ version: mainTip.version }));
  const beforeSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const u = autoUpdate({ ...opts, prepareLocal: async () => mainTip, buildMain, beforeSave });
  await u.check();
  await u.restart();
  expect(u.state).toMatchObject({ phase: "ready", problem: "" });
  expect(opts.save).not.toHaveBeenCalled();
  expect(opts.install).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
  await u.restart();
  expect(buildMain).toHaveBeenCalledOnce();
  expect(opts.save).toHaveBeenCalledBefore(opts.install);
  expect(opts.install).toHaveBeenCalledBefore(vi.mocked(relaunch));
});

it("确认关闭期间锁定或换账号会撤销原升级请求", async () => {
  const opts = setup();
  let answer!: (yes: boolean) => void;
  const u = autoUpdate({ ...opts, beforeSave: () => new Promise(resolve => { answer = resolve; }) });
  await u.check();
  const pending = u.restart();
  u.reset();
  answer(true);
  await pending;
  expect(u.state.phase).toBe("idle");
  expect(opts.save).not.toHaveBeenCalled();
  expect(opts.install).not.toHaveBeenCalled();
});

it("等待其他窗口确认时切换账号，迟到的强制升级选择不能安装旧会话的更新", async () => {
  const opts = setup();
  const ready = Promise.withResolvers<void>();
  const consent = Promise.withResolvers<void>();
  const u = autoUpdate({ ...opts, withSavedWindows: async install => {
    ready.resolve();
    await consent.promise;
    await install();
  } });
  await u.check();
  const pending = u.restart();
  await ready.promise;
  u.reset();
  consent.resolve();
  await pending;
  expect(opts.install).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
  expect(u.state.phase).toBe("idle");
});

it("构建阶段来自本次请求，重试重新计时，退出后忽略迟到进度", async () => {
  const opts = setup();
  let notify!: (stage: "waiting" | "package" | "verify") => void;
  let fail!: () => void;
  const u = autoUpdate({
    ...opts, prepareLocal: async () => mainTip,
    buildMain: (report) => {
      notify = report;
      return new Promise((_, reject) => { fail = () => reject(Error("failed")); });
    },
  });
  await u.check();
  const first = u.restart();
  expect(u.state.buildStage).toBe("prepare");
  expect(u.state.buildStartedAt).toBeGreaterThan(0);
  await Promise.resolve();
  notify("waiting");
  expect(u.state.message).toContain("等待已有构建");
  notify("package");
  expect(u.state.buildStage).toBe("package");
  fail();
  await first;
  expect(u.state.phase).toBe("available");
  const retry = u.restart();
  await Promise.resolve();
  expect(u.state.buildStage).toBe("prepare");
  u.reset();
  notify("verify");
  fail();
  await retry;
  expect(u.state).toMatchObject({ phase: "idle", buildStartedAt: 0, buildStage: "prepare" });
  expect(opts.install).not.toHaveBeenCalled();
});

it("后台刚就绪时点击复查本机签名包，离线也无需再次请求构建", async () => {
  const opts = setup();
  const prepareLocal = vi.fn().mockResolvedValueOnce(mainTip).mockResolvedValue({...mainTip, needsBuild:false});
  const buildMain = vi.fn();
  const u = autoUpdate({ ...opts, online: () => false, prepareLocal, buildMain });
  await u.check();
  expect(u.state.phase).toBe("available");
  expect(opts.save).not.toHaveBeenCalled();
  await u.restart();
  expect(buildMain).not.toHaveBeenCalled();
  expect(opts.install).toHaveBeenCalledExactlyOnceWith(mainTip.version);
  expect(relaunch).toHaveBeenCalledOnce();
});
it("后台失败提示重试，恢复就绪后不主动保存或重启", async () => {
  const opts = setup();
  const prepareLocal = vi.fn().mockResolvedValueOnce(mainTip)
    .mockResolvedValueOnce({...mainTip, preparationFailed:true})
    .mockResolvedValue({...mainTip, needsBuild:false});
  const u = autoUpdate({ ...opts, prepareLocal });
  await u.check();
  await u.check(true);
  expect(u.state.problem).toContain("重试");
  await u.check(true);
  expect(u.state).toMatchObject({ phase:"ready", problem:"" });
  expect(opts.save).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
});
