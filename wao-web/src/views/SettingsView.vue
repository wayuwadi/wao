<script setup lang="ts">
import PersonalAvatar from '@/components/chat/PersonalAvatar.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import LookupSettingsPanel from '@/components/settings/LookupSettingsPanel.vue'
import GlobalQuickShortcutsPanel from '@/components/settings/GlobalQuickShortcutsPanel.vue'
import MacAccountPanel from "@/components/settings/MacAccountPanel.vue"
import AgentMemoryPanel from '@/components/settings/AgentMemoryPanel.vue'
import DigitalProfileFacts from '@/components/settings/DigitalProfileFacts.vue'
import SettingsSearch from '@/components/settings/SettingsSearch.vue'
import NoteDiscoveryPreference from '@/components/notes/NoteDiscoveryPreference.vue'
import PageLayoutPreference from '@/components/settings/PageLayoutPreference.vue'
import AppIconPreference from '@/components/settings/AppIconPreference.vue'
import NotificationSoundPreference from '@/components/settings/NotificationSoundPreference.vue'
import PresenceBadge from '@/components/chat/PresenceBadge.vue'
import { usePresence } from '@/stores/presence'
import type { PresenceMode } from '@/api/presence'
import HomeDateReminderSettings from '@/components/settings/HomeDateReminderSettings.vue'
import DailyRitualsSettingsPanel from '@/components/settings/DailyRitualsSettingsPanel.vue'
import WeReadSettingsPanel from '@/components/settings/WeReadSettingsPanel.vue'
import HomeWaoTimeSettings from '@/components/home/HomeWaoTimeSettings.vue'
import WaoAboutPanel from '@/components/settings/WaoAboutPanel.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import TimeAnchorSettingsModal from '@/components/calendar/TimeAnchorSettingsModal.vue'
import { useTimeAnchorsStore } from '@/stores/timeAnchors'
import { summarizeTimeAnchorsMenuCaption } from '@/utils/timeAnchors'
import NoteAiSettingsForm from '@/components/notes/NoteAiSettingsForm.vue'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch, watchEffect } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { companionQuiet, setCompanionQuiet } from '@/composables/quietCompanions'
import { toast } from '@/composables/toast'
import { apiCreateAccount, updateEmailCredential, updateProfile, unlinkIdentity } from '@/api/auth'
import { startFeishuLogin } from '@/api/feishu'
import {
  fetchSiteInfo,
  saveSiteInfo,
  type SiteInfo,
} from '@/api/system'
import {
  usePreferenceStore,
  type Celebration,
  type ControlStyle,
  type WeekStart,
} from '@/stores/preferences'
import { useUiStore } from '@/stores/ui'
import AiAccountPanel from '@/components/settings/AiAccountPanel.vue'
import { DEVOPS_LINKS } from '@/config/quickLinks'
import WebPetSettingsPanel from '@/components/settings/WebPetSettingsPanel.vue'
import NotificationSettingsPanel from '@/components/settings/NotificationSettingsPanel.vue'
import TianrenNotificationSettingsPanel from '@/components/settings/TianrenNotificationSettingsPanel.vue'
import ProjectNotificationSettingsPanel from '@/components/settings/ProjectNotificationSettingsPanel.vue'
import { useTheme, type ThemeMode } from '@/composables/theme'
import { useWaoTimeGlobal } from '@/composables/waoTimeGlobal'
import { SETTINGS_CATEGORIES, SETTINGS_SECTIONS, SETTINGS_ENTRIES, isSettingsSection, settingsDestination, normalizeSettingsTab, settingsCategory } from '@/utils/settingsNavigation'
import { desktopHost } from '@/utils/desktopHost'

const presence = usePresence()
const session = useSessionStore()
const theme = useTheme()
const waoTime = useWaoTimeGlobal()
const waoTimeSettingsOpen = ref(false)
const timeAnchors = useTimeAnchorsStore()
const timeAnchorsModalOpen = ref(false)
const timeAnchorsSummary = computed(() =>
  summarizeTimeAnchorsMenuCaption(timeAnchors.config, timeAnchors.loadError, timeAnchors.loading),
)
onMounted(() => {
  void timeAnchors.load()
})
const preferences = usePreferenceStore()
const ui = useUiStore()
const router = useRouter()
const route = useRoute()
const webPetPanel = ref<{ confirmLeave: () => boolean | Promise<boolean> } | null>(null)
const tianrenNotificationPanel = ref<{ confirmLeave: () => boolean | Promise<boolean> } | null>(null)
const notificationSettingsPanel = ref<{ confirmLeave: () => boolean | Promise<boolean> } | null>(null)
const discoveryPanel = ref<{ confirmLeave: () => boolean | Promise<boolean> } | null>(null)
const agentMemoryPanel = ref<{ confirmLeave: () => boolean | Promise<boolean> } | null>(null)
const homeDateSettings = ref<{ confirmLeave: () => boolean | Promise<boolean> } | null>(null)

const desktop = desktopHost()
const hasDesktopSettings = !!desktop?.details
const categories = SETTINGS_CATEGORIES.filter(item => hasDesktopSettings || item.id !== 'desktop')
const sections = SETTINGS_SECTIONS.filter(item => hasDesktopSettings || item.id !== 'desktop')
function resolveTab(value: unknown, hash: string) {
  const id = normalizeSettingsTab(value, hash)
  return id === 'desktop' && !hasDesktopSettings ? 'personal' : id
}
const tab = ref(resolveTab(route.query.tab, route.hash))
const category = computed(() => settingsCategory(tab.value))
const categoryInfo = computed(() => SETTINGS_CATEGORIES.find(item => item.id === category.value)!)
const overview = computed(() => isSettingsSection(tab.value))
const pane = ref<HTMLElement>()
const noteAi = ref<InstanceType<typeof NoteAiSettingsForm>>()
let positionedAt: number | undefined
const search = ref<InstanceType<typeof SettingsSearch>>()
const visibleSection = ref(category.value)
const activeItem = computed(() => overview.value ? visibleSection.value : category.value)
let skipWebhookRouteGuardOnce = false

function locate(target?: string) {
  const container = pane.value
  if (!container) return
  visibleSection.value = category.value
  const section = container.querySelector<HTMLElement>('[data-section="' + tab.value + '"]')
  let field = target ? container.querySelector<HTMLElement>('[data-field="' + target + '"]') : null
  if (target && !field && tab.value === 'notes') {
    noteAi.value?.selectSection(target === 'note-capabilities' ? 'capabilities' : target)
    field = container.querySelector('.note-ai-defaults-preferences')
  }
  if (field instanceof HTMLDetailsElement) field.open = true
  // 靠近分区开头的设置保留标题和上下文。
  const nearHeading = section && field && field.getBoundingClientRect().top - section.getBoundingClientRect().top < 110
  const element = nearHeading ? section : field ?? section
  container.scrollTop = element
    ? container.scrollTop + element.getBoundingClientRect().top - container.getBoundingClientRect().top - 24
    : 0
  positionedAt = container.scrollTop
  if (field) {
    field.tabIndex = -1
    field.focus({ preventScroll: true })
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      field.animate?.([{ backgroundColor: 'var(--wao-primary-soft)' }, { backgroundColor: 'transparent' }], { duration: 1500 })
    }
  }
}

// 直达链接定位完成前，布局回流导致的 scrollTop=0 滚动事件不得把目录高亮改回第一个分区。
let userScrolled = false
function markUserScroll() { userScrolled = true }
function nextFrames(count = 2) {
  return new Promise<void>(resolve => {
    const step = (left: number) => requestAnimationFrame(() => (left <= 1 ? resolve() : step(left - 1)))
    step(count)
  })
}
async function locateAfterLayout(target?: string) {
  userScrolled = false
  await nextTick()
  await nextFrames(2)
  locate(target)
  // 子面板异步撑开高度后再对齐一次；用户已操作则不抢滚动。
  await new Promise(resolve => setTimeout(resolve, 350))
  if (!userScrolled && pane.value) locate(target)
}

function syncSection() {
  const container = pane.value
  if (!overview.value || !container?.clientHeight) return
  if (!userScrolled && container.scrollTop <= 0) return
  // 页面末端可能有多个分区同时可见，保留点击选择，直到用户再次滚动。
  if (positionedAt === container.scrollTop) return
  positionedAt = undefined
  const threshold = container.getBoundingClientRect().top + 40
  const atBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 1
  const elements = Array.from(container.querySelectorAll<HTMLElement>('[data-section]'))
  const current = atBottom ? elements[elements.length - 1] : elements.reverse().find(item => item.getBoundingClientRect().top <= threshold)
  if (current?.dataset.section) visibleSection.value = current.dataset.section
}

watch(activeItem, () => {
  pane.value?.parentElement?.querySelector<HTMLElement>('.snav-item.on')?.scrollIntoView?.({ block: 'nearest' })
}, { flush: 'post' })

