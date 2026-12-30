import { invoke } from "@tauri-apps/api/core";

export type WaoAppIconPresetId = "classic" | "indigo" | "obsidian" | "aurora" | "ink";

export interface WaoAppIconApplyPayload {
  mode: "preset" | "custom";
  presetId: WaoAppIconPresetId;
  pngBase64?: string | null;
}

export interface WaoAppIconPersisted {
  mode: "preset" | "custom";
  presetId: WaoAppIconPresetId;
  hasCustomFile: boolean;
}

export interface WaoAppIconBridge {
  applyIcon(payload: WaoAppIconApplyPayload): Promise<{ applied: boolean }>;
  resetIcon(): Promise<void>;
  getPersistedIcon(): Promise<WaoAppIconPersisted>;
}

export interface AppIconBridgeDeps {
  isSupported: () => boolean;
  invokeImpl?: typeof invoke;
}

declare global {
  interface Window {
    waoAppIcon?: WaoAppIconBridge;
  }
}

const VALID_MODES = new Set<WaoAppIconPersisted["mode"]>(["preset", "custom"]);
const VALID_PRESET_IDS = new Set<WaoAppIconPresetId>([
  "classic",
  "indigo",
  "obsidian",
  "aurora",
  "ink",
]);

const DEFAULT_PERSISTED: WaoAppIconPersisted = {
  mode: "preset",
  presetId: "classic",
  hasCustomFile: false,
};

function normalizeError(err: unknown, fallback: string): Error {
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

function normalizePersisted(raw: unknown): WaoAppIconPersisted {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_PERSISTED };
  }
  const value = raw as Partial<WaoAppIconPersisted>;
  const mode =
    typeof value.mode === "string" && VALID_MODES.has(value.mode)
      ? value.mode
      : "preset";
  const presetId =
    typeof value.presetId === "string" && VALID_PRESET_IDS.has(value.presetId)
      ? value.presetId
      : "classic";
  return {
    mode,
    presetId,
    hasCustomFile: Boolean(value.hasCustomFile),
  };
}

export function createAppIconBridge(deps: AppIconBridgeDeps): WaoAppIconBridge {
  const invokeImpl = deps.invokeImpl ?? invoke;

  return {
    async applyIcon(payload: WaoAppIconApplyPayload): Promise<{ applied: boolean }> {
      if (!deps.isSupported()) {
        return { applied: false };
      }
      try {
        const res = await invokeImpl<{ applied?: boolean }>("apply_app_icon", {
          payload: {
            mode: payload.mode,
            presetId: payload.presetId,
            pngBase64: payload.pngBase64 ?? null,
          },
        });
        return { applied: Boolean(res?.applied) };
      } catch (err) {
        throw normalizeError(err, "应用桌面图标失败");
      }
    },

    async resetIcon(): Promise<void> {
      if (!deps.isSupported()) {
        return;
      }
      try {
        await invokeImpl("reset_app_icon");
      } catch (err) {
        throw normalizeError(err, "重置桌面图标失败");
      }
    },

    async getPersistedIcon(): Promise<WaoAppIconPersisted> {
      if (!deps.isSupported()) {
        return { ...DEFAULT_PERSISTED };
      }
      try {
        const res = await invokeImpl<unknown>("get_persisted_icon");
        return normalizePersisted(res);
      } catch (err) {
        throw normalizeError(err, "读取桌面图标配置失败");
      }
    },
  };
}
