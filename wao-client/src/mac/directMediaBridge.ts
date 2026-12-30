import { invoke } from "@tauri-apps/api/core";

export type DirectMediaPrivacyKind = "camera" | "screen" | "microphone";
export type DirectMediaStopReason = "sleep" | "lock" | "window-close" | "logout";
export type DirectMediaSourceKind = "display" | "window";
export type DirectMediaPipSlot = "main" | "thumb";
export type DirectMediaPipScope = "wao-only" | "always-on-top";
export type DirectMediaPipConnectionState =
  | "idle"
  | "waiting-peer"
  | "signaling"
  | "ice"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "nat-failed"
  | "failed";
export type DirectMediaPipAction =
  | "dock"
  | "fullscreen"
  | "toggle-mic"
  | "toggle-camera"
  | "swap-focus"
  | "toggle-minimize"
  | "toggle-scope"
  | "retry"
  | "stop"
  | "watchdog-closed";

export interface DirectMediaPipState {
  visible: boolean;
  title: string;
  placeholder: string;
  dockLabel: string;
  stopLabel: string;
  quality: "good" | "fair" | "poor";
  mainSource: string;
  thumbSource: string;
  screenOn: boolean;
  micOn: boolean;
  cameraOn: boolean;
  canFullscreen: boolean;
  hasThumb: boolean;
  mainMirrored: boolean;
  thumbMirrored: boolean;
  mainSwappable: boolean;
  thumbSwappable?: boolean;
  epoch?: number;
  minimized?: boolean;
  scope?: DirectMediaPipScope;
  mutedSpeechHint?: boolean;
  peerInitial?: string;
  connectionState?: DirectMediaPipConnectionState;
  connectionError?: string;
}

export interface DirectMediaCapabilities {
  nativeScreenCapture: boolean;
  nativeWindowFullscreen?: boolean;
  nativeShareBorder?: boolean;
  nativeFloatingPip?: boolean;
  cameraPermission?: string;
  microphonePermission?: string;
  screenPermission?: string;
}

export interface DirectMediaScreenSource {
  id: string;
  kind: DirectMediaSourceKind;
  title: string;
  appName?: string;
  width: number;
  height: number;
  thumbnailDataUrl?: string;
}

export interface DirectMediaStartCaptureOptions {
  sourceId: string;
  maxWidth?: number;
  maxHeight?: number;
  fps?: number;
}

export interface DirectMediaStartCaptureResult {
  captureId: string;
  width: number;
  height: number;
}

export interface DirectMediaScreenFrame {
  captureId: string;
  width: number;
  height: number;
  mime: "image/jpeg";
  dataBase64: string;
  ts: number;
}

export interface WaoDirectMediaBridge {
  getCapabilities(): Promise<DirectMediaCapabilities>;
  listScreenSources(): Promise<DirectMediaScreenSource[]>;
  startScreenCapture(
    opts: DirectMediaStartCaptureOptions,
  ): Promise<DirectMediaStartCaptureResult>;
  onScreenFrame(cb: (frame: DirectMediaScreenFrame) => void): () => void;
  stopScreenCapture(captureId?: string): Promise<void>;
  openPrivacySettings(kind: DirectMediaPrivacyKind): Promise<void>;
  onSystemStopRequested(
    cb: (reason: DirectMediaStopReason) => void,
  ): () => void;
  setWindowFullscreen?(fullscreen: boolean): Promise<boolean>;
  onFullscreenChanged?(cb: (fullscreen: boolean) => void): () => void;
  openFloatingPip?(state: DirectMediaPipState): Promise<boolean>;
  updateFloatingPip?(state: DirectMediaPipState): Promise<boolean>;
  pushFloatingPipFrame?(
    slot: DirectMediaPipSlot,
    dataBase64: string,
    epoch?: number,
  ): Promise<void>;
  closeFloatingPip?(epoch?: number): Promise<void>;
  onFloatingPipAction?(cb: (action: DirectMediaPipAction) => void): () => void;
}

export interface DirectMediaControllerDeps {
  isSupported: () => boolean;
  getActiveProfile: () => string | null;
  isUpdating?: () => boolean;
  invokeImpl?: typeof invoke;
  defaultTrustedOrigin?: string;
}

