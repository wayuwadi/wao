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
  environment?: string;
  hostName?: string;
  model?: string;
  updatedAt?: number;
}

export interface RegiaWorkerDto {
  id: string;
  botId: string;
  label: string;
  state: "running" | "idle";
  branch?: string;
  prNumber?: number;
  prUrl?: string;
  environment?: string;
  dispatchId?: string;
  chatId?: string;
  worktree?: string;
  startedAt?: number;
  elapsedSec?: number;
  recentSummary?: string;
}

export interface RegiaOpenPrDto {
  number: number;
  title: string;
  url: string;
  repo?: string;
  branch?: string;
  botId?: string;
  workerId?: string;
  state: string;
}

export interface RegiaItemDto {
  uid: string;
  number: number;
  botId: string;
  botName: string;
  title: string;
  status: "needs_you" | "in_progress" | "waiting" | "planned";
  updatedAt?: string;
  environment?: string;
  hostName?: string;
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
  openPrs?: RegiaOpenPrDto[];
}

export interface GetRegiaSnapshotOptions {
  force?: boolean;
  targetEnv?: string;
}

export interface OrcaOpenWorkerRequest {
  dispatchId?: string;
  chatId?: string;
  worktree?: string;
  botId?: string;
  environment?: string;
}

export interface OrcaNeedsYouSnapshotOptions {
  forceRefresh?: boolean;
  forceRemote?: boolean;
  includeWorktrees?: boolean;
  targetEnv?: string;
}

export interface OrcaNeedsYouItemDto {
  uid: string;
  number: number;
  botId: string;
  botName: string;
  environment?: string;
  serverName?: string;
  hostName?: string;
  title: string;
  status: string;
  lastEventId: string;
  questionEventId?: string;
  questionGist: string;
  questionText: string;
  decisions: Array<{
    question: string;
    replies: Array<{ label: string; detail?: string; recommended: boolean }>;
    multi: boolean;
  }>;
  lastActivityAt: number;
  createdAt: number;
  updatedAt: number;
  dedupeKey: string;
}

export interface OrcaBotRuntimeDto {
  id: string;
  name: string;
  agent: string;
  paused: boolean;
  specialty: string;
  needsYouCount: number;
  working: boolean;
  state: "working" | "idle" | "paused" | "offline";
  unread: boolean;
  lastSummary: string;
  lastActivityAt: number;
  environment?: string;
  serverName?: string;
  hostName?: string;
  model?: string;
  workerCount?: number;
}

export interface OrcaNeedsYouSnapshotDto {
  installed: boolean;
  running: boolean;
  updatedAt: number;
  worktreesUpdatedAt: number;
  needsYouCount: number;
  workingCount: number;
  items: OrcaNeedsYouItemDto[];
  bots: OrcaBotRuntimeDto[];
  error?: string;
}

export interface OrcaBotDto {
  id: string;
  name: string;
  agent: string;
  paused: boolean;
  specialty: string;
  hasHomeChat: boolean;
  chatCount: number;
  environment?: string;
  hostName?: string;
  isLocal?: boolean;
  serverId?: string;
  reachable?: boolean;
  cachedAt?: string;
  stale?: boolean;
}

export interface OrcaBotGroupDto {
  environment: string;
  hostName: string;
  isLocal: boolean;
  serverId?: string;
  reachable: boolean;
  cachedAt?: string;
  stale?: boolean;
  bots: OrcaBotDto[];
}

export interface OrcaStatusAndBotsDto {
  installed: boolean;
  running: boolean;
  executable?: string;
  cachedAt?: string;
  stale?: boolean;
  bots: OrcaBotDto[];
  groups?: OrcaBotGroupDto[];
  error?: string;
}

export type OrcaHandoffReason = "offline" | "network_retry" | "attachment_pending";

export interface OrcaSendResultDto {
  ok: boolean;
  status?: "sent" | "queued";
  queueId?: string;
  queuedAt?: string;
  targetEnvironment?: string;
  reason?: OrcaHandoffReason;
  channel?: "agent_send" | "orchestration_send";
  mode?: "home" | "new_chat";
  botId?: string;
  botName?: string;
  chatId?: string | null;
  requestId?: string | null;
  messageId?: string | null;
  delivery?: string | null;
  handoffId?: string;
  stagedFiles?: Array<{ marker: string; fileName: string; localPath: string }>;
  retryable?: boolean;
  retryRequestId?: string | null;
  error?: string;
}

