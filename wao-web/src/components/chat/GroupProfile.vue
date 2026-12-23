<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { computed, ref } from 'vue'
import { profileAvatar, saveProfile, type Room, type GroupProfile } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { avatarColors, avatarPng } from '@/utils/chatAvatar'
import GroupAvatar from './GroupAvatar.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
const props = defineProps<{ room: Room; canManage: boolean }>()
const emit = defineEmits<{ saved: [] }>()
const store = useConversations()
const form = ref<GroupProfile>({
  name: props.room.title,
  description: props.room.description || '',
  avatarText: props.room.avatarText || '',
  avatarColor: props.room.avatarColor || avatarColors[0],
  avatarOutline: props.room.avatarOutline,
})
const avatar = ref<GroupProfile>(),
  busy = ref(false),
  error = ref(''),
  file = ref<HTMLInputElement>()
function isSelectedColor(color: string, current?: string | null) {
  return (current ?? '').trim().toLowerCase() === color.toLowerCase()
}
const image = computed(() =>
  avatar.value?.avatarImage
    ? 'data:image/png;base64,' + avatar.value.avatarImage
    : avatar.value?.avatarImage === undefined && props.room.avatarVersion
      ? store.resolveAvatar(profileAvatar(props.room.id, props.room.avatarVersion))
      : '',
)
async function upload(e: Event) {
  const item = (e.target as HTMLInputElement).files?.[0]
  if (!item || !avatar.value) return
  try {
    avatar.value.avatarImage = await avatarPng(item)
  } catch (e) {
    error.value = String(e)
  }
}
async function save(value: GroupProfile) {
  if (busy.value || !value.name.trim()) return
  busy.value = true
  error.value = ''
  try {
    await saveProfile(props.room.id, value)
    form.value = { ...value, avatarImage: undefined }
    avatar.value = undefined
    emit('saved')
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="im-pref-section">
    <button
      class="im-profile-link"
      aria-label="群头像"
      :disabled="!canManage"
      @click="() => {
        avatar = { ...form }
        error = ''
      }"
    >
      <b>群头像</b><GroupAvatar :room="room" /><i v-if="canManage" class="ri-arrow-right-s-line" />
    </button>
  </section>
  <form class="im-pref-section" @submit.prevent="save(form)">
    <label
      >群名称<input v-model="form.name" class="im-field" maxlength="80" :readonly="!canManage"
    /></label>
    <label
      >群描述<textarea
        v-model="form.description"
        class="im-field"
        maxlength="256"
        placeholder="请输入群描述"
        :readonly="!canManage"
      />
    </label>
    <WaoButton
      v-if="canManage"
      type="submit"
      :loading="busy"
      :disabled="
        !form.name.trim() ||
        (form.name === room.title && form.description === (room.description || ''))
      "
      >保存群信息</WaoButton
    >
  </form>
  <p v-if="error && !avatar" role="alert">{{ error }}</p>
  <SettingsDialogShell
    v-if="avatar"
    title="修改群头像"
    icon="ri-image-edit-line"
    width="560px"
    height="auto"
    :close-disabled="busy"
    @close="avatar = undefined"
  >
    <div class="group-avatar-edit">
      <div class="group-avatar-preview-wrap">
        <button
          type="button"
          class="group-avatar-preview"
          aria-label="上传群头像"
          @click="file?.click()"
          :style="
            avatar.avatarOutline
              ? {
                  background: 'var(--wao-bg-card)',
                  color: avatar.avatarColor,
                  borderColor: avatar.avatarColor,
                }
              : {
                  background: avatar.avatarColor,
                  color: 'var(--wao-on-primary)',
                  borderColor: 'transparent',
                }
          "
        >
          <span class="group-avatar-preview-inner">
            <img v-if="image" :src="image" alt="群头像预览" />
            <span v-else-if="avatarMonogram(avatar.avatarText)" class="group-avatar-monogram">{{
              avatarMonogram(avatar.avatarText)
            }}</span>
            <i v-else class="ri-group-fill" aria-hidden="true" />
          </span>
          <span class="group-avatar-camera" aria-hidden="true">
            <i class="ri-camera-fill" />
          </span>
        </button>
      </div>
      <div class="group-avatar-fields">
        <input ref="file" hidden type="file" accept="image/*" @change="upload" />
        <WaoField label="自定义文字" hint="文字头像将按统一规则取首字或英文首字母显示">
          <template #default="{ id }">
            <input
              :id="id"
              v-model="avatar.avatarText"
              maxlength="12"
              @input="avatar.avatarImage = ''"
              placeholder="输入头像文字（显示首字）"
            />
          </template>
        </WaoField>
        <div class="group-avatar-section">
          <span class="group-avatar-label">风格</span>
          <div class="group-style-segment" role="group" aria-label="群头像风格">
            <button
              v-for="outline in [false, true]"
              :key="String(outline)"
              type="button"
              class="group-style-btn"
              :aria-pressed="avatar.avatarOutline === outline"
              @click="() => {
                if (!avatar) return
                avatar.avatarOutline = outline
                avatar.avatarImage = ''
              }"
            >
              {{ outline ? '描边' : '填充' }}
            </button>
          </div>
        </div>
        <div class="group-avatar-section">
          <span class="group-avatar-label">选择颜色</span>
          <div class="group-color-row">
            <button
              v-for="color in avatarColors"
              :key="color"
              type="button"
              class="group-color-dot"
              :style="{ background: color }"
              :aria-label="'选择颜色 ' + color"
              :aria-pressed="isSelectedColor(color, avatar.avatarColor)"
              @click="() => {
                if (!avatar) return
                avatar.avatarColor = color
                avatar.avatarImage = ''
              }"
            >
              <i
                v-if="isSelectedColor(color, avatar.avatarColor)"
                class="ri-check-line group-color-check"
                aria-hidden="true"
              />
            </button>
          </div>
        </div>
        <p v-if="error" class="group-dialog-error" role="alert">{{ error }}</p>
      </div>
    </div>
    <template #footer>
      <div class="group-dialog-actions">
        <WaoButton :disabled="busy" @click="avatar = undefined">取消</WaoButton>
        <WaoButton variant="primary" :loading="busy" @click="save(avatar)">保存</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.group-avatar-edit {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: var(--wao-space-3);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
  color: var(--wao-text);
}

