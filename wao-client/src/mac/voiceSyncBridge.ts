export interface VoiceSyncStatus {
  available: boolean;
  enabled: boolean;
  totalFinal: number;
  pendingCount: number;
  syncing: boolean;
  lastSyncAt?: number;
  error?: string;
}

export interface VoiceImportHistoryOptions {
  limit?: number;
}

export interface VoiceImportHistoryResult {
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

export type VoiceSyncMode = "auto" | "live" | "manual";

export interface VoiceSyncedEventPayload {
  id: string;
  title: string;
  status: "created" | "updated";
  userEditedProtected: boolean;
  mode?: VoiceSyncMode;
  silent?: boolean;
}

export interface VoiceImportProgressPayload {
  done: number;
  total: number;
}

export interface WaoVoiceSyncBridge {
  getStatus(): Promise<VoiceSyncStatus>;
  setEnabled(enabled: boolean): Promise<void>;
  importHistory(opts?: VoiceImportHistoryOptions): Promise<VoiceImportHistoryResult>;
  onSynced(cb: (payload: VoiceSyncedEventPayload) => void): () => void;
  onImportProgress(cb: (p: VoiceImportProgressPayload) => void): () => void;
}

export interface VoiceRecordingSyncPayload {
  source: "wetype_mac";
  externalVoiceId: string;
  externalVersion: number;
  title: string;
  recordedAt: number;
  durationMs: number;
  transcriptText: string;
  rawHtml: string;
  shareToken?: string;
}

export interface VoiceCandidateEvent {
  profile: string;
  externalVoiceId: string;
  externalVersion: number;
}

interface NativeVoiceStatus {
  available: boolean;
  enabled: boolean;
  totalFinal: number;
  pendingCount: number;
  lastSyncAt?: number;
}

interface NativeHistoryItem {
  externalVoiceId: string;
  externalVersion: number;
  recordedAt: number;
  title: string;
  syncedVersion?: number;
}

interface NativeHistoryList {
  available: boolean;
  items: NativeHistoryItem[];
}

interface NativeReadRecordResult {
  available: boolean;
  enabled: boolean;
  record: VoiceRecordingSyncPayload | null;
  syncedVersion: number | null;
}

interface ServerVoiceSyncData {
  id: string;
  status: "created" | "updated" | "unchanged";
  externalVersion: number;
  userEditedProtected: boolean;
  title: string;
}

export interface VoiceSyncControllerDeps {
  isSupported: () => boolean;
  getActiveProfile: () => string | null;
  isUpdating: () => boolean;
  ensureConnected: (force?: boolean) => Promise<boolean>;
  callNative: <T = unknown>(action: string, args?: Record<string, unknown>) => Promise<T>;
  fetchImpl?: typeof fetch;
  throttleMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  nowImpl?: () => number;
}

export interface VoiceSyncController {
  api: WaoVoiceSyncBridge;
  handleCandidate(event: VoiceCandidateEvent | null | undefined): Promise<void>;
  onSessionOpened(nextProfile: string | null | undefined, prevProfile?: string | null): void;
  onOnline(): void;
  triggerAutoBackfill(): Promise<void>;
  reset(options?: { clearListeners?: boolean }): void;
  dispose(): void;
}

declare global {
  interface Window {
    waoVoiceSync?: WaoVoiceSyncBridge;
  }
}

const DEFAULT_THROTTLE_MS = 150;

const UNAVAILABLE_STATUS: VoiceSyncStatus = {
  available: false,
  enabled: false,
  totalFinal: 0,
  pendingCount: 0,
  syncing: false,
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "string" && err.trim()) return err.trim();
  return fallback;
}

function buildSyncRequestBody(record: VoiceRecordingSyncPayload): Record<string, unknown> {
  const body: Record<string, unknown> = {
    source: "wetype_mac",
    externalVoiceId: record.externalVoiceId,
    externalVersion: record.externalVersion,
    title: record.title,
    recordedAt: record.recordedAt,
    durationMs: record.durationMs,
    transcriptText: record.transcriptText,
    rawHtml: record.rawHtml,
  };
  if (typeof record.shareToken === "string" && record.shareToken.trim()) {
    body.shareToken = record.shareToken.trim();
  }
  return body;
}

