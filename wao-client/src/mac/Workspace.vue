<script setup lang="ts">
import { ref, computed, defineAsyncComponent, onMounted, watch } from "vue";
import { createUpdater } from "../updater";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import brand from "../../../wao-web/public/brand/wao-soft-loop-v4.svg?url";
import WaoButton from "../../../wao-web/src/components/ui/WaoButton.vue";
import {
  acknowledge,
  create,
  seconds,
  clone,
  labels,
  lease,
  outgoing,
  reconcile,
  type Row,
  type Kind,
  type Page,
  type Receipt,
  type Item,
} from "./sync";
const Editor = defineAsyncComponent(
  () => import("../../../wao-web/src/components/mac/MacEditor.vue"),
);
const Canvas = defineAsyncComponent(
  () => import("../../../wao-web/src/components/mac/MacDrawing.vue"),
);
type Session = {
  profile: string;
  name?: string;
  online: boolean;
  folder?: string;
  lastBackup?: string;
  lastServer?: string;
  serverEnabled?: string;
};
const updater = createUpdater(import.meta.env.PROD);
updater.state.message = "检查经过签名验证的 Mac 客户端更新";
const session = ref<Session>(),
  email = ref(""),
  password = ref(""),
  error = ref(""),
  message = ref(""),
  query = ref(""),
  search = ref<HTMLInputElement>();
const busy = ref(false),
  syncing = ref(false),
  settings = ref(false),
  section = ref<Kind>("note"),
  active = ref(""),
  rows = ref<Row[]>([]),
  matches = ref<string[]>([]);
const last = ref(localStorage.getItem("mac-profile") || "");
const icons = {
  note: "quill-pen",
  kb: "book-2",
  doc: "article",
  task: "checkbox-circle",
  project: "folder-3",
  drawing: "pencil-ruler-2",
  ai: "sparkling",
};
const current = computed(() => rows.value.find((r) => r.key === active.value));
const pending = computed(() =>
  rows.value.filter((r) => r.dirty && r.value.kind !== "ai"),
);
const visible = computed(() =>
  rows.value.filter(
    (r) =>
      (!r.deleted || r.blocked) &&
      (query.value
        ? matches.value.includes(r.key)
        : r.value.kind === section.value),
  ),
);
const parentName = (r: Row) =>
  rows.value.find((p) => p.value.id === r.value.parent)?.value.title;
const call = <T = void,>(action: string, args: unknown = {}) =>
  invoke<T>("workspace", {
    action,
    profile: session.value?.profile || "",
    args,
  });
const recovery = ref(""),
  restoreKey = ref(""),
  preview = ref<Row[]>([]),
  backups = ref<Backup[]>([]);
const backupStatus = ref(""),
  shortcut = ref(
    localStorage.getItem("mac-quick") || "CommandOrControl+Shift+J",
  );
const saving = ref(0),
  failure = ref(""),
  unsaved = new Map<string, Row>();
let writes = Promise.resolve(),
  generation = 0;
