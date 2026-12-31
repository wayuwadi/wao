<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuickLinks } from '@/composables/quickLinks'
import { useTabsStore } from '@/stores/tabs'

type State = 'loading' | 'ready' | 'missing' | 'error'

const route = useRoute()
const router = useRouter()
const quickLinks = useQuickLinks()
const tabs = useTabsStore()
const state = ref<State>('loading')
const frameKey = ref(0)
const slow = ref(false)
let frameTimer: ReturnType<typeof setTimeout> | undefined

watch(
  [state, frameKey],
  () => {
    clearTimeout(frameTimer)
    slow.value = false
    if (state.value === 'loading') {
      frameTimer = setTimeout(() => {
        slow.value = true
      }, 15_000)
    }
  },
  { immediate: true, flush: 'sync' },
)

onBeforeUnmount(() => {
  clearTimeout(frameTimer)
})

const linkId = computed(() => String(route.params.linkId ?? ''))
const link = computed(() => quickLinks.links.value.find((item) => item.id === linkId.value))

function loadFrame() {
  if (!link.value) {
    state.value = quickLinks.loading.value ? 'loading' : 'missing'
    return
  }
  state.value = 'loading'
  frameKey.value += 1
  tabs.setMeta(`quick-link:${link.value.id}`, { label: link.value.label, icon: link.value.icon })
}

function frameLoaded() {
  state.value = 'ready'
}

watch(
  () => [linkId.value, link.value?.url, quickLinks.loading.value],
  loadFrame,
  { immediate: true },
)

onMounted(async () => {
  await quickLinks.load()
  loadFrame()
})
</script>

<template>
  <section class="quick-link-host">
    <header class="quick-link-toolbar">
      <div class="toolbar-status">
        <span class="status-dot" :class="state" aria-hidden="true"></span>
        <span>{{
          state === 'ready'
            ? `「${link?.label ?? '快捷链接'}」页面已载入`
            : state === 'error'
              ? '页面未能载入'
              : state === 'missing'
                ? '快捷链接不存在'
                : '正在加载快捷链接'
        }}</span>
      </div>
      <div class="actions">
        <button v-if="link" type="button" class="btn-secondary" @click="loadFrame">
          <i class="ri-refresh-line" aria-hidden="true"></i>
          重新加载
        </button>
        <a v-if="link" class="btn-secondary" :href="link.url" target="_blank" rel="noopener">
          <i class="ri-external-link-line" aria-hidden="true"></i>
          新页面打开
        </a>
      </div>
    </header>

    <p v-if="link" class="embed-help" role="status">
      {{
        slow
          ? '加载耗时较长，可继续等待、重新加载或在新页面打开。'
          : '若页面空白或需登录，请在新页面打开。'
      }}
    </p>

    <div class="quick-link-frame-wrap">
      <iframe
        v-if="link"
        :key="frameKey"
        class="quick-link-frame"
        :src="link.url"
        :title="link.label"
        referrerpolicy="strict-origin-when-cross-origin"
        @load="frameLoaded"
        @error="state = 'error'"
      ></iframe>

      <div v-if="state === 'loading' && (!slow || !link)" class="state-stage overlay" role="status">
        <div class="state-card">
          <span class="state-icon" aria-hidden="true">
            <i class="ri-links-line"></i>
          </span>
          <strong>正在打开{{ link?.label ? `「${link.label}」` : '快捷链接' }}</strong>
          <p>站内地址会沿用当前登录状态。</p>
        </div>
      </div>

      <div v-else-if="state === 'error'" class="state-stage" role="alert">
        <div class="state-card">
          <span class="state-icon bad" aria-hidden="true">
            <i class="ri-error-warning-line"></i>
          </span>
          <strong>页面未能载入</strong>
          <p>请重新加载，或点击上方“新页面打开”。</p>
          <button type="button" class="btn-primary" @click="loadFrame">重新加载</button>
        </div>
      </div>

      <div v-else-if="state === 'missing'" class="state-stage">
        <div class="state-card">
          <span class="state-icon" aria-hidden="true">
            <i class="ri-link-unlink-m"></i>
          </span>
          <strong>快捷链接不存在或已删除</strong>
          <p>标识：{{ linkId || '未知' }}</p>
          <button type="button" class="btn-primary" @click="router.push('/settings?tab=navigation')">
            管理快捷链接
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.quick-link-host {
  min-height: 560px;
  height: calc(100vh - var(--wao-header-h) - 42px);
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font);
}

.quick-link-toolbar {
  height: 44px;
  padding: 0 14px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-bottom: 1px solid var(--border-subtle, var(--wao-line));
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.toolbar-status {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.status-dot {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--wao-warning);
}

.status-dot.ready {
  background: var(--wao-success);
}

.status-dot.error,
.status-dot.missing {
  background: var(--wao-danger);
}

.actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.btn-secondary {
  height: 30px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  text-decoration: none;
  cursor: pointer;
}

.btn-secondary:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.embed-help {
  flex: none;
  margin: 0;
  padding: 8px 14px;
  font-size: var(--wao-font-caption);
  line-height: var(--wao-line-body);
  color: var(--wao-text-3);
  background: var(--wao-bg-sub);
  border-bottom: 1px solid var(--wao-divider);
}

.quick-link-frame-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
}

.quick-link-frame {
  width: 100%;
  height: 100%;
  display: block;
  border: 0;
  background: var(--wao-bg-page);
}

.state-stage {
  position: absolute;
  inset: 0;
  padding: 24px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--wao-bg-sub);
}

.state-stage.overlay {
  z-index: 1;
}

.state-card {
  width: min(400px, 100%);
  padding: 28px 24px;
  box-sizing: border-box;
  display: grid;
  justify-items: center;
  gap: 10px;
  text-align: center;
  background: var(--wao-bg-card);
  border: 1px solid var(--border-subtle, var(--wao-line));
  border-radius: var(--wao-radius-modal);
}

.state-icon {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-card);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-title);
}

.state-icon.bad {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.state-card strong {
  color: var(--wao-text);
  font-size: var(--wao-font-card-title);
}

.state-card p {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.btn-primary {
  height: 36px;
  margin-top: 6px;
  padding: 0 16px;
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-help);
  font-weight: 600;
  cursor: pointer;
}

.btn-primary:hover {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}

@media (max-width: 760px) {
  .quick-link-host {
    height: calc(100dvh - 112px);
    min-height: 420px;
  }

  .quick-link-toolbar {
    padding: 0 10px;
  }

  .toolbar-status {
    display: none;
  }

  .actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
