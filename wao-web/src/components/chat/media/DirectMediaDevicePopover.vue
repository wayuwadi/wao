<script setup lang="ts">
import { computed, ref } from 'vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import { canOpenPrivacySettings, openPrivacySettings } from '@/services/directMediaBridge'
import { useDirectMedia } from '@/stores/directMedia'

defineProps<{ anchor: HTMLElement }>()
const emit = defineEmits<{ close: [] }>()
const media = useDirectMedia()
const authorizing = ref(false)

const cameraOptions = computed(() =>
  media.devices.cameras.map((item) => ({ value: item.deviceId, label: item.label })),
)
const microphoneOptions = computed(() =>
  media.devices.microphones.map((item) => ({ value: item.deviceId, label: item.label })),
)
const speakerOptions = computed(() =>
  media.devices.speakers.map((item) => ({ value: item.deviceId, label: item.label })),
)
/**
 * 麦克风三态：未授权（WebKit 授权前隐藏列表，不代表没有硬件）/ 已拒绝 / 已授权但确实 0 个设备。
 * 任何情况下都不禁用「开麦」。
 */
const micState = computed<'ready' | 'unauthorized' | 'denied' | 'none'>(() => {
  if (media.microphoneAccess === 'denied' && !microphoneOptions.value.length) return 'denied'
  if (media.microphoneNeedsPermission) return 'unauthorized'
  return microphoneOptions.value.length ? 'ready' : 'none'
})
const micPlaceholder = computed(() => {
  if (micState.value === 'unauthorized') return '未授权麦克风（点击授权或直接开麦后可选择）'
  if (micState.value === 'denied') return '麦克风权限已被拒绝'
  if (micState.value === 'ready') return '系统默认麦克风（可切换）'
  return '未检测到可用麦克风'
})
const canOpenMicSettings = computed(() => micState.value === 'denied' && canOpenPrivacySettings())
/** 摄像头同理：授权前列表为空不等于没有摄像头。 */
const cameraPlaceholder = computed(() => {
  if (cameraOptions.value.length) return '系统默认摄像头（可切换）'
  return media.devices.revealed?.camera === false && !media.cameraOn
    ? '未授权摄像头（开启摄像头后可选择）'
    : '未检测到摄像头'
})

async function authorize() {
  if (authorizing.value) return
  authorizing.value = true
  try {
    await media.authorizeMicrophone()
  } finally {
    authorizing.value = false
  }
}
</script>