onMounted(() => {
  const initialField = typeof route.query.field === 'string' ? route.query.field : undefined
  void locateAfterLayout(initialField)
})
watch([tab, () => route.query.field], ([, field]) => {
  locate(typeof field === 'string' ? field : undefined)
}, { flush: 'post' })

async function selectTab(id: string) {
  if (id.startsWith('mac-') && desktop?.details) {
    search.value?.reset()
    desktop.details(id)
    return
  }
  const { tab: next, target } = settingsDestination(id)
  if (next === 'capabilities') { void router.push('/capabilities'); return }
  if (next === 'jenkins') { window.open(DEVOPS_LINKS.find(link => link.id === 'wao-jenkins')!.url, '_blank', 'noopener,noreferrer'); return }
  if (next === 'webhook') {
    void router.push({ path: '/capabilities', query: { area: 'bots' } })
    return
  }
  if (next !== tab.value || route.hash) {
    const failure = await router.replace({ query: { ...route.query, tab: next === 'personal' ? undefined : next }, hash: '' })
    await nextTick()
    if (failure || tab.value !== next) return
  }
  search.value?.reset()
  await nextTick()
  locate(target)
}

async function selectMobile(event: Event) {
  const select = event.target as HTMLSelectElement
  await selectTab(select.value)
  select.value = activeItem.value
}

watch(() => [route.query.tab, route.hash] as const, ([value, hash]) => {
  tab.value = resolveTab(value, hash)
})

const removeWebhookRouteGuard = router.beforeEach((to, from) => {
  if (skipWebhookRouteGuardOnce) {
    skipWebhookRouteGuardOnce = false
    return true
  }
  // 同一连续页面内的定位不会卸载表单，离开页面或切换编辑器时才检查草稿。
  if (to.path === from.path && overview.value && isSettingsSection(resolveTab(to.query.tab, to.hash))) return true
  return confirmCurrentSettings()
})
async function confirmCurrentSettings(): Promise<boolean> {
  if (tab.value === 'agent-memories' && agentMemoryPanel.value && !(await agentMemoryPanel.value.confirmLeave())) return false
  if (overview.value && homeDateSettings.value && !(await homeDateSettings.value.confirmLeave())) return false
  if (tab.value === 'tianren-notifications' && tianrenNotificationPanel.value && !(await tianrenNotificationPanel.value.confirmLeave())) return false
  if (tab.value === 'notification-policy' && notificationSettingsPanel.value
      && !(await notificationSettingsPanel.value.confirmLeave())) return false
  if (tab.value === 'pet' && webPetPanel.value && !(await webPetPanel.value.confirmLeave())) return false
  if (tab.value === 'notes' && discoveryPanel.value && !(await discoveryPanel.value.confirmLeave())) return false
  return true
}
onUnmounted(() => {
  removeWebhookRouteGuard()
  window.removeEventListener('keydown', onMemberCreateKeydown)
})
const accountForm = reactive({ email: '', currentPassword: '', newPassword: '' })
const profileForm = reactive({ name: '', initial: '' })
const accountBusy = ref(false)
const identities = computed(() => session.account?.identities ?? [])
const providerNames: Record<string, string> = { email: '邮箱密码', feishu: '飞书' }
const hasIdentity = (provider: string) => identities.value.some((identity) => identity.provider === provider)
const emailIdentity = computed(() => identities.value.find((identity) => identity.provider === 'email'))
const joinedAt = computed(() => {
  if (!session.account?.createdAt) return '—'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long' }).format(new Date(session.account.createdAt))
})

watchEffect(() => {
  if (!profileForm.name) profileForm.name = session.currentUser.name
  if (!profileForm.initial) profileForm.initial = session.currentUser.initial
  if (!accountForm.email && emailIdentity.value?.email) accountForm.email = emailIdentity.value.email
})

const orgMembers = computed(() =>
  session.members.map((m) => ({
    name: m.name, initial: m.initial, color: m.color, role: m.role,
    roleBg: m.role === '管理员' ? 'var(--wao-bg-hover-2)' : 'var(--wao-bg-sub-2)',
    roleColor: m.role === '管理员' ? 'var(--wao-text)' : 'var(--wao-text-3)',
    meTag: m.id === session.currentUser.id ? '（我）' : '',
  })),
)

const THEME_LABELS: Record<ThemeMode, string> = {
  light: '明亮',
  dark: '深色',
  system: '跟随系统',
}

const CONTROL_STYLE_OPTIONS: Array<{ value: ControlStyle; name: string; desc: string }> = [
  { value: 'system', name: '系统默认', desc: '当前跟随极简风格，以后可随系统设计升级' },
  { value: 'minimal', name: '极简风格', desc: '收起可从选中值判断的标签，适合窄屏和紧凑卡片' },
  { value: 'detailed', name: '详细风格', desc: '始终显示控件的用途标签' },
]
const controlStyleForm = ref<ControlStyle>('system')
const controlStyleSaving = ref(false)
const controlStyleError = ref('')
const lastControlStyleAttempt = ref<ControlStyle>('system')
const personalPreferenceForm = reactive<{ weekStart: WeekStart; celebration: Celebration }>({
  weekStart: '周一',
  celebration: '细腻纸屑',
})
const personalPreferenceSaving = ref<'weekStart' | 'celebration' | ''>('')
const personalPreferenceError = ref('')
const lastPersonalPreferenceAttempt = ref<{ key: 'weekStart' | 'celebration'; value: WeekStart | Celebration } | null>(null)

watch(
  [() => preferences.loaded, () => preferences.controlStyle],
  ([loaded, style]) => {
    if (!loaded || controlStyleSaving.value) return
    controlStyleForm.value = style
  },
  { immediate: true },
)

watch(
  [() => preferences.loaded, () => preferences.weekStart, () => preferences.celebration],
  ([loaded, weekStart, celebration]) => {
    if (!loaded || personalPreferenceSaving.value) return
    personalPreferenceForm.weekStart = weekStart
    personalPreferenceForm.celebration = celebration
  },
  { immediate: true },
)

async function reloadPreferences() {
  controlStyleError.value = ''
  personalPreferenceError.value = ''
  await preferences.load(true)
}

async function savePersonalPreference(
  key: 'weekStart' | 'celebration',
  value: WeekStart | Celebration,
) {
  if (personalPreferenceSaving.value) return
  lastPersonalPreferenceAttempt.value = { key, value }
  personalPreferenceSaving.value = key
  personalPreferenceError.value = ''
  try {
    if (key === 'weekStart') {
      await preferences.setWeekStart(value as WeekStart)
      personalPreferenceForm.weekStart = preferences.weekStart
      toast('每周起始日已保存并应用到日程', 'ri-calendar-check-line')
    } else {
      await preferences.setCelebration(value as Celebration)
      personalPreferenceForm.celebration = preferences.celebration
      if (value !== '关闭') ui.celebrate(value)
      toast(value === '关闭' ? '庆祝动画已关闭' : '庆祝动画已保存', 'ri-checkbox-circle-line')
    }
  } catch (error) {
    personalPreferenceForm.weekStart = preferences.weekStart
    personalPreferenceForm.celebration = preferences.celebration
    personalPreferenceError.value = error instanceof Error ? error.message : '个人偏好保存失败'
  } finally {
    personalPreferenceSaving.value = ''
  }
}

function retryPersonalPreference() {
  const attempt = lastPersonalPreferenceAttempt.value
  if (attempt) void savePersonalPreference(attempt.key, attempt.value)
}

async function saveControlStyle(style: ControlStyle) {
  if (controlStyleSaving.value) return
  lastControlStyleAttempt.value = style
  controlStyleForm.value = style
  controlStyleSaving.value = true
  controlStyleError.value = ''
  try {
    await preferences.setControlStyle(style)
    toast('界面控件风格已保存', 'ri-checkbox-circle-line')
  } catch (error) {
    controlStyleForm.value = preferences.controlStyle
    controlStyleError.value = error instanceof Error ? error.message : '界面控件风格保存失败'
  } finally {
    controlStyleSaving.value = false
  }
}

const canManageMembers = computed(() => ['管理员', '超级管理员'].includes(session.currentUser.role))
const accountCreateOpen = ref(false)
const accountCreateForm = reactive({ name: '', email: '', password: '' })
const accountCreateBusy = ref(false)
const accountCreateError = ref('')
const memberNameInput = ref<HTMLInputElement | null>(null)
const memberCreateTrigger = ref<HTMLButtonElement | null>(null)

function onMemberCreateKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  closeAccountCreate()
}

watch(accountCreateOpen, (open, prev) => {
  if (open && !prev) {
    window.addEventListener('keydown', onMemberCreateKeydown)
    void nextTick(() => memberNameInput.value?.focus())
  } else if (!open && prev) {
    window.removeEventListener('keydown', onMemberCreateKeydown)
  }
})

