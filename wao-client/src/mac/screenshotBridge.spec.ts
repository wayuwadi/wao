import { afterEach, describe, expect, it, vi } from "vitest";
import { startBridgeChatScreenshot, startDesktopScreenshot } from "./screenshotBridge";

describe("independent chat screenshot transport", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits for the result, then returns the selected PNG", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout });
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ sessionId: "capture" }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([137, 80, 78, 71])));
    vi.stubGlobal("fetch", fetch);

    const pending = startBridgeChatScreenshot("capture.png");
    await vi.advanceTimersByTimeAsync(300);
    const file = await pending;
    expect(file?.name).toBe("capture.png");
    expect(file?.type).toBe("image/png");
    expect(file?.size).toBe(4);
    expect(fetch).toHaveBeenNthCalledWith(
      2, "/_wao_bridge/screenshot_result", expect.objectContaining({
        body: JSON.stringify({ sessionId: "capture" }),
      }),
    );
  });

  it("returns MP4 with a video MIME type and file name", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({sessionId:"test"}))
      .mockResolvedValueOnce(new Response("0000ftypisom")));
    const file = await startBridgeChatScreenshot("demo.png","gif");
    expect(file?.type).toBe("video/mp4");
    expect(file?.name).toBe("demo.mp4");
  });

  it("requests GIF recording and keeps the animated file intact", async () => {
    const bytes = "GIF89a-data";
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ sessionId: "capture" }))
      .mockResolvedValueOnce(new Response(bytes));
    vi.stubGlobal("fetch", fetch);
    const file = await startBridgeChatScreenshot("capture.png", "gif");
    expect(fetch).toHaveBeenNthCalledWith(1, "/_wao_bridge/screenshot_start",
      expect.objectContaining({ body: JSON.stringify({ mode: "gif" }) }));
    expect(file?.name).toBe("capture.gif");
    expect(file?.type).toBe("image/gif");
    expect(await file?.text()).toEqual(bytes);
  });

  it("keeps an independent chat preview after rejection and acknowledges the retried original", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ sessionId: "chat-id" }))
      .mockResolvedValueOnce(new Response("GIF89a"))
      .mockResolvedValueOnce(new Response(null))
      .mockResolvedValueOnce(new Response("GIF89a"))
      .mockResolvedValueOnce(new Response(null));
    vi.stubGlobal("fetch", fetch);
    const accept = vi.fn().mockReturnValueOnce("原会话已切换").mockReturnValueOnce("");
    expect(await startBridgeChatScreenshot("chat.png", "gif", accept)).toBeNull();
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ mode: "gif", draft: true });
    const requests = fetch.mock.calls.slice(1).map(([, options]) => JSON.parse(options.body));
    expect(requests[1]).toEqual({ ...requests[0], error: "原会话已切换" });
    expect(requests[3]).toEqual({ ...requests[2], error: "" });
    expect(accept.mock.calls[1]![0].name).toBe("chat.gif");
  });

  it("returns no attachment when the capture is cancelled", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ sessionId: "capture" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 })));
    await expect(startBridgeChatScreenshot("capture.png")).resolves.toBeNull();
  });
});

const { invoke, listeners } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (key: string, cb: (event: { payload: unknown }) => void) => {
    listeners.set(key, cb);
    return () => listeners.delete(key);
  },
}));

it("ignores other sessions and tray errors even when the result precedes the start response", async () => {
  invoke.mockImplementationOnce(() => {
    listeners.get("screenshot-error")?.({ payload: "请先结束当前录屏" });
    listeners.get("screenshot-cancelled")!({ payload: { sessionId: "old" } });
    listeners.get("screenshot-result")!({ payload: { sessionId: "other", action: "return", resultId: "wrong" } });
    listeners.get("screenshot-result")!({ payload: { sessionId: "mine", action: "return", resultId: "right" } });
    return "mine";
  }).mockResolvedValueOnce(new TextEncoder().encode("GIF89a").buffer);
  const file = await startDesktopScreenshot({ target: "return", mode: "gif" });
  expect(file?.type).toBe("image/gif");
  expect(invoke).toHaveBeenLastCalledWith("screenshot_take_result", { resultId: "right" });
  expect(listeners.size).toBe(0);
});

it("keeps polling only the originating draft after a rejected delivery", async () => {
  invoke.mockReset();
  const bytes = new TextEncoder().encode("GIF89a").buffer;
  invoke.mockResolvedValueOnce("mine").mockResolvedValueOnce(bytes).mockResolvedValueOnce(new ArrayBuffer(0))
    .mockResolvedValueOnce(bytes).mockResolvedValueOnce(new ArrayBuffer(0));
  const acceptDraft = vi.fn().mockReturnValueOnce("附件已满").mockReturnValueOnce("");
  await expect(startDesktopScreenshot({ target: "return", mode: "gif", acceptDraft })).resolves.toBeNull();
  const requests = invoke.mock.calls.slice(1).map(([, body]) => body.args);
  expect(requests.every(item => item.sessionId === "mine")).toBe(true);
  expect(requests[1]).toEqual({ ...requests[0], error: "附件已满" });
  expect(requests[3]).toEqual({ ...requests[2], error: "" });
  expect(requests[0].ticket).not.toEqual(requests[2].ticket);
  expect(acceptDraft.mock.calls[1]![0].type).toBe("image/gif");
});
