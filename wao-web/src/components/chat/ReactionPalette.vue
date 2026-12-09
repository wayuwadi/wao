<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { installedEmoji, spriteStyle, type EmojiPack, type ChatEmoji } from '@/utils/chatEmoji'
import { defaultReactions, reactionLabel } from '@/utils/chatReactions'
const props = defineProps<{ anchor: HTMLElement; member: string }>()
const emit = defineEmits<{ choose: [value: string]; close: []; enter: []; leave: [] }>()
const panel = ref<HTMLElement>(),
  pos = ref({ left: 0, top: 0 }),
  positioned = ref(false)
const pack = shallowRef<EmojiPack | null>(null)
const key = 'wao.im.reactions.' + props.member
const recent = ref<string[]>([])
const countKey = key + '.count'
let counts: Record<string, number> = {}
try {
  counts = JSON.parse(localStorage.getItem(countKey) || '{}') || {}
} catch {
  /* 无使用次数 */
}
try {
  const saved = JSON.parse(localStorage.getItem(key) || '[]')
  if (Array.isArray(saved)) recent.value = saved.filter((x) => typeof x === 'string').slice(0, 14)
} catch {
  /* 无本地记录 */
}
const sprites = computed(
  () =>
    new Map(
      (pack.value?.items || [])
        .filter((e) => /^[\w-]{1,64}$/.test(e.key))
        .map((e) => ['fs|' + e.key + '|' + e.label.replace(/\|/g, '').slice(0, 48), e]),
    ),
)
const choices = computed(() =>
  sprites.value.size ? Array.from(sprites.value.keys()) : defaultReactions,
)
function style(e?: ChatEmoji) {
  if (!e || !pack.value) return
  return spriteStyle(pack.value, e, 23)
}
function place() {
  if (!panel.value) return
  const a = props.anchor.getBoundingClientRect(),
    b = panel.value.getBoundingClientRect()
  pos.value = {
    left: Math.max(6, Math.min(a.left, innerWidth - b.width - 6)),
    top:
      a.top >= b.height + 4
        ? a.top - b.height - 2
        : Math.min(innerHeight - b.height - 4, a.bottom + 2),
  }
  positioned.value = true
}
function choose(value: string) {
  try {
    counts[value] = (counts[value] || 0) + 1
    localStorage.setItem(countKey, JSON.stringify(counts))
    localStorage.setItem(
      key,
      JSON.stringify(
        [value, ...Object.keys(counts).filter((r) => r !== value)]
          .sort((a, b) => (counts[b] || 0) - (counts[a] || 0))
          .slice(0, 14),
      ),
    )
  } catch {
    /* 本次仍能回应 */
  }
  emit('choose', value)
}
function outside(e: Event) {
  if (!panel.value?.contains(e.target as Node) && !props.anchor.contains(e.target as Node))
    emit('close')
}
function esc(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    emit('close')
    props.anchor.focus()
  }
}
onMounted(async () => {
  place()
  window.addEventListener('resize', place)
  document.addEventListener('scroll', place, true)
  document.addEventListener('pointerdown', outside)
  document.addEventListener('keydown', esc)
  pack.value = await installedEmoji()
  await nextTick()
  place()
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', place)
  document.removeEventListener('scroll', place, true)
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('keydown', esc)
})
</script>
<template>
  <Teleport to="body"
    ><div
      ref="panel"
      class="im-reaction-palette"
      role="dialog"
      aria-label="选择回应表情"
      :style="{
        left: pos.left + 'px',
        top: pos.top + 'px',
        visibility: positioned ? 'visible' : 'hidden',
      }"
      @pointerenter="emit('enter')"
      @pointerleave="emit('leave')"
      @focusin="emit('enter')"
    >
      <small>默认表情</small>
      <div class="im-reaction-grid">
        <button
          v-for="value in choices"
          :key="value"
          :title="reactionLabel(value)"
          :aria-label="reactionLabel(value)"
          @click="choose(value)"
        >
          <span :style="style(sprites.get(value))">{{ sprites.has(value) ? '' : value }}</span>
        </button>
      </div>
      <template v-if="recent.length"
        ><small>最常使用</small>
        <div class="im-reaction-grid im-frequent">
          <button
            v-for="value in recent"
            :key="value"
            :title="reactionLabel(value)"
            @click="choose(value)"
          >
            <span :style="style(sprites.get(value))">{{
              sprites.has(value) ? '' : reactionLabel(value)
            }}</span>
          </button>
        </div></template
      >
    </div></Teleport
  >
</template>
