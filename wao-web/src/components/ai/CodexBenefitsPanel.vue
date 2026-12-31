<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, watchEffect } from 'vue'
import { benefitDaysLeft, emptyCodexBenefits, fetchCodexBenefits, saveCodexBenefits, validBenefitDate, type CodexBenefitsSnapshot } from '@/api/codexBenefits'
import type { CodexQuotaAccount } from '@/api/ai'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { useSessionStore } from '@/stores/session'

const emit = defineEmits<{ attention: [message: string]; summary: [message: string]; snapshot: [value: CodexBenefitsSnapshot] }>()
const session = useSessionStore()
const props = defineProps<{ compact?: boolean; neutral?: boolean; accounts?: CodexQuotaAccount[] }>()
const officialAccounts = computed(() => (props.accounts ?? []).filter(account => account.resetCredits))
const saved = ref(emptyCodexBenefits())
const loading = ref(true)
const loaded = ref(false)
const error = ref('')
const editing = ref(false)
const saving = ref(false)
const status = ref('')
const draftWarning = ref('')
const draft = reactive({ resetCards: '', proExpiresOn: '' })
const now = ref(new Date())
let version = 0
let windowBlurred = false
const isActive = () => (typeof document === 'undefined' || !document.hidden) && !windowBlurred
const syncNow = () => { if (isActive()) now.value = new Date() }
const onWindowBlur = () => { windowBlurred = true }
const onWindowFocus = () => { windowBlurred = false; syncNow() }
const onVisibilityChange = () => { syncNow() }
const timer = setInterval(() => { if (isActive()) now.value = new Date() }, 60_000)
onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
})
onBeforeUnmount(() => {
  clearInterval(timer)
  if (typeof window !== 'undefined') {
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
  version++
})
const daysLeft = computed(() => saved.value.proExpiresOn ? benefitDaysLeft(saved.value.proExpiresOn, now.value) : null)
const expiryLabel = computed(() => daysLeft.value === null ? '到期日未设置'
  : daysLeft.value < 0 ? `已到期 ${-daysLeft.value} 天`
    : daysLeft.value === 0 ? '今天到期' : `剩 ${daysLeft.value} 天`)
watchEffect(() => emit('snapshot', {
  saved: { ...saved.value }, loading: loading.value, loaded: loaded.value,
  error: error.value, daysLeft: daysLeft.value, expiryLabel: expiryLabel.value,
}))
watch(() => {
  const cards = officialAccounts.value.length
    ? officialAccounts.value.map(account => `${account.resetCredits!.availableCount} 张${account.fresh ? '' : '（历史快照）'}`).join(' / ')
    : loaded.value && saved.value.resetCards !== null ? `${saved.value.resetCards} 张（手工）` : '未同步'
  return `重置卡 ${cards} · Pro ${loaded.value ? expiryLabel.value : loading.value ? '读取中…' : '未读取'}`
}, message => emit('summary', message), { immediate: true })
// 折叠容器仍需提示错误、未完成编辑和手工记录的到期提醒。
watch(() => error.value ? '权益记录需处理'
  : draftWarning.value ? '权益草稿需处理'
    : editing.value ? '权益有未完成编辑'
      : loaded.value && daysLeft.value !== null && daysLeft.value <= 7 ? `Pro ${expiryLabel.value}（手工记录）` : '',
  message => emit('attention', message), { immediate: true })
const draftKey = (memberId: string) => `wao:codex-benefits-draft:${memberId}`

async function load() {
  if (saving.value || editing.value) return
  const requestVersion = ++version
  loading.value = true
  loaded.value = false
  error.value = ''
  try {
    const result = await fetchCodexBenefits()
    if (requestVersion !== version) return
    saved.value = result
    loaded.value = true
  } catch (cause) {
    if (requestVersion === version) error.value = cause instanceof Error ? cause.message : '权益读取失败，请重试'
  } finally {
    if (requestVersion === version) loading.value = false
  }
}

watch(() => session.userId, (id) => {
  version++
  saved.value = emptyCodexBenefits()
  editing.value = false
  saving.value = false
  status.value = ''
  draftWarning.value = ''
  if (id) void load()
  else { loading.value = false; loaded.value = false; error.value = '' }
}, { immediate: true })

function openEditor() {
  draft.resetCards = saved.value.resetCards === null ? '' : String(saved.value.resetCards)
  draft.proExpiresOn = saved.value.proExpiresOn ?? ''
  status.value = ''
  draftWarning.value = ''
  try {
    const raw = localStorage.getItem(draftKey(session.userId))
    if (raw) {
      const restored = JSON.parse(raw) as typeof draft
      if (typeof restored.resetCards === 'string' && typeof restored.proExpiresOn === 'string') {
        Object.assign(draft, restored)
        status.value = '已恢复未保存草稿'
      }
    }
  } catch { draftWarning.value = '本机草稿不可用，请保存后再离开页面' }
  editing.value = true
}

function persistDraft() {
  status.value = '未保存'
  error.value = ''
  try {
    localStorage.setItem(draftKey(session.userId), JSON.stringify({ resetCards: String(draft.resetCards), proExpiresOn: draft.proExpiresOn }))
    draftWarning.value = ''
  } catch { draftWarning.value = '本机草稿保存失败，请保存后再离开页面' }
}

async function save() {
  if (saving.value) return
  const count = String(draft.resetCards).trim()
  if (count && (!/^\d+$/.test(count) || Number(count) > 9999)) {
    error.value = '重置卡数量请输入 0 到 9999 的整数'
    return
  }
  if (draft.proExpiresOn && !validBenefitDate(draft.proExpiresOn)) {
    error.value = '请输入有效的到期日期'
    return
  }
  const memberId = session.userId
  const requestVersion = version
  const value = { resetCards: count ? Number(count) : null, proExpiresOn: draft.proExpiresOn || null }
  saving.value = true
  error.value = ''
  try {
    await saveCodexBenefits(value)
    if (requestVersion !== version || session.userId !== memberId) return
    saved.value = value
    editing.value = false
    status.value = '已保存'
    try { localStorage.removeItem(draftKey(memberId)) } catch { draftWarning.value = '已保存到账号，但本机旧草稿未能清除' }
  } catch (cause) {
    if (requestVersion === version) error.value = cause instanceof Error ? cause.message : '保存失败，请重试'
  } finally {
    if (requestVersion === version) saving.value = false
  }
}
const refreshPoller = createVisibilityPoller(load, () => 60_000, document, () => false, () => null)
onMounted(() => refreshPoller.start(false))
onBeforeUnmount(() => refreshPoller.stop())
</script>

<template>
  <section class="codex-benefits" :class="{ compact, neutral }" aria-label="我的 Codex 权益">
    <header><span>我的 Codex 权益</span><button type="button" :disabled="!loaded || saving" aria-label="编辑 Codex 权益" @click="openEditor"><i class="ri-edit-line"></i>编辑</button></header>
    <p v-if="loading" role="status">正在读取权益…</p>
    <template v-else-if="loaded">
      <div v-if="!officialAccounts.length" class="benefit-line"><span><i class="ri-ticket-2-line"></i>重置卡（手工）</span><b>{{ saved.resetCards === null ? '未设置' : `${saved.resetCards} 张` }}</b></div>
      <div class="benefit-line"><span>Pro 到期</span><b>{{ saved.proExpiresOn ? saved.proExpiresOn.replace(/-/g, '/') : '未设置' }}</b></div>
      <p class="benefit-countdown" :class="{ soon: daysLeft !== null && daysLeft <= 7 }">{{ expiryLabel }}</p>
    </template>
    <p v-else-if="!error">登录后配置你的权益</p>
    <div v-for="account in officialAccounts" :key="account.key" class="official-reset" :title="`同步于 ${account.lastSyncedAt}`">
      <span>重置卡 · {{ account.accountEmail || account.key }}</span><b>{{ account.resetCredits!.availableCount }} 张</b><small>{{ account.fresh ? '官方同步' : '历史快照' }} · {{ account.lastSyncedAt }}</small>
    </div>
    <form v-if="editing" class="benefit-editor" @submit.prevent="save">
      <label>重置卡数量<input v-model="draft.resetCards" aria-label="重置卡数量" type="number" min="0" max="9999" step="1" placeholder="未设置" :disabled="saving" @input="persistDraft" /></label>
      <label>Pro 到期日期<input v-model="draft.proExpiresOn" aria-label="Pro 到期日期" type="date" :disabled="saving" @input="persistDraft" /></label>
      <footer><button type="button" :disabled="saving" @click="editing = false">收起</button><button class="primary" type="submit" :disabled="saving">{{ saving ? '保存中…' : error ? '重试保存' : '保存' }}</button></footer>
    </form>
    <p v-if="error" class="benefit-error" role="alert">{{ error }} <button v-if="!loaded" type="button" :disabled="loading" @click="load">重试读取</button></p>
    <p v-if="draftWarning" class="benefit-error" role="alert">{{ draftWarning }}</p>
    <p v-if="status" role="status">{{ status }}</p>
  </section>
</template>

<style scoped>
.official-reset { display: flex; flex-wrap: wrap; gap: 5px 10px; grid-column: 1 / -1; margin-top: 4px; font-size: 11px; overflow-wrap: anywhere; }
.official-reset small { opacity: .75; font-size: 10px; }
.codex-benefits { margin-top: 10px; padding-top: 9px; border-top: 1px solid #ffffff30; color: #fff; min-width: 0; }
header, .benefit-line, footer { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
header { margin-bottom: 8px; font-size: 10px; color: #ffffffc7; }
button { color: inherit; font: inherit; cursor: pointer; border: 1px solid #ffffff40; background: #ffffff12; border-radius: 5px; padding: 3px 6px; }
button:disabled { opacity: .5; cursor: default; }
button:hover:not(:disabled) { background: #ffffff28; }
.benefit-line { font-size: 11px; margin-top: 7px; flex-wrap: wrap; }
.benefit-line span { color: #ffffffc7; }
.benefit-line i { margin-right: 4px; }
.benefit-line b { font-size: 12px; font-variant-numeric: tabular-nums; }
p { margin: 7px 0 0; font-size: 10px; line-height: 1.5; color: #ffffffb5; }
.benefit-countdown.soon { color: #ffe9a9; }
.benefit-editor { display: grid; gap: 9px; margin-top: 12px; }
label { display: grid; gap: 4px; font-size: 11px; }
input { box-sizing: border-box; width: 100%; min-width: 0; padding: 6px; border: 1px solid var(--wao-line-control); border-radius: 5px; background: var(--wao-bg-card); color: var(--wao-text); font: inherit; color-scheme: inherit; }
footer { justify-content: flex-end; font-size: 11px; }
.benefit-error { color: #ffe9a9; }
.compact { position: relative; margin: 0; padding: 0; border: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 24px; align-content: start; }
.compact header { grid-column: 1 / -1; order: 3; margin: 4px 0 0; justify-content: flex-end; }
.compact header > span { display: none; }
.compact header button { padding: 1px 5px; border: 0; background: transparent; font-size: 11px; }
.compact .benefit-line { margin: 0; display: grid; justify-content: start; gap: 5px; font-size: 11px; }
.compact .benefit-line b { font-size: 19px; line-height: 1.2; }
.compact .benefit-line:nth-of-type(2) b { font-size: 14px; padding-top: 3px; }
.compact .benefit-countdown { grid-column: 2; margin-top: 3px; font-size: 11px; }
.compact .benefit-countdown > span { display: none; }
.compact .benefit-editor, .compact .benefit-error, .compact > p:not(.benefit-countdown) { grid-column: 1 / -1; }
.compact .benefit-editor { order: 4; }
.compact > [role] { order: 5; }
.neutral { color: var(--wao-text); border-color: var(--wao-line); }
.neutral header, .neutral .benefit-line span, .neutral p { color: var(--wao-text-3); }
.neutral .official-reset { padding-top: 6px; border-top: 1px solid var(--wao-divider); }
.neutral .official-reset small { opacity: 1; color: var(--wao-text-3); }
.neutral button { color: var(--wao-text-2); border-color: var(--wao-line-control); background: var(--wao-bg-card); border-radius: var(--wao-radius-control); }
.neutral button:hover:not(:disabled) { background: var(--wao-bg-hover); color: var(--wao-text); }
.neutral button.primary { background: var(--wao-primary); border-color: var(--wao-primary); color: var(--wao-on-primary); }
.neutral button.primary:hover:not(:disabled) { background: var(--wao-primary-hover); color: var(--wao-on-primary); }
.neutral .benefit-countdown.soon { color: var(--wao-warning-strong); }
.neutral .benefit-error { color: var(--wao-danger-strong); }
@media (max-width: 520px) { .compact { column-gap: 12px; } .compact .benefit-line b { font-size: 17px; } .compact .benefit-line:nth-of-type(2) b { font-size: 12px; } }
</style>