function fail(e: unknown) {
  error.value = String(e);
}
function store(batch: Row[]) {
  if (!batch.length) return writes;
  const snapshots = clone(batch);
  const byKey = new Map(batch.map((r) => [r.key, r]));
  rows.value = [
    ...batch.filter((r) => !r.purge && r.deadline >= 0),
    ...rows.value.filter((r) => !byKey.has(r.key)),
  ];
  saving.value++;
  writes = writes.then(async () => {
    try {
      await call("commit", { rows: snapshots });
      for (const row of snapshots) unsaved.delete(row.key);
      if (!unsaved.size) failure.value = "";
    } catch (e) {
      for (const row of snapshots) unsaved.set(row.key, row);
      failure.value = "保存失败，输入仍在窗口中 · " + String(e);
    } finally {
      saving.value--;
    }
  });
  return writes;
}
function choose(key: string) {
  active.value = key;
  settings.value = false;
  if (session.value) localStorage.setItem("last-" + session.value.profile, key);
}
function tab(kind: Kind) {
  query.value = "";
  section.value = kind;
  choose(visible.value[0]?.key || "");
}
function add(kind: Kind, parent?: Row) {
  if (!session.value || busy.value) return;
  if (kind === "doc" && !parent) {
    parent = rows.value.find((r) => r.value.kind === "kb");
    if (!parent) {
      tab("kb");
      error.value = "请先新建一个知识库，再添加文档";
      return;
    }
  }
  const r = create(kind, parent);
  store([r]);
  tab(kind);
  choose(r.key);
}
function edit(r: Row, patch: Partial<Item>) {
  if (r.deadline && r.deadline <= seconds()) return;
  store([
    {
      ...r,
      dirty: true,
      blocked: r.conflict !== undefined ? r.blocked : undefined,
      value: { ...r.value, ...patch },
    },
  ]);
}
function remove(r: Row) {
  if (
    !window.confirm(
      r.base
        ? "将此内容移到回收站？"
        : "移除本机草稿？尚未上传的内容只能从已有备份找回。",
    )
  )
    return;
  store([{ ...r, deleted: true, dirty: true, purge: !r.base && !r.flight }]);
  tab(r.value.kind);
}
function resolveConflict(r: Row, remote: boolean) {
  if (
    !window.confirm(
      remote
        ? "使用远端版本并放弃本地修改？"
        : "保留本机内容为新副本，并恢复远端版本？",
    )
  )
    return;
  const changes: Row[] = [];
  if (!remote) {
    const copy = create(r.value.kind);
    copy.value = {
      ...r.value,
      id: copy.value.id,
      version: undefined,
      title: r.value.title.slice(0, 120) + " · 副本",
    };
    copy.files = r.files;
    copy.deadline = r.deadline;
    changes.push(copy);
  }
  if (r.conflict)
    changes.push({
      key: r.key,
      value: r.conflict,
      base: r.conflict,
      files: r.files,
      deadline: lease(r.conflict),
    });
  else changes.push({ ...r, purge: true });
  store(changes);
  tab(r.value.kind);
}
async function open(args: object) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const s = await call<Session>("open", args);
    password.value = "";
    session.value = s;
    pins.value = JSON.parse(localStorage.getItem("pin-" + s.profile) || "[]");
    generation++;
    if (s.profile !== "local") {
      last.value = s.profile;
      localStorage.setItem("mac-profile", s.profile);
    }
    rows.value = await call<Row[]>("list");
    error.value = "";
    const selected = rows.value.find(
      (r) => r.key === localStorage.getItem("last-" + s.profile) && !r.deleted,
    );
    tab(selected?.value.kind || "note");
    if (selected) choose(selected.key);
    if (s.online) void sync();
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
  void probeCloud().catch(fail);
  void automaticBackup();
}
async function lock() {
  if (busy.value) return;
  await writes;
  if (failure.value || saving.value || busy.value) return;
  generation++;
  await call("lock");
  session.value = undefined;
  rows.value = [];
  active.value = "";
  message.value = "";
  query.value = "";
  matches.value = [];
  settings.value = false;
  recovery.value = "";
  restoreKey.value = "";
  preview.value = [];
  backups.value = [];
  backupStatus.value = "";
  partner.value = "";
  cloudStatus.value = 0;
  error.value = "";
  syncing.value = false;
}
async function sync() {
  if (!session.value?.online || syncing.value || failure.value) return;
  syncing.value = true;
  const run = generation;
  const check = () => {
    if (run !== generation || failure.value) throw Error("同步暂停");
  };
  try {
    await writes;
    check();
    const status = await call<{ protocol: number; partner?: string }>(
      "sync/status",
    );
    check();
    partner.value = status.partner || "";
    if (status.protocol !== 1) throw Error("需要匹配版本的 WAO 服务");
    for (const kind of [
      "kb",
      "project",
      "note",
      "doc",
      "task",
      "drawing",
    ] as Kind[]) {
      message.value = "同步" + labels[kind];
      for (const key of pending.value
        .filter((r) => r.value.kind === kind)
        .map((r) => r.key)) {
        check();
        let r = rows.value.find((r) => r.key === key);
        if (
          !r ||
          r.blocked ||
          (r.deadline && r.deadline <= seconds()) ||
          r.value.parent?.startsWith("local-") ||
          r.value.folder?.startsWith("local-") ||
          !r.value.title.trim()
        )
          continue;
        if (!r.flight && !r.deleted && (kind === "note" || kind === "doc")) {
          for (const file of r.files.filter((f) => !f.path)) {
            const path = await call<string>("send_asset", {
              key,
              hash: file.hash,
            });
            check();
            const item = rows.value.find((x) => x.key === key);
            if (!item || item.deleted) break;
            const name = file.name.replace(/[\[\]<>]/g, "_");
            const body =
              (item.value.body || "") + "\n\n[" + name + "](" + path + ")";
            const rich = clone(item.value.rich || null);
            if (rich) {
              const doc = rich.document as { content?: object[] } | null;
              if (doc)
                doc.content = [
                  ...(doc.content || []),
                  {
                    type: "paragraph",
                    content: [
                      {
                        type: "text",
                        text: name,
                        marks: [{ type: "link", attrs: { href: path } }],
                      },
                    ],
                  },
                ];
              rich.markdown = body;
            }
            await store([
              {
                ...item,
                value: { ...item.value, body, rich },
                files: item.files.map((f) =>
                  f.hash === file.hash ? { ...f, path } : f,
                ),
              },
            ]);
            check();
          }
          r = rows.value.find((x) => x.key === key);
          if (!r) continue;
        }
        if (r.deadline && r.deadline <= seconds()) continue;
        const flight = outgoing(r);
        await store([{ ...r, flight }]);
        check();
        const [result] = await call<Receipt[]>("sync/push", {
          changes: [flight],
        });
        check();
        const live = rows.value.find((r) => r.key === key);
        if (!live) continue;
        if (result.error) {
          const blocked =
            result.error === "conflict"
              ? "版本冲突"
              : result.error === "missing"
                ? "资源不可用"
                : "请检查内容后重试";
          await store([{ ...live, blocked, flight: undefined }]);
        } else await store(acknowledge(rows.value, live, result));
      }
      const seen: Record<string, string> = {};
      for (;;) {
        check();
        const existing = rows.value.filter(
          (r) => r.value.kind === kind && r.base,
        );
        const known = Object.fromEntries(
          existing.map((r) => [
            r.value.id,
            r.refresh ? "" : (r.conflict?.version ?? r.base?.version ?? ""),
          ]),
        );
        const page = await call<Page>(
          existing.length ? "sync/pull" : "sync/bootstrap",
          { kind, known: { ...known, ...seen } },
        );
        check();
        const changes = reconcile(rows.value, kind, page);
        for (const item of page.items) seen[item.id] = item.version!;
        if (!page.more) {
          const changed = new Set(changes.map((r) => r.key));
          for (const r of rows.value)
            if (
              r.value.kind === kind &&
              r.deadline > 0 &&
              r.base &&
              Object.hasOwn(known, r.value.id) &&
              !changed.has(r.key) &&
              !r.blocked &&
              r.deadline < seconds() + 6 * 86400
            )
              changes.push({ ...r, deadline: seconds() + 604800 });
        }
        await store(changes);
        check();
        for (const change of changes) {
          if (change.purge || change.deadline < 0 || change.dirty) continue;
          for (const path of references(change)) {
            if (
              path.startsWith("/api/images/") ||
              pins.value.includes(change.value.parent || "")
            )
              await fetchFile(change, path, run);
            check();
          }
        }
        message.value =
          labels[kind] + " · " + Object.keys(seen).length + " / " + page.total;
        if (!page.more) break;
      }
    }
    message.value = "上次同步 " + new Date().toLocaleTimeString();
  } catch (e) {
    if (run === generation) message.value = "同步异常 · " + String(e);
  } finally {
    if (run === generation) syncing.value = false;
  }
}
async function attach(files: FileList | null) {
  const row = current.value,
    run = generation;
  if (!row || !files || settings.value || row.value.kind === "kb") return;
  for (const file of Array.from(files)) {
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.readAsDataURL(file);
      });
      if (run !== generation) return;
      const hash = await call<string>("attach", { data });
      const r = rows.value.find((r) => r.key === row.key);
      if (r && run === generation && !r.files.some((f) => f.hash === hash))
        await store([
          {
            ...r,
            dirty: r.dirty || ["doc", "note"].includes(r.value.kind),
            files: [...r.files, { name: file.name, hash }],
          },
        ]);
    } catch (e) {
      fail(e);
    }
  }
}
function references(row: Row) {
  const links =
    JSON.stringify(row.value).match(
      /\/api\/(?:images\/[a-zA-Z0-9_-]+\/raw|files\/[a-zA-Z0-9_-]+\/download)/g,
    ) || [];
  return [...new Set(links)].filter(
    (path) => !row.files.some((f) => f.path === path),
  );
}
const pins = ref<string[]>([]),
  startup = ref(false),
  images = ref<Record<string, string>>({});
