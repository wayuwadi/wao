import { invoke } from "@tauri-apps/api/core";

export interface OrcaBridgeCallOptions {
  isBridgeChat?: boolean;
  fetchImpl?: typeof fetch;
  invokeImpl?: typeof invoke;
}

export interface RegiaSummaryDto {
  needsYou: number;
  workingBots: number;
  activeWorkers: number;
  openPrs: number;
}

export interface RegiaBotDto {
  id: string;
  name: string;
  state: "working" | "needs_you" | "idle" | "paused" | "offline";
  currentTask?: string;
  needsYouCount: number;
  workerCount: number;
}

export interface RegiaWorkerDto {
  id: string;
  botId: string;
  label: string;
  state: "running" | "idle";
  branch?: string;
  prNumber?: number;
  prUrl?: string;
}

export interface RegiaItemDto {
  uid: string;
  number: number;
  botId: string;
  botName: string;
  title: string;
  status: "needs_you" | "in_progress" | "waiting" | "planned";
  updatedAt?: string;
}

export interface RegiaSnapshotDto {
  fetchedAt: number;
  installed?: boolean;
  running: boolean;
  error?: string;
  summary: RegiaSummaryDto;
  bots: RegiaBotDto[];
  workers: RegiaWorkerDto[];
  items: RegiaItemDto[];
}

export interface GetRegiaSnapshotOptions {
  force?: boolean;
}

const DEFAULT_ERROR_MESSAGE = "Orca 本机桥接调用失败";
const DEFAULT_REGIA_FALLBACK_ERROR = "暂时无法读取 Orca 实时状态";

export function createRegiaFallbackSnapshot(
  error = DEFAULT_REGIA_FALLBACK_ERROR,
  installed = false,
): RegiaSnapshotDto {
  return {
    fetchedAt: Date.now(),
    installed,
    running: false,
    error: error.trim() || DEFAULT_REGIA_FALLBACK_ERROR,
    summary: {
      needsYou: 0,
      workingBots: 0,
      activeWorkers: 0,
      openPrs: 0,
    },
    bots: [],
    workers: [],
    items: [],
  };
}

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

export async function getRegiaSnapshot(
  options: GetRegiaSnapshotOptions = {},
  bridgeOptions: Pick<OrcaBridgeCallOptions, "invokeImpl"> = {},
): Promise<RegiaSnapshotDto> {
  const { invokeImpl = invoke } = bridgeOptions;
  try {
    const result = await invokeImpl<RegiaSnapshotDto>("orca_regia_snapshot", {
      force: Boolean(options?.force),
    });
    if (
      result &&
      typeof result === "object" &&
      typeof result.fetchedAt === "number" &&
      typeof result.running === "boolean" &&
      result.summary &&
      Array.isArray(result.bots) &&
      Array.isArray(result.workers) &&
      Array.isArray(result.items)
    ) {
      return result;
    }
    return createRegiaFallbackSnapshot("Orca 实时快照响应无效");
  } catch (err) {
    const normalized = normalizeOrcaBridgeError(err, DEFAULT_REGIA_FALLBACK_ERROR);
    return createRegiaFallbackSnapshot(normalized.message);
  }
}
