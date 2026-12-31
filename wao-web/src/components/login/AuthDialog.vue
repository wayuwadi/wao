<script setup lang="ts">
import { desktopHost } from '@/utils/desktopHost'
import { requiresLoginPassword } from '@/utils/desktopLogin'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { useRouter } from 'vue-router'
import { startFeishuLogin } from '@/api/feishu'
import { useSessionStore } from '@/stores/session'
import { useTheme } from '@/composables/theme'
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
const themeState = useTheme()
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
const rootCyberAttr = ref(
  typeof document !== 'undefined' && document.documentElement.dataset.waoTime === 'cyber',
)
const isCyberMode = computed(() => themeState.cyberActive.value || rootCyberAttr.value)
const dialogTheme = computed(() => {
  if (props.theme === 'dark' && isCyberMode.value) return undefined
  return props.theme
})
const canReuse = computed(
  () => !passwordRequired.value && !!savedEmail.value && email.value === savedEmail.value && !password.value,
)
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
  } finally {
    busy.value = false
  }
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
  } catch {
    error.value = sessionOnly
      ? '未能清除开发版会话，请检查本机目录权限。'
      : '无法清除已保存的密码，请检查系统凭据库权限。'
  } finally {
    busy.value = false
  }
}
const busy = ref(false),
  error = ref(''),
  qrError = ref(''),
  qrErrorDetail = ref(''),
  inAppError = ref('')
const inAppTrying = ref(false),
  authorizationBusy = ref(false)