<template>
  <WaoPopover :anchor="anchor" width="300px" @close="emit('close')">
    <div class="dm-devices dm-ui" role="group" aria-label="音视频设备" data-testid="dm-devices">
      <div class="dm-devices-head">
        <strong>音视频设备</strong>
        <span>切换后画面和声音不会中断</span>
      </div>
      <div class="dm-devices-field">
        <span>摄像头</span>
        <WaoSelect
          :model-value="media.selectedDevices.camera || null"
          :options="cameraOptions"
          :placeholder="cameraPlaceholder"
          aria-label="选择摄像头"
          :disabled="!cameraOptions.length"
          size="compact"
          block
          preserve-focus
          @change="media.switchCamera"
        />
      </div>
      <div class="dm-devices-field" :data-mic-state="micState" data-testid="dm-devices-mic">
        <span>麦克风</span>
        <WaoSelect
          :model-value="media.selectedDevices.microphone || null"
          :options="microphoneOptions"
          :placeholder="micPlaceholder"
          aria-label="选择麦克风"
          :disabled="!microphoneOptions.length"
          size="compact"
          block
          preserve-focus
          @change="media.switchMicrophone"
        />
        <div v-if="micState === 'unauthorized'" class="dm-devices-mic-guide" data-testid="dm-mic-unauthorized">
          <span>尚未授权麦克风，浏览器不会列出设备；「开麦」仍可直接使用。</span>
          <button
            type="button"
            class="dm-ctl dm-devices-mic-authorize"
            :disabled="authorizing"
            data-testid="dm-mic-authorize"
            @click="authorize"
          >
            <i :class="authorizing ? 'ri-loader-4-line' : 'ri-mic-line'" aria-hidden="true" />
            {{ authorizing ? '正在检测…' : '授权并检测麦克风' }}
          </button>
        </div>
        <div v-else-if="micState === 'denied'" class="dm-devices-mic-guide is-denied" data-testid="dm-mic-denied">
          <span>请在浏览器地址栏或「系统设置 → 隐私与安全性 → 麦克风」中允许 WAO。</span>
          <button
            v-if="canOpenMicSettings"
            type="button"
            class="dm-ctl"
            @click="openPrivacySettings('microphone')"
          >
            打开系统设置
          </button>
          <button type="button" class="dm-ctl" :disabled="authorizing" @click="authorize">重新检测</button>
        </div>
        <small v-else-if="micState === 'none'" data-testid="dm-mic-none">已授权，但未检测到可用麦克风，请连接后重试</small>
        <small v-else>已开启回声消除、降噪与自动音量</small>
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
      <div class="dm-devices-field dm-devices-scope" data-testid="dm-scope-setting">
        <span>悬浮视频框显示范围</span>
        <div class="dm-scope-seg" role="radiogroup" aria-label="悬浮视频框显示范围">
          <button
            type="button"
            role="radio"
            class="dm-scope-opt"
            :class="{ 'is-active': media.pipScope === 'wao-only' }"
            :aria-checked="media.pipScope === 'wao-only'"
            data-testid="dm-scope-wao-only"
            @click="media.setPipScope('wao-only')"
          >
            <i class="ri-window-line" aria-hidden="true" />仅 WAO 内
          </button>
          <button
            type="button"
            role="radio"
            class="dm-scope-opt"
            :class="{ 'is-active': media.pipScope === 'always-on-top' }"
            :aria-checked="media.pipScope === 'always-on-top'"
            data-testid="dm-scope-always-on-top"
            @click="media.setPipScope('always-on-top')"
          >
            <i class="ri-pushpin-2-fill" aria-hidden="true" />跨应用悬浮
          </button>
        </div>
        <small v-if="!media.nativeFloatingPipSupported" class="dm-scope-hint" data-testid="dm-scope-browser-hint">
          <i class="ri-information-line" aria-hidden="true" />
          跨应用桌面悬浮在 WAO 桌面客户端下生效，浏览器端已同步记住此偏好
        </small>
        <small v-else>
          {{ media.pipScope === 'always-on-top' ? '切去其他应用时保持悬浮伴随' : '切去其他应用时自动隐匿，回到 WAO 立刻显现' }}
        </small>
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

.dm-devices-mic-guide {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.dm-devices-mic-guide.is-denied {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.dm-devices-mic-guide.is-denied > span {
  flex: 1 1 100%;
}

/* 提示卡内的主操作：主色填充，浅色 / 深色 / 夜幕赛博下都与淡色卡片边界分明。 */
.dm-devices.dm-ui .dm-devices-mic-guide > button.dm-ctl.dm-devices-mic-authorize[type='button'] {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 600;
}

.dm-devices.dm-ui .dm-devices-mic-guide > button.dm-ctl.dm-devices-mic-authorize[type='button']:not(:disabled):hover {
  border-color: var(--wao-primary-hover);
  background: var(--wao-primary-hover);
  color: var(--wao-on-primary);
}

.dm-devices-scope {
  padding-top: 8px;
  border-top: 1px solid var(--wao-line);
}

.dm-scope-seg {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.dm-devices.dm-ui .dm-scope-seg > button.dm-scope-opt[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.dm-devices.dm-ui .dm-scope-seg > button.dm-scope-opt[type='button']:hover {
  color: var(--wao-text);
  background: var(--wao-bg-hover);
}

.dm-devices.dm-ui .dm-scope-seg > button.dm-scope-opt.is-active[type='button'],
.dm-devices.dm-ui .dm-scope-seg > button.dm-scope-opt.is-active[type='button']:hover {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
}

.dm-devices.dm-ui .dm-scope-seg > button.dm-scope-opt[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.dm-scope-hint {
  display: inline-flex;
  align-items: flex-start;
  gap: 5px;
  padding: 6px 8px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  line-height: 1.45;
}

.dm-scope-hint > i {
  flex: none;
  margin-top: 1px;
}
</style>