.group-avatar-preview-wrap {
  padding-top: 4px;
}

.group-avatar-preview {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 84px;
  height: 84px;
  padding: 0;
  border: 2px solid var(--wao-line);
  border-radius: 50%;
  cursor: pointer;
  overflow: visible;
}

.group-avatar-preview-inner {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  overflow: hidden;
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: 1;
}

.group-avatar-preview-inner img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.group-avatar-monogram {
  display: block;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  line-height: 1;
}

.group-avatar-camera {
  position: absolute;
  right: -2px;
  bottom: -2px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--wao-line-control);
  border-radius: 50%;
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  box-shadow: var(--wao-shadow-sm);
  font-size: var(--wao-font-help);
}

.group-avatar-fields {
  display: grid;
  gap: var(--wao-space-2);
  min-width: 0;
}

.group-avatar-section {
  display: grid;
  gap: var(--wao-space-1);
}

.group-avatar-label {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.group-style-segment {
  display: inline-grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  width: fit-content;
  min-width: 168px;
  padding: 3px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-segment-track);
  gap: 4px;
}

.group-style-btn {
  min-height: 32px;
  padding: 4px 16px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.group-style-btn:hover {
  color: var(--wao-text);
}

.group-style-btn[aria-pressed='true'] {
  border-color: var(--wao-primary-line);
  background: var(--wao-segment-active);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card-hover);
}

.group-color-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 4px 2px;
}

.group-color-dot {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--wao-line);
  border-radius: 50%;
  cursor: pointer;
  transition: transform 0.12s ease;
}

.group-color-dot:hover {
  transform: scale(1.06);
}

.group-color-dot[aria-pressed='true'] {
  --swatch-ring: 0 0 0 2px var(--wao-bg-card), 0 0 0 4px var(--wao-primary);
  border-color: transparent;
  outline: none;
  box-shadow: var(--swatch-ring);
}

.group-color-dot:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 4px;
}

.group-color-check {
  color: var(--wao-on-primary);
  font-size: var(--wao-font-body);
  font-weight: 700;
  line-height: 1;
  filter: drop-shadow(0 1px 1px var(--wao-mask-bg));
}

.group-dialog-error {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
}

.group-dialog-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  width: 100%;
}

@media (max-width: 650px) {
  .group-avatar-edit {
    grid-template-columns: minmax(0, 1fr);
    justify-items: center;
    padding: var(--wao-space-2);
  }
  .group-avatar-fields {
    width: 100%;
  }
}
</style>
