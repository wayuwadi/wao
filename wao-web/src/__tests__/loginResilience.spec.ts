import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import AuthDialog from '@/components/login/AuthDialog.vue'
import { useSessionStore } from '@/stores/session'
import * as auth from '@/api/auth'
import { mountFeishuQr } from '@/utils/feishuQr'
import { preferredLoginMethod, rememberLoginMethod } from '@/utils/loginPreference'
import { isSessionPaused, resumeSessionRequests } from '@/utils/sessionRecovery'
import { reauthenticateWithFeishu } from '@/utils/reauthPopup'

vi.mock('@/api/auth', () => ({
  getSession: vi.fn(),
  loginWithEmail: vi.fn(),
  logoutSession: vi.fn(),
  registerWithEmail: vi.fn(),
  claimMember: vi.fn(),
}))
vi.mock('@/api/board', () => ({ fetchMembers: vi.fn(), fetchOrg: vi.fn() }))
vi.mock('@/api/desktopCache', () => ({ setDesktopCacheMember: vi.fn() }))
vi.mock('@/utils/feishuQr', () => ({ mountFeishuQr: vi.fn().mockResolvedValue(() => {}) }))
vi.mock('@/utils/reauthPopup', () => ({
  reauthenticateWithFeishu: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/utils/feishuInApp', () => ({ isInFeishu: () => false, feishuInAppLogin: vi.fn() }))
const account = { accountId: 'a1', member: { id: 'u1', name: '原用户' } } as auth.AuthSession
let wrapper: ReturnType<typeof mount> | undefined
beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  sessionStorage.clear()
  resumeSessionRequests()
  vi.clearAllMocks()
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resumeSessionRequests()
})
async function setup(recovery = false) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/notes', component: { template: '<textarea>未保存的草稿</textarea>' } }],
  })
  await router.push('/notes?draft=1')
  wrapper = mount(AuthDialog, {
    attachTo: document.body,
    props: { target: '/notes', beforeNavigate: () => {}, recovery },
    global: { plugins: [router] },
  })
  await (wrapper.vm as unknown as { open: () => Promise<void> }).open()
  return router
}
it('首次登录欢迎四位既有伙伴，同一会话重开不重复；恢复登录只用一位', async () => {
  await setup()
  expect(wrapper!.findAll('.welcome-companions img')).toHaveLength(4)
  wrapper!.get('dialog').element.close()
  await (wrapper!.vm as unknown as { open: () => Promise<void> }).open()
  expect(wrapper!.find('.welcome-companions').exists()).toBe(false)
  wrapper!.unmount()
  await setup(true)
  expect(wrapper!.find('.welcome-companions').exists()).toBe(false)
  expect(wrapper!.findAll('.auth-welcome img')).toHaveLength(1)
  expect(wrapper!.text()).toContain('当前页面和草稿已保留')
})
it('移动浏览器先提供授权，扫码入口可切换', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone Safari')
  await setup()
  expect(mountFeishuQr).not.toHaveBeenCalled()
  expect(wrapper!.get('.authorization-cta').text()).toContain('使用飞书授权登录')
  await wrapper!
    .findAll('button')
    .find((b) => b.text() === '改用二维码扫码')!
    .trigger('click')
  await flushPromises()
  expect(mountFeishuQr).toHaveBeenCalledOnce()
})
it('仅记住成功方式，密码显示开关不持久化凭据', async () => {
  rememberLoginMethod('email')
  await setup()
  expect(mountFeishuQr).not.toHaveBeenCalled()
  await wrapper!.get('input[type=email]').setValue('demo@example.invalid')
  await wrapper!.get('input[type=password]').setValue('sample-password')
  await wrapper!.get('button[aria-label="显示密码"]').trigger('click')
  expect(wrapper!.get('input[autocomplete=current-password]').attributes('type')).toBe('text')
  vi.mocked(auth.loginWithEmail).mockRejectedValueOnce(new Error('密码错误'))
  await wrapper!.get('form').trigger('submit')
  await flushPromises()
  expect(preferredLoginMethod()).toBe('email')
  expect(JSON.stringify(localStorage)).not.toContain('sample-password')
  expect(JSON.stringify(localStorage)).not.toContain('demo@example.invalid')
})
it('二维码过期清理旧二维码并给出刷新入口', async () => {
  const cleanup = vi.fn()
  vi.mocked(mountFeishuQr).mockResolvedValueOnce(cleanup)
  await setup()
  const calls = vi.mocked(mountFeishuQr).mock.calls
  const expired = calls[calls.length - 1]![3]!
  expired()
  await flushPromises()
  expect(cleanup).toHaveBeenCalledOnce()
  expect(wrapper!.text()).toContain('二维码已过期')
  await wrapper!.get('.qr-retry').trigger('click')
  await flushPromises()
  expect(mountFeishuQr).toHaveBeenCalledTimes(2)
})
it('恢复只接受同账号；错误身份保留页面身份和请求暂停', async () => {
  const session = useSessionStore()
  session.accept(account)
  session.requireRecovery()
  vi.mocked(auth.getSession).mockResolvedValueOnce({ ...account, accountId: 'other' })
  await expect(session.recover()).rejects.toThrow('原账号')
  expect(session.account).toEqual(account)
  expect(session.userId).toBe('u1')
  expect(session.recoveryRequired).toBe(true)
  expect(isSessionPaused()).toBe(true)
  vi.mocked(auth.getSession).mockResolvedValueOnce(account)
  await session.recover()
  expect(session.recoveryRequired).toBe(false)
  expect(isSessionPaused()).toBe(false)
})
it('邮箱原地恢复保持地址和页面，失败不切换身份', async () => {
  const session = useSessionStore()
  session.accept(account)
  session.requireRecovery()
  rememberLoginMethod('email')
  const router = await setup(true)
  vi.mocked(auth.loginWithEmail)
    .mockResolvedValueOnce({ ...account, accountId: 'other' })
    .mockResolvedValueOnce(account)
  await wrapper!.get('input[type=email]').setValue('demo@example.invalid')
  await wrapper!.get('input[type=password]').setValue('sample-password')
  await wrapper!.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper!.text()).toContain('原账号')
  expect(session.recoveryRequired).toBe(true)
  await wrapper!.get('form').trigger('submit')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe('/notes?draft=1')
  expect(session.recoveryRequired).toBe(false)
})
it('飞书恢复使用独立窗口并读取真实会话，不跳转原地址', async () => {
  const session = useSessionStore()
  session.accept(account)
  session.requireRecovery()
  const router = await setup(true)
  vi.mocked(auth.getSession).mockResolvedValueOnce(account)
  await wrapper!.get('.authorization-cta').trigger('click')
  await flushPromises()
  expect(reauthenticateWithFeishu).toHaveBeenCalledOnce()
  expect(auth.getSession).toHaveBeenCalledOnce()
  expect(router.currentRoute.value.fullPath).toBe('/notes?draft=1')
  expect(preferredLoginMethod()).toBe('feishu')
})

