<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useTheme } from '@/composables/theme'
import AuthDialog from '@/components/login/AuthDialog.vue'
import SiteFooter from '@/components/SiteFooter.vue'
import WaoLogo from '@/components/WaoLogo.vue'
import { safeAuthTarget, saveAuthHandoff, setInAppAuthTarget } from '@/composables/breathingAuth'

const session = useSessionStore()
const route = useRoute()
const router = useRouter()
const theme = useTheme()

const auth = ref<InstanceType<typeof AuthDialog>>()
const protectedTarget = computed(() => safeAuthTarget(route.query.redirect, '/'))
const target = ref('/')

async function openAuth() {
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
  target.value = protectedTarget.value
  void auth.value?.open()
}

function enterWorkspace() {
  if (session.authed) void router.push(protectedTarget.value)
  else void openAuth()
}

function beforeNavigate(url: string) {
  if (!saveAuthHandoff(target.value, url) && target.value !== '/') {
    throw new Error('浏览器无法暂存认证状态，请使用邮箱登录。')
  }
}

const previousTitle = document.title
onBeforeUnmount(() => {
  document.title = previousTitle
})

onMounted(async () => {
  document.title = '登录 · WAO Life OS'
  if (!session.authed) {
    await nextTick()
    void openAuth()
  }
})
</script>

<template>
  <main class="login-stage" :data-entry-theme="theme.effective.value">
    <header class="login-header" data-tauri-drag-region="deep">
      <RouterLink to="/" class="home-link" aria-label="返回 WAO 官网首页">
        <WaoLogo wordmark tone="current" />
      </RouterLink>
      <div class="header-actions">
        <button
          class="header-login"
          type="button"
          data-testid="login-primary-btn"
          @click="session.authed ? enterWorkspace() : openAuth()"
        >
          {{ session.authed ? '进入工作空间' : '登录 WAO' }}
          <span aria-hidden="true">↗</span>
        </button>
      </div>
    </header>

    <section class="login-body" aria-labelledby="login-heading">
      <div class="login-card">
        <WaoLogo wordmark tone="current" />
        <h1 id="login-heading" class="login-title">
          {{ session.authed ? '你已登录 WAO Life OS' : '登录 WAO Life OS' }}
        </h1>
        <p class="login-desc">
          私密即时协同、文档导图、录音书摘与 AI 协作空间。
        </p>
        <div class="login-actions">
          <button
            class="login-cta"
            type="button"
            @click="session.authed ? enterWorkspace() : openAuth()"
          >
            {{ session.authed ? '进入工作空间' : '打开登录窗口' }}
          </button>
          <RouterLink to="/" class="login-back-link">返回官网首页</RouterLink>
        </div>
      </div>
    </section>

    <SiteFooter class="entry-footer" show-copyright-on-mobile />

    <AuthDialog
      ref="auth"
      :theme="theme.effective.value"
      :target="target"
      :before-navigate="beforeNavigate"
      @claim="setInAppAuthTarget(target)"
    />
  </main>
</template>

<style scoped>
.login-stage {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background: var(--wao-bg);
  color: var(--wao-text);
}

.login-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 28px;
}

.home-link {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: inherit;
  text-decoration: none;
  white-space: nowrap;
}

.home-link :deep(.wao-logo-symbol) {
  width: 28px;
  height: 28px;
}

.home-link :deep(.wao-logo-name) {
  font-size: 17px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.header-login {
  border: 1px solid var(--wao-line-strong);
  background: transparent;
  color: var(--wao-text);
  border-radius: 24px;
  padding: 9px 18px;
  cursor: pointer;
  font: inherit;
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.header-login:focus-visible,
.login-cta:focus-visible,
.login-back-link:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 3px;
}

.login-body {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 24px 20px;
}

.login-card {
  width: min(420px, 100%);
  padding: 32px 28px;
  border-radius: var(--wao-radius-modal);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
}

.login-title {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: 600;
  color: var(--wao-text);
}

.login-desc {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: 1.6;
  color: var(--wao-text-2);
}

.login-actions {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.login-cta {
  border: 0;
  border-radius: var(--wao-radius-pill);
  padding: 10px 22px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font: inherit;
  font-size: var(--wao-font-body);
  font-weight: 500;
  cursor: pointer;
}

.login-back-link {
  color: var(--wao-text-2);
  text-decoration: none;
  font-size: var(--wao-font-body);
  padding: 8px 12px;
}

.login-back-link:hover {
  color: var(--wao-primary-text);
  text-decoration: underline;
}

.entry-footer {
  padding: 8px 0 12px;
  font-size: var(--wao-font-caption);
  opacity: 1;
}

.entry-footer.site-footer,
.entry-footer.site-footer a {
  color: var(--muted, var(--wao-text-3));
}

@media (max-width: 600px) {
  .login-header {
    padding: 14px 16px;
  }
  .header-login {
    padding: 8px 12px;
  }
  .login-card {
    padding: 24px 20px;
  }
}
</style>
