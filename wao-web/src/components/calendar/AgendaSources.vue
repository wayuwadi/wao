<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  allProviders,
  defaultFeedColor,
  FEED_COLOR_PRESETS,
  providers,
  type AgendaFeed,
  type CreateFeedPayload,
  type Provider,
  type UpdateFeedPayload,
} from '@/api/agenda'
import type { MacCalendarSelection } from '@/composables/useAgenda'
import type { MacCalendarAuthStatus, MacSystemCalendar } from '@/utils/desktopHost'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'

const props = defineProps<{
  feeds: AgendaFeed[]
  errors: Record<string, string>
  notice: string
  serverUnsupported: boolean
  hasMacCalendar: boolean
  macAuthStatus: MacCalendarAuthStatus
  macCalendars: MacSystemCalendar[]
  macSelections: MacCalendarSelection[]
  macSyncing: boolean
  macSyncStatus: 'idle' | 'local-only' | 'synced' | 'error'
  macError: string
  addFeed: (payload: CreateFeedPayload) => Promise<AgendaFeed>
  editFeed: (id: string, payload: UpdateFeedPayload) => Promise<AgendaFeed>
  removeFeed: (id: string, revision?: string) => Promise<void>
  saveMacSelections: (next: MacCalendarSelection[]) => Promise<void>
  requestMacPermission: () => Promise<void>
  refreshMac: () => Promise<void>
  openMacSettings: () => Promise<void>
}>()

const emit = defineEmits<{
  close: []
  reload: []
}>()

// ---- Mac EventKit 选择与编辑状态 ----

const macDrafts = ref<Map<string, MacCalendarSelection>>(new Map())
const macBusy = ref(false)
const colorPickerCalId = ref<string | null>(null)

function syncMacDraftsFromProps() {
  const next = new Map<string, MacCalendarSelection>()
  for (const sel of props.macSelections) {
    next.set(sel.calendarId, { ...sel })
  }
  macDrafts.value = next
}

watch(() => props.macSelections, syncMacDraftsFromProps, { immediate: true, deep: true })

onMounted(() => {
  if (props.hasMacCalendar) {
    void props.refreshMac()
  }
})

const groupedMacCalendars = computed(() => {
  const groups = new Map<string, MacSystemCalendar[]>()
  for (const cal of props.macCalendars) {
    const groupName = cal.sourceTitle?.trim() || '本机日历'
    const list = groups.get(groupName) ?? []
    list.push(cal)
    groups.set(groupName, list)
  }
  return [...groups.entries()].map(([sourceTitle, items]) => ({
    sourceTitle,
    items,
  }))
})

const orphanedMacSelections = computed(() => {
  const existingIds = new Set(props.macCalendars.map((c) => c.id))
  return props.macSelections.filter((s) => !existingIds.has(s.calendarId))
})

const selectedMacCount = computed(() => props.macSelections.filter((s) => s.enabled).length)

function isMacCalendarSelected(calId: string): boolean {
  return macDrafts.value.has(calId)
}

function getMacSelection(calId: string): MacCalendarSelection | undefined {
  return macDrafts.value.get(calId)
}

async function persistMacDrafts() {
  macBusy.value = true
  try {
    await props.saveMacSelections([...macDrafts.value.values()])
  } finally {
    macBusy.value = false
  }
}

async function toggleMacCalendar(cal: MacSystemCalendar) {
  if (macBusy.value) return
  const next = new Map(macDrafts.value)
  if (next.has(cal.id)) {
    next.delete(cal.id)
    if (colorPickerCalId.value === cal.id) colorPickerCalId.value = null
  } else {
    const color =
      /^#[0-9a-fA-F]{6}$/.test(cal.colorHex)
        ? cal.colorHex
        : FEED_COLOR_PRESETS[next.size % FEED_COLOR_PRESETS.length]!
    next.set(cal.id, {
      calendarId: cal.id,
      name: cal.title?.trim() || '系统日历',
      color,
      accountName: cal.sourceTitle?.trim() || '',
      enabled: true,
      hideTitle: false,
    })
  }
  macDrafts.value = next
  await persistMacDrafts()
}

