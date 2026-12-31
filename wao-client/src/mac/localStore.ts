import { clone, seconds, uid } from "./sync";

export type DomainCacheEntry<T = unknown> = {
  payload: T;
  updatedAt: number;
};

export type OutboxItem = {
  id: string;
  domain: string;
  method: string;
  path: string;
  query: string;
  body: unknown;
  createdAt: number;
  attempts: number;
  lastError?: string | null;
};

export type OutboxMeta = {
  localIds: Record<string, string>;
  aliases: Record<string, string>;
  headers: Record<string, Record<string, string>>;
};

export type LocalStoreBridge = {
  putCache(entries: Array<{ key: string; payload: unknown; updatedAt: number }>): Promise<void>;
  deleteCache(keys: string[]): Promise<void>;
  enqueueOutbox(item: Omit<OutboxItem, "attempts" | "lastError">): Promise<void>;
  removeOutbox(ids: string[]): Promise<void>;
  failOutbox(id: string, error: string): Promise<void>;
};

export type SendResult = {
  status: number;
  data?: unknown;
  headers?: Record<string, string>;
};

export type ReplaySummary = {
  synced: number;
  failed: number;
  stopped: boolean;
  aliases: Record<string, string>;
  createdPayloads?: Record<string, { domain: string; data: unknown }>;
};

const OUTBOX_META_KEY = "_meta:outbox";
const AGENDA_CACHE_KEY = "calendar:agenda";
const HOLIDAY_SETTINGS_KEY = "calendar:holiday-settings";
const IMPORTANT_DATES_KEY = "calendar:important-dates";
const VAULT_GROUPS_KEY = "vault:groups";
const VAULT_SECRETS_KEY = "vault:secrets";
const DRAWING_GROUPS_KEY = "drawings:groups";
const DRAWING_LIBRARY_KEY = "drawings:library";
const FILES_LIST_KEY = "files:list";
const IMAGES_LIST_KEY = "images:list";
const REFERENCE_IMAGES_KEY = "reference-images:list";
const MATERIALS_FILES_KEY = "materials:files";
const MATERIALS_CHAT_KEY = "materials:chat";
const MATERIALS_RECENT_KEY = "materials:recent";

const STATIC_GET_KEYS: Record<string, string> = {
  "/api/kb-groups": "kb-groups",
  "/api/doc-templates": "doc-templates",
  "/api/favorites": "favorites",
  "/api/docs/note-tags": "note-tags",
  "/api/areas": "areas",
  "/api/members": "members",
  "/api/org": "org",
  "/api/task-labels": "task-labels",
  "/api/task-templates": "task-templates",
  "/api/drawings/groups": DRAWING_GROUPS_KEY,
  "/api/drawings/library": DRAWING_LIBRARY_KEY,
  "/api/vault": VAULT_GROUPS_KEY,
  "/api/calendar/holidays/settings": HOLIDAY_SETTINGS_KEY,
  "/api/reference-images": REFERENCE_IMAGES_KEY,
  "/api/materials/files": MATERIALS_FILES_KEY,
  "/api/materials/chat": MATERIALS_CHAT_KEY,
  "/api/materials/recent": MATERIALS_RECENT_KEY,
  "/api/schedule": "schedule",
  "/api/suggestions": "suggestions",
  "/api/goals": "goals",
  "/api/jobs": "jobs",
};

const noopBridge: LocalStoreBridge = {
  async putCache() {},
  async deleteCache() {},
  async enqueueOutbox() {},
  async removeOutbox() {},
  async failOutbox() {},
};

function addDaysIso(day: string, offset: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + offset));
  return dt.toISOString().slice(0, 10);
}

function shiftIsoDateTime(iso: string, dayOffset: number): string {
  return addDaysIso(iso.slice(0, 10), dayOffset) + iso.slice(10);
}

function dayDiff(fromDay: string, toDay: string): number {
  return Math.round(
    (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86400000,
  );
}

type AgendaEntry = {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  notes: string;
  repeat: "NONE" | "DAILY" | "WORKDAY" | "WEEKLY";
  until: string | null;
  remind: number | null;
};

type AgendaItem = {
  id: string;
  revision: number;
  occurrence: string;
  part: number;
  entry: AgendaEntry;
};

type AgendaCache = {
  items: AgendaItem[];
  undoStack?: AgendaItem[][];
  ranges?: Array<{ from: string; to: string }>;
};

function expandOccurrences(
  id: string,
  revision: number,
  entry: AgendaEntry,
  from: string,
  to: string,
): AgendaItem[] {
  const startDay = entry.start.slice(0, 10);
  const endDay = entry.end.slice(0, 10);
  const spanDays = Math.max(0, dayDiff(startDay, endDay));
  if (entry.repeat === "NONE") {
    if (endDay >= from && startDay <= to) {
      return [{ id, revision, occurrence: startDay, part: 0, entry: clone(entry) }];
    }
    return [];
  }
  const out: AgendaItem[] = [];
  const maxDay = entry.until && entry.until < to ? entry.until : to;
  const firstCandidate = addDaysIso(from, -spanDays);
  let cursor = firstCandidate > startDay ? firstCandidate : startDay;
  const startDow = new Date(`${startDay}T00:00:00Z`).getUTCDay();
  let guard = 0;
  while (cursor <= maxDay && guard++ < 400) {
    const dow = new Date(`${cursor}T00:00:00Z`).getUTCDay();
    const matches =
      entry.repeat === "DAILY" ||
      (entry.repeat === "WORKDAY" && dow >= 1 && dow <= 5) ||
      (entry.repeat === "WEEKLY" && dow === startDow);
    if (matches) {
      const delta = dayDiff(startDay, cursor);
      out.push({
        id,
        revision,
        occurrence: cursor,
        part: 0,
        entry: {
          ...clone(entry),
          start: shiftIsoDateTime(entry.start, delta),
          end: shiftIsoDateTime(entry.end, delta),
        },
      });
    }
    cursor = addDaysIso(cursor, 1);
  }
  return out;
}

function parseParams(queryString: string): URLSearchParams {
  return new URLSearchParams(queryString.startsWith("?") ? queryString.slice(1) : queryString);
}

function rewriteAliases(value: unknown, aliases: Record<string, string>): unknown {
  if (typeof value === "string") {
    if (aliases[value]) return aliases[value];
    let next = value;
    for (const [localId, remoteId] of Object.entries(aliases)) {
      if (next.includes(localId)) next = next.replaceAll(localId, remoteId);
    }
    return next;
  }
  if (Array.isArray(value)) return value.map((item) => rewriteAliases(item, aliases));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = rewriteAliases(v, aliases);
    }
    return out;
  }
  return value;
}

