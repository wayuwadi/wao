import { beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeOrcaBridgeError, orcaBridgeCall } from "./orcaBridge";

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
