import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelQueuedHandoff,
  getNeedsYouSnapshot,
  getRegiaSnapshot,
  listQueuedHandoffs,
  normalizeOrcaBridgeError,
  openWorker,
  orcaBridgeCall,
  retryQueuedHandoff,
  type OrcaSendResultDto,
  type OrcaStatusAndBotsDto,
  type QueuedHandoff,
  type RegiaSnapshotDto,
} from "./orcaBridge";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

describe("orcaBridgeCall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("将 Tauri invoke 抛出的字符串 rejection 包装为 Error 并保留原文", async () => {
    const messages = [
      "单次最多附带 60 个图片或文件",
      "单次附带附件总大小超过 200 MB 上限，已中止发送",
    ];
    for (const message of messages) {
      invokeMock.mockRejectedValueOnce(message);
      let caught: unknown;
      try {
        await orcaBridgeCall("orca_send", { botId: "bot_1" });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe(message);
    }
  });

  it("原样透传 Error 实例", async () => {
    const originalError = new Error("原始桥接异常");
    invokeMock.mockRejectedValueOnce(originalError);
    let caught: unknown;
    try {
      await orcaBridgeCall("orca_send", {});
    } catch (err) {
      caught = err;
    }
    expect(caught).toBe(originalError);
  });

  it("将非 Error 的其他 rejection 值标准化为 Error", () => {
    const numeric = normalizeOrcaBridgeError(502);
    expect(numeric).toBeInstanceOf(Error);
    expect(numeric.message).toBe("502");

    const objectWithMessage = normalizeOrcaBridgeError({ message: "权限不足" });
    expect(objectWithMessage).toBeInstanceOf(Error);
    expect(objectWithMessage.message).toBe("权限不足");

    const emptyString = normalizeOrcaBridgeError("   ");
    expect(emptyString).toBeInstanceOf(Error);
    expect(emptyString.message).toBe("Orca 本机桥接调用失败");
  });

  it("成功时通过 workspace 命令透传 action 与 args 并返回结果", async () => {
    const expected = { ok: true, channel: "agent_send" };
    invokeMock.mockResolvedValueOnce(expected);

    const args = { botId: "bot_1", mode: "home" };
    const result = await orcaBridgeCall("orca_send", args);

    expect(result).toEqual(expected);
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith("workspace", {
      action: "orca_send",
      profile: "",
      args,
    });
  });

  it("独立消息窗口模式下通过 /_wao_bridge/ 通信并透出失败原因", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: { bots: [] } }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 400, message: "单次最多附带 60 个图片或文件" }), {
          status: 400,
        }),
      );

    const okResult = await orcaBridgeCall(
      "orca_bots",
      { refresh: true },
      { isBridgeChat: true, fetchImpl: fetchMock },
    );
    expect(okResult).toEqual({ bots: [] });
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/_wao_bridge/orca_bots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh: true }),
    });

    await expect(
      orcaBridgeCall(
        "orca_send",
        { botId: "bot_1" },
        { isBridgeChat: true, fetchImpl: fetchMock },
      ),
    ).rejects.toThrow("单次最多附带 60 个图片或文件");
  });

  it("支持附件静默预热与取消预热的 Tauri 与独立消息窗调用", async () => {
    invokeMock
      .mockResolvedValueOnce({ ok: true, generation: 7 })
      .mockResolvedValueOnce({ ok: true });

    const warmRes = await orcaBridgeCall("orca_warm_attachments", {
      paths: ["/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/1"],
    });
    expect(warmRes).toEqual({ ok: true, generation: 7 });
    expect(invokeMock).toHaveBeenNthCalledWith(1, "workspace", {
      action: "orca_warm_attachments",
      profile: "",
      args: { paths: ["/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/1"] },
    });

    const cancelRes = await orcaBridgeCall("orca_cancel_warm_attachments", { generation: 7 });
    expect(cancelRes).toEqual({ ok: true });
    expect(invokeMock).toHaveBeenNthCalledWith(2, "workspace", {
      action: "orca_cancel_warm_attachments",
      profile: "",
      args: { generation: 7 },
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: { ok: true, generation: 9 } }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: { ok: true } }), { status: 200 }),
      );
    expect(
      await orcaBridgeCall(
        "orca_warm_attachments",
        { paths: ["/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/2"] },
        { isBridgeChat: true, fetchImpl: fetchMock },
      ),
    ).toEqual({ ok: true, generation: 9 });
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/_wao_bridge/orca_warm_attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths: ["/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/2"] }),
    });
    expect(
      await orcaBridgeCall(
        "orca_cancel_warm_attachments",
        { generation: 9 },
        { isBridgeChat: true, fetchImpl: fetchMock },
      ),
    ).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/_wao_bridge/orca_cancel_warm_attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ generation: 9 }),
    });
  });
});

