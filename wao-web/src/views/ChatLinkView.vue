<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useChatLinkTabs } from '@/stores/chatLinkTabs'
import { chatLinkUrl, chatSharedNoteToken, isFeishuLink, openChatLinkInBrowser } from '@/utils/chatLinks'
import { toast } from '@/composables/toast'
import ShareDocView from './ShareDocView.vue'

const route = useRoute()
const links = useChatLinkTabs()
const link = computed(() => links.links.find(item => item.path === route.path))
const url = computed(() => link.value?.url ? chatLinkUrl(link.value.url) : null)
const noteToken = computed(() => url.value ? chatSharedNoteToken(url.value) : undefined)
const canEmbed = computed(() => !!url.value && (!window.waoOpenExternalLink ||
  (window.location.protocol !== 'tauri:' && isFeishuLink(url.value))))
const frameKey = ref(0)
const failed = ref(false)
function reload() {
  failed.value = false
  frameKey.value++
}
watch(url, reload)

function openBrowser(event: MouseEvent) {
  if (url.value) void openChatLinkInBrowser(url.value.href, event)?.catch(() => toast('链接打开失败，请复制链接后在浏览器中打开'))
}
</script>

<template>
  <section class="chat-link-view bounded-workspace">
    <header v-if="link && url" class="chat-link-header">
      <div class="chat-link-info">
        <h1>{{ link.title }}</h1>
        <span>{{ url.host }}</span>
      </div>
      <a :href="url.href" target="_blank" rel="noopener noreferrer" @click="openBrowser" @auxclick.middle="openBrowser">
        <i class="ri-external-link-line" aria-hidden="true" /> 在浏览器中打开
      </a>
    </header>
    <p v-if="!url" class="chat-link-status" role="status">这个聊天链接已关闭。可回到消息重新打开。</p>
    <div v-else-if="noteToken" class="chat-link-note">
      <ShareDocView :embedded-token="noteToken" />
    </div>
    <template v-else-if="canEmbed">
      <p class="chat-link-status" role="status">
        {{ failed ? '此网页暂时无法载入。' : '如果页面空白或要求登录，请在浏览器中打开。' }}
        <WaoButton v-if="failed" variant="ghost" @click="reload">重新加载</WaoButton>
      </p>
      <iframe v-if="!failed" :key="frameKey" :src="url.href" :title="link?.title" sandbox="allow-scripts allow-forms"
        referrerpolicy="no-referrer" @error="failed = true" />
    </template>
    <p v-else class="chat-link-status" role="status">请在浏览器中查看此网页。</p>
  </section>
</template>

<style scoped>
.chat-link-view { flex: 1; width: 100%; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.chat-link-header { flex: none; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--wao-space-1); padding: var(--wao-space-1) var(--wao-space-2); border-bottom: 1px solid var(--wao-line); }
.chat-link-info { min-width: 0; display: grid; gap: 2px; }
.chat-link-info h1 { font-size: var(--wao-font-section); margin: 0; overflow-wrap: anywhere; }
.chat-link-info span, .chat-link-status { color: var(--wao-text-3); font-size: var(--wao-font-help); overflow-wrap: anywhere; }
.chat-link-header a { color: var(--wao-primary-text); }
.chat-link-status { padding: var(--wao-space-1) var(--wao-space-2); margin: 0; background: var(--wao-bg-sub); }
.chat-link-view iframe { width: 100%; flex: 1; min-height: 0; border: 0; background: var(--wao-bg-card); }
.chat-link-note { min-height: 0; flex: 1; overflow: auto; }
</style>
