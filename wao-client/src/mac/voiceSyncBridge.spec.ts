import { describe, expect, it, vi } from "vitest";
import {
  createVoiceSyncController,
  type VoiceImportProgressPayload,
  type VoiceRecordingSyncPayload,
  type VoiceSyncedEventPayload,
} from "./voiceSyncBridge";

function makeRecord(
  id: string,
  version: number,
  recordedAt: number,
  overrides: Partial<VoiceRecordingSyncPayload> = {},
): VoiceRecordingSyncPayload {
  return {
    source: "wetype_mac",
    externalVoiceId: id,
    externalVersion: version,
    title: `录音 ${id}`,
    recordedAt,
    durationMs: 12_000,
    transcriptText: `转写内容 ${id}`,
    rawHtml: `<p>摘要 ${id}</p>`,
    shareToken: `tok-${id}`,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("voiceSyncBridge", () => {
  it("暴露完整 5 方法契约并正确处理 getStatus、setEnabled 与目录缺失降级", async () => {
    let available = true;
    let enabled = false;
    let lastSyncAt: number | undefined;
    const nativeCalls: Array<{ action: string; args?: Record<string, unknown> }> = [];

    const controller = createVoiceSyncController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      isUpdating: () => false,
      ensureConnected: async () => true,
      callNative: async <T,>(action: string, args?: Record<string, unknown>) => {
        nativeCalls.push({ action, args });
        if (action === "wetype_voice_status") {
          return {
            available,
            enabled: available ? enabled : false,
            totalFinal: available ? 126 : 0,
            pendingCount: available ? 126 : 0,
            ...(available && lastSyncAt ? { lastSyncAt } : {}),
          } as T;
        }
        if (action === "wetype_voice_set_enabled") {
          enabled = Boolean(args?.enabled);
          return { available, enabled } as T;
        }
        if (action === "wetype_voice_list_history") {
          return { available, items: [] } as T;
        }
        throw new Error(`unexpected action ${action}`);
      },
    });

    const api = controller.api;
    expect(typeof api.getStatus).toBe("function");
    expect(typeof api.setEnabled).toBe("function");
    expect(typeof api.importHistory).toBe("function");
    expect(typeof api.onSynced).toBe("function");
    expect(typeof api.onImportProgress).toBe("function");

    await expect(api.getStatus()).resolves.toEqual({
      available: true,
      enabled: false,
      totalFinal: 126,
      pendingCount: 126,
      syncing: false,
    });

    await api.setEnabled(true);
    await controller.triggerAutoBackfill();
    expect(nativeCalls).toContainEqual({
      action: "wetype_voice_set_enabled",
      args: { enabled: true },
    });

    lastSyncAt = 1798000000000;
    await expect(api.getStatus()).resolves.toEqual({
      available: true,
      enabled: true,
      totalFinal: 126,
      pendingCount: 126,
      syncing: false,
      lastSyncAt: 1798000000000,
    });

    // 目录缺失时优雅降级为 available: false，不抛错
    available = false;
    await expect(api.getStatus()).resolves.toEqual({
      available: false,
      enabled: false,
      totalFinal: 0,
      pendingCount: 0,
      syncing: false,
    });
  });

  it("importHistory({ limit: 10 }) 透传 limit 并在限流间隔下顺序导入", async () => {
    const records = Array.from({ length: 12 }, (_, idx) =>
      makeRecord(`v-${idx + 1}`, 10, 1798000000000 - idx * 1000),
    );
    const syncedVersions = new Map<string, number>();
    const sleeps: number[] = [];
    const progressLog: VoiceImportProgressPayload[] = [];
    const syncedLog: VoiceSyncedEventPayload[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? "{}")) as VoiceRecordingSyncPayload;
      return jsonResponse({
        code: 0,
        message: "ok",
        data: {
          id: `srv-${req.externalVoiceId}`,
          status: "created",
          externalVersion: req.externalVersion,
          userEditedProtected: false,
          title: req.title,
        },
      });
    });

    let requestedLimit: number | undefined;
    const controller = createVoiceSyncController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      isUpdating: () => false,
      ensureConnected: async () => true,
      fetchImpl: fetchMock,
      throttleMs: 150,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      nowImpl: () => 1798000123456,
      callNative: async <T,>(action: string, args?: Record<string, unknown>) => {
        if (action === "wetype_voice_list_history") {
          requestedLimit = args?.limit as number | undefined;
          const sliced = requestedLimit ? records.slice(0, requestedLimit) : records;
          return {
            available: true,
            items: sliced.map((r) => ({
              externalVoiceId: r.externalVoiceId,
              externalVersion: r.externalVersion,
              recordedAt: r.recordedAt,
              title: r.title,
              syncedVersion: syncedVersions.get(r.externalVoiceId),
            })),
          } as T;
        }
        if (action === "wetype_voice_read_record") {
          const id = String(args?.externalVoiceId ?? "");
          const rec = records.find((r) => r.externalVoiceId === id) ?? null;
          return {
            available: true,
            enabled: true,
            record: rec,
            syncedVersion: syncedVersions.get(id) ?? null,
          } as T;
        }
        if (action === "wetype_voice_mark_synced") {
          syncedVersions.set(String(args?.externalVoiceId), Number(args?.externalVersion));
          return { ok: true } as T;
        }
        throw new Error(`unexpected ${action}`);
      },
    });

    const offProgress = controller.api.onImportProgress((p) => progressLog.push(p));
    const offSynced = controller.api.onSynced((p) => syncedLog.push(p));

    const summary = await controller.api.importHistory({ limit: 10 });
    expect(requestedLimit).toBe(10);
    expect(summary).toEqual({
      total: 10,
      created: 10,
      updated: 0,
      skipped: 0,
      failed: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(10);
    // 10 条网络请求之间共 9 次限流间隔
    expect(sleeps).toEqual(Array(9).fill(150));
    expect(progressLog).toEqual(
      Array.from({ length: 10 }, (_, idx) => ({ done: idx + 1, total: 10 })),
    );
    expect(syncedLog).toHaveLength(10);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/voice-recordings/sync");
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("PUT");

    offProgress();
    offSynced();
  });

  it("全量导入支持本地幂等跳过、服务端 updated(userEditedProtected)/unchanged、单项失败不中断与退订清理", async () => {
    const records = [
      makeRecord("v-skip-local", 5, 1798000005000),
      makeRecord("v-created", 1, 1798000004000),
      makeRecord("v-updated-protected", 3, 1798000003000, { shareToken: undefined }),
      makeRecord("v-unchanged-server", 2, 1798000002000),
      makeRecord("v-fail-500", 1, 1798000001000),
    ];
    const syncedVersions = new Map<string, number>([["v-skip-local", 5]]);
    const markedCalls: Array<Record<string, unknown>> = [];
    const sleeps: number[] = [];
    const sentBodies: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentBodies.push(body);
      const id = String(body.externalVoiceId);
      if (id === "v-created") {
        return jsonResponse({
          code: 0,
          message: "ok",
          data: {
            id: "rec-created",
            status: "created",
            externalVersion: 1,
            userEditedProtected: false,
            title: "录音 v-created",
          },
        });
      }
      if (id === "v-updated-protected") {
        return jsonResponse({
          code: 0,
          message: "ok",
          data: {
            id: "rec-updated",
            status: "updated",
            externalVersion: 3,
            userEditedProtected: true,
            title: "用户改过的标题",
          },
        });
      }
      if (id === "v-unchanged-server") {
        return jsonResponse({
          code: 0,
          message: "ok",
          data: {
            id: "rec-unchanged",
            status: "unchanged",
            externalVersion: 2,
            userEditedProtected: false,
            title: "录音 v-unchanged-server",
          },
        });
      }
      return jsonResponse({ code: 500, message: "服务端临时异常", data: null }, 500);
    });

    const controller = createVoiceSyncController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      isUpdating: () => false,
      ensureConnected: async () => true,
      fetchImpl: fetchMock,
      throttleMs: 120,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      nowImpl: () => 1798000200000,
      callNative: async <T,>(action: string, args?: Record<string, unknown>) => {
        if (action === "wetype_voice_list_history") {
          return {
            available: true,
            items: records.map((r) => ({
              externalVoiceId: r.externalVoiceId,
              externalVersion: r.externalVersion,
              recordedAt: r.recordedAt,
              title: r.title,
              syncedVersion: syncedVersions.get(r.externalVoiceId),
            })),
          } as T;
        }
        if (action === "wetype_voice_read_record") {
          const id = String(args?.externalVoiceId ?? "");
          const rec = records.find((r) => r.externalVoiceId === id) ?? null;
          return {
            available: true,
            enabled: true,
            record: rec,
            syncedVersion: syncedVersions.get(id) ?? null,
          } as T;
        }
        if (action === "wetype_voice_mark_synced") {
          markedCalls.push(args ?? {});
          syncedVersions.set(String(args?.externalVoiceId), Number(args?.externalVersion));
          return { ok: true } as T;
        }
        if (action === "wetype_voice_status") {
          return {
            available: true,
            enabled: true,
            totalFinal: records.length,
            pendingCount: 1,
            lastSyncAt: 1798000200000,
          } as T;
        }
        throw new Error(`unexpected ${action}`);
      },
    });

    const syncedEvents: VoiceSyncedEventPayload[] = [];
    const removedSyncedEvents: VoiceSyncedEventPayload[] = [];
    const progressEvents: VoiceImportProgressPayload[] = [];
    const removedProgressEvents: VoiceImportProgressPayload[] = [];

    const unsubSynced = controller.api.onSynced((p) => syncedEvents.push(p));
    const unsubRemovedSynced = controller.api.onSynced((p) => removedSyncedEvents.push(p));
    const unsubProgress = controller.api.onImportProgress((p) => progressEvents.push(p));
    const unsubRemovedProgress = controller.api.onImportProgress((p) =>
      removedProgressEvents.push(p),
    );
    unsubRemovedSynced();
    unsubRemovedProgress();

    const result = await controller.api.importHistory();
    expect(result).toEqual({
      total: 5,
      created: 1,
      updated: 1,
      skipped: 2,
      failed: 1,
    });

    // v-skip-local 未触发网络请求；其余 4 条之间共 3 次限流等待
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([120, 120, 120]);
    expect(sentBodies.map((b) => b.externalVoiceId)).toEqual([
      "v-created",
      "v-updated-protected",
      "v-unchanged-server",
      "v-fail-500",
    ]);
    // shareToken 为空时不应出现在请求体中
    expect("shareToken" in sentBodies[1]!).toBe(false);
    expect(sentBodies[0]?.shareToken).toBe("tok-v-created");

    // unchanged 不触发 onSynced，但写入本地版本映射避免重复请求
    expect(syncedEvents).toEqual([
      {
        id: "rec-created",
        title: "录音 v-created",
        status: "created",
        userEditedProtected: false,
        mode: "manual",
        silent: false,
      },
      {
        id: "rec-updated",
        title: "用户改过的标题",
        status: "updated",
        userEditedProtected: true,
        mode: "manual",
        silent: false,
      },
    ]);
    expect(markedCalls.map((c) => [c.externalVoiceId, c.status])).toEqual([
      ["v-created", "created"],
      ["v-updated-protected", "updated"],
      ["v-unchanged-server", "unchanged"],
    ]);
    expect(syncedVersions.get("v-unchanged-server")).toBe(2);

    expect(progressEvents).toEqual([
      { done: 1, total: 5 },
      { done: 2, total: 5 },
      { done: 3, total: 5 },
      { done: 4, total: 5 },
      { done: 5, total: 5 },
    ]);
    expect(removedSyncedEvents).toEqual([]);
    expect(removedProgressEvents).toEqual([]);

    // 失败错误体现在 getStatus().error
    const statusAfter = await controller.api.getStatus();
    expect(statusAfter.error).toBe("服务端临时异常");

    unsubSynced();
    unsubProgress();
  });

  it("自动监听与批量导入共享串行互斥锁，避免并发重复上报", async () => {
    const rec = makeRecord("v-race", 2, 1798000010000);
    const syncedVersions = new Map<string, number>();
    let releaseFirstFetch!: () => void;
    const firstFetchGate = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve;
    });
    let inFlight = 0;
    let maxConcurrent = 0;
    let fetchCount = 0;

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
      fetchCount++;
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      if (fetchCount === 1) {
        await firstFetchGate;
      }
      inFlight--;
      return jsonResponse({
        code: 0,
        message: "ok",
        data: {
          id: "srv-race",
          status: "created",
          externalVersion: 2,
          userEditedProtected: false,
          title: rec.title,
        },
      });
    });

    const controller = createVoiceSyncController({
      isSupported: () => true,
      getActiveProfile: () => "profile-1",
      isUpdating: () => false,
      ensureConnected: async () => true,
      fetchImpl: fetchMock,
      throttleMs: 0,
      callNative: async <T,>(action: string, args?: Record<string, unknown>) => {
        if (action === "wetype_voice_list_history") {
          return {
            available: true,
            items: [
              {
                externalVoiceId: rec.externalVoiceId,
                externalVersion: rec.externalVersion,
                recordedAt: rec.recordedAt,
                title: rec.title,
                syncedVersion: syncedVersions.get(rec.externalVoiceId),
              },
            ],
          } as T;
        }
        if (action === "wetype_voice_read_record") {
          return {
            available: true,
            enabled: true,
            record: rec,
            syncedVersion: syncedVersions.get(rec.externalVoiceId) ?? null,
          } as T;
        }
        if (action === "wetype_voice_mark_synced") {
          syncedVersions.set(String(args?.externalVoiceId), Number(args?.externalVersion));
          return { ok: true } as T;
        }
        if (action === "wetype_voice_status") {
          return {
            available: true,
            enabled: true,
            totalFinal: 1,
            pendingCount: syncedVersions.has(rec.externalVoiceId) ? 0 : 1,
          } as T;
        }
        throw new Error(`unexpected ${action}`);
      },
    });

    // 启动批量导入，同时触发同一录音的自动监听事件
    const importPromise = controller.api.importHistory();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // 导入进行中 getStatus().syncing === true
    expect((await controller.api.getStatus()).syncing).toBe(true);

    const candidatePromise = controller.handleCandidate({
      profile: "profile-1",
      externalVoiceId: "v-race",
      externalVersion: 2,
    });

    releaseFirstFetch();
    const [importResult] = await Promise.all([importPromise, candidatePromise]);

    expect(importResult).toEqual({
      total: 1,
      created: 1,
      updated: 0,
      skipped: 0,
      failed: 0,
    });
    expect(maxConcurrent).toBe(1);
    // 自动监听在拿锁后看到 syncedVersion >= 2，直接幂等跳过不再发二次请求
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await controller.api.getStatus()).syncing).toBe(false);
  });

  it("未登录、本地空间、更新中与登出时严格拦截并清理监听", async () => {
    let profile: string | null = null;
    let updating = false;
    const nativeMock = vi.fn();
    const fetchMock = vi.fn<typeof fetch>();

    const controller = createVoiceSyncController({
      isSupported: () => true,
      getActiveProfile: () => profile,
      isUpdating: () => updating,
      ensureConnected: async () => true,
      callNative: nativeMock,
      fetchImpl: fetchMock,
      throttleMs: 0,
    });

    // 1. 未登录态
    await expect(controller.api.getStatus()).resolves.toEqual({
      available: false,
      enabled: false,
      totalFinal: 0,
      pendingCount: 0,
      syncing: false,
    });
    await expect(controller.api.setEnabled(true)).rejects.toThrow("请先登录 WAO 账号");
    await expect(controller.api.importHistory()).rejects.toThrow("请先登录 WAO 账号");
    await controller.handleCandidate({
      profile: "profile-1",
      externalVoiceId: "v-1",
      externalVersion: 1,
    });
    expect(nativeMock).not.toHaveBeenCalled();

    // 2. 独立本地空间 ("local") 不允许云端同步
    profile = "local";
    await expect(controller.api.getStatus()).resolves.toEqual({
      available: false,
      enabled: false,
      totalFinal: 0,
      pendingCount: 0,
      syncing: false,
    });
    await expect(controller.api.setEnabled(true)).rejects.toThrow("请先登录 WAO 账号");

    // 3. 升级中门控
    profile = "profile-1";
    updating = true;
    await expect(controller.api.getStatus()).resolves.toEqual({
      available: false,
      enabled: false,
      totalFinal: 0,
      pendingCount: 0,
      syncing: false,
    });
    await expect(controller.api.setEnabled(true)).rejects.toThrow("正在更新工作区");
    await expect(controller.api.importHistory()).rejects.toThrow("正在更新工作区");

    // 4. 导入中途登出：立即中止并清理所有订阅者
    updating = false;
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    fetchMock.mockImplementationOnce(async () => {
      await fetchGate;
      return jsonResponse({
        code: 0,
        message: "ok",
        data: {
          id: "srv-1",
          status: "created",
          externalVersion: 1,
          userEditedProtected: false,
          title: "录音 1",
        },
      });
    });
    nativeMock.mockImplementation(async (action: string) => {
      if (action === "wetype_voice_list_history") {
        return {
          available: true,
          items: [
            {
              externalVoiceId: "v-1",
              externalVersion: 1,
              recordedAt: 1798000001000,
              title: "录音 1",
            },
            {
              externalVoiceId: "v-2",
              externalVersion: 1,
              recordedAt: 1798000000000,
              title: "录音 2",
            },
          ],
        };
      }
      if (action === "wetype_voice_read_record") {
        return {
          available: true,
          enabled: true,
          record: makeRecord("v-1", 1, 1798000001000),
          syncedVersion: null,
        };
      }
      return { ok: true };
    });

    const syncedAfterLogout = vi.fn();
    controller.api.onSynced(syncedAfterLogout);

    const runningImport = controller.api.importHistory();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // 模拟登出/锁屏
    profile = null;
    controller.reset({ clearListeners: true });
    releaseFetch();

    await expect(runningImport).rejects.toThrow("账号已切换或已退出登录");
    expect(syncedAfterLogout).not.toHaveBeenCalled();
    expect(
      nativeMock.mock.calls.some(([action]) => action === "wetype_voice_mark_synced"),
    ).toBe(false);
  });

  it("登录打开会话自动启动单飞最新优先补齐，携带 mode=auto/silent=true，不重入且与实时事件区分", async () => {
    // 列表按 recordedAt DESC（最新优先）返回
    const records = [
      makeRecord("v-newest", 1, 1798000030000),
      makeRecord("v-mid", 2, 1798000020000),
      makeRecord("v-oldest", 1, 1798000010000),
    ];
    const syncedVersions = new Map<string, number>();
    const uploadedOrder: string[] = [];
    const sleeps: number[] = [];
    const progressEvents: VoiceImportProgressPayload[] = [];
    const syncedEvents: VoiceSyncedEventPayload[] = [];
    let releaseFirstFetch!: () => void;
    const firstFetchGate = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve;
    });
    let fetchCalls = 0;

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      fetchCalls++;
      const body = JSON.parse(String(init?.body ?? "{}")) as VoiceRecordingSyncPayload;
      uploadedOrder.push(body.externalVoiceId);
      if (fetchCalls === 1) {
        await firstFetchGate;
      }
      return jsonResponse({
        code: 0,
        message: "ok",
        data: {
          id: `srv-${body.externalVoiceId}`,
          status: "created",
          externalVersion: body.externalVersion,
          userEditedProtected: false,
          title: body.title,
        },
      });
    });

    const controller = createVoiceSyncController({
      isSupported: () => true,
      getActiveProfile: () => "profile-auto",
      isUpdating: () => false,
      ensureConnected: async () => true,
      fetchImpl: fetchMock,
      throttleMs: 150,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      nowImpl: () => 1798000500000,
      callNative: async <T,>(action: string, args?: Record<string, unknown>) => {
        if (action === "wetype_voice_status") {
          return {
            available: true,
            enabled: true,
            totalFinal: records.length,
            pendingCount: records.length - syncedVersions.size,
          } as T;
        }
        if (action === "wetype_voice_list_history") {
          return {
            available: true,
            items: records.map((r) => ({
              externalVoiceId: r.externalVoiceId,
              externalVersion: r.externalVersion,
              recordedAt: r.recordedAt,
              title: r.title,
              syncedVersion: syncedVersions.get(r.externalVoiceId),
            })),
          } as T;
        }
        if (action === "wetype_voice_read_record") {
          const id = String(args?.externalVoiceId ?? "");
          const rec =
            records.find((r) => r.externalVoiceId === id) ??
            makeRecord(id, 3, 1798000040000);
          return {
            available: true,
            enabled: true,
            record: rec,
            syncedVersion: syncedVersions.get(id) ?? null,
          } as T;
        }
        if (action === "wetype_voice_mark_synced") {
          syncedVersions.set(String(args?.externalVoiceId), Number(args?.externalVersion));
          return { ok: true } as T;
        }
        throw new Error(`unexpected ${action}`);
      },
    });

    controller.api.onImportProgress((p) => progressEvents.push(p));
    controller.api.onSynced((e) => syncedEvents.push(e));

    // 登录会话自动启动后台补齐
    controller.onSessionOpened("profile-auto", null);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // 单飞不重入：进行中再次触发 triggerAutoBackfill / onOnline 不开启第二个队列
    const p2 = controller.triggerAutoBackfill();
    controller.onOnline();

    releaseFirstFetch();
    await p2;
    await vi.waitFor(() => expect(syncedEvents).toHaveLength(3));

    expect(uploadedOrder).toEqual(["v-newest", "v-mid", "v-oldest"]);
    expect(sleeps).toEqual([150, 150]);
    expect(progressEvents).toEqual([
      { done: 0, total: 3 },
      { done: 1, total: 3 },
      { done: 2, total: 3 },
      { done: 3, total: 3 },
    ]);
    expect(syncedEvents.every((e) => e.mode === "auto" && e.silent === true)).toBe(true);

    // 实时监听定稿事件携带 mode="live", silent=false
    await controller.handleCandidate({
      profile: "profile-auto",
      externalVoiceId: "v-live-now",
      externalVersion: 3,
    });
    expect(syncedEvents.at(-1)).toMatchObject({
      id: "srv-v-live-now",
      mode: "live",
      silent: false,
    });
  });

  it("显式暂停时不自动补齐，重新开启或离线恢复联网时自动续传，切号/登出立即取消", async () => {
    const records = [
      makeRecord("v-1", 1, 1798000020000),
      makeRecord("v-2", 1, 1798000010000),
    ];
    let profile: string | null = "profile-a";
    let enabled = false;
    let connected = false;
    const syncedVersions = new Map<string, number>();
    const uploaded: string[] = [];

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as VoiceRecordingSyncPayload;
      uploaded.push(body.externalVoiceId);
      return jsonResponse({
        code: 0,
        message: "ok",
        data: {
          id: `srv-${body.externalVoiceId}`,
          status: "created",
          externalVersion: body.externalVersion,
          userEditedProtected: false,
          title: body.title,
        },
      });
    });

    const controller = createVoiceSyncController({
      isSupported: () => true,
      getActiveProfile: () => profile,
      isUpdating: () => false,
      ensureConnected: async () => connected,
      fetchImpl: fetchMock,
      throttleMs: 0,
      callNative: async <T,>(action: string, args?: Record<string, unknown>) => {
        if (action === "wetype_voice_status") {
          return {
            available: true,
            enabled,
            totalFinal: records.length,
            pendingCount: records.length - syncedVersions.size,
          } as T;
        }
        if (action === "wetype_voice_set_enabled") {
          enabled = Boolean(args?.enabled);
          return { available: true, enabled } as T;
        }
        if (action === "wetype_voice_list_history") {
          return {
            available: true,
            items: records.map((r) => ({
              externalVoiceId: r.externalVoiceId,
              externalVersion: r.externalVersion,
              recordedAt: r.recordedAt,
              title: r.title,
              syncedVersion: syncedVersions.get(r.externalVoiceId),
            })),
          } as T;
        }
        if (action === "wetype_voice_read_record") {
          const id = String(args?.externalVoiceId ?? "");
          const rec = records.find((r) => r.externalVoiceId === id) ?? null;
          return {
            available: true,
            enabled,
            record: rec,
            syncedVersion: syncedVersions.get(id) ?? null,
          } as T;
        }
        if (action === "wetype_voice_mark_synced") {
          syncedVersions.set(String(args?.externalVoiceId), Number(args?.externalVersion));
          return { ok: true } as T;
        }
        throw new Error(`unexpected ${action}`);
      },
    });

    // 1. 显式暂停态登录：不触发任何上传
    controller.onSessionOpened("profile-a", null);
    await controller.triggerAutoBackfill();
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. 开启但离线：记录离线提示，不发网络请求
    await controller.api.setEnabled(true);
    await vi.waitFor(async () => {
      const st = await controller.api.getStatus();
      expect(st.error).toContain("当前离线");
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // 3. 恢复联网：onOnline 自动续传全部待同步项
    connected = true;
    controller.onOnline();
    await vi.waitFor(() => expect(uploaded).toEqual(["v-1", "v-2"]));
    expect(syncedVersions.size).toBe(2);

    // 4. 补齐中途切号立即取消，不标记旧账号已同步
    syncedVersions.clear();
    uploaded.length = 0;
    let releaseSecond!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    fetchMock.mockImplementationOnce(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as VoiceRecordingSyncPayload;
      uploaded.push(body.externalVoiceId);
      await gate;
      return jsonResponse({
        code: 0,
        message: "ok",
        data: {
          id: `srv-${body.externalVoiceId}`,
          status: "created",
          externalVersion: 1,
          userEditedProtected: false,
          title: body.title,
        },
      });
    });

    const running = controller.triggerAutoBackfill();
    await vi.waitFor(() => expect(uploaded).toEqual(["v-1"]));
    // 切换账号
    profile = "profile-b";
    enabled = false;
    controller.onSessionOpened("profile-b", "profile-a");
    releaseSecond();
    await running;
    // 旧请求返回后因 generation 失效不会写入 mark_synced，也不会继续同步 v-2
    expect(syncedVersions.size).toBe(0);
    expect(uploaded).toEqual(["v-1"]);
  });
});