function closeAccountCreate(force = false) {
  if (accountCreateBusy.value && !force) return
  const shouldRestoreFocus = accountCreateOpen.value
  accountCreateOpen.value = false
  accountCreateError.value = ''
  accountCreateForm.name = ''
  accountCreateForm.email = ''
  accountCreateForm.password = ''
  if (shouldRestoreFocus) {
    void nextTick(() => memberCreateTrigger.value?.focus())
  }
}

async function createMemberAccount() {
  if (accountCreateBusy.value) return
  accountCreateBusy.value = true
  accountCreateError.value = ''
  try {
    await apiCreateAccount(accountCreateForm.name, accountCreateForm.email, accountCreateForm.password)
    await session.refreshDirectory()
    const memberName = accountCreateForm.name
    closeAccountCreate(true)
    toast(`已创建成员账号「${memberName}」`, 'ri-user-add-line')
  } catch (error) {
    accountCreateError.value = error instanceof Error ? error.message : '成员账号创建失败'
  } finally {
    accountCreateBusy.value = false
  }
}

const site = reactive<SiteInfo>({ siteName: '', description: '', icpNumber: '', icpUrl: '' })
const siteLoaded = ref(false)
const siteBusy = ref(false)

async function loadSiteInfo() {
  try {
    Object.assign(site, await fetchSiteInfo())
    siteLoaded.value = true
  } catch (error) {
    toast(error instanceof Error ? error.message : '读取网站信息失败')
  }
}
async function saveSiteInformation() {
  siteBusy.value = true
  try {
    Object.assign(site, await saveSiteInfo({ ...site }))
    toast('网站信息与备案信息已保存', 'ri-check-line')
  } catch (error) { toast(error instanceof Error ? error.message : '保存失败') }
  finally { siteBusy.value = false }
}

watch(tab, (t) => {
  if (t === 'webhook') void router.replace({ path: '/capabilities', query: { area: 'bots' } })
  if (t === 'site' && !siteLoaded.value) loadSiteInfo()

}, { immediate: true })
async function logout() {
  if (!(await confirmCurrentSettings())) return
  try { await session.logout() }
  catch (cause) {
    toast(cause instanceof Error ? cause.message : '退出失败，请先保存当前修改', 'ri-error-warning-line')
    return
  }
  skipWebhookRouteGuardOnce = true
  await router.push(desktop ? '/login' : '/')
}
async function saveEmailCredential() {
  accountBusy.value = true
  try {
    session.accept(await updateEmailCredential(accountForm.email, accountForm.currentPassword, accountForm.newPassword))
    accountForm.currentPassword = ''
    accountForm.newPassword = ''
    toast('邮箱与密码已更新', 'ri-shield-check-line')
  } catch (error) { toast(error instanceof Error ? error.message : '更新失败') }
  finally { accountBusy.value = false }
}
async function saveProfile() {
  accountBusy.value = true
  try {
    session.accept(await updateProfile(profileForm.name, profileForm.initial))
    await session.refreshDirectory()
    toast('成员资料已保存到服务器', 'ri-user-smile-line')
  } catch (error) { toast(error instanceof Error ? error.message : '资料保存失败') }
  finally { accountBusy.value = false }
}
async function unlink(provider: string) {
  accountBusy.value = true
  try { session.accept(await unlinkIdentity(provider)); toast(`已解绑${providerNames[provider] ?? provider}`) }
  catch (error) { toast(error instanceof Error ? error.message : '解绑失败') }
  finally { accountBusy.value = false }
}
async function bindFeishu() {
  try { await startFeishuLogin('link') }
  catch (error) { toast(error instanceof Error ? error.message : '飞书登录暂不可用') }
}
</script>