describe("getRegiaSnapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("默认透传 { force: false }，显式传入 force: true 时透传 { force: true }", async () => {
    const sample: RegiaSnapshotDto = {
      fetchedAt: 1767149400000,
      installed: true,
      running: true,
      summary: { needsYou: 1, workingBots: 1, activeWorkers: 2, openPrs: 1 },
      bots: [
        {
          id: "bot-1",
          name: "WAO-研发负责人",
          state: "needs_you",
          currentTask: "实现 regia-deck-v1",
          needsYouCount: 1,
          workerCount: 2,
        },
      ],
      workers: [],
      items: [],
    };
    invokeMock.mockResolvedValueOnce(sample).mockResolvedValueOnce(sample);

    const first = await getRegiaSnapshot();
    expect(first).toEqual({ ...sample, openPrs: [] });
    expect(invokeMock).toHaveBeenNthCalledWith(1, "orca_regia_snapshot", {
      force: false,
    });

    const second = await getRegiaSnapshot({ force: true });
    expect(second).toEqual({ ...sample, openPrs: [] });
    expect(invokeMock).toHaveBeenNthCalledWith(2, "orca_regia_snapshot", {
      force: true,
    });
  });

  it("透传 regia-deck-v2 扩展字段与 targetEnv 定向刷新参数", async () => {
    const v2Sample: RegiaSnapshotDto = {
      fetchedAt: 1767149400000,
      installed: true,
      running: true,
      summary: { needsYou: 1, workingBots: 1, activeWorkers: 1, openPrs: 1 },
      bots: [
        {
          id: "rd24",
          name: "WAO-研发负责人（24h）",
          state: "needs_you",
          currentTask: "秒级同步",
          needsYouCount: 1,
          workerCount: 1,
          environment: "Home-Win32G",
          hostName: "Home-Win32G",
          model: "gemini-4-neon",
          updatedAt: 1767149400000,
        },
      ],
      workers: [
        {
          id: "w-1",
          botId: "rd24",
          label: "pacu",
          state: "running",
          branch: "feat/regia-v2",
          prNumber: 477,
          prUrl: "https://github.com/wayuwadi/wao/pull/477",
          environment: "Home-Win32G",
          dispatchId: "ctx_abc",
          chatId: "chat_abc",
          worktree: "wayuwadi/wao/pacu",
          elapsedSec: 120,
          recentSummary: "运行门禁测试",
        },
      ],
      items: [
        {
          uid: "item-178",
          number: 178,
          botId: "rd24",
          botName: "WAO-研发负责人（24h）",
          title: "确认方案",
          status: "needs_you",
          environment: "Home-Win32G",
          hostName: "Home-Win32G",
        },
      ],
      openPrs: [
        {
          number: 477,
          title: "决策中心秒级同步",
          url: "https://github.com/wayuwadi/wao/pull/477",
          repo: "wayuwadi/wao",
          branch: "feat/regia-v2",
          botId: "rd24",
          workerId: "w-1",
          state: "OPEN",
        },
      ],
    };
    invokeMock.mockResolvedValueOnce(v2Sample);

    const res = await getRegiaSnapshot({ force: true, targetEnv: "  Home-Win32G  " });
    expect(res).toEqual(v2Sample);
    expect(invokeMock).toHaveBeenCalledWith("orca_regia_snapshot", {
      force: true,
      targetEnv: "Home-Win32G",
    });
  });

  it("支持 openWorker 与 getNeedsYouSnapshot 的 Tauri 与独立消息窗参数透传", async () => {
    invokeMock
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce("工作区不存在")
      .mockResolvedValueOnce({
        installed: true,
        running: true,
        updatedAt: 1000,
        worktreesUpdatedAt: 900,
        needsYouCount: 0,
        workingCount: 0,
        items: [],
        bots: [],
      });

    expect(
      await openWorker({
        dispatchId: "ctx_1",
        chatId: "chat_1",
        worktree: "wayuwadi/wao/pacu",
        botId: "rd24",
        environment: "Home-Win32G",
      }),
    ).toBe(true);
    expect(invokeMock).toHaveBeenNthCalledWith(1, "orca_open_worker", {
      request: {
        dispatchId: "ctx_1",
        chatId: "chat_1",
        worktree: "wayuwadi/wao/pacu",
        botId: "rd24",
        environment: "Home-Win32G",
      },
    });

    await expect(openWorker({ botId: "rd24" })).rejects.toThrow("工作区不存在");

    await getNeedsYouSnapshot({
      forceRefresh: true,
      forceRemote: true,
      includeWorktrees: false,
      targetEnv: " Home-Win32G ",
    });
    expect(invokeMock).toHaveBeenNthCalledWith(3, "workspace", {
      action: "orca_needs_you_snapshot",
      profile: "",
      args: {
        forceRefresh: true,
        forceRemote: true,
        includeWorktrees: false,
        targetEnv: "Home-Win32G",
      },
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: true }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              installed: true,
              running: true,
              updatedAt: 1,
              worktreesUpdatedAt: 0,
              needsYouCount: 0,
              workingCount: 0,
              items: [],
              bots: [],
            },
          }),
          { status: 200 },
        ),
      );

    expect(
      await openWorker(
        { botId: "rd24", worktree: "pacu", environment: "local" },
        { isBridgeChat: true, fetchImpl: fetchMock },
      ),
    ).toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/_wao_bridge/orca_open_worker", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botId: "rd24", worktree: "pacu", environment: "local" }),
    });

    await getNeedsYouSnapshot(
      { forceRefresh: true, targetEnv: "local" },
      { isBridgeChat: true, fetchImpl: fetchMock },
    );
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/_wao_bridge/orca_needs_you_snapshot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ forceRefresh: true, targetEnv: "local" }),
    });
  });

  it("底层 invoke 抛错或返回非法结构时安全 resolve 回退 DTO 且永不 reject", async () => {
    invokeMock.mockRejectedValueOnce(new Error("守护进程未启动"));

    const fallbackFromErr = await getRegiaSnapshot({ force: false });
    expect(fallbackFromErr.installed).toBe(false);
    expect(fallbackFromErr.running).toBe(false);
    expect(fallbackFromErr.error).toBe("守护进程未启动");
    expect(fallbackFromErr.summary).toEqual({
      needsYou: 0,
      workingBots: 0,
      activeWorkers: 0,
      openPrs: 0,
    });
    expect(fallbackFromErr.bots).toEqual([]);
    expect(fallbackFromErr.workers).toEqual([]);
    expect(fallbackFromErr.items).toEqual([]);
    expect(typeof fallbackFromErr.fetchedAt).toBe("number");

    invokeMock.mockResolvedValueOnce(null);
    const fallbackFromInvalid = await getRegiaSnapshot();
    expect(fallbackFromInvalid.installed).toBe(false);
    expect(fallbackFromInvalid.running).toBe(false);
    expect(fallbackFromInvalid.error).toBe("Orca 实时快照响应无效");
  });
});

