<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { apiExternalAppHealth } from '@/api/agent'
import { useNavStore } from '@/stores/nav'

type State = 'checking' | 'loading' | 'ready' | 'error' | 'missing'

const route = useRoute()
const router = useRouter()
const nav = useNavStore()
const state = ref<State>('checking')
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
  requestSequence++
})

const errorMessage = ref('')
let requestSequence = 0

const appId = computed(() => String(route.params.appId ?? ''))
const app = computed(() => nav.externalAppById(appId.value))

function sanitizeError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (!firstLine || firstLine.length > 80 || /\bat\s+\S+\s*\(/.test(firstLine) || /Error:|Exception:/i.test(firstLine)) {
    return fallback
  }
  return firstLine
}

async function loadApp() {
  const sequence = ++requestSequence
  errorMessage.value = ''
  if (!app.value) {
    if (nav.externalAppsState === 'idle' || nav.externalAppsState === 'loading') {
      state.value = 'checking'
      return
    }
    if (nav.externalAppsState === 'error') {
      state.value = 'error'
      errorMessage.value = sanitizeError(nav.externalAppsError, '外部应用注册表读取失败')
      return
    }
    state.value = 'missing'
    return
  }

  state.value = 'checking'
  try {
    if (app.value.healthUrl) await apiExternalAppHealth(app.value.healthUrl)
    if (sequence !== requestSequence) return
    frameKey.value += 1
    state.value = 'loading'
  } catch (error) {
    if (sequence !== requestSequence) return
    state.value = 'error'
    errorMessage.value = sanitizeError(error, '应用服务暂时不可用')
  }
}

function frameLoaded() {
  state.value = 'ready'
}

function frameFailed() {
  state.value = 'error'
  errorMessage.value = '应用页面加载失败，请稍后重试'
}

watch(
  () => [appId.value, app.value?.appUrl, app.value?.healthUrl, nav.externalAppsState],
  loadApp,
  { immediate: true },
)

onMounted(() => nav.loadExternalApps())
</script>

<template>
  <section class="external-host">
    <header class="external-toolbar">
      <div class="toolbar-status">
        <span class="status-dot" :class="state" aria-hidden="true"></span>
        <span>{{
          state === 'ready'
            ? `「${app?.label ?? '应用'}」页面已载入`
            : state === 'error'
              ? '应用不可用'
              : state === 'missing'
                ? '应用未注册'
                : '正在连接应用'
        }}</span>
      </div>
      <div class="actions">
        <button v-if="app" type="button" class="btn-secondary" @click="loadApp">
          <i class="ri-refresh-line" aria-hidden="true"></i>
          重新加载
        </button>
        <a v-if="app" class="btn-secondary" :href="app.appUrl" target="_blank" rel="noopener">
          <i class="ri-external-link-line" aria-hidden="true"></i>
          新窗口打开
        </a>
      </div>
    </header>

    <p v-if="app" class="embed-help" role="status">
      {{
        slow
          ? '加载耗时较长，可继续等待、重新加载或在新窗口打开。'
          : '若页面空白或需登录，请在新窗口打开。'
      }}
    </p>

    <div class="external-frame-wrap">
      <iframe
        v-if="app && (state === 'loading' || state === 'ready')"
        :key="frameKey"
        class="external-frame"
        :src="app.appUrl"
        :title="app.label"
        @load="frameLoaded"
        @error="frameFailed"
      ></iframe>

      <div v-if="state === 'checking' || (state === 'loading' && !slow)" class="state-stage overlay" role="status">
        <div class="state-card">
          <span class="state-icon" aria-hidden="true">
            <i class="ri-apps-2-line"></i>
          </span>
          <strong>正在打开{{ app?.label ? `「${app.label}」` : '外部应用' }}</strong>
          <p>正在连接应用，请稍候。</p>
        </div>
      </div>

      <div v-if="state === 'missing'" class="state-stage">
        <div class="state-card">
          <span class="state-icon" aria-hidden="true">
            <i class="ri-apps-2-line"></i>
          </span>
          <strong>外部应用尚未注册</strong>
          <p>应用标识：{{ appId || '未知' }}</p>
          <button type="button" class="btn-primary" @click="router.push('/settings?tab=navigation')">
            打开应用注册表
          </button>
        </div>
      </div>

      <div v-else-if="state === 'error'" class="state-stage" role="alert">
        <div class="state-card">
          <span class="state-icon bad" aria-hidden="true">
            <i class="ri-cloud-off-line"></i>
          </span>
          <strong>{{ app?.label ?? '外部应用' }}暂时无法连接</strong>
          <p>{{ errorMessage }}</p>
          <button type="button" class="btn-primary" @click="loadApp">重试</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.external-host {
  min-height: 560px;
  height: calc(100vh - var(--wao-header-h) - 42px);
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font);
}

.external-toolbar {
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

.external-frame-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
}

.external-frame {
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
  .external-host {
    height: calc(100dvh - 112px);
    min-height: 420px;
  }

  .external-toolbar {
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