const working = computed(() => busy.value || authorizationBusy.value || inAppTrying.value)
const errorTone = computed<'notice' | 'danger'>(() => {
  if (/已取消|请点击|请输入一次|尚未恢复/.test(error.value)) return 'notice'
  return 'danger'
})
const hasDualDesktopMethods = computed(() => !!desktop && !recoveryFlag.value && !localDevelopment && !!desktop.last)
const recoveryFlag = computed(() => !!props.recovery)
const welcomeSubtitle = computed(() => {
  if (props.recovery) {
    return `请使用 ${session.currentUser.name} 的原账号登录。当前页面和草稿已保留。`
  }
  if (desktop && !localDevelopment) return '登录后同步你的工作空间。'
  if (localDevelopment) return '开发版数据仅保存在此设备。'
  if (method.value === 'feishu') {
    if (inAppTrying.value) return '检测到飞书环境，正在通过飞书身份自动登录。'
    return authorizationFirst.value
      ? '使用飞书授权，进入你的工作空间。'
      : '使用飞书扫码，进入你的工作空间。'
  }
  return '使用邮箱密码，进入你的工作空间。'
})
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
function syncRootCyber() {
  rootCyberAttr.value =
    typeof document !== 'undefined' && document.documentElement.dataset.waoTime === 'cyber'
}
let rootThemeObserver: MutationObserver | undefined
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
            reason instanceof Error ? reason.message : '无法暂存认证状态，请使用邮箱登录。'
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
  syncRootCyber()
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
    await router.replace(safeAuthTarget(props.target))
  } catch (reason) {
    error.value = String(reason)
  } finally {
    busy.value = false
  }
}
async function submitEmail() {
  if (working.value) return
  error.value = ''
  busy.value = true
  try {
    if (desktop?.savedLogin) {
      const credentials = canReuse.value ? { saved: true } : { password: password.value }
      session.accept(
        await desktop.open({
          email: email.value,
          ...credentials,
          remember: !sessionOnly && remember.value,
          auto: (sessionOnly || remember.value) && automatic.value,
        }),
      )
    } else await session.emailLogin(email.value, password.value)
    rememberLoginMethod('email')
    password.value = ''
    if (disposed || !opened.value) return
    dialog.value?.close()
    emit('authenticated')
    if (!props.recovery) await router.replace(safeAuthTarget(props.target))
  } catch (reason) {
    error.value =
      reason instanceof Error
        ? reason.message
        : desktop && typeof reason === 'string'
          ? reason
          : '登录失败，请稍后重试。'
    if (canReuse.value && requiresLoginPassword(error.value)) passwordRequired.value = true
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  syncRootCyber()
  measureViewport()
  window.visualViewport?.addEventListener('resize', measureViewport)
  window.visualViewport?.addEventListener('scroll', measureViewport)
  window.addEventListener('resize', measureViewport)
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    rootThemeObserver = new MutationObserver(syncRootCyber)
    rootThemeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-wao-time', 'data-theme'],
    })
  }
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
        if (!props.recovery) await router.replace(safeAuthTarget(props.target))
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
  rootThemeObserver?.disconnect()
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
    :class="{ compact: viewportHeight < 460, 'is-cyber': isCyberMode }"
    :style="{
      '--login-viewport-height': `${viewportHeight}px`,
      '--login-viewport-top': `${viewportTop}px`,
    }"
    :data-wao-theme="dialogTheme"
    :aria-labelledby="titleId"
    @close="onClose"
    @cancel="(working || recovery) && $event.preventDefault()"
  >
    <section
      class="card"
      :class="{ 'local-only': localDevelopment }"
      tabindex="-1"
      :autofocus="method === 'feishu' ? true : undefined"
    >
      <header class="auth-welcome">
        <div class="auth-welcome-top">
          <div class="auth-brand-badge" :class="{ 'is-recovery': recovery }">
            <CompanionAvatar v-if="recovery" :identity="recoveryCompanion" :size="36" />
            <WaoLogo v-else tone="current" class="auth-logo" aria-hidden="true" />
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
        </div>
        <div class="welcome-copy">
          <h2 :id="titleId">{{ recovery ? '重新登录' : '登录 WAO' }}</h2>
          <p>{{ welcomeSubtitle }}</p>
          <div v-if="welcome" class="welcome-companions" aria-hidden="true">
            <CompanionAvatar
              v-for="identity in COMPANION_IDS"
              :key="identity"
              :identity="identity"
              :size="24"
            />
          </div>
        </div>
      </header>
      <div v-if="!localDevelopment" class="auth-method-content">
        <template v-if="method === 'feishu'">
          <template v-if="inAppTrying">
            <div class="in-app-loading">
              <i class="ri-loader-4-line" aria-hidden="true"></i>正在通过飞书身份自动登录
            </div>
          </template>
          <template v-else>
            <div v-if="!authorizationFirst && !qrError" id="feishu-qr" class="qr" data-wao-theme="light">
              <div class="qr-loading">
                <i class="ri-loader-4-line" aria-hidden="true"></i>正在加载飞书二维码…
              </div>
            </div>
            <div v-else-if="!authorizationFirst" class="qr-fallback">
              <i class="ri-qr-code-line" aria-hidden="true"></i><span>二维码暂不可用</span>
            </div>
            <div v-if="qrError" class="qr-error" role="alert">
              <i class="ri-error-warning-line auth-alert-icon" aria-hidden="true"></i>
              <div class="qr-error-body">
                <p class="qr-error-text">{{ qrError }}</p>
                <details v-if="qrErrorDetail" class="qr-error-detail">
                  <summary>技术详情</summary>
                  <code>{{ qrErrorDetail }}</code>
                </details>
              </div>
            </div>
            <button v-if="qrError" class="switch qr-retry" type="button" @click="loadQr">
              重新加载二维码
            </button>
            <div v-if="inAppError" class="qr-error" role="alert">
              <i class="ri-error-warning-line auth-alert-icon" aria-hidden="true"></i>
              <p class="qr-error-text">{{ inAppError }}</p>
            </div>
            <WaoButton
              class="authorization-cta"
              variant="primary"
              type="button"
              @click="authorizeFeishu"
              :disabled="authorizationBusy"
            >
              <i class="ri-feishu-line" aria-hidden="true"></i
              ><span>{{
                authorizationBusy
                  ? '正在等待飞书登录…'
                  : authorizationFirst
                    ? '使用飞书授权登录'
                    : qrError
                      ? '改用飞书授权登录'
                      : '二维码不方便？使用飞书授权登录'
              }}</span
              ><i class="ri-arrow-right-s-line" aria-hidden="true"></i>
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
            <div class="input-shell">
              <i class="ri-mail-line input-icon" aria-hidden="true"></i>
              <input
                :id="id"
                v-model.trim="email"
                class="auth-input"
                type="email"
                autofocus
                autocomplete="username"
                :disabled="working"
                required
                placeholder="你的邮箱地址"
                @input="desktop?.savedLogin && changeEmail()"
              />
            </div>
          </WaoField>
          <WaoField v-slot="{ id }" label="密码">
            <div class="password-control input-shell" :class="{ 'is-saved': canReuse }">
              <i
                :class="canReuse ? 'ri-shield-keyhole-line' : 'ri-lock-password-line'"
                class="input-icon"
                aria-hidden="true"
              ></i>
              <input
                :id="id"
                v-model="password"
                class="auth-input"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                minlength="8"
                :disabled="working"
                :required="!canReuse"
                :placeholder="
                  canReuse
                    ? sessionOnly
                      ? '继续上次会话'
                      : '已保存密码，可直接登录'
                    : '输入账号密码'
                "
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
            <div class="login-options-group">
              <label v-if="!sessionOnly" class="option-check">
                <input
                  v-model="remember"
                  type="checkbox"
                  :disabled="working"
                  @change="!remember && (automatic = false)"
                />
                <span>记住密码</span>
              </label>
              <label class="option-check">
                <input
                  v-model="automatic"
                  type="checkbox"
                  :disabled="working"
                  @change="automatic && (remember = true)"
                />
                <span>下次自动登录</span>
              </label>
            </div>
            <button
              v-if="savedEmail"
              class="switch forget-login"
              type="button"
              :disabled="working"
              @click="forgetLogin"
            >
              {{ sessionOnly ? '清除会话' : '清除已存密码' }}
            </button>
          </div>
        </form>
      </div>
      <footer class="auth-actions">
        <div
          v-if="error"
          class="error auth-alert"
          :class="errorTone === 'notice' ? 'auth-alert--notice' : 'auth-alert--danger'"
          role="alert"
        >
          <i
            :class="errorTone === 'notice' ? 'ri-information-line' : 'ri-error-warning-line'"
            class="auth-alert-icon"
            aria-hidden="true"
          ></i>
          <span class="auth-alert-text">{{ error }}</span>
        </div>
        <WaoButton
          v-if="method === 'email' && !localDevelopment"
          :form="formId"
          class="email-submit"
          type="submit"
          variant="primary"
          :disabled="working"
          :loading="busy"
        >
          <span>{{ busy ? '正在处理…' : '登录' }}</span>
        </WaoButton>
        <div v-if="desktop && !recovery && !localDevelopment" class="auth-divider" aria-hidden="true">
          <span>或使用本地方式</span>
        </div>
        <div
          v-if="desktop && !recovery"
          class="other-methods desktop-methods"
          :class="{ 'is-dual': hasDualDesktopMethods }"
        >
          <WaoButton
            v-if="!localDevelopment && desktop.last"
            class="secondary-entry"
            variant="secondary"
            :disabled="working"
            @click="unlockDesktop(desktop.last)"
          >
            <i class="ri-wifi-off-line" aria-hidden="true"></i>
            <span>离线解锁</span>
          </WaoButton>
          <WaoButton
            class="secondary-entry"
            :variant="localDevelopment ? 'primary' : 'secondary'"
            :disabled="working"
            @click="unlockDesktop('local')"
          >
            <i class="ri-hard-drive-2-line" aria-hidden="true"></i>
            <span>独立本地空间</span>
          </WaoButton>
        </div>
        <template v-else-if="!desktop">
          <div class="auth-divider" aria-hidden="true">
            <span>其他登录方式</span>
          </div>
          <div class="other-methods web-methods">
            <WaoButton
              v-if="method !== 'feishu'"
              class="secondary-entry"
              variant="secondary"
              :disabled="working"
              @click="switchMethod('feishu')"
            >
              <i class="ri-feishu-line" aria-hidden="true"></i>
              <span>飞书扫码登录</span>
            </WaoButton>
            <WaoButton
              v-if="method !== 'email'"
              class="secondary-entry"
              variant="secondary"
              :disabled="working"
              @click="switchMethod('email')"
            >
              <i class="ri-mail-line" aria-hidden="true"></i>
              <span>邮箱密码登录</span>
            </WaoButton>
          </div>
        </template>
        <p v-if="desktop && !recovery && !localDevelopment" class="foot">
          {{
            sessionOnly
              ? '开发版只在本机保留登录会话，不保存密码。'
              : '独立本地空间的数据仅保存在此设备。'
          }}
        </p>
        <p v-else-if="!desktop && !recovery" class="foot">
          请选择已绑定的登录方式。首次使用飞书时，按提示确认成员身份。
        </p>
      </footer>
    </section>
  </dialog>
