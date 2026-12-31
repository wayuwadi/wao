<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AiSettingsLayout from '@/components/ui/AiSettingsLayout.vue'
import AIModelFields from '@/components/ui/AIModelFields.vue'
import AiSettingsToggleRow from '@/components/ui/AiSettingsToggleRow.vue'
import AiSettingsSaveStatus from '@/components/ui/AiSettingsSaveStatus.vue'
import AiPromptEditor from '@/components/ui/AiPromptEditor.vue'
import { useAiModelCatalog } from '@/composables/aiModelCatalog'
import { noteSettingsDraft, rememberNoteSettingsDraft } from '@/utils/noteAiSettingsDraft'
import {
  fetchNoteAiSettings,
  saveNoteAiSettings,
  type NoteAiSettings,
  type NoteAiSettingsView,
} from '@/api/noteAiSettings'
import { useSessionStore } from '@/stores/session'
import { usePreferenceStore } from '@/stores/preferences'
import NoteImageModeSwitch from './NoteImageModeSwitch.vue'
import { useNoteImageMode } from '@/composables/noteImageMode'
import { useNoteDisplayPreferences } from '@/composables/noteDisplayPreferences'
const emit = defineEmits<{ saved: []; close: [] }>()
// progressive 保留既有调用接口；所有入口统一展示分项布局。
const props = withDefaults(
  defineProps<{
    progressive?: boolean
    closable?: boolean
    section?: 'capabilities' | 'titlePrompt' | 'polishPrompt' | 'imagePrompt' | 'thinkingPrompt' | 'thinkingImagePrompt' | 'execution'
  }>(),
  {
    progressive: false,
    closable: false,
    section: 'capabilities',
  },
)
const session = useSessionStore(),
  preferences = usePreferenceStore()
const imageMode = useNoteImageMode()
const noteDisplay = useNoteDisplayPreferences()
type Section =
  'display' | 'capabilities' | 'titlePrompt' | 'polishPrompt' | 'imagePrompt' | 'thinkingPrompt' | 'thinkingImagePrompt' | 'execution'
const active = ref<Section>('capabilities')
watch(
  () => props.section,
  (value) => {
    active.value = value
  },
  { immediate: true },
)
const items = [
  { id: 'display', label: '显示与图片', icon: 'ri-layout-line' },
  { id: 'capabilities', label: 'AI 能力', icon: 'ri-cpu-line' },
  { id: 'titlePrompt', label: '标题提示词', icon: 'ri-heading' },
  { id: 'polishPrompt', label: '正文润色', icon: 'ri-text' },
  { id: 'imagePrompt', label: '配图提示词', icon: 'ri-image-line' },
  { id: 'thinkingPrompt', label: '思考洞察', icon: 'ri-lightbulb-line' },
  { id: 'thinkingImagePrompt', label: '思考图样式', icon: 'ri-palette-line' },
  { id: 'execution', label: '执行安排', icon: 'ri-list-check-2' },
]
function selectSection(id: string) {
  if (items.some(item => item.id === id)) active.value = id as Section
}
defineExpose({ selectSection })
const promptLabels = {
  titlePrompt: '标题提示词',
  polishPrompt: '正文润色提示词',
  imagePrompt: '自动配图提示词',
  thinkingPrompt: '思考洞察提示词',
  thinkingImagePrompt: '思考图绘图提示词',
}
const promptField = computed(() =>
  active.value in promptLabels ? (active.value as keyof typeof promptLabels) : null,
)
const draft = ref<NoteAiSettings | null>(null),
  remote = ref<NoteAiSettingsView | null>(null)
const loading = ref(false),
  saving = ref(false),
  dirty = ref(false),
  conflict = ref(false)
const error = ref(''),
  status = ref(''),
  version = ref(''),
  storageError = ref('')
