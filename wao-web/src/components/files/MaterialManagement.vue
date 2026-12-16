<script setup lang="ts">
import { computed, ref, onBeforeUnmount, onMounted } from 'vue'
import {
  fetchShares,
  revokeShare,
  trashPrivate,
  type ManagedShare,
  type PrivateFile,
} from '@/api/materials'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import { formatResourceBytes, matchesResource, searchTerms } from '@/utils/resourceLibrary'
import { absoluteUrl } from '@/utils/share'
import { copyText } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
const props = defineProps<{ trash?: PrivateFile[]; query: string; ready: boolean }>()
const emit = defineEmits<{ refresh: [] }>()
const controller = new AbortController()
const busy = ref(false),
  error = ref(''),
  confirm = ref('')
const shares = ref<ManagedShare[]>([])
const terms = computed(() => searchTerms(props.query))
const matches = computed(() => shares.value.filter((s) => matchesResource(terms.value, s.title)))
const removed = computed(
  () => props.trash?.filter((f) => matchesResource(terms.value, f.name)) ?? [],
)
async function perform(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请求失败，请重试'
  } finally {
    busy.value = false
  }
}
function refresh() {
  if (props.trash) {
    emit('refresh')
    return
  }
  void perform(async () => {
    shares.value = await fetchShares(undefined, controller.signal)
  })
}
function restore(file: PrivateFile) {
  void perform(async () => {
    await trashPrivate(file)
    if (!controller.signal.aborted) toast('已还原到个人资料，原有分享保持停用')
  })
}
function revoke(s: ManagedShare) {
  void perform(async () => {
    await revokeShare(s.token)
    s.revoked = true
    confirm.value = ''
  })
}
onMounted(() => {
  if (!props.trash) refresh()
})
onBeforeUnmount(() => controller.abort())
</script>
<template>
  <div class="head">
    <h2>{{ trash ? '回收站' : '分享管理' }}</h2>
    <WaoButton :disabled="busy" @click="refresh">刷新</WaoButton>
  </div>
  <p v-if="error" role="alert">{{ error }}</p>
  <template v-if="trash">
    <p>此处仅保留移除的个人资料。还原后可以继续访问历史版本，原有分享保持停用。</p>
    <article v-for="f in removed" :key="f.id">
      <div>
        <strong>{{ f.name }}</strong
        ><small>v{{ f.revision }} · {{ formatResourceBytes(f.byteSize) }}</small>
      </div>
      <WaoButton :disabled="busy || !ready" @click="restore(f)">还原</WaoButton>
    </article>
    <WaoEmptyState
      v-if="ready && !removed.length"
      :title="query ? '没有匹配的资料' : '回收站为空'"
    />
  </template>
  <template v-else>
    <p>链接按资料包独立生效。读取次数包括预览和下载请求，停用无法收回对方保存的副本。</p>
    <article v-for="s in matches" :key="s.token">
      <div>
        <strong>{{ s.title }}</strong>
        <small
          >{{ s.count }} 项 · {{ s.followLatest ? '跟随原件' : '固定版本' }} ·
          {{ s.downloads }} 次读取</small
        >
        <small>{{
          s.revoked
            ? '已停用'
            : s.expired
              ? '已过期'
              : '有效至 ' + s.expiresAt.slice(0, 16).replace('T', ' ')
        }}</small>
      </div>
      <template v-if="!s.revoked && !s.expired">
        <template v-if="confirm === s.token"
          ><WaoButton :disabled="busy" @click="confirm = ''">取消</WaoButton
          ><WaoButton variant="danger" :disabled="busy" @click="revoke(s)"
            >确认停用整个资料包</WaoButton
          ></template
        >
        <template v-else
          ><a :href="absoluteUrl('/s/m/' + s.token)" target="_blank" rel="noopener noreferrer"
            >查看接收页 ↗</a
          >
          <WaoButton @click="copyText(absoluteUrl('/s/m/' + s.token), '已复制资料包链接')"
            >复制链接</WaoButton
          >
          <WaoButton :disabled="busy" @click="confirm = s.token">停用</WaoButton></template
        >
      </template>
    </article>
    <WaoEmptyState
      v-if="!busy && !error && !matches.length"
      :title="query ? '没有匹配的分享' : '还没有分享记录'"
      description="在个人资料中勾选文件，点击「分享」创建资料包。"
    />
  </template>
</template>
<style scoped>
.head,
article {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
  padding: var(--wao-space-2) 0;
}
.head {
  justify-content: space-between;
}
h2 {
  font-size: var(--wao-font-section);
  margin: 0;
}
article {
  border-bottom: 1px solid var(--wao-line);
}
article div {
  flex: 1 1 240px;
  overflow-wrap: anywhere;
}
p,
small {
  display: block;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.7;
}
p[role='alert'] {
  color: var(--wao-danger-strong);
}
a {
  color: var(--wao-primary-text);
}
</style>