<template>
  <div class="settings wao-page-frame bounded-workspace">
    <nav class="snav" aria-label="设置分类">
      <h1 class="snav-title" data-tauri-drag-region>设置</h1>
      <SettingsSearch ref="search" :desktop="hasDesktopSettings" :current-tab="tab" @navigate="selectTab" />
      <select class="mobile-directory value-select" aria-label="选择设置分类" :value="activeItem"
        @change="selectMobile">
        <option v-for="item in categories" :key="item.id" :value="item.id">{{ item.label }}</option>
      </select>
      <div class="snav-items">
        <button v-for="item in categories" :key="item.id" type="button" class="snav-item"
          :class="{ on: activeItem === item.id, divider: item.id === 'lookup' || item.id === 'about' }"
          :aria-current="activeItem === item.id ? 'page' : undefined" @click="selectTab(item.id)">
          <i :class="item.icon" aria-hidden="true"></i>{{ item.label }}
        </button>
      </div>
      <button type="button" class="logout" @click="logout"><i class="ri-logout-box-r-line"></i>退出登录</button>
    </nav>

    <div ref="pane" class="spane" @scroll.passive="syncSection" @wheel.passive="markUserScroll" @touchstart.passive="markUserScroll" @pointerdown="markUserScroll" @keydown="markUserScroll">
      <div class="scontent" :class="{ 'content-wide': overview || ['members', 'ai-accounts'].includes(tab) }">
        <button v-if="tab !== category" class="settings-back" @click="selectTab(category)"><i class="ri-arrow-left-line"></i>返回{{ categoryInfo.label }}</button>
        <!-- 组织与成员 -->
        <template v-if="tab === 'about'">
          <WaoAboutPanel />
        </template>
        <template v-else-if="tab === 'members'">
          <div class="s-h1">组织与成员</div>
          <div class="card org">
            <div class="org-badge">W</div>
            <div class="org-main">
              <div class="org-name">{{ session.org.name }}</div>
              <div class="org-sub">组织 ID：{{ session.org.id }} · {{ session.org.memberCount }} 名真实成员</div>
            </div>
            <span class="org-tag">当前组织</span>
          </div>
          <div class="card">
            <div class="card-row">
              <div class="card-title">成员</div>
              <div class="spacer"></div>
              <button
                v-if="canManageMembers"
                ref="memberCreateTrigger"
                class="btn-primary sm"
                type="button"
                @click="accountCreateOpen = !accountCreateOpen"
              ><i class="ri-user-add-line"></i>新建成员账号</button>
            </div>
            <form
              v-if="accountCreateOpen"
              class="credential-form member-account-form"
              @submit.prevent="createMemberAccount"
              @keydown.esc.stop.prevent="closeAccountCreate()"
            >
              <input ref="memberNameInput" v-model.trim="accountCreateForm.name" maxlength="64" required placeholder="成员姓名" />
              <input v-model.trim="accountCreateForm.email" type="email" autocomplete="off" required placeholder="登录邮箱" />
              <input v-model="accountCreateForm.password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required placeholder="初始密码（至少 8 位）" />
              <div class="member-account-actions">
                <button type="button" class="btn-ghost" :disabled="accountCreateBusy" @click="closeAccountCreate()">取消</button>
                <button class="btn-primary" :disabled="accountCreateBusy">{{ accountCreateBusy ? '创建中…' : '创建账号' }}</button>
              </div>
              <div v-if="accountCreateError" class="form-error" role="alert">{{ accountCreateError }}</div>
            </form>
            <div v-for="(m, i) in orgMembers" :key="i" class="mem-row">
              <span class="mem-av" :style="{ background: m.color }">{{ m.initial }}</span>
              <span class="mem-name">{{ m.name }}<span class="me-tag">{{ m.meTag }}</span></span>
              <span class="mem-role" :style="{ background: m.roleBg, color: m.roleColor }">{{ m.role }}</span>
            </div>
          </div>
        </template>

        <!-- 系统 · 网站信息与备案 -->
        <template v-else-if="tab === 'site'">
          <div class="s-h1">网站信息 · 备案</div>
          <div class="card">
            <div class="card-row wrap">
              <div class="card-title">公开展示信息</div>
            </div>
            <form class="site-form" @submit.prevent="saveSiteInformation">
              <label><span>网站名称</span><input v-model.trim="site.siteName" maxlength="64" required placeholder="例如 WAO Life OS" /></label>
              <label><span>网站简介</span><input v-model.trim="site.description" maxlength="160" placeholder="一句话介绍网站用途" /></label>
              <label><span>ICP备案号</span><input v-model.trim="site.icpNumber" maxlength="64" required placeholder="例如 豫ICP备XXXXXXXX号-X" /></label>
              <label><span>备案查询链接</span><input v-model.trim="site.icpUrl" type="url" maxlength="255" required placeholder="https://beian.miit.gov.cn" /></label>
              <div class="site-actions"><button class="btn-primary" :disabled="siteBusy">{{ siteBusy ? '保存中…' : '保存并更新页脚' }}</button></div>
            </form>
            <div class="filing-preview">
              <span class="preview-label">页脚预览</span>
              <span>© {{ new Date().getFullYear() }} {{ site.siteName || '网站名称' }}</span>
              <span v-if="site.description">· {{ site.description }}</span>
              <a v-if="site.icpNumber" :href="site.icpUrl || undefined" target="_blank" rel="noopener noreferrer">· {{ site.icpNumber }}</a>
            </div>
          </div>
        </template>

        <!-- 通知按来源分开，继续复用原面板与保存边界。 -->
        <LookupSettingsPanel v-else-if="tab === 'lookup'" :key="session.readOwner" :owner="session.readOwner" />
        <NotificationSettingsPanel v-else-if="tab === 'notification-policy'" ref="notificationSettingsPanel" />
        <ProjectNotificationSettingsPanel v-else-if="tab === 'project-notifications'" />
        <TianrenNotificationSettingsPanel v-else-if="tab === 'tianren-notifications'" ref="tianrenNotificationPanel" />


        <!-- 系统 · 通用 Webhook 配置 -->
        <template v-else-if="tab === 'webhook'">
          <p>正在前往能力中心的机器人管理…</p>
        </template>


        <!-- 系统 · AI 账号 -->
        <template v-else-if="tab === 'ai-accounts'">
          <AiAccountPanel v-if="session.readOwner" :key="session.readOwner" :owner="session.readOwner" />
        </template>

        <!-- 个人资料 -->
        <AgentMemoryPanel v-else-if="tab === 'agent-memories' && session.userId" :key="session.userId" :member-id="session.userId" ref="agentMemoryPanel" />
        <template v-else-if="tab === 'profile'">
          <div class="s-h1">个人资料</div>
          <div class="card">
            <div class="profile-head">
              <PersonalAvatar :key="session.userId" />
              <div class="p-main">
                <div class="p-name">{{ session.currentUser.name }}</div>
                <div class="p-sub">{{ session.currentUser.role }} · {{ session.org.name }}</div>
              </div>
            </div>
            <form class="credential-form profile-form" @submit.prevent="saveProfile">
              <input v-model.trim="profileForm.name" maxlength="64" required placeholder="成员名称" />
              <input v-model.trim="profileForm.initial" maxlength="4" required placeholder="头像文字" />
              <button class="btn-primary" :disabled="accountBusy">保存资料</button>
            </form>
            <DigitalProfileFacts :key="session.userId" />
            <div class="kv-list bordered">
              <div class="kv"><span class="kv-k w76">飞书绑定</span><span class="kv-v" :class="{ ok: hasIdentity('feishu') }"><i :class="hasIdentity('feishu') ? 'ri-checkbox-circle-fill' : 'ri-close-circle-line'"></i>{{ hasIdentity('feishu') ? '已绑定 · 扫码登录可用' : '尚未绑定' }}</span></div>
              <div class="kv"><span class="kv-k w76">邮箱</span><span class="kv-v">{{ emailIdentity?.email || '尚未设置' }}</span></div>
              <div class="kv"><span class="kv-k w76">加入时间</span><span class="kv-v">{{ joinedAt }}</span></div>
            </div>
          </div>
        </template>

        <!-- 账号与登录 -->
        <template v-else-if="tab === 'account'">
          <div class="s-h1">账号与登录</div>
          <MacAccountPanel data-field="backup" :key="session.userId" />
          <div class="card">
            <div class="card-title">已绑定的登录方式</div>
            <div v-for="identity in identities" :key="identity.provider" class="mem-row">
              <span class="identity-icon"><i :class="identity.provider === 'feishu' ? 'ri-feishu-line' : 'ri-mail-line'"></i></span>
              <span class="mem-name">{{ providerNames[identity.provider] ?? identity.provider }}<span class="dim">{{ identity.email || identity.displayName }}</span></span>
              <button class="revoke" :disabled="identities.length === 1 || accountBusy" @click="unlink(identity.provider)">解绑</button>
            </div>
            <div class="hint">至少保留一种登录方式。新绑定的飞书或邮箱都会进入当前的 {{ session.currentUser.name }} 账号。</div>
          </div>
          <div class="card">
            <div class="card-title">绑定第三方账号</div>
            <div class="bind-actions">
              <button v-if="!hasIdentity('feishu')" class="btn-ghost" @click="bindFeishu"><i class="ri-feishu-line"></i>绑定飞书</button>
            </div>
          </div>
          <div class="card" data-field="reactions">
            <div class="card-title">飞书个人表情</div>
            <div class="hint">让提醒上的「做到了 / 没做到」以你本人的表情回复显示。首次使用需本人授权，不会另发群消息。</div>
            <a class="btn-ghost" href="/api/auth/feishu/reactions">授权个人表情</a>
          </div>
          <div class="card" data-field="credentials">
            <div class="card-title">设置邮箱与密码</div>
            <form class="credential-form" @submit.prevent="saveEmailCredential">
              <input v-model.trim="accountForm.email" type="email" autocomplete="email" required placeholder="登录邮箱" />
              <input v-model="accountForm.currentPassword" type="password" autocomplete="current-password" placeholder="当前密码（首次设置可留空）" />
              <input v-model="accountForm.newPassword" type="password" autocomplete="new-password" minlength="8" required placeholder="新密码（至少 8 位）" />
              <button class="btn-primary" :disabled="accountBusy">保存</button>
            </form>
          </div>
        </template>

        <!-- 当前成员的网页宠物偏好 -->
        <template v-else-if="tab === 'pet'">
          <WebPetSettingsPanel :key="session.userId" ref="webPetPanel" />
        </template>

        <template v-else-if="overview">
          <section v-for="section in sections" :key="section.id" class="settings-section"
            :data-section="section.id" :aria-label="section.label">
            <h2 class="s-h1">{{ section.label }}</h2>
            <template v-if="section.id === 'personal'">
              <button class="settings-entry identity" aria-label="编辑个人资料" @click="selectTab('profile')">
                <span class="initial">{{ session.currentUser.initial }}</span>
                <span><strong>{{ session.currentUser.name }}</strong><small>{{ emailIdentity?.email || session.org.name }}</small></span>
                <span class="edit-profile">编辑个人资料</span><i class="ri-arrow-right-s-line"></i>
              </button>
              <div v-if="session.account?.accountId !== 'local'" data-field="presence" class="pref-row presence-settings">
                <div class="pref-main">
                  <label class="pref-name" for="presence-mode">在线状态</label>
                  <PresenceBadge v-if="presence.policy?.mode !== 'HIDDEN' && presence.current" :state="presence.current" />
                  <div class="pref-desc">仅已有私聊的对方可见。按 Mac 最近操作和手机端 WAO 前台连接判断，不共享按键内容和应用名称。</div>
                  <div v-if="presence.error" class="preference-error" role="alert">{{ presence.error }}
                    <button type="button" class="btn-ghost sm" @click="presence.retry">重新读取</button>
                  </div>
                </div>
                <WaoSelect
                  id="presence-mode"
                  class="settings-select"
                  size="compact"
                  :disabled="!presence.policy || presence.saving"
                  :model-value="presence.policy?.mode ?? ''"
                  :placeholder="presence.error ? '暂不可用' : '读取中…'"
                  :options="[
                    { value: 'FULL', label: 'WAO 和电脑活跃状态' },
                    { value: 'WAO', label: '仅 WAO 活跃状态' },
                    { value: 'ONLINE', label: '仅在线或离线' },
                    { value: 'HIDDEN', label: '隐藏状态' },
                  ]"
                  align="end"
                  aria-label="在线状态"
                  @change="presence.save($event as PresenceMode)"
                />
              </div>
            </template>
            <template v-else-if="section.id === 'common'">
              <div data-field="theme">
                <h3 class="pref-name">主题模式</h3>
                <div class="theme-options" role="group" aria-label="主题模式">
                  <button v-for="(label, mode) in THEME_LABELS" :key="mode" type="button" :aria-pressed="theme.mode.value === mode"
                    @click="theme.setTheme(mode)">
                    <span class="theme-preview" aria-hidden="true">
                      <span v-if="mode !== 'dark'" data-wao-theme="light"></span>
                      <span v-if="mode !== 'light'" data-wao-theme="dark"></span>
                    </span>
                    <span class="theme-caption"><i aria-hidden="true" :class="theme.mode.value === mode ? 'ri-radio-button-line' : 'ri-checkbox-blank-circle-line'"></i>{{ label }}</span>
                  </button>
                </div>
              </div>
              <div class="pref-row" data-field="surface">
                <div class="pref-main"><label class="pref-name" for="surface-theme">工作区底色</label><div class="pref-desc">主题与底色在当前设备上立即生效。</div></div>
                <WaoSelect id="surface-theme" v-model="theme.surface.value" class="settings-select" size="compact" align="end" aria-label="工作区底色" :options="[{ value: 'mist', label: '雾蓝灰' }, { value: 'neutral', label: '中性灰' }]" />
              </div>
              <AppIconPreference data-field="app-icon" />
              <div class="pref-row" data-field="wao-time">
                <div class="pref-main">
                  <div class="pref-name">娃与娃Time · 夜幕赛博</div>
                  <div class="pref-desc">{{ waoTime.statusSummary.value }}。激活期间主动切换上方主题模式将自动暂停今晚覆盖。</div>
                </div>
                <div class="settings-wao-time-actions">
                  <button
                    type="button"
                    class="value-btn"
                    @click="waoTime.globalCyberActive.value && waoTime.manualOverride.value?.mode !== 'force-on' ? waoTime.pauseCurrentWindow() : waoTime.manualOverride.value?.mode === 'force-on' ? waoTime.clearOverride() : waoTime.previewCyber()"
                  >
                    {{
                      waoTime.manualOverride.value?.mode === 'force-on'
                        ? '退出预览'
                        : waoTime.globalCyberActive.value
                          ? '暂回日间'
                          : '预览效果'
                    }}
                  </button>
                  <button type="button" class="value-btn" @click="waoTimeSettingsOpen = true">时段设置</button>
                </div>
              </div>
              <HomeWaoTimeSettings
                :open="waoTimeSettingsOpen"
                :previewing="waoTime.manualOverride.value?.mode === 'force-on'"
                @close="waoTimeSettingsOpen = false"
                @toggle-preview="() => { waoTime.togglePreview(); waoTimeSettingsOpen = false }"
              />
              <PageLayoutPreference :key="session.userId" data-field="layout" />
              <div class="control-style-preferences" data-field="controls">
                <div class="card-row wrap">
                  <div>
                    <div class="card-title">界面控件风格</div>
                    <div class="pref-desc">按当前成员跨设备保存，不会改变功能和已选数据。</div>
                  </div>
                  <span v-if="controlStyleSaving" class="connected"><span class="c-dot"></span>保存中…</span>
                  <span v-else-if="preferences.loaded && !preferences.loadError && !controlStyleError" class="connected"><span class="c-dot"></span>已保存</span>
                </div>
                <div v-if="preferences.loadError" class="preference-error" role="alert">
                  <span>{{ preferences.loadError }}</span>
                  <button type="button" class="btn-ghost sm" :disabled="preferences.loading" @click="reloadPreferences">
                    {{ preferences.loading ? '重新读取中…' : '重新读取' }}
                  </button>
                </div>
                <div v-else-if="preferences.loading || !preferences.loaded" class="preference-loading" aria-busy="true"></div>
                <template v-else>
                  <div class="control-style-options" role="radiogroup" aria-label="界面控件风格">
                    <button
                      v-for="option in CONTROL_STYLE_OPTIONS"
                      :key="option.value"
                      type="button"
                      role="radio"
                      :aria-checked="controlStyleForm === option.value"
                      :class="{ on: controlStyleForm === option.value }"
                      :disabled="controlStyleSaving"
                      @click="saveControlStyle(option.value)"
                    >
                      <i :class="controlStyleForm === option.value ? 'ri-radio-button-line' : 'ri-checkbox-blank-circle-line'"></i>
                      <span><b>{{ option.name }}</b><small>{{ option.desc }}</small></span>
                    </button>
                  </div>
                  <div v-if="controlStyleError" class="preference-error control-style-save-error" role="alert">
                    <span>{{ controlStyleError }}，已保留原有风格。</span>
                    <button type="button" class="btn-ghost sm" @click="saveControlStyle(lastControlStyleAttempt)">重试保存</button>
                  </div>
                </template>
              </div>

              <NotificationSoundPreference data-field="notification-sound" />
              <p class="pref-desc language-boundary">界面当前仅提供完整的简体中文版本。</p>
            </template>
            <template v-else-if="section.id === 'appearance'">
              <div class="pref-row" data-field="quiet">
                <div class="pref-main"><div class="pref-name">安静陪伴</div><div class="pref-desc">本次会话暂停伙伴动作和主动回应，保留操作结果提示。</div></div>
                <button class="value-btn" type="button" role="switch" aria-label="安静陪伴" :aria-checked="companionQuiet" @click="setCompanionQuiet(!companionQuiet)">{{ companionQuiet ? '已开启' : '已关闭' }}</button>
              </div>
              <div class="pref-row" data-field="celebration">
                <div class="pref-main">
                  <div class="pref-name">庆祝动画</div>
                  <div class="pref-desc">创建任务或项目、完成任务时播放。跨设备保存，开启后立即预览。</div>
                </div>
                <WaoSelect
                  v-model="personalPreferenceForm.celebration"
                  class="settings-select"
                  size="compact"
                  align="end"
                  aria-label="庆祝动画"
                  :disabled="!!personalPreferenceSaving || preferences.loading || !preferences.loaded || !!preferences.loadError"
                  :options="[{ value: '细腻纸屑', label: '细腻纸屑' }, { value: '关闭', label: '关闭' }]"
                  @change="savePersonalPreference('celebration', $event as Celebration)"
                />
                <span v-if="personalPreferenceSaving === 'celebration'" class="row-saving">保存中…</span>
              </div>
            </template>
            <template v-else-if="section.id === 'calendar'">
              <div class="pref-row" data-field="week-start">
                <div class="pref-main">
                  <div class="pref-name">每周起始日</div>
                  <div class="pref-desc">按当前成员跨设备保存，立即影响日程与「本周」分组。</div>
                </div>
                <WaoSelect
                  v-model="personalPreferenceForm.weekStart"
                  class="settings-select"
                  size="compact"
                  align="end"
                  aria-label="每周起始日"
                  :disabled="!!personalPreferenceSaving || preferences.loading || !preferences.loaded || !!preferences.loadError"
                  :options="[{ value: '周一', label: '周一' }, { value: '周日', label: '周日' }]"
                  @change="savePersonalPreference('weekStart', $event as WeekStart)"
                />
                <span v-if="personalPreferenceSaving === 'weekStart'" class="row-saving">保存中…</span>
              </div>
              <div class="pref-row" data-field="time-anchors">
                <div class="pref-main">
                  <div class="pref-name">个人时间锚点</div>
                  <div class="pref-desc">在日程日/周时间轴叠加弱感知时刻标尺（如最晚出门、下班 DDL），仅本人可见。{{ timeAnchorsSummary ? `当前：${timeAnchorsSummary}` : '' }}</div>
                </div>
                <WaoButton variant="secondary" size="small" @click="timeAnchorsModalOpen = true">管理时间锚点</WaoButton>
              </div>
            </template>
            <template v-else-if="section.id === 'shortcuts'">
              <GlobalQuickShortcutsPanel data-field="global-quick-shortcuts" />
              <div class="pref-row">
                <div class="pref-main"><div class="pref-name">快捷键列表</div><div class="pref-desc">查看记录、搜索和页面操作的快捷方式。</div></div>
                <button class="value-btn" type="button" @click="ui.toggleHelp()">查看快捷键</button>
              </div>
              <button v-if="hasDesktopSettings" class="settings-entry" @click="selectTab('mac-keys')">
                <i class="entry-icon ri-mac-line"></i><span><strong>更多桌面快捷键</strong><small>修改截图、贴图、Orca 待我决定等高级桌面热键</small></span><i class="ri-arrow-right-s-line"></i>
              </button>
              <button class="settings-entry" @click="selectTab('lookup-keys')">
                <i class="entry-icon ri-translate-2"></i><span><strong>划词快捷键与工具条</strong><small>配置跨应用划词工具条与单词本自动收录</small></span><i class="ri-arrow-right-s-line"></i>
              </button>
            </template>
            <template v-if="section.id === 'appearance' || section.id === 'calendar'">
              <div v-if="personalPreferenceError && section.id === (lastPersonalPreferenceAttempt?.key === 'weekStart' ? 'calendar' : 'appearance')" class="preference-error personal-preference-save-error" role="alert">
                <span>{{ personalPreferenceError }}，已保留原有设置。</span>
                <button type="button" class="btn-ghost sm" @click="retryPersonalPreference">重试保存</button>
              </div>

              <div v-if="preferences.loadError" class="preference-error" role="alert"><span>{{ preferences.loadError }}</span><button class="btn-ghost" :disabled="preferences.loading" @click="reloadPreferences">重新读取</button></div>
              <p v-else-if="preferences.loading || !preferences.loaded" class="preference-loading" aria-busy="true"></p>
            </template>
            <WeReadSettingsPanel
              v-if="section.id === 'management'"
              :key="session.userId + '-weread'"
              data-field="weread"
            />
            <button v-for="entry in SETTINGS_ENTRIES[section.id]" :key="entry[0]" class="settings-entry" @click="selectTab(entry[0])">
              <i class="entry-icon" :class="entry[3]"></i><span><strong>{{ entry[1] }}</strong><small>{{ entry[2] }}</small></span>
              <i :class="entry[0] === 'jenkins' ? 'ri-external-link-line' : 'ri-arrow-right-s-line'"></i>
            </button>
            <WaoButton v-if="section.id === 'personal'" class="mobile-logout" @click="logout"><i class="ri-logout-box-r-line" aria-hidden="true"></i>退出登录</WaoButton>
            <DailyRitualsSettingsPanel
              v-if="section.id === 'reminders'"
              :key="session.userId + '-rituals'"
              data-field="daily-rituals"
            />
            <HomeDateReminderSettings v-if="section.id === 'reminders'" :key="session.userId" data-field="home-dates"
              :ref="el => homeDateSettings = el as InstanceType<typeof HomeDateReminderSettings> | null" />
          </section>
        </template>
        <template v-else-if="tab === 'notes'">
          <h1 class="s-h1">小记与 AI</h1>
          <div class="card note-ai-defaults-preferences"><h2 class="card-title">保存后的 AI 整理</h2><NoteAiSettingsForm ref="noteAi" progressive /></div>
        </template>
        <KeepAlive><NoteDiscoveryPreference data-field="discovery" v-if="tab === 'notes'" :key="session.userId" ref="discoveryPanel" /></KeepAlive>

      </div>
    </div>
    <TimeAnchorSettingsModal v-if="timeAnchorsModalOpen" @close="timeAnchorsModalOpen = false" />
  </div>
