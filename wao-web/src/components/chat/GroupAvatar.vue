<script setup lang="ts">
import { profileAvatar, type Room } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import ChatAvatarImage from './ChatAvatarImage.vue'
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
      <span v-if="room.avatarText" class="im-group-monogram">{{ room.avatarText }}</span>
      <i v-else class="ri-group-fill" />
    </ChatAvatarImage>
  </span>
</template>