export interface QueuedHandoff {
  queueId: string;
  roomId: string;
  messageIds: string[];
  targetBot: string;
  targetEnvironment?: string;
  hostName?: string;
  queuedAt: string;
  attempts: number;
  nextRetryAt?: string;
  status: "queued" | "sending" | "failed";
}

export interface RetryQueuedHandoffResult {
  ok: boolean;
  status: "sent" | "queued";
  queueId: string;
}

export interface CancelQueuedHandoffResult {
  ok: boolean;
  queueId: string;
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
    openPrs: [],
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
  const targetEnv = typeof options?.targetEnv === "string" ? options.targetEnv.trim() : "";
  const payload: { force: boolean; targetEnv?: string } = {
    force: Boolean(options?.force),
  };
  if (targetEnv) {
    payload.targetEnv = targetEnv;
  }
  try {
    const result = await invokeImpl<RegiaSnapshotDto>("orca_regia_snapshot", payload);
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
      return {
        ...result,
        openPrs: Array.isArray(result.openPrs) ? result.openPrs : [],
      };
    }
    return createRegiaFallbackSnapshot("Orca 实时快照响应无效");
  } catch (err) {
    const normalized = normalizeOrcaBridgeError(err, DEFAULT_REGIA_FALLBACK_ERROR);
    return createRegiaFallbackSnapshot(normalized.message);
  }
}

export async function openWorker(
  request: OrcaOpenWorkerRequest,
  options: OrcaBridgeCallOptions = {},
): Promise<boolean> {
  const { isBridgeChat = false, invokeImpl = invoke } = options;
  if (isBridgeChat) {
    return orcaBridgeCall<boolean>(
      "orca_open_worker",
      request as Record<string, unknown>,
      options,
    );
  }
  try {
    return await invokeImpl<boolean>("orca_open_worker", { request });
  } catch (err) {
    throw normalizeOrcaBridgeError(err);
  }
}

export async function getNeedsYouSnapshot(
  options: OrcaNeedsYouSnapshotOptions = {},
  bridgeOptions: OrcaBridgeCallOptions = {},
): Promise<OrcaNeedsYouSnapshotDto> {
  const args: Record<string, unknown> = {};
  if (options.forceRefresh !== undefined) args.forceRefresh = Boolean(options.forceRefresh);
  if (options.forceRemote !== undefined) args.forceRemote = Boolean(options.forceRemote);
  if (options.includeWorktrees !== undefined) {
    args.includeWorktrees = Boolean(options.includeWorktrees);
  }
  const targetEnv = typeof options.targetEnv === "string" ? options.targetEnv.trim() : "";
  if (targetEnv) {
    args.targetEnv = targetEnv;
  }
  return orcaBridgeCall<OrcaNeedsYouSnapshotDto>("orca_needs_you_snapshot", args, bridgeOptions);
}

export async function listQueuedHandoffs(
  options: OrcaBridgeCallOptions = {},
): Promise<QueuedHandoff[]> {
  const { isBridgeChat = false, invokeImpl = invoke } = options;
  if (isBridgeChat) {
    return orcaBridgeCall<QueuedHandoff[]>("orca_handoff_queue_list", {}, options);
  }
  try {
    const result = await invokeImpl<QueuedHandoff[]>("orca_list_queued_handoffs", {});
    return Array.isArray(result) ? result : [];
  } catch (err) {
    throw normalizeOrcaBridgeError(err);
  }
}

export async function retryQueuedHandoff(
  queueId: string,
  options: OrcaBridgeCallOptions = {},
): Promise<RetryQueuedHandoffResult> {
  const { isBridgeChat = false, invokeImpl = invoke } = options;
  if (isBridgeChat) {
    return orcaBridgeCall<RetryQueuedHandoffResult>(
      "orca_handoff_queue_retry",
      { queueId },
      options,
    );
  }
  try {
    return await invokeImpl<RetryQueuedHandoffResult>("orca_retry_queued_handoff", { queueId });
  } catch (err) {
    throw normalizeOrcaBridgeError(err);
  }
}

export async function cancelQueuedHandoff(
  queueId: string,
  options: OrcaBridgeCallOptions = {},
): Promise<CancelQueuedHandoffResult> {
  const { isBridgeChat = false, invokeImpl = invoke } = options;
  if (isBridgeChat) {
    return orcaBridgeCall<CancelQueuedHandoffResult>(
      "orca_handoff_queue_cancel",
      { queueId },
      options,
    );
  }
  try {
    return await invokeImpl<CancelQueuedHandoffResult>("orca_cancel_queued_handoff", { queueId });
  } catch (err) {
    throw normalizeOrcaBridgeError(err);
  }
}
