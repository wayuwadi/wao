<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  fetchNotificationSettings,
  saveNotificationSettings,
  type NotificationSettings,
  type PersonalNotificationPolicy,
  type SystemNotificationPolicy,
} from '@/api/notificationSettings'
import { isQuietTime } from '@/utils/notificationDiagnosis'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import DailyReminderSettingsPanel from './DailyReminderSettingsPanel.vue'

const snapshot = ref<NotificationSettings | null>(null)
const system = ref<SystemNotificationPolicy | null>(null)
const personal = ref<PersonalNotificationPolicy | null>(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const savedAt = ref('')
const clock = ref(new Date())
let clockTimer: number | undefined
const reminderPanel = ref<{ hasDirty: boolean } | null>(null)
type BooleanSystemPolicyKey = Exclude<keyof SystemNotificationPolicy, 'quietStart' | 'quietEnd'>

const dirty = computed(() => Boolean(snapshot.value && system.value && personal.value)
  && (JSON.stringify(system.value) !== JSON.stringify(snapshot.value!.system)
    || JSON.stringify(personal.value) !== JSON.stringify(snapshot.value!.personal)))

const systemRows: Array<{ key: BooleanSystemPolicyKey; title: string; detail: string }> = [
  { key: 'taskActivity', title: '任务普通动态', detail: '新建、状态变化与评论（默认关闭）' },
  { key: 'taskSuccess', title: '任务成功通知', detail: '任务完成时推送（默认关闭）' },
  { key: 'manualTask', title: '人工通知任务', detail: '成员在任务详情主动发送通知' },
  { key: 'reminders', title: '站内提醒', detail: '日程和自动化定时提醒' },
  { key: 'deliveryFailure', title: 'Jenkins 失败通知', detail: '构建或部署失败时发送失败阶段' },
  { key: 'automation', title: '自动触发说明', detail: '闲置派工、HTTP 巡检等自动触发原因' },
]

const quietNow = computed(() => {
  const policy = snapshot.value?.system
  if (!policy?.enabled) return false
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(clock.value)
  return isQuietTime(policy, time)
})

const personalRows: Array<{ key: keyof PersonalNotificationPolicy; title: string; detail: string }> = [
  { key: 'enabled', title: '我的站内通知', detail: '仅控制当前账号通知中心与未读数' },
]

async function load() {
  loading.value = true
  error.value = ''
  try {
    const value = await fetchNotificationSettings()
    snapshot.value = structuredClone(value)
    system.value = structuredClone(value.system)
    personal.value = structuredClone(value.personal)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '通知设置读取失败，请重试'
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!system.value || !personal.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const value = await saveNotificationSettings({
      ...(snapshot.value?.canManageSystem ? { system: { ...system.value, aiRunSuccess: false, aiRunFailure: false } } : {}),
      personal: { ...personal.value, aiRunSuccess: false, aiRunFailure: false },
    })
    snapshot.value = structuredClone(value)
    system.value = structuredClone(value.system)
    personal.value = structuredClone(value.personal)
    savedAt.value = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date())
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '通知设置保存失败，请重试'
  } finally {
    saving.value = false
  }
}

async function confirmLeave() {
  return (!dirty.value && !reminderPanel.value?.hasDirty)
    || confirmDiscard('通知设置还有未保存的修改，确认离开吗？')
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value && !reminderPanel.value?.hasDirty) return
  event.preventDefault()
}

defineExpose({ confirmLeave })
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  clockTimer = window.setInterval(() => { clock.value = new Date() }, 60_000)
  void load()
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', beforeUnload)
  if (clockTimer !== undefined) window.clearInterval(clockTimer)
})
useSaveBeforeRefresh(async () => { if (dirty.value) await save() })
</script>