export interface DirectMediaController {
  api: WaoDirectMediaBridge;
  handleFrame(frame: DirectMediaScreenFrame | null | undefined): void;
  handleSystemStop(reason: unknown): void;
  handleFullscreenChanged(fullscreen: unknown): void;
  handleFloatingPipAction(action: unknown): void;
  onSessionOpened(
    nextProfile: string | null | undefined,
    prevProfile?: string | null,
    trustedOrigin?: string,
  ): void;
  onSessionLocked(): Promise<void>;
  onWindowClose(): Promise<void>;
  syncTrustedOrigin(origin: string): Promise<boolean>;
  dispose(): void;
}

export interface BridgeChatDirectMediaDeps {
  fetchImpl?: typeof fetch;
  win?: Window;
  pollRetryMs?: number;
}

export interface BridgeChatDirectMediaController {
  api: WaoDirectMediaBridge;
  handleSystemStop(reason: unknown): void;
  handleFullscreenChanged(fullscreen: unknown): void;
  handleFloatingPipAction(action: unknown): void;
  dispose(): void;
}

declare global {
  interface Window {
    waoDirectMedia?: WaoDirectMediaBridge;
  }
}

export const DEFAULT_DIRECT_MEDIA_ORIGIN = "https://wao.wayuwa.cn";
const SOURCE_ID_PATTERN = /^(display|window):[1-9]\d*$/;
const VALID_STOP_REASONS = new Set<DirectMediaStopReason>([
  "sleep",
  "lock",
  "window-close",
  "logout",
]);
const VALID_PIP_ACTIONS = new Set<DirectMediaPipAction>([
  "dock",
  "fullscreen",
  "toggle-mic",
  "toggle-camera",
  "swap-focus",
  "toggle-minimize",
  "toggle-scope",
  "retry",
  "stop",
  "watchdog-closed",
]);

function normalizePipEpoch(epoch: unknown): number | undefined {
  if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0) {
    return undefined;
  }
  return epoch;
}
const UNAVAILABLE_CAPABILITIES: DirectMediaCapabilities = {
  nativeScreenCapture: false,
};

export function isValidDirectMediaPipAction(
  action: unknown,
): action is DirectMediaPipAction {
  return (
    typeof action === "string" &&
    VALID_PIP_ACTIONS.has(action as DirectMediaPipAction)
  );
}

export function isValidDirectMediaPrivacyKind(
  kind: unknown,
): kind is DirectMediaPrivacyKind {
  return kind === "camera" || kind === "screen" || kind === "microphone";
}

export function isValidDirectMediaStopReason(
  reason: unknown,
): reason is DirectMediaStopReason {
  return (
    typeof reason === "string" &&
    VALID_STOP_REASONS.has(reason as DirectMediaStopReason)
  );
}

export function isValidDirectMediaSourceId(sourceId: unknown): sourceId is string {
  return typeof sourceId === "string" && SOURCE_ID_PATTERN.test(sourceId);
}

function normalizeError(err: unknown, fallback: string): Error {
  if (err instanceof Error) return err;
  if (typeof err === "string" && err.trim()) return new Error(err.trim());
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim()
  ) {
    return new Error((err as { message: string }).message.trim());
  }
  return new Error(fallback);
}

function normalizeStartOptions(
  opts: DirectMediaStartCaptureOptions,
): DirectMediaStartCaptureOptions {
  if (!opts || typeof opts !== "object" || !isValidDirectMediaSourceId(opts.sourceId)) {
    throw new Error("无效的共享源标识，需为 display:<id> 或 window:<id>");
  }
  const normalized: DirectMediaStartCaptureOptions = {
    sourceId: opts.sourceId,
  };
  if (typeof opts.maxWidth === "number" && Number.isFinite(opts.maxWidth)) {
    normalized.maxWidth = Math.round(opts.maxWidth);
  }
  if (typeof opts.maxHeight === "number" && Number.isFinite(opts.maxHeight)) {
    normalized.maxHeight = Math.round(opts.maxHeight);
  }
  if (typeof opts.fps === "number" && Number.isFinite(opts.fps)) {
    normalized.fps = Math.round(opts.fps);
  }
  return normalized;
}

