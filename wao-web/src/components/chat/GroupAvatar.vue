<script setup lang="ts">
import { profileAvatar, type Room } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import ChatAvatarImage from './ChatAvatarImage.vue'
import { avatarMonogram } from '@/utils/avatarMonogram'
defineProps<{ room: Room }>()
const store = useConversations()
</script>
<template>
  <span
    class="im-avatar im-group"
    :style="
      room.avatarOutline
        ? {
            color: room.avatarColor,
            background: 'var(--wao-bg-card)',
            borderColor: room.avatarColor,
          }
        : { background: room.avatarColor, color: 'var(--wao-on-primary)' }
    "
  >
    <ChatAvatarImage :src="room.avatarVersion ? store.resolveAvatar(profileAvatar(room.id, room.avatarVersion)) : undefined">
      <span v-if="avatarMonogram(room.avatarText)" class="im-group-monogram">{{ avatarMonogram(room.avatarText) }}</span>
      <i v-else class="ri-group-fill" />
    </ChatAvatarImage>
  </span>
</template>

<style scoped>
/* 文字头像永不换行：取字规则见 utils/avatarMonogram.ts，字号与圆形尺寸由外层头像容器决定 */
.im-group-monogram {
  display: block;
  max-width: 100%;
  overflow: hidden;
  font-size: var(--wao-font-caption);
  line-height: 1;
  letter-spacing: 0;
  text-align: center;
  white-space: nowrap;
}
</style>