async function fetchFile(row: Row, path: string, run = generation) {
  try {
    const hash = await call<string>("fetch_asset", { key: row.key, path });
    if (run !== generation) return;
    const live = rows.value.find((r) => r.key === row.key);
    if (live && references(live).includes(path))
      await store([
        {
          ...live,
          files: [...live.files, { name: path.split("/")[3], hash, path }],
        },
      ]);
  } catch (e) {
    if (run === generation) fail("附件下载失败，可点击重试 · " + String(e));
  }
}
async function pin(row: Row) {
  const id = row.value.id;
  pins.value = pins.value.includes(id)
    ? pins.value.filter((x) => x !== id)
    : [...pins.value, id];
  localStorage.setItem(
    "pin-" + session.value?.profile,
    JSON.stringify(pins.value),
  );
  if (pins.value.includes(id)) {
    const run = generation;
    for (const child of rows.value.filter((r) => r.value.parent === id))
      for (const path of references(child)) {
        if (run !== generation) return;
        await fetchFile(child, path, run);
      }
  }
}
watch(
  () => [active.value, current.value?.files.map((f) => f.hash).join(",")],
  async () => {
    const row = current.value,
      run = generation;
    images.value = {};
    if (!row) return;
    for (const f of row.files) {
      if (
        !f.path?.includes("/images/") &&
        !/\.(png|jpe?g|webp|gif)$/i.test(f.name)
      )
        continue;
      try {
        const data = await call<string>("asset", {
          key: row.key,
          hash: f.hash,
        });
        if (run === generation && active.value === row.key)
          images.value[f.hash] = "data:image/png;base64," + data;
      } catch (e) {
        if (run === generation) fail(e);
      }
    }
  },
);
async function exportFile(row: Row, file: Row["files"][number]) {
  try {
    const data = await call<string>("asset", { key: row.key, hash: file.hash });
    await call("export", { name: file.name, data });
  } catch (e) {
    fail(e);
  }
}
async function exportRow(r: Row) {
  const reader = new FileReader();
  reader.onload = () =>
    void call("export", {
      name:
        r.value.title + (r.value.kind === "drawing" ? ".excalidraw" : ".md"),
      data: String(reader.result).split(",")[1],
    }).catch(fail);
  reader.readAsDataURL(new Blob([r.value.body || ""]));
}
type Backup = {
  created: string;
  digest: string;
  size: number;
  chunked: boolean | number;
};
const partner = ref(""),
  cloudStatus = ref(0);