describe("multihost discovery and offline handoff queue bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("透传多机分组机器人列表与乐观排队态字段", async () => {
    const grouped: OrcaStatusAndBotsDto = {
      installed: true,
      running: true,
      cachedAt: "2026-12-31T08:00:00Z",
      stale: false,
      bots: [
        {
          id: "mac-1",
          name: "Mac 研发",
          agent: "antigravity",
          paused: false,
          specialty: "macOS",
          hasHomeChat: true,
          chatCount: 2,
          environment: "local",
          hostName: "MyMac",
          isLocal: true,
          reachable: true,
          cachedAt: "2026-12-31T08:00:00Z",
          stale: false,
        },
        {
          id: "win-1",
          name: "WAO-24h",
          agent: "antigravity",
          paused: false,
          specialty: "24h",
          hasHomeChat: true,
          chatCount: 1,
          environment: "env-home-win",
          hostName: "Home-Win32G",
          isLocal: false,
          serverId: "env-home-win",
          reachable: true,
          cachedAt: "2026-12-31T08:00:00Z",
          stale: false,
        },
      ],
      groups: [
        {
          environment: "local",
          hostName: "MyMac",
          isLocal: true,
          reachable: true,
          cachedAt: "2026-12-31T08:00:00Z",
          stale: false,
          bots: [],
        },
        {
          environment: "env-home-win",
          hostName: "Home-Win32G",
          isLocal: false,
          serverId: "env-home-win",
          reachable: true,
          cachedAt: "2026-12-31T08:00:00Z",
          stale: false,
          bots: [],
        },
      ],
    };
    const queuedReply: OrcaSendResultDto = {
      ok: true,
      status: "queued",
      queueId: "hq_demo1",
      queuedAt: "2026-12-31T08:01:00Z",
      targetEnvironment: "env-home-win",
      reason: "offline",
    };
    invokeMock.mockResolvedValueOnce(grouped).mockResolvedValueOnce(queuedReply);

    const botsRes = await orcaBridgeCall<OrcaStatusAndBotsDto>("orca_bots", { refresh: false });
    expect(botsRes.groups).toHaveLength(2);
    expect(botsRes.bots[1]?.hostName).toBe("Home-Win32G");
    expect(botsRes.cachedAt).toBe("2026-12-31T08:00:00Z");

    const sendRes = await orcaBridgeCall<OrcaSendResultDto>("orca_send", { botId: "win-1" });
    expect(sendRes.status).toBe("queued");
    expect(sendRes.queueId).toBe("hq_demo1");
    expect(sendRes.reason).toBe("offline");
  });

  it("在 Tauri invoke 模式下支持 list/retry/cancel 离线队列并标准化错误", async () => {
    const sampleQueue: QueuedHandoff[] = [
      {
        queueId: "hq_1",
        roomId: "room-1",
        messageIds: ["101", "102"],
        targetBot: "WAO-24h",
        targetEnvironment: "env-home-win",
        hostName: "Home-Win32G",
        queuedAt: "2026-12-31T08:00:00Z",
        attempts: 1,
        nextRetryAt: "2026-12-31T08:00:15Z",
        status: "queued",
      },
    ];
    invokeMock
      .mockResolvedValueOnce(sampleQueue)
      .mockResolvedValueOnce({ ok: true, status: "sent", queueId: "hq_1" })
      .mockResolvedValueOnce({ ok: true, queueId: "hq_1" })
      .mockRejectedValueOnce("队列繁忙");

    expect(await listQueuedHandoffs()).toEqual(sampleQueue);
    expect(invokeMock).toHaveBeenNthCalledWith(1, "orca_list_queued_handoffs", {});

    expect(await retryQueuedHandoff("hq_1")).toEqual({ ok: true, status: "sent", queueId: "hq_1" });
    expect(invokeMock).toHaveBeenNthCalledWith(2, "orca_retry_queued_handoff", {
      queueId: "hq_1",
    });

    expect(await cancelQueuedHandoff("hq_1")).toEqual({ ok: true, queueId: "hq_1" });
    expect(invokeMock).toHaveBeenNthCalledWith(3, "orca_cancel_queued_handoff", {
      queueId: "hq_1",
    });

    await expect(listQueuedHandoffs()).rejects.toThrow("队列繁忙");
  });

  it("在独立消息窗口模式下通过 /_wao_bridge/ 调用离线队列接口", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: [] }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ code: 0, data: { ok: true, status: "queued", queueId: "hq_2" } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: { ok: true, queueId: "hq_2" } }), {
          status: 200,
        }),
      );

    expect(await listQueuedHandoffs({ isBridgeChat: true, fetchImpl: fetchMock })).toEqual([]);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/_wao_bridge/orca_handoff_queue_list", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(
      await retryQueuedHandoff("hq_2", { isBridgeChat: true, fetchImpl: fetchMock }),
    ).toEqual({ ok: true, status: "queued", queueId: "hq_2" });
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/_wao_bridge/orca_handoff_queue_retry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ queueId: "hq_2" }),
    });

    expect(
      await cancelQueuedHandoff("hq_2", { isBridgeChat: true, fetchImpl: fetchMock }),
    ).toEqual({ ok: true, queueId: "hq_2" });
    expect(fetchMock).toHaveBeenNthCalledWith(3, "/_wao_bridge/orca_handoff_queue_cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ queueId: "hq_2" }),
    });
  });
});
