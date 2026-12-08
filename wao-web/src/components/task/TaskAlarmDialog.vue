<script setup lang="ts">
import { localMinute, useTaskAlarms } from '@/composables/taskAlarms'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
const { editor, busy, ready, error, native, target, close, save, refresh } = useTaskAlarms()!
function later(minutes: number) {
  if (editor.value) editor.value.value = localMinute(Date.now() + minutes * 60000)
}
</script>
<template>
  <SettingsDialogShell v-if="editor" :title="editor.expected ? '修改闹钟' : '设置闹钟'" appearance="compact"
    icon="ri-alarm-line" width="440px" height="auto" :close-disabled="busy" @close="close">
    <div class="alarm-form">
      <strong>{{ target(editor.key).title }}</strong>
      <label>提醒时间（本机时间）<input v-model="editor.value" type="datetime-local" :disabled="busy" @keydown.enter.prevent="save()" /></label>
      <div class="presets">
        <WaoButton v-for="minutes in [10, 30, 60]" :key="minutes" :disabled="busy" @click="later(minutes)">
          {{ minutes === 60 ? '1 小时后' : minutes + ' 分钟后' }}
        </WaoButton>
      </div>
      <span>{{ native ? '仅在这台 Mac 上提醒一次。请允许 WAO Mac 发送通知，退出应用后仍可提醒。' : '仅在此设备的 WAO 内提醒一次。请保持页面打开，错过后会在下次打开时提示。' }}</span>
      <div v-if="error" role="alert">{{ error }} <WaoButton v-if="!ready" @click="refresh">重新读取</WaoButton></div>
    </div>
    <template #footer>
      <WaoButton v-if="editor.expected" class="remove" variant="ghost" :disabled="busy || !ready" @click="save(true)">取消闹钟</WaoButton>
      <WaoButton :disabled="busy" @click="close">关闭</WaoButton>
      <WaoButton variant="primary" :disabled="!ready" :loading="busy" @click="save()">保存闹钟</WaoButton>
    </template>
  </SettingsDialogShell>
</template>
<style scoped>
.alarm-form { display:grid; gap:var(--wao-space-2); padding:var(--wao-space-2); color:var(--wao-text); }
strong { overflow-wrap:anywhere; }
label,span { color:var(--wao-text-3); font-size:var(--wao-font-help); line-height:1.6; }
input { display:block; box-sizing:border-box; width:100%; margin-top:var(--wao-space-1); min-height:40px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); padding:var(--wao-space-1); color:var(--wao-text); background:var(--wao-bg-card); font-size:var(--wao-font-body); }
.presets { display:flex; flex-wrap:wrap; gap:var(--wao-space-1); }
.remove { margin-right:auto; }
.remove,[role=alert] { color:var(--wao-danger-strong); }
</style>