async function updateMacSelectionField(
  calId: string,
  patch: Partial<Pick<MacCalendarSelection, 'name' | 'color' | 'hideTitle'>>,
) {
  const cur = macDrafts.value.get(calId)
  if (!cur) return
  const next = new Map(macDrafts.value)
  next.set(calId, {
    ...cur,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
  })
  macDrafts.value = next
  await persistMacDrafts()
}

async function removeOrphanedMacSelection(calId: string) {
  const next = new Map(macDrafts.value)
  next.delete(calId)
  macDrafts.value = next
  await persistMacDrafts()
}

// ---- ICS / 多来源管理状态 ----

const icsFeeds = computed(() => props.feeds.filter((f) => f.sourceType !== 'MAC_EVENTKIT'))
const remoteOnlyMacFeeds = computed(() =>
  props.hasMacCalendar ? [] : props.feeds.filter((f) => f.sourceType === 'MAC_EVENTKIT'),
)

const editingId = ref<string | null>(null)
const formOpen = ref(false)
const provider = ref<Provider>('FEISHU')
const feedName = ref('')
const feedColor = ref<string>(defaultFeedColor('FEISHU'))
const hideTitle = ref(false)
const source = ref('')
const file = ref<File>()
const fileInputKey = ref(0)
const saving = ref(false)
const formError = ref('')

const globalError = computed(() => {
  const errs = Object.values(props.errors).filter(Boolean)
  return errs[0] || ''
})

function openAddForm() {
  editingId.value = null
  provider.value = 'FEISHU'
  feedName.value = ''
  feedColor.value = defaultFeedColor('FEISHU')
  hideTitle.value = false
  source.value = ''
  file.value = undefined
  fileInputKey.value++
  formError.value = ''
  formOpen.value = true
}

function openEditForm(feed: AgendaFeed) {
  editingId.value = feed.id
  provider.value = feed.provider === 'MAC_EVENTKIT' ? 'FEISHU' : feed.provider
  feedName.value = feed.name
  feedColor.value = feed.color || defaultFeedColor(feed.provider)
  hideTitle.value = feed.hideTitle
  source.value = ''
  file.value = undefined
  fileInputKey.value++
  formError.value = ''
  formOpen.value = true
}

function cancelForm() {
  formOpen.value = false
  editingId.value = null
  formError.value = ''
}

function onProviderChange() {
  if (!editingId.value) {
    feedColor.value = defaultFeedColor(provider.value)
  }
  formError.value = ''
}

async function submitIcsForm() {
  if (saving.value) return
  formError.value = ''
  saving.value = true
  try {
    if (file.value && file.value.size > 2000000) {
      throw new Error('请使用 2 MB 以内的 .ics 文件')
    }
    const rawSource = file.value ? await file.value.text() : source.value.trim()
    const cleanName = feedName.value.trim() || providers[provider.value]
    if (editingId.value) {
      const target = props.feeds.find((f) => f.id === editingId.value)
      await props.editFeed(editingId.value, {
        revision: target?.revision,
        provider: provider.value,
        name: cleanName,
        color: feedColor.value,
        hideTitle: hideTitle.value,
        ...(rawSource ? { source: rawSource } : {}),
      })
    } else {
      if (!rawSource) throw new Error('请填写私密订阅链接或选择 .ics 文件')
      await props.addFeed({
        provider: provider.value,
        name: cleanName,
        color: feedColor.value,
        source: rawSource,
        hideTitle: hideTitle.value,
        enabled: true,
      })
    }
    cancelForm()
  } catch (ex) {
    formError.value = ex instanceof Error ? ex.message : '保存外部日程失败，请检查地址或文件后重试'
  } finally {
    saving.value = false
  }
}