function share(row: Row) {
  const revoke = row.value.status?.startsWith("双人:");
  if (
    !partner.value ||
    !window.confirm(
      revoke
        ? "停止共享整个知识库？对方下次同步时生效，已离线的设备最多还能访问 7 天。"
        : `允许成员 ${partner.value} 查看和编辑整个知识库及其中的文档？`,
    )
  )
    return;
  edit(row, { status: revoke ? "仅自己" : "双人:" + partner.value });
  void sync();
}
async function probeCloud() {
  const run = generation;
  if (!session.value?.lastBackup) return;
  const result = await call<number>("cloud_status");
  if (run === generation) cloudStatus.value = result;
}
async function backup(manual = true) {
  const s = session.value;
  if (!s || busy.value || failure.value) return;
  const cloud =
    !!s.folder && (manual || seconds() - Number(s.lastBackup || 0) >= 86400);
  const server =
    s.online &&
    (manual ||
      (s.serverEnabled === "1" &&
        seconds() - Number(s.lastServer || 0) >= 86400));
  if (!cloud && !server) {
    if (manual) backupStatus.value = "请先选择云盘文件夹或联网登录";
    return;
  }
  busy.value = true;
  try {
    await writes;
    if (failure.value) return;
    backupStatus.value = "正在创建加密备份";
    if (cloud) cloudStatus.value = 0;
    backupStatus.value = await call<string>("backup", { cloud, server });
    session.value = await call<Session>("info");
    await probeCloud();
  } catch (e) {
    backupStatus.value = String(e);
  } finally {
    busy.value = false;
  }
}
async function automaticBackup() {
  await backup(false);
}
async function restore(backup?: Backup) {
  busy.value = true;
  try {
    preview.value = [];
    preview.value = await call<Row[]>("preview", {
      password: restoreKey.value,
      ...backup,
    });
    restoreKey.value = "";
    backupStatus.value =
      "已读取 " + preview.value.length + " 条个人内容，共享资料需联网复核";
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
async function recover(row: Row) {
  const run = generation;
  try {
    const copy = create(row.value.kind);
    copy.value = {
      ...row.value,
      id: copy.value.id,
      version: undefined,
      title: row.value.title.slice(0, 120) + " · 恢复",
    };
    copy.files = await call<Row["files"]>("recover", { key: row.key });
    if (run !== generation) return;
    await store([copy]);
    tab(copy.value.kind);
  } catch (e) {
    fail(e);
  }
}
async function quick(kind: string) {
  const w = getCurrentWindow();
  await w.show();
  await w.setFocus();
  if (kind === "note" || kind === "task") add(kind);
}
async function shortcuts() {
  try {
    await unregisterAll();
    await register(shortcut.value, (e) => {
      if (e.state === "Pressed") void quick("note");
    });
    await register("CommandOrControl+Shift+U", (e) => {
      if (e.state === "Pressed") void quick("task");
    });
    localStorage.setItem("mac-quick", shortcut.value);
  } catch {
    fail("快捷键注册失败，请修改组合键");
  }
}
watch(query, async (q) => {
  if (!q) return;
  const run = generation;
  try {
    const found = await call<Row[]>("list", { query: q });
    if (query.value === q && run === generation)
      matches.value = found.map((r) => r.key);
  } catch (e) {
    fail(e);
  }
});
const today = ref(new Date().toLocaleDateString("sv-SE"));
const todayTasks = computed(
  () =>
    rows.value.filter(
      (r) =>
        r.value.kind === "task" &&
        !r.deleted &&
        r.value.status !== "已完成" &&
        r.value.due === today.value,
    ).length,
);
watch(
  () => [
    pending.value.length,
    rows.value.filter((r) => r.blocked).length,
    session.value?.profile,
    todayTasks.value,
  ],
  ([count, blocked, profile, due], old) => {
    if (isTauri())
      void call("tray", {
        title: profile
          ? [
              due ? "今日 " + due : "",
              session.value?.online && count ? "↑ " + count : "",
            ]
              .filter(Boolean)
              .join(" ")
          : "",
        alert: !!blocked && Number(blocked) > Number(old?.[1] || 0),
      }).catch(fail);
  },
);
onMounted(() => {
  if (!isTauri()) return;
  void listen<string>("quick", (e) => void quick(e.payload));
  void call<boolean>("startup")
    .then((v) => (startup.value = v))
    .catch(fail);
  void shortcuts();
  window.addEventListener("keydown", (e) => {
    if (e.metaKey && e.key === "k") {
      e.preventDefault();
      search.value?.focus();
    }
    if (e.metaKey && e.key === "n") {
      e.preventDefault();
      add(section.value);
    }
  });
  window.addEventListener("online", () => void sync());
  window.addEventListener("focus", () => void sync());
  window.addEventListener("paste", (e) => {
    if (e.clipboardData?.files.length) void attach(e.clipboardData.files);
  });
  setInterval(() => {
    today.value = new Date().toLocaleDateString("sv-SE");
    void sync();
  }, 30000);
  setInterval(() => void automaticBackup(), 300000);
  setInterval(() => {
    if (settings.value) void probeCloud().catch(fail);
  }, 15000);
  setInterval(() => {
    if (rows.value.some((r) => r.deadline && r.deadline <= seconds()))
      rows.value = rows.value.filter(
        (r) => !r.deadline || r.deadline > seconds(),
      );
  }, 1000);
});
</script>
<template>
  <div v-if="!session" class="welcome">
    <form @submit.prevent="open({ email, password })">
      <img class="mark" :src="brand" alt="" />
      <h1>WAO</h1>
      <p>你的本地工作区</p>
      <input
        v-model="email"
        type="email"
        placeholder="WAO 邮箱"
        required
        autocomplete="username"
      />
      <input
        v-model="password"
        type="password"
        placeholder="密码"
        required
        autocomplete="current-password"
      />
      <WaoButton type="submit" variant="primary" :disabled="busy"
        >登录并同步</WaoButton
      >
      <WaoButton v-if="last" :disabled="busy" @click="open({ profile: last })"
        >离线解锁上次的工作区</WaoButton
      >
      <WaoButton
        variant="ghost"
        :disabled="busy"
        @click="open({ profile: 'local' })"
        >打开独立本地空间</WaoButton
      >
      <small>独立空间仅保存在本机，不会自动并入线上账号。</small>
      <p v-if="error" class="warning">{{ error }}</p>
    </form>
  </div>
  <div v-else class="workspace">
    <nav>
      <h2><img class="mark" :src="brand" alt="" /> WAO</h2>
      <input
        v-model="query"
        ref="search"
        placeholder="搜索本机　⌘ K"
        @input="settings = false"
      />
      <button
        v-for="(name, k) in labels"
        :key="k"
        :class="{ selected: !settings && !query && section === k }"
        @click="tab(k)"
      >
        <i :class="'ri-' + icons[k] + '-line'" />{{ name }}
      </button>
      <button @click="call('web').catch(fail)">
        <i class="ri-global-line" />网页版 · 需联网
      </button>
      <div class="bottom">
        <small>{{ session.name || "独立本地空间" }}</small>
        <button v-if="session.online" @click="sync" :disabled="syncing">
          <i class="ri-refresh-line" />{{ message || "立即同步" }}
        </button>
        <small v-else>{{
          session.profile === "local" ? "仅本机使用" : "离线解锁 · 登录后可同步"
        }}</small>
        <small v-if="pending.length && session.profile !== 'local'"
          >{{ pending.length }} 项待处理</small
        >
        <button @click="settings = true">
          <i class="ri-settings-3-line" />设置与备份
        </button>
        <button :disabled="busy || !!failure" @click="lock">
          <i class="ri-lock-line" />锁定 / 切换账号
        </button>
      </div>
    </nav>
    <main v-if="settings" class="settings">
      <h1>设置与备份</h1>
      <label
        ><input
          type="checkbox"
          :checked="startup"
          @change="
            call<boolean>('startup', { enabled: !startup })
              .then((v) => (startup = v))
              .catch(fail)
          "
        />
        登录系统时启动 WAO</label
      >
      <h3>快捷键</h3>
      快速小记 <input v-model="shortcut" /><WaoButton @click="shortcuts"
        >应用</WaoButton
      >
      <p>快速任务　⌘ ⇧ U</p>
      <h3>版本更新</h3>
      <p>{{ updater.state.message }}</p>
      <WaoButton
        v-if="updater.state.phase === 'available'"
        @click="updater.download"
        >下载并验签</WaoButton
      >
      <WaoButton
        v-else-if="updater.state.phase === 'ready'"
        :disabled="!!saving || !!failure || syncing || busy"
        @click="updater.install"
        >安装并重启</WaoButton
      >
      <WaoButton v-else @click="updater.find">检查更新</WaoButton>
      <h3>加密备份</h3>
      <p>
        请先将恢复密钥单独离线保管。选好文件夹后每日备份。联网点击「立即备份」同时开启每日服务器备份，两个目标独立重试。
      </p>
      <WaoButton
        @click="
          call<string>('recovery')
            .then((v) => (recovery = v))
            .catch(fail)
        "
        >查看恢复密钥</WaoButton
      >
      <WaoButton
        @click="
          call<Session>('folder')
            .then((v) => (session = v))
            .catch(fail)
        "
        >选择云盘文件夹</WaoButton
      >
      <WaoButton :disabled="busy" @click="backup()">立即备份</WaoButton>
      <p v-if="recovery">
        <code>{{ recovery }}</code> <button @click="recovery = ''">隐藏</button>
      </p>
      <p>{{ session.folder || "未设置文件夹" }}　{{ backupStatus }}</p>
      <p v-if="session.lastBackup">
        文件夹 ·
        {{ new Date(Number(session.lastBackup) * 1000).toLocaleString() }} ·
        {{
          cloudStatus === 1
            ? "iCloud 已上传"
            : cloudStatus === -1
              ? "iCloud 上传失败"
              : "云端上传待核实"
        }}
      </p>
      <p v-if="session.lastServer">
        服务器已校验 ·
        {{ new Date(Number(session.lastServer) * 1000).toLocaleString() }}
      </p>
      <h3>从备份恢复</h3>
      <p>
        先预览，再按条恢复为新副本。恢复个人正文与本机附件，不会覆盖现有内容。
      </p>
      <input
        v-model="restoreKey"
        placeholder="输入独立恢复密钥"
        type="password"
      />
      <WaoButton :disabled="busy" @click="restore()">选择本机备份</WaoButton>
      <WaoButton
        v-if="session.online"
        @click="
          call<typeof backups>('backups')
            .then((v) => (backups = v))
            .catch(fail)
        "
        >服务器备份</WaoButton
      >
      <div v-for="b in backups" :key="b.digest">
        <button @click="restore(b)">{{ b.created }} · 预览</button>
      </div>
      <details v-for="r in preview" :key="r.key">
        <summary>{{ labels[r.value.kind] }} · {{ r.value.title }}</summary>
        <pre>{{ r.value.body }}</pre>
        <WaoButton @click="recover(r)">恢复为副本</WaoButton>
      </details>
    </main>
    <template v-else>
      <aside>
        <header>
          <strong
            >{{ query ? "搜索结果" : labels[section] }} ·
            {{ visible.length }}</strong
          ><button title="新建 ⌘ N" @click="add(section)">
            <i class="ri-add-line" />
          </button>
        </header>
        <button
          v-for="r in visible"
          :key="r.key"
          :class="{ selected: r.key === active }"
          @click="choose(r.key)"
        >
          <b
            >{{ r.blocked ? "⚠ " : ""
            }}{{ r.value.status === "已完成" ? "✓ " : ""
            }}{{ r.value.title || "未命名" }}</b
          >
          <small
            >{{ parentName(r) || labels[r.value.kind] }}　{{
              r.value.kind === "drawing" ? "" : r.value.body?.slice(0, 42)
            }}</small
          >
        </button>
        <p v-if="!visible.length">
          {{ query ? "没有匹配的本机内容" : "暂无内容" }}
        </p>
      </aside>
      <main
        v-if="current"
        @dragover.prevent
        @drop.prevent="attach($event.dataTransfer?.files || null)"
      >
        <header>
          <small
            >{{ labels[current.value.kind] }}　{{ parentName(current) }}</small
          >
          <small :class="{ warning: current.blocked || failure }">{{
            failure
              ? "保存失败"
              : saving
                ? "保存中…"
                : current.blocked ||
                  (!current.dirty
                    ? "已同步"
                    : session.profile === "local" || current.value.kind === "ai"
                      ? "已保存到本机"
                      : "已保存到本机，等待同步")
          }}</small>
          <button
            v-if="current.value.kind !== 'drawing'"
            @click="call('reader', { key: current.key }).catch(fail)"
          >
            新窗口阅读
          </button>
          <button @click="exportRow(current)">导出</button>
          <button
            v-if="
              ['note', 'doc'].includes(current.value.kind) && !current.blocked
            "
            @click="remove(current)"
          >
            删除
          </button>
        </header>
        <article :class="{ wide: current.value.kind === 'drawing' }">
          <details v-if="current.conflict !== undefined" open>
            <summary>请处理冲突</summary>
            <pre>{{
              current.conflict
                ? current.conflict.title + "\n" + current.conflict.body
                : "远端已删除或失去访问权限"
            }}</pre>
            <WaoButton @click="resolveConflict(current, false)"
              >另存本机副本</WaoButton
            >
            <WaoButton @click="resolveConflict(current, true)"
              >采用远端</WaoButton
            >
          </details>
          <input
            class="title"
            maxlength="128"
            :value="current.value.title"
            :readonly="current.value.kind === 'kb' && !!current.base"
            @input="
              edit(current, {
                title: ($event.target as HTMLInputElement).value,
              })
            "
          />
          <WaoButton
            v-if="current.value.kind === 'kb'"
            @click="add('doc', current)"
            >添加文档</WaoButton
          >
          <WaoButton
            v-if="
              current.value.kind === 'kb' &&
              current.base &&
              !current.value.shared &&
              partner &&
              ['仅自己', '双人:' + partner].includes(current.value.status || '')
            "
            :disabled="syncing || current.dirty"
            @click="share(current)"
            >{{
              current.value.status === "仅自己"
                ? "与 " + partner + " 共享"
                : "停止双人共享"
            }}</WaoButton
          >
          <WaoButton
            v-if="current.value.kind === 'project'"
            @click="add('task', current)"
            >添加任务</WaoButton
          >
          <button
            v-for="child in rows.filter(
              (r) =>
                (r.value.parent === current?.value.id ||
                  r.value.folder === current?.value.id) &&
                !r.deleted,
            )"
            :key="child.key"
            class="child"
            @click="choose(child.key)"
          >
            ↳ {{ child.value.title }}
          </button>
          <WaoButton
            v-if="current.value.kind === 'task'"
            @click="add('task', current)"
            >添加子任务</WaoButton
          >
          <WaoButton
            v-if="current.value.kind === 'task'"
            @click="
              edit(current, {
                status: current.value.status === '已完成' ? '待办' : '已完成',
              })
            "
            >{{
              current.value.status === "已完成"
                ? "✓ 已完成 · 重新打开"
                : "标记完成"
            }}</WaoButton
          >
          <label v-if="current.value.kind === 'task'"
            >截止日期
            <input
              type="date"
              :value="current.value.due || ''"
              @change="
                edit(current, {
                  due: ($event.target as HTMLInputElement).value,
                })
              "
          /></label>
          <Canvas
            v-if="current.value.kind === 'drawing'"
            :key="current.key + current.value.version"
            :body="current.value.body || '{}'"
            @edit="(body) => current && edit(current, { body })"
          />
          <Editor
            v-else-if="['doc', 'note'].includes(current.value.kind)"
            :key="current.key + current.value.version"
            :document="current.value.rich?.document"
            :body="current.value.body || ''"
            @edit="
              (document, markdown) =>
                current &&
                edit(current, {
                  body: markdown,
                  rich: { version: 1, document, markdown },
                })
            "
          />
          <textarea
            v-else
            :value="current.value.body || ''"
            :readonly="current.value.kind === 'kb' && !!current.base"
            placeholder="写点什么…"
            @input="
              edit(current, {
                body: ($event.target as HTMLTextAreaElement).value,
              })
            "
          />
          <footer>
            <WaoButton
              v-if="
                ['project', 'kb'].includes(current.value.kind) && current.base
              "
              @click="pin(current)"
              >{{
                pins.includes(current.value.id)
                  ? "取消自动下载"
                  : "整组附件离线可用"
              }}</WaoButton
            >
            <div v-for="path in references(current)" :key="path">
              <button @click="fetchFile(current, path)">
                下载附件 · {{ path.split("/")[3] }}
              </button>
            </div>
            <img
              v-for="(url, hash) in images"
              :key="hash"
              :src="url"
              alt="本机图片"
              style="max-width: 100%; display: block"
            />
            <label v-if="current.value.kind !== 'kb'"
              >＋
              {{
                session.profile !== "local" &&
                ["note", "doc"].includes(current.value.kind)
                  ? "附件（联网后上传）"
                  : "本机附件"
              }}<input
                type="file"
                hidden
                multiple
                @change="attach(($event.target as HTMLInputElement).files)"
            /></label>
            <button
              v-for="f in current.files"
              :key="f.hash"
              @click="exportFile(current, f)"
            >
              {{ f.name }}
            </button>
          </footer>
        </article>
      </main>
      <main v-else class="empty">
        <h2>{{ query ? "选择搜索结果" : labels[section] }}</h2>
        <WaoButton v-if="!query" variant="primary" @click="add(section)"
          >新建{{ labels[section] }}　⌘ N</WaoButton
        >
      </main>
    </template>
    <div class="alert" v-if="failure || error">
      {{ failure || error }}
      <button v-if="failure" @click="store([...unsaved.values()])">重试</button
      ><button v-else @click="error = ''">关闭</button>
    </div>
  </div>
</template>
