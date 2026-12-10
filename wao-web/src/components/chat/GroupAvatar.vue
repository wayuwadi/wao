<script setup lang="ts">
import { profileAvatar, type Room } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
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
    <img v-if="room.avatarVersion" :src="store.resolveAvatar(profileAvatar(room.id, room.avatarVersion))" alt="" />
    <span v-else-if="room.avatarText" class="im-group-monogram">{{ room.avatarText }}</span>
    <i v-else class="ri-group-fill" />
  </span>
</template>
