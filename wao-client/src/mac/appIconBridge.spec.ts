import { describe, expect, it, vi } from "vitest";
import { createAppIconBridge } from "./appIconBridge";

describe("createAppIconBridge", () => {
  it("在不支持平台下安全降级且不调用 Tauri invoke", async () => {
    const invokeImpl = vi.fn();
    const bridge = createAppIconBridge({
      isSupported: () => false,
      invokeImpl: invokeImpl as never,
    });

    await expect(
      bridge.applyIcon({ mode: "custom", presetId: "indigo", pngBase64: "iVBORw0KGgo=" }),
    ).resolves.toEqual({ applied: false });
    await expect(bridge.resetIcon()).resolves.toBeUndefined();
    await expect(bridge.getPersistedIcon()).resolves.toEqual({
      mode: "preset",
      presetId: "classic",
      hasCustomFile: false,
    });
    expect(invokeImpl).not.toHaveBeenCalled();
  });

  it("透传 applyIcon、resetIcon 与 getPersistedIcon 到对应 Tauri 命令", async () => {
    const invokeImpl = vi
      .fn()
      .mockResolvedValueOnce({ applied: true })
      .mockResolvedValueOnce({ applied: true })
      .mockResolvedValueOnce({ applied: true })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({
        mode: "custom",
        presetId: "aurora",
        hasCustomFile: true,
      });

    const bridge = createAppIconBridge({
      isSupported: () => true,
      invokeImpl: invokeImpl as never,
    });

    await expect(
      bridge.applyIcon({
        mode: "preset",
        presetId: "indigo",
        pngBase64: "data:image/png;base64,iVBORw0KGgo=",
      }),
    ).resolves.toEqual({ applied: true });
    expect(invokeImpl).toHaveBeenNthCalledWith(1, "apply_app_icon", {
      payload: {
        mode: "preset",
        presetId: "indigo",
        pngBase64: "data:image/png;base64,iVBORw0KGgo=",
      },
    });

    await expect(
      bridge.applyIcon({
        mode: "custom",
        presetId: "obsidian",
        pngBase64: "iVBORw0KGgo=",
      }),
    ).resolves.toEqual({ applied: true });
    expect(invokeImpl).toHaveBeenNthCalledWith(2, "apply_app_icon", {
      payload: {
        mode: "custom",
        presetId: "obsidian",
        pngBase64: "iVBORw0KGgo=",
      },
    });

    await expect(
      bridge.applyIcon({
        mode: "preset",
        presetId: "classic",
      }),
    ).resolves.toEqual({ applied: true });
    expect(invokeImpl).toHaveBeenNthCalledWith(3, "apply_app_icon", {
      payload: {
        mode: "preset",
        presetId: "classic",
        pngBase64: null,
      },
    });

    await expect(bridge.resetIcon()).resolves.toBeUndefined();
    expect(invokeImpl).toHaveBeenNthCalledWith(4, "reset_app_icon");

    await expect(bridge.getPersistedIcon()).resolves.toEqual({
      mode: "custom",
      presetId: "aurora",
      hasCustomFile: true,
    });
    expect(invokeImpl).toHaveBeenNthCalledWith(5, "get_persisted_icon");
  });

  it("对异常格式的持久化返回值安全回退至 classic 默认态", async () => {
    const invokeImpl = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ mode: "invalid", presetId: "unknown", hasCustomFile: 1 });

    const bridge = createAppIconBridge({
      isSupported: () => true,
      invokeImpl: invokeImpl as never,
    });

    await expect(bridge.getPersistedIcon()).resolves.toEqual({
      mode: "preset",
      presetId: "classic",
      hasCustomFile: false,
    });
    await expect(bridge.getPersistedIcon()).resolves.toEqual({
      mode: "preset",
      presetId: "classic",
      hasCustomFile: true,
    });
  });

  it("将 Tauri 字符串 rejection 包装为保留原文的 Error", async () => {
    const invokeImpl = vi
      .fn()
      .mockRejectedValueOnce("图标文件头不是有效的 PNG 格式")
      .mockRejectedValueOnce("删除自定义图标文件失败")
      .mockRejectedValueOnce("读取图标配置失败");

    const bridge = createAppIconBridge({
      isSupported: () => true,
      invokeImpl: invokeImpl as never,
    });

    await expect(
      bridge.applyIcon({ mode: "custom", presetId: "ink", pngBase64: "bad" }),
    ).rejects.toThrow("图标文件头不是有效的 PNG 格式");
    await expect(bridge.resetIcon()).rejects.toThrow("删除自定义图标文件失败");
    await expect(bridge.getPersistedIcon()).rejects.toThrow("读取图标配置失败");
  });
});