const navigationItems = computed(() =>
  items.map((item) => ({
    ...item,
    pending:
      !!draft.value &&
      !!remote.value &&
      (item.id === 'capabilities'
        ? ['model', 'reasoningEffort', 'title', 'polish', 'image', 'thinking'].some(
            (key) =>
              draft.value![key as keyof NoteAiSettings] !==
              remote.value!.settings[key as keyof NoteAiSettings],
          )
        : item.id === 'execution'
          ? draft.value.executionMode !== remote.value.settings.executionMode ||
            draft.value.maxConcurrent !== remote.value.settings.maxConcurrent
          : item.id in promptLabels
            ? draft.value[item.id as keyof typeof promptLabels] !==
                remote.value.settings[item.id as keyof typeof promptLabels] ||
              (item.id === 'polishPrompt' &&
                (draft.value.polishModel !== remote.value.settings.polishModel ||
                  draft.value.polishReasoningEffort !==
                    remote.value.settings.polishReasoningEffort))
            : false),
  })),
)
const {
  catalog,
  catalogError,
  catalogLoading,
  selectedEfforts,
  validationError,
  loadModels,
  reset,
} = useAiModelCatalog(draft, true)
const polishModel = computed(() => draft.value?.polishModel || 'gpt-6-luna')
const polishEffort = computed(() => draft.value?.polishReasoningEffort || 'low')
const polishCatalogModel = computed(() =>
  catalog.value?.models.find((item) => item.id === polishModel.value),
)
const polishEfforts = computed(() => polishCatalogModel.value?.reasoningEfforts || [])
const polishValidationError = computed(() => {
  if (!draft.value || !catalog.value) return ''
  if (!polishCatalogModel.value) return '目录中找不到润色模型，已有选择保留；请刷新目录或重新选择'
  if (!polishEfforts.value.includes(polishEffort.value))
    return '润色模型不支持所选思考深度，请重新选择'
  return ''
})
function normalizeSettings(value: NoteAiSettings): NoteAiSettings {
  return {
    ...value,
    thinking: value.thinking ?? true,
    thinkingPrompt: value.thinkingPrompt ?? '',
    thinkingImagePrompt: value.thinkingImagePrompt ?? '',
    polishModel: value.polishModel ?? 'gpt-6-luna',
    polishReasoningEffort: value.polishReasoningEffort ?? 'low',
  }
}
let generation = 0,
  applying = false,
  draftOwner = session.currentUser.id