</template>
<style scoped>
.auth-dialog {
  --auth-pad-x: 28px;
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
  border: 1px solid color-mix(in srgb, var(--wao-line) 74%, var(--wao-primary-line));
  border-radius: var(--wao-radius-modal);
  background:
    radial-gradient(
      ellipse 96% 48% at 50% 0%,
      color-mix(in srgb, var(--wao-primary) 7%, transparent) 0%,
      color-mix(in srgb, var(--wao-primary) 3%, transparent) 38%,
      transparent 74%
    ),
    color-mix(in srgb, var(--wao-bg-card) 94%, transparent);
  backdrop-filter: blur(24px) saturate(160%);
  -webkit-backdrop-filter: blur(24px) saturate(160%);
  color: var(--wao-text);
  box-shadow: var(--wao-water-rest-shadow);
}
.auth-dialog::backdrop {
  background:
    radial-gradient(
      ellipse 92% 78% at 18% 14%,
      color-mix(in srgb, var(--wao-primary) 12%, transparent) 0%,
      color-mix(in srgb, var(--wao-primary) 6%, transparent) 28%,
      color-mix(in srgb, var(--wao-primary) 2%, transparent) 54%,
      transparent 78%
    ),
    radial-gradient(
      ellipse 88% 74% at 84% 86%,
      color-mix(in srgb, var(--wao-im-ice) 10%, transparent) 0%,
      color-mix(in srgb, var(--wao-im-ice) 5%, transparent) 30%,
      color-mix(in srgb, var(--wao-im-ice) 1.5%, transparent) 56%,
      transparent 78%
    ),
    color-mix(in srgb, var(--wao-bg-side) 78%, transparent);
  backdrop-filter: blur(20px) saturate(148%);
  -webkit-backdrop-filter: blur(20px) saturate(148%);
}
:global(:root[data-theme='dark']) .auth-dialog::backdrop,
.auth-dialog[data-wao-theme='dark']::backdrop {
  background:
    radial-gradient(
      ellipse 78% 66% at 20% 16%,
      color-mix(in srgb, var(--wao-primary) 18%, transparent) 0%,
      color-mix(in srgb, var(--wao-primary) 9%, transparent) 30%,
      color-mix(in srgb, var(--wao-primary) 3%, transparent) 56%,
      transparent 78%
    ),
    radial-gradient(
      ellipse 74% 62% at 82% 84%,
      color-mix(in srgb, var(--wao-im-ice) 11%, transparent) 0%,
      color-mix(in srgb, var(--wao-im-ice) 5%, transparent) 32%,
      color-mix(in srgb, var(--wao-im-ice) 1.5%, transparent) 56%,
      transparent 76%
    ),
    color-mix(in srgb, var(--wao-bg-page) 74%, transparent);
  backdrop-filter: blur(20px) saturate(150%);
  -webkit-backdrop-filter: blur(20px) saturate(150%);
}
.auth-dialog.is-cyber {
  border-color: var(--wao-primary-line);
  background:
    radial-gradient(
      ellipse 94% 46% at 50% 0%,
      color-mix(in srgb, var(--wao-cyber-cyan) 9%, transparent) 0%,
      color-mix(in srgb, var(--wao-cyber-cyan) 3.5%, transparent) 38%,
      transparent 72%
    ),
    color-mix(in srgb, var(--wao-bg-card) 92%, transparent);
}
.auth-dialog.is-cyber::backdrop {
  background:
    radial-gradient(
      ellipse 78% 66% at 20% 16%,
      color-mix(in srgb, var(--wao-cyber-cyan) 15%, transparent) 0%,
      color-mix(in srgb, var(--wao-cyber-cyan) 7%, transparent) 30%,
      color-mix(in srgb, var(--wao-cyber-cyan) 2%, transparent) 56%,
      transparent 78%
    ),
    radial-gradient(
      ellipse 74% 62% at 82% 84%,
      color-mix(in srgb, var(--wao-cyber-violet) 15%, transparent) 0%,
      color-mix(in srgb, var(--wao-cyber-violet) 7%, transparent) 30%,
      color-mix(in srgb, var(--wao-cyber-violet) 2%, transparent) 56%,
      transparent 78%
    ),
    color-mix(in srgb, var(--wao-bg-page) 78%, transparent);
  backdrop-filter: blur(22px) saturate(160%);
  -webkit-backdrop-filter: blur(22px) saturate(160%);
}
.card {
  position: relative;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  max-height: calc(var(--login-viewport-height, 100dvh) - var(--wao-space-3) - 2px);
}
.card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 1px;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    transparent 6%,
    color-mix(in srgb, var(--wao-primary) 28%, var(--wao-bg-card)) 50%,
    transparent 94%
  );
}
.auth-dialog.is-cyber .card::before {
  background: var(--wao-cyber-top-accent);
}
.card.local-only {
  grid-template-rows: auto auto;
}
.auth-welcome {
  display: grid;
  gap: 14px;
  padding: 24px var(--auth-pad-x) 14px;
}
.auth-welcome-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.auth-brand-badge {
  position: relative;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-card);
  background: linear-gradient(
    145deg,
    var(--wao-bg-card),
    color-mix(in srgb, var(--wao-primary-soft) 84%, var(--wao-bg-card))
  );
  box-shadow: var(--wao-shadow-card-hover);
}
.auth-dialog.is-cyber .auth-brand-badge {
  border-color: var(--wao-primary-line);
  background: linear-gradient(
    145deg,
    var(--wao-primary-tint),
    color-mix(in srgb, var(--wao-primary-soft) 72%, var(--wao-bg-card))
  );
  box-shadow: var(--wao-shadow-card-hover);
}
.auth-brand-badge.is-recovery {
  border-color: var(--wao-line);
  background: var(--wao-bg-sub);
}
.auth-logo {
  color: var(--wao-primary);
}
:global(:root[data-theme='dark']) .auth-logo,
.auth-dialog[data-wao-theme='dark'] .auth-logo {
  color: var(--wao-primary-text);
}
.auth-dialog.is-cyber .auth-logo {
  color: var(--wao-text);
}
.auth-logo :deep(.wao-logo-symbol) {
  width: 26px;
  height: 26px;
}
.welcome-copy {
  min-width: 0;
  overflow-wrap: anywhere;
}
.welcome-companions {
  display: flex;
  gap: var(--wao-space-1);
  margin-top: 10px;
}
.welcome-copy h2 {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-title);
  font-weight: 600;
  line-height: 1.28;
  letter-spacing: -0.02em;
}
.welcome-copy p,
.foot {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.55;
}
.welcome-copy p {
  margin-top: 4px;
}
.close {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease,
    transform 0.12s ease;
}
.close:hover:not(:disabled) {
  border-color: var(--wao-line);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.close:active:not(:disabled) {
  transform: scale(0.95);
}
.password-toggle {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}
.password-toggle:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.auth-method-content {
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px var(--auth-pad-x) 14px;
}
.qr {
  width: 100%;
  max-width: 288px;
  aspect-ratio: 1;
  margin: auto;
  overflow: hidden;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-page);
  box-shadow: var(--wao-shadow-card-hover);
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
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.qr-error {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-danger-bg);
  text-align: left;
}
.qr-error-body {
  flex: 1;
  min-width: 0;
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
  margin-top: 8px;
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
  min-height: 44px;
  margin-top: 12px;
  border-radius: var(--wao-radius-nav);
  font-weight: 600;
  box-shadow: var(--wao-ritual-shadow);
}
.email-form {
  display: grid;
  gap: 16px;
}
.email-form :deep(.wao-field) {
  gap: 6px;
}
.email-form :deep(.wao-field > label) {
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text-2);
  line-height: 1.4;
}
.input-shell {
  position: relative;
  display: flex;
  align-items: center;
}
.input-icon {
  position: absolute;
  inset-inline-start: 13px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  line-height: 1;
  pointer-events: none;
  transition: color 0.16s ease;
}
.input-shell:focus-within .input-icon {
  color: var(--wao-primary-text);
}
.password-control.is-saved .input-icon {
  color: var(--wao-primary-text);
}
.email-form .auth-input {
  width: 100%;
  min-width: 0;
  min-height: 44px;
  padding: 10px 14px 10px 38px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-nav);
  background: color-mix(in srgb, var(--wao-bg-sub) 52%, var(--wao-bg-card));
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.5;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    box-shadow 0.16s ease;
}
.email-form .auth-input::placeholder {
  color: var(--wao-text-3);
  opacity: 1;
}
.email-form .auth-input:hover:not(:disabled):not(:focus) {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-card);
}
.email-form .auth-input:focus {
  outline: none;
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-focus-ring);
}
:global(:root[data-theme='dark']) .email-form .auth-input:focus,
.auth-dialog[data-wao-theme='dark'] .email-form .auth-input:focus {
  border-color: var(--wao-primary-text);
}
.auth-dialog.is-cyber .email-form .auth-input:focus {
  border-color: var(--wao-cyber-cyan);
  box-shadow: var(--wao-cyber-focus-shadow);
}
.password-control:has(.password-toggle) .auth-input {
  padding-inline-end: 42px;
}
.password-control.is-saved .auth-input {
  padding-inline-end: 14px;
  border-color: var(--wao-primary-line);
  background: color-mix(in srgb, var(--wao-primary-soft) 34%, var(--wao-bg-card));
}
.password-control.is-saved .auth-input::placeholder {
  color: var(--wao-text-2);
  opacity: 1;
}
.password-toggle {
  position: absolute;
  inset-inline-end: 5px;
  top: 50%;
  transform: translateY(-50%);
}
.password-toggle:focus-visible {
  outline-offset: -2px;
}
.login-options {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-top: -2px;
  font-size: var(--wao-font-help);
}
.login-options-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 18px;
}
.option-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  user-select: none;
  cursor: pointer;
}
.option-check input {
  position: relative;
  appearance: none;
  -webkit-appearance: none;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  margin: 0;
  border: 1.5px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    box-shadow 0.15s ease;
}
.option-check:hover input:not(:disabled):not(:checked) {
  border-color: var(--wao-primary);
}
.option-check input:checked {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
}
.option-check input:checked::after {
  content: '';
  position: absolute;
  left: 4px;
  top: 1px;
  width: 4px;
  height: 8px;
  border-right: 2px solid var(--wao-on-primary);
  border-bottom: 2px solid var(--wao-on-primary);
  transform: rotate(42deg);
}
.option-check input:focus-visible {
  outline: none;
  box-shadow: var(--wao-focus-ring);
}
.switch {
  min-height: 28px;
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
.forget-login {
  margin-inline-start: auto;
  padding: 3px 6px;
  border-radius: var(--wao-radius-control-inner);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}
.forget-login:hover:not(:disabled) {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.auth-actions {
  display: grid;
  gap: 12px;
  padding: 4px var(--auth-pad-x) 24px;
}
.auth-alert {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--wao-radius-nav);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}
.auth-alert--notice {
  border: 1px solid var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}
:global(:root[data-theme='dark']) .auth-alert--notice,
.auth-dialog[data-wao-theme='dark'] .auth-alert--notice,
.auth-dialog.is-cyber .auth-alert--notice {
  border-color: color-mix(in srgb, var(--wao-warning) 28%, transparent);
  background: color-mix(in srgb, var(--wao-warning) 10%, transparent);
}
.auth-alert--danger {
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.auth-alert-icon {
  flex-shrink: 0;
  margin-top: 2px;
  font-size: var(--wao-font-body);
  line-height: 1;
}
.auth-alert-text {
  flex: 1;
  min-width: 0;
  font-weight: 500;
}
.email-submit {
  width: 100%;
  min-height: 44px;
  border-radius: var(--wao-radius-nav);
  font-weight: 600;
  letter-spacing: 0.01em;
  box-shadow: var(--wao-ritual-shadow);
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    transform 0.12s ease,
    box-shadow 0.16s ease;
}
.email-submit:hover:not(:disabled) {
  transform: translateY(-1px);
}
.email-submit:active:not(:disabled) {
  transform: translateY(0);
}
.auth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 2px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}
.auth-divider::before,
.auth-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--wao-divider);
}
.other-methods {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.desktop-methods.is-dual {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.secondary-entry {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 8px 12px;
  border-radius: var(--wao-radius-nav);
  font-size: var(--wao-font-help);
  font-weight: 500;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}
.secondary-entry.wao-button--secondary {
  border-color: var(--wao-line);
  background: color-mix(in srgb, var(--wao-bg-sub) 76%, var(--wao-bg-card));
  color: var(--wao-text-2);
}
.secondary-entry.wao-button--secondary:hover:not(:disabled),
.secondary-entry.wao-button--secondary:focus-visible:not(:disabled) {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.secondary-entry i {
  font-size: var(--wao-font-body);
}
.foot {
  margin-top: 2px;
  text-align: center;
  font-size: var(--wao-font-caption);
}
@media (max-width: 760px) {
  .email-form .auth-input {
    font-size: var(--wao-font-reading);
  }
}
@media (max-height: 760px) {
  .auth-welcome {
    gap: 10px;
    padding-top: 20px;
    padding-bottom: 12px;
  }
  .auth-actions {
    padding-bottom: 20px;
  }
}
@media (max-width: 480px) {
  .auth-dialog {
    --auth-pad-x: 20px;
  }
  .auth-welcome {
    padding-top: 22px;
    padding-bottom: 14px;
  }
  .auth-actions {
    padding-bottom: 20px;
  }
  .desktop-methods.is-dual {
    gap: 8px;
  }
}
@media (max-width: 360px) {
  .desktop-methods.is-dual {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (pointer: coarse) {
  .close,
  .password-toggle {
    width: 44px;
    height: 44px;
  }
  .option-check,
  .switch {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .close,
  .password-toggle,
  .input-icon,
  .email-form .auth-input,
  .option-check input,
  .forget-login,
  .email-submit,
  .secondary-entry {
    transition: none;
  }
  .email-submit:hover:not(:disabled),
  .close:active:not(:disabled) {
    transform: none;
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
