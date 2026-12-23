<script setup lang="ts">
import { desktopHost } from '@/utils/desktopHost'
import { requiresLoginPassword } from '@/utils/desktopLogin'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { useRouter } from 'vue-router'
import { startFeishuLogin } from '@/api/feishu'
import { useSessionStore } from '@/stores/session'
import { mountFeishuQr } from '@/utils/feishuQr'
import { feishuInAppLogin, isInFeishu } from '@/utils/feishuInApp'
import { safeAuthTarget } from '@/composables/breathingAuth'
import {
  preferredLoginMethod,
  rememberLoginMethod,
  prefersFeishuAuthorization,
} from '@/utils/loginPreference'
import { reauthenticateWithFeishu } from '@/utils/reauthPopup'
import CompanionAvatar from '@/components/companions/CompanionAvatar.vue'
import WaoLogo from '@/components/WaoLogo.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import { COMPANION_IDS, selectCompanion } from '@/utils/companionIdentity'

const props = defineProps<{
  target: string
  beforeNavigate: (url: string) => void
  recovery?: boolean
  theme?: 'light' | 'dark'
}>()
const emit = defineEmits<{ opened: []; authenticated: []; closed: []; claim: [] }>()
const router = useRouter(),
  session = useSessionStore()
const titleId = useId()
const formId = useId()
const desktop = desktopHost()
const sessionOnly = desktop?.savedLogin?.sessionOnly
const localDevelopment = !!desktop && import.meta.env.DEV && import.meta.env.VITE_WAO_DESKTOP_DEV_ONLINE === '0'
const method = ref<'feishu' | 'email'>('feishu')
const authorizationFirst = ref(false)
const showPassword = ref(false)
const email = ref(''),
  password = ref('')
const savedEmail = ref('')
const remember = ref(false)
const automatic = ref(false)
const passwordRequired = ref(false)
const canReuse = computed(() => !passwordRequired.value && !!savedEmail.value && email.value === savedEmail.value && !password.value)
async function loadSavedLogin() {
  if (!desktop?.savedLogin) return
  busy.value = true
  try {
    const hint = await desktop.savedLogin.hint()
    if (disposed || !opened.value) return
    savedEmail.value = hint?.email ?? ''
    email.value = savedEmail.value
    remember.value = !!hint
    automatic.value = !!hint?.auto
    passwordRequired.value = !!desktop.savedLogin.passwordRequired
    error.value = desktop.savedLogin.notice
  } catch {
    error.value = sessionOnly ? '未能读取上次会话，请用 WAO 账号登录。' : '无法访问系统凭据库，仍可手动登录。'
  } finally { busy.value = false }
}
function changeEmail() {
  password.value = ''
  remember.value = false
  automatic.value = false
}
async function forgetLogin() {
  if (!desktop?.savedLogin || working.value) return
  busy.value = true
  try {
    await desktop.savedLogin.forget()
    desktop.savedLogin.notice = ''
    desktop.savedLogin.passwordRequired = passwordRequired.value = false
    savedEmail.value = ''
    email.value = ''
    changeEmail()
    error.value = ''
  } catch { error.value = sessionOnly ? '未能清除开发版会话，请检查本机目录权限。' : '无法清除已保存的密码，请检查系统凭据库权限。' }
  finally { busy.value = false }
}
const busy = ref(false),
  error = ref(''),
  qrError = ref(''),
  qrErrorDetail = ref(''),
  inAppError = ref('')
const inAppTrying = ref(false),
  authorizationBusy = ref(false)
const working = computed(() => busy.value || authorizationBusy.value || inAppTrying.value)
let returnFocus: HTMLElement | null = null
const dialog = ref<HTMLDialogElement | null>(null)
const opened = ref(false)
const welcome = ref(false)
let welcomed = false
const recoveryCompanion = computed(() => selectCompanion('reauth', session.userId))
const viewportHeight = ref(0),
  viewportTop = ref(0)
