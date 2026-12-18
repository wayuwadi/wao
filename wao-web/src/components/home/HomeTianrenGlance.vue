<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { Popover } from 'ant-design-vue'
import { fetchSharedTodayTianrenReading, type TianrenReading } from '@/api/tianren'
import { readAccessDenied } from '@/utils/readRecovery'
import { useSessionStore } from '@/stores/session'
import { shanghaiDateKey } from '@/utils/noteDailyCharacters'
import { clearHomeSummaries, readHomeSummary, saveHomeSummary } from '@/utils/homeReadSummary'
import { createVisibilityPoller } from '@/composables/visibilityPolling'

defineProps<{ integrated?: boolean }>()
const emit = defineEmits<{ preview: [] }>()
const open = ref(false)
const trigger = ref<HTMLButtonElement>()
const closeButton = ref<HTMLButtonElement>()
watch(closeButton, element => { if (open.value) element?.focus() }, { flush: 'post' })
const session = useSessionStore()
const owner = computed(() => session.readOwner)
const lines = computed(() => [...(reading.value?.lines ?? [])].reverse())
const summary = computed(() => {
  const value = reading.value
  if (!value) return ''
  const primary = `${value.primary.name}卦（上${value.primary.upper.nature}下${value.primary.lower.nature}）`
  return value.relating
    ? `本卦为${primary}，变化后为${value.relating.name}卦，共 ${value.changingLines.length} 个变爻。`
    : `本卦为${primary}，今日没有变爻。`
})
async function onOpen(value: boolean) {
  if (!value && !isTopmost()) return
  open.value = value
  if (!value) return
  emit('preview')
  await nextTick()
  closeButton.value?.focus()
}
function close(restoreFocus = false) {
  open.value = false
  if (restoreFocus) trigger.value?.focus()
}
const { isTopmost } = useOverlayDismiss(() => open.value, () => close(true))
defineExpose({ close })

const reading = ref<TianrenReading | null>(null)
const loading = ref(false)
const loaded = ref(false)
const error = ref('')
const today = ref(shanghaiDateKey(new Date()))
const cached = ref<Record<string, string>>({})
const cachedToday = computed(() => cached.value.date === today.value ? cached.value : {})
const primaryName = computed(() => reading.value?.primary.name || cachedToday.value.primary)
const relatedName = computed(() => reading.value?.relating?.name || cachedToday.value.relating)
let request = 0

async function load() {
  if (!owner.value || loading.value) return
  const current = ++request
  today.value = shanghaiDateKey(new Date())
  if (reading.value?.date !== today.value) {
    reading.value = null
    loaded.value = false
  }
  loading.value = true
  error.value = ''
  try {
    const result = await fetchSharedTodayTianrenReading()
    if (current !== request) return
    reading.value = result?.date === today.value ? result : null
    loaded.value = true
    cached.value = reading.value ? {
      date: reading.value.date,
      primary: reading.value.primary.name,
      relating: reading.value.relating?.name ?? '',
    } : {}
    saveHomeSummary('tianren', owner.value, cached.value)
  } catch (cause) {
    if (current !== request) return
    if (readAccessDenied(cause)) {
      reading.value = null
      cached.value = {}
      clearHomeSummaries('tianren')
    }
    error.value = cause instanceof Error ? cause.message : '今日卦象暂时无法读取'
  } finally {
    if (current === request) loading.value = false
  }
}

const poller = createVisibilityPoller(load, () => 60_000)
watch(owner, identity => {
  request++
  close()
  reading.value = null
  cached.value = readHomeSummary('tianren', identity)
  loading.value = false
  loaded.value = false
  error.value = ''
  void load()
}, { immediate: true, flush: 'sync' })
onMounted(() => poller.start(false))
onBeforeUnmount(() => { request++; poller.stop() })
</script>