async function handleDeleteFeed(feed: AgendaFeed) {
  if (saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await props.removeFeed(feed.id, feed.revision)
    if (editingId.value === feed.id) cancelForm()
  } catch (ex) {
    formError.value = ex instanceof Error ? ex.message : '断开来源失败，请重试'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <SettingsDialogShell
    title="管理外部日程"
    width="640px"
    height="auto"
    appearance="compact"
    icon="ri-calendar-line"
    :close-disabled="saving"
    @close="emit('close')"
  >
    <div class="sources-body">
      <div v-if="notice" class="notice-banner" role="status">
        <i class="ri-information-line" aria-hidden="true" />
        <span>{{ notice }}</span>
      </div>
      <div v-if="globalError" class="error-banner" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true" />
        <span>{{ globalError }}</span>
      </div>

      <!-- 区块 1：Mac 系统日历同步（Mac 桌面端最显眼推荐位置） -->
      <section v-if="hasMacCalendar" class="source-section mac-section" aria-label="Mac 系统日历同步">
        <div class="section-head">
          <div class="section-title-row">
            <i class="ri-macbook-line section-icon" aria-hidden="true" />
            <h3>Mac 系统日历同步</h3>
            <span class="tag tag-primary">推荐 · 只读</span>
          </div>
          <WaoButton
            v-if="macAuthStatus === 'authorized'"
            variant="ghost"
            size="sm"
            :loading="macSyncing"
            @click="refreshMac"
          >
            <i class="ri-refresh-line" />刷新系统日历
          </WaoButton>
        </div>
        <p class="section-desc">
          直接汇总你在 macOS「日历」中勾选的外部日历（如 1 个飞书 + 多个公司 Teams / Outlook 邮箱），绕开企业禁用 .ics 链接的限制。严格只读，绝不写回系统日历，也不同步会议正文与参会人。
        </p>

        <div
          v-if="serverUnsupported || macSyncStatus === 'local-only'"
          class="sync-hint"
          role="status"
        >
          <i class="ri-computer-line" aria-hidden="true" />
          <span>本机已实时同步（服务端更新后自动多端同步到 Web / iOS）</span>
        </div>
        <div v-else-if="macSyncStatus === 'synced' && selectedMacCount > 0" class="sync-hint is-synced" role="status">
          <i class="ri-cloud-line" aria-hidden="true" />
          <span>已加密同步至云端快照，Web 与 iOS 端可见</span>
        </div>

        <p v-if="macError" class="inline-error" role="alert">{{ macError }}</p>

        <div v-if="macAuthStatus === 'not_determined'" class="auth-card">
          <p>首次使用需要授权 WAO 只读访问 macOS 系统日历，随后可按账户勾选要汇总的具体日历。</p>
          <WaoButton variant="primary" :loading="macSyncing" @click="requestMacPermission">
            <i class="ri-shield-check-line" />授权读取 Mac 系统日历
          </WaoButton>
        </div>

        <div
          v-else-if="macAuthStatus === 'denied' || macAuthStatus === 'restricted'"
          class="auth-card is-denied"
        >
          <p>
            当前未获得系统日历读取权限。请前往 macOS「系统设置 → 隐私与安全性 → 日历」为 WAO 开启完全访问权限，再返回刷新。
          </p>
          <div class="auth-actions">
            <WaoButton variant="primary" @click="openMacSettings">
              <i class="ri-settings-3-line" />打开系统设置
            </WaoButton>
            <WaoButton variant="ghost" @click="refreshMac">重新检测权限</WaoButton>
          </div>
        </div>

        <div v-else-if="macAuthStatus === 'authorized'" class="mac-calendar-picker">
          <div class="picker-summary">
            <span>已勾选 {{ selectedMacCount }} / {{ macCalendars.length }} 个系统日历</span>
          </div>

          <div v-if="!groupedMacCalendars.length" class="empty-tip">
            未在 macOS「日历」中发现可用日历。可先在系统「设置 → 互联网账户」中添加飞书（CalDAV）与公司邮箱（Exchange / Microsoft 365），然后点击上方「刷新系统日历」。
          </div>

          <div v-for="group in groupedMacCalendars" :key="group.sourceTitle" class="account-group">
            <div class="account-group-title">{{ group.sourceTitle }}</div>
            <div class="account-calendar-list">
              <div
                v-for="cal in group.items"
                :key="cal.id"
                class="mac-cal-row"
                :class="{ 'is-selected': isMacCalendarSelected(cal.id) }"
              >
                <label class="mac-cal-check">
                  <input
                    type="checkbox"
                    :checked="isMacCalendarSelected(cal.id)"
                    :disabled="macBusy"
                    @change="toggleMacCalendar(cal)"
                  />
                  <span
                    class="cal-dot"
                    :style="{
                      '--swatch-color': getMacSelection(cal.id)?.color || cal.colorHex,
                    }"
                  />
                  <span v-if="!isMacCalendarSelected(cal.id)" class="mac-cal-title">{{
                    cal.title
                  }}</span>
                </label>

                <template v-if="isMacCalendarSelected(cal.id)">
                  <input
                    class="mac-name-input"
                    type="text"
                    :aria-label="`自定义日历名称：${cal.title}`"
                    :value="getMacSelection(cal.id)?.name"
                    placeholder="显示名称"
                    maxlength="120"
                    :disabled="macBusy"
                    @change="
                      updateMacSelectionField(cal.id, {
                        name: ($event.target as HTMLInputElement).value,
                      })
                    "
                  />
                  <button
                    type="button"
                    class="color-trigger"
                    :aria-label="`调整 ${getMacSelection(cal.id)?.name || cal.title} 配色`"
                    :title="'切换配色'"
                    :style="{
                      '--swatch-color': getMacSelection(cal.id)?.color || cal.colorHex,
                    }"
                    @click="colorPickerCalId = colorPickerCalId === cal.id ? null : cal.id"
                  />
                  <label class="privacy-toggle" title="仅显示忙碌/空闲状态，隐藏真实会议标题与地点">
                    <input
                      type="checkbox"
                      :checked="getMacSelection(cal.id)?.hideTitle"
                      :disabled="macBusy"
                      @change="
                        updateMacSelectionField(cal.id, {
                          hideTitle: ($event.target as HTMLInputElement).checked,
                        })
                      "
                    />
                    <span>仅忙闲</span>
                  </label>
                </template>

                <div
                  v-if="isMacCalendarSelected(cal.id) && colorPickerCalId === cal.id"
                  class="swatch-row"
                >
                  <button
                    v-for="preset in FEED_COLOR_PRESETS"
                    :key="preset"
                    type="button"
                    class="swatch-btn"
                    :class="{ active: getMacSelection(cal.id)?.color === preset }"
                    :style="{ '--swatch-color': preset }"
                    :aria-label="`选择颜色 ${preset}`"
                    @click="
                      updateMacSelectionField(cal.id, { color: preset }),
                      (colorPickerCalId = null)
                    "
                  />
                </div>
              </div>
            </div>
          </div>

          <div v-if="orphanedMacSelections.length" class="account-group">
            <div class="account-group-title">已失效的系统日历</div>
            <div v-for="sel in orphanedMacSelections" :key="sel.calendarId" class="mac-cal-row">
              <span class="cal-dot" :style="{ '--swatch-color': sel.color }" />
              <span class="mac-cal-title">{{ sel.name }}</span>
              <WaoButton
                variant="danger"
                size="sm"
                :disabled="macBusy"
                @click="removeOrphanedMacSelection(sel.calendarId)"
                >移除</WaoButton
              >
            </div>
          </div>
        </div>
      </section>

      <!-- Web 端查看从 Mac 同步过来的加密快照来源 -->
      <section v-if="remoteOnlyMacFeeds.length" class="source-section" aria-label="来自 Mac 的系统日历快照">
        <div class="section-head">
          <div class="section-title-row">
            <i class="ri-macbook-line section-icon" aria-hidden="true" />
            <h3>Mac 系统日历快照</h3>
            <span class="tag">只读 · 加密同步</span>
          </div>
        </div>
        <div class="feed-list">
          <div v-for="feed in remoteOnlyMacFeeds" :key="feed.id" class="feed-row">
            <span class="cal-dot" :style="{ '--swatch-color': feed.color }" />
            <div class="feed-meta">
              <div class="feed-name">
                <strong>{{ feed.name }}</strong>
                <span v-if="feed.accountName" class="tag">{{ feed.accountName }}</span>
                <span v-if="feed.hideTitle" class="tag">仅忙闲</span>
              </div>
              <small>
                {{
                  feed.syncedAt
                    ? '同步于 ' + new Date(feed.syncedAt).toLocaleString()
                    : '等待 Mac 端同步快照'
                }}
              </small>
            </div>
            <WaoButton
              variant="danger"
              size="sm"
              :disabled="saving"
              @click="handleDeleteFeed(feed)"
              >删除</WaoButton
            >
          </div>
        </div>
      </section>

      <!-- 区块 2：iCalendar 订阅 / 文件（多来源） -->
      <section class="source-section" aria-label="iCalendar 订阅与文件">
        <div class="section-head">
          <div class="section-title-row">
            <i class="ri-links-line section-icon" aria-hidden="true" />
            <h3>iCalendar 订阅 / 文件</h3>
            <span class="tag">支持多来源</span>
          </div>
          <WaoButton
            v-if="!formOpen && !serverUnsupported"
            variant="ghost"
            size="sm"
            @click="openAddForm"
          >
            <i class="ri-add-line" />添加来源
          </WaoButton>
        </div>
        <p class="section-desc">
          支持添加任意数量的飞书、微软 Teams / Outlook、企业微信私密订阅链接或 .ics 文件，各自独立命名与配色；断开后将物理清除云端数据。
        </p>

        <div v-if="serverUnsupported" class="sync-hint" role="status">
          <i class="ri-information-line" aria-hidden="true" />
          <span>当前服务端尚未启用多来源远程订阅接口；Mac 系统日历已在本机实时生效。</span>
        </div>

        <div v-if="icsFeeds.length" class="feed-list">
          <div v-for="feed in icsFeeds" :key="feed.id" class="feed-row">
            <span class="cal-dot" :style="{ '--swatch-color': feed.color }" />
            <div class="feed-meta">
              <div class="feed-name">
                <strong>{{ feed.name }}</strong>
                <span class="tag">{{ allProviders[feed.provider] }}</span>
                <span v-if="feed.hideTitle" class="tag">仅忙闲</span>
              </div>
              <small :class="{ 'is-error': !!feed.error }">
                {{ feed.file ? '文件快照' : '只读订阅' }} ·
                {{
                  feed.error ||
                  (feed.syncedAt
                    ? '读取于 ' + new Date(feed.syncedAt).toLocaleString()
                    : '尚未读取')
                }}
              </small>
            </div>
            <div class="feed-actions">
              <WaoButton
                v-if="!serverUnsupported"
                variant="ghost"
                size="sm"
                :disabled="saving"
                @click="openEditForm(feed)"
                >编辑</WaoButton
              >
              <WaoButton
                v-if="!serverUnsupported"
                variant="danger"
                size="sm"
                :disabled="saving"
                @click="handleDeleteFeed(feed)"
                >断开</WaoButton
              >
            </div>
          </div>
        </div>
        <p v-else-if="!formOpen && !serverUnsupported" class="empty-tip">
          尚未添加 iCalendar 订阅源或文件。
        </p>

        <form v-if="formOpen && !serverUnsupported" class="ics-form" @submit.prevent="submitIcsForm">
          <div class="form-grid">
            <WaoField v-slot="{ id }" label="平台">
              <select :id="id" v-model="provider" :disabled="saving" @change="onProviderChange">
                <option v-for="(label, p) in providers" :key="p" :value="p">{{ label }}</option>
              </select>
            </WaoField>
            <WaoField v-slot="{ id }" label="显示名称">
              <input
                :id="id"
                v-model="feedName"
                type="text"
                maxlength="120"
                :disabled="saving"
                :placeholder="providers[provider]"
              />
            </WaoField>
          </div>

          <div class="color-field">
            <span class="color-field-label">日历配色</span>
            <div class="swatch-row">
              <button
                v-for="preset in FEED_COLOR_PRESETS"
                :key="preset"
                type="button"
                class="swatch-btn"
                :class="{ active: feedColor === preset }"
                :style="{ '--swatch-color': preset }"
                :aria-label="`选择颜色 ${preset}`"
                @click="feedColor = preset"
              />
            </div>
          </div>

          <label class="privacy-check">
            <input v-model="hideTitle" type="checkbox" :disabled="saving" />
            <span>仅显示忙闲状态（隐藏日程标题、地点与会议链接）</span>
          </label>

          <WaoField
            v-slot="{ id }"
            :label="editingId ? '替换私密订阅链接（留空保留原链接）' : '私密订阅链接'"
            hint="链接经 AES-256-GCM 加密保存，请勿填写登录密码。"
          >
            <input
              :id="id"
              v-model="source"
              type="password"
              autocomplete="off"
              :disabled="saving || !!file"
              placeholder="https:// 或 webcal://"
            />
          </WaoField>
          <WaoField v-slot="{ id }" label="或选择 .ics 文件">
            <input
              :id="id"
              :key="fileInputKey"
              type="file"
              accept=".ics,text/calendar"
              :disabled="saving"
              @change="file = ($event.target as HTMLInputElement).files?.[0]"
            />
          </WaoField>

          <p v-if="formError" class="inline-error" role="alert">{{ formError }}</p>

          <div class="form-footer">
            <WaoButton variant="ghost" :disabled="saving" @click="cancelForm">取消</WaoButton>
            <WaoButton type="submit" variant="primary" :loading="saving">
              {{ editingId ? '保存修改' : '添加来源' }}
            </WaoButton>
          </div>
        </form>
      </section>

      <footer class="dialog-footer">
        <WaoButton variant="ghost" :disabled="saving" @click="emit('reload')">
          <i class="ri-refresh-line" />刷新全部
        </WaoButton>
        <WaoButton variant="primary" :disabled="saving" @click="emit('close')">完成</WaoButton>
      </footer>
    </div>
  </SettingsDialogShell>
