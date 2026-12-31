<script setup lang="ts">
import { useTopShortcutsStore } from '@/stores/topShortcuts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQuickLinks } from '@/composables/quickLinks'
import { quickLinkPath, type QuickLink } from '@/config/quickLinks'

const shortcuts = useTopShortcutsStore()
const router = useRouter()
const { links, load, loading, loadError } = useQuickLinks()

const open = ref(false)
const panelRef = ref<HTMLElement | null>(null)
const triggerRef = ref<HTMLButtonElement | null>(null)
const panelPosition = ref({ left: 0, bottom: 0 })
const panelStyle = computed(() => ({
  left: `${panelPosition.value.left}px`,
  bottom: `${panelPosition.value.bottom}px`,
}))

onMounted(() => load())

function toggle() {
  open.value = !open.value
  if (open.value) updatePanelPosition()
}

function visit(link: QuickLink) {
  if (link.openMode === 'TAB') void router.push(quickLinkPath(link.id))
  else window.open(link.url, '_blank', 'noopener')
  open.value = false
}

function goManage() {
  open.value = false
  router.push('/settings?tab=navigation')
}

function retryLoad() {
  void load(true)
}

/** Teleport 到 body 后按触发按钮定位，避免侧栏 overflow 裁掉浮层。 */
function updatePanelPosition() {
  const rect = triggerRef.value?.getBoundingClientRect()
  if (!rect) return
  panelPosition.value = {
    left: Math.max(8, Math.min(rect.right + 8, window.innerWidth - 276)),
    bottom: Math.max(8, window.innerHeight - rect.bottom),
  }
}

/** 点击面板外部或触发按钮外部时关闭。 */
function onDocClick(e: MouseEvent) {
  const target = e.target as Node
  if (panelRef.value?.contains(target) || triggerRef.value?.contains(target)) return
  open.value = false
}

onMounted(() => document.addEventListener('mousedown', onDocClick))
onMounted(() => window.addEventListener('resize', updatePanelPosition))
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocClick)
  window.removeEventListener('resize', updatePanelPosition)
})
</script>

<template>
  <div class="quick-links-wrap">
    <button
      ref="triggerRef"
      type="button"
      class="ql-trigger"
      title="快捷链接"
      aria-label="快捷链接"
      @click="toggle"
    >
      <i class="ri-links-line" aria-hidden="true"></i>
    </button>

    <Teleport to="body">
      <Transition name="ql-pop">
        <div v-if="open" ref="panelRef" class="ql-panel" :style="panelStyle">
        <div class="ql-head">
          <i class="ri-links-line" aria-hidden="true"></i>
          <span>快捷链接</span>
          <button type="button" class="ql-manage" title="管理快捷链接" aria-label="管理快捷链接" @click="goManage">
            <i class="ri-settings-3-line" aria-hidden="true"></i>
          </button>
        </div>

        <div v-if="loading" class="ql-state" role="status" aria-busy="true">
          <i class="ri-time-line" aria-hidden="true"></i>
          <span>正在读取快捷链接</span>
        </div>
        <div v-else-if="loadError" class="ql-state error" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true"></i>
          <span>读取失败，当前显示默认链接</span>
          <button type="button" @click="retryLoad">重试</button>
        </div>

        <button v-for="link in links" :key="link.id" type="button" class="ql-item" draggable="true" @dragstart="shortcuts.start({ key: 'link:' + link.id, label: link.label, icon: link.icon, path: quickLinkPath(link.id), quickLinkId: link.id }, $event)" @dragend="shortcuts.end" @click="visit(link)">
          <i :class="link.icon" aria-hidden="true"></i>
          <span class="ql-text">
            <span class="ql-label">{{ link.label }}</span>
            <span v-if="link.subtitle" class="ql-sub">{{ link.subtitle }}</span>
          </span>
          <i :class="link.openMode === 'TAB' ? 'ri-layout-right-line' : 'ri-external-link-line'" class="ql-ext" aria-hidden="true"></i>
        </button>

        <div v-if="!loading && links.length === 0" class="ql-empty">
          暂无快捷链接，<button type="button" class="ql-empty-link" @click="goManage">前往添加</button>
        </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.quick-links-wrap {
  position: relative;
}
.ql-trigger {
  width: 32px;
  height: 32px;
  border: none;
  background: none;
  border-radius: 8px;
  cursor: pointer;
  color: var(--wao-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.ql-trigger:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text-2);
}
.ql-trigger i {
  font-size: 16px;
}

.ql-panel {
  position: fixed;
  z-index: 1200;
  width: 256px;
  max-height: min(70vh, 520px);
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}

.ql-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px 7px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-2);
}
.ql-head i {
  font-size: 14px;
  color: var(--wao-text-3);
}
.ql-head span {
  flex: 1;
}
.ql-manage {
  border: none;
  background: none;
  cursor: pointer;
  color: var(--wao-text-3);
  padding: 3px;
  border-radius: var(--wao-radius-control-inner);
  display: flex;
  align-items: center;
}
.ql-manage:hover {
  color: var(--wao-text);
  background: var(--wao-bg-hover);
}
.ql-manage:focus-visible,
.ql-trigger:focus-visible,
.ql-item:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.ql-manage i {
  font-size: 13px;
}

.ql-empty {
  padding: 14px 8px;
  text-align: center;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.ql-state {
  margin: 0 4px 6px;
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  display: flex;
  align-items: center;
  gap: 6px;
}
.ql-state.error {
  color: var(--wao-danger-strong);
  background: var(--wao-danger-bg);
}
.ql-state span { flex: 1; }
.ql-state button {
  border: 0;
  background: none;
  color: inherit;
  font-size: inherit;
  font-weight: 500;
  text-decoration: underline;
  cursor: pointer;
}
.ql-empty-link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--wao-primary-text);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.ql-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  text-align: left;
  cursor: pointer;
}
.ql-item:hover {
  background: var(--wao-bg-hover);
}
.ql-item > i:first-child {
  width: 18px;
  text-align: center;
  font-size: 15px;
  color: var(--wao-text-3);
  flex-shrink: 0;
}
.ql-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.ql-label {
  font-weight: 500;
  color: var(--wao-text);
}
.ql-sub {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ql-ext {
  font-size: 12px;
  color: var(--wao-text-3);
  flex-shrink: 0;
}
.ql-item:hover .ql-ext {
  color: var(--wao-text);
}

/* 过渡动画 */
.ql-pop-enter-active,
.ql-pop-leave-active {
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.ql-pop-enter-from,
.ql-pop-leave-to {
  opacity: 0;
  transform: translateX(-4px) scale(0.97);
}

/* 侧栏折叠时隐藏面板 */
@media (max-width: 760px) {
  .quick-links-wrap {
    display: none;
  }
}
</style>