</template>

<style scoped>
.settings {
  display: flex;
  height: 100%;
  min-height: 0;
  animation: waoFade 0.2s ease;
}
.spacer {
  flex: 1;
}
.snav {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  width: clamp(208px, 17%, 248px);
  flex-shrink: 0;
  border-right: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  padding: var(--wao-space-2);
}
.snav-title { font-size: var(--wao-font-title); font-weight: var(--wao-weight-heading); margin: 0 var(--wao-space-1); }
.snav-items { display: flex; flex: 1; min-height: 0; flex-direction: column; gap: 2px; overflow: auto; }
.snav-item, .logout {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: var(--wao-space-1) 12px;
  min-height: 42px;
  flex: none;
  border: none;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  cursor: pointer;
  text-align: left;
}
.snav-item > i, .logout > i { font-size: var(--wao-font-section); }
.snav-item.divider { margin-top: var(--wao-space-2); position: relative; }
.snav-item.divider::before { content: ''; position: absolute; inset: -9px var(--wao-space-1) auto; border-top: 1px solid var(--wao-divider); }
.snav:has(.settings-search-results) .snav-items { display: none; }
.snav:has(.settings-search-results) .settings-search { min-height: 0; overflow-y: auto; flex: 1; }
.mobile-directory, .settings .mobile-logout { display: none; }
.snav-item:hover {
  background: var(--wao-bg-hover-2);
}
.snav-item.on {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
  font-weight: 600;
}
.logout:hover {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.spane { flex: 1; min-height: 0; min-width: 0; overflow-y: auto; background: var(--wao-bg-page); }
.scontent {
  padding: 30px 32px 48px;
  max-width: 1000px;
}
.scontent.content-wide { max-width: 1420px; }
.note-ai-defaults-preferences :deep(.note-ai-settings-form) { height: 640px; max-height: calc(100dvh - 120px); min-height: 440px; }
@media(max-width:650px) { .note-ai-defaults-preferences :deep(.note-ai-settings-form) { min-height: 650px; max-height:none; } }
.notification-settings-stack { display: grid; gap: 14px; }
.s-h1 {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}
.s-intro { margin: 8px 0 24px; color: var(--wao-text-3); font-size: var(--wao-font-help); line-height: 1.7; }
.settings-section { padding-bottom: var(--wao-space-3); }
.settings-section + .settings-section { padding-top: var(--wao-space-3); border-top: 1px solid var(--wao-line); }
.settings-section .s-h1 { margin-bottom: var(--wao-space-2); }
.presence-settings { flex-wrap: wrap; }
.presence-settings .pref-main { flex: 1 1 240px; }
.presence-settings .im-presence { margin-left: var(--wao-space-2); }
.settings-section .pref-name { margin: 0; }
.settings-section .pref-row { border: none; }
.settings-section .page-layout-preference, .settings-section .home-reminder-settings {
  background: transparent;
  padding: 0;
  margin: var(--wao-space-2) 0 var(--wao-space-3);
  border: 0;
}
.settings-section .control-style-preferences { margin-block: var(--wao-space-3); }
.control-style-preferences .card-row { justify-content: space-between; }
.settings-section .language-boundary { margin: 0; }
.settings-section .home-reminder-settings { margin-bottom: 0; padding-top: var(--wao-space-2); border-top: 1px solid var(--wao-divider); }
.theme-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--wao-space-2); margin: 12px 0; max-width: 650px; }
.theme-options button {
  min-width: 0;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 0;
  cursor: pointer;
  overflow: hidden;
}
.theme-options button:hover, .theme-options button[aria-pressed=true] { border-color: var(--wao-primary); }
.theme-options button[aria-pressed=true] { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.theme-caption { display: flex; justify-content: center; gap: var(--wao-space-1); align-items: center; min-height: 36px; }
.theme-preview { height: 70px; display: flex; border-bottom: 1px solid var(--wao-line); }
.theme-preview > span { position: relative; flex: 1; background: var(--wao-bg-page); }
.theme-preview > span::before, .theme-preview > span::after {
  content: '';
  position: absolute;
  inset: 22% 32% 58% 12%;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-hover-2);
}
.theme-preview > span::after { inset: 54% 12% 20% 28%; background: var(--wao-primary-soft); }
.settings-entry { width: 100%; min-width: 0; display: flex; align-items: center; gap: 12px; border: none; padding: 12px var(--wao-space-1); border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text); cursor: pointer; text-align: left; }
.settings-entry:hover { background: var(--wao-bg-hover); }
.settings-entry > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.settings-entry strong { font-size: var(--wao-font-body); font-weight: 600; }
.settings-entry small { display: block; margin-top: 4px; font-size: var(--wao-font-help); color: var(--wao-text-3); line-height: 1.5; }
.entry-icon { color: var(--wao-text-2); font-size: var(--wao-font-section); }
.identity .initial { display: grid; place-items: center; flex: 0 0 44px; height: 44px; border-radius: var(--wao-radius-pill); color: var(--wao-primary-text); background: var(--wao-primary-soft); font-size: var(--wao-font-section); }
.identity .edit-profile { color: var(--wao-primary-text); flex: none; font-size: var(--wao-font-body); }
.settings-back { display: flex; align-items: center; gap: 6px; margin: 0 0 20px; padding: 0; border: 0; background: transparent; color: var(--wao-text-weak); cursor: pointer; font-size: var(--wao-font-caption); }


