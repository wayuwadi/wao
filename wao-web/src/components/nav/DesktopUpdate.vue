<script setup lang="ts">
import { ref, watch } from 'vue'
import { Popover } from 'ant-design-vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{ host: NonNullable<Window['waoDesktop']> }>()
const open = ref(false)
watch(() => props.host.update.phase, phase => {
  open.value = phase === 'ready'
}, { immediate: true })
</script>

<template>
  <Popover v-if="host.update.phase === 'ready'" v-model:open="open" placement="bottomRight" trigger="click" :arrow="false">
    <button class="update-trigger" type="button" :aria-expanded="open" @keydown.esc="open = false">
      <i class="ri-arrow-up-circle-fill" aria-hidden="true"></i>新版本
    </button>
    <template #content>
      <section class="ready-card" aria-label="桌面版本更新" aria-live="polite" @keydown.esc="open = false">
        <header><i class="ri-arrow-up-circle-fill" aria-hidden="true"></i><strong>新版本已就绪</strong>
          <button type="button" aria-label="关闭更新提示" @click="open = false"><i class="ri-close-line"></i></button>
        </header>
        <p>{{ host.update.version }}{{ host.update.notes ? ' · ' + host.update.notes : '' }}</p>
        <p v-if="host.update.message.startsWith('请等待')" role="status">{{ host.update.message }}</p>
        <WaoButton class="restart" @click="host.restartUpdate()">重启并升级</WaoButton>
      </section>
    </template>
  </Popover>
</template>

<style scoped>
.update-trigger, .ready-card header, .ready-card header button { display: flex; align-items: center; gap: 6px; color: var(--wao-text); }
.update-trigger { white-space: nowrap; padding: 4px 10px; border-radius: var(--wao-radius-pill); border: 1px solid var(--wao-line); background: var(--wao-bg-card); cursor: pointer; font-size: var(--wao-font-help); }
.update-trigger:hover { background: var(--wao-bg-hover); }
.update-trigger i { font-size: var(--wao-font-section); }
.ready-card { width: min(268px, 75vw); padding: 4px; }
.ready-card header { font-size: var(--wao-font-section); }
.ready-card header i { font-size: var(--wao-font-title); }
.ready-card header button { margin-left: auto; cursor: pointer; border: none; background: transparent; color: var(--wao-text-3); }
.ready-card p { max-height: 10em; overflow: auto; margin: 12px 0; color: var(--wao-text-3); white-space: pre-line; overflow-wrap: anywhere; }
.ready-card .restart { width: 100%; height: 40px; background: var(--wao-text); color: var(--wao-bg-page); border: none; border-radius: var(--wao-radius-control); font-weight: 600; }
</style>
