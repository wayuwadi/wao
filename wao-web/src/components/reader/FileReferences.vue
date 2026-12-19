<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useDataStore } from '@/stores/data'
import { toast } from '@/composables/toast'
import AssetPreviewModal, { type AssetPreview } from '@/components/files/AssetPreviewModal.vue'
import { fileDisplayName } from '@/utils/files'
import { chatFileKind } from '@/utils/chatFilePreview'

const data = useDataStore()
const asset = ref<AssetPreview>()
async function follow(event: MouseEvent) {
  const href =
    event.target instanceof Element ? event.target.closest('a')?.getAttribute('href') : ''
  const match =
    /^#wao-file=(local|asset)\.([a-zA-Z0-9_-]{1,100})\.(\d{1,8})\.(\d{1,8})\.([a-f0-9]{64})?$/.exec(
      href ?? '',
    )
  if (!match) return
  event.preventDefault()
  event.stopImmediatePropagation()
  const [, kind, id, start, end, version] = match
  const anchor = { start: Number(start), end: Number(end), version }
  if (kind === 'local') {
    if (!window.waoLocalFile) return toast('请在保存引用的 Mac 上打开此文件')
    window.dispatchEvent(new CustomEvent('wao-file-open', { detail: { id, anchor } }))
  } else {
    if (data.loadStates.files === 'idle') await data.ensureDomainsLoaded?.(['files'])
    const f = data.files.find((item) => item.id === id)
    if (!f) return toast('未找到该资源，请检查访问权限或刷新资料列表')
    asset.value = {
      kind: chatFileKind(f.name, '') === 'markdown' ? 'markdown' : 'text',
      id,
      name: fileDisplayName(f),
      originalName: f.name,
      anchor,
    }
  }
}
onMounted(() => window.addEventListener('click', follow, true))
onBeforeUnmount(() => window.removeEventListener('click', follow, true))
</script>
<template><AssetPreviewModal v-if="asset" :asset="asset" @close="asset = undefined" /></template>
