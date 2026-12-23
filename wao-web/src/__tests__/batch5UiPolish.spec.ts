import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import ConfirmActionHost from '@/components/ui/ConfirmActionHost.vue'
import { cancelAllConfirms, confirmDialog, confirmDiscard } from '@/composables/confirmAction'
import { describeError, friendlyErrorMessage, isRuntimeFault } from '@/utils/friendlyError'
import { weatherGlance } from '@/utils/weather'
import { normalizeSettingsTab } from '@/utils/settingsNavigation'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const style = (source: string) => source.slice(source.indexOf('<style'))
const template = (source: string) => source.slice(source.indexOf('<template>'), source.indexOf('<style'))

function productionFiles(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name === '__tests__') continue
      productionFiles(path, out)
    } else if (/\.(vue|ts)$/.test(name) && !/\.(spec|test)\./.test(name)) out.push(path)
  }
  return out
}

describe('A-17 / B-10 统一滑动开关 WaoSwitch', () => {
  it('36×21px role=switch，aria-checked 随值变化，Space 走原生 change、Enter 补齐切换', async () => {
    const wrapper = mount(WaoSwitch, { props: { modelValue: false }, attrs: { 'aria-label': '示例开关' } })
    const input = wrapper.get('input')
    expect(input.attributes('role')).toBe('switch')
    expect(input.attributes('aria-label')).toBe('示例开关')
    expect(input.attributes('aria-checked')).toBe('false')
    await input.setValue(true)
    const updates = wrapper.emitted('update:modelValue') ?? []
    expect(updates[updates.length - 1]).toEqual([true])
    await wrapper.setProps({ modelValue: true })
    expect(input.attributes('aria-checked')).toBe('true')
    await input.trigger('keydown', { key: 'Enter' })
    const afterEnter = wrapper.emitted('update:modelValue') ?? []
    expect(afterEnter[afterEnter.length - 1]).toEqual([false])
    const css = style(read('src/components/ui/WaoSwitch.vue'))
    expect(css).toMatch(/width:\s*36px/)
    expect(css).toMatch(/height:\s*21px/)
  })

  it('父级拒绝更新时回到受控值，禁用时不响应 Enter', async () => {
    const wrapper = mount(WaoSwitch, { props: { modelValue: false } })
    const input = wrapper.get('input')
    await input.setValue(true)
    await flushPromises()
    expect((input.element as HTMLInputElement).checked).toBe(false)
    await wrapper.setProps({ disabled: true })
    const before = wrapper.emitted('update:modelValue')?.length ?? 0
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')?.length ?? 0).toBe(before)
  })

  it.each([
    'src/components/home/HomeWaoTimeSettings.vue',
    'src/components/settings/NotificationSettingsPanel.vue',
    'src/components/settings/DailyReminderSettingsPanel.vue',
    'src/components/calendar/WeatherPanel.vue',
  ])('%s 不再使用原生 checkbox 开关', path => {
    const source = read(path)
    expect(template(source)).not.toMatch(/type="checkbox"/)
    expect(template(source)).toContain('<WaoSwitch')
  })

  it('日程工作制设置沿用统一开关，且保留 Batch 4 的 1h 两行日程块规则', () => {
    const source = read('src/views/CalendarView.vue')
    expect(source).toContain('<WaoSwitch v-model="workScheduleDraft.enabled"')
    expect(source).not.toMatch(/\.work-schedule-toggle input\s*\{/)
    expect(source).toMatch(/--cal-/)
  })

  it('起止时间改用 WaoSelect，通知设置保持零漏字粘性实色底栏且 WaoSwitch 右对齐', () => {
    expect(template(read('src/components/home/HomeWaoTimeSettings.vue'))).toContain('<WaoSelect')
    const notification = style(read('src/components/settings/NotificationSettingsPanel.vue'))
    expect(notification).toMatch(/footer\s*\{[^}]*position:\s*sticky/s)
    expect(notification).toMatch(/footer\s*\{[^}]*background:\s*var\(--wao-bg-card\)/s)
    expect(notification).toContain('.policy-row > span:first-child')
    expect(notification).toContain('.quiet-row > label > span:first-child')
  })
})

describe('A-16 / B-19 友好错误文案与确认迁移', () => {
  it('拦截 TypeError / ReferenceError 等运行时报错，业务提示与网络错误按各自语义保留', () => {
    const typeError = new TypeError("Cannot read properties of undefined (reading 'map')")
    expect(isRuntimeFault(typeError)).toBe(true)
    expect(friendlyErrorMessage(typeError, '导航布局读取失败，请重试')).toBe('导航布局读取失败，请重试')
    expect(describeError(typeError, '读取失败').detail).toContain("reading 'map'")
    expect(describeError(new ReferenceError('x is not defined'), '读取失败')).toMatchObject({ runtime: true, message: '读取失败' })
    expect(friendlyErrorMessage(new Error('Codex 额度接口异常（HTTP 502）'), '读取失败')).toBe('Codex 额度接口异常（HTTP 502）')
    expect(describeError(new TypeError('Failed to fetch'), '读取失败')).toMatchObject({ runtime: false, message: '网络连接异常，请检查网络后重试' })
    expect(friendlyErrorMessage('', '兜底提示')).toBe('兜底提示')
  })

  it('wao-web/src 生产代码不再调用 window.confirm / 裸 confirm()', () => {
    const offenders: string[] = []
    for (const file of productionFiles(resolve(process.cwd(), 'src'))) {
      const source = readFileSync(file, 'utf8')
      if (/window\.confirm\s*\(|(^|[^\w.$])confirm\s*\(/m.test(source)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('NavigationView 提示条补齐危险色底与描边，并提供折叠技术详情与重试', () => {
    const source = read('src/views/NavigationView.vue')
    expect(style(source)).toMatch(/\.status\s*\{[^}]*--wao-danger-bg[^}]*--wao-danger-line|\.status\s*\{[^}]*--wao-danger-line[^}]*--wao-danger-bg/s)
    expect(template(source)).toContain('技术详情')
    expect(read('src/stores/nav.ts')).toContain('describeError(error, ')
  })
})

describe('confirmDialog 承诺式确认', () => {
  afterEach(() => cancelAllConfirms())

  it('确认返回 true，取消 / 关闭返回 false，多个请求按顺序排队', async () => {
    setActivePinia(createPinia())
    const wrapper = mount(ConfirmActionHost, { attachTo: document.body })
    const first = confirmDialog({ title: '删除记录', description: '删除这条记录？', confirmLabel: '确认删除' })
    const second = confirmDiscard('有未保存的修改，确认离开吗？')
    await flushPromises()
    expect(document.body.textContent).toContain('删除这条记录？')
    expect(document.body.textContent).not.toContain('有未保存的修改')
    const buttons = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>('.settings-dialog-shell footer button, .confirmation-actions button'))
    buttons().find(button => button.textContent?.includes('确认删除'))!.click()
    await flushPromises()
    await expect(first).resolves.toBe(true)
    expect(document.body.textContent).toContain('有未保存的修改')
    buttons().find(button => button.textContent?.trim() === '取消')!.click()
    await flushPromises()
    await expect(second).resolves.toBe(false)
    wrapper.unmount()
  })

  it('切换账号时丢弃待确认请求，不把旧账号授权带到新账号', async () => {
    const pending = confirmDialog({ description: '删除这条记录？' })
    cancelAllConfirms()
    await expect(pending).resolves.toBe(false)
  })
})

describe('首页、浮层与弹窗外壳收口', () => {
  it('HomeOverviewCard：危险色令牌、标题栏刷新、AGY 大小写与手机胶囊出血横滑渐隐', () => {
    const source = read('src/components/home/HomeOverviewCard.vue')
    expect(source).not.toContain('--wao-warning-text')
    expect(source).toContain('--wao-danger-strong')
    expect(source).not.toMatch(/Agy 额度|刷新 Agy|关闭 Agy/)
    expect(template(source)).toContain('AGY 额度')
    expect(style(source)).toMatch(/@media \(max-width: 760px\)\s*\{\s*\.overview-card\s*\{[^}]*overflow-x:\s*auto[^}]*margin-inline:\s*calc\(var\(--wao-space-2\) \* -1\)/s)
    expect(style(source)).toContain('.overview-card.fade-right')
  })

  it('HomeView：仅预览中显示「退出预览」，时段内暂回日间才显示「恢复自动」', () => {
    const source = read('src/views/HomeView.vue')
    expect(source).toMatch(/manualPreview\.value === 'on'\) return '退出预览'/)
    expect(source).toMatch(/manualPreview\.value === 'off' && waoTime\.scheduledActive\.value\) return '恢复自动'/)
  })

  it('WeatherPanel / HomeTianrenGlance / MenuGroupPicker 迁入公共外壳与语义令牌', () => {
    const weather = read('src/components/calendar/WeatherPanel.vue')
    expect(weather).toContain('SettingsDialogShell')
    expect(weather).not.toMatch(/ant-design-vue|<fieldset|<legend/)
    expect(weatherGlance(61).icon).toBe('ri-rainy-line')
    expect(template(weather)).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u)
    const tianren = read('src/components/home/HomeTianrenGlance.vue')
    expect(tianren).toContain('WaoPopover')
    expect(tianren).not.toContain('ant-design-vue')
    expect(template(tianren)).not.toMatch(/<footer>/)
    const picker = read('src/components/nav/MenuGroupPicker.vue')
    expect(picker).toContain('SettingsDialogShell')
    expect(style(picker)).not.toMatch(/rgba?\(|#[0-9a-fA-F]{3,8}\b|11\.5px|font-size:\s*20px/)
  })

  it('CommandPalette 已无调用并删除；GlobalSearch 手机占位符缩短', () => {
    expect(() => read('src/components/command/CommandPalette.vue')).toThrow()
    const search = read('src/components/overlays/GlobalSearch.vue')
    expect(search).toContain('搜索功能与内容…')
    expect(style(search)).toMatch(/@media \(max-width: 650px\)/)
  })
})

describe('手机底栏、设置、登录与仪表盘', () => {
  it('AppLayout 启用 .mobile-unread 数字徽标，保留聊天正文隐藏底栏与零漏字规则', () => {
    const source = read('src/layouts/AppLayout.vue')
    expect(template(source)).toContain('class="mobile-unread')
    expect(template(source)).not.toMatch(/' · ' \+/)
    expect(style(source)).toContain(".shell:has(.tab-visible .im:not(.im-list)) .mobile-main-nav { display: none; }")
    expect(style(source)).not.toMatch(/\.data-status\s*\{/)
  })

  it('MobileShellMenu：44px 关闭、遮罩令牌与 Remix 折叠箭头', () => {
    const source = read('src/components/nav/MobileShellMenu.vue')
    expect(style(source)).toMatch(/\.mobile-menu-heading button\s*\{[^}]*width:\s*44px;\s*height:\s*44px/s)
    expect(style(source)).toContain('var(--wao-mask-bg)')
    expect(template(source)).toContain('ri-arrow-down-s-line')
    expect(source).not.toContain('⌄')
  })

  it('SettingsView：直达 ?tab=general 映射到通用并等待布局稳定，手机退出登录为通栏 WaoButton', () => {
    expect(normalizeSettingsTab('general')).toBe('common')
    const source = read('src/views/SettingsView.vue')
    expect(source).toMatch(/await nextTick\(\)\s*\n\s*await nextFrames\(2\)/)
    expect(source).toMatch(/if \(!userScrolled && container\.scrollTop <= 0\) return/)
    expect(template(source)).toMatch(/<WaoButton[^>]*class="mobile-logout"/)
    expect(style(source)).toMatch(/\.settings \.mobile-logout\s*\{[^}]*width:\s*100%/s)
  })

  it('AuthDialog：邮箱按钮使用 WaoButton，居中提示，英文二维码报错精炼中文并用危险色语义提示条包裹', () => {
    const source = read('src/components/login/AuthDialog.vue')
    expect(template(source)).toMatch(/<WaoButton[^>]*@click="switchMethod\('email'\)"/s)
    expect(template(source)).toContain('技术详情')
    expect(source).toContain('飞书二维码暂不可用，请重试或改用授权登录。')
    expect(style(source)).toMatch(/\.qr-error\s*\{[^}]*--wao-danger-bg/s)
    expect(style(source)).toMatch(/\.auth-method-content > \.switch[\s\S]*margin-inline:\s*auto/)
  })

  it('DashboardView 不再有 10/11px，CodexMembershipPanel 格式化同步时间', () => {
    expect(style(read('src/views/DashboardView.vue'))).not.toMatch(/font-size:\s*1[01]px/)
    const panel = read('src/components/dashboard/CodexMembershipPanel.vue')
    expect(panel).toContain('relativeTime')
    expect(panel).toContain('absoluteTime')
    expect(template(panel)).not.toContain('{{ entry.account.lastSyncedAt }}')
  })

  it('LoginView 底部与页脚不低于 12px，不再用 text-faint 承载页脚，呼吸页不使用 11px', () => {
    const css = style(read('src/views/LoginView.vue'))
    expect(css).not.toMatch(/font-size:\s*(9|10|11)px/)
    expect(css).not.toMatch(/\.entry-footer[^{]*\{[^}]*text-faint/s)
    expect(css).toMatch(/\.entry-footer\.site-footer[\s\S]*color:\s*var\(--muted, var\(--wao-text-3\)\)/)
    expect(read('src/components/home/restfulBreathing.css')).not.toMatch(/font-size:\s*(9|10|11)px/)
  })
})