.card {
  margin-top: 14px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: 12px;
  padding: 14px 18px;
}
.card.thin {
  padding: 8px 18px;
}
.card.org {
  padding: 16px 18px;
  display: flex;
  align-items: center;
  gap: 13px;
}
.org-badge {
  width: 42px;
  height: 42px;
  border-radius: 11px;
  background: var(--wao-primary);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 19px;
}
.org-main {
  flex: 1;
}
.org-name {
  font-size: var(--wao-font-body);
  font-weight: 700;
}
.org-sub {
  margin-top: 2px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}
.org-tag {
  font-size: var(--wao-font-caption);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  padding: 3px 11px;
}
.card-row {
  display: flex;
  align-items: center;
}
.card-row.wrap {
  flex-wrap: wrap;
  gap: 10px;
}
.card-title {
  font-size: var(--wao-font-body);
  font-weight: 600;
}
.btn-primary {
  height: 34px;
  padding: 0 14px;
  background: var(--wao-primary);
  color: #fff;
  border: none;
  border-radius: 8px;
  font-size: var(--wao-font-body);
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.btn-primary:hover {
  background: var(--wao-primary-hover);
}
.btn-primary i {
  font-size: 13px;
}
.btn-primary.sm {
  height: 30px;
  padding: 0 12px;
}
.btn-ghost {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-card);
  border-radius: 8px;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.btn-ghost:hover {
  background: var(--wao-bg-hover);
}
.btn-ghost.sm {
  height: 29px;
  padding: 0 11px;
  font-size: var(--wao-font-body);
}
.btn-ghost i {
  font-size: 13px;
}
.mem-row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 10px 0;
  border-bottom: 1px solid var(--wao-divider-2);
}
.mem-av {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  color: #fff;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.mem-name {
  flex: 1;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.me-tag {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.mem-role {
  font-size: var(--wao-font-caption);
  border-radius: 5px;
  padding: 2px 8px;
}
.identity-icon { width: 30px; height: 30px; display: grid; place-content: center; border-radius: 8px; background: var(--wao-bg-sub); color: var(--wao-primary-text); font-size: 17px; }
.bind-actions { display: flex; gap: 10px; margin-top: 12px; }
.credential-form { display: grid; grid-template-columns: 1fr 1fr 1fr auto; gap: 8px; margin-top: 12px; }
.member-account-form { padding: 13px; border-radius: 9px; background: var(--wao-bg-sub); }
.member-account-actions { display: flex; gap: 8px; }
.member-account-form .form-error { grid-column: 1 / -1; color: var(--wao-danger); font-size: var(--wao-font-caption); }
.profile-form { grid-template-columns: 1fr 120px auto; margin: 14px 0; }
.note-ai-defaults-preferences { margin-top: 14px; }
.control-style-preferences { margin-bottom: 14px; }
.control-style-options { margin-top: 13px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.control-style-options button { min-width: 0; padding: 11px; border: 1px solid var(--wao-line); border-radius: 9px; background: var(--wao-bg-card); color: var(--wao-text-3); cursor: pointer; display: flex; align-items: flex-start; gap: 8px; text-align: left; }
.control-style-options button.on { border-color: var(--wao-primary); background: var(--wao-primary-tint); color: var(--wao-primary-text); box-shadow: 0 0 0 2px var(--wao-primary-soft); }
.control-style-options button:disabled { opacity: .6; cursor: wait; }
.control-style-options button > i { margin-top: 1px; flex: 0 0 auto; }
.control-style-options span { min-width: 0; display: grid; gap: 4px; }
.control-style-options b { font-size: var(--wao-font-body); }
.control-style-options small { color: var(--wao-text-3); font-size: var(--wao-font-help); line-height: 1.45; }
.control-style-save-error { padding-bottom: 0; }
.preference-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0 2px; color: var(--wao-danger); font-size: var(--wao-font-help); }
.preference-loading { display: flex; align-items: center; gap: 7px; padding: 16px 0 2px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.preference-loading i { animation: preference-spin 1s linear infinite; }
@keyframes preference-spin { to { transform: rotate(360deg); } }
.toggle:disabled { opacity: .55; cursor: not-allowed; }
.btn-ghost:disabled { opacity: .55; cursor: not-allowed; }
.credential-form input { min-width: 0; height: 34px; box-sizing: border-box; border: 1px solid var(--wao-line-control); border-radius: 8px; padding: 0 10px; outline: none; background: var(--wao-bg-card); color: var(--wao-text); }
.credential-form input:focus { border-color: var(--wao-primary); box-shadow: 0 0 0 3px var(--wao-primary-soft); }
.site-form { margin-top: 16px; display: grid; grid-template-columns: 1fr 1fr; gap: 13px 16px; }
.site-form label { display: grid; gap: 6px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.site-form input { height: 36px; box-sizing: border-box; padding: 0 11px; border: 1px solid var(--wao-line-control); border-radius: 8px; outline: none; background: var(--wao-bg-card); color: var(--wao-text); }
.site-form input:focus { border-color: var(--wao-primary); box-shadow: 0 0 0 3px var(--wao-primary-soft); }
.site-form select { height: 36px; box-sizing: border-box; padding: 0 10px; border: 1px solid var(--wao-line-control); border-radius: 8px; outline: none; background: var(--wao-bg-card); color: var(--wao-text); }
.site-form select:focus { border-color: var(--wao-primary); box-shadow: 0 0 0 3px var(--wao-primary-soft); }
.site-form small { color: var(--wao-text-faint); line-height: 1.5; }
.site-form > .hint, .site-form > .form-error { grid-column: 1 / -1; }
.site-form > .form-error { margin: 0; color: var(--wao-danger); font-size: var(--wao-font-help); }
.site-actions { grid-column: 1 / -1; display: flex; justify-content: flex-end; gap: 10px; }
.menu-loading { margin-top: 16px; padding: 28px 12px; border-radius: 9px; background: var(--wao-bg-sub); color: var(--wao-text-3); text-align: center; font-size: var(--wao-font-help); }
.registry-load-error { margin-top: 16px; padding: 22px; display: flex; align-items: center; justify-content: space-between; gap: 12px; border-radius: 9px; background: var(--wao-bg-sub); color: var(--wao-text-3); font-size: var(--wao-font-help); }
.registry-layout { margin-top: 16px; display: grid; grid-template-columns: minmax(230px, 300px) minmax(0, 1fr); gap: 16px; align-items: start; }
.registry-list { display: flex; flex-direction: column; gap: 7px; }
.registry-row { display: flex; min-width: 0; border: 1px solid var(--wao-line); border-radius: 9px; background: var(--wao-bg-card); overflow: hidden; }
.registry-row.active { border-color: color-mix(in srgb, var(--wao-primary) 45%, transparent); box-shadow: 0 0 0 3px var(--wao-primary-soft); }
.registry-select { flex: 1; min-width: 0; padding: 10px; display: flex; align-items: center; gap: 9px; border: 0; background: transparent; cursor: pointer; text-align: left; }
.registry-select:hover, .registry-delete:hover { background: var(--wao-bg-hover-2); }
.registry-icon { width: 32px; height: 32px; flex: none; display: grid; place-items: center; border-radius: 8px; background: var(--wao-primary-soft); color: var(--wao-primary-text); font-size: 17px; }
.registry-meta { flex: 1; min-width: 0; display: grid; gap: 3px; }
.registry-meta strong { overflow: hidden; color: var(--wao-text); font-size: var(--wao-font-help); text-overflow: ellipsis; white-space: nowrap; }
.registry-meta small { overflow: hidden; color: var(--wao-text-3); font-size: var(--wao-font-caption); text-overflow: ellipsis; white-space: nowrap; }
.registry-state { flex: none; color: var(--wao-success-strong); font-size: var(--wao-font-caption); }
.registry-state.off { color: var(--wao-text-faint); }
.registry-delete { width: 34px; flex: none; border: 0; border-left: 1px solid var(--wao-line); background: transparent; color: var(--wao-text-faint); cursor: pointer; }
.registry-delete:hover { color: var(--wao-danger); }
.registry-empty, .registry-no-selection { min-height: 150px; padding: 20px; display: grid; place-items: center; align-content: center; gap: 7px; border: 1px dashed var(--wao-line-strong); border-radius: 9px; background: var(--wao-bg-sub); color: var(--wao-text-3); text-align: center; font-size: var(--wao-font-help); }
.registry-empty i { font-size: 28px; }
.registry-empty strong { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.registry-editor { margin-top: 0; padding: 15px; border: 1px solid var(--wao-line); border-radius: 9px; background: var(--wao-bg-sub); }
.editor-title { grid-column: 1 / -1; padding-bottom: 10px; border-bottom: 1px solid var(--wao-line); color: var(--wao-text); font-size: var(--wao-font-body); font-weight: 600; }
.wide-field { grid-column: 1 / -1; }
.visibility-choice { height: 36px; padding: 0 11px; display: flex; align-items: center; gap: 8px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-card); color: var(--wao-text-3); cursor: pointer; text-align: left; }
.visibility-choice.on { border-color: color-mix(in srgb, var(--wao-primary) 35%, transparent); background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.choice-icon { width: 20px; display: inline-grid; place-items: center; }
.menu-preview { grid-column: 1 / -1; padding: 13px 14px; display: grid; grid-template-columns: 72px 1fr; gap: 8px 12px; border: 1px dashed var(--wao-line-strong); border-radius: 9px; background: var(--wao-bg-sub); font-size: var(--wao-font-body); }
.menu-preview .preview-label { width: auto; margin: 0; text-align: left; }
.menu-preview-group { color: var(--wao-text-faint); font-weight: 600; }
.menu-preview-item { grid-column: 2; display: inline-flex; align-items: center; gap: 7px; color: var(--wao-text); font-weight: 500; }
.menu-preview-hidden { grid-column: 2; color: var(--wao-text-faint); }
.connected.err { color: var(--wao-danger); }
.connected.err .c-dot { background: var(--wao-danger); }
.filing-preview { margin-top: 14px; padding: 12px 14px; display: flex; flex-wrap: wrap; justify-content: center; gap: 5px; border: 1px dashed var(--wao-line-strong); border-radius: 9px; background: var(--wao-bg-sub); color: var(--wao-text-weak); font-size: var(--wao-font-caption); }
.filing-preview a { color: var(--wao-primary-text); text-decoration: none; }
.preview-label { width: 100%; margin-bottom: 2px; color: var(--wao-text-3); text-align: center; font-size: var(--wao-font-help); }
.btn-primary:disabled { opacity: .55; cursor: not-allowed; }
.hint {
  margin-top: 10px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.8;
}
.connected {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-caption);
  color: var(--wao-success-strong);
}
.c-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-success);
}
.kv-list {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  font-size: var(--wao-font-body);
}
.kv-list.bordered {
  margin-top: 14px;
  border-top: 1px solid var(--wao-divider-2);
  padding-top: 12px;
}
.kv {
  display: flex;
  gap: 10px;
  align-items: center;
}
.kv-k {
  width: 64px;
  color: var(--wao-text-weak);
  flex-shrink: 0;
}
.kv-k.w76 {
  width: 76px;
}
.kv-v {
  color: var(--wao-text-2);
}
.kv-v.flex1 {
  flex: 1;
}
.kv-v.ok {
  color: var(--wao-success-strong);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.kv-v.ok i {
  font-size: 13px;
}
.kv-v.link-c {
  color: var(--wao-primary-text);
}
.dim {
  margin-left: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-faint);
}
.mini-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-card);
  border-radius: 7px;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  cursor: pointer;
}
.mini-btn:hover {
  background: var(--wao-bg-hover);
}
.sub-block {
  margin-top: 12px;
  border-top: 1px solid var(--wao-divider-2);
  padding-top: 10px;
}
.sub-label {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.cal-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 0;
}
.cal-dot {
  width: 9px;
  height: 9px;
  border-radius: 3px;
}
.cal-name {
  flex: 1;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.pn-name {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.pn-count {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.pn-state {
  font-size: var(--wao-font-caption);
  color: var(--wao-success-strong);
}
.pn-state.off {
  color: var(--wao-text-faint);
}
.toggle {
  width: 34px;
  height: 18px;
  border: none;
  border-radius: 999px;
  background: var(--wao-line-strong);
  cursor: pointer;
  position: relative;
  padding: 0;
}
.toggle.on {
  background: var(--wao-primary);
}
.knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--wao-bg-card);
  transition: left 0.15s ease;
}
.toggle.on .knob {
  left: 16px;
}

.profile-head {
  display: flex;
  align-items: center;
  gap: 13px;
}
.p-av {
  width: 46px;
  height: 46px;
  border-radius: 50%;
  color: #fff;
  font-size: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.p-main {
  flex: 1;
}
.p-name {
  font-size: var(--wao-font-body);
  font-weight: 700;
}
.p-sub {
  margin-top: 2px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}

.pref-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 0;
  border-bottom: 1px solid var(--wao-divider-2);
}
.pref-row:last-child {
  border-bottom: none;
}
.pref-main {
  flex: 1;
  min-width: 0;
}
.pref-name {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}
.pref-desc {
  margin-top: 2px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.pref-select {
  min-width: 112px;
  padding: 7px 10px;
  color: var(--wao-text);
  background: var(--wao-surface);
  border: 1px solid var(--wao-line);
  border-radius: 8px;
}
.pref-row.muted .pref-main { opacity: .58; }
.value-btn {
  height: 29px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-card);
  border-radius: 7px;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.value-btn:hover {
  background: var(--wao-bg-hover);
}
.value-btn i {
  font-size: 13px;
  color: var(--wao-text-weak);
}
.value-select {
  height: 30px;
  min-width: 104px;
  padding: 0 28px 0 11px;
  border: 1px solid var(--wao-line-strong);
  border-radius: 7px;
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}
.value-select:focus { border-color: var(--wao-primary); outline: none; box-shadow: 0 0 0 3px var(--wao-primary-soft); }
.value-select:disabled { opacity: .6; cursor: wait; }
.settings-select { flex: 0 0 auto; min-width: 132px; }
.row-saving { color: var(--wao-text-weak); font-size: var(--wao-font-caption); }
.personal-preference-save-error { border-top: 1px solid var(--wao-divider-2); }
.language-boundary { padding-top: 12px; }

.token-note {
  margin-top: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}
.token-input {
  margin-top: 12px;
  display: flex;
  gap: 8px;
}
.token-input input {
  flex: 1;
  height: 34px;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  padding: 0 12px;
  font-size: var(--wao-font-body);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  outline: none;
}
.token-input input:focus {
  border-color: var(--wao-primary);
  box-shadow: 0 0 0 3px var(--wao-primary-soft);
}
.fresh {
  margin-top: 12px;
  background: var(--wao-success-bg);
  border: 1px solid var(--wao-success-line);
  border-radius: 10px;
  padding: 12px 14px;
}
.fresh-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--wao-font-body);
  color: var(--wao-success-strong);
  font-weight: 600;
}
.fresh-head i {
  font-size: 14px;
}
.fresh-row {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.fresh-token {
  flex: 1;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-success-line);
  border-radius: 7px;
  padding: 7px 11px;
  white-space: nowrap;
  overflow-x: auto;
}
.fresh-copy {
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--wao-success-line);
  background: var(--wao-bg-card);
  border-radius: 7px;
  font-size: var(--wao-font-body);
  color: var(--wao-success-strong);
  cursor: pointer;
  flex-shrink: 0;
}
.fresh-copy:hover {
  background: var(--wao-success-bg);
}
.fresh-dismiss {
  height: 32px;
  padding: 0 12px;
  border: none;
  background: none;
  border-radius: 7px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  cursor: pointer;
  flex-shrink: 0;
}
.fresh-dismiss:hover {
  background: var(--wao-success-bg);
}
.token-table {
  margin-top: 14px;
  border: 1px solid var(--wao-divider);
  border-radius: 10px;
  overflow: hidden;
}
.grid-tokens {
  display: grid;
  grid-template-columns: minmax(150px, 1.3fr) minmax(150px, 1.2fr) 90px 90px 64px;
  gap: 10px;
  padding: 11px 14px;
  align-items: center;
}
.grid-tokens.th {
  padding: 8px 14px;
  background: var(--wao-bg-sub);
  border-bottom: 1px solid var(--wao-divider);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}
