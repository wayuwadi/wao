<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { createShare } from '@/api/materials'
import type { Material } from '@/utils/materials'
import { copyText } from '@/utils/clipboard'
import { absoluteUrl } from '@/utils/share'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import MaterialIcon from './MaterialIcon.vue'
const props = defineProps<{ items: Material[] }>()
const emit = defineEmits<{ close: []; manage: [] }>()
// Freeze exactly the versions reviewed here. The server rejects stale choices.
const entries = props.items.flatMap((r) => (r.kind === 'private' ? [r] : []))
const excluded = props.items.filter((r) => r.kind !== 'private')
const title = ref(entries.length === 1 ? entries[0]!.name.slice(0, 120) : ''),
  days = ref(7),
  follow = ref(false)
const url = ref(''),
  busy = ref(false),
  error = ref('')
const valid = computed(
  () =>
    title.value.trim() &&
    Number.isInteger(days.value) &&
    days.value >= 1 &&
    days.value <= 365 &&
    entries.length > 0 &&
    entries.length <= 30,
)
let disposed = false
onBeforeUnmount(() => {
  disposed = true
})
async function submit() {
  if (!valid.value || busy.value || url.value) return
  busy.value = true
  error.value = ''
  try {
    const token = await createShare(
      title.value.trim(),
      days.value,
      follow.value,
      entries.map((r) => r.personal),
    )
    if (!disposed) url.value = absoluteUrl('/s/m/' + token)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '创建结果未确认，请先到分享管理核对'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <SettingsDialogShell
    :title="url ? '资料包已创建' : '分享资料包'"
    icon="ri-share-forward-line"
    appearance="compact"
    width="528px"
    height="auto"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <form class="bundle" @submit.prevent="submit">
      <template v-if="url">
        <strong>{{ title }} · {{ entries.length }} 项</strong>
        <p>
          {{ follow ? '跟随原件更新' : '固定本次版本' }} · {{ days }} 天有效。持链接的人均可访问。
        </p>
        <input
          aria-label="分享链接"
          :value="url"
          readonly
          @focus="($event.target as HTMLInputElement).select()"
        />
        <WaoButton variant="primary" @click="copyText(url, '已复制资料包链接')">复制链接</WaoButton>
        <div class="line">
          <a :href="url" target="_blank" rel="noopener noreferrer">查看接收页 ↗</a
          ><WaoButton @click="emit('manage')">分享管理</WaoButton>
        </div>
      </template>
      <template v-else>
        <strong>将分享 {{ entries.length }} 项个人资料</strong>
        <div v-if="entries.length" class="entries">
          <div v-for="r in entries" :key="r.key" class="line">
            <MaterialIcon :item="r" /><span>{{ r.name }}</span
            ><small>v{{ r.personal.revision }} · {{ r.size }}</small>
          </div>
        </div>
        <details v-if="excluded.length" open>
          <summary>已排除 {{ excluded.length }} 项 · 仅个人资料可加入</summary>
          <p>{{ excluded.map((r) => r.name).join('、') }} 沿用来源权限。</p>
        </details>
        <p v-if="entries.length > 30">每个资料包最多 30 项，请减少选择。</p>
        <template v-if="entries.length && entries.length <= 30">
          <WaoField label="对外标题" v-slot="{ id }"
            ><input
              :id="id"
              v-model="title"
              placeholder="如 春季企划 · 交付材料"
              required
              maxlength="120"
              :disabled="busy"
          /></WaoField>
          <WaoField label="有效期（天）" v-slot="{ id }"
            ><input
              :id="id"
              v-model.number="days"
              type="number"
              min="1"
              max="365"
              required
              :disabled="busy"
          /></WaoField>
          <div class="line">
            <label
              ><input type="radio" v-model="follow" :value="false" :disabled="busy" />
              固定本次版本</label
            ><label
              ><input type="radio" v-model="follow" :value="true" :disabled="busy" />
              跟随原件更新</label
            >
          </div>
          <p>
            {{
              follow
                ? '替换和恢复版本后，收件人会看到新内容。'
                : '以后替换原件，收件人仍看到当前版本。'
            }}持链接的人均可预览和下载，已下载的副本无法收回。
          </p>
          <p v-if="error" role="alert">
            {{ error }} <WaoButton @click="emit('manage')">核对分享记录</WaoButton>
          </p>
          <WaoButton type="submit" variant="primary" :loading="busy" :disabled="!valid"
            >生成分享链接</WaoButton
          >
        </template>
        <WaoButton v-else @click="emit('close')">返回选择</WaoButton>
      </template>
    </form>
  </SettingsDialogShell>
</template>
<style scoped>
.bundle,
.entries {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  overflow: auto;
}
.bundle {
  padding: var(--wao-space-3);
  min-height: 0;
  max-height: 76dvh;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.bundle > * {
  flex-shrink: 0;
}
.entries,
details {
  max-height: 18dvh;
  overflow: auto;
  padding: var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
span {
  flex: 1;
  min-width: 0;
}
p,
small {
  margin: 0;
  color: var(--wao-text-3);
  line-height: 1.6;
  font-size: var(--wao-font-help);
}
strong,
p,
span {
  overflow-wrap: anywhere;
}
details {
  color: var(--wao-warning-strong);
}
summary,
label {
  cursor: pointer;
}
a {
  color: var(--wao-primary-text);
}
input:not([type='radio']) {
  width: 100%;
  min-width: 0;
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: inherit;
}
</style>
