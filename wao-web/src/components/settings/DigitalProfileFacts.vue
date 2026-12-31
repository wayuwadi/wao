<script setup lang="ts">
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import {
  fetchDigitalLibrary,
  saveDigitalProfile,
  type DigitalGender,
  type DigitalLibrary,
} from '@/api/digitalMembers'
const session = useSessionStore(),
  loading = ref(true),
  saving = ref(false),
  error = ref(''),
  status = ref('')
const profile = ref<DigitalLibrary['profile'] | null>(null),
  draft = ref<{ gender: DigitalGender; expectedRevision: number } | null>(null)
const conflict = ref(false)
let epoch = 0,
  restoring = false
const key = () => `wao-digital-profile-draft-v1:${session.userId}`
const dirty = computed(() => !!draft.value && draft.value.gender !== profile.value?.gender)
function remember() {
  if (!draft.value || restoring || !session.userId) return
  try {
    localStorage.setItem(key(), JSON.stringify(draft.value))
  } catch {
    status.value = '本机草稿无法持久保存，请保存后再离开'
  }
}
watch(draft, remember, { deep: true, flush: 'sync' })
async function load() {
  const current = ++epoch
  loading.value = true
  error.value = ''
  try {
    const value = (await fetchDigitalLibrary()).profile
    if (current !== epoch) return
    profile.value = value
    if (!draft.value) {
      restoring = true
      try {
        const stored = JSON.parse(localStorage.getItem(key()) || 'null')
        if (
          stored &&
          ['male', 'female', 'unknown'].includes(stored.gender) &&
          typeof stored.expectedRevision === 'number'
        )
          draft.value = stored
      } catch {
        /* 账号值保留 */
      }
      draft.value ??= { gender: value.gender, expectedRevision: value.revision }
      restoring = false
    }
    conflict.value = draft.value.expectedRevision !== value.revision
  } catch (cause) {
    if (current === epoch) error.value = cause instanceof Error ? cause.message : '个人事实读取失败'
  } finally {
    if (current === epoch) loading.value = false
  }
}
function resolve(keep: boolean) {
  if (!profile.value || !draft.value) return
  if (!keep) draft.value.gender = profile.value.gender
  draft.value.expectedRevision = profile.value.revision
  conflict.value = false
  error.value = ''
  remember()
}
async function save() {
  if (!draft.value || saving.value || conflict.value) return
  const current = epoch,
    member = session.userId
  saving.value = true
  error.value = ''
  try {
    const value = await saveDigitalProfile(draft.value.gender, draft.value.expectedRevision)
    if (current !== epoch) return
    profile.value = value
    draft.value = { gender: value.gender, expectedRevision: value.revision }
    try {
      localStorage.removeItem(key())
    } catch {
      /* 已保存 */
    }
    status.value = '个人事实已保存'
  } catch (cause) {
    if (current !== epoch) return
    error.value = cause instanceof Error ? cause.message : '保存失败，请重试'
    if ((cause as { status?: number })?.status === 409) await load()
  } finally {
    if (member === session.userId) saving.value = false
  }
}
watch(
  () => session.userId,
  () => {
    epoch++
    restoring = true
    draft.value = null
    profile.value = null
    restoring = false
    saving.value = false
    status.value = ''
    void load()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  epoch++
})
</script>
<template>
  <section class="profile-facts">
    <div class="facts-head">
      <h3>我的基本事实</h3>
      <RouterLink class="facts-link" to="/digital-members">管理数字成员图库与小记默认形象 ↗</RouterLink>
    </div>
    <p v-if="loading" aria-busy="true"></p>
    <div v-else-if="profile && draft" class="facts-form">
      <WaoField v-slot="field" label="性别"
        ><select :id="field.id" v-model="draft.gender" :disabled="saving">
          <option value="unknown">未知 / 暂不填写</option>
          <option value="male">男性</option>
          <option value="female">女性</option>
        </select></WaoField
      >
      <div v-if="conflict" class="facts-alert error" role="alert">
        <span>
          账号事实已更新：{{
            { male: '男性', female: '女性', unknown: '未知' }[profile.gender]
          }}；本机草稿保留。
        </span>
        <div class="facts-alert-actions">
          <WaoButton variant="secondary" size="small" @click="resolve(true)">保留草稿，基于最新版本</WaoButton>
          <WaoButton variant="secondary" size="small" @click="resolve(false)">使用账号事实</WaoButton>
        </div>
      </div>
      <WaoButton
        class="primary"
        variant="primary"
        :disabled="saving || !dirty || conflict"
        @click="save"
      >
        {{ saving ? '保存中…' : '保存个人事实' }}</WaoButton
      ><span class="facts-status" role="status">{{
        dirty ? '草稿已保留，保存后生效' : status || '已读取账号事实'
      }}</span>
    </div>
    <div v-if="error" class="facts-alert error" role="alert">
      <span>{{ error }}</span>
      <div class="facts-alert-actions">
        <WaoButton variant="secondary" size="small" :disabled="loading || saving" @click="load">重新读取</WaoButton>
        <WaoButton v-if="draft && dirty && !conflict" variant="secondary" size="small" :disabled="saving" @click="save"
          >重试保存</WaoButton
        >
      </div>
    </div>
  </section>
</template>
<style scoped>
.profile-facts {
  padding-top: 16px;
  margin-top: 16px;
  border-top: 1px solid var(--wao-divider);
  font-size: var(--wao-font-body);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.facts-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.profile-facts h3 {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
  margin: 0;
}
.facts-link {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  text-decoration: none;
}
.facts-link:hover {
  color: var(--wao-text);
  text-decoration: underline;
}
.facts-form {
  display: flex;
  align-items: end;
  gap: 12px;
  flex-wrap: wrap;
}
.facts-form label {
  display: grid;
  gap: 6px;
}
.facts-form select {
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  border: 1px solid var(--wao-line-control);
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  min-height: 40px;
}
.facts-form select:focus {
  outline: none;
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
.facts-status {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.6;
}
.facts-alert {
  flex: 1 1 100%;
  padding: 9px 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.facts-alert-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
@media (max-width: 650px) {
  .facts-form select {
    font-size: var(--wao-font-card-title);
  }
  .profile-facts :deep(.wao-button) {
    min-height: 44px;
  }
}
</style>