it('Mac 选择自动登录会启用钥匙串，账号和密码不落入网页存储', async () => {
  const open = vi.fn().mockResolvedValue(account)
  vi.stubGlobal('waoDesktop', { open, savedLogin: { hint: async () => null, notice: '' } })
  await setup()
  expect(document.activeElement).toBe(wrapper!.get('input[type=email]').element)
  await wrapper!.get('input[type=email]').setValue('demo@example.invalid')
  await wrapper!.get('input[type=password]').setValue('sample-password')
  const boxes = wrapper!.findAll<HTMLInputElement>('input[type=checkbox]')
  expect(boxes[0]!.element.checked).toBe(false)
  await boxes[1]!.setValue(true)
  expect(boxes[0]!.element.checked).toBe(true)
  expect(wrapper!.text()).not.toContain('密码保存在本机系统凭据库中。')
  wrapper!.get<HTMLButtonElement>('.email-submit').element.click()
  await flushPromises()
  expect(open).toHaveBeenCalledWith({ email: 'demo@example.invalid', password: 'sample-password', remember: true, auto: true })
  expect(useSessionStore().authed).toBe(true)
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('sample-password')
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('demo@example.invalid')
})
it('Mac 开发版只提供会话续用，不要求记住账号密码', async () => {
  const open = vi.fn().mockResolvedValue(account)
  vi.stubGlobal('waoDesktop', { open, savedLogin: { sessionOnly: true, hint: async () => null, notice: '' } })
  await setup()
  expect(wrapper!.text()).not.toContain('记住密码')
  await wrapper!.get('input[type=email]').setValue('demo@example.invalid')
  await wrapper!.get('input[type=password]').setValue('sample-password')
  await wrapper!.get('input[type=checkbox]').setValue(true)
  await wrapper!.get('form').trigger('submit')
  await flushPromises()
  expect(open).toHaveBeenCalledWith({ email: 'demo@example.invalid', password: 'sample-password', remember: false, auto: true })
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('sample-password')
})

it('Mac 旧凭据不可用时保留账号和偏好，明确要求输入且不再次提交已存凭据', async () => {
  const open = vi.fn().mockResolvedValue(account)
  const email = 'demo@example.invalid'
  vi.stubGlobal('waoDesktop', { open, savedLogin: {
    hint: async () => ({ email, auto: true }), passwordRequired: true, notice: '请输入一次 WAO 账号密码',
  } })
  await setup()
  const input = wrapper!.get<HTMLInputElement>('input[type=password]')
  expect(document.activeElement).toBe(input.element)
  expect(input.element.required).toBe(true)
  expect(input.element.placeholder).toBe('输入账号密码')
  expect(wrapper!.text()).toContain('请输入一次')
  expect(wrapper!.get<HTMLInputElement>('input[type=email]').element.value).toBe(email)
  wrapper!.get<HTMLButtonElement>('.email-submit').element.click()
  expect(open).not.toHaveBeenCalled()
  await input.setValue('temporary-sample')
  await wrapper!.get('form').trigger('submit')
  await flushPromises()
  expect(open).toHaveBeenCalledExactlyOnceWith({ email, password: 'temporary-sample', remember: true, auto: true })
})

