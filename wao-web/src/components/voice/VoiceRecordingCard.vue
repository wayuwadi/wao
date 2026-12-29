<script setup lang="ts">
import { formatDurationMs, formatRecordedTime } from '@/utils/voiceRecordingContent'
import type { VoiceRecordingSummary } from '@/api/voiceRecordings'

defineProps<{
  item: VoiceRecordingSummary
  active: boolean
}>()

const emit = defineEmits<{
  select: []
  dragstart: [event: DragEvent]
  dragend: []
}>()
</script>

<template>
  <button
    type="button"
    class="rec-card"
    :class="{ active }"
    draggable="true"
    data-testid="voice-rec-card"
    @click="emit('select')"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <span class="rec-title">{{ item.title }}</span>
    <span class="rec-meta">{{ formatRecordedTime(item.recordedAt) }} · {{ formatDurationMs(item.durationMs) }}</span>
  </button>
</template>

<style scoped>
.rec-card {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-text);
  display: flex;
  flex-direction: column;
  gap: 3px;
  cursor: grab;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rec-card:active {
  cursor: grabbing;
}

.rec-card:hover {
  background: var(--wao-bg-hover);
}

.rec-card.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}

.rec-title {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.rec-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}
</style>