function measureViewport() {
  viewportHeight.value = window.visualViewport?.height ?? window.innerHeight
  viewportTop.value = window.visualViewport?.offsetTop ?? 0
}
let unmountQr: (() => void) | undefined
let qrGeneration = 0
let disposed = false
let recoveryAbort: AbortController | undefined
function stopQr() {
  qrGeneration++
  unmountQr?.()
  unmountQr = undefined
}
/** 飞书二维码上游偶尔返回英文参数错误（如 The param "goto" is not valid.）：只展示中文提示，原文放进可折叠详情。 */
function friendlyQrError(reason: unknown) {
  const raw = reason instanceof Error ? reason.message.trim() : ''
  if (raw && /[\u4e00-\u9fff]/.test(raw)) return { message: raw, detail: '' }
  return {
    message: '飞书二维码暂不可用，请重试或改用授权登录。',
    detail: raw,
  }
}
async function loadQr() {
  stopQr()
  const generation = qrGeneration
  const active = () =>
    !disposed &&
    opened.value &&
    method.value === 'feishu' &&
    !authorizationFirst.value &&
    generation === qrGeneration
  qrError.value = ''
  qrErrorDetail.value = ''
  await nextTick()
  if (!active()) return
  try {
    const cleanup = await mountFeishuQr(
      'feishu-qr',
      active,
      (url) => {
        try {
          props.beforeNavigate(url)
        } catch (reason) {
          inAppError.value =
            reason instanceof Error ? reason.message : '无法暂存练习，请使用邮箱登录。'
          return false
        }
      },
      () => {
        if (!active()) return
        qrError.value = '二维码已过期，请刷新后重新扫码。'
        stopQr()
      },
    )
    if (active()) unmountQr = cleanup
    else cleanup()
  } catch (reason) {
    if (active()) {
      const friendly = friendlyQrError(reason)
      qrError.value = friendly.message
      qrErrorDetail.value = friendly.detail
    }
  }
}
async function openAuth() {
  if (opened.value) return
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  emit('opened')
  measureViewport()
  method.value = desktop ? 'email' : isInFeishu() ? 'feishu' : preferredLoginMethod()
  authorizationFirst.value = !!props.recovery || !!prefersFeishuAuthorization()
  error.value = ''
  qrError.value = ''
  qrErrorDetail.value = ''
  inAppError.value = ''
  welcome.value = false
  if (!desktop && !props.recovery && !welcomed) {
    try {
      welcome.value = !sessionStorage.getItem('wao-companion-welcome:v1')
      sessionStorage.setItem('wao-companion-welcome:v1', 'seen')
    } catch {
      welcome.value = true
    }
    welcomed = true
  }
  opened.value = true
  await nextTick()
  if (disposed || !opened.value) return
  dialog.value?.showModal()
  if (desktop?.savedLogin) {
    await loadSavedLogin()
    await nextTick()
    if (disposed || !opened.value) return
    const active = document.activeElement
    if (active === document.body || active === dialog.value || active?.matches('input[type="email"]')) {
      const selector = email.value && !canReuse.value ? 'input[autocomplete="current-password"]' : 'input[type="email"]'
      dialog.value?.querySelector<HTMLInputElement>(selector)?.focus()
    }
  }
  if (isInFeishu()) await tryInApp()
  else if (method.value === 'feishu' && !authorizationFirst.value) await loadQr()
}
function onClose() {
  opened.value = false
  if (desktop?.savedLogin) password.value = ''
  showPassword.value = false
  recoveryAbort?.abort()
  stopQr()
  emit('closed')
  if (returnFocus?.isConnected) returnFocus.focus()
}
function closeAuth() {
  if (!working.value && !props.recovery) dialog.value?.close()
}
async function switchMethod(next: 'feishu' | 'email') {
  if (working.value) return
  stopQr()
  method.value = next
  showPassword.value = false
  error.value = ''
  if (next === 'feishu' && !authorizationFirst.value) {
    await loadQr()
  } else if (next === 'email') {
    await nextTick()
    dialog.value?.querySelector<HTMLInputElement>('input[type="email"]')?.focus()
  }
}
async function authorizeFeishu() {
  if (authorizationBusy.value) return
  authorizationBusy.value = true
  inAppError.value = ''
  try {
    if (props.recovery) {
      recoveryAbort = new AbortController()
      await reauthenticateWithFeishu(recoveryAbort.signal)
      if (disposed) return
      await session.recover()
      rememberLoginMethod('feishu')
      dialog.value?.close()
      emit('authenticated')
      return
    }
    await startFeishuLogin('authorization', (url) => {
      if (disposed || !opened.value) return false
      props.beforeNavigate(url)
    })
  } catch (reason) {
    if (disposed) return
    inAppError.value =
      reason instanceof Error && (props.recovery || 'status' in reason)
        ? reason.message
        : `暂时无法连接飞书，请重试或使用邮箱登录。${reason instanceof Error ? reason.message : ''}`
  } finally {
    authorizationBusy.value = false
  }
}
async function unlockDesktop(profile: string) {
  if (!desktop || busy.value || props.recovery) return
  busy.value = true
  error.value = ''
  try {
    await desktop.open({ profile })
    await session.recover()
    dialog.value?.close()
    emit('authenticated')
    await router.replace(props.target === '/breathe' ? '/' : safeAuthTarget(props.target))
  } catch (reason) {
    error.value = String(reason)
  } finally { busy.value = false }
}
async function submitEmail() {
  if (working.value) return
  error.value = ''
  busy.value = true
  try {
    if (desktop?.savedLogin) {
      const credentials = canReuse.value ? { saved: true } : { password: password.value }
      session.accept(await desktop.open({
        email: email.value, ...credentials, remember: !sessionOnly && remember.value, auto: (sessionOnly || remember.value) && automatic.value,
      }))
    } else await session.emailLogin(email.value, password.value)
    rememberLoginMethod('email')
    password.value = ''
    if (disposed || !opened.value) return
    dialog.value?.close()
    emit('authenticated')
    if (!props.recovery && props.target !== '/breathe')
      await router.replace(safeAuthTarget(props.target))
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : desktop && typeof reason === 'string' ? reason : '登录失败，请稍后重试。'
    if (canReuse.value && requiresLoginPassword(error.value)) passwordRequired.value = true
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  measureViewport()
  window.visualViewport?.addEventListener('resize', measureViewport)
  window.visualViewport?.addEventListener('scroll', measureViewport)
  window.addEventListener('resize', measureViewport)
})
async function tryInApp() {
  inAppTrying.value = true
  try {
    const resolution = await feishuInAppLogin()
    if (disposed || !opened.value) return
    if (resolution) {
      await session.acceptResolution(resolution)
      if (disposed || !opened.value) return
      if (resolution.claimRequired) {
        emit('claim')
        await router.replace('/auth/claim')
      } else {
        rememberLoginMethod('feishu')
        dialog.value?.close()
        emit('authenticated')
        if (!props.recovery && props.target !== '/breathe')
          await router.replace(safeAuthTarget(props.target))
      }
      return
    }
  } catch {
    if (!disposed) inAppError.value = '飞书免登未完成，请改用其他方式登录。'
  } finally {
    inAppTrying.value = false
  }
  if (!disposed && opened.value && method.value === 'feishu' && !authorizationFirst.value)
    await loadQr()
}
async function showQr() {
  authorizationFirst.value = false
  await loadQr()
}
async function checkRecovery() {
  if (busy.value) return
  busy.value = true
  inAppError.value = ''
  try {
    await session.recover()
    if (disposed) return
    dialog.value?.close()
    emit('authenticated')
  } catch (reason) {
    if (!disposed)
      inAppError.value = reason instanceof Error ? reason.message : '尚未恢复登录，请重试。'
  } finally {
    busy.value = false
  }
}
defineExpose({ open: openAuth })
onBeforeUnmount(() => {
  disposed = true
  recoveryAbort?.abort()
  window.visualViewport?.removeEventListener('resize', measureViewport)
  window.visualViewport?.removeEventListener('scroll', measureViewport)
  window.removeEventListener('resize', measureViewport)
  stopQr()
})
</script>
<template>
  <dialog
    ref="dialog"
    class="auth-dialog"
    :class="{ compact: viewportHeight < 460 }"
    :style="{
      '--login-viewport-height': `${viewportHeight}px`,
      '--login-viewport-top': `${viewportTop}px`,
    }"
    :data-wao-theme="theme"
    :aria-labelledby="titleId"
    @close="onClose"
    @cancel="(working || recovery) && $event.preventDefault()"
  >
    <section class="card" :class="{ 'local-only': localDevelopment }" tabindex="-1" :autofocus="method === 'feishu' ? true : undefined">
      <header class="auth-welcome">
        <CompanionAvatar v-if="recovery" :identity="recoveryCompanion" :size="36" />
        <WaoLogo v-else tone="current" class="auth-logo" aria-hidden="true" />
        <div class="welcome-copy">
          <h2 :id="titleId">{{ recovery ? '重新登录' : '登录 WAO' }}</h2>
          <p v-if="recovery">
            请使用 {{ session.currentUser.name }} 的原账号登录。当前页面和草稿已保留。
          </p>
          <p v-else-if="desktop && !localDevelopment">登录后同步你的工作空间。</p>
          <p v-else-if="localDevelopment">开发版数据仅保存在此设备。</p>
          <div v-if="welcome" class="welcome-companions" aria-hidden="true">
            <CompanionAvatar
              v-for="identity in COMPANION_IDS"
              :key="identity"
              :identity="identity"
              :size="24"
            />
          </div>
        </div>
        <button
          v-if="!recovery"
          type="button"
          class="close"
          aria-label="关闭登录弹窗"
          :disabled="working"
          @click="closeAuth"
        >
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </header>
      <div v-if="!localDevelopment" class="auth-method-content">
        <template v-if="method === 'feishu'">
          <template v-if="inAppTrying">
            <p class="subtitle">检测到飞书环境，正在免登…</p>
            <div class="in-app-loading"><i class="ri-loader-4-line"></i>正在通过飞书身份自动登录</div>
          </template>
          <template v-else>
            <p class="subtitle">
              {{
                authorizationFirst
                  ? '使用飞书授权，快速进入你的 WAO'
                  : '使用飞书扫码，快速进入你的 WAO'
              }}
            </p>
            <div v-if="!authorizationFirst && !qrError" id="feishu-qr" class="qr" data-wao-theme="light">
              <div class="qr-loading"><i class="ri-loader-4-line"></i>正在加载飞书二维码…</div>
            </div>
            <div v-else-if="!authorizationFirst" class="qr-fallback">
              <i class="ri-qr-code-line"></i><span>二维码暂不可用</span>
            </div>
            <div v-if="qrError" class="qr-error" role="alert">
              <p class="qr-error-text">{{ qrError }}</p>
              <details v-if="qrErrorDetail" class="qr-error-detail">
                <summary>技术详情</summary>
                <code>{{ qrErrorDetail }}</code>
              </details>
            </div>
            <button v-if="qrError" class="switch qr-retry" type="button" @click="loadQr">重新加载二维码</button>
            <div v-if="inAppError" class="qr-error" role="alert">
              <p class="qr-error-text">{{ inAppError }}</p>
            </div>
            <WaoButton
              class="authorization-cta"
              variant="primary"
              type="button"
              @click="authorizeFeishu"
              :disabled="authorizationBusy"
            >
              <i class="ri-feishu-line"></i
              ><span>{{
                authorizationBusy
                  ? '正在等待飞书登录…'
                  : authorizationFirst
                    ? '使用飞书授权登录'
                    : qrError
                      ? '改用飞书授权登录'
                      : '二维码不方便？使用飞书授权登录'
              }}</span
              ><i class="ri-arrow-right-s-line"></i>
            </WaoButton>
            <button
              v-if="authorizationFirst && !recovery"
              type="button"
              class="switch"
              @click="showQr"
            >
              改用二维码扫码
            </button>
            <button
              v-if="recovery"
              type="button"
              class="switch"
              :disabled="busy"
              @click="checkRecovery"
            >
              已在其他窗口登录？检查登录状态
            </button>
          </template>
        </template>

        <form v-else :id="formId" :aria-busy="busy" class="email-form" @submit.prevent="submitEmail">
          <WaoField v-slot="{ id }" label="邮箱">
            <input
              :id="id"
              v-model.trim="email"
              type="email"
              autofocus
              autocomplete="username"
              :disabled="working"
              required
              placeholder="你的邮箱地址"
              @input="desktop?.savedLogin && changeEmail()"
            />
          </WaoField>
          <WaoField v-slot="{ id }" label="密码">
            <div class="password-control">
              <input
                :id="id"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                minlength="8"
                :disabled="working"
                :required="!canReuse"
                :placeholder="canReuse ? (sessionOnly ? '继续上次会话' : '已保存密码，可直接登录') : '输入账号密码'"
              />
              <button
                v-if="!canReuse"
                class="password-toggle"
                type="button"
                aria-label="显示密码"
                :title="showPassword ? '隐藏密码' : '显示密码'"
                :aria-pressed="showPassword"
                :disabled="working"
                @click="showPassword = !showPassword"
              >
                <i :class="showPassword ? 'ri-eye-off-line' : 'ri-eye-line'" aria-hidden="true"></i>
              </button>
            </div>
          </WaoField>
          <div v-if="desktop?.savedLogin" class="login-options">
            <label v-if="!sessionOnly"><input v-model="remember" type="checkbox" :disabled="working" @change="!remember && (automatic = false)" />记住密码</label>
            <label><input v-model="automatic" type="checkbox" :disabled="working" @change="automatic && (remember = true)" />下次自动登录</label>
            <button v-if="savedEmail" class="switch forget-login" type="button" :disabled="working" @click="forgetLogin">{{ sessionOnly ? '清除会话' : '清除已存密码' }}</button>
          </div>
        </form>
      </div>
      <footer class="auth-actions">
        <div v-if="error" class="error" role="alert">{{ error }}</div>
        <WaoButton
          v-if="method === 'email' && !localDevelopment"
          :form="formId"
          class="email-submit"
          type="submit"
          variant="primary"
          :disabled="working"
          :loading="busy"
        >{{ busy ? '正在处理…' : '登录' }}</WaoButton>
        <div v-if="desktop && !recovery" class="other-methods">
          <WaoButton v-if="!localDevelopment && desktop.last" :disabled="working" @click="unlockDesktop(desktop.last)">离线解锁</WaoButton>
          <WaoButton :variant="localDevelopment ? 'primary' : 'ghost'" :disabled="working" @click="unlockDesktop('local')">独立本地空间</WaoButton>
        </div>
        <div v-else-if="!desktop" class="other-methods">
          <span>其他登录方式</span>
          <WaoButton
            v-if="method !== 'feishu'"
            size="small"
            :disabled="working"
            @click="switchMethod('feishu')"
          >
            <i class="ri-feishu-line" aria-hidden="true"></i>飞书
          </WaoButton>
          <WaoButton
            v-if="method !== 'email'"
            size="small"
            :disabled="working"
            @click="switchMethod('email')"
          >
            <i class="ri-mail-line" aria-hidden="true"></i>邮箱
          </WaoButton>
        </div>
        <p v-if="desktop && !recovery && !localDevelopment" class="foot">{{ sessionOnly ? '开发版只在本机保留登录会话，不保存密码。' : '独立本地空间的数据仅保存在此设备。' }}</p>
        <p v-else-if="!desktop && !recovery" class="foot">请选择已绑定的登录方式。首次使用飞书时，按提示确认成员身份。</p>
      </footer>
    </section>
  </dialog>
