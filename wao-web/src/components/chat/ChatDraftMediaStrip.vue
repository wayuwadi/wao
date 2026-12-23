<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

export interface DraftMediaItem {
  id: string
  file?: File
  src?: string
  name: string
  number: number
}

const DRAG_MIME = 'application/x-wao-draft-media-id'

const props = withDefaults(
  defineProps<{
    items: DraftMediaItem[]
    hoveredId?: string | null
    canAdd?: boolean
    disabled?: boolean
    reorderable?: boolean
  }>(),
  {
    hoveredId: null,
    canAdd: false,
    disabled: false,
    reorderable: true,
  },
)

const emit = defineEmits<{
  remove: [id: string]
  preview: [id: string]
  reorder: [fromId: string, toId: string, position: 'before' | 'after']
  hover: [id: string | null]
  add: []
}>()

const objectUrls = ref<Record<string, string>>({})
const fileMap = new Map<string, { file: File; url: string }>()

function syncObjectUrls(list: DraftMediaItem[]) {
  const activeIds = new Set<string>()
  const nextUrls: Record<string, string> = {}
  for (const item of list) {
    activeIds.add(item.id)
    if (item.file) {
      const existing = fileMap.get(item.id)
      if (existing && existing.file === item.file) {
        nextUrls[item.id] = existing.url
      } else {
        if (existing) URL.revokeObjectURL(existing.url)
        const url = URL.createObjectURL(item.file)
        fileMap.set(item.id, { file: item.file, url })
        nextUrls[item.id] = url
      }
    } else if (item.src) {
      nextUrls[item.id] = item.src
    }
  }
  for (const [id, record] of fileMap.entries()) {
    if (!activeIds.has(id)) {
      URL.revokeObjectURL(record.url)
      fileMap.delete(id)
    }
  }
  objectUrls.value = nextUrls
}

watch(() => props.items, syncObjectUrls, { immediate: true, deep: false })

onBeforeUnmount(() => {
  for (const record of fileMap.values()) {
    URL.revokeObjectURL(record.url)
  }
  fileMap.clear()
})

const stripRef = ref<HTMLElement>()
const draggingId = ref<string | null>(null)
const dropTarget = ref<{ id: string; position: 'before' | 'after' } | null>(null)
let suppressNextClick = false
let previousFocusedEl: HTMLElement | null = null

function onThumbMouseDown() {
  suppressNextClick = false
  const active = document.activeElement
  previousFocusedEl =
    active instanceof HTMLElement && !stripRef.value?.contains(active) ? active : null
}

function onThumbClick(id: string) {
  previousFocusedEl = null
  if (draggingId.value || suppressNextClick) {
    suppressNextClick = false
    return
  }
  emit('preview', id)
}

function restoreFocusAfterDrag() {
  const target = previousFocusedEl
  previousFocusedEl = null
  const active = document.activeElement
  const focusInStrip = active instanceof HTMLElement && Boolean(stripRef.value?.contains(active))
  if (target && target.isConnected && (focusInStrip || active === document.body)) {
    target.focus({ preventScroll: true })
  } else if (focusInStrip && active instanceof HTMLElement) {
    active.blur()
  }
}

function isInternalDrag(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer?.types ?? [])
  return Boolean(draggingId.value) || types.includes(DRAG_MIME)
}

function onDragStart(event: DragEvent, id: string) {
  if (!props.reorderable || props.disabled || props.items.length < 2) {
    event.preventDefault()
    return
  }
  draggingId.value = id
  dropTarget.value = null
  suppressNextClick = true
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(DRAG_MIME, id)
    event.dataTransfer.setData('text/plain', '')
  }
}

function onDragOver(event: DragEvent, targetId: string) {
  if (!props.reorderable || props.disabled || !isInternalDrag(event)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (draggingId.value === targetId) {
    dropTarget.value = null
    return
  }
  const el = event.currentTarget as HTMLElement | null
  const rect = el?.getBoundingClientRect()
  const position: 'before' | 'after' =
    rect && event.clientX > rect.left + rect.width / 2 ? 'after' : 'before'
  dropTarget.value = { id: targetId, position }
}

function onDragLeave(event: DragEvent, targetId: string) {
  if (!isInternalDrag(event)) return
  const current = event.currentTarget as HTMLElement | null
  if (current && event.relatedTarget instanceof Node && current.contains(event.relatedTarget)) {
    return
  }
  if (dropTarget.value?.id === targetId) dropTarget.value = null
}

function onDrop(event: DragEvent, targetId: string) {
  if (!props.reorderable || props.disabled || !isInternalDrag(event)) return
  event.preventDefault()
  event.stopPropagation()
  const fromId = draggingId.value || event.dataTransfer?.getData(DRAG_MIME) || ''
  const position = dropTarget.value?.id === targetId ? dropTarget.value.position : 'before'
  draggingId.value = null
  dropTarget.value = null
  queueMicrotask(() => {
    suppressNextClick = false
  })
  if (fromId && fromId !== targetId) {
    emit('reorder', fromId, targetId, position)
  }
  void nextTick(restoreFocusAfterDrag)
}

function onDragEnd() {
  draggingId.value = null
  dropTarget.value = null
  queueMicrotask(() => {
    suppressNextClick = false
  })
  restoreFocusAfterDrag()
}
</script>

<template>
  <div
    v-if="items.length"
    ref="stripRef"
    class="im-draft-media-strip"
    role="list"
    aria-label="待发送图片"
    @click.stop
  >
    <div
      v-for="item in items"
      :key="item.id"
      role="listitem"
      class="im-draft-media-card"
      :class="{
        'is-highlighted': hoveredId === item.id,
        'is-dragging': draggingId === item.id,
        'is-drop-before': dropTarget?.id === item.id && dropTarget.position === 'before',
        'is-drop-after': dropTarget?.id === item.id && dropTarget.position === 'after',
      }"
      :data-draft-media-id="item.id"
      :draggable="reorderable && !disabled && items.length > 1"
      @pointerenter="emit('hover', item.id)"
      @pointerleave="emit('hover', null)"
      @dragstart="onDragStart($event, item.id)"
      @dragover="onDragOver($event, item.id)"
      @dragleave="onDragLeave($event, item.id)"
      @drop="onDrop($event, item.id)"
      @dragend="onDragEnd"
    >
      <button
        type="button"
        class="im-draft-media-thumb"
        :aria-label="`预览图片 #${item.number} ${item.name}`"
        :title="`点击预览图片 #${item.number}（${item.name}）`"
        :disabled="disabled"
        @mousedown="onThumbMouseDown"
        @click="onThumbClick(item.id)"
      >
        <img
          v-if="objectUrls[item.id]"
          :src="objectUrls[item.id]"
          :alt="item.name"
          draggable="false"
        />
        <span class="im-draft-media-num" aria-hidden="true">#{{ item.number }}</span>
      </button>
      <button
        type="button"
        class="im-draft-media-remove"
        :aria-label="`移除 ${item.name}`"
        :title="`移除图片 #${item.number}`"
        :disabled="disabled"
        @mousedown.prevent
        @click.stop="emit('remove', item.id)"
      >
        <i class="ri-close-line" aria-hidden="true" />
      </button>
    </div>
    <button
      v-if="canAdd"
      type="button"
      class="im-draft-media-add"
      title="继续添加图片"
      aria-label="继续添加图片"
      :disabled="disabled"
      @mousedown.prevent
      @click="emit('add')"
    >
      <i class="ri-add-line" aria-hidden="true" />
    </button>
  </div>
</template>