function restore() {
  try {
    const retained = noteSettingsDraft(draftOwner)
    if (retained) {
      applying = true
      draft.value = normalizeSettings(retained.draft)
      version.value = retained.version
      dirty.value = true
      applying = false
      status.value = '已恢复本机未保存草稿'
    }
  } catch {
    storageError.value = '本机设置草稿读取失败，请保存到账号后再离开页面'
  }
}
function remember() {
  try {
    rememberNoteSettingsDraft(
      draftOwner,
      dirty.value && draft.value
        ? { draft: JSON.parse(JSON.stringify(draft.value)), version: version.value }
        : null,
    )
    storageError.value = ''
  } catch {
    storageError.value = '浏览器无法保存本机草稿，请保存到账号后再离开页面'
  }
}
watch(
  draft,
  () => {
    if (!applying && draft.value) {
      dirty.value = true
      status.value = '设置尚未保存'
      remember()
    }
  },
  { deep: true, flush: 'sync' },
)
function useRemote() {
  if (!remote.value) return
  applying = true
  draft.value = JSON.parse(JSON.stringify(remote.value.settings))
  version.value = remote.value.version
  dirty.value = false
  conflict.value = false
  applying = false
  error.value = ''
  status.value = '已读取保存的设置'
  remember()
}
async function load() {
  const ticket = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await fetchNoteAiSettings()
    result.settings = normalizeSettings(result.settings)
    if (ticket !== generation) return
    remote.value = result
    preferences.noteAiDefaults = { ...result.settings }
    if (!dirty.value) {
      useRemote()
      status.value = result.configured ? '已读取保存的设置' : '尚无历史设置，三项默认开启'
    } else {
      conflict.value = conflict.value || version.value !== result.version
      status.value = conflict.value
        ? '账号设置已更新，请对比后明确选择'
        : '最新配置已读取，保留你的设置草稿'
    }
  } catch (cause) {
    if (ticket === generation)
      error.value = cause instanceof Error ? cause.message : '读取失败，请重试'
  } finally {
    if (ticket === generation) loading.value = false
  }
}
function keepDraft() {
  if (!remote.value) return
  version.value = remote.value.version
  conflict.value = false
  error.value = ''
  status.value = '草稿已基于最新版本，点击保存后生效'
  remember()
}
async function save() {
  if (!draft.value || !remote.value || saving.value || loading.value || conflict.value) return
  if (validationError.value || polishValidationError.value) {
    error.value = validationError.value || polishValidationError.value
    return
  }
  const ticket = generation,
    submitted = {
      ...JSON.parse(JSON.stringify(draft.value)),
      polishModel: polishModel.value,
      polishReasoningEffort: polishEffort.value,
    } as NoteAiSettings
  saving.value = true
  error.value = ''
  try {
    const result = await saveNoteAiSettings(submitted, version.value)
    result.settings = normalizeSettings(result.settings)
    if (ticket !== generation) return
    remote.value = result
    version.value = result.version
    preferences.noteAiDefaults = { ...result.settings }
    dirty.value = JSON.stringify(draft.value) !== JSON.stringify(submitted)
    if (!dirty.value) {
      applying = true
      draft.value = structuredClone(result.settings)
      applying = false
    }
    status.value = dirty.value ? '提交的设置已保存，最新修改仍待保存' : '设置已保存'
    remember()
    emit('saved')
  } catch (cause) {
    if (ticket !== generation) return
    const code =
      (cause as { status?: number; response?: { status?: number } })?.status ??
      (cause as { response?: { status?: number } })?.response?.status
    if (code === 409) {
      conflict.value = true
      remote.value = null
      error.value = '其他页面或设备已修改设置，草稿仍保留。请重新读取并对比后保存。'
    } else error.value = cause instanceof Error ? cause.message : '保存失败，设置草稿仍保留'
  } finally {
    if (ticket === generation) saving.value = false
  }
}
function close() {
  remember()
  emit('close')
}
watch(
  () => session.currentUser.id,
  () => {
    generation++
    draftOwner = session.currentUser.id
    applying = true
    draft.value = null
    dirty.value = false
    conflict.value = false
    version.value = ''
    remote.value = null
    applying = false
    saving.value = false
    status.value = ''
    storageError.value = ''
    restore()
    reset()
    void load()
  },
  { flush: 'sync' },
)
restore()
onMounted(load)
onBeforeUnmount(() => {
  generation++
  remember()
})
</script>
<template>
  <section class="note-ai-settings-form">
    <AiSettingsLayout
      :items="navigationItems"
      :active="active"
      :scope-note="'小记 AI 保存组\n配图提示词与文档共用'"
      @update:active="selectSection"
    >
      <template #engine
        ><AIModelFields
          v-if="draft && active === 'polishPrompt'"
          :model="polishModel"
          :reasoning-effort="polishEffort"
          @update:model="draft.polishModel = $event"
          @update:reasoning-effort="draft.polishReasoningEffort = $event"
          :catalog="catalog"
          :efforts="polishEfforts"
          :loading="catalogLoading"
          :disabled="loading || saving"
          :error="catalogError || polishValidationError"
          scope="正文润色"
          default-effort="low"
          description="整篇与选段润色共用，保存后用于下一次任务。"
          @refresh="loadModels"
        /><AIModelFields
          v-else-if="draft && active !== 'display'"
          v-model:model="draft.model"
          v-model:reasoning-effort="draft.reasoningEffort"
          :catalog="catalog"
          :efforts="selectedEfforts"
          :loading="catalogLoading"
          :disabled="loading || saving"
          :error="catalogError || validationError"
          scope="小记"
          allow-default
          description="用于标题、标签、总览图与思考图；正文润色单独配置。"
          @refresh="loadModels"
        />
        <p v-else-if="active !== 'display'" role="status">
          {{ loading ? '正在读取小记 AI 设置…' : '小记 AI 设置尚未读取' }}
        </p></template
      >
      <p v-if="loading && draft" role="status">正在读取小记 AI 设置…</p>
      <section v-if="active === 'display'" class="display-settings">
        <div class="section-heading">
          <h3>编辑时的图片显示</h3>
        </div>
        <NoteImageModeSwitch v-model="imageMode" />
        <div class="section-heading section-heading-spaced">
          <h3>系统文章的表达</h3>
        </div>
        <AiSettingsToggleRow
          :model-value="noteDisplay.settings.value.distinguishSystem"
          @update:model-value="noteDisplay.update({ distinguishSystem: $event })"
          title="区分系统文章"
          description="关闭后使用普通卡片底色，来源和筛选继续保留。"
          icon="ri-palette-line"
          control-label="区分系统文章"
        />
        <label class="system-color-field"
          >系统文章颜色<input
            type="color"
            aria-label="系统文章颜色"
            :value="noteDisplay.settings.value.systemColor"
            :disabled="!noteDisplay.settings.value.distinguishSystem"
            @input="noteDisplay.update({ systemColor: ($event.target as HTMLInputElement).value })"
          /><span class="system-color-value">{{ noteDisplay.settings.value.systemColor }}</span
          ><button
            type="button"
            class="neutral-action"
            @click="noteDisplay.update({ systemColor: '#7c83b8' })"
          >
            恢复默认颜色
          </button></label
        >
        <div
          class="system-color-preview"
          :style="{
            background: noteDisplay.settings.value.distinguishSystem
              ? `color-mix(in srgb, ${noteDisplay.settings.value.systemColor} 3%, var(--wao-bg-card))`
              : 'var(--wao-bg-card)',
          }"
        >
          系统 · 文章标题<span>来源底色预览</span>
        </div>
      </section>
      <fieldset v-if="draft && active !== 'display'" :disabled="loading || saving">
        <p v-if="active === 'imagePrompt'" class="identity-default-link">
          生活场景按需使用默认形象，信息图优先。<RouterLink to="/digital-members"
            >管理默认形象</RouterLink
          >
        </p>
        <template v-if="active === 'capabilities'"
          ><div class="section-heading">
            <h3>自动整理</h3>
          </div>
          <div class="auto-list">
            <AiSettingsToggleRow
              v-model="draft.title"
              title="润色标题"
              description="保留手动标题，只整理自动生成的标题。"
              icon="ri-heading"
              control-label="保存后润色标题"
            />
            <AiSettingsToggleRow
              v-model="draft.polish"
              title="润色正文"
              description="整理表达，原稿继续保留。"
              icon="ri-text"
              control-label="保存后润色正文"
            />
            <AiSettingsToggleRow
              v-model="draft.image"
              title="自动配图"
              description="已有自动配图保留，避免重复生成。"
              icon="ri-image-line"
              control-label="保存后自动配图"
            />
            <AiSettingsToggleRow
              :model-value="draft.thinking ?? true" @update:model-value="draft.thinking = $event"
              title="思考图"
              description="提炼关系与待验证问题，生成独立思考图。"
              icon="ri-lightbulb-line"
              control-label="保存后自动生成思考图"
            />
          </div>
          <div class="behavior-note">
            <i class="ri-information-line" aria-hidden="true"></i
            ><span>仅作用于后续新建和修改的小记，不处理历史内容。</span>
          </div>
          <details class="usage-details">
            <summary>处理范围与字数限制</summary>
            <p>关闭后停止自动写回，手动单项执行仍可用。</p>
            <p>整篇润色上限 12000 字，选段润色上限 4000 字；自动配图需至少 80 字。</p>
          </details></template
        >
        <template v-else-if="promptField"
          ><div class="section-heading">
            <div>
              <h3>{{ items.find((item) => item.id === promptField)?.label }}</h3>
              <p>
                {{
                  promptField === 'polishPrompt'
                    ? '留空沿用默认提示词。'
                    : promptField === 'thinkingPrompt'
                      ? '控制思考图的提炼方向，保存后重做思考图生效。'
                      : promptField === 'thinkingImagePrompt'
                        ? '控制思考图的构图与风格，保存后用于后续重做。'
                        : '留空沿用默认提示词，保存后生效。'
                }}
              </p>
            </div>
            <span class="default-tag">{{
              draft[promptField] ? '自定义提示词' : '默认提示词'
            }}</span>
          </div>
          <AiPromptEditor
            :model-value="draft[promptField] ?? ''" @update:model-value="draft[promptField] = $event"
            :editor-id="`note-${promptField}`"
            :label="promptLabels[promptField]"
            :default-value="remote?.defaultPrompts?.[promptField]"
            empty-uses-default
        /></template>
        <template v-else
          ><div class="section-heading">
            <h3>执行安排</h3>
          </div>
          <div class="behavior-note">
            <i class="ri-information-line" aria-hidden="true"></i>
            <span>标题、正文、标签与配图按独立任务并行处理，互不阻塞。</span>
          </div></template
        >
      </fieldset>
      <div v-if="conflict && remote" class="settings-conflict" role="alert">
        <strong>保留了你的未保存草稿</strong>
        <p>草稿基于版本 {{ version }}，账号当前为版本 {{ remote.version }}。</p>
        <details>
          <summary>查看账号当前设置</summary>
          <p>
            模型：{{ remote.settings.model || '默认模型' }}；思考深度：{{
              remote.settings.reasoningEffort
            }}
          </p>
          <p>
            正文润色：{{ remote.settings.polishModel || 'gpt-6-luna' }}；思考深度：{{
              remote.settings.polishReasoningEffort || 'low'
            }}
          </p>
          <p>
            润色标题：{{ remote.settings.title ? '开启' : '关闭' }}；润色正文：{{
              remote.settings.polish ? '开启' : '关闭'
            }}；自动配图：{{ remote.settings.image ? '开启' : '关闭' }}
          </p>
          <p>执行方式：独立任务并行，无成员入队数量上限</p>
          <template v-for="(label, field) in promptLabels" :key="field"
            ><h4>{{ label }}</h4>
            <pre>{{ remote.settings[field] || '沿用默认' }}</pre>
          </template>
        </details>
        <button type="button" :disabled="loading || saving" @click="keepDraft">
          保留草稿，基于最新版本</button
        ><button type="button" :disabled="loading || saving" @click="useRemote">
          使用账号当前设置
        </button>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }} · 未保存设置仍保留</p>
      <p v-if="storageError" class="error" role="alert">{{ storageError }}</p>
      <template #footer
        ><AiSettingsSaveStatus
          v-if="active !== 'display'"
          :text="saving ? '设置保存中…' : storageError || error || status"
          :dirty="dirty"
          :loading="loading"
          :saving="saving"
          :error="!!(storageError || error || conflict)"
          hint="保存小记 AI 分项，下一次生成生效"
        />
        <p v-else class="display-footer-note">显示偏好在当前浏览器立即生效，按账号记住</p>
        <div class="footer-actions">
          <button
            v-if="active !== 'display'"
            class="neutral-footer-action"
            type="button"
            :disabled="loading || saving"
            @click="load"
          >
            <i class="ri-refresh-line" aria-hidden="true"></i>
            {{ error ? '重新读取 / 重试' : '刷新设置' }}</button
          ><button v-if="closable" class="neutral-action" type="button" @click="close">关闭</button
          ><button
            v-if="active !== 'display'"
            class="primary"
            type="button"
            :disabled="!draft || !remote || loading || saving || conflict"
            @click="save"
          >
            {{ saving ? '保存中…' : error && !conflict ? '重试保存' : '保存小记 AI 设置' }}
          </button>
        </div></template
      >
    </AiSettingsLayout>
  </section>
