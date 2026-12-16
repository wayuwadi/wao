<script setup lang="ts">
import { computed, ref } from 'vue'
import { useMaterials } from '@/composables/materials'
import { materialReference } from '@/utils/materials'
import { matchesResourceText, searchTerms } from '@/utils/resourceLibrary'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoField from '@/components/ui/WaoField.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import MaterialIcon from './MaterialIcon.vue'

defineEmits<{ close: []; pick: [name: string, href: string] }>()
const { rows, ready, failures, refresh } = useMaterials()
const query = ref(''),
  limit = ref(30)
const matches = computed(() => {
  const terms = searchTerms(query.value)
  return rows.value.filter((r) => r.stable && matchesResourceText(terms, r.text))
})
refresh(false)
</script>
<template>
  <SettingsDialogShell
    title="从资料引用"
    width="560px"
    height="auto"
    appearance="compact"
    @close="$emit('close')"
  >
    <section>
      <WaoField label="搜索资料" hint="插入名称和链接。打开原件仍需来源权限。" v-slot="{ id }">
        <input
          :id="id"
          v-model="query"
          type="search"
          placeholder="名称、来源或发送人"
          @input="limit = 30"
        />
      </WaoField>
      <p v-if="failures" role="alert">
        {{ failures }}读取失败 <WaoButton @click="refresh()">重试</WaoButton>
      </p>
      <p v-if="ready && !matches.length && !failures">没有匹配的资料</p>
      <button
        v-for="item in matches.slice(0, limit)"
        :key="item.key"
        type="button"
        class="entry"
        @click="$emit('pick', item.name, materialReference(item))"
      >
        <MaterialIcon :item="item" /><span
          >{{ item.name }}<small>{{ item.source }} {{ item.author }}</small></span
        >
      </button>
      <WaoButton v-if="matches.length > limit" @click="limit += 30">加载更多</WaoButton>
    </section>
  </SettingsDialogShell>
</template>
<style scoped>
section {
  padding: var(--wao-space-2);
  max-height: 65dvh;
  overflow: auto;
}
.entry,
input {
  font: inherit;
  color: inherit;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: var(--wao-space-1);
  width: 100%;
  box-sizing: border-box;
}
.entry {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
  border-color: transparent;
}
.entry:hover {
  background: var(--wao-bg-hover);
}
small {
  display: block;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
</style>
