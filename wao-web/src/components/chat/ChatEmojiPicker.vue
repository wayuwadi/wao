<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { emojiFile, importEmoji, installedEmoji, type ChatEmoji, type EmojiPack } from '@/utils/chatEmoji'
const emit = defineEmits<{ select: [File]; text: [string]; close: [] }>()
const pack = shallowRef<EmojiPack | null>(null), loading = ref(true), error = ref(''), query = ref('')
const input = ref<HTMLInputElement>()
const dialog = ref<HTMLElement>()
function outside(event: PointerEvent) {
  const target = event.target
  if (target instanceof Element && !dialog.value?.contains(target) && !target.closest('[aria-controls="chat-emoji-picker"]')) emit('close')
}
const items = computed(() => {
  const term = query.value.trim().toLowerCase()
  return pack.value?.items.filter(e => (e.label + ' ' + e.key).toLowerCase().includes(term)) ?? []
})
onMounted(async () => {
  document.addEventListener('pointerdown', outside)
  pack.value = await installedEmoji()
  loading.value = false
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside))
async function loadFiles(event: Event) {
  const files = (event.target as HTMLInputElement).files
  if (!files?.length) return
  try { pack.value = await importEmoji(files); error.value = '' }
  catch (e) { error.value = String(e) }
}
async function choose(item: ChatEmoji) {
  if (!pack.value || loading.value) return
  loading.value = true
  try { emit('select', await emojiFile(pack.value, item)) }
  catch (e) { error.value = String(e) }
  finally { loading.value = false }
}
function sprite(item: ChatEmoji) {
  const scale = 25 / Math.max(item.width, item.height)
  return { width: item.width * scale + 'px', height: item.height * scale + 'px',
    backgroundSize: pack.value!.width * scale + 'px ' + pack.value!.height * scale + 'px',
    backgroundPosition: -item.x * scale + 'px ' + -item.y * scale + 'px' }
}
</script>
<template>
  <section id="chat-emoji-picker" ref="dialog" class="im-emoji-picker" role="dialog" aria-label="选择表情" @keydown.esc.stop="emit('close')">
    <input v-if="pack" v-model="query" type="search" class="im-field" aria-label="搜索表情" placeholder="搜索表情" />
    <small v-if="error" role="alert">{{ error }}</small>
    <small v-if="loading && !pack" role="status">正在读取表情…</small>
    <div v-if="pack" class="im-emoji-grid" :style="{ '--im-emoji-sheet': 'url(' + pack.image + ')' }">
      <button v-for="item in items" :key="item.key" :title="item.label" :aria-label="item.label" :disabled="loading" @click="choose(item)">
        <span aria-hidden="true" :style="sprite(item)" />
      </button>
      <small v-if="!items.length">没有匹配的表情</small>
    </div>
    <template v-else-if="!loading">
      <div class="im-emoji-grid"><button v-for="item in ['😀','😂','😊','🥰','🤔','👍','👏','🙏','🎉','❤️','👀','✅']" :key="item" @click="emit('text', item)">{{ item }}</button></div>
      <button class="im-more" @click="input?.click()">选择本机飞书默认表情文件</button>
      <input ref="input" type="file" hidden multiple accept=".png,.json" @change="loadFiles" />
    </template>
  </section>
</template>
