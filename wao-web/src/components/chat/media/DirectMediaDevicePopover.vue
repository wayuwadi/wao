<script setup lang="ts">
import { computed } from 'vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import { useDirectMedia } from '@/stores/directMedia'

defineProps<{ anchor: HTMLElement }>()
const emit = defineEmits<{ close: [] }>()
const media = useDirectMedia()

const cameraOptions = computed(() =>
  media.devices.cameras.map((item) => ({ value: item.deviceId, label: item.label })),
)
const microphoneOptions = computed(() =>
  media.devices.microphones.map((item) => ({ value: item.deviceId, label: item.label })),
)
const speakerOptions = computed(() =>
  media.devices.speakers.map((item) => ({ value: item.deviceId, label: item.label })),
)
</script>

<template>
  <WaoPopover :anchor="anchor" width="300px" @close="emit('close')">
    <div class="dm-devices" role="group" aria-label="音视频设备">
      <div class="dm-devices-head">
        <strong>音视频设备</strong>
        <span>切换后画面和声音不会中断</span>
      </div>
      <div class="dm-devices-field">
        <span>摄像头</span>
        <WaoSelect
          :model-value="media.selectedDevices.camera || null"
          :options="cameraOptions"
          placeholder="未检测到摄像头"
          aria-label="选择摄像头"
          :disabled="!cameraOptions.length"
          size="compact"
          block
          preserve-focus
          @change="media.switchCamera"
        />
      </div>
      <div class="dm-devices-field">
        <span>麦克风</span>
        <WaoSelect
          :model-value="media.selectedDevices.microphone || null"
          :options="microphoneOptions"
          placeholder="未检测到麦克风"
          aria-label="选择麦克风"
          :disabled="!microphoneOptions.length"
          size="compact"
          block
          preserve-focus
          @change="media.switchMicrophone"
        />
        <small>已开启回声消除、降噪与自动音量</small>
      </div>
      <div class="dm-devices-field">
        <span>扬声器</span>
        <WaoSelect
          v-if="media.speakerSelectable"
          :model-value="media.selectedDevices.speaker || null"
          :options="speakerOptions"
          placeholder="系统默认扬声器"
          aria-label="选择扬声器"
          :disabled="!speakerOptions.length"
          size="compact"
          block
          preserve-focus
          @change="media.switchSpeaker"
        />
        <small v-else>当前环境跟随系统默认扬声器</small>
      </div>
    </div>
  </WaoPopover>
</template>

<style scoped>
.dm-devices {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 6px 8px;
  color: var(--wao-text);
}

.dm-devices-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dm-devices-head > strong {
  font-size: var(--wao-font-body);
  font-weight: 600;
}

.dm-devices-head > span,
.dm-devices-field > small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.dm-devices-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.dm-devices-field > span {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: 500;
}
</style>
