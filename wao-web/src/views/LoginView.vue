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
        <div class="login-brand-mark" aria-hidden="true">
          <WaoLogo tone="current" />
        </div>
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
  background:
    radial-gradient(
      ellipse 88% 72% at 18% 12%,
      color-mix(in srgb, var(--wao-primary) 10%, transparent) 0%,
      color-mix(in srgb, var(--wao-primary) 5%, transparent) 28%,
      color-mix(in srgb, var(--wao-primary) 1.5%, transparent) 54%,
      transparent 78%
    ),
    radial-gradient(
      ellipse 82% 68% at 84% 86%,
      color-mix(in srgb, var(--wao-im-ice) 9%, transparent) 0%,
      color-mix(in srgb, var(--wao-im-ice) 4.5%, transparent) 30%,
      color-mix(in srgb, var(--wao-im-ice) 1.5%, transparent) 56%,
      transparent 78%
    ),
    var(--wao-bg-page);
  color: var(--wao-text);
}

:global(:root[data-theme='dark'][data-wao-time='cyber']) .login-stage {
  background:
    radial-gradient(
      ellipse 86% 70% at 18% 12%,
      color-mix(in srgb, var(--wao-cyber-cyan) 12%, transparent) 0%,
      color-mix(in srgb, var(--wao-cyber-cyan) 5.5%, transparent) 30%,
      color-mix(in srgb, var(--wao-cyber-cyan) 1.8%, transparent) 56%,
      transparent 78%
    ),
    radial-gradient(
      ellipse 80% 66% at 84% 86%,
      color-mix(in srgb, var(--wao-cyber-violet) 12%, transparent) 0%,
      color-mix(in srgb, var(--wao-cyber-violet) 5.5%, transparent) 30%,
      color-mix(in srgb, var(--wao-cyber-violet) 1.8%, transparent) 56%,
      transparent 78%
    ),
    var(--wao-bg-page);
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
  font-size: var(--wao-font-section);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.header-login {
  border: 1px solid var(--wao-line-control);
  background: color-mix(in srgb, var(--wao-bg-card) 82%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--wao-text);
  border-radius: var(--wao-radius-pill);
  padding: 8px 18px;
  cursor: pointer;
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease;
}

.header-login:hover {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-card);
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
  padding: 36px 30px;
  border-radius: var(--wao-radius-modal);
  border: 1px solid color-mix(in srgb, var(--wao-line) 74%, var(--wao-primary-line));
  background:
    radial-gradient(
      ellipse 90% 48% at 50% 0%,
      color-mix(in srgb, var(--wao-primary) 7%, transparent) 0%,
      color-mix(in srgb, var(--wao-primary) 3%, transparent) 38%,
      transparent 74%
    ),
    color-mix(in srgb, var(--wao-bg-card) 92%, transparent);
  backdrop-filter: blur(20px) saturate(150%);
  -webkit-backdrop-filter: blur(20px) saturate(150%);
  box-shadow: var(--wao-water-rest-shadow);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
}

.login-brand-mark {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-card);
  background: linear-gradient(
    145deg,
    var(--wao-bg-card),
    color-mix(in srgb, var(--wao-primary-soft) 84%, var(--wao-bg-card))
  );
  color: var(--wao-primary);
  box-shadow: var(--wao-shadow-card-hover);
}

:global(:root[data-theme='dark']) .login-brand-mark {
  color: var(--wao-primary-text);
}

:global(:root[data-theme='dark'][data-wao-time='cyber']) .login-brand-mark {
  border-color: var(--wao-primary-line);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-card-hover);
}

.login-title {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.02em;
  color: var(--wao-text);
}

.login-desc {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: 1.6;
  color: var(--wao-text-3);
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
  border-radius: var(--wao-radius-nav);
  padding: 10px 22px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font: inherit;
  font-size: var(--wao-font-body);
  font-weight: 600;
  cursor: pointer;
  box-shadow: var(--wao-ritual-shadow);
  transition:
    background-color 0.16s ease,
    transform 0.12s ease;
}

.login-cta:hover {
  background: var(--wao-primary-hover);
  transform: translateY(-1px);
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
    padding: 26px 20px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .header-login,
  .login-cta {
    transition: none;
  }
  .login-cta:hover {
    transform: none;
  }
}
</style>