function deepCopy<T>(value: T): T {
  if (value === undefined || value === null) return value;
  try {
    return structuredClone(value);
  } catch {
    return clone(value);
  }
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function createLocalStore(bridge: LocalStoreBridge = noopBridge) {
  const cache = new Map<string, DomainCacheEntry>();
  let outbox: OutboxItem[] = [];
  let sessionAliases: Record<string, string> = {};
  let listeners: Array<() => void> = [];

  const notify = () => {
    for (const listener of listeners) listener();
  };

  function rememberAlias(localId: string, remoteId: string) {
    if (!localId || !remoteId || localId === remoteId) return;
    sessionAliases[localId] = remoteId;
  }

  function resolveAlias(id: string): string {
    if (!id) return id;
    const meta = readMeta();
    let current = id;
    const visited = new Set<string>();
    while (!visited.has(current)) {
      visited.add(current);
      const next = meta.aliases[current] || sessionAliases[current];
      if (!next || next === current) break;
      current = next;
    }
    return current;
  }

  function aliasesFor(remoteId: string): string[] {
    if (!remoteId) return [];
    const meta = readMeta();
    const out = new Set<string>();
    for (const map of [meta.aliases, sessionAliases]) {
      for (const [localId, targetId] of Object.entries(map)) {
        if (targetId === remoteId || resolveAlias(localId) === remoteId) {
          if (localId !== remoteId) out.add(localId);
        }
      }
    }
    return [...out];
  }

  function readMeta(): OutboxMeta {
    const entry = cache.get(OUTBOX_META_KEY)?.payload as OutboxMeta | undefined;
    return {
      localIds: { ...(entry?.localIds || {}) },
      aliases: { ...(entry?.aliases || {}) },
      headers: { ...(entry?.headers || {}) },
    };
  }

  async function writeMeta(meta: OutboxMeta) {
    await set(OUTBOX_META_KEY, meta);
  }

  function hydrate(
    initialCache: Record<string, DomainCacheEntry> | null | undefined,
    initialOutbox: OutboxItem[] | null | undefined,
  ) {
    cache.clear();
    if (initialCache && typeof initialCache === "object") {
      for (const [key, entry] of Object.entries(initialCache)) {
        if (entry && "payload" in entry) {
          cache.set(key, { payload: deepCopy(entry.payload), updatedAt: entry.updatedAt || seconds() });
        }
      }
    }
    outbox = Array.isArray(initialOutbox) ? initialOutbox.map((item) => deepCopy(item)) : [];
    notify();
  }

  function reset() {
    cache.clear();
    outbox = [];
    sessionAliases = {};
    notify();
  }

  function has(key: string): boolean {
    return cache.has(key);
  }

  function get<T = unknown>(key: string): T | undefined {
    const entry = cache.get(key);
    return entry === undefined ? undefined : deepCopy(entry.payload as T);
  }

  function getUpdatedAt(key: string): number | undefined {
    return cache.get(key)?.updatedAt;
  }

  function sameCachedPayload(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }

  async function set(key: string, payload: unknown, updatedAt = seconds()) {
    const copy = deepCopy(payload);
    cache.set(key, { payload: copy, updatedAt });
    await bridge.putCache([{ key, payload: copy, updatedAt }]);
  }

  async function setMany(entries: Array<{ key: string; payload: unknown; updatedAt?: number }>) {
    if (!entries.length) return;
    const now = seconds();
    const batch = entries.map((entry) => {
      const updatedAt = entry.updatedAt ?? now;
      const copy = deepCopy(entry.payload);
      cache.set(entry.key, { payload: copy, updatedAt });
      return { key: entry.key, payload: copy, updatedAt };
    });
    await bridge.putCache(batch);
  }

  async function setManyIfChanged(
    entries: Array<{ key: string; payload: unknown; updatedAt?: number }>,
  ): Promise<number> {
    if (!entries.length) return 0;
    const now = seconds();
    const changed: Array<{ key: string; payload: unknown; updatedAt: number }> = [];
    for (const entry of entries) {
      const updatedAt = entry.updatedAt ?? now;
      const existing = cache.get(entry.key);
      if (existing && sameCachedPayload(existing.payload, entry.payload)) {
        existing.updatedAt = updatedAt;
        continue;
      }
      const copy = deepCopy(entry.payload);
      cache.set(entry.key, { payload: copy, updatedAt });
      changed.push({ key: entry.key, payload: copy, updatedAt });
    }
    if (changed.length) {
      await bridge.putCache(changed);
    }
    return changed.length;
  }

  async function remove(keys: string[]) {
    if (!keys.length) return;
    for (const k of keys) cache.delete(k);
    await bridge.deleteCache(keys);
  }

  async function enqueue(input: {
    domain: string;
    method: string;
    path: string;
    query?: string;
    body?: unknown;
    coalesceKey?: string;
    localId?: string;
    headers?: Record<string, string>;
  }): Promise<OutboxItem> {
    const id = input.coalesceKey ? `coalesce:${input.coalesceKey}` : `op:${uid()}`;
    const item: OutboxItem = {
      id,
      domain: input.domain,
      method: input.method.toLowerCase(),
      path: input.path,
      query: input.query || "",
      body: input.body === undefined ? null : deepCopy(input.body),
      createdAt: seconds(),
      attempts: 0,
      lastError: null,
    };
    const existingIndex = outbox.findIndex((o) => o.id === id);
    if (existingIndex >= 0) {
      outbox[existingIndex] = item;
    } else {
      outbox = [...outbox, item];
    }
    await bridge.enqueueOutbox({
      id: item.id,
      domain: item.domain,
      method: item.method,
      path: item.path,
      query: item.query,
      body: item.body,
      createdAt: item.createdAt,
    });
    if (input.localId || input.headers) {
      const meta = readMeta();
      if (input.localId) meta.localIds[id] = input.localId;
      if (input.headers) meta.headers[id] = input.headers;
      await writeMeta(meta);
    }
    notify();
    return deepCopy(item);
  }

  async function removeOutbox(ids: string[]) {
    if (!ids.length) return;
    const setIds = new Set(ids);
    outbox = outbox.filter((item) => !setIds.has(item.id));
    await bridge.removeOutbox(ids);
    const meta = readMeta();
    let dirty = false;
    for (const id of ids) {
      if (id in meta.localIds) {
        delete meta.localIds[id];
        dirty = true;
      }
      if (id in meta.headers) {
        delete meta.headers[id];
        dirty = true;
      }
    }
    if (!outbox.length && Object.keys(meta.aliases).length) {
      meta.aliases = {};
      dirty = true;
    }
    if (dirty) await writeMeta(meta);
    notify();
  }

  async function recordOutboxFailure(id: string, error: string) {
    outbox = outbox.map((item) =>
      item.id === id ? { ...item, attempts: item.attempts + 1, lastError: error } : item,
    );
    await bridge.failOutbox(id, error);
    notify();
  }

  function resolveUrl(item: OutboxItem, aliases: Record<string, string>): string {
    const path = rewriteAliases(item.path, aliases) as string;
    const query = rewriteAliases(item.query, aliases) as string;
    return query ? `${path}${query.startsWith("?") ? query : `?${query}`}` : path;
  }

  async function sendOne(
    item: OutboxItem,
    send: (req: {
      method: string;
      url: string;
      body: unknown;
      headers?: Record<string, string>;
    }) => Promise<SendResult>,
    onCreated?: (localId: string, remoteId: string, domain: string, payloadData: unknown) => void,
  ): Promise<"ok" | "permanent" | "transient"> {
    const meta = readMeta();
    const effectiveAliases = { ...sessionAliases, ...meta.aliases };
    const url = resolveUrl(item, effectiveAliases);
    const body = item.body == null ? undefined : rewriteAliases(item.body, effectiveAliases);
    const headers = meta.headers[item.id];
    try {
      const response = await send({ method: item.method, url, body, headers });
      if (response.status >= 200 && response.status < 300) {
        const envelope = response.data as { code?: number; message?: string; data?: any } | undefined;
        if (envelope && typeof envelope === "object" && "code" in envelope && envelope.code !== 0) {
          await recordOutboxFailure(item.id, envelope.message || `错误码 ${envelope.code}`);
          return "permanent";
        }
        const payloadData = envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : envelope;
        const localId = meta.localIds[item.id];
        if (localId && payloadData && typeof payloadData === "object" && typeof payloadData.id === "string") {
          meta.aliases[localId] = payloadData.id;
          rememberAlias(localId, payloadData.id);
          onCreated?.(localId, payloadData.id, item.domain, deepCopy(payloadData));
          await writeMeta(meta);
          if (item.domain === "vault") {
            const secrets = get<Record<string, string | null>>(VAULT_SECRETS_KEY);
            if (secrets && localId in secrets) {
              secrets[payloadData.id] = secrets[localId];
              delete secrets[localId];
              await set(VAULT_SECRETS_KEY, secrets);
            }
          }
        }
        await removeOutbox([item.id]);
        return "ok";
      }
      if (response.status === 404 && item.method === "delete") {
        await removeOutbox([item.id]);
        return "ok";
      }
      if ([400, 403, 404, 409, 422].includes(response.status)) {
        const msg = (response.data as { message?: string } | undefined)?.message || `HTTP ${response.status}`;
        await recordOutboxFailure(item.id, msg);
        return "permanent";
      }
      const msg = (response.data as { message?: string } | undefined)?.message || `HTTP ${response.status}`;
      await recordOutboxFailure(item.id, msg);
      return "transient";
    } catch (error) {
      const status = (error as { response?: { status?: number }; status?: number })?.response?.status
        ?? (error as { status?: number })?.status;
      const msg = (error as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message
        || (error instanceof Error ? error.message : String(error));
      if (status === 404 && item.method === "delete") {
        await removeOutbox([item.id]);
        return "ok";
      }
      if (status && [400, 403, 404, 409, 422].includes(status)) {
        await recordOutboxFailure(item.id, msg);
        return "permanent";
      }
      await recordOutboxFailure(item.id, msg);
      return "transient";
    }
  }

  async function replay(
    send: (req: {
      method: string;
      url: string;
      body: unknown;
      headers?: Record<string, string>;
    }) => Promise<SendResult>,
  ): Promise<ReplaySummary> {
    let synced = 0;
    let failed = 0;
    let stopped = false;
    const replayedAliases: Record<string, string> = {};
    const createdPayloads: Record<string, { domain: string; data: unknown }> = {};
    const queue = [...outbox];
    for (const item of queue) {
      const outcome = await sendOne(item, send, (localId, remoteId, domain, payloadData) => {
        replayedAliases[localId] = remoteId;
        createdPayloads[localId] = { domain, data: payloadData };
      });
      if (outcome === "ok") synced++;
      else if (outcome === "permanent") failed++;
      else {
        failed++;
        stopped = true;
        break;
      }
    }
    const aliases = { ...readMeta().aliases, ...replayedAliases };
    return { synced, failed, stopped, aliases, createdPayloads };
  }

  async function retryOutbox(
    id: string,
    send: (req: {
      method: string;
      url: string;
      body: unknown;
      headers?: Record<string, string>;
    }) => Promise<SendResult>,
  ): Promise<boolean> {
    const item = outbox.find((o) => o.id === id);
    if (!item) return true;
    return (await sendOne(item, send)) === "ok";
  }

  async function discardOutbox(id: string) {
    await removeOutbox([id]);
  }

  function queryAgendaRange(from: string, to: string, requireCoverage = false): AgendaItem[] | undefined {
    const cached = get<AgendaCache>(AGENDA_CACHE_KEY);
    if (!cached) return undefined;
    if (requireCoverage && cached.ranges?.length) {
      const covered = cached.ranges.some((r) => r.from <= from && r.to >= to);
      if (!covered) return undefined;
    }
    return cached.items.filter(
      (item) => item.entry.end.slice(0, 10) >= from && item.entry.start.slice(0, 10) <= to,
    );
  }

  function readRoute(path: string, queryString = "", options?: { offline?: boolean }): unknown {
    const params = parseParams(queryString);
    if (path in STATIC_GET_KEYS) {
      const key = STATIC_GET_KEYS[path];
      if (!has(key)) return undefined;
      return get(key);
    }
    if (path === "/api/docs/archived") {
      const kbId = params.get("kbId") || "";
      const key = `docs:archived:${kbId}`;
      return has(key) ? get(key) : undefined;
    }
    if (path === "/api/files") {
      if (!has(FILES_LIST_KEY)) return undefined;
      const list = get<Array<{ projectId?: string | null }>>(FILES_LIST_KEY) || [];
      const projectId = params.get("projectId");
      return projectId ? list.filter((f) => f.projectId === projectId) : list;
    }
    if (path === "/api/images") {
      if (!has(IMAGES_LIST_KEY)) return undefined;
      const list = get<Array<{ projectId?: string | null }>>(IMAGES_LIST_KEY) || [];
      const projectId = params.get("projectId");
      return projectId ? list.filter((img) => img.projectId === projectId) : list;
    }
    const materialVersionsMatch = /^\/api\/materials\/files\/([^/]+)\/versions$/.exec(path);
    if (materialVersionsMatch) {
      const key = `materials:versions:${materialVersionsMatch[1]}`;
      return has(key) ? get(key) : undefined;
    }
    if (path === "/api/calendar/agenda") {
      if (!has(AGENDA_CACHE_KEY)) return undefined;
      const from = params.get("from") || "0000-01-01";
      const to = params.get("to") || "9999-12-31";
      return queryAgendaRange(from, to, !options?.offline);
    }
    if (path === "/api/calendar/holidays") {
      const from = params.get("from") || "";
      const to = params.get("to") || "";
      const key = `calendar:holidays:${from}:${to}`;
      return has(key) ? get(key) : undefined;
    }
    if (path === "/api/calendar/important-dates") {
      if (!has(IMPORTANT_DATES_KEY)) return undefined;
      const from = params.get("from") || "0000-01-01";
      const to = params.get("to") || "9999-12-31";
      const calendar = get<{
        items: Array<Record<string, any>>;
        events: Array<{ date: string }>;
        reminderChannelAvailable: boolean;
        reminderChannelHint: string;
        groupChannelAvailable: boolean;
        groupChannelHint: string;
      }>(IMPORTANT_DATES_KEY)!;
      return {
        ...calendar,
        events: (calendar.events || []).filter((e) => e.date >= from && e.date <= to),
      };
    }
    if (path === "/api/calendar/agenda/feeds") {
      const from = params.get("from") || "";
      const to = params.get("to") || "";
      const key = `calendar:feeds:${from}:${to}`;
      return has(key) ? get(key) : undefined;
    }
    const feedMatch = /^\/api\/calendar\/agenda\/feeds\/([^/]+)$/.exec(path);
    if (feedMatch) {
      const from = params.get("from") || "";
      const to = params.get("to") || "";
      const key = `calendar:feed:${feedMatch[1]}:${from}:${to}`;
      return has(key) ? get(key) : undefined;
    }
    return undefined;
  }

  async function invalidateCalendarFeedCaches() {
    const staleKeys = [...cache.keys()].filter(
      (k) => k.startsWith("calendar:feeds:") || k.startsWith("calendar:feed:"),
    );
    if (staleKeys.length) await remove(staleKeys);
  }

  async function syncCacheFromResponse(
    method: string,
    path: string,
    queryString: string,
    requestBody: unknown,
    responseData: unknown,
  ) {
    const m = method.toLowerCase();
    const params = parseParams(queryString);
    if (m === "get") {
      if (path in STATIC_GET_KEYS) {
        await set(STATIC_GET_KEYS[path], responseData);
        return;
      }
      if (path === "/api/docs/archived") {
        const kbId = params.get("kbId") || "";
        await set(`docs:archived:${kbId}`, responseData);
        return;
      }
      if (path === "/api/files" && !params.get("projectId") && Array.isArray(responseData)) {
        await set(FILES_LIST_KEY, responseData);
        return;
      }
      if (path === "/api/images" && !params.get("projectId") && Array.isArray(responseData)) {
        await set(IMAGES_LIST_KEY, responseData);
        return;
      }
      const matMatch = /^\/api\/materials\/files\/([^/]+)\/versions$/.exec(path);
      if (matMatch && Array.isArray(responseData)) {
        await set(`materials:versions:${matMatch[1]}`, responseData);
        return;
      }
      if (path === "/api/calendar/agenda" && Array.isArray(responseData)) {
        const from = params.get("from") || "0000-01-01";
        const to = params.get("to") || "9999-12-31";
        const existing = get<AgendaCache>(AGENDA_CACHE_KEY) || { items: [], ranges: [] };
        const kept = existing.items.filter(
          (item) => item.entry.end.slice(0, 10) < from || item.entry.start.slice(0, 10) > to,
        );
        const ranges = [...(existing.ranges || []), { from, to }];
        await set(AGENDA_CACHE_KEY, {
          ...existing,
          items: [...kept, ...(responseData as AgendaItem[])],
          ranges,
        });
        return;
      }
      if (path === "/api/calendar/holidays") {
        const from = params.get("from") || "";
        const to = params.get("to") || "";
        await set(`calendar:holidays:${from}:${to}`, responseData);
        return;
      }
      if (path === "/api/calendar/important-dates") {
        await set(IMPORTANT_DATES_KEY, responseData);
        return;
      }
      if (path === "/api/calendar/agenda/feeds") {
        const from = params.get("from") || "";
        const to = params.get("to") || "";
        await set(`calendar:feeds:${from}:${to}`, responseData);
        return;
      }
      const feedMatch = /^\/api\/calendar\/agenda\/feeds\/([^/]+)$/.exec(path);
      if (feedMatch) {
        const from = params.get("from") || "";
        const to = params.get("to") || "";
        await set(`calendar:feed:${feedMatch[1]}:${from}:${to}`, responseData);
      }
      return;
    }

    if (/^\/api\/calendar\/agenda\/feeds(?:\/[^/]+(?:\/snapshot)?)?$/.test(path)) {
      await invalidateCalendarFeedCaches();
      return;
    }

    if (m === "post" && path === "/api/images" && responseData && typeof responseData === "object") {
      const list = get<Array<Record<string, any>>>(IMAGES_LIST_KEY) || [];
      const created = responseData as Record<string, any>;
      await set(IMAGES_LIST_KEY, [created, ...list.filter((i) => i.id !== created.id)]);
      return;
    }
    if (m === "post" && path === "/api/files" && responseData && typeof responseData === "object") {
      const list = get<Array<Record<string, any>>>(FILES_LIST_KEY) || [];
      const created = responseData as Record<string, any>;
      await set(FILES_LIST_KEY, [created, ...list.filter((f) => f.id !== created.id)]);
      return;
    }
    if (m === "post" && path === "/api/reference-images" && responseData && typeof responseData === "object") {
      const list = get<Array<Record<string, any>>>(REFERENCE_IMAGES_KEY) || [];
      const created = responseData as Record<string, any>;
      await set(REFERENCE_IMAGES_KEY, [created, ...list.filter((r) => r.id !== created.id)]);
      return;
    }
    if (m === "post" && /^\/api\/materials\/files(?:\/[^/]+\/versions)?$/.test(path) && responseData && typeof responseData === "object") {
      const list = get<Array<Record<string, any>>>(MATERIALS_FILES_KEY) || [];
      const saved = responseData as Record<string, any>;
      await set(MATERIALS_FILES_KEY, [saved, ...list.filter((f) => f.id !== saved.id)]);
      return;
    }
    if (m === "put" && path === "/api/calendar/holidays/settings") {
      await set(HOLIDAY_SETTINGS_KEY, responseData);
      return;
    }
    if (m === "post" && /^\/api\/vault\/items\/([^/]+)\/reveal$/.test(path)) {
      const itemId = /^\/api\/vault\/items\/([^/]+)\/reveal$/.exec(path)![1];
      const secret = (responseData as { secret?: string | null } | undefined)?.secret ?? null;
      const secrets = get<Record<string, string | null>>(VAULT_SECRETS_KEY) || {};
      secrets[itemId] = secret;
      await set(VAULT_SECRETS_KEY, secrets);
      return;
    }
    void requestBody;
  }

  async function writeRoute(
    method: string,
    path: string,
    queryString: string,
    body: any,
    headers?: Record<string, string>,
  ): Promise<{ handled: boolean; data?: unknown; evictedMediaPaths?: string[] }> {
    const m = method.toLowerCase();
    const params = parseParams(queryString);
    const nowIso = new Date().toISOString();

    // ---- 知识库分组 (/api/kb-groups) ----
    if (path === "/api/kb-groups" && m === "post") {
      const groups = get<Array<{ id: string; name: string }>>("kb-groups") || [];
      const created = { id: `local-${uid()}`, name: String(body?.name || "新建分组").trim() || "新建分组" };
      await set("kb-groups", [...groups, created]);
      await enqueue({ domain: "knowledge", method: m, path, body: { name: created.name }, localId: created.id });
      return { handled: true, data: created };
    }
    const kbGroupMatch = /^\/api\/kb-groups\/([^/]+)$/.exec(path);
    if (kbGroupMatch) {
      const id = decodeURIComponent(kbGroupMatch[1]);
      const groups = get<Array<{ id: string; name: string }>>("kb-groups") || [];
      if (m === "patch") {
        const name = String(body?.name || "").trim();
        const next = groups.map((g) => (g.id === id ? { ...g, name } : g));
        await set("kb-groups", next);
        await enqueue({ domain: "knowledge", method: m, path, body: { name } });
        return { handled: true, data: next.find((g) => g.id === id) || { id, name } };
      }
      if (m === "delete") {
        await set("kb-groups", groups.filter((g) => g.id !== id));
        await enqueue({ domain: "knowledge", method: m, path });
        return { handled: true, data: null };
      }
    }

    // ---- 收藏 (/api/favorites) ----
    const favMatch = /^\/api\/favorites\/([^/]+)\/([^/]+)$/.exec(path);
    if (favMatch && (m === "put" || m === "delete")) {
      const type = decodeURIComponent(favMatch[1]);
      const targetId = decodeURIComponent(favMatch[2]);
      const list = get<Array<{ type: string; targetId: string; label?: string; parentId?: string | null }>>("favorites") || [];
      if (m === "put") {
        const exists = list.some((f) => f.type === type && f.targetId === targetId);
        const next = exists ? list : [...list, { type, targetId, label: "", parentId: null }];
        await set("favorites", next);
        await enqueue({ domain: "favorites", method: m, path, coalesceKey: `fav:${type}:${targetId}` });
        return { handled: true, data: null };
      }
      await set("favorites", list.filter((f) => !(f.type === type && f.targetId === targetId)));
      await enqueue({ domain: "favorites", method: m, path, coalesceKey: `fav:${type}:${targetId}` });
      return { handled: true, data: null };
    }

    // ---- 小记标签 (/api/docs/note-tags) ----
    if (path === "/api/docs/note-tags" && (m === "post" || m === "delete")) {
      const tags = get<string[]>("note-tags") || [];
      if (m === "post") {
        const name = String(body?.name || "").trim();
        if (name && !tags.includes(name)) await set("note-tags", [...tags, name]);
        await enqueue({ domain: "notes", method: m, path, body: { name } });
        return { handled: true, data: name };
      }
      const name = params.get("name") || "";
      await set("note-tags", tags.filter((t) => t !== name));
      await enqueue({ domain: "notes", method: m, path, query: queryString });
      return { handled: true, data: null };
    }

    // ---- 任务标签 (/api/task-labels) ----
    const taskLabelsMatch = /^\/api\/task-labels\/([^/]+)$/.exec(path);
    if (taskLabelsMatch && m === "put") {
      const taskId = decodeURIComponent(taskLabelsMatch[1]);
      const subId = String(body?.subId || "");
      const list = get<Array<{ taskId: string; subId: string; revision: number; tags: string[] }>>("task-labels") || [];
      const existing = list.find((item) => item.taskId === taskId && (item.subId || "") === subId);
      const updated = {
        taskId,
        subId,
        revision: (existing?.revision ?? body?.revision ?? 0) + 1,
        tags: Array.isArray(body?.tags) ? [...body.tags] : [],
      };
      const next = existing
        ? list.map((item) => (item.taskId === taskId && (item.subId || "") === subId ? updated : item))
        : [...list, updated];
      await set("task-labels", next);
      await enqueue({
        domain: "tasks",
        method: m,
        path,
        body,
        coalesceKey: `task-labels:${taskId}:${subId}`,
      });
      return { handled: true, data: updated };
    }

    // ---- 任务模板 (/api/task-templates) ----
    const taskTplMatch = /^\/api\/task-templates\/([^/]+)$/.exec(path);
    if (taskTplMatch && (m === "put" || m === "delete") && taskTplMatch[1] !== "creations") {
      const id = decodeURIComponent(taskTplMatch[1]);
      const list = get<Array<{ id: string; content: unknown }>>("task-templates") || [];
      if (m === "put") {
        const saved = { id, content: clone(body?.content) };
        const exists = list.some((t) => t.id === id);
        await set("task-templates", exists ? list.map((t) => (t.id === id ? saved : t)) : [...list, saved]);
        await enqueue({
          domain: "tasks",
          method: m,
          path,
          body,
          coalesceKey: `task-tpl:${id}`,
        });
        return { handled: true, data: saved };
      }
      await set("task-templates", list.filter((t) => t.id !== id));
      await enqueue({
        domain: "tasks",
        method: m,
        path,
        headers,
        coalesceKey: `task-tpl:${id}`,
      });
      return { handled: true, data: null };
    }

    // ---- 草图分组与素材库 (/api/drawings/*) ----
    if (path === "/api/drawings/groups" && m === "post") {
      const index = get<{ groups: Array<{ id: string; name: string }>; assignments: Array<{ fileId: string; groupId: string }>; order?: string[]; revision?: number }>(DRAWING_GROUPS_KEY) || { groups: [], assignments: [] };
      const created = { id: `local-${uid()}`, name: String(body?.name || "新建分组").trim() || "新建分组" };
      index.groups = [...index.groups, created];
      await set(DRAWING_GROUPS_KEY, index);
      await enqueue({ domain: "drawings", method: m, path, body: { name: created.name }, localId: created.id });
      return { handled: true, data: created };
    }
    const drawingGroupMatch = /^\/api\/drawings\/groups\/([^/]+)$/.exec(path);
    if (drawingGroupMatch && (m === "patch" || m === "delete")) {
      const id = decodeURIComponent(drawingGroupMatch[1]);
      const index = get<{ groups: Array<{ id: string; name: string }>; assignments: Array<{ fileId: string; groupId: string }>; order?: string[]; revision?: number }>(DRAWING_GROUPS_KEY) || { groups: [], assignments: [] };
      if (m === "patch") {
        index.groups = index.groups.map((g) => (g.id === id ? { ...g, name: String(body?.name || g.name) } : g));
        await set(DRAWING_GROUPS_KEY, index);
        await enqueue({ domain: "drawings", method: m, path, body });
        return { handled: true, data: null };
      }
      if (!id.trim() || id === "__all__" || id === "__ungrouped__") {
        throw new Error("系统默认分组不可删除");
      }
      index.groups = index.groups.filter((g) => g.id !== id);
      index.assignments = index.assignments.filter((a) => a.groupId !== id);
      if (Array.isArray(index.order)) {
        index.order = index.order.filter((key) => key !== `g:${id}`);
      }
      await set(DRAWING_GROUPS_KEY, index);
      await enqueue({ domain: "drawings", method: m, path });
      return { handled: true, data: null };
    }
    const drawingMoveMatch = /^\/api\/drawings\/([^/]+)\/group$/.exec(path);
    if (drawingMoveMatch && m === "put") {
      const fileId = decodeURIComponent(drawingMoveMatch[1]);
      const groupId = body?.groupId ?? null;
      const index = get<{ groups: Array<{ id: string; name: string }>; assignments: Array<{ fileId: string; groupId: string }>; order?: string[]; revision?: number }>(DRAWING_GROUPS_KEY) || { groups: [], assignments: [] };
      const filtered = index.assignments.filter((a) => a.fileId !== fileId);
      if (groupId) filtered.push({ fileId, groupId });
      index.assignments = filtered;
      await set(DRAWING_GROUPS_KEY, index);
      await enqueue({ domain: "drawings", method: m, path, body, coalesceKey: `drawing-group:${fileId}` });
      return { handled: true, data: null };
    }
    if (path === "/api/drawings/order" && m === "put") {
      const index = get<{ groups: Array<{ id: string; name: string }>; assignments: Array<{ fileId: string; groupId: string }>; order?: string[]; revision?: number }>(DRAWING_GROUPS_KEY) || { groups: [], assignments: [] };
      const nextRev = (index.revision ?? Number(body?.revision) ?? 0) + 1;
      index.order = Array.isArray(body?.order) ? [...body.order] : [];
      index.revision = nextRev;
      await set(DRAWING_GROUPS_KEY, index);
      await enqueue({ domain: "drawings", method: m, path, body, coalesceKey: "drawings:order" });
      return { handled: true, data: nextRev };
    }
    if (path === "/api/drawings/library" && m === "patch") {
      const current = get<Array<Record<string, any>>>(DRAWING_LIBRARY_KEY) || [];
      const removeSet = new Set<string>(Array.isArray(body?.remove) ? body.remove : []);
      const upsert = Array.isArray(body?.upsert) ? (body.upsert as Array<Record<string, any>>) : [];
      const upsertIds = new Set(upsert.map((u) => u.id));
      const next = [...current.filter((item) => !removeSet.has(item.id) && !upsertIds.has(item.id)), ...upsert];
      await set(DRAWING_LIBRARY_KEY, next);
      await enqueue({ domain: "drawings", method: m, path, body });
      return { handled: true, data: next };
    }

    // ---- 日程 (/api/calendar/*) ----
    const agendaMatch = /^\/api\/calendar\/agenda\/([^/]+)$/.exec(path);
    if (agendaMatch && m === "put") {
      const id = decodeURIComponent(agendaMatch[1]);
      const cached = get<AgendaCache>(AGENDA_CACHE_KEY) || { items: [], undoStack: [] };
      const undoStack = cached.undoStack || [];
      const action = body?.action as "SAVE" | "DELETE" | "UNDO";
      let nextItems = [...cached.items];
      let nextRevision = Number(body?.revision || 0);

      if (action === "UNDO") {
        if (undoStack.length) {
          nextItems = undoStack[undoStack.length - 1];
          undoStack.pop();
        }
      } else {
        undoStack.push(clone(cached.items));
        if (undoStack.length > 10) undoStack.shift();
        const occurrence = String(body?.occurrence || body?.entry?.start?.slice(0, 10) || "");
        const existingForId = nextItems.filter((item) => item.id === id);
        const existingMaxRev = existingForId.reduce((acc, item) => Math.max(acc, item.revision), 0);
        nextRevision = existingForId.length ? Math.max(existingMaxRev, nextRevision) + 1 : 1;

        if (action === "DELETE") {
          const isRepeat = existingForId.some((i) => i.entry.repeat !== "NONE");
          if (isRepeat && !body?.future) {
            nextItems = nextItems.filter((i) => !(i.id === id && i.occurrence === occurrence));
          } else if (isRepeat && body?.future) {
            nextItems = nextItems.filter((i) => !(i.id === id && i.occurrence >= occurrence));
          } else {
            nextItems = nextItems.filter((i) => i.id !== id);
          }
        } else {
          const entry = clone(body?.entry as AgendaEntry);
          const isRepeat = existingForId.some((i) => i.entry.repeat !== "NONE");
          if (isRepeat && !body?.future) {
            nextItems = nextItems.filter((i) => !(i.id === id && i.occurrence === occurrence));
            nextItems.push({
              id,
              revision: nextRevision,
              occurrence,
              part: Number(body?.part || 0),
              entry: { ...entry, repeat: "NONE", until: null },
            });
          } else {
            if (isRepeat && body?.future) {
              nextItems = nextItems.filter((i) => !(i.id === id && i.occurrence >= occurrence));
            } else {
              nextItems = nextItems.filter((i) => i.id !== id);
            }
            const spanEnd = addDaysIso(entry.start.slice(0, 10), 120);
            nextItems.push(...expandOccurrences(id, nextRevision, entry, entry.start.slice(0, 10), spanEnd));
          }
        }
      }

      await set(AGENDA_CACHE_KEY, { ...cached, items: nextItems, undoStack });
      await enqueue({ domain: "calendar", method: m, path, body });
      return { handled: true, data: { id, revision: nextRevision } };
    }

    if (path === "/api/calendar/holidays/settings" && m === "put") {
      const current = get<Record<string, any>>(HOLIDAY_SETTINGS_KEY) || {
        selectedInternationalCategories: [],
        availableInternationalCategories: [],
        reminderChannelAvailable: true,
        reminderChannelHint: "",
      };
      const updated = {
        ...current,
        selectedInternationalCategories: Array.isArray(body?.selectedInternationalCategories)
          ? [...body.selectedInternationalCategories]
          : [],
      };
      await set(HOLIDAY_SETTINGS_KEY, updated);
      await enqueue({ domain: "calendar", method: m, path, body, coalesceKey: "calendar:holiday-settings" });
      return { handled: true, data: updated };
    }
    const holidayReminderMatch = /^\/api\/calendar\/holidays\/([^/]+)\/reminder$/.exec(path);
    if (holidayReminderMatch && m === "put") {
      const holidayCode = decodeURIComponent(holidayReminderMatch[1]);
      const result = {
        holidayCode,
        enabled: !!body?.enabled,
        reminderTime: body?.reminderTime ?? null,
      };
      // Update any cached holiday range entries
      const updates: Array<{ key: string; payload: unknown }> = [];
      for (const [k, entry] of cache.entries()) {
        if (k.startsWith("calendar:holidays:")) {
          const cal = deepCopy(entry.payload) as { events?: Array<Record<string, any>>; years?: unknown[] };
          if (Array.isArray(cal?.events)) {
            cal.events = cal.events.map((ev) =>
              ev.code === holidayCode
                ? { ...ev, reminderEnabled: result.enabled, reminderTime: result.reminderTime }
                : ev,
            );
            updates.push({ key: k, payload: cal });
          }
        }
      }
      await setMany(updates);
      await enqueue({ domain: "calendar", method: m, path, body, coalesceKey: `holiday-rem:${holidayCode}` });
      return { handled: true, data: result };
    }
    if (path === "/api/calendar/important-dates" && m === "post") {
      const cal = get<{ items: Array<Record<string, any>>; events: Array<Record<string, any>>; [k: string]: unknown }>(IMPORTANT_DATES_KEY) || {
        items: [],
        events: [],
        reminderChannelAvailable: true,
        reminderChannelHint: "",
        groupChannelAvailable: false,
        groupChannelHint: "",
      };
      const created = {
        ...clone(body),
        id: `local-${uid()}`,
        solarDateLabel: body?.eventDate || "",
        lunarDateLabel: "",
      };
      cal.items = [...(cal.items || []), created];
      await set(IMPORTANT_DATES_KEY, cal);
      await enqueue({ domain: "calendar", method: m, path, body, localId: created.id });
      return { handled: true, data: created };
    }
    const importantDateMatch = /^\/api\/calendar\/important-dates\/([^/]+)$/.exec(path);
    if (importantDateMatch && (m === "put" || m === "delete")) {
      const id = decodeURIComponent(importantDateMatch[1]);
      const cal = get<{ items: Array<Record<string, any>>; events: Array<Record<string, any>>; [k: string]: unknown }>(IMPORTANT_DATES_KEY) || {
        items: [],
        events: [],
        reminderChannelAvailable: true,
        reminderChannelHint: "",
        groupChannelAvailable: false,
        groupChannelHint: "",
      };
      if (m === "put") {
        let updatedItem: Record<string, any> | undefined;
        cal.items = (cal.items || []).map((item): Record<string, any> => {
          if (item.id !== id) return item;
          const nextItem: Record<string, any> = { ...item, ...clone(body), id };
          updatedItem = nextItem;
          return nextItem;
        });
        if (!updatedItem) {
          const createdItem: Record<string, any> = {
            ...clone(body),
            id,
            solarDateLabel: body?.eventDate || "",
            lunarDateLabel: "",
          };
          updatedItem = createdItem;
          cal.items.push(createdItem);
        }
        await set(IMPORTANT_DATES_KEY, cal);
        await enqueue({ domain: "calendar", method: m, path, body });
        return { handled: true, data: updatedItem };
      }
      cal.items = (cal.items || []).filter((item) => item.id !== id);
      cal.events = (cal.events || []).filter((ev) => ev.importantDateId !== id);
      await set(IMPORTANT_DATES_KEY, cal);
      await enqueue({ domain: "calendar", method: m, path });
      return { handled: true, data: null };
    }

    // ---- 密码本 (/api/vault/*) ----
    if (path === "/api/vault/groups" && m === "post") {
      const groups = get<Array<Record<string, any>>>(VAULT_GROUPS_KEY) || [];
      const created = { id: `local-${uid()}`, group: String(body?.name || "新分组"), items: [] };
      await set(VAULT_GROUPS_KEY, [...groups, created]);
      await enqueue({ domain: "vault", method: m, path, body, localId: created.id });
      return { handled: true, data: created };
    }
    if (path === "/api/vault/groups/order" && m === "put") {
      const groups = get<Array<Record<string, any>>>(VAULT_GROUPS_KEY) || [];
      const ids = Array.isArray(body?.ids) ? (body.ids as string[]) : [];
      const orderMap = new Map(ids.map((id, idx) => [id, idx]));
      const sorted = [...groups].sort(
        (a, b) => (orderMap.get(a.id) ?? 9999) - (orderMap.get(b.id) ?? 9999),
      );
      await set(VAULT_GROUPS_KEY, sorted);
      await enqueue({ domain: "vault", method: m, path, body, coalesceKey: "vault:groups:order" });
      return { handled: true, data: null };
    }
    const vaultGroupMatch = /^\/api\/vault\/groups\/([^/]+)$/.exec(path);
    if (vaultGroupMatch && (m === "patch" || m === "delete")) {
      const id = decodeURIComponent(vaultGroupMatch[1]);
      const groups = get<Array<Record<string, any>>>(VAULT_GROUPS_KEY) || [];
      if (m === "patch") {
        let updated: Record<string, any> = { id, group: String(body?.name || ""), items: [] };
        const next = groups.map((g) => {
          if (g.id !== id) return g;
          updated = { ...g, group: String(body?.name ?? g.group) };
          return updated;
        });
        await set(VAULT_GROUPS_KEY, next);
        await enqueue({ domain: "vault", method: m, path, body });
        return { handled: true, data: updated };
      }
      await set(VAULT_GROUPS_KEY, groups.filter((g) => g.id !== id));
      await enqueue({ domain: "vault", method: m, path });
      return { handled: true, data: null };
    }
    if (path === "/api/vault/items" && m === "post") {
      const groups = get<Array<Record<string, any>>>(VAULT_GROUPS_KEY) || [];
      const secrets = get<Record<string, string | null>>(VAULT_SECRETS_KEY) || {};
      const itemId = `local-${uid()}`;
      const hasSecret = typeof body?.secret === "string" && body.secret.length > 0;
      const item = {
        id: itemId,
        name: String(body?.name || ""),
        icon: String(body?.icon || "ri-key-2-line"),
        user: String(body?.user || ""),
        site: String(body?.site || ""),
        note: String(body?.note || ""),
        updated: nowIso,
        hasSecret,
      };
      const targetGroupId = String(body?.groupId || groups[0]?.id || "");
      const next = groups.map((g) =>
        g.id === targetGroupId ? { ...g, items: [...(g.items || []), item] } : g,
      );
      await set(VAULT_GROUPS_KEY, next);
      if (body?.secret !== undefined) {
        secrets[itemId] = body.secret ?? null;
        await set(VAULT_SECRETS_KEY, secrets);
      }
      await enqueue({ domain: "vault", method: m, path, body, localId: itemId });
      return { handled: true, data: item };
    }
    const vaultRevealMatch = /^\/api\/vault\/items\/([^/]+)\/reveal$/.exec(path);
    if (vaultRevealMatch && m === "post") {
      const itemId = decodeURIComponent(vaultRevealMatch[1]);
      const secrets = get<Record<string, string | null>>(VAULT_SECRETS_KEY) || {};
      if (itemId in secrets) {
        return { handled: true, data: { secret: secrets[itemId] } };
      }
      return { handled: false };
    }
    const vaultItemMatch = /^\/api\/vault\/items\/([^/]+)$/.exec(path);
    if (vaultItemMatch && (m === "patch" || m === "delete")) {
      const itemId = decodeURIComponent(vaultItemMatch[1]);
      const groups = get<Array<Record<string, any>>>(VAULT_GROUPS_KEY) || [];
      const secrets = get<Record<string, string | null>>(VAULT_SECRETS_KEY) || {};
      if (m === "patch") {
        let updatedItem: Record<string, any> | undefined;
        let nextGroups: Array<Record<string, any>> = groups.map((g) => ({
          ...g,
          items: (g.items || []).map((it: Record<string, any>) => {
            if (it.id !== itemId) return it;
            updatedItem = {
              ...it,
              ...(body?.name !== undefined ? { name: body.name } : {}),
              ...(body?.icon !== undefined ? { icon: body.icon } : {}),
              ...(body?.user !== undefined ? { user: body.user } : {}),
              ...(body?.site !== undefined ? { site: body.site } : {}),
              ...(body?.note !== undefined ? { note: body.note } : {}),
              ...(body?.secret !== undefined ? { hasSecret: !!body.secret } : {}),
              updated: nowIso,
            };
            return updatedItem;
          }),
        }));
        if (body?.groupId && updatedItem) {
          const moved = updatedItem;
          nextGroups = nextGroups.map((g) => ({
            ...g,
            items:
              g.id === body.groupId
                ? [...(g.items || []).filter((it: any) => it.id !== itemId), moved]
                : (g.items || []).filter((it: any) => it.id !== itemId),
          }));
        }
        await set(VAULT_GROUPS_KEY, nextGroups);
        if (body?.secret !== undefined) {
          secrets[itemId] = body.secret ?? null;
          await set(VAULT_SECRETS_KEY, secrets);
        }
        await enqueue({ domain: "vault", method: m, path, body });
        return { handled: true, data: updatedItem };
      }
      await set(
        VAULT_GROUPS_KEY,
        groups.map((g) => ({
          ...g,
          items: (g.items || []).filter((it: Record<string, any>) => it.id !== itemId),
        })),
      );
      if (itemId in secrets) {
        delete secrets[itemId];
        await set(VAULT_SECRETS_KEY, secrets);
      }
      await enqueue({ domain: "vault", method: m, path });
      return { handled: true, data: null };
    }

    // ---- 资料库元数据 (/api/files/*, /api/images/*, /api/materials/*) ----
    const fileMatch = /^\/api\/files\/([^/]+)$/.exec(path);
    if (fileMatch && (m === "patch" || m === "delete")) {
      const id = decodeURIComponent(fileMatch[1]);
      const files = get<Array<Record<string, any>>>(FILES_LIST_KEY) || [];
      if (m === "patch") {
        let updated: Record<string, any> | undefined;
        const next = files.map((f) => {
          if (f.id !== id) return f;
          updated = { ...f, displayName: body?.displayName ?? f.displayName };
          return updated;
        });
        await set(FILES_LIST_KEY, next);
        await enqueue({ domain: "files", method: m, path, body });
        return { handled: true, data: updated || { id, displayName: body?.displayName } };
      }
      await set(FILES_LIST_KEY, files.filter((f) => f.id !== id));
      await enqueue({ domain: "files", method: m, path });
      return { handled: true, data: null, evictedMediaPaths: [`/api/files/${id}/download`] };
    }
    const imageMatch = /^\/api\/images\/([^/]+)$/.exec(path);
    if (imageMatch && m === "delete") {
      const id = decodeURIComponent(imageMatch[1]);
      const images = get<Array<Record<string, any>>>(IMAGES_LIST_KEY) || [];
      await set(IMAGES_LIST_KEY, images.filter((img) => img.id !== id));
      await enqueue({ domain: "files", method: m, path });
      return {
        handled: true,
        data: null,
        evictedMediaPaths: [`/api/images/${id}/raw`, `/api/images/${id}/preview`],
      };
    }
    const trashMatMatch = /^\/api\/materials\/files\/([^/]+)\/trash$/.exec(path);
    if (trashMatMatch && m === "put") {
      const id = decodeURIComponent(trashMatMatch[1]);
      const trash = params.get("trash") === "true";
      const list = get<Array<Record<string, any>>>(MATERIALS_FILES_KEY) || [];
      await set(
        MATERIALS_FILES_KEY,
        list.map((f) => (f.id === id ? { ...f, trashed: trash, updatedAt: nowIso } : f)),
      );
      await enqueue({ domain: "materials", method: m, path, query: queryString, body });
      return { handled: true, data: null };
    }
    const matChatMatch = /^\/api\/materials\/chat\/([^/]+)\/(\d+)\/(\d+)$/.exec(path);
    if (matChatMatch && (m === "put" || m === "delete")) {
      const [, room, seqStr, idxStr] = matChatMatch;
      const seq = Number(seqStr), idx = Number(idxStr);
      const list = get<Array<Record<string, any>>>(MATERIALS_CHAT_KEY) || [];
      if (m === "delete") {
        await set(
          MATERIALS_CHAT_KEY,
          list.filter((c) => !(c.room === room && c.seq === seq && c.idx === idx)),
        );
      } else if (!list.some((c) => c.room === room && c.seq === seq && c.idx === idx)) {
        await set(MATERIALS_CHAT_KEY, [
          { room, seq, idx, name: `附件-${seq}`, contentType: "application/octet-stream", author: "", title: "", createdAt: nowIso },
          ...list,
        ]);
      }
      await enqueue({
        domain: "materials",
        method: m,
        path,
        coalesceKey: `mat-chat:${room}:${seq}:${idx}`,
      });
      return { handled: true, data: null };
    }
    if (path === "/api/materials/recent" && (m === "put" || m === "delete")) {
      const current = get<string[]>(MATERIALS_RECENT_KEY) || [];
      if (m === "delete") {
        await set(MATERIALS_RECENT_KEY, []);
        await enqueue({ domain: "materials", method: m, path, coalesceKey: "materials:recent" });
        return { handled: true, data: null };
      }
      const key = String(body?.key || "");
      const next = key ? [key, ...current.filter((k) => k !== key)].slice(0, 50) : current;
      await set(MATERIALS_RECENT_KEY, next);
      await enqueue({ domain: "materials", method: m, path, body, coalesceKey: "materials:recent" });
      return { handled: true, data: next };
    }

    return { handled: false };
  }

  return {
    hydrate,
    reset,
    has,
    get,
    getUpdatedAt,
    set,
    setMany,
    setManyIfChanged,
    remove,
    enqueue,
    removeOutbox,
    retryOutbox,
    discardOutbox,
    replay,
    rememberAlias,
    resolveAlias,
    aliasesFor,
    readRoute,
    writeRoute,
    syncCacheFromResponse,
    getOutbox: () => deepCopy(outbox),
    outboxCount: () => outbox.length,
    onChange(fn: () => void) {
      listeners.push(fn);
      return () => {
        listeners = listeners.filter((l) => l !== fn);
      };
    },
    formatByteSize,
  };
}

export type LocalStore = ReturnType<typeof createLocalStore>;
