<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import { useSessionStore } from '@/stores/session'
import { useScreenshotCapture } from '@/composables/screenshotCapture'
import { desktopHost } from '@/utils/desktopHost'
import { blockCompanions } from '@/composables/quietCompanions'
import { toast } from '@/composables/toast'

const props = defineProps<{
  collapsed?: boolean
  avatar?: string
}>()

const emit = defineEmits<{ navigate: [] }>()

const router = useRouter()
const route = useRoute()
const session = useSessionStore()
const { startFreeCapture, pinClipboard } = useScreenshotCapture()
const isDesktop = !!desktopHost()?.startScreenshot

const trigger = ref<HTMLButtonElement>()
const open = ref(false)
const failedAvatar = ref<string>()

watch(open, (value) => blockCompanions('account-menu', value), { flush: 'sync' })
onBeforeUnmount(() => blockCompanions('account-menu', false))
watch(
  () => route.fullPath,
  () => {
    open.value = false
  },
)

function toggle() {
  open.value = !open.value
}

function goSettings() {
  open.value = false
  emit('navigate')
  void router.push('/settings')
}

function goPreferences() {
  open.value = false
  emit('navigate')
  void router.push('/settings?tab=prefs')
}

async function triggerScreenshot() {
  open.value = false
  emit('navigate')
  try {
    await startFreeCapture()
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'NotAllowedError')) {
      toast(err instanceof Error ? err.message : String(err), 'ri-error-warning-line')
    }
  }
}

async function triggerPinClipboard() {
  open.value = false
  emit('navigate')
  try {
    await pinClipboard()
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'ri-error-warning-line')
  }
}
</script>

<template>
  <div class="user-account-menu" :class="{ collapsed: props.collapsed }">
    <button
      ref="trigger"
      class="user"
      type="button"
      :class="{ center: props.collapsed }"
      :aria-label="`${session.currentUser.name}，账号、偏好与快捷工具`"
      title="账号、偏好与快捷工具"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="toggle"
    >
      <span class="avatar" :style="{ background: session.currentUser.color }">
        <img
          v-if="props.avatar && failedAvatar !== props.avatar"
          :src="props.avatar"
          alt=""
          @error="failedAvatar = props.avatar"
        />
        <template v-else>{{ session.currentUser.initial }}</template>
      </span>
      <span v-if="!props.collapsed" class="user-name">{{ session.currentUser.name }}</span>
    </button>

    <WaoPopover
      v-if="open && trigger"
      class="account-popover"
      :anchor="trigger"
      width="min(264px, calc(100vw - 24px))"
      :above="props.collapsed"
      align-start
      aria-label="账号与快捷工具"
      @close="open = false"
    >
      <div class="account-head">
        <span class="avatar" :style="{ background: session.currentUser.color }">
          <img
            v-if="props.avatar && failedAvatar !== props.avatar"
            :src="props.avatar"
            alt=""
            @error="failedAvatar = props.avatar"
          />
          <template v-else>{{ session.currentUser.initial }}</template>
        </span>
        <div class="account-identity">
          <strong>{{ session.currentUser.name }}</strong>
          <span>账号设置与快捷工具</span>
        </div>
      </div>

      <div class="menu-section" role="menu" aria-label="设置与偏好">
        <button class="menu-row" type="button" role="menuitem" @click="goPreferences">
          <i class="ri-palette-line" aria-hidden="true"></i>
          <span>外观与偏好</span>
          <small>快捷键 · 陪伴</small>
        </button>
        <button class="menu-row" type="button" role="menuitem" @click="goSettings">
          <i class="ri-settings-3-line" aria-hidden="true"></i>
          <span>成员与系统设置</span>
          <small>账号 · 权限</small>
        </button>
      </div>

      <div class="menu-divider" role="separator"></div>
      <div class="section-caption">快捷工具</div>

      <div class="menu-section" role="menu" aria-label="快捷工具">
        <button class="menu-row" type="button" role="menuitem" @click="triggerScreenshot">
          <i class="ri-scissors-cut-line" aria-hidden="true"></i>
          <span>屏幕截图</span>
          <small>{{ isDesktop ? '⌘/Ctrl+⇧+X' : '选区 · 标注' }}</small>
        </button>
        <button class="menu-row" type="button" role="menuitem" @click="triggerPinClipboard">
          <i class="ri-pushpin-line" aria-hidden="true"></i>
          <span>贴图剪贴板</span>
          <small>{{ isDesktop ? '⌘/Ctrl+⇧+T' : '图片贴图' }}</small>
        </button>
      </div>
    </WaoPopover>
  </div>
</template>

<style scoped>
.user-account-menu {
  display: flex;
  flex: 1;
  min-width: 0;
}
.user-account-menu.collapsed {
  flex: none;
}
.user {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 9px;
  border: 1px solid transparent;
  background: none;
  border-radius: var(--wao-radius-nav);
  padding: 6px;
  cursor: pointer;
  justify-content: flex-start;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}
.user.center {
  width: 44px;
  min-height: 44px;
  justify-content: center;
}
.user:hover,
.user[aria-expanded='true'] {
  background: var(--wao-nav-hover-bg);
  border-color: var(--wao-nav-hover-border);
  box-shadow: var(--wao-nav-hover-shadow);
}
.user:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.avatar {
  width: 26px;
  height: 26px;
  border-radius: var(--wao-radius-pill);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-nav-avatar-ring);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.avatar img {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  object-fit: cover;
}
.user-name {
  font-size: var(--wao-font-body);
  font-weight: 500;
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.account-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px 10px;
  border-bottom: 1px solid var(--wao-divider);
  margin-bottom: 4px;
}
.account-identity {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.account-identity strong {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.account-identity span {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.section-caption {
  padding: 4px 10px 2px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.menu-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.menu-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  text-align: left;
  cursor: pointer;
}
.menu-row:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.menu-row:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
.menu-row > i {
  font-size: var(--wao-font-card-title);
  color: var(--wao-text-3);
  flex: none;
}
.menu-row > span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.menu-row > small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.menu-divider {
  border-top: 1px solid var(--wao-divider);
  margin: 6px 4px;
}
@media (prefers-reduced-motion: reduce) {
  .user {
    transition: none;
  }
}
@media (max-width: 760px) {
  .user {
    min-height: 44px;
  }
}
@media (pointer: coarse) {
  .menu-row {
    min-height: 44px;
  }
}
</style>