.grid-tokens.row {
  border-bottom: 1px solid var(--wao-divider-2);
}
.right {
  text-align: right;
}
.tk-name-wrap {
  min-width: 0;
}
.tk-name {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tk-scope {
  margin-top: 1px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.tk-masked {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tk-time {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.tk-ops {
  display: flex;
  justify-content: flex-end;
}
.revoke {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-bg-card);
  border-radius: 7px;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
  cursor: pointer;
}
.revoke:hover {
  background: var(--wao-danger-bg);
}
.tk-empty {
  padding: 24px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.token-foot {
  margin-top: 10px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-faint);
}

@container app-main (max-width: 900px) {
  .builtin-menu-row { grid-template-columns: 72px 1fr 1fr; }
  .registry-layout { grid-template-columns: 1fr; }
}

@container app-main (max-width: 760px) {
  .settings { flex-direction: column; }
  .snav { position: relative; width: 100%; padding: var(--wao-space-1); flex-direction: row; gap: var(--wao-space-1); border-right: 0; border-bottom: 1px solid var(--wao-line); }
  .snav-title, .snav-items, .logout { display: none; }
  .settings-search { flex: 1; }
  .snav:has(.settings-search-results) .settings-search { position: static; overflow: visible; }
  .snav :deep(.settings-search-results) { position: absolute; z-index: 2; inset: 100% 0 auto; max-height: 65dvh; background: var(--wao-bg-card); margin: 0; padding: var(--wao-space-1); box-shadow: var(--wao-shadow-pop); }
  .snav .mobile-directory { display: block; width: 44%; height: var(--wao-control-height); }
  .settings .mobile-logout { display: flex; width: 100%; min-height: 44px; margin-top: var(--wao-space-1); color: var(--wao-danger-strong); border-color: var(--wao-danger-line); }
  .settings .mobile-logout:hover:not(:disabled) { background: var(--wao-danger-bg); }
  .settings .mobile-logout:active:not(:disabled) { border-color: var(--wao-danger-strong); }
  .theme-options { gap: var(--wao-space-1); }
  .theme-caption { gap: 2px; font-size: var(--wao-font-help); }
  .theme-preview { height: 48px; }
  .identity .edit-profile { display: none; }
  .control-style-options { grid-template-columns: 1fr; }

  .scontent { padding: 16px 12px 28px; }
  .card { padding: 14px; }
  .s-h1 { font-size: var(--wao-font-title);  font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading);}
  .pref-row { flex-wrap: wrap; }
  .pref-main { flex-basis: 55%; }
  .value-select { min-width: 94px; max-width: 100%; }
  .credential-form, .profile-form { grid-template-columns: 1fr; }
  .site-form { grid-template-columns: 1fr; }
  .builtin-menu-row { grid-template-columns: 64px minmax(0, 1fr); }
  .registry-load-error { align-items: stretch; flex-direction: column; }
  .bind-actions, .token-input, .fresh-row { align-items: stretch; flex-direction: column; }
  .btn-primary, .btn-ghost { justify-content: center; }
  .grid-tokens { grid-template-columns: minmax(130px, 1fr) 70px; }
  .grid-tokens > :nth-child(2), .grid-tokens > :nth-child(3), .grid-tokens > :nth-child(4) { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .preference-loading i { animation: none; }
}
.settings-wao-time-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

</style>
