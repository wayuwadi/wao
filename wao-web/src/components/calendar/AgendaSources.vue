<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  connectFeed,
  disconnectFeed,
  providers,
  type AgendaFeed,
  type Provider,
} from '@/api/agenda'
import type { CalendarRange } from '@/utils/calendarRange'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
const props = defineProps<{
  feeds: Partial<Record<Provider, AgendaFeed>>
  errors: Partial<Record<Provider, string>>
  range: CalendarRange
}>()
const emit = defineEmits<{
  close: []
  reload: []
  update: [provider: Provider, feed: AgendaFeed | null]
}>()
const provider = ref<Provider>('WECOM'),
  source = ref(''),
  file = ref<File>(),
  saving = ref(false),
  error = ref('')
const selected = computed(() => props.feeds[provider.value])
function resetSource() {
  source.value = ''
  file.value = undefined
  error.value = ''
}
async function save(remove = false) {
  if (saving.value || (remove && !selected.value)) return
  const revision = selected.value?.revision ?? null
  error.value = ''
  saving.value = true
  try {
    if (remove && revision) {
      await disconnectFeed(provider.value, revision)
      emit('update', provider.value, null)
    } else {
      if (file.value && file.value.size > 2000000) throw new Error('请使用 2 MB 以内的文件')
      const value = file.value ? await file.value.text() : source.value.trim()
      if (!value) throw new Error('请填写订阅链接或选择文件')
      emit(
        'update',
        provider.value,
        await connectFeed(provider.value, value, revision, props.range),
      )
    }
    emit('close')
  } catch (ex) {
    error.value = ex instanceof Error ? ex.message : '请检查订阅地址或文件后重试'
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <SettingsDialogShell
    title="外部日程"
    width="520px"
    height="auto"
    appearance="compact"
    icon="ri-calendar-line"
    :close-disabled="saving"
    @close="emit('close')"
  >
    <form class="sources" @submit.prevent="save()">
      <p>
        仅同步获授权的 iCalendar 日程。订阅在页面打开时每 15
        分钟刷新，文件需手动更新。每个平台保留一个来源，断开后清除该来源。
      </p>
      <WaoField v-slot="{ id }" label="来源">
        <select :id="id" v-model="provider" :disabled="saving" @change="resetSource">
          <option v-for="(label, p) in providers" :key="p" :value="p">
            {{ label }}{{ feeds[p] ? ' · 已添加' : '' }}
          </option>
        </select>
      </WaoField>
      <p v-if="selected">
        {{ selected.file ? '文件快照' : '只读订阅' }} ·
        {{
          selected.error ||
          (selected.syncedAt
            ? '读取于 ' + new Date(selected.syncedAt).toLocaleString()
            : '尚未读取')
        }}
      </p>
      <WaoField v-slot="{ id }" label="私密订阅链接" hint="链接加密保存，请勿填写登录密码。">
        <input
          :id="id"
          v-model="source"
          type="password"
          autocomplete="off"
          :disabled="saving || !!file"
          placeholder="https:// 或 webcal://"
        />
      </WaoField>
      <WaoField v-slot="{ id }" label="或选择文件">
        <input
          :id="id"
          :key="provider"
          type="file"
          accept=".ics,text/calendar"
          :disabled="saving"
          @change="file = ($event.target as HTMLInputElement).files?.[0]"
        />
      </WaoField>
      <p v-if="error || errors[provider]" role="alert">{{ error || errors[provider] }}</p>
      <footer>
        <WaoButton v-if="selected" variant="danger" :disabled="saving" @click="save(true)"
          >断开并清除</WaoButton
        >
        <WaoButton variant="ghost" :disabled="saving" @click="emit('reload')">刷新</WaoButton>
        <WaoButton type="submit" variant="primary" :loading="saving">{{
          selected ? '替换来源' : '添加来源'
        }}</WaoButton>
      </footer>
    </form>
  </SettingsDialogShell>
</template>
<style scoped>
.sources {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3);
  overflow: auto;
}
p {
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
  margin: 0;
  line-height: 1.7;
}
p[role='alert'] {
  color: var(--wao-danger-strong);
}
footer {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  justify-content: flex-end;
}
</style>
