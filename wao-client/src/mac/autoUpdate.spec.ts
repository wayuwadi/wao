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
it("验签失败不升级，手动重试后保存保护仍生效", async () => {
  const u = setup();
  u.prepare.mockRejectedValueOnce(Error("signature"));
  await u.check();
  await u.restart();
  await u.check();
  expect(u.prepare).toHaveBeenCalledTimes(1);
  expect(u.state.phase).toBe("error");
  await u.check(true);
  u.save.mockResolvedValueOnce(false);
  await u.restart();
  expect(u.state.phase).toBe("ready");
  expect(u.install).not.toHaveBeenCalled();
  u.install.mockRejectedValueOnce(Error());
  await u.restart();
  expect(relaunch).not.toHaveBeenCalled();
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
it("本机更新不受服务器四小时缓存影响，离线也可提醒，点击前不安装", async () => {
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
