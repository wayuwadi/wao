import { invoke } from "@tauri-apps/api/core";

export interface OrcaBridgeCallOptions {
  isBridgeChat?: boolean;
  fetchImpl?: typeof fetch;
  invokeImpl?: typeof invoke;
}

const DEFAULT_ERROR_MESSAGE = "Orca 本机桥接调用失败";

export function normalizeOrcaBridgeError(
  err: unknown,
  fallback = DEFAULT_ERROR_MESSAGE,
): Error {
  if (err instanceof Error) return err;
  if (typeof err === "string") {
    return new Error(err.trim() || fallback);
  }
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim()
  ) {
    return new Error((err as { message: string }).message.trim());
  }
  const text = err == null ? "" : String(err).trim();
  return new Error(text || fallback);
}

export async function orcaBridgeCall<T = unknown>(
  action: string,
  args: Record<string, unknown> = {},
  options: OrcaBridgeCallOptions = {},
): Promise<T> {
  const { isBridgeChat = false, fetchImpl = fetch, invokeImpl = invoke } = options;
  if (isBridgeChat) {
    const response = await fetchImpl("/_wao_bridge/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.code !== 0) {
      throw new Error(payload?.message || DEFAULT_ERROR_MESSAGE);
    }
    return payload.data as T;
  }
  try {
    return await invokeImpl<T>("workspace", { action, profile: "", args });
  } catch (err) {
    throw normalizeOrcaBridgeError(err);
  }
}