function normalizeCapabilities(raw: unknown): DirectMediaCapabilities {
  if (!raw || typeof raw !== "object") {
    return { ...UNAVAILABLE_CAPABILITIES };
  }
  const obj = raw as Record<string, unknown>;
  const out: DirectMediaCapabilities = {
    nativeScreenCapture: Boolean(obj.nativeScreenCapture),
  };
  if (typeof obj.nativeWindowFullscreen === "boolean") {
    out.nativeWindowFullscreen = obj.nativeWindowFullscreen;
  }
  if (typeof obj.nativeShareBorder === "boolean") {
    out.nativeShareBorder = obj.nativeShareBorder;
  }
  if (typeof obj.nativeFloatingPip === "boolean") {
    out.nativeFloatingPip = obj.nativeFloatingPip;
  }
  if (typeof obj.cameraPermission === "string" && obj.cameraPermission) {
    out.cameraPermission = obj.cameraPermission;
  }
  if (typeof obj.microphonePermission === "string" && obj.microphonePermission) {
    out.microphonePermission = obj.microphonePermission;
  }
  if (typeof obj.screenPermission === "string" && obj.screenPermission) {
    out.screenPermission = obj.screenPermission;
  }
  return out;
}

function normalizeScreenFrame(
  raw: unknown,
): DirectMediaScreenFrame | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.captureId !== "string" ||
    !obj.captureId ||
    obj.mime !== "image/jpeg" ||
    typeof obj.dataBase64 !== "string" ||
    !obj.dataBase64 ||
    typeof obj.width !== "number" ||
    !Number.isFinite(obj.width) ||
    typeof obj.height !== "number" ||
    !Number.isFinite(obj.height) ||
    typeof obj.ts !== "number" ||
    !Number.isFinite(obj.ts)
  ) {
    return null;
  }
  return {
    captureId: obj.captureId,
    width: obj.width,
    height: obj.height,
    mime: "image/jpeg",
    dataBase64: obj.dataBase64,
    ts: obj.ts,
  };
}