</template>
<style scoped>
.note-ai-settings-form {
  width: 100%;
  min-width: 0;
  display: flex;
  flex: 1;
  min-height: 0;
  height: 100%;
}
.auto-list {
  display: grid;
  gap: 0;
}
.section-heading-spaced {
  margin-top: 24px;
}
.identity-default-link {
  margin: 0 0 14px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.6;
}
.identity-default-link a {
  margin-left: 6px;
  color: var(--wao-primary-text);
  text-decoration: none;
  font-weight: 500;
}
.identity-default-link a:hover {
  text-decoration: underline;
}
.usage-details {
  margin-top: 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.usage-details summary {
  cursor: pointer;
  color: var(--wao-text-2);
}
.display-footer-note {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.neutral-action,
.footer-actions .neutral-footer-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-text-2);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-control);
}
.footer-actions .neutral-footer-action {
  padding: 8px 14px;
}
.neutral-action:hover:not(:disabled),
.footer-actions .neutral-footer-action:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.system-color-field {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin: 18px 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}
.system-color-field input {
  width: 44px;
  height: 36px;
  cursor: pointer;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  padding: 4px;
}
.system-color-value {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.system-color-preview {
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: 18px 20px;
  font-weight: 600;
  color: var(--wao-text);
}
.system-color-preview span {
  display: block;
  margin-top: 8px;
  font-size: var(--wao-font-caption);
  font-weight: 400;
  color: var(--wao-text-3);
}
</style>
