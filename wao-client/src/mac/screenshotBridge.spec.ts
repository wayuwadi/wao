import { afterEach, describe, expect, it, vi } from "vitest";
import { startBridgeChatScreenshot } from "./screenshotBridge";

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

  it("returns no attachment when the capture is cancelled", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ sessionId: "capture" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 })));
    await expect(startBridgeChatScreenshot("capture.png")).resolves.toBeNull();
  });
});