export function createDirectMediaController(
  deps: DirectMediaControllerDeps,
): DirectMediaController {
  const invokeImpl = deps.invokeImpl ?? invoke;
  const isUpdating = deps.isUpdating ?? (() => false);
  const defaultOrigin = deps.defaultTrustedOrigin ?? DEFAULT_DIRECT_MEDIA_ORIGIN;

  let generation = 0;
  let closedPipEpoch = 0;
  let activeCaptureId: string | null = null;
  let latestFrame: DirectMediaScreenFrame | null = null;
  const frameListeners = new Set<(frame: DirectMediaScreenFrame) => void>();
  const stopListeners = new Set<(reason: DirectMediaStopReason) => void>();
  const fullscreenListeners = new Set<(fullscreen: boolean) => void>();
  const pipActionListeners = new Set<(action: DirectMediaPipAction) => void>();

  function clearLatestFrame() {
    latestFrame = null;
  }

  function currentLatestFrame(): DirectMediaScreenFrame | null {
    return latestFrame;
  }

  function activeProfile(): string | null {
    if (!deps.isSupported() || isUpdating()) return null;
    const profile = deps.getActiveProfile();
    if (!profile || profile === "local") return null;
    return profile;
  }

  function requireActiveProfile(): string {
    if (!deps.isSupported()) {
      throw new Error("当前环境不支持 Mac 原生伴随音视频能力");
    }
    if (isUpdating()) {
      throw new Error("正在更新工作区，请稍后再试");
    }
    const profile = deps.getActiveProfile();
    if (!profile || profile === "local") {
      throw new Error("请先登录 WAO 账号");
    }
    return profile;
  }

  function emitFrame(frame: DirectMediaScreenFrame) {
    for (const cb of [...frameListeners]) {
      try {
        cb(frame);
      } catch {
        /* 单个订阅方异常不影响其他帧监听者 */
      }
    }
  }

  function emitSystemStop(reason: DirectMediaStopReason) {
    for (const cb of [...stopListeners]) {
      try {
        cb(reason);
      } catch {
        /* 单个订阅方异常不影响其他停流监听者 */
      }
    }
  }

  function emitFullscreenChanged(fullscreen: boolean) {
    for (const cb of [...fullscreenListeners]) {
      try {
        cb(fullscreen);
      } catch {
        /* 单个订阅方异常不影响其他全屏监听者 */
      }
    }
  }

  function emitPipAction(action: DirectMediaPipAction) {
    for (const cb of [...pipActionListeners]) {
      try {
        cb(action);
      } catch {
        /* 单个订阅方异常不影响其他浮窗动作监听者 */
      }
    }
  }

  async function getCapabilities(): Promise<DirectMediaCapabilities> {
    const profile = activeProfile();
    if (!profile) {
      return { ...UNAVAILABLE_CAPABILITIES };
    }
    const ownerGen = generation;
    try {
      const result = await invokeImpl<DirectMediaCapabilities>(
        "direct_media_capabilities",
      );
      if (ownerGen !== generation || activeProfile() !== profile) {
        return { ...UNAVAILABLE_CAPABILITIES };
      }
      return normalizeCapabilities(result);
    } catch {
      return { ...UNAVAILABLE_CAPABILITIES };
    }
  }

  async function listScreenSources(): Promise<DirectMediaScreenSource[]> {
    const profile = requireActiveProfile();
    const ownerGen = generation;
    try {
      const list = await invokeImpl<DirectMediaScreenSource[]>(
        "direct_media_list_sources",
      );
      if (ownerGen !== generation || activeProfile() !== profile) {
        throw new Error("账号已切换或已退出登录");
      }
      return Array.isArray(list) ? list : [];
    } catch (err) {
      throw normalizeError(err, "枚举可共享屏幕源失败");
    }
  }

  async function startScreenCapture(
    opts: DirectMediaStartCaptureOptions,
  ): Promise<DirectMediaStartCaptureResult> {
    const normalized = normalizeStartOptions(opts);
    const profile = requireActiveProfile();
    const ownerGen = generation;
    activeCaptureId = null;
    clearLatestFrame();
    try {
      const res = await invokeImpl<DirectMediaStartCaptureResult>(
        "direct_media_start_capture",
        { opts: normalized },
      );
      if (ownerGen !== generation || activeProfile() !== profile) {
        // Session changed mid-start; stop the orphaned native stream immediately.
        clearLatestFrame();
        if (res?.captureId) {
          void invokeImpl("direct_media_stop_capture", {
            captureId: res.captureId,
          }).catch(() => {});
        }
        throw new Error("账号已切换或已退出登录");
      }
      activeCaptureId = res.captureId;
      const buffered = currentLatestFrame();
      if (buffered && buffered.captureId !== res.captureId) {
        clearLatestFrame();
      }
      return {
        captureId: res.captureId,
        width: res.width,
        height: res.height,
      };
    } catch (err) {
      clearLatestFrame();
      throw normalizeError(err, "启动原生屏幕共享失败");
    }
  }

  async function stopScreenCapture(captureId?: string): Promise<void> {
    const requested =
      typeof captureId === "string" && captureId.trim()
        ? captureId.trim()
        : undefined;
    if (requested && activeCaptureId && requested !== activeCaptureId) {
      // Stale captureId must be a safe no-op and never kill the active stream.
      return;
    }
    if (!requested || requested === activeCaptureId) {
      activeCaptureId = null;
      clearLatestFrame();
    }
    if (!deps.isSupported()) {
      return;
    }
    try {
      await invokeImpl("direct_media_stop_capture", {
        captureId: requested ?? null,
      });
    } catch (err) {
      throw normalizeError(err, "停止原生屏幕共享失败");
    }
  }

  async function openPrivacySettings(kind: DirectMediaPrivacyKind): Promise<void> {
    if (!isValidDirectMediaPrivacyKind(kind)) {
      throw new Error("不支持的隐私设置类型，仅支持 camera、screen 或 microphone");
    }
    requireActiveProfile();
    try {
      await invokeImpl("direct_media_open_privacy_settings", { kind });
    } catch (err) {
      throw normalizeError(err, "无法打开 macOS 系统隐私设置");
    }
  }

  function onScreenFrame(cb: (frame: DirectMediaScreenFrame) => void): () => void {
    frameListeners.add(cb);
    let active = true;
    const cached = currentLatestFrame();
    if (cached && activeCaptureId && cached.captureId === activeCaptureId && activeProfile()) {
      const snapshot = cached;
      queueMicrotask(() => {
        if (!active || activeCaptureId !== snapshot.captureId || !activeProfile()) return;
        try {
          cb(snapshot);
        } catch {
          /* 单个订阅方异常不影响其他帧监听者 */
        }
      });
    }
    return () => {
      if (!active) return;
      active = false;
      frameListeners.delete(cb);
    };
  }

  function onSystemStopRequested(
    cb: (reason: DirectMediaStopReason) => void,
  ): () => void {
    stopListeners.add(cb);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      stopListeners.delete(cb);
    };
  }

  async function setWindowFullscreen(fullscreen: boolean): Promise<boolean> {
    if (!deps.isSupported()) return false;
    try {
      return Boolean(
        await invokeImpl<boolean>("direct_media_set_fullscreen", {
          fullscreen: Boolean(fullscreen),
        }),
      );
    } catch {
      return false;
    }
  }

  function onFullscreenChanged(
    cb: (fullscreen: boolean) => void,
  ): () => void {
    fullscreenListeners.add(cb);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      fullscreenListeners.delete(cb);
    };
  }

  async function syncFloatingPip(state: DirectMediaPipState): Promise<boolean> {
    if (!deps.isSupported()) return false;
    const ep = normalizePipEpoch(state.epoch);
    if (!state.visible) {
      if (ep !== undefined && ep > closedPipEpoch) {
        closedPipEpoch = ep;
      }
    } else if (ep !== undefined && ep <= closedPipEpoch) {
      return false;
    }
    try {
      return Boolean(
        await invokeImpl<boolean>("direct_media_pip_sync", { state }),
      );
    } catch {
      return false;
    }
  }

  async function pushFloatingPipFrame(
    slot: DirectMediaPipSlot,
    dataBase64: string,
    epoch?: number,
  ): Promise<void> {
    if (!deps.isSupported()) return;
    if ((slot !== "main" && slot !== "thumb") || !dataBase64) return;
    const ep = normalizePipEpoch(epoch);
    if (ep !== undefined && ep <= closedPipEpoch) return;
    try {
      await invokeImpl(
        "direct_media_pip_frame",
        ep !== undefined ? { slot, dataBase64, epoch: ep } : { slot, dataBase64 },
      );
    } catch {
      /* 单帧投递失败静默丢弃，下一帧继续 */
    }
  }

  async function closeFloatingPip(epoch?: number): Promise<void> {
    const ep = normalizePipEpoch(epoch);
    if (ep !== undefined && ep > closedPipEpoch) {
      closedPipEpoch = ep;
    }
    if (!deps.isSupported()) return;
    try {
      if (ep !== undefined) {
        await invokeImpl("direct_media_pip_close", { epoch: ep });
      } else {
        await invokeImpl("direct_media_pip_close");
      }
    } catch {
      /* 浮窗可能已关闭 */
    }
  }

  function onFloatingPipAction(
    cb: (action: DirectMediaPipAction) => void,
  ): () => void {
    pipActionListeners.add(cb);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      pipActionListeners.delete(cb);
    };
  }

  function handleFrame(raw: DirectMediaScreenFrame | null | undefined) {
    if (!activeProfile()) return;
    const frame = normalizeScreenFrame(raw);
    if (!frame) return;
    if (activeCaptureId && frame.captureId !== activeCaptureId) return;
    latestFrame = frame;
    emitFrame(frame);
  }

  function handleSystemStop(reason: unknown) {
    if (!isValidDirectMediaStopReason(reason)) return;
    activeCaptureId = null;
    clearLatestFrame();
    emitSystemStop(reason);
  }

  function handleFullscreenChanged(fullscreen: unknown) {
    if (typeof fullscreen !== "boolean") return;
    emitFullscreenChanged(fullscreen);
  }

  function handleFloatingPipAction(action: unknown) {
    if (!isValidDirectMediaPipAction(action)) return;
    emitPipAction(action);
  }

  async function syncTrustedOrigin(origin: string): Promise<boolean> {
    if (!deps.isSupported()) return false;
    const trimmed = origin.trim();
    if (!trimmed) return false;
    try {
      return Boolean(
        await invokeImpl<boolean>("direct_media_set_trusted_origin", {
          origin: trimmed,
        }),
      );
    } catch {
      return false;
    }
  }

  function onSessionOpened(
    nextProfile: string | null | undefined,
    prevProfile?: string | null,
    trustedOrigin?: string,
  ) {
    const switchingLoggedInAccount =
      Boolean(prevProfile) && prevProfile !== "local" && prevProfile !== nextProfile;
    if (switchingLoggedInAccount) {
      generation++;
      const hadCapture = Boolean(activeCaptureId);
      activeCaptureId = null;
      clearLatestFrame();
      emitSystemStop("logout");
      frameListeners.clear();
      stopListeners.clear();
      if (hadCapture && deps.isSupported()) {
        void invokeImpl("direct_media_stop_capture", { captureId: null }).catch(
          () => {},
        );
      }
    }
    const targetOrigin = trustedOrigin || defaultOrigin;
    if (nextProfile && nextProfile !== "local" && targetOrigin) {
      void syncTrustedOrigin(targetOrigin);
    }
  }

  async function onSessionLocked(): Promise<void> {
    generation++;
    const hadCapture = Boolean(activeCaptureId);
    activeCaptureId = null;
    clearLatestFrame();
    emitSystemStop("logout");
    frameListeners.clear();
    stopListeners.clear();
    if (hadCapture && deps.isSupported()) {
      await invokeImpl("direct_media_stop_capture", { captureId: null }).catch(
        () => {},
      );
    }
  }

  async function onWindowClose(): Promise<void> {
    generation++;
    const hadCapture = Boolean(activeCaptureId);
    activeCaptureId = null;
    clearLatestFrame();
    emitSystemStop("window-close");
    if (hadCapture && deps.isSupported()) {
      await invokeImpl("direct_media_stop_capture", { captureId: null }).catch(
        () => {},
      );
    }
  }

  function dispose() {
    generation++;
    const hadCapture = Boolean(activeCaptureId);
    activeCaptureId = null;
    clearLatestFrame();
    frameListeners.clear();
    stopListeners.clear();
    fullscreenListeners.clear();
    pipActionListeners.clear();
    if (deps.isSupported()) {
      void invokeImpl("direct_media_pip_close").catch(() => {});
    }
    if (hadCapture && deps.isSupported()) {
      void invokeImpl("direct_media_stop_capture", { captureId: null }).catch(
        () => {},
      );
    }
  }

  return {
    api: {
      getCapabilities,
      listScreenSources,
      startScreenCapture,
      onScreenFrame,
      stopScreenCapture,
      openPrivacySettings,
      onSystemStopRequested,
      setWindowFullscreen,
      onFullscreenChanged,
      openFloatingPip: syncFloatingPip,
      updateFloatingPip: syncFloatingPip,
      pushFloatingPipFrame,
      closeFloatingPip,
      onFloatingPipAction,
    },
    handleFrame,
    handleSystemStop,
    handleFullscreenChanged,
    handleFloatingPipAction,
    onSessionOpened,
    onSessionLocked,
    onWindowClose,
    syncTrustedOrigin,
    dispose,
  };
}

