// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  createBridgeChatDirectMediaController,
  createDirectMediaController,
  isValidDirectMediaPipAction,
  isValidDirectMediaPrivacyKind,
  isValidDirectMediaSourceId,
  isValidDirectMediaStopReason,
  type DirectMediaScreenFrame,
  type DirectMediaStopReason,
} from "./directMediaBridge";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("directMediaBridge", () => {
  it("暴露完整 7 方法契约并严格对齐入参与出参字段", async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invokeImpl = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === "direct_media_capabilities") {
        return {
          nativeScreenCapture: true,
          cameraPermission: "granted",
          microphonePermission: "granted",
          screenPermission: "granted",
        };
      }
      if (cmd === "direct_media_list_sources") {
        return [
          {
            id: "display:1",
            kind: "display",
            title: "内建视网膜显示器",
            width: 1512,
            height: 982,
            thumbnailDataUrl: "data:image/jpeg;base64,ZmFrZQ==",
          },
          {
            id: "window:42",
            kind: "window",
            title: "main.ts — Visual Studio Code",
            appName: "Code",
            width: 1280,
            height: 800,
          },
        ];
      }
      if (cmd === "direct_media_start_capture") {
        return { captureId: "cap-1-abcd1234", width: 1728, height: 1080 };
      }
      if (cmd === "direct_media_stop_capture") {
        return null;
      }
      if (cmd === "direct_media_open_privacy_settings") {
        return null;
      }
      if (cmd === "direct_media_set_trusted_origin") {
        return true;
      }
      if (cmd === "direct_media_set_fullscreen") {
        return Boolean(args?.fullscreen);
      }
      if (cmd === "direct_media_pip_sync") {
        return Boolean((args?.state as { visible?: boolean } | undefined)?.visible);
      }
      if (cmd === "direct_media_pip_frame") {
        return null;
      }
      if (cmd === "direct_media_pip_close") {
        return null;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const controller = createDirectMediaController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      invokeImpl: invokeImpl as unknown as typeof import("@tauri-apps/api/core").invoke,
    });

    const api = controller.api;
    expect(typeof api.getCapabilities).toBe("function");
    expect(typeof api.listScreenSources).toBe("function");
    expect(typeof api.startScreenCapture).toBe("function");
    expect(typeof api.onScreenFrame).toBe("function");
    expect(typeof api.stopScreenCapture).toBe("function");
    expect(typeof api.openPrivacySettings).toBe("function");
    expect(typeof api.onSystemStopRequested).toBe("function");
    expect(typeof api.setWindowFullscreen).toBe("function");
    expect(typeof api.onFullscreenChanged).toBe("function");

    await expect(api.setWindowFullscreen?.(true)).resolves.toBe(true);
    expect(calls.find((c) => c.cmd === "direct_media_set_fullscreen")?.args).toEqual({
      fullscreen: true,
    });
    const fsEvents: boolean[] = [];
    const unsubFs = api.onFullscreenChanged?.((fs) => fsEvents.push(fs));
    controller.handleFullscreenChanged(false);
    expect(fsEvents).toEqual([false]);
    unsubFs?.();

    const samplePipState = {
      visible: true,
      title: "正在共享屏幕",
      placeholder: "本地预览 · 实时",
      dockLabel: "还原停靠",
      stopLabel: "停止共享",
      quality: "good" as const,
      mainSource: "local-screen",
      thumbSource: "local-camera",
      screenOn: true,
      micOn: false,
      cameraOn: true,
      canFullscreen: true,
      hasThumb: true,
      mainMirrored: false,
      thumbMirrored: true,
      mainSwappable: false,
    };
    await expect(api.openFloatingPip?.(samplePipState)).resolves.toBe(true);
    await api.pushFloatingPipFrame?.("thumb", "AAAA");
    const pipActions: string[] = [];
    const unsubPip = api.onFloatingPipAction?.((act) => pipActions.push(act));
    controller.handleFloatingPipAction("dock");
    controller.handleFloatingPipAction("watchdog-closed");
    controller.handleFloatingPipAction("invalid-action");
    expect(pipActions).toEqual(["dock", "watchdog-closed"]);
    unsubPip?.();
    await api.closeFloatingPip?.();
    expect(calls.some((c) => c.cmd === "direct_media_pip_close")).toBe(true);

    await expect(api.getCapabilities()).resolves.toEqual({
      nativeScreenCapture: true,
      cameraPermission: "granted",
      microphonePermission: "granted",
      screenPermission: "granted",
    });

    await expect(api.listScreenSources()).resolves.toEqual([
      {
        id: "display:1",
        kind: "display",
        title: "内建视网膜显示器",
        width: 1512,
        height: 982,
        thumbnailDataUrl: "data:image/jpeg;base64,ZmFrZQ==",
      },
      {
        id: "window:42",
        kind: "window",
        title: "main.ts — Visual Studio Code",
        appName: "Code",
        width: 1280,
        height: 800,
      },
    ]);

    await expect(
      api.startScreenCapture({
        sourceId: "display:1",
        maxWidth: 1920,
        maxHeight: 1080,
        fps: 15,
      }),
    ).resolves.toEqual({
      captureId: "cap-1-abcd1234",
      width: 1728,
      height: 1080,
    });
    expect(calls.find((c) => c.cmd === "direct_media_start_capture")?.args).toEqual({
      opts: {
        sourceId: "display:1",
        maxWidth: 1920,
        maxHeight: 1080,
        fps: 15,
      },
    });

    await api.openPrivacySettings("camera");
    await api.openPrivacySettings("screen");
    await api.openPrivacySettings("microphone");
    expect(
      calls
        .filter((c) => c.cmd === "direct_media_open_privacy_settings")
        .map((c) => c.args),
    ).toEqual([{ kind: "camera" }, { kind: "screen" }, { kind: "microphone" }]);

    // 陈旧 captureId 停止时必须为安全 no-op，不误杀当前流
    await api.stopScreenCapture("cap-old-999");
    expect(calls.some((c) => c.cmd === "direct_media_stop_capture")).toBe(false);

    // 匹配 captureId 正常停止
    await api.stopScreenCapture("cap-1-abcd1234");
    expect(
      calls.find((c) => c.cmd === "direct_media_stop_capture")?.args,
    ).toEqual({ captureId: "cap-1-abcd1234" });
  });

  it("严格校验 openPrivacySettings 白名单与 sourceId 格式", async () => {
    const invokeImpl = vi.fn();
    const controller = createDirectMediaController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      invokeImpl: invokeImpl as unknown as typeof import("@tauri-apps/api/core").invoke,
    });

    expect(isValidDirectMediaPrivacyKind("camera")).toBe(true);
    expect(isValidDirectMediaPrivacyKind("screen")).toBe(true);
    expect(isValidDirectMediaPrivacyKind("microphone")).toBe(true);
    expect(isValidDirectMediaPrivacyKind("Camera")).toBe(false);
    expect(isValidDirectMediaPrivacyKind("accessibility")).toBe(false);

    await expect(
      controller.api.openPrivacySettings("accessibility" as "camera"),
    ).rejects.toThrow("仅支持 camera、screen 或 microphone");
    await expect(
      controller.api.openPrivacySettings("screen; rm -rf /" as "screen"),
    ).rejects.toThrow("仅支持 camera、screen 或 microphone");

    expect(isValidDirectMediaSourceId("display:1")).toBe(true);
    expect(isValidDirectMediaSourceId("window:9001")).toBe(true);
    expect(isValidDirectMediaSourceId("display:0")).toBe(false);
    expect(isValidDirectMediaSourceId("tab:1")).toBe(false);

    await expect(
      controller.api.startScreenCapture({ sourceId: "invalid:1" }),
    ).rejects.toThrow("无效的共享源标识");
    await expect(
      controller.api.startScreenCapture({ sourceId: "window:0" }),
    ).rejects.toThrow("无效的共享源标识");

    expect(invokeImpl).not.toHaveBeenCalled();
  });

  it("onScreenFrame 与 onSystemStopRequested 支持多订阅者广播、异常隔离及取消订阅清理", async () => {
    const invokeImpl = vi.fn(async (cmd: string) => {
      if (cmd === "direct_media_start_capture") {
        return { captureId: "cap-2", width: 1280, height: 720 };
      }
      return null;
    });

    const controller = createDirectMediaController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      invokeImpl: invokeImpl as unknown as typeof import("@tauri-apps/api/core").invoke,
    });

    await controller.api.startScreenCapture({ sourceId: "window:7" });

    const receivedA: DirectMediaScreenFrame[] = [];
    const receivedB: DirectMediaScreenFrame[] = [];
    const unsubA = controller.api.onScreenFrame((frame) => receivedA.push(frame));
    const unsubThrow = controller.api.onScreenFrame(() => {
      throw new Error("boom");
    });
    const unsubB = controller.api.onScreenFrame((frame) => receivedB.push(frame));

    const frame1: DirectMediaScreenFrame = {
      captureId: "cap-2",
      width: 1280,
      height: 720,
      mime: "image/jpeg",
      dataBase64: "AAAA",
      ts: 1700000000001,
    };
    controller.handleFrame(frame1);
    expect(receivedA).toEqual([frame1]);
    expect(receivedB).toEqual([frame1]);

    // 忽略不匹配当前 captureId 的陈旧帧
    controller.handleFrame({ ...frame1, captureId: "cap-stale" });
    expect(receivedA).toHaveLength(1);

    // 取消 A 与异常订阅者后，仅 B 收到后续帧
    unsubA();
    unsubA(); // 幂等取消
    unsubThrow();
    const frame2: DirectMediaScreenFrame = { ...frame1, ts: 1700000000099 };
    controller.handleFrame(frame2);
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toEqual([frame1, frame2]);
    unsubB();

    const stopsA: DirectMediaStopReason[] = [];
    const stopsB: DirectMediaStopReason[] = [];
    const unsubStopA = controller.api.onSystemStopRequested((r) => stopsA.push(r));
    const unsubStopB = controller.api.onSystemStopRequested((r) => stopsB.push(r));

    expect(isValidDirectMediaStopReason("sleep")).toBe(true);
    expect(isValidDirectMediaStopReason("unknown")).toBe(false);

    controller.handleSystemStop("sleep");
    controller.handleSystemStop("invalid-reason");
    controller.handleSystemStop("lock");
    expect(stopsA).toEqual(["sleep", "lock"]);
    expect(stopsB).toEqual(["sleep", "lock"]);

    unsubStopA();
    controller.handleSystemStop("window-close");
    controller.handleSystemStop("logout");
    expect(stopsA).toEqual(["sleep", "lock"]);
    expect(stopsB).toEqual(["sleep", "lock", "window-close", "logout"]);
    unsubStopB();
  });

  it("首帧在 startScreenCapture 返回前到达时缓存并在 onScreenFrame 订阅后立即回放完整载荷", async () => {
    const firstFrame: DirectMediaScreenFrame = {
      captureId: "cap-early-1",
      width: 1920,
      height: 1080,
      mime: "image/jpeg",
      dataBase64: "/9j/4AAQSkZJRgABAQAAAQABAAD/",
      ts: 1700000001234,
    };
    const deferred: {
      resolveStart: ((val: { captureId: string; width: number; height: number }) => void) | null;
    } = { resolveStart: null };
    const invokeImpl = vi.fn((cmd: string) => {
      if (cmd === "direct_media_start_capture") {
        return new Promise((resolve) => {
          deferred.resolveStart = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const controller = createDirectMediaController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      invokeImpl: invokeImpl as unknown as typeof import("@tauri-apps/api/core").invoke,
    });

    const startPromise = controller.api.startScreenCapture({ sourceId: "display:1", fps: 12 });
    // 首帧在 IPC 返回前已经经由 Tauri 事件到达
    controller.handleFrame(firstFrame);
    deferred.resolveStart?.({ captureId: "cap-early-1", width: 1920, height: 1080 });
    await startPromise;

    const replayed: DirectMediaScreenFrame[] = [];
    const unsub = controller.api.onScreenFrame((frame) => replayed.push(frame));
    await vi.waitFor(() => expect(replayed).toHaveLength(1));
    expect(replayed[0]).toEqual(firstFrame);
    unsub();

    // 停流后新订阅者不得再收到旧首帧
    await controller.api.stopScreenCapture("cap-early-1");
    const afterStop: DirectMediaScreenFrame[] = [];
    const unsubAfter = controller.api.onScreenFrame((frame) => afterStop.push(frame));
    await new Promise((r) => setTimeout(r, 0));
    expect(afterStop).toHaveLength(0);
    unsubAfter();
  });

  it("在未解锁、本地空间、更新中、切号、登出与关窗时严格守卫并释放资源", async () => {
    let profile: string | null = null;
    let updating = false;
    const deferred: {
      resolveStart: ((val: { captureId: string; width: number; height: number }) => void) | null;
    } = { resolveStart: null };

    const invokeImpl = vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>(
      (cmd: string) => {
        if (cmd === "direct_media_start_capture") {
          return new Promise<{ captureId: string; width: number; height: number }>((resolve) => {
            deferred.resolveStart = resolve;
          });
        }
        if (cmd === "direct_media_capabilities") {
          return Promise.resolve({
            nativeScreenCapture: true,
            cameraPermission: "granted",
            screenPermission: "granted",
          });
        }
        if (cmd === "direct_media_set_trusted_origin") {
          return Promise.resolve(true);
        }
        return Promise.resolve(null);
      },
    );

    const controller = createDirectMediaController({
      isSupported: () => true,
      getActiveProfile: () => profile,
      isUpdating: () => updating,
      invokeImpl: invokeImpl as unknown as typeof import("@tauri-apps/api/core").invoke,
    });

    // 1. 未登录 / 未解锁守卫
    await expect(controller.api.getCapabilities()).resolves.toEqual({
      nativeScreenCapture: false,
    });
    await expect(controller.api.listScreenSources()).rejects.toThrow("请先登录 WAO 账号");
    await expect(
      controller.api.startScreenCapture({ sourceId: "display:1" }),
    ).rejects.toThrow("请先登录 WAO 账号");
    await expect(controller.api.openPrivacySettings("camera")).rejects.toThrow(
      "请先登录 WAO 账号",
    );

    // 2. local 空间守卫
    profile = "local";
    await expect(controller.api.getCapabilities()).resolves.toEqual({
      nativeScreenCapture: false,
    });
    await expect(controller.api.listScreenSources()).rejects.toThrow("请先登录 WAO 账号");

    // 3. 登录正式账号并同步可信源
    profile = "p-user-1";
    controller.onSessionOpened("p-user-1", null, "https://wao.wayuwa.cn");
    expect(invokeImpl).toHaveBeenCalledWith("direct_media_set_trusted_origin", {
      origin: "https://wao.wayuwa.cn",
    });

    // 4. 更新态守卫
    updating = true;
    await expect(controller.api.getCapabilities()).resolves.toEqual({
      nativeScreenCapture: false,
    });
    await expect(controller.api.listScreenSources()).rejects.toThrow("正在更新工作区");
    updating = false;

    // 5. 启动中遭遇登出竞争：立即停止孤儿原生流并拒绝
    const pendingStart = controller.api.startScreenCapture({ sourceId: "display:1" });
    await controller.onSessionLocked();
    deferred.resolveStart?.({ captureId: "cap-orphan", width: 1280, height: 720 });
    await expect(pendingStart).rejects.toThrow("账号已切换或已退出登录");
    expect(invokeImpl).toHaveBeenCalledWith("direct_media_stop_capture", {
      captureId: "cap-orphan",
    });

    // 6. 切号触发 logout 停流与监听清理
    invokeImpl.mockClear();
    invokeImpl.mockImplementation(async (cmd: string) => {
      if (cmd === "direct_media_start_capture") {
        return { captureId: "cap-active", width: 1280, height: 720 };
      }
      return null;
    });
    await controller.api.startScreenCapture({ sourceId: "display:1" });
    const stopReasons: DirectMediaStopReason[] = [];
    controller.api.onSystemStopRequested((r) => stopReasons.push(r));

    profile = "p-user-2";
    controller.onSessionOpened("p-user-2", "p-user-1");
    expect(stopReasons).toEqual(["logout"]);
    expect(invokeImpl).toHaveBeenCalledWith("direct_media_stop_capture", {
      captureId: null,
    });

    // 7. 关窗触发 window-close 并停止活跃流
    invokeImpl.mockClear();
    await controller.api.startScreenCapture({ sourceId: "window:11" });
    const closeReasons: DirectMediaStopReason[] = [];
    controller.api.onSystemStopRequested((r) => closeReasons.push(r));
    await controller.onWindowClose();
    expect(closeReasons).toEqual(["window-close"]);
    expect(invokeImpl).toHaveBeenCalledWith("direct_media_stop_capture", {
      captureId: null,
    });

    controller.dispose();
  });

  it("独立聊天窗桥接控制器支持完整 7 方法、帧轮询拉流与原生停流事件", async () => {
    let pollCount = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/_wao_bridge/direct_media_capabilities") {
        return jsonResponse({
          code: 0,
          data: {
            nativeScreenCapture: true,
            cameraPermission: "granted",
            screenPermission: "granted",
          },
        });
      }
      if (url === "/_wao_bridge/direct_media_list_sources") {
        return jsonResponse({
          code: 0,
          data: [
            {
              id: "display:10",
              kind: "display",
              title: "外接显示器",
              width: 2560,
              height: 1440,
            },
          ],
        });
      }
      if (url === "/_wao_bridge/direct_media_start_capture") {
        return jsonResponse({
          code: 0,
          data: { captureId: "cap-chat-1", width: 1920, height: 1080 },
        });
      }
      if (url === "/_wao_bridge/direct_media_next_frame") {
        pollCount++;
        if (pollCount === 1) {
          return jsonResponse({
            code: 0,
            data: {
              seq: 1,
              frame: {
                captureId: "cap-chat-1",
                width: 1920,
                height: 1080,
                mime: "image/jpeg",
                dataBase64: "QlJJR0U=",
                ts: 1700000000123,
              },
            },
          });
        }
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
          setTimeout(() => resolve(new Response(null, { status: 204 })), 50);
        });
      }
      if (url === "/_wao_bridge/direct_media_stop_capture") {
        return jsonResponse({ code: 0, data: true });
      }
      if (url === "/_wao_bridge/direct_media_open_privacy_settings") {
        return jsonResponse({ code: 0, data: true });
      }
      if (url === "/_wao_bridge/direct_media_set_fullscreen") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { fullscreen?: boolean };
        return jsonResponse({ code: 0, data: Boolean(parsed.fullscreen) });
      }
      if (url === "/_wao_bridge/direct_media_pip_sync") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { visible?: boolean };
        return jsonResponse({ code: 0, data: Boolean(parsed.visible) });
      }
      if (url === "/_wao_bridge/direct_media_pip_frame") {
        return jsonResponse({ code: 0, data: true });
      }
      if (url === "/_wao_bridge/direct_media_pip_close") {
        return jsonResponse({ code: 0, data: true });
      }
      return jsonResponse({ code: 404, message: "not found" }, 404);
    });

    const controller = createBridgeChatDirectMediaController({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      win: window,
      pollRetryMs: 10,
    });

    try {
      await expect(controller.api.getCapabilities()).resolves.toEqual({
        nativeScreenCapture: true,
        cameraPermission: "granted",
        screenPermission: "granted",
      });
      await expect(controller.api.listScreenSources()).resolves.toHaveLength(1);
      await controller.api.openPrivacySettings("screen");

      const frames: DirectMediaScreenFrame[] = [];
      const unsubFrame = controller.api.onScreenFrame((frame) => frames.push(frame));

      const started = await controller.api.startScreenCapture({
        sourceId: "display:10",
        fps: 12,
      });
      expect(started).toEqual({
        captureId: "cap-chat-1",
        width: 1920,
        height: 1080,
      });

      await vi.waitFor(() => expect(frames).toHaveLength(1));
      expect(frames[0]).toEqual({
        captureId: "cap-chat-1",
        width: 1920,
        height: 1080,
        mime: "image/jpeg",
        dataBase64: "QlJJR0U=",
        ts: 1700000000123,
      });

      const stops: DirectMediaStopReason[] = [];
      const unsubStop = controller.api.onSystemStopRequested((reason) =>
        stops.push(reason),
      );
      window.dispatchEvent(
        new CustomEvent("wao-direct-media-system-stop", {
          detail: { reason: "lock" },
        }),
      );
      expect(stops).toEqual(["lock"]);

      await expect(controller.api.setWindowFullscreen?.(true)).resolves.toBe(true);
      const fsChanges: boolean[] = [];
      const unsubFs = controller.api.onFullscreenChanged?.((fs) => fsChanges.push(fs));
      window.dispatchEvent(
        new CustomEvent("wao-direct-media-fullscreen-changed", {
          detail: { fullscreen: false },
        }),
      );
      expect(fsChanges).toEqual([false]);
      unsubFs?.();

      await expect(
        controller.api.openFloatingPip?.({
          visible: true,
          title: "正在共享屏幕",
          placeholder: "等待画面…",
          dockLabel: "还原停靠",
          stopLabel: "停止共享",
          quality: "good",
          mainSource: "local-screen",
          thumbSource: "",
          screenOn: true,
          micOn: false,
          cameraOn: false,
          canFullscreen: true,
          hasThumb: false,
          mainMirrored: false,
          thumbMirrored: false,
          mainSwappable: false,
        }),
      ).resolves.toBe(true);
      await controller.api.pushFloatingPipFrame?.("main", "AAAA");
      const pipActs: string[] = [];
      const unsubPipAct = controller.api.onFloatingPipAction?.((act) => pipActs.push(act));
      window.dispatchEvent(
        new CustomEvent("wao-direct-media-pip-action", {
          detail: { action: "toggle-mic" },
        }),
      );
      expect(pipActs).toEqual(["toggle-mic"]);
      unsubPipAct?.();
      await controller.api.closeFloatingPip?.();

      await controller.api.stopScreenCapture("cap-chat-1");
      unsubFrame();
      unsubStop();
    } finally {
      controller.dispose();
    }
  });

  it("direct-media-pip-v2 透传新字段、新动作并严格拦截过期 epoch（防幽灵浮窗复活）", async () => {
    const tauriCalls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invokeImpl = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      tauriCalls.push({ cmd, args });
      if (cmd === "direct_media_pip_sync") {
        return Boolean((args?.state as { visible?: boolean } | undefined)?.visible);
      }
      return null;
    });

    const controller = createDirectMediaController({
      isSupported: () => true,
      getActiveProfile: () => "profile-v2",
      invokeImpl: invokeImpl as unknown as typeof import("@tauri-apps/api/core").invoke,
    });

    const v2State = {
      visible: true,
      title: "与林溪通话中",
      placeholder: "等待画面…",
      dockLabel: "返回私聊",
      stopLabel: "结束通话",
      quality: "good" as const,
      mainSource: "remote-camera",
      thumbSource: "local-camera",
      screenOn: false,
      micOn: false,
      cameraOn: true,
      canFullscreen: false,
      hasThumb: true,
      mainMirrored: false,
      thumbMirrored: true,
      mainSwappable: false,
      thumbSwappable: true,
      epoch: 10,
      minimized: false,
      scope: "wao-only" as const,
      mutedSpeechHint: true,
      peerInitial: "林",
    };

    // 透传 v2 字段与新动作
    await expect(controller.api.openFloatingPip?.(v2State)).resolves.toBe(true);
    expect(tauriCalls.at(-1)).toEqual({
      cmd: "direct_media_pip_sync",
      args: { state: v2State },
    });

    await controller.api.pushFloatingPipFrame?.("main", "AAAA", 10);
    expect(tauriCalls.at(-1)).toEqual({
      cmd: "direct_media_pip_frame",
      args: { slot: "main", dataBase64: "AAAA", epoch: 10 },
    });

    const actions: string[] = [];
    const off = controller.api.onFloatingPipAction?.((act) => actions.push(act));
    controller.handleFloatingPipAction("toggle-minimize");
    controller.handleFloatingPipAction("toggle-scope");
    expect(actions).toEqual(["toggle-minimize", "toggle-scope"]);
    off?.();

    // closeFloatingPip(epoch) 推进 closedPipEpoch = 10
    await controller.api.closeFloatingPip?.(10);
    expect(tauriCalls.at(-1)).toEqual({
      cmd: "direct_media_pip_close",
      args: { epoch: 10 },
    });

    // 无参 closeFloatingPip() 仍保持向后兼容，且不回退 closedPipEpoch
    await controller.api.closeFloatingPip?.();
    expect(tauriCalls.at(-1)).toEqual({
      cmd: "direct_media_pip_close",
      args: undefined,
    });

    // 过期 epoch <= 10 的 open / update / pushFrame 必须静默丢弃（零 IPC 调用）
    const beforeStale = tauriCalls.length;
    await expect(
      controller.api.openFloatingPip?.({ ...v2State, epoch: 10 }),
    ).resolves.toBe(false);
    await expect(
      controller.api.updateFloatingPip?.({ ...v2State, epoch: 9 }),
    ).resolves.toBe(false);
    await controller.api.pushFloatingPipFrame?.("thumb", "BBBB", 10);
    expect(tauriCalls).toHaveLength(beforeStale);

    // 更大 epoch > 10 恢复放行
    await expect(
      controller.api.openFloatingPip?.({
        ...v2State,
        epoch: 11,
        minimized: true,
        scope: "always-on-top",
      }),
    ).resolves.toBe(true);
    expect(tauriCalls).toHaveLength(beforeStale + 1);
    controller.dispose();

    // 独立聊天窗 bridge 控制器同步校验 v2 字段、新动作、无参/带参关闭与过期 epoch 丢弃
    const bridgeCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bridgeCalls.push({ url, body });
      if (url === "/_wao_bridge/direct_media_pip_sync") {
        return jsonResponse({ code: 0, data: Boolean(body.visible) });
      }
      return jsonResponse({ code: 0, data: true });
    });

    const bridge = createBridgeChatDirectMediaController({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      win: window,
      pollRetryMs: 10,
    });
    try {
      await expect(bridge.api.openFloatingPip?.(v2State)).resolves.toBe(true);
      expect(bridgeCalls.at(-1)?.body.scope).toBe("wao-only");
      expect(bridgeCalls.at(-1)?.body.peerInitial).toBe("林");
      expect(bridgeCalls.at(-1)?.body.mutedSpeechHint).toBe(true);

      const bridgeActions: string[] = [];
      const offBridge = bridge.api.onFloatingPipAction?.((act) => bridgeActions.push(act));
      window.dispatchEvent(
        new CustomEvent("wao-direct-media-pip-action", { detail: { action: "toggle-minimize" } }),
      );
      window.dispatchEvent(
        new CustomEvent("wao-direct-media-pip-action", { detail: { action: "toggle-scope" } }),
      );
      expect(bridgeActions).toEqual(["toggle-minimize", "toggle-scope"]);
      offBridge?.();

      await bridge.api.closeFloatingPip?.(20);
      expect(bridgeCalls.at(-1)).toEqual({
        url: "/_wao_bridge/direct_media_pip_close",
        body: { epoch: 20 },
      });
      await bridge.api.closeFloatingPip?.();
      expect(bridgeCalls.at(-1)).toEqual({
        url: "/_wao_bridge/direct_media_pip_close",
        body: {},
      });

      const beforeBridgeStale = bridgeCalls.length;
      await expect(
        bridge.api.openFloatingPip?.({ ...v2State, epoch: 20 }),
      ).resolves.toBe(false);
      await bridge.api.pushFloatingPipFrame?.("main", "CCCC", 19);
      expect(bridgeCalls).toHaveLength(beforeBridgeStale);

      await expect(
        bridge.api.openFloatingPip?.({ ...v2State, epoch: 21, scope: "always-on-top" }),
      ).resolves.toBe(true);
      expect(bridgeCalls).toHaveLength(beforeBridgeStale + 1);
    } finally {
      bridge.dispose();
    }
  });

  it("向后兼容透传 connectionState/connectionError 并校验与派发 retry 动作", async () => {
    expect(isValidDirectMediaPipAction("retry")).toBe(true);

    const tauriCalls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invokeImpl = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      tauriCalls.push({ cmd, args });
      if (cmd === "direct_media_pip_sync") {
        return Boolean((args?.state as { visible?: boolean } | undefined)?.visible);
      }
      return null;
    });

    const controller = createDirectMediaController({
      isSupported: () => true,
      getActiveProfile: () => "profile-l1",
      invokeImpl: invokeImpl as unknown as typeof import("@tauri-apps/api/core").invoke,
    });

    const baseState = {
      visible: true,
      title: "正在查看娃弟的屏幕 · 摄像头已开启",
      placeholder: "等待画面…",
      dockLabel: "还原停靠",
      stopLabel: "退出观看",
      quality: "poor" as const,
      mainSource: "remote-screen",
      thumbSource: "local-camera",
      screenOn: false,
      micOn: true,
      cameraOn: true,
      canFullscreen: true,
      hasThumb: true,
      mainMirrored: false,
      thumbMirrored: true,
      mainSwappable: false,
      thumbSwappable: true,
      epoch: 30,
      minimized: false,
      scope: "wao-only" as const,
    };

    // 老调用方不传 connectionState / connectionError 时保持原行为
    await expect(controller.api.openFloatingPip?.(baseState)).resolves.toBe(true);
    expect(tauriCalls.at(-1)).toEqual({
      cmd: "direct_media_pip_sync",
      args: { state: baseState },
    });

    // 新调用方透传 failed / disconnected / nat-failed 与 connectionError
    const failureState = {
      ...baseState,
      epoch: 31,
      connectionState: "nat-failed" as const,
      connectionError: "NAT 穿透失败：TURN 中继未配置",
    };
    await expect(controller.api.updateFloatingPip?.(failureState)).resolves.toBe(true);
    expect(tauriCalls.at(-1)).toEqual({
      cmd: "direct_media_pip_sync",
      args: { state: failureState },
    });

    await expect(
      controller.api.updateFloatingPip?.({
        ...baseState,
        epoch: 32,
        connectionState: "disconnected",
      }),
    ).resolves.toBe(true);

    const actions: string[] = [];
    const off = controller.api.onFloatingPipAction?.((act) => actions.push(act));
    controller.handleFloatingPipAction("retry");
    expect(actions).toEqual(["retry"]);
    off?.();
    controller.dispose();

    const bridgeCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bridgeCalls.push({ url, body });
      if (url === "/_wao_bridge/direct_media_pip_sync") {
        return jsonResponse({ code: 0, data: Boolean(body.visible) });
      }
      return jsonResponse({ code: 0, data: true });
    });

    const bridge = createBridgeChatDirectMediaController({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      win: window,
      pollRetryMs: 10,
    });
    try {
      await expect(
        bridge.api.openFloatingPip?.({
          ...baseState,
          epoch: 40,
          connectionState: "failed",
          connectionError: "ICE 连接超时",
        }),
      ).resolves.toBe(true);
      expect(bridgeCalls.at(-1)?.body.connectionState).toBe("failed");
      expect(bridgeCalls.at(-1)?.body.connectionError).toBe("ICE 连接超时");

      const bridgeActions: string[] = [];
      const offBridge = bridge.api.onFloatingPipAction?.((act) => bridgeActions.push(act));
      window.dispatchEvent(
        new CustomEvent("wao-direct-media-pip-action", { detail: { action: "retry" } }),
      );
      expect(bridgeActions).toEqual(["retry"]);
      offBridge?.();
    } finally {
      bridge.dispose();
    }
  });
});
