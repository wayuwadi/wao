<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { documentKind, searchDocument, type MaterialMatches } from '@/utils/materialSearch'
import type { Material } from '@/utils/materials'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
const props = defineProps<{ items: Material[] }>()
const emit = defineEmits<{ close: []; show: [key: string, page: number] }>()
const files = props.items.filter((r) => documentKind(r) !== 'other')
const excluded = props.items.length - files.length
const query = ref(''),
  busy = ref(false),
  searched = ref(false)
const results = ref<{ name: string; key: string; matches?: MaterialMatches; error?: string }[]>([])
let active: AbortController | undefined
function stop() {
  active?.abort()
  busy.value = false
}
onBeforeUnmount(stop)
async function run() {
  const term = query.value.trim()
  if (busy.value || !term || files.length > 12 || !files.length) return
  const controller = new AbortController()
  active = controller
  busy.value = searched.value = true
  results.value = []
  try {
    for (const file of files) {
      const info = { key: file.key, name: file.name }
      try {
        const matches = await searchDocument(file, term, controller.signal)
        if (controller.signal.aborted) return
        results.value.push({ ...info, matches })
      } catch (e) {
        if (controller.signal.aborted) return
        results.value.push({ ...info, error: e instanceof Error ? e.message : '无法读取，请重试' })
      }
    }
  } finally {
    if (active === controller) busy.value = false
  }
}
</script>
<template>
  <SettingsDialogShell
    title="在所选资料中查找"
    appearance="compact"
    width="680px"
    height="auto"
    @close="emit('close')"
  >
    <section>
      <p>
        逐份读取 {{ files.length }} 份文档，在本机查找。每份最多 32 MB，PDF 最多 100 页，文本与
        Office 按预览范围查找。
      </p>
      <p v-if="excluded">已跳过 {{ excluded }} 项图片、链接或不支持的格式。</p>
      <template v-if="files.length && files.length <= 12">
        <form @submit.prevent="run">
          <WaoField label="查找正文" v-slot="{ id }"
            ><input
              :id="id"
              v-model="query"
              type="search"
              placeholder="输入词语或短句"
              required
              maxlength="100"
              :disabled="busy"
              @input="
                () => {
                  results = []
                  searched = false
                }
              "
          /></WaoField>
          <WaoButton v-if="busy" @click="stop">停止</WaoButton>
          <WaoButton v-else variant="primary" type="submit" :disabled="!query.trim()"
            >开始查找</WaoButton
          >
        </form>
        <p v-if="searched" role="status">
          {{ busy ? '正在查找' : results.length === files.length ? '查找完成' : '已停止' }} ·
          {{ results.length }} / {{ files.length }} · 每份最多列出 4 处
        </p>
        <article v-for="r in results" :key="r.key">
          <strong>{{ r.name }}</strong>
          <p v-if="r.error" role="alert">{{ r.error }}</p>
          <template v-else-if="r.matches">
            <p v-if="!r.matches.hits.length">在可读取的内容中没有匹配项</p>
            <button
              v-for="(hit, i) in r.matches.hits"
              :key="i"
              @click="emit('show', r.key, hit.page || 1)"
            >
              <span>{{ hit.page ? '第 ' + hit.page + ' 页' : '打开原件' }} ↗</span>
              {{ hit.excerpt }}
            </button>
            <p v-if="r.matches.partial">仅查找了部分内容</p>
          </template>
        </article>
      </template>
      <p v-else>请选择 1 至 12 份 PDF、Office 或文本文档。</p>
    </section>
  </SettingsDialogShell>
</template>
<style scoped>
section {
  padding: var(--wao-space-2);
  max-height: 74dvh;
  overflow: auto;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  overflow-wrap: anywhere;
}
form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--wao-space-1);
  align-items: end;
  margin: var(--wao-space-2) 0;
}
input,
article button {
  display: block;
  width: 100%;
  padding: var(--wao-space-1);
  font: inherit;
  color: inherit;
  text-align: left;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
}
input {
  height: var(--wao-control-height);
}
article {
  border-top: 1px solid var(--wao-line);
  padding: var(--wao-space-2) 0;
}
article button {
  margin-top: var(--wao-space-1);
  cursor: pointer;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
article button:hover {
  background: var(--wao-bg-hover);
}
span {
  color: var(--wao-primary-text);
}
p {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.6;
  margin: 0 0 var(--wao-space-1);
}
[role='alert'] {
  color: var(--wao-danger-strong);
}
</style>