</template>
<style scoped>
.auth-dialog {
  position: fixed;
  inset: auto;
  left: 50%;
  top: calc(var(--login-viewport-top, 0px) + var(--login-viewport-height, 100dvh) / 2);
  transform: translate(-50%, -50%);
  box-sizing: border-box;
  width: min(440px, calc(100vw - var(--wao-space-3)));
  max-height: calc(var(--login-viewport-height, 100dvh) - var(--wao-space-3));
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-modal);
}
.auth-dialog::backdrop {
  background: var(--wao-mask-bg);
  backdrop-filter: blur(8px);
}
.card {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  max-height: calc(var(--login-viewport-height, 100dvh) - var(--wao-space-3) - 2px);
}
.card.local-only {
  grid-template-rows: auto auto;
}
.auth-welcome {
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  padding: var(--wao-space-3) var(--wao-space-3) var(--wao-space-2);
}
.auth-logo {
  color: var(--wao-primary-text);
}
.welcome-copy {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.welcome-companions {
  display: flex;
  gap: var(--wao-space-1);
  margin-top: var(--wao-space-1);
}
.welcome-copy h2 {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: 600;
  line-height: 1.4;
}
.welcome-copy p,
.subtitle,
.foot {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: var(--wao-line-body);
}
.welcome-copy p {
  margin-top: var(--wao-space-1);
}
.close,
.password-toggle {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: var(--wao-control-height);
  height: var(--wao-control-height);
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  cursor: pointer;
}
.close:hover:not(:disabled),
.password-toggle:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.auth-method-content {
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: var(--wao-space-1) var(--wao-space-3);
}
.subtitle {
  margin-bottom: var(--wao-space-2);
  text-align: center;
}
.qr {
  width: 100%;
  max-width: 300px;
  aspect-ratio: 1;
  margin: auto;
  overflow: hidden;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-page);
}
.qr-loading,
.qr-fallback,
.in-app-loading {
  min-height: 120px;
  display: grid;
  place-content: center;
  gap: var(--wao-space-1);
  text-align: center;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.qr-loading {
  height: 100%;
  color: var(--wao-text-3);
}
.qr-error,
.error {
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  line-height: var(--wao-line-body);
  overflow-wrap: anywhere;
}
.qr-error {
  margin-top: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  text-align: left;
}
.qr-error-text {
  margin: 0;
}
.qr-error-detail {
  margin-top: 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.qr-error-detail summary {
  cursor: pointer;
}
.qr-error-detail code {
  display: block;
  margin-top: 4px;
  font-family: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.qr-retry {
  margin-top: 6px;
}
.card:focus {
  outline: none;
}
.close:focus-visible,
.password-toggle:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.auth-method-content > .switch,
.qr-error .switch {
  display: block;
  margin-inline: auto;
  text-align: center;
}
.authorization-cta {
  width: 100%;
  margin-top: var(--wao-space-1);
}
.email-form {
  display: grid;
  gap: var(--wao-space-2);
}
.password-control {
  position: relative;
}
.password-control:has(.password-toggle) input {
  padding-inline-end: var(--wao-control-height);
}
.password-toggle {
  position: absolute;
  inset-inline-end: 0;
  top: 50%;
  transform: translateY(-50%);
}
.password-toggle:focus-visible {
  outline-offset: -3px;
}
.login-options,
.other-methods {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1) var(--wao-space-2);
  font-size: var(--wao-font-help);
}
.login-options label {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 28px;
  cursor: pointer;
}
.login-options input {
  margin: 0;
  accent-color: var(--wao-primary);
}
.switch {
  min-height: 32px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.switch:hover:not(:disabled) {
  text-decoration: underline;
}
.auth-actions {
  display: grid;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-3) var(--wao-space-3);
}
.email-submit {
  width: 100%;
}
.other-methods {
  justify-content: center;
  color: var(--wao-text-3);
}
.foot {
  text-align: center;
}
@media (max-width: 480px) {
  .auth-welcome,
  .auth-method-content,
  .auth-actions {
    padding-inline: var(--wao-space-2);
  }
}
@media (pointer: coarse) {
  .close,
  .password-toggle {
    height: 44px;
  }
  .login-options label,
  .switch {
    min-height: 44px;
  }
}
.auth-dialog.compact {
  overflow: auto;
  overscroll-behavior: contain;
}
.compact .card {
  display: block;
  max-height: none;
}
.compact .auth-method-content {
  overflow: visible;
}
</style>