export function createBridgeChatDirectMediaController(
  deps: BridgeChatDirectMediaDeps = {},
): BridgeChatDirectMediaController {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const win = deps.win ?? (typeof window !== "undefined" ? window : undefined);
  const pollRetryMs = deps.pollRetryMs ?? 120;

  let disposed = false;
  let closedPipEpoch = 0;
  let activeCaptureId: string | null = null;
  let lastSeq = 0;
  let pollAbort: AbortController | null = null;
  let pollRunning = false;
  const frameListeners = new Set<(frame: DirectMediaScreenFrame) => void>();
  const stopListeners = new Set<(reason: DirectMediaStopReason) => void>();
  const fullscreenListeners = new Set<(fullscreen: boolean) => void>();
  const pipActionListeners = new Set<(action: DirectMediaPipAction) => void>();

  async function postBridge<T>(
    action: string,
    body: Record<string, unknown> = {},
    fallbackError = "伴随音视频桥接调用失败",
  ): Promise<T> {
    const response = await fetchImpl("/_wao_bridge/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as {
      code?: unknown;
      message?: unknown;
      data?: T;
    } | null;
    if (!response.ok || payload?.code !== 0) {
      const msg =
        typeof payload?.message === "string" && payload.message.trim()
          ? payload.message.trim()
          : fallbackError;
      throw new Error(msg);
    }
    return payload.data as T;
  }

  function emitFrame(frame: DirectMediaScreenFrame) {
    for (const cb of [...frameListeners]) {
      try {
        cb(frame);
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  function emitSystemStop(reason: DirectMediaStopReason) {
    for (const cb of [...stopListeners]) {
      try {
        cb(reason);
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  function emitFullscreenChanged(fullscreen: boolean) {
    for (const cb of [...fullscreenListeners]) {
      try {
        cb(fullscreen);
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  function emitPipAction(action: DirectMediaPipAction) {
    for (const cb of [...pipActionListeners]) {
      try {
        cb(action);
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  function stopPolling() {
    if (pollAbort) {
      pollAbort.abort();
      pollAbort = null;
    }
    pollRunning = false;
  }

  function ensurePolling() {
    if (disposed || pollRunning || !activeCaptureId || frameListeners.size === 0) {
      return;
    }
    pollRunning = true;
    const abort = new AbortController();
    pollAbort = abort;

    void (async () => {
      try {
        while (!disposed && !abort.signal.aborted && activeCaptureId && frameListeners.size > 0) {
          try {
            const response = await fetchImpl("/_wao_bridge/direct_media_next_frame", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ afterSeq: lastSeq }),
              signal: abort.signal,
            });
            if (abort.signal.aborted || disposed) break;
            if (response.status === 204) {
              continue;
            }
            if (response.status === 403) {
              activeCaptureId = null;
              emitSystemStop("logout");
              break;
            }
            if (!response.ok) {
              await new Promise((r) => setTimeout(r, pollRetryMs));
              continue;
            }
            const payload = (await response.json().catch(() => null)) as {
              code?: number;
              data?: { seq?: number; frame?: unknown };
            } | null;
            if (payload?.code === 0 && payload.data) {
              if (typeof payload.data.seq === "number" && payload.data.seq > lastSeq) {
                lastSeq = payload.data.seq;
              }
              const frame = normalizeScreenFrame(payload.data.frame);
              if (frame && (!activeCaptureId || frame.captureId === activeCaptureId)) {
                emitFrame(frame);
              }
            }
          } catch {
            if (abort.signal.aborted || disposed) break;
            await new Promise((r) => setTimeout(r, pollRetryMs));
          }
        }
      } finally {
        if (pollAbort === abort) {
          pollAbort = null;
          pollRunning = false;
        }
      }
    })();
  }

  async function getCapabilities(): Promise<DirectMediaCapabilities> {
    if (disposed) return { ...UNAVAILABLE_CAPABILITIES };
    try {
      const data = await postBridge<DirectMediaCapabilities>(
        "direct_media_capabilities",
        {},
        "获取本机媒体能力失败",
      );
      return normalizeCapabilities(data);
    } catch {
      return { ...UNAVAILABLE_CAPABILITIES };
    }
  }

  async function listScreenSources(): Promise<DirectMediaScreenSource[]> {
    const data = await postBridge<DirectMediaScreenSource[]>(
      "direct_media_list_sources",
      {},
      "枚举可共享屏幕源失败",
    );
    return Array.isArray(data) ? data : [];
  }

  async function startScreenCapture(
    opts: DirectMediaStartCaptureOptions,
  ): Promise<DirectMediaStartCaptureResult> {
    const normalized = normalizeStartOptions(opts);
    const data = await postBridge<DirectMediaStartCaptureResult>(
      "direct_media_start_capture",
      normalized as unknown as Record<string, unknown>,
      "启动原生屏幕共享失败",
    );
    activeCaptureId = data.captureId;
    ensurePolling();
    return {
      captureId: data.captureId,
      width: data.width,
      height: data.height,
    };
  }

  async function stopScreenCapture(captureId?: string): Promise<void> {
    const requested =
      typeof captureId === "string" && captureId.trim()
        ? captureId.trim()
        : undefined;
    if (requested && activeCaptureId && requested !== activeCaptureId) {
      return;
    }
    if (!requested || requested === activeCaptureId) {
      activeCaptureId = null;
      stopPolling();
    }
    await postBridge<boolean>(
      "direct_media_stop_capture",
      requested ? { captureId: requested } : {},
      "停止原生屏幕共享失败",
    );
  }

  async function openPrivacySettings(kind: DirectMediaPrivacyKind): Promise<void> {
    if (!isValidDirectMediaPrivacyKind(kind)) {
      throw new Error("不支持的隐私设置类型，仅支持 camera、screen 或 microphone");
    }
    await postBridge<boolean>(
      "direct_media_open_privacy_settings",
      { kind },
      "无法打开 macOS 系统隐私设置",
    );
  }

  function onScreenFrame(cb: (frame: DirectMediaScreenFrame) => void): () => void {
    frameListeners.add(cb);
    ensurePolling();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      frameListeners.delete(cb);
      if (frameListeners.size === 0) {
        stopPolling();
      }
    };
  }

  function onSystemStopRequested(
    cb: (reason: DirectMediaStopReason) => void,
  ): () => void {
    stopListeners.add(cb);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      stopListeners.delete(cb);
    };
  }

  async function setWindowFullscreen(fullscreen: boolean): Promise<boolean> {
    if (disposed) return false;
    try {
      return Boolean(
        await postBridge<boolean>(
          "direct_media_set_fullscreen",
          { fullscreen: Boolean(fullscreen) },
          "切换消息窗口全屏失败",
        ),
      );
    } catch {
      return false;
    }
  }

  function onFullscreenChanged(
    cb: (fullscreen: boolean) => void,
  ): () => void {
    fullscreenListeners.add(cb);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      fullscreenListeners.delete(cb);
    };
  }

  async function syncFloatingPip(state: DirectMediaPipState): Promise<boolean> {
    if (disposed) return false;
    const ep = normalizePipEpoch(state.epoch);
    if (!state.visible) {
      if (ep !== undefined && ep > closedPipEpoch) {
        closedPipEpoch = ep;
      }
    } else if (ep !== undefined && ep <= closedPipEpoch) {
      return false;
    }
    try {
      return Boolean(
        await postBridge<boolean>(
          "direct_media_pip_sync",
          state as unknown as Record<string, unknown>,
          "同步原生悬浮窗失败",
        ),
      );
    } catch {
      return false;
    }
  }

  async function pushFloatingPipFrame(
    slot: DirectMediaPipSlot,
    dataBase64: string,
    epoch?: number,
  ): Promise<void> {
    if (disposed || (slot !== "main" && slot !== "thumb") || !dataBase64) return;
    const ep = normalizePipEpoch(epoch);
    if (ep !== undefined && ep <= closedPipEpoch) return;
    try {
      await postBridge<boolean>(
        "direct_media_pip_frame",
        ep !== undefined ? { slot, dataBase64, epoch: ep } : { slot, dataBase64 },
        "投递悬浮窗帧失败",
      );
    } catch {
      /* ignore transient frame drop */
    }
  }

  async function closeFloatingPip(epoch?: number): Promise<void> {
    const ep = normalizePipEpoch(epoch);
    if (ep !== undefined && ep > closedPipEpoch) {
      closedPipEpoch = ep;
    }
    if (disposed) return;
    try {
      await postBridge<boolean>(
        "direct_media_pip_close",
        ep !== undefined ? { epoch: ep } : {},
        "关闭原生悬浮窗失败",
      );
    } catch {
      /* ignore */
    }
  }

  function onFloatingPipAction(
    cb: (action: DirectMediaPipAction) => void,
  ): () => void {
    pipActionListeners.add(cb);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      pipActionListeners.delete(cb);
    };
  }

  function handleSystemStop(reason: unknown) {
    if (!isValidDirectMediaStopReason(reason)) return;
    activeCaptureId = null;
    stopPolling();
    emitSystemStop(reason);
  }

  function handleFullscreenChanged(fullscreen: unknown) {
    if (typeof fullscreen !== "boolean") return;
    emitFullscreenChanged(fullscreen);
  }

  function handleFloatingPipAction(action: unknown) {
    if (!isValidDirectMediaPipAction(action)) return;
    emitPipAction(action);
  }

  const onNativeStopEvent = (event: Event) => {
    const reason = (event as CustomEvent<{ reason?: unknown }>)?.detail?.reason;
    handleSystemStop(reason);
  };
  const onNativeFullscreenEvent = (event: Event) => {
    const fullscreen = (event as CustomEvent<{ fullscreen?: unknown }>)?.detail?.fullscreen;
    handleFullscreenChanged(fullscreen);
  };
  const onNativePipActionEvent = (event: Event) => {
    const action = (event as CustomEvent<{ action?: unknown }>)?.detail?.action;
    handleFloatingPipAction(action);
  };
  const onPageHide = () => {
    handleSystemStop("window-close");
  };

  win?.addEventListener("wao-direct-media-system-stop", onNativeStopEvent);
  win?.addEventListener("wao-direct-media-fullscreen-changed", onNativeFullscreenEvent);
  win?.addEventListener("wao-direct-media-pip-action", onNativePipActionEvent);
  win?.addEventListener("pagehide", onPageHide);

  function dispose() {
    if (disposed) return;
    disposed = true;
    activeCaptureId = null;
    stopPolling();
    frameListeners.clear();
    stopListeners.clear();
    fullscreenListeners.clear();
    pipActionListeners.clear();
    win?.removeEventListener("wao-direct-media-system-stop", onNativeStopEvent);
    win?.removeEventListener("wao-direct-media-fullscreen-changed", onNativeFullscreenEvent);
    win?.removeEventListener("wao-direct-media-pip-action", onNativePipActionEvent);
    win?.removeEventListener("pagehide", onPageHide);
  }

  return {
    api: {
      getCapabilities,
      listScreenSources,
      startScreenCapture,
      onScreenFrame,
      stopScreenCapture,
      openPrivacySettings,
      onSystemStopRequested,
      setWindowFullscreen,
      onFullscreenChanged,
      openFloatingPip: syncFloatingPip,
      updateFloatingPip: syncFloatingPip,
      pushFloatingPipFrame,
      closeFloatingPip,
      onFloatingPipAction,
    },
    handleSystemStop,
    handleFullscreenChanged,
    handleFloatingPipAction,
    dispose,
  };
}
