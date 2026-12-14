<script setup lang="ts">
import { isMobileDevice } from '@/composables/viewport'
import { computed } from 'vue'
import type { Activity } from '@/api/presence'

const props = defineProps<{ state?: Activity; dot?: boolean }>()
const states: Record<Activity, [string, string]> = {
  WAO: ['正在使用 WAO', 'WAO 在前台，最近 1 分钟内有操作'],
  COMPUTER: ['电脑活跃', '最近 1 分钟内操作过电脑'],
  MOBILE: ['手机在线', '最近 1 分钟内手机端 WAO 在前台'],
  IDLE: ['暂时空闲', '电脑已有 1 至 5 分钟没有操作'],
  AWAY: ['已离开', '电脑已锁屏、息屏或超过 5 分钟没有操作'],
  ONLINE: ['在线', 'WAO 已连接，当前是否在电脑前未知'],
  OFFLINE: ['离线', '最近 1 分钟没有收到连接信号'],
}
const mobile = isMobileDevice()
const visibleState = computed(() => mobile && props.state && props.state !== 'OFFLINE' ? 'ONLINE' : props.state)
const info = computed(() => (visibleState.value && states[visibleState.value]) ||
  (props.dot ? undefined : ['状态未知', '暂未收到可共享的在线状态']))
</script>

<template>
  <span v-if="info" class="im-presence" :class="{ 'im-presence-dot': dot }" :data-state="visibleState"
    role="img" :aria-label="info[0]" :title="info.join(' · ')">
    <span v-if="!dot">{{ info[0] }}</span>
  </span>
</template>

<style scoped>
.im-presence {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  --indicator: var(--wao-text-weak);
}
.im-presence[data-state="MOBILE"],
.im-presence[data-state="WAO"] { --indicator: var(--wao-success); }
.im-presence[data-state="ONLINE"] { --indicator: var(--wao-success); }
.im-presence[data-state="COMPUTER"] { --indicator: var(--wao-primary); }
.im-presence[data-state="IDLE"] { --indicator: var(--wao-warning); }
.im-presence[data-state="AWAY"] { --indicator: color-mix(in srgb, var(--wao-warning) 55%, var(--wao-danger)); }
.im-presence::before {
  content: '';
  width: 8px;
  height: 8px;
  box-sizing: border-box;
  border-radius: var(--wao-radius-pill);
  background: var(--indicator);
}
.im-presence[data-state="ONLINE"]::before {
  background: transparent;
  border: 2px solid var(--indicator);
}
.im-presence-dot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  padding: 2px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
}
</style>
