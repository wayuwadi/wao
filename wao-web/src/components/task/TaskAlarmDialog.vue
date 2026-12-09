<script setup lang="ts">
import { ref } from 'vue'
import TaskAlarmPicker from './TaskAlarmPicker.vue'
import { useTaskAlarms } from '@/composables/taskAlarms'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
const valid = ref(false)
const { editor, busy, ready, error, native, target, close, save, refresh } = useTaskAlarms()!
</script>
<template>
  <SettingsDialogShell v-if="editor" :title="editor.expected ? '修改闹钟' : '设置闹钟'" appearance="compact"
    icon="ri-alarm-line" width="536px" height="auto" :close-disabled="busy" @close="close">
    <div class="alarm-form">
      <strong>{{ target(editor.key).title }}</strong>
      <TaskAlarmPicker :key="editor.key" v-model="editor.value" :disabled="busy || !ready" @valid="valid = $event" @submit="save()" />
      <span>{{ native ? '仅在这台电脑上提醒一次。允许系统通知后，退出 WAO 仍可收到提醒。' : '仅此设备提醒一次。请保持页面打开，错过后会在下次打开时提示。' }}</span>
      <div v-if="error" role="alert">{{ error }} <WaoButton v-if="!ready" @click="refresh">重新读取</WaoButton></div>
    </div>
    <template #footer>
      <div class="actions">
        <WaoButton v-if="editor.expected" class="remove" variant="ghost" :disabled="busy || !ready" @click="save(true)">取消闹钟</WaoButton>
        <WaoButton :disabled="busy" @click="close">取消</WaoButton>
        <WaoButton variant="primary" :disabled="!ready || !valid" :loading="busy" @click="save()">保存闹钟</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>
<style scoped>
.alarm-form { display:grid; gap:var(--wao-space-2); padding:0 clamp(12px, 4vw, 24px) var(--wao-space-2); color:var(--wao-text); }
strong { overflow-wrap:anywhere; }
span { color:var(--wao-text-3); font-size:var(--wao-font-help); line-height:1.6; }
.actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:var(--wao-space-1); }
.remove { margin-right:auto; }
.remove,[role=alert] { color:var(--wao-danger-strong); }
</style>
