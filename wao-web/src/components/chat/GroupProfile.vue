<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { computed, ref } from 'vue'
import { profileAvatar, saveProfile, type Room, type GroupProfile } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { avatarColors, avatarPng } from '@/utils/chatAvatar'
import GroupAvatar from './GroupAvatar.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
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
    width="540px"
    height="auto"
    :close-disabled="busy"
    @close="avatar = undefined"
  >
    <div class="im-avatar-edit">
      <button
        class="im-avatar-preview"
        aria-label="上传群头像"
        @click="file?.click()"
        :style="{
          background: avatar.avatarOutline ? 'transparent' : avatar.avatarColor,
          color: avatar.avatarOutline ? avatar.avatarColor : 'white',
        }"
      >
        <img v-if="image" :src="image" alt="群头像预览" /><template v-else-if="avatarMonogram(avatar.avatarText)">{{
          avatarMonogram(avatar.avatarText)
        }}</template
        ><i v-else class="ri-group-fill" /><i class="ri-camera-fill" />
      </button>
      <div class="im-profile-fields">
        <input ref="file" hidden type="file" accept="image/*" @change="upload" />
        <label
          >自定义文字<input
            v-model="avatar.avatarText"
            maxlength="12"
            @input="avatar.avatarImage = ''"
            placeholder="输入头像文字（显示首字）"
        /></label>
        <b>风格</b>
        <div class="im-swatch-row">
          <button
            v-for="outline in [false, true]"
            :key="String(outline)"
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
        <b>选择颜色</b>
        <div class="im-swatch-row">
          <button
            v-for="color in avatarColors"
            :key="color"
            :style="{ background: color }"
            :aria-label="'选择颜色 ' + color"
            :aria-pressed="avatar.avatarColor === color"
            @click="() => {
              if (!avatar) return
              avatar.avatarColor = color
              avatar.avatarImage = ''
            }"
          />
        </div>
        <p v-if="error" role="alert">{{ error }}</p>
      </div>
    </div>
    <template #footer
      ><div class="im-dialog-actions">
        <WaoButton :disabled="busy" @click="avatar = undefined">取消</WaoButton
        ><WaoButton variant="primary" :loading="busy" @click="save(avatar)">保存</WaoButton>
      </div></template
    >
  </SettingsDialogShell>
</template>
