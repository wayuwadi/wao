<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, shallowRef } from 'vue'
import { useRoute } from 'vue-router'
import {
  fetchBundle,
  challenge,
  issueTicket,
  readMaterial,
  saveMaterial,
  type Bundle,
  type Challenge,
  type SharedEntry,
} from '@/api/materials'
import { formatResourceBytes } from '@/utils/resourceLibrary'
import { chatFileKind } from '@/utils/chatFilePreview'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import MaterialPreview from '@/components/files/MaterialPreview.vue'
const route = useRoute()
const token = computed(() => String(route.params.token))
const bundle = ref<Bundle>(),
  error = ref(''),
  failure = ref(''),
  busy = ref(false)
const entry = ref<SharedEntry>(),
  question = ref<Challenge>(),
  answer = ref(''),
  preview = ref(false)
const blob = shallowRef<Blob>()
let page: AbortController | undefined, action: AbortController | undefined
function close() {
  action?.abort()
  entry.value = question.value = blob.value = undefined
  answer.value = failure.value = ''
  busy.value = false
}
async function load() {
  close()
  page?.abort()
  bundle.value = undefined
  error.value = ''
  const controller = new AbortController()
  page = controller
  try {
    const result = await fetchBundle(token.value, controller.signal)
    if (!controller.signal.aborted) bundle.value = result
  } catch (e) {
    if (!controller.signal.aborted)
      error.value =
        (e as { status?: number })?.status === 404 || !/^[a-f0-9]{64}$/.test(token.value)
          ? '链接已过期、已停用或不存在'
          : '暂时无法读取资料包，请重试'
  }
}
watch(token, load, { immediate: true })
onBeforeUnmount(() => {
  close()
  page?.abort()
})
function canPreview(item: SharedEntry) {
  return (
    item.byteSize <= 32 * 1024 * 1024 &&
    (chatFileKind(item.name, '') !== 'other' || /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(item.name))
  )
}
async function begin(item: SharedEntry, view: boolean) {
  close()
  entry.value = item
  preview.value = view
  const controller = new AbortController()
  action = controller
  busy.value = true
  try {
    const result = await challenge(token.value, item, controller.signal)
    if (!controller.signal.aborted) question.value = result
  } catch {
    if (!controller.signal.aborted) failure.value = '无法开始验证，资料可能已变更，请刷新。'
  } finally {
    if (!controller.signal.aborted) busy.value = false
  }
}
async function submitChallenge() {
  const item = entry.value,
    controller = action,
    q = question.value
  if (!item || !controller || !q || busy.value) return
  busy.value = true
  try {
    const url = await issueTicket(token.value, item, q.challengeId, answer.value, controller.signal)
    controller.signal.throwIfAborted()
    const result = await readMaterial(url, item.byteSize, controller.signal)
    controller.signal.throwIfAborted()
    if (preview.value) blob.value = result
    else {
      saveMaterial(result, item.name)
      close()
    }
  } catch (e) {
    if (controller.signal.aborted) return
    question.value = undefined
    failure.value =
      (e as { status?: number })?.status === 400
        ? '验证未通过，请重新验证。'
        : '读取失败，文件或分享可能已变更，请刷新。'
  } finally {
    if (!controller.signal.aborted) busy.value = false
  }
}
</script>
<template>
  <main class="delivery">
    <section>
      <header><i class="ri-stack-fill" /> WAO 资料</header>
      <template v-if="bundle">
        <h1>{{ bundle.title }}</h1>
        <p>
          {{ bundle.items.length }} 项 · {{ bundle.followLatest ? '跟随原件更新' : '固定版本' }} ·
          有效至 {{ bundle.expiresAt.slice(0, 16).replace('T', ' ') }}
        </p>
        <article v-for="item in bundle.items" :key="item.position">
          <i class="ri-file-3-fill" />
          <div>
            <strong>{{ item.name }}</strong
            ><small>v{{ item.revision }} · {{ formatResourceBytes(item.byteSize) }}</small>
          </div>
          <WaoButton v-if="canPreview(item)" @click="begin(item, true)">预览</WaoButton>
          <WaoButton variant="primary" @click="begin(item, false)">下载</WaoButton>
        </article>
        <p>请确认来源可信后再打开文件。分享人可随时停用此链接。</p>
      </template>
      <template v-else-if="error"
        ><h1 role="alert">{{ error }}</h1>
        <WaoButton @click="load">刷新</WaoButton></template
      >
      <p v-else>正在打开资料包…</p>
    </section>
    <SettingsDialogShell
      v-if="entry"
      :title="entry.name"
      :width="blob ? '980px' : '440px'"
      :height="blob ? undefined : 'auto'"
      appearance="compact"
      @close="close"
    >
      <MaterialPreview
        v-if="blob"
        expanded
        :item="{
          kind: 'received',
          key: String(entry.position),
          bytes: entry.byteSize,
          url: '',
          name: entry.name,
          blob,
        }"
      />
      <form v-else @submit.prevent="submitChallenge">
        <p>v{{ entry.revision }} · {{ formatResourceBytes(entry.byteSize) }}</p>
        <template v-if="failure"
          ><p role="alert">{{ failure }}</p>
          <WaoButton @click="begin(entry, preview)">重新验证</WaoButton>
          <WaoButton @click="load">刷新资料包</WaoButton></template
        >
        <template v-else-if="question">
          <WaoField v-if="question.captchaEnabled" :label="question.question" v-slot="{ id }"
            ><input
              :id="id"
              v-model.trim="answer"
              inputmode="numeric"
              required
              placeholder="填写计算结果"
          /></WaoField>
          <WaoButton
            type="submit"
            variant="primary"
            :loading="busy"
            :disabled="question.captchaEnabled && !answer"
            >{{ preview ? '确认预览' : '确认下载' }}</WaoButton
          >
        </template>
        <p v-else>正在验证链接…</p>
      </form>
    </SettingsDialogShell>
  </main>
</template>
<style scoped>
.delivery {
  width: 100%;
  height: 100dvh;
  overflow: auto;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  padding: clamp(12px, 5vw, 64px);
}
section {
  max-width: 760px;
  margin: auto;
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-line);
  padding: clamp(16px, 4vw, 40px);
  overflow-wrap: anywhere;
}
header,
i {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-title);
  font-weight: 600;
}
article,
header {
  display: flex;
  gap: var(--wao-space-1);
  align-items: center;
  flex-wrap: wrap;
}
article {
  padding: var(--wao-space-2) 0;
  border-top: 1px solid var(--wao-line);
}
article div {
  flex: 1 1 200px;
  min-width: 0;
}
h1 {
  font-size: var(--wao-font-title);
  margin: var(--wao-space-3) 0 0;
}
p,
small {
  display: block;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.65;
  margin: var(--wao-space-1) 0;
}
form {
  padding: var(--wao-space-2);
}
input {
  padding: var(--wao-space-1);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text);
  margin-bottom: var(--wao-space-2);
  width: 100%;
}
</style>
