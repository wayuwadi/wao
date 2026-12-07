<script setup lang="ts">
import { ref } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { htmlAddress, htmlLimit, isLocalHtml, localHtmlLink, type HtmlInput } from '@/utils/drawingHtml'
import { isDesktopWorkspace } from '@/utils/desktopWorkspace'

const props = defineProps<{ initial: HtmlInput; file?: File }>()
const emit = defineEmits<{ close: []; apply: [input: HtmlInput] }>()
const desktop = isDesktopWorkspace()
const local = !props.initial.link || isLocalHtml(props.initial.link)
const mode = ref(local || desktop ? '文件' : '网址')
const address = ref(local ? '' : props.initial.link)
const hash = ref(local && props.initial.link ? new URL(props.initial.link).hash : '')
const file = ref(props.file)
const source = ref(props.initial.page?.source ?? '')
const error = ref('')
const busy = ref(false)

async function submit() {
  if (busy.value) return
  error.value = ''
  if (mode.value === '网址') {
    const link = htmlAddress(address.value)
    if (!link) { error.value = '请填写完整的 HTTP 或 HTTPS 网址。'; return }
    if (isLocalHtml(link)) {
      hash.value = new URL(link).hash
      mode.value = '文件'
      error.value = '已保留页面定位，请选择对应的本机 HTML 文件。'
      return
    }
    emit('apply', { link })
    return
  }
  busy.value = true
  try {
    const upload = mode.value === '文件' ? file.value : undefined
    if (upload && !/\.html?$/i.test(upload.name)) { error.value = '请选择 .html 或 .htm 文件。'; return }
    if ((upload?.size ?? new Blob([source.value]).size) > htmlLimit) { error.value = '单个页面不能超过 5 MB。'; return }
    const content = upload ? await upload.text() : source.value
    if (!content.trim()) { error.value = '请选择非空文件或粘贴 HTML 源码。'; return }
    emit('apply', { link: localHtmlLink(hash.value), page: {
      name: upload?.name ?? props.initial.page?.name ?? '页面.html', source: content,
    } })
  } catch { error.value = '文件读取失败，请重新选择。' }
  finally { busy.value = false }
}
</script>

<template>
  <SettingsDialogShell title="嵌入 HTML" icon="ri-code-box-line" width="520px" height="auto" @close="emit('close')">
    <div class="html-fields">
      <div class="html-actions">
        <WaoButton v-for="tab in (desktop ? ['文件', '源码'] : ['文件', '源码', '网址'])" :key="tab"
          :variant="mode === tab ? 'primary' : 'ghost'" :disabled="busy" @click="mode = tab; error = ''">{{ tab }}</WaoButton>
      </div>
      <template v-if="mode === '网址'">
        <label>页面地址<input v-model="address" placeholder="https:// 或 file:///…/demo.html#C01" @keydown.enter.prevent="submit" /></label>
        <p>双击画板中的页面后加载。部分网站禁止在其他页面中显示。</p>
      </template>
      <template v-else>
        <label v-show="mode === '文件'">{{ file?.name || initial.page?.name || '选择单文件 HTML' }}
          <input type="file" accept=".html,.htm,text/html" @change="file = ($event.target as HTMLInputElement).files?.[0]" />
        </label>
        <label v-if="mode === '源码'">HTML 源码<textarea v-model="source" rows="7" placeholder="粘贴完整页面" /></label>
        <label>页内定位（可选）<input v-model="hash" placeholder="#C01" @keydown.enter.prevent="submit" /></label>
        <p>页面副本随画板保存，限 5 MB。请将图片和样式内嵌到文件中。{{ desktop ? '桌面版仅静态预览，定位将在网页版激活后生效。' : '双击运行内联脚本，仅打开可信内容。' }}</p>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer><div class="html-actions">
      <WaoButton @click="emit('close')">取消</WaoButton>
      <WaoButton variant="primary" :disabled="busy" @click="submit">{{ busy ? '读取中…' : '嵌入画板' }}</WaoButton>
    </div></template>
  </SettingsDialogShell>
</template>

<style scoped>
.html-fields, label { display: grid; gap: var(--wao-space-1); min-width: 0; }
.html-fields { gap: var(--wao-space-2); padding: var(--wao-space-3); }
input, textarea { width: 100%; box-sizing: border-box; padding: var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-input); color: var(--wao-text); font: inherit; }
p { margin: 0; color: var(--wao-text-3); }
[role="alert"] { color: var(--wao-danger-strong); }
.html-actions { display: flex; gap: var(--wao-space-1); }
</style>