<template>
  <div class="home-tianren" :class="{ integrated }">
    <Popover :open="open" trigger="click" placement="bottomLeft" overlay-class-name="home-tianren-preview" @open-change="onOpen">
    <button
      ref="trigger"
      class="tianren-link"
      type="button"
      :aria-expanded="open"
      aria-label="预览今日卦象"
      :title="primaryName ? `今日卦象：${primaryName}卦${relatedName ? ` · 之${relatedName}` : ''}` : '预览今日卦象'"
    >
      <span v-if="!integrated" class="tianren-icon" aria-hidden="true">☯</span>
      <span class="tianren-copy">
        <template v-if="integrated">
          <span class="integrated-icon" aria-hidden="true">☯</span>
          <strong class="tianren-pill-main">{{ primaryName ? `${primaryName}卦` : error ? '暂不可用' : '—' }}</strong>
          <span v-if="relatedName" class="tianren-pill-rel">· 之{{ relatedName }}</span>
        </template>
        <template v-else>
          <small>今日卦象</small>
          <strong>{{ primaryName ? `${primaryName}卦` : error ? '暂不可用' : '—' }}</strong>
        </template>
      </span>
      <span v-if="!integrated" class="tianren-symbol" aria-hidden="true">{{ reading?.primary.symbol || '☰' }}</span>
    </button>
    <template #content>
      <section class="preview-content" aria-label="今日卦象预览">
        <header><span>今日卦象<span v-if="reading"> · {{ reading.date }}</span></span><button ref="closeButton" type="button" aria-label="关闭卦象预览" @click="close(true)"><i class="ri-close-line" aria-hidden="true"></i></button></header>
        <div v-if="error" role="alert"><p>{{ error }}</p><button type="button" @click="load">重新读取</button></div>
        <template v-if="reading">
          <div class="preview-title"><span class="preview-symbol" aria-hidden="true">{{ reading.primary.symbol }}</span><div><h2>{{ reading.primary.name }}卦</h2><p>第 {{ reading.primary.number }} 卦 · 上{{ reading.primary.upper.name }}下{{ reading.primary.lower.name }} · {{ reading.changingLines.length ? `${reading.changingLines.length} 个变爻` : '无变爻' }}</p></div></div>
          <p v-if="reading.relating">之卦 · {{ reading.relating.name }}（第 {{ reading.relating.number }} 卦）</p>
          <div class="preview-summary" aria-live="polite"><small>今日共享卦象</small><p>{{ summary }}</p></div>
          <details><summary>展开卦象结构</summary><div class="preview-lines" aria-label="六爻，从上爻到初爻"><div v-for="(line, index) in lines" :key="index"><small>{{ ['上', '五', '四', '三', '二', '初'][index] }}</small><span :class="{ yin: line % 2 === 0 }"><i></i><i v-if="line % 2 === 0"></i></span><small>{{ line }}{{ line === 6 || line === 9 ? ' · 变' : '' }}</small></div></div></details>
        </template>
        <p v-else-if="loaded && !error">每天 8 点生成今日共享卦象。</p>
        <p v-else-if="primaryName">{{ primaryName }}卦</p>
        <footer><button type="button" @click="close(true)">关闭</button></footer>
      </section>
    </template>
    </Popover>
    <button v-if="error" class="tianren-retry" type="button" :disabled="loading" @click="load">重试</button>
  </div>
</template>

<style scoped>
.home-tianren { position: relative; display: inline-flex; align-items: center; gap: 6px; }
.tianren-link { font: inherit; text-align: left; cursor: pointer; }
.preview-content { width: min(370px, calc(100vw - 56px)); max-height: min(680px, 75dvh); overflow: auto; color: var(--wao-text); font-size: var(--wao-font-help); line-height: 1.65; overflow-wrap: anywhere; }
.preview-content header, .preview-content footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.preview-content header, .preview-content small { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.preview-content button { border: 0; background: transparent; color: var(--wao-primary-text); cursor: pointer; font: inherit; padding: 6px; }
.preview-content footer { border-top: 1px solid var(--wao-line); margin-top: 18px; padding-top: 14px; }
.preview-content summary { color: var(--wao-primary-text); cursor: pointer; }
.preview-title { display: flex; align-items: center; gap: 16px; margin: 18px 0; }
.preview-title h2 { font-size: var(--wao-font-title); margin: 0; }
.preview-title p { font-size: var(--wao-font-caption); color: var(--wao-text-3); margin: 3px 0 0; }
.preview-symbol { font-size: 52px; color: var(--wao-primary); line-height: 1; }
.preview-summary { border-top: 1px solid var(--wao-line); padding-top: 16px; margin-bottom: 12px; }
.preview-summary p { white-space: pre-wrap; }
.preview-lines { display: grid; gap: 10px; margin: 16px 0; }
.preview-lines > div { display: grid; grid-template-columns: 24px 1fr 42px; gap: 12px; align-items: center; }
.preview-lines span { display: flex; gap: 16%; }
.preview-lines i { flex: 1; height: 6px; background: var(--wao-primary); }
.tianren-link { display: inline-flex; align-items: center; gap: 9px; height: var(--home-day-control-height, 42px); box-sizing: border-box; padding: 3px 12px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); color: var(--wao-primary-text); background: var(--wao-bg-card); text-decoration: none; transition: border-color .18s, background .18s; }
.tianren-link:hover { border-color: var(--wao-primary); background: var(--wao-primary-soft); }
.tianren-link:focus-visible, .tianren-retry:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.tianren-icon { color: var(--wao-primary); font-size: 19px; line-height: 1; }
.tianren-copy { display: grid; gap: 2px; }
.tianren-copy small { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.tianren-copy strong { font-size: var(--wao-font-help); font-weight: var(--wao-weight-heading); }
.tianren-symbol { display: grid; width: 29px; height: 29px; place-items: center; border-radius: var(--wao-radius-control); background: var(--wao-primary-soft); color: var(--wao-primary-text); font-size: 17px; }
.tianren-retry { border: 1px solid var(--wao-home-pill-border); border-radius: var(--wao-radius-pill); background: var(--wao-home-pill-bg); padding: 4px 10px; color: var(--wao-primary-text); font-size: var(--wao-font-caption); cursor: pointer; }
.integrated { min-width: 0; }
.integrated .tianren-link {
  display: inline-flex;
  align-items: center;
  min-height: var(--wao-home-pill-height);
  height: auto;
  padding: 5px 12px;
  border: 1px solid var(--wao-home-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-home-pill-bg);
  box-shadow: var(--wao-home-pill-shadow);
  color: var(--wao-text);
  white-space: nowrap;
  backdrop-filter: blur(12px);
  transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;
}
.integrated .tianren-link:hover,
.integrated .tianren-link[aria-expanded='true'] {
  background: var(--wao-home-pill-hover);
  border-color: var(--wao-line-strong);
}
.integrated .tianren-copy {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.integrated-icon {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  line-height: 1;
}
.tianren-pill-main {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.tianren-pill-rel {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
</style>
