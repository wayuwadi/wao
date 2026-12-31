<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import {
  staticDesktopHtml,
  htmlAddress,
  htmlLimit,
  isLocalHtml,
  localHtmlLink,
  type HtmlInput,
} from '@/utils/drawingHtml'

const props = defineProps<{ initial: HtmlInput; file?: File }>()
const emit = defineEmits<{ close: []; apply: [input: HtmlInput] }>()
const desktop = staticDesktopHtml()
const local = !props.initial.link || isLocalHtml(props.initial.link)
const tabs = desktop ? (['文件', '源码'] as const) : (['文件', '源码', '网址'] as const)
const mode = ref<string>(local || desktop ? '文件' : '网址')
const address = ref(local ? '' : props.initial.link)
const hash = ref(local && props.initial.link ? new URL(props.initial.link).hash : '')
const file = ref(props.file)
const source = ref(props.initial.page?.source ?? '')
const error = ref('')
const busy = ref(false)

const fileInput = ref<HTMLInputElement>()
const sourceInput = ref<HTMLTextAreaElement>()
const addressInput = ref<HTMLInputElement>()

async function focusPrimaryControl() {
  await nextTick()
  if (mode.value === '网址') addressInput.value?.focus()
  else if (mode.value === '源码') sourceInput.value?.focus()
  else fileInput.value?.focus()
}

function switchMode(tab: string) {
  if (busy.value || mode.value === tab) return
  mode.value = tab
  error.value = ''
  void focusPrimaryControl()
}

async function submit() {
  if (busy.value) return
  error.value = ''
  if (mode.value === '网址') {
    const link = htmlAddress(address.value)
    if (!link) {
      error.value = '请填写完整的 HTTP 或 HTTPS 网址。'
      addressInput.value?.focus()
      return
    }
    if (isLocalHtml(link)) {
      hash.value = new URL(link).hash
      mode.value = '文件'
      error.value = '已保留页面定位，请选择对应的本机 HTML 文件。'
      void focusPrimaryControl()
      return
    }
    emit('apply', { link })
    return
  }
  busy.value = true
  try {
    const upload = mode.value === '文件' ? file.value : undefined
    if (upload && !/\.html?$/i.test(upload.name)) {
      error.value = '请选择 .html 或 .htm 文件。'
      return
    }
    if ((upload?.size ?? new Blob([source.value]).size) > htmlLimit) {
      error.value = '单个页面不能超过 5 MB。'
      return
    }
    const content = upload ? await upload.text() : source.value
    if (!content.trim()) {
      error.value = '请选择非空文件或粘贴 HTML 源码。'
      return
    }
    emit('apply', {
      link: localHtmlLink(hash.value),
      page: {
        name: upload?.name ?? props.initial.page?.name ?? '页面.html',
        source: content,
      },
    })
  } catch {
    error.value = '文件读取失败，请重新选择。'
  } finally {
    busy.value = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || busy.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    return
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    void submit()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void focusPrimaryControl()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <SettingsDialogShell
    title="嵌入 HTML"
    icon="ri-code-box-line"
    width="520px"
    height="auto"
    appearance="compact"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <div class="html-fields">
      <div class="mode-tabs" role="tablist" aria-label="嵌入方式">
        <button
          v-for="tab in tabs"
          :key="tab"
          type="button"
          role="tab"
          :aria-selected="mode === tab"
          :class="{ active: mode === tab }"
          :disabled="busy"
          @click="switchMode(tab)"
        >
          {{ tab }}
        </button>
      </div>

      <template v-if="mode === '网址'">
        <label class="field">
          <span class="field-label">页面地址</span>
          <input
            ref="addressInput"
            v-model="address"
            placeholder="https:// 或 file:///…/demo.html#C01"
            @keydown.enter.stop.prevent="submit"
          />
        </label>
        <p class="field-hint">双击画板中的页面后加载，部分网站可能禁止嵌入显示。</p>
      </template>

      <template v-else>
        <label v-show="mode === '文件'" class="field">
          <span class="field-label">{{ file?.name || initial.page?.name || '选择单文件 HTML' }}</span>
          <input
            ref="fileInput"
            type="file"
            accept=".html,.htm,text/html"
            @change="file = ($event.target as HTMLInputElement).files?.[0]"
          />
        </label>
        <label v-if="mode === '源码'" class="field">
          <span class="field-label">HTML 源码</span>
          <textarea
            ref="sourceInput"
            v-model="source"
            rows="7"
            spellcheck="false"
            placeholder="粘贴完整页面"
          />
        </label>
        <label class="field">
          <span class="field-label">页内定位（可选）</span>
          <input v-model="hash" placeholder="#C01" @keydown.enter.stop.prevent="submit" />
        </label>
        <p class="field-hint">
          限 5 MB，随画板保存。{{
            desktop ? '当前环境仅静态预览，定位在网页版激活后生效。' : '双击激活运行，仅打开可信内容。'
          }}
        </p>
      </template>

      <p v-if="error" role="alert">{{ error }}</p>
    </div>

    <template #footer>
      <div class="html-footer">
        <WaoButton variant="secondary" :disabled="busy" @click="emit('close')">取消</WaoButton>
        <WaoButton variant="primary" :disabled="busy" @click="submit">
          {{ busy ? '读取中…' : '嵌入画板' }}
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.html-fields,
.field {
  display: grid;
  gap: var(--wao-space-1);
  min-width: 0;
}
.html-fields {
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
}
.mode-tabs {
  display: inline-flex;
  justify-self: start;
  gap: 2px;
  padding: 2px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
}
.mode-tabs button {
  min-height: 28px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.mode-tabs button:hover:not(:disabled) {
  color: var(--wao-text);
}
.mode-tabs button.active {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}
.mode-tabs button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.field-label {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
input,
textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-input);
  color: var(--wao-text);
  font: inherit;
  outline: none;
}
input:focus,
textarea:focus {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
textarea {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  resize: vertical;
}
.field-hint {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
[role='alert'] {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}
.html-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
</style>
