<script setup lang="ts">
import { computed } from 'vue'
import { avatarMonogram } from '@/utils/avatarMonogram'
import ChatAvatarImage from './ChatAvatarImage.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = withDefaults(
  defineProps<{
    name?: string
    avatarSrc?: string
    twinCount?: number
  }>(),
  {
    name: '我',
    avatarSrc: undefined,
    twinCount: 0,
  },
)

const emit = defineEmits<{
  'open-bots': []
}>()

const displayName = computed(() => props.name?.trim() || '我')
const hints = [
  { icon: 'ri-quill-pen-line', label: '起草消息与灵感' },
  { icon: 'ri-attachment-2', label: '暂存链接与文件' },
  { icon: 'ri-bookmark-3-line', label: '一键转小记 / 待办 / Orca' },
  { icon: 'ri-sparkling-2-line', label: '@ 我的数字分身' },
] as const
</script>

<template>
  <section class="self-guide" aria-label="自我对话空间引导">
    <div class="self-guide-head">
      <span class="self-guide-avatar" aria-hidden="true">
        <ChatAvatarImage :src="avatarSrc">{{ avatarMonogram(displayName) }}</ChatAvatarImage>
      </span>
      <div class="self-guide-identity">
        <div class="self-guide-title-row">
          <h2 class="self-guide-title">{{ displayName }}</h2>
          <span class="self-guide-me">我</span>
        </div>
        <span class="self-guide-meta">仅自己可见的私密对话流</span>
      </div>
    </div>

    <p class="self-guide-copy">
      起草消息、随手记灵感、暂存链接与文件，或随时 <code>@</code> 我的分身
    </p>

    <ul class="self-guide-chips" aria-label="支持能力">
      <li v-for="item in hints" :key="item.label" class="self-guide-chip">
        <i :class="item.icon" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </li>
    </ul>

    <div class="self-guide-actions">
      <WaoButton variant="secondary" @click="emit('open-bots')">
        <i class="ri-robot-2-line" aria-hidden="true" />
        <span>{{ twinCount > 0 ? `已接入 ${twinCount} 个数字分身 · 管理` : '接入我的 Orca 分身' }}</span>
      </WaoButton>
    </div>
  </section>
</template>

<style scoped>
.self-guide {
  width: min(520px, 100%);
  margin: var(--wao-space-4) auto var(--wao-space-3);
  padding: var(--wao-space-3);
  box-sizing: border-box;
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.self-guide-head {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  min-width: 0;
}

.self-guide-avatar {
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: var(--wao-radius-pill);
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border: 1px solid var(--wao-primary-line);
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
}

.self-guide-identity {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.self-guide-title-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}

.self-guide-title {
  margin: 0;
  font-size: var(--wao-font-section);
  line-height: var(--wao-line-heading);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.self-guide-me {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  border: 1px solid var(--wao-primary-line);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.4;
}

.self-guide-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.4;
}

.self-guide-copy {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text-2);
}

.self-guide-copy code {
  padding: 1px 5px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-conv-orca-bg);
  border: 1px solid var(--wao-conv-orca-line);
  color: var(--wao-conv-orca-fg);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
}

.self-guide-chips {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.self-guide-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.self-guide-chip i {
  color: var(--wao-primary-text);
}

.self-guide-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
  padding-top: 2px;
}

@media (max-width: 599px) {
  .self-guide {
    margin: var(--wao-space-2) auto;
    padding: var(--wao-space-2);
  }
}
</style>