it('Mac 复用已存账号不回填密码，切换邮箱立即停止复用，支持清除', async () => {
  const open = vi.fn().mockRejectedValue('登录失败')
  const forget = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('waoDesktop', { open, savedLogin: { hint: async () => ({ email: 'demo@example.invalid', auto: false }), forget, notice: '' } })
  await setup()
  const input = wrapper!.get<HTMLInputElement>('input[type=password]')
  expect(input.element.value).toBe('')
  expect(input.element.required).toBe(false)
  expect(wrapper!.find('.password-toggle').exists()).toBe(false)
  await wrapper!.get('form').trigger('submit')
  await flushPromises()
  expect(open).toHaveBeenCalledWith({ email: 'demo@example.invalid', saved: true, remember: true, auto: false })
  expect(wrapper!.text()).toContain('登录失败')
  await wrapper!.get('input[type=email]').setValue('other@example.invalid')
  expect(input.element.required).toBe(true)
  expect(wrapper!.get('.password-toggle').attributes('disabled')).toBeUndefined()
  expect(wrapper!.findAll<HTMLInputElement>('input[type=checkbox]').every(box => !box.element.checked)).toBe(true)
  await wrapper!.get('.login-options button').trigger('click')
  await flushPromises()
  expect(forget).toHaveBeenCalledOnce()
  expect(wrapper!.find('.login-options button').exists()).toBe(false)
})

it('桌面端已存密码与取消本机解锁展示柔和语义提示条、左对齐选项组及对称双次级入口', async () => {
  const open = vi.fn().mockResolvedValue(account)
  const forget = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('waoDesktop', {
    open,
    last: 'u1',
    savedLogin: {
      hint: async () => ({ email: 'demo@example.invalid', auto: true }),
      forget,
      notice: '已取消本机解锁',
    },
  })
  await setup()
  expect(wrapper!.find('.auth-brand-badge').exists()).toBe(true)
  expect(wrapper!.find('.password-control.is-saved').exists()).toBe(true)
  expect(wrapper!.find('.saved-status-pill').exists()).toBe(false)
  expect(wrapper!.find('.email-submit i').exists()).toBe(false)
  expect(wrapper!.find('.login-options-group').findAll('input[type=checkbox]')).toHaveLength(2)
  expect(wrapper!.find('.forget-login').text()).toBe('清除已存密码')
  const alert = wrapper!.get('[role=alert]')
  expect(alert.classes()).toContain('auth-alert')
  expect(alert.classes()).toContain('auth-alert--notice')
  expect(alert.text()).toContain('已取消本机解锁')
  expect(wrapper!.find('.auth-divider').text()).toContain('或使用本地方式')
  const secondary = wrapper!.findAll('.desktop-methods.is-dual .secondary-entry')
  expect(secondary).toHaveLength(2)
  expect(secondary[0]!.text()).toContain('离线解锁')
  expect(secondary[1]!.text()).toContain('独立本地空间')
  await secondary[0]!.trigger('click')
  await flushPromises()
  expect(open).toHaveBeenCalledWith({ profile: 'u1' })
})

it('Web 端飞书模式仅保留头部单行左对齐副标题，不重复渲染居中副标题', async () => {
  await setup()
  expect(wrapper!.find('.auth-method-content .subtitle').exists()).toBe(false)
  expect(wrapper!.get('.welcome-copy p').text()).toBe('使用飞书扫码，进入你的工作空间。')
})

it('夜幕赛博模式下弹窗继承赛博语义变量且不被 data-wao-theme=dark 覆盖', async () => {
  document.documentElement.dataset.theme = 'dark'
  document.documentElement.dataset.waoTime = 'cyber'
  try {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/notes', component: { template: '<div />' } }],
    })
    await router.push('/notes')
    wrapper = mount(AuthDialog, {
      attachTo: document.body,
      props: { target: '/notes', beforeNavigate: () => {}, theme: 'dark' },
      global: { plugins: [router] },
    })
    await (wrapper.vm as unknown as { open: () => Promise<void> }).open()
    const dialog = wrapper.get('dialog')
    expect(dialog.classes()).toContain('is-cyber')
    expect(dialog.attributes('data-wao-theme')).toBeUndefined()
  } finally {
    delete document.documentElement.dataset.waoTime
    delete document.documentElement.dataset.theme
  }
})
