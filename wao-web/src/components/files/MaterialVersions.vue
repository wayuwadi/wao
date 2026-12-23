<script setup lang="ts">
import { ref, onBeforeUnmount, onMounted } from 'vue'
import {
  fetchPrivateFiles,
  fetchShares,
  restoreVersion,
  uploadPrivate,
  trashPrivate,
  privateChanged,
  readMaterial,
  versionUrl,
  saveMaterial,
  type PrivateFile,
  type ManagedShare,
} from '@/api/materials'
import { formatResourceBytes } from '@/utils/resourceLibrary'
import { absoluteUrl } from '@/utils/share'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { toast } from '@/composables/toast'
const props = defineProps<{ file: PrivateFile; trash: boolean; references: string[] }>()
const emit = defineEmits<{ close: [] }>()
const current = props.file
const history = ref<PrivateFile[]>([]),
  shares = ref<ManagedShare[]>([])
const controller = new AbortController()
const selected = ref<PrivateFile>(),
  replacement = ref<File>()
const error = ref(''),
  busy = ref(false),
  ready = ref(false)
async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败，请刷新核对后重试'
  } finally {
    busy.value = false
  }
}
function load() {
  void run(async () => {
    const [versions, links] = await Promise.all([
      fetchPrivateFiles(controller.signal, current.id),
      fetchShares(current.id, controller.signal),
    ])
    if (versions[0]?.revision !== current.revision)
      throw new Error('资料已变化，请关闭并刷新后重试')
    history.value = versions
    shares.value = links.filter((s) => !s.revoked && !s.expired && (props.trash || s.followLatest))
    ready.value = true
  })
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
function download(v: PrivateFile) {
  void run(async () => {
    if (window.waoSaveChatFile) {
      if (await window.waoSaveChatFile(versionUrl(v), v.name)) toast('已保存文件')
      return
    }
    const blob = await readMaterial(versionUrl(v), v.byteSize, controller.signal)
    if (!controller.signal.aborted) saveMaterial(blob, v.name)
  })
}
function submitVersionAction() {
  void run(async () => {
    if (props.trash) await trashPrivate(current)
    else if (selected.value) await restoreVersion(current, selected.value)
    else if (replacement.value) {
      await uploadPrivate(replacement.value, controller.signal, undefined, current)
      privateChanged()
    } else return
    if (controller.signal.aborted) return
    toast(props.trash ? '已移入回收站' : '已保留历史并生成新版本')
    emit('close')
  })
}
</script>
<template>
  <SettingsDialogShell
    appearance="compact"
    width="560px"
    height="auto"
    :title="trash ? '移入回收站' : '版本管理'"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <section>
      <strong>{{ current.name }} · v{{ current.revision }}</strong>
      <p v-if="error" role="alert">
        {{ error }} <WaoButton v-if="!ready" @click="load">重试</WaoButton>
      </p>
      <p v-if="!ready && busy">正在核对版本和关联分享…</p>
      <template v-if="ready">
        <p v-if="trash">将停用包含它的整个资料包，站内引用暂时无法打开。还原文件不会重开分享。</p>
        <p v-else>替换或恢复都会新增版本。固定版资料包保持不变，跟随版会公开更新后的内容。</p>
        <p v-if="references.length">已知站内引用 · {{ references.join('、') }}</p>
        <strong>{{ trash ? '将停用' : '将更新' }} {{ shares.length }} 个资料包</strong>
        <a
          v-for="s in shares"
          :key="s.token"
          :href="absoluteUrl('/s/m/' + s.token)"
          target="_blank"
          rel="noopener noreferrer"
          >{{ s.title }} ↗</a
        >
        <template v-if="!trash">
          <label
            >选择新版本
            <input
              type="file"
              :disabled="busy"
              @change="
                (e) => {
                  replacement = (e.target as HTMLInputElement).files?.[0]
                  selected = undefined
                }
              "
          /></label>
          <div v-for="v in history" :key="v.revision" class="version">
            <span
              >{{ v.name }} · v{{ v.revision
              }}<small
                >{{ v.updatedAt.slice(0, 16).replace('T', ' ') }} ·
                {{ formatResourceBytes(v.byteSize) }}</small
              ></span
            >
            <WaoButton :disabled="busy" @click="download(v)">下载</WaoButton>
            <WaoButton
              v-if="v.revision !== current.revision"
              :disabled="busy"
              @click="
                () => {
                  selected = v
                  replacement = undefined
                }
              "
              >恢复</WaoButton
            >
          </div>
        </template>
        <WaoButton
          v-if="trash || replacement || selected"
          :loading="busy"
          :variant="trash ? 'danger' : 'primary'"
          @click="submitVersionAction"
          >{{
            trash
              ? '确认移入回收站'
              : selected
                ? '确认恢复 v' + selected.revision
                : '确认替换为 ' + replacement?.name
          }}</WaoButton
        >
      </template>
    </section>
  </SettingsDialogShell>
</template>
<style scoped>
section {
  padding: var(--wao-space-3);
  max-height: 74dvh;
  overflow: auto;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  overflow-wrap: anywhere;
}
section > * {
  display: block;
  margin: 0 0 var(--wao-space-2);
}
p,
small {
  display: block;
  color: var(--wao-text-3);
  line-height: 1.6;
  font-size: var(--wao-font-help);
}
a {
  color: var(--wao-primary-text);
}
input {
  max-width: 100%;
}
.version {
  display: flex;
  gap: var(--wao-space-1);
  align-items: center;
  border-top: 1px solid var(--wao-line-control);
  padding-top: var(--wao-space-2);
}
span {
  flex: 1;
  min-width: 0;
}
[role='alert'] {
  color: var(--wao-danger-strong);
}
</style>