</template>

<style scoped>
.sources-body {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3);
  max-height: 75vh;
  overflow: auto;
}
.source-section {
  display: grid;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}
.mac-section {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-tint);
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.section-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.section-title-row h3 {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}
.section-icon {
  color: var(--wao-primary);
  font-size: var(--wao-font-body);
}
.section-desc {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.6;
}
.tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}
.tag-primary {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.notice-banner,
.sync-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}
.sync-hint.is-synced {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}
.error-banner {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.inline-error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.auth-card {
  display: grid;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
}
.auth-card p {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  line-height: 1.6;
}
.auth-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.mac-calendar-picker {
  display: grid;
  gap: 10px;
}
.picker-summary {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.account-group {
  display: grid;
  gap: 4px;
}
.account-group-title {
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-3);
  padding: 2px 4px;
}
.account-calendar-list {
  display: grid;
  gap: 4px;
}
.mac-cal-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
}
.mac-cal-row.is-selected {
  border-color: var(--wao-primary-line);
}
.mac-cal-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}
.cal-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--swatch-color, var(--wao-primary));
  flex-shrink: 0;
}
.mac-cal-title {
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}
.mac-name-input {
  flex: 1;
  min-width: 140px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}
.color-trigger {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 2px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--swatch-color, var(--wao-primary));
  cursor: pointer;
  flex-shrink: 0;
}
.privacy-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  cursor: pointer;
  white-space: nowrap;
}
.swatch-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  width: 100%;
  padding-top: 4px;
}
.swatch-btn {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: var(--wao-radius-checkbox);
  background: var(--swatch-color, var(--wao-primary));
  cursor: pointer;
}
.swatch-btn.active {
  border-color: var(--wao-text);
}
.feed-list {
  display: grid;
  gap: 6px;
}
.feed-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.feed-meta {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
}
.feed-name {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}
.feed-meta small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.feed-meta small.is-error {
  color: var(--wao-danger-strong);
}
.feed-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.empty-tip {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.6;
}
.ics-form {
  display: grid;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--wao-space-1);
}
.color-field {
  display: grid;
  gap: 4px;
}
.color-field-label {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.privacy-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
}
.form-footer,
.dialog-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
@media (max-width: 560px) {
  .form-grid {
    grid-template-columns: 1fr;
  }
}
</style>