async function putVoiceRecording(
  fetchImpl: typeof fetch,
  record: VoiceRecordingSyncPayload,
): Promise<ServerVoiceSyncData> {
  const response = await fetchImpl("/api/voice-recordings/sync", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildSyncRequestBody(record)),
  });
  const envelope = (await response.json().catch(() => null)) as {
    code?: unknown;
    message?: unknown;
    data?: Record<string, unknown> | null;
  } | null;

  if (response.status === 401) {
    throw new Error("会话过期，请重新登录");
  }
  if (!response.ok) {
    const serverMsg =
      typeof envelope?.message === "string" && envelope.message.trim()
        ? envelope.message.trim()
        : `同步录音失败（HTTP ${response.status}）`;
    throw new Error(serverMsg);
  }
  if (!envelope || envelope.code !== 0 || !envelope.data || typeof envelope.data !== "object") {
    const serverMsg =
      typeof envelope?.message === "string" && envelope.message.trim()
        ? envelope.message.trim()
        : "服务端返回了无效的录音同步响应";
    throw new Error(serverMsg);
  }

  const data = envelope.data;
  const status = data.status;
  if (status !== "created" && status !== "updated" && status !== "unchanged") {
    throw new Error("服务端返回了无效的同步状态");
  }
  const id = typeof data.id === "string" ? data.id : "";
  if ((status === "created" || status === "updated") && !id) {
    throw new Error("服务端响应缺少录音编号");
  }
  const externalVersion =
    typeof data.externalVersion === "number" && Number.isFinite(data.externalVersion)
      ? data.externalVersion
      : record.externalVersion;
  const title =
    typeof data.title === "string" && data.title.trim() ? data.title.trim() : record.title;

  return {
    id,
    status,
    externalVersion,
    userEditedProtected: Boolean(data.userEditedProtected),
    title,
  };
}

