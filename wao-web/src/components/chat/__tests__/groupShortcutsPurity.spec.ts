import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as im from '@/api/conversations'
import GroupProfile from '@/components/chat/GroupProfile.vue'
import GroupMembers from '@/components/chat/GroupMembers.vue'
import SelfChatEmptyGuide from '@/components/chat/SelfChatEmptyGuide.vue'
import ShortcutsHelp from '@/components/overlays/ShortcutsHelp.vue'
import { useUiStore } from '@/stores/ui'
import { useConversations } from '@/stores/conversations'

function makeRoom(overrides: Partial<im.Room> = {}): im.Room {
  return {
    id: 'grp-e75',
    title: '产品设计群',
    description: '日常评审与同步',
    direct: false,
    isSelfChat: false,
    ownerId: 'u-owner',
    lastSeq: 12,
    updatedAt: '2026-12-31T12:00:00Z',
    joinedSeq: 1,
    readSeq: 12,
    pinned: false,
    muted: false,
    preview: null,
    unread: 0,
    manualUnread: false,
    completed: false,
    avatarText: '设',
    avatarColor: '#4358d6',
    avatarOutline: false,
    ...overrides,
  }
}

const wrappers: VueWrapper[] = []

describe('E75 群聊资料/成员、独处空态引导与快捷键弹窗纯净减噪', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    delete window.waoDesktop
    setActivePinia(createPinia())
  })

  afterEach(() => {
    while (wrappers.length) wrappers.pop()!.unmount()
    delete window.waoDesktop
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('SelfChatEmptyGuide 移除冗余副标题，收敛为克制 1 句提示 + 中性芯片并保留分身入口', async () => {
    const wrapper = mount(SelfChatEmptyGuide, {
      props: { name: '林晨', twinCount: 1 },
    })
    wrappers.push(wrapper)

    expect(wrapper.text()).not.toContain('仅自己可见的私密对话流')
    expect(wrapper.text()).toContain('起草消息、随手记灵感、暂存链接与文件，或随时 @ 我的分身')
    expect(wrapper.findAll('.self-guide-chip')).toHaveLength(4)
    expect(wrapper.text()).toContain('已接入 1 个数字分身 · 管理')

    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('open-bots')).toHaveLength(1)
  })

  it('GroupProfile 单主按钮收敛、移除头像弹窗冗长说明并保留保存群信息功能', async () => {
    const saveSpy = vi.spyOn(im, 'saveProfile').mockResolvedValue(undefined)
    const room = makeRoom()
    const wrapper = mount(GroupProfile, {
      attachTo: document.body,
      props: { room, canManage: true },
    })
    wrappers.push(wrapper)

    const primaryBtns = wrapper.findAll('.wao-button--primary')
    expect(primaryBtns).toHaveLength(1)
    expect(primaryBtns[0]!.text()).toBe('保存群信息')

    // 修改群名称并提交
    const nameInput = wrapper.find('input.im-field')
    await nameInput.setValue('产品设计核心群')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(saveSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('saved')).toHaveLength(1)

    // 打开头像弹窗，确认移除冗余 hint
    await wrapper.find('button.im-profile-link').trigger('click')
    await flushPromises()
    expect(document.body.textContent).not.toContain('文字头像将按统一规则取首字或英文首字母显示')
    expect(document.body.textContent).toContain('修改群头像')
  })

  it('GroupMembers 管理员弹窗去副标题与多蓝按钮堆砌，且保留角色切换与移除成员流程', async () => {
    const adminSpy = vi.spyOn(im, 'setGroupAdmin').mockResolvedValue(undefined)
    const removeSpy = vi.spyOn(im, 'removeMembers').mockResolvedValue(undefined)
    const store = useConversations()
    vi.spyOn(store, 'refresh').mockResolvedValue(undefined)

    const people: im.Participant[] = [
      { roomId: 'grp-e75', memberId: 'u-owner', name: '张群主', joinedSeq: 1, readSeq: 10 },
      { roomId: 'grp-e75', memberId: 'u-admin', name: '李管理', groupAdmin: true, joinedSeq: 1, readSeq: 10 },
      { roomId: 'grp-e75', memberId: 'u-member', name: '王成员', groupAdmin: false, joinedSeq: 1, readSeq: 10 },
    ]
    const wrapper = mount(GroupMembers, {
      attachTo: document.body,
      props: {
        room: makeRoom(),
        people,
        contacts: [{ id: 'u-new', name: '赵新人', initial: '赵', color: '#4358d6', role: '' }],
        owner: true,
        canManage: true,
      },
    })
    wrappers.push(wrapper)

    // 打开设置群管理员弹窗
    const openAdminBtn = wrapper.findAll('button').find((b) => b.text().includes('设置群管理员'))!
    await openAdminBtn.trigger('click')
    await flushPromises()

    expect(document.body.textContent).not.toContain('管理员可管理机器人、群资料和普通成员。')
    const adminList = document.body.querySelector('.group-admin-list')!
    expect(adminList.querySelectorAll('.wao-button--primary')).toHaveLength(0)

    // 点击「设为管理员」调用 setGroupAdmin
    const promoteBtn = Array.from(adminList.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('设为管理员'),
    )!
    promoteBtn.click()
    await flushPromises()
    expect(adminSpy).toHaveBeenCalledWith('grp-e75', 'u-member', true)

    // 关闭后打开移除成员弹窗并确认低噪危险次按钮
    document.body.querySelector<HTMLButtonElement>('.dialog-close')!.click()
    await flushPromises()
    await wrapper.find('button[aria-label="移除群成员"]').trigger('click')
    await flushPromises()
    const checkbox = document.body.querySelector<HTMLInputElement>('.group-pick-check')!
    checkbox.click()
    await flushPromises()
    const confirmRemove = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认移除'),
    )!
    expect(confirmRemove.classList.contains('wao-button--danger')).toBe(true)
    confirmRemove.click()
    await flushPromises()
    expect(removeSpy).toHaveBeenCalledTimes(1)
  })

  it('ShortcutsHelp 移除冗余副标题、支持分类筛选与 Esc 快捷关闭并在卸载时清理监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const ui = useUiStore()
    ui.toggleHelp()
    expect(ui.helpOpen).toBe(true)

    const wrapper = mount(ShortcutsHelp, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(document.body.textContent).not.toContain(
      '按模块速查全站快捷键，自动回显当前已自定义的桌面组合键',
    )

    // 分类筛选切换
    const chatChip = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="shortcuts-category-filter"] [data-category-id="chat-branch"]',
    )!
    chatChip.click()
    await flushPromises()
    expect(chatChip.getAttribute('aria-pressed')).toBe('true')
    expect(document.body.querySelectorAll('[data-testid="shortcut-group"]')).toHaveLength(1)

    // Esc 快捷关闭
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(ui.helpOpen).toBe(false)

    // 卸载后清理 keydown 监听
    wrapper.unmount()
    wrappers.pop()
    expect(removeSpy.mock.calls.filter(([e]) => e === 'keydown').length).toBe(
      addSpy.mock.calls.filter(([e]) => e === 'keydown').length,
    )
  })

  it('源码门禁：4 个组件 0 backdrop-filter、0 will-change、0 无限循环动画，且监听在 onBeforeUnmount 清理', () => {
    const targets = [
      { rel: '../GroupProfile.vue', forbidGradient: true },
      { rel: '../GroupMembers.vue', forbidGradient: true },
      { rel: '../SelfChatEmptyGuide.vue', forbidGradient: true },
      { rel: '../../overlays/ShortcutsHelp.vue', forbidGradient: false },
    ]

    for (const { rel, forbidGradient } of targets) {
      const src = readFileSync(resolve(__dirname, rel), 'utf8')
      expect(src, `${rel} 不得使用 backdrop-filter`).not.toMatch(/backdrop-filter\s*:/i)
      expect(src, `${rel} 不得使用 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${rel} 不得使用无限循环动画`).not.toMatch(/animation\s*:[^;]*infinite/i)
      if (forbidGradient) {
        expect(src, `${rel} 不得使用彩色渐变块`).not.toMatch(/linear-gradient\s*\(/i)
      }
    }

    const shortcutsSrc = readFileSync(
      resolve(__dirname, '../../overlays/ShortcutsHelp.vue'),
      'utf8',
    )
    expect(shortcutsSrc).toContain("window.addEventListener('keydown', onKeydown)")
    expect(shortcutsSrc).toContain("window.removeEventListener('keydown', onKeydown)")
    expect(shortcutsSrc).toContain('onBeforeUnmount')
  })
})