<template>
  <div class="notification-settings">
    <header>
      <div><h1>通知设置</h1></div>
      <span v-if="saving" class="save-state"><i class="ri-loader-4-line" aria-hidden="true"></i>保存中</span>
      <span v-else-if="savedAt" class="save-state saved"><i class="ri-check-line" aria-hidden="true"></i>{{ savedAt }} 已保存</span>
    </header>

    <div v-if="loading && !snapshot" class="panel-state" aria-busy="true"></div>
    <div v-else-if="error && !snapshot" class="panel-state error" role="alert">
      <i class="ri-wifi-off-line" aria-hidden="true"></i>{{ error }}<button type="button" @click="load">重新加载</button>
    </div>
    <template v-else-if="snapshot && system && personal">
      <div v-if="error" class="inline-error" role="alert">{{ error }}<button type="button" @click="save">重试保存</button></div>

      <section class="policy-card">
        <div class="policy-head"><div><h2>系统 · 共享通知策略</h2></div><span class="scope-tag">{{ snapshot.canManageSystem ? '管理员可编辑' : '仅管理员可编辑' }}</span></div>
        <div class="effective-state" :class="{ quiet: quietNow, off: !snapshot.system.enabled }">
          <i :class="!snapshot.system.enabled ? 'ri-notification-off-line' : quietNow ? 'ri-moon-clear-line' : 'ri-notification-3-line'" aria-hidden="true"></i>
          <span><b>{{ !snapshot.system.enabled ? '系统通知总开关已关闭' : quietNow ? '当前处于沉默时段' : '总开关已开启，仍需检查通知类型' }}</b><small>已保存配置 · 上海时间（UTC+8）</small></span>
        </div>
        <p v-if="dirty" class="draft-status" role="status">下方有未保存修改，当前生效状态不会随草稿改变。</p>
        <label class="policy-row" id="notification-system-enabled">
          <span><b>系统通知总开关</b><small>控制 WAO 业务通知，不影响已保存记录</small></span>
          <WaoSwitch v-model="system.enabled" aria-label="系统通知总开关" :disabled="!snapshot.canManageSystem || saving" />
        </label>
        <div class="quiet-row" id="notification-quiet-hours">
          <label><span><b>每日沉默时段</b><small>时段内跳过通知，不积压补发</small></span><WaoSwitch v-model="system.quietHoursEnabled" aria-label="每日沉默时段" :disabled="!snapshot.canManageSystem || saving" /></label>
          <div class="quiet-times" :class="{ disabled: !system.quietHoursEnabled }">
            <input v-model="system.quietStart" type="time" aria-label="沉默开始时间" :disabled="!snapshot.canManageSystem || saving || !system.quietHoursEnabled" />
            <span>至</span>
            <input v-model="system.quietEnd" type="time" aria-label="沉默结束时间" :disabled="!snapshot.canManageSystem || saving || !system.quietHoursEnabled" />
            <small>上海时间，支持跨午夜</small>
          </div>
        </div>
        <label v-for="row in systemRows" :key="row.key" :id="`notification-system-${row.key}`" class="policy-row">
          <span><b>{{ row.title }}</b><small>{{ row.detail }}</small></span>
          <WaoSwitch v-model="system[row.key]" :aria-label="row.title" :disabled="!snapshot.canManageSystem || saving" />
        </label>
      </section>

      <section class="policy-card" id="notification-personal">
        <div class="policy-head"><div><h2>个人 · 站内通知中心</h2></div><span class="scope-tag">仅自己</span></div>
        <label v-for="row in personalRows" :key="row.key" class="policy-row">
          <span><b>{{ row.title }}</b><small>{{ row.detail }}</small></span>
          <WaoSwitch v-model="personal[row.key]" :aria-label="row.title" :disabled="saving" />
        </label>
      </section>

      <DailyReminderSettingsPanel ref="reminderPanel" :settings="snapshot" />

      <footer><span>{{ dirty ? '有未保存修改' : '当前设置已同步' }}</span><button type="button" :disabled="!dirty || saving" @click="save">{{ saving ? '保存中…' : '保存通知设置' }}</button></footer>
    </template>
  </div>
</template>