export function createVoiceSyncController(deps: VoiceSyncControllerDeps): VoiceSyncController {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const throttleMs = deps.throttleMs ?? DEFAULT_THROTTLE_MS;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;
  const nowImpl = deps.nowImpl ?? Date.now;

  let generation = 0;
  let backfillEpoch = 0;
  let activeSyncOps = 0;
  let autoBackfillPromise: Promise<void> | null = null;
  let lastError: string | undefined;
  let queueTail: Promise<void> = Promise.resolve();
  const syncedListeners = new Set<(payload: VoiceSyncedEventPayload) => void>();
  const progressListeners = new Set<(p: VoiceImportProgressPayload) => void>();

  function activeProfile(): string | null {
    if (!deps.isSupported() || deps.isUpdating()) return null;
    const profile = deps.getActiveProfile();
    if (!profile || profile === "local") return null;
    return profile;
  }

  function requireActiveProfile(): string {
    if (!deps.isSupported()) {
      throw new Error("当前环境不支持微信输入法录音同步");
    }
    if (deps.isUpdating()) {
      throw new Error("正在更新工作区，请稍后再试");
    }
    const profile = deps.getActiveProfile();
    if (!profile || profile === "local") {
      throw new Error("请先登录 WAO 账号");
    }
    return profile;
  }

  function isStillValid(ownerGen: number, ownerProfile: string): boolean {
    return ownerGen === generation && activeProfile() === ownerProfile;
  }

  function isBackfillStillValid(
    ownerGen: number,
    ownerEpoch: number,
    ownerProfile: string,
  ): boolean {
    return (
      ownerGen === generation &&
      ownerEpoch === backfillEpoch &&
      activeProfile() === ownerProfile
    );
  }

  function runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = queueTail.then(task, task);
    queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function emitSynced(payload: VoiceSyncedEventPayload) {
    for (const cb of [...syncedListeners]) {
      try {
        cb(payload);
      } catch {
        /* 单个订阅方异常不影响其他监听者或同步链路 */
      }
    }
  }

  function emitProgress(payload: VoiceImportProgressPayload) {
    for (const cb of [...progressListeners]) {
      try {
        cb(payload);
      } catch {
        /* 单个进度回调异常不中断导入 */
      }
    }
  }

  async function getStatus(): Promise<VoiceSyncStatus> {
    const profile = activeProfile();
    if (!profile) {
      return { ...UNAVAILABLE_STATUS };
    }
    const ownerGen = generation;
    try {
      const native = await deps.callNative<NativeVoiceStatus>("wetype_voice_status", {});
      if (!isStillValid(ownerGen, profile) || !native || !native.available) {
        return { ...UNAVAILABLE_STATUS };
      }
      const status: VoiceSyncStatus = {
        available: true,
        enabled: Boolean(native.enabled),
        totalFinal: Number(native.totalFinal) || 0,
        pendingCount: Number(native.pendingCount) || 0,
        syncing: activeSyncOps > 0,
      };
      if (typeof native.lastSyncAt === "number" && native.lastSyncAt > 0) {
        status.lastSyncAt = native.lastSyncAt;
      }
      if (lastError) {
        status.error = lastError;
      }
      return status;
    } catch {
      return { ...UNAVAILABLE_STATUS };
    }
  }

  async function setEnabled(enabled: boolean): Promise<void> {
    const profile = requireActiveProfile();
    const ownerGen = generation;
    const flag = Boolean(enabled);
    if (!flag) {
      backfillEpoch++;
    }
    await deps.callNative("wetype_voice_set_enabled", { enabled: flag });
    if (isStillValid(ownerGen, profile)) {
      lastError = undefined;
      if (flag) {
        void triggerAutoBackfill();
      }
    }
  }

  function triggerAutoBackfill(): Promise<void> {
    const ownerProfile = activeProfile();
    if (!ownerProfile) return Promise.resolve();
    if (autoBackfillPromise) return autoBackfillPromise;

    const ownerGen = generation;
    const ownerEpoch = backfillEpoch;

    let job!: Promise<void>;
    job = (async () => {
      try {
        const nativeStatus = await deps.callNative<NativeVoiceStatus>(
          "wetype_voice_status",
          {},
        );
        if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) return;
        if (
          !nativeStatus?.available ||
          !nativeStatus.enabled ||
          !(Number(nativeStatus.pendingCount) > 0)
        ) {
          return;
        }

        await runExclusive(async () => {
          if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) return;
          activeSyncOps++;
          try {
            const connected = await deps.ensureConnected(false);
            if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) return;
            if (!connected) {
              lastError = "当前离线，联网后将自动同步";
              return;
            }

            const listing = await deps.callNative<NativeHistoryList>(
              "wetype_voice_list_history",
              {},
            );
            if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) return;
            if (!listing?.available || !Array.isArray(listing.items) || listing.items.length === 0) {
              return;
            }

            const pendingItems = listing.items.filter(
              (item) =>
                !(
                  typeof item.syncedVersion === "number" &&
                  item.syncedVersion >= item.externalVersion
                ),
            );
            if (pendingItems.length === 0) return;

            const total = pendingItems.length;
            let done = 0;
            let networkCalls = 0;
            emitProgress({ done: 0, total });

            for (const item of pendingItems) {
              if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) {
                return;
              }

              if (networkCalls > 0 && throttleMs > 0) {
                await sleepImpl(throttleMs);
                if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) {
                  return;
                }
              }

              networkCalls++;
              try {
                const readRes = await deps.callNative<NativeReadRecordResult>(
                  "wetype_voice_read_record",
                  { externalVoiceId: item.externalVoiceId },
                );
                if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) {
                  return;
                }
                if (!readRes?.available || !readRes.enabled) {
                  return;
                }
                if (
                  readRes.record &&
                  !(
                    typeof readRes.syncedVersion === "number" &&
                    readRes.syncedVersion >= readRes.record.externalVersion
                  )
                ) {
                  const synced = await putVoiceRecording(fetchImpl, readRes.record);
                  if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) {
                    return;
                  }
                  await deps.callNative("wetype_voice_mark_synced", {
                    externalVoiceId: readRes.record.externalVoiceId,
                    externalVersion: Math.max(
                      readRes.record.externalVersion,
                      synced.externalVersion,
                    ),
                    status: synced.status,
                    syncedAt: nowImpl(),
                  });
                  if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) {
                    return;
                  }
                  lastError = undefined;
                  if (synced.status === "created" || synced.status === "updated") {
                    emitSynced({
                      id: synced.id,
                      title: synced.title,
                      status: synced.status,
                      userEditedProtected: synced.userEditedProtected,
                      mode: "auto",
                      silent: true,
                    });
                  }
                }
              } catch (err) {
                if (!isBackfillStillValid(ownerGen, ownerEpoch, ownerProfile)) {
                  return;
                }
                lastError = normalizeErrorMessage(err, "录音自动同步失败");
                if (lastError === "会话过期，请重新登录") {
                  return;
                }
              }

              done++;
              emitProgress({ done, total });
            }
          } finally {
            activeSyncOps = Math.max(0, activeSyncOps - 1);
          }
        });
      } catch {
        /* 后台静默补齐失败不抛出未捕获异常，等待下次事件或重连续传 */
      } finally {
        if (autoBackfillPromise === job) {
          autoBackfillPromise = null;
        }
      }
    })();

    autoBackfillPromise = job;
    return job;
  }

  async function handleCandidate(event: VoiceCandidateEvent | null | undefined): Promise<void> {
    if (!event || typeof event.externalVoiceId !== "string" || !event.externalVoiceId.trim()) {
      return;
    }
    const current = activeProfile();
    if (!current || event.profile !== current) {
      return;
    }
    const ownerGen = generation;
    const ownerProfile = current;

    await runExclusive(async () => {
      if (!isStillValid(ownerGen, ownerProfile)) return;
      activeSyncOps++;
      try {
        const connected = await deps.ensureConnected(false);
        if (!isStillValid(ownerGen, ownerProfile)) return;
        if (!connected) {
          lastError = "当前离线，联网后将自动同步";
          return;
        }
        const readRes = await deps.callNative<NativeReadRecordResult>(
          "wetype_voice_read_record",
          { externalVoiceId: event.externalVoiceId },
        );
        if (!isStillValid(ownerGen, ownerProfile)) return;
        if (!readRes?.available || !readRes.enabled || !readRes.record) return;
        if (
          typeof readRes.syncedVersion === "number" &&
          readRes.syncedVersion >= readRes.record.externalVersion
        ) {
          return;
        }

        const synced = await putVoiceRecording(fetchImpl, readRes.record);
        if (!isStillValid(ownerGen, ownerProfile)) return;

        await deps.callNative("wetype_voice_mark_synced", {
          externalVoiceId: readRes.record.externalVoiceId,
          externalVersion: Math.max(readRes.record.externalVersion, synced.externalVersion),
          status: synced.status,
          syncedAt: nowImpl(),
        });
        if (!isStillValid(ownerGen, ownerProfile)) return;

        lastError = undefined;
        if (synced.status === "created" || synced.status === "updated") {
          emitSynced({
            id: synced.id,
            title: synced.title,
            status: synced.status,
            userEditedProtected: synced.userEditedProtected,
            mode: "live",
            silent: false,
          });
        }
      } catch (err) {
        if (isStillValid(ownerGen, ownerProfile)) {
          lastError = normalizeErrorMessage(err, "录音自动同步失败");
        }
      } finally {
        activeSyncOps = Math.max(0, activeSyncOps - 1);
      }
    });
  }

  async function importHistory(
    opts?: VoiceImportHistoryOptions,
  ): Promise<VoiceImportHistoryResult> {
    const ownerProfile = requireActiveProfile();
    const ownerGen = generation;
    const limit =
      typeof opts?.limit === "number" && Number.isInteger(opts.limit) && opts.limit > 0
        ? opts.limit
        : undefined;

    return runExclusive(async () => {
      if (!isStillValid(ownerGen, ownerProfile)) {
        throw new Error("账号已切换或已退出登录");
      }
      activeSyncOps++;
      try {
        const connected = await deps.ensureConnected(true);
        if (!isStillValid(ownerGen, ownerProfile)) {
          throw new Error("账号已切换或已退出登录");
        }
        if (!connected) {
          throw new Error("请先联网登录后再导入历史录音");
        }

        const listing = await deps.callNative<NativeHistoryList>(
          "wetype_voice_list_history",
          limit !== undefined ? { limit } : {},
        );
        if (!isStillValid(ownerGen, ownerProfile)) {
          throw new Error("账号已切换或已退出登录");
        }
        if (!listing?.available || !Array.isArray(listing.items) || listing.items.length === 0) {
          return { total: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
        }

        const items = listing.items;
        const total = items.length;
        let done = 0;
        let created = 0;
        let updated = 0;
        let skipped = 0;
        let failed = 0;
        let networkCalls = 0;

        for (const item of items) {
          if (!isStillValid(ownerGen, ownerProfile)) {
            throw new Error("账号已切换或已退出登录");
          }

          if (
            typeof item.syncedVersion === "number" &&
            item.syncedVersion >= item.externalVersion
          ) {
            skipped++;
            done++;
            emitProgress({ done, total });
            continue;
          }

          if (networkCalls > 0 && throttleMs > 0) {
            await sleepImpl(throttleMs);
            if (!isStillValid(ownerGen, ownerProfile)) {
              throw new Error("账号已切换或已退出登录");
            }
          }

          networkCalls++;
          try {
            const readRes = await deps.callNative<NativeReadRecordResult>(
              "wetype_voice_read_record",
              { externalVoiceId: item.externalVoiceId },
            );
            if (!isStillValid(ownerGen, ownerProfile)) {
              throw new Error("账号已切换或已退出登录");
            }
            if (!readRes?.available || !readRes.record) {
              failed++;
            } else if (
              typeof readRes.syncedVersion === "number" &&
              readRes.syncedVersion >= readRes.record.externalVersion
            ) {
              skipped++;
            } else {
              const synced = await putVoiceRecording(fetchImpl, readRes.record);
              if (!isStillValid(ownerGen, ownerProfile)) {
                throw new Error("账号已切换或已退出登录");
              }
              await deps.callNative("wetype_voice_mark_synced", {
                externalVoiceId: readRes.record.externalVoiceId,
                externalVersion: Math.max(
                  readRes.record.externalVersion,
                  synced.externalVersion,
                ),
                status: synced.status,
                syncedAt: nowImpl(),
              });
              if (!isStillValid(ownerGen, ownerProfile)) {
                throw new Error("账号已切换或已退出登录");
              }
              lastError = undefined;
              if (synced.status === "created") {
                created++;
                emitSynced({
                  id: synced.id,
                  title: synced.title,
                  status: "created",
                  userEditedProtected: synced.userEditedProtected,
                  mode: "manual",
                  silent: false,
                });
              } else if (synced.status === "updated") {
                updated++;
                emitSynced({
                  id: synced.id,
                  title: synced.title,
                  status: "updated",
                  userEditedProtected: synced.userEditedProtected,
                  mode: "manual",
                  silent: false,
                });
              } else {
                skipped++;
              }
            }
          } catch (err) {
            if (!isStillValid(ownerGen, ownerProfile)) {
              throw err;
            }
            failed++;
            lastError = normalizeErrorMessage(err, "录音导入失败");
          }

          done++;
          emitProgress({ done, total });
        }

        return { total, created, updated, skipped, failed };
      } finally {
        activeSyncOps = Math.max(0, activeSyncOps - 1);
      }
    });
  }

  function onSynced(cb: (payload: VoiceSyncedEventPayload) => void): () => void {
    syncedListeners.add(cb);
    return () => {
      syncedListeners.delete(cb);
    };
  }

  function onImportProgress(cb: (p: VoiceImportProgressPayload) => void): () => void {
    progressListeners.add(cb);
    return () => {
      progressListeners.delete(cb);
    };
  }

  function reset(options?: { clearListeners?: boolean }) {
    generation++;
    backfillEpoch++;
    activeSyncOps = 0;
    autoBackfillPromise = null;
    lastError = undefined;
    if (options?.clearListeners) {
      syncedListeners.clear();
      progressListeners.clear();
    }
  }

  function onSessionOpened(nextProfile: string | null | undefined, prevProfile?: string | null) {
    const switchingLoggedInAccount =
      Boolean(prevProfile) && prevProfile !== "local" && prevProfile !== nextProfile;
    reset({ clearListeners: switchingLoggedInAccount });
    if (nextProfile && nextProfile !== "local") {
      void triggerAutoBackfill();
    }
  }

  function onOnline() {
    void triggerAutoBackfill();
  }

  function dispose() {
    reset({ clearListeners: true });
  }

  return {
    api: {
      getStatus,
      setEnabled,
      importHistory,
      onSynced,
      onImportProgress,
    },
    handleCandidate,
    onSessionOpened,
    onOnline,
    triggerAutoBackfill,
    reset,
    dispose,
  };
}
