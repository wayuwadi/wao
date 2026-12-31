<script setup lang="ts">
import { computed } from 'vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import {
  useNotificationSound,
  type NotificationSoundId,
} from '@/utils/notificationSound'

const { sound, volume, isMuted, options, setSound, setVolume, preview } = useNotificationSound()

const volumeIcon = computed(() => {
  if (isMuted.value) return 'ri-volume-mute-line'
  if (volume.value < 50) return 'ri-volume-down-line'
  return 'ri-volume-up-line'
})

const sliderTrackStyle = computed(() => ({
  '--wao-slider-progress': `${sound.value === 'none' ? 0 : volume.value}%`,
}))

function onSoundChange(value: string | number) {
  setSound(value as NotificationSoundId, true)
}

function onVolumeInput(event: Event) {
  const target = event.target as HTMLInputElement
  setVolume(Number(target.value), false)
}

function onVolumeCommit(event: Event) {
  const target = event.target as HTMLInputElement
  setVolume(Number(target.value), true)
}
</script>

<template>
  <section class="notification-sound-pref" aria-labelledby="notification-sound-title">
    <div class="sound-head">
      <h3 id="notification-sound-title" class="sound-title">
        <i class="ri-music-2-line" aria-hidden="true"></i>
        <span>通知声音</span>
      </h3>
    </div>

    <div class="sound-picker-row">
      <WaoSelect
        id="notification-sound-select"
        class="sound-select"
        :model-value="sound"
        :options="options"
        aria-label="通知声音"
        @change="onSoundChange"
      />
      <WaoButton
        variant="ghost"
        size="sm"
        class="sound-preview-btn"
        :disabled="isMuted"
        aria-label="试听当前通知声音"
        @click="preview"
      >
        <i class="ri-play-circle-line" aria-hidden="true"></i>
        <span>试听</span>
      </WaoButton>
    </div>

    <div class="sound-volume-row" :class="{ muted: sound === 'none' }">
      <span class="volume-icon" aria-hidden="true">
        <i :class="volumeIcon"></i>
      </span>
      <input
        id="notification-sound-volume"
        type="range"
        class="volume-slider"
        min="0"
        max="100"
        step="1"
        :value="volume"
        :disabled="sound === 'none'"
        :style="sliderTrackStyle"
        aria-label="通知声音音量"
        :aria-valuetext="sound === 'none' ? '已静音' : `${volume}%`"
        @input="onVolumeInput"
        @change="onVolumeCommit"
      />
      <output class="volume-value" for="notification-sound-volume">{{ volume }}%</output>
    </div>
  </section>
</template>

<style scoped>
.notification-sound-pref {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  margin: var(--wao-space-3) 0;
  padding-top: var(--wao-space-3);
  border-top: 1px solid var(--wao-divider);
}

.sound-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.sound-title {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.sound-title > i {
  font-size: var(--wao-font-section);
  color: var(--wao-text-2);
}

.sound-picker-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  max-width: 480px;
}

.sound-select {
  flex: 1 1 auto;
  min-width: 0;
}

.sound-preview-btn {
  flex: none;
  border-color: transparent;
  background: transparent;
  color: var(--wao-text-2);
}

.sound-preview-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.sound-volume-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  max-width: 480px;
}

.sound-volume-row.muted {
  opacity: 0.55;
}

.volume-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
}

.volume-slider {
  flex: 1 1 auto;
  min-width: 0;
  height: 6px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  border-radius: var(--wao-radius-pill);
  background: linear-gradient(
    to right,
    var(--wao-text-2) 0%,
    var(--wao-text-2) var(--wao-slider-progress, 100%),
    var(--wao-line-control) var(--wao-slider-progress, 100%),
    var(--wao-line-control) 100%
  );
  cursor: pointer;
}

.volume-slider:disabled {
  cursor: not-allowed;
}

.volume-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  border: 1.5px solid var(--wao-text-2);
  cursor: pointer;
}

.volume-slider::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  border: 1.5px solid var(--wao-text-2);
  cursor: pointer;
}

.volume-slider:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 4px;
}

.volume-value {
  flex: none;
  min-width: 44px;
  text-align: right;
  font-family: var(--wao-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

@media (pointer: coarse) {
  .volume-slider::-webkit-slider-thumb {
    width: 24px;
    height: 24px;
  }

  .volume-slider::-moz-range-thumb {
    width: 24px;
    height: 24px;
  }
}
</style>