<style scoped>
.draft-status { margin: 8px 16px 4px; font-size: var(--wao-font-help); color: var(--wao-warning-strong); }
[id^="notification-"] { scroll-margin-top: 20px; }
.notification-settings { max-width: 820px; display: grid; gap: 14px; padding-bottom: var(--wao-space-3); }
header { display: flex; align-items: center; gap: 16px; }
header > div { flex: 1; }
h1, h2, p { margin: 0; }
h1 { font-size: var(--wao-font-title); color: var(--wao-text); }
.save-state { color: var(--wao-text-3); font-size: var(--wao-font-caption); display: inline-flex; align-items: center; gap: 5px; }
.save-state.saved { color: var(--wao-success-strong); }
.policy-card { border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); overflow: hidden; }
.policy-head { padding: 13px 16px; display: flex; align-items: center; gap: 12px; }
.policy-head > div { flex: 1; }
.policy-head h2 { font-size: var(--wao-font-body); color: var(--wao-text); }
.scope-tag { padding: 2px 8px; border-radius: var(--wao-radius-pill); border: 1px solid var(--wao-line); background: var(--wao-bg-sub); color: var(--wao-text-3); font-size: var(--wao-font-caption); white-space: nowrap; }
.policy-row { min-height: 54px; padding: 8px 16px; border-top: 1px solid var(--wao-divider); display: flex; align-items: center; gap: 12px; }
.policy-row > span:first-child { flex: 1; min-width: 0; display: grid; gap: 2px; }
.policy-row b { font-size: var(--wao-font-body); color: var(--wao-text); }
.policy-row small { color: var(--wao-text-3); font-size: var(--wao-font-help); line-height: 1.45; }
.effective-state { margin: 0 16px 10px; padding: 9px 12px; border-radius: var(--wao-radius-control); display: flex; align-items: center; gap: 9px; color: var(--wao-success-strong); background: var(--wao-success-bg); }
.effective-state.quiet { color: var(--wao-warning-strong); background: var(--wao-warning-bg); }
.effective-state.off { color: var(--wao-text-2); background: var(--wao-bg-sub); }
.effective-state > span { display: grid; gap: 2px; }
.effective-state small { font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.quiet-row { padding: 10px 16px 14px; border-top: 1px solid var(--wao-divider); display: grid; gap: 10px; }
.quiet-row > label { display: flex; align-items: center; gap: 12px; }
.quiet-row > label > span:first-child { flex: 1; display: grid; gap: 2px; }
.quiet-row b { font-size: var(--wao-font-body); color: var(--wao-text); }
.quiet-row small { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.quiet-times { display: flex; align-items: center; gap: 8px; padding-left: 12px; color: var(--wao-text-2); }
.quiet-times small { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.quiet-times.disabled { opacity: .6; }
.quiet-times input { padding: 6px 8px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); color: var(--wao-text); background: var(--wao-bg-card); }
footer {
  position: sticky;
  bottom: 0;
  z-index: var(--wao-z-sticky, 20);
  padding: 12px 16px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
  display: flex;
  align-items: center;
  gap: 12px;
}
footer::before {
  content: '';
  position: absolute;
  left: -1px;
  right: -1px;
  bottom: calc(100% + 1px);
  height: 12px;
  pointer-events: none;
  background: linear-gradient(to top, var(--wao-bg-page), transparent);
}
footer::after {
  content: '';
  position: absolute;
  left: -1px;
  right: -1px;
  top: 100%;
  height: 6px;
  pointer-events: none;
  background: var(--wao-bg-page);
}
footer span { flex: 1; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
footer button { padding: 7px 14px; border: 0; border-radius: var(--wao-radius-control); background: var(--wao-primary); color: var(--wao-on-primary); cursor: pointer; }
footer button:hover:not(:disabled) { background: var(--wao-primary-hover); }
footer button:disabled { opacity: .5; cursor: default; }
.panel-state button, .inline-error button { padding: 6px 12px; border: 1px solid var(--wao-danger-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-danger-strong); cursor: pointer; }
.panel-state { min-height: 180px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); color: var(--wao-text-2); display: flex; align-items: center; justify-content: center; gap: 8px; }
.panel-state.error, .inline-error { color: var(--wao-danger-strong); }
.inline-error { padding: 9px 12px; border: 1px solid var(--wao-danger-line); border-radius: var(--wao-radius-control); background: var(--wao-danger-bg); display: flex; align-items: center; gap: 8px; }
.inline-error button { margin-left: auto; }
@media (max-width: 640px) { .policy-head { align-items: flex-start; } .policy-row { padding: 10px 12px; } }
</style>
