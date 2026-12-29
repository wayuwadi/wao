import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import GroupMembers from '@/components/chat/GroupMembers.vue'
import GroupProfile from '@/components/chat/GroupProfile.vue'
import ChatHistoryPanel from '@/components/chat/ChatHistoryPanel.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import * as api from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'

const rootDir = resolve(import.meta.dirname, '..')
const communicationCss = readFileSync(resolve(rootDir, 'styles/communication.css'), 'utf8')
const chatImageViewerSource = readFileSync(resolve(rootDir, 'components/chat/ChatImageViewer.vue'), 'utf8')
const chatHistoryPanelSource = readFileSync(resolve(rootDir, 'components/chat/ChatHistoryPanel.vue'), 'utf8')
const groupBotsSource = readFileSync(resolve(rootDir, 'components/chat/GroupBots.vue'), 'utf8')
const groupProfileSource = readFileSync(resolve(rootDir, 'components/chat/GroupProfile.vue'), 'utf8')
const orcaHandoffDialogSource = readFileSync(resolve(rootDir, 'components/chat/OrcaHandoffDialog.vue'), 'utf8')
const appLayoutSource = readFileSync(resolve(rootDir, 'layouts/AppLayout.vue'), 'utf8')

const groupRoom: api.Room = {
  id: 'room-group-b3',
  direct: false,
  title: '项目设置成员验收（全链路联调群）',
  description: '联调说明',
  avatarText: '消息通知',
  avatarColor: '#e67e22',
  avatarOutline: false,
  ownerId: 'wg',
  lastSeq: 2,
  updatedAt: '2026-12-23T10:00:00+08:00',
  joinedSeq: 0,
  readSeq: 2,
  pinned: false,
  muted: false,
  preview: null,
  unread: 0,
}

const people: api.Participant[] = [
  { roomId: groupRoom.id, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 2, groupAdmin: true },
  { roomId: groupRoom.id, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 2, groupAdmin: false },
  { roomId: groupRoom.id, memberId: 'xm', name: '林小美（产品体验与全链路设计负责人）', joinedSeq: 0, readSeq: 2, groupAdmin: false },
]

const contacts = [
  { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: 'OWNER' as const },
  { id: 'wd', name: '娃弟', initial: '弟', color: '#2c8a5b', role: 'ADMIN' as const },
  { id: 'xm', name: '林小美（产品体验与全链路设计负责人）', initial: '林', color: '#c05d8e', role: 'MEMBER' as const },
  { id: 'ak', name: 'Alex Kang', initial: 'A', color: '#b9821f', role: 'MEMBER' as const },
]

describe('Batch 3 聊天模块深度修复回归守护', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-b3',
      member: contacts[0]!,
      identities: [],
      createdAt: '2026-01-01T00:00:00Z',
    }
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({
      length: 1,
      item: () => new DOMRect(0, 0, 800, 600),
      0: new DOMRect(0, 0, 800, 600),
      [Symbol.iterator]: function* () {
        yield new DOMRect(0, 0, 800, 600)
      },
    } as unknown as DOMRectList)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('A-02: 群管理员弹窗使用独立 adminSearch、专属图标与自包含 scoped 样式，不干扰外层搜索', async () => {
    wrapper = mount(GroupMembers, {
      props: { room: groupRoom, people, contacts, owner: true, canManage: true },
      attachTo: document.body,
    })

    await wrapper.get('input[aria-label="搜索群成员"]').setValue('林小美')
    await wrapper.findAll('button').find((b) => b.text().trim() === '设置群管理员')!.trigger('click')
    await flushPromises()

    const dialogEl = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialogEl).toBeTruthy()
    expect(dialogEl.getAttribute('aria-label')).toBe('设置群管理员')
    expect(dialogEl.innerHTML).toContain('ri-shield-user-line')
    expect(dialogEl.querySelector('.group-admin-dialog')).toBeTruthy()

    const adminInput = dialogEl.querySelector<HTMLInputElement>('input[aria-label="搜索可设置的成员"]')!
    adminInput.value = '娃弟'
    adminInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(Array.from(dialogEl.querySelectorAll('.group-admin-row')).map((r) => r.textContent)).toEqual([
      expect.stringContaining('娃弟'),
    ])
    // 外层抽屉搜索框值保持不变
    expect((wrapper.get('input[aria-label="搜索群成员"]').element as HTMLInputElement).value).toBe('林小美')

    // 添加群成员弹窗使用专属图标与样式化按钮
    await wrapper.get('button[aria-label="添加群成员"]').trigger('click')
    await flushPromises()
    const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]')
    const addDialog = dialogs[dialogs.length - 1]!
    expect(addDialog.innerHTML).toContain('ri-user-add-line')
    expect(addDialog.querySelectorAll('button.group-nav-btn')).toHaveLength(2)
  })

  it('A-02 & P1-1: 修改群头像弹窗使用单字 avatarMonogram、独立相机底托、分段风格按钮与 10 色单行色板选中勾选归一', async () => {
    wrapper = mount(GroupProfile, {
      props: { room: { ...groupRoom, avatarColor: '#EF9810' }, canManage: true },
      global: { stubs: { Teleport: true } },
    })
    await wrapper.get('button[aria-label="群头像"]').trigger('click')
    await nextTick()

    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.html()).toContain('ri-image-edit-line')
    expect(dialog.get('.group-avatar-monogram').text()).toBe('消')
    expect(dialog.find('.group-avatar-camera').exists()).toBe(true)
    expect(dialog.findAll('.group-style-segment .group-style-btn')).toHaveLength(2)
    // 大小写归一化命中预设色点并展示居中勾选图标
    const activeDot = dialog.get('.group-color-dot[aria-pressed="true"]')
    expect(activeDot.attributes('aria-label')).toBe('选择颜色 #ef9810')
    expect(activeDot.find('.group-color-check.ri-check-line').exists()).toBe(true)
    expect(groupProfileSource).toContain('width: 28px;')
    expect(groupProfileSource).toContain('gap: 8px;')
    expect(groupProfileSource).toContain('0 0 0 2px var(--wao-bg-card), 0 0 0 4px var(--wao-primary)')
    expect(groupBotsSource).toContain('icon="ri-robot-2-line"')
    expect(groupBotsSource).toContain('<style scoped>')
    expect(groupBotsSource).toContain('group-bot-color-check')
    expect(groupBotsSource).toContain('0 0 0 2px var(--wao-bg-card), 0 0 0 4px var(--wao-primary)')
  })

  it('A-03: ChatImageViewer 移动端断点放宽至 600px 且防溢出', () => {
    expect(chatImageViewerSource).toContain('@media (max-width: 600px)')
    expect(chatImageViewerSource).not.toContain('@media (max-width: 420px)')
    expect(chatImageViewerSource).toContain('max-width: 100%;')
    expect(chatImageViewerSource).toContain('overflow-x: auto;')
    expect(chatImageViewerSource).toContain('.tools :deep(.material)')
  })

  it('A-06 & A-18: 转发确认弹窗使用真实换行并截断超长正文；右键菜单开启时标记 im-context-menu-open 并去除重复曲别针入口', async () => {
    const longText = '这是一段用于测试转发确认弹窗摘要截断逻辑的超长消息文本，'.repeat(12)
    const msg: api.Message = {
      seq: 1,
      senderId: 'wg',
      author: '娃哥',
      body: longText,
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-23T10:00:00+08:00',
      revision: 0,
      recalled: false,
    }
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [msg], reactions: [], attachments: [] })
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(99)
    const targetRoom: api.Room = { ...groupRoom, id: 'room-target', title: '目标群' }
    const convStore = useConversations()
    convStore.state.rooms = [groupRoom, targetRoom]
    convStore.state.people = people

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')
    await router.isReady()

    wrapper = mount(RoomThread, {
      props: { room: groupRoom, people, title: groupRoom.title, contacts: [], visible: true },
      global: { plugins: [router] },
      attachTo: document.body,
    })
    await flushPromises()

    // A-18: 不再存在冗余曲别针按钮，保留单一「添加附件」入口
    expect(wrapper.find('.im-compose-tools button[aria-label="添加文件"]').exists()).toBe(false)
    expect(wrapper.find('.im-compose-tools button[aria-label="添加附件"]').exists()).toBe(true)

    // A-18: 右键消息后添加 im-context-menu-open 类以隐藏悬浮工具条，Esc 后恢复
    await wrapper.get('[data-seq="1"]').trigger('contextmenu')
    await flushPromises()
    expect(wrapper.get('.im-thread').classes()).toContain('im-context-menu-open')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.get('.im-thread').classes()).not.toContain('im-context-menu-open')

    // A-06: 转发确认框不含字面量 \\n，使用真实换行并截断超长正文，但实际发送完整正文（通过悬停单键 F 触发）
    await wrapper.get('[data-seq="1"]').trigger('pointerenter')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f' }))
    await flushPromises()
    await wrapper.get('.im-drawer .im-result').trigger('click')
    await flushPromises()
    const dialogText = document.querySelector('[role="dialog"]')?.textContent ?? ''
    expect(dialogText).not.toContain('\\n')
    expect(dialogText).toContain('…')

    const confirmBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === '转发',
    )
    confirmBtn!.click()
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledWith('room-target', expect.objectContaining({ body: longText }))
  })

  it('A-11: ChatHistoryPanel 清洗 AI/Markdown 摘要并保留发送人 select 右侧 28px 留白', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({
      messages: [
        {
          seq: 1,
          senderId: 'bot:wao-ai',
          author: 'WAO AI',
          body: '### 标题\n\n使用 **加粗** 与 `--wao-font-caption` 令牌',
          richBody: null,
          replySeq: null,
          quote: '**引用加粗** 内容',
          quoteAuthor: '娃哥',
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-23T10:30:00+08:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [],
      attachments: [],
    })
    wrapper = mount(ChatHistoryPanel, {
      props: { room: groupRoom, people, rows: [], member: 'wg' },
    })
    await flushPromises()

    const snippet = wrapper.get('.history-hit .snippet').text()
    expect(snippet).not.toContain('###')
    expect(snippet).not.toContain('**')
    expect(snippet).not.toContain('`')
    expect(snippet).toContain('标题')
    expect(snippet).toContain('加粗')
    expect(wrapper.get('.history-hit .quote').text()).not.toContain('**')
    expect(chatHistoryPanelSource).toMatch(/\.filters select\s*\{[^}]*padding-right:\s*28px;/s)
  })

  it('A-10 / A-12 / A-13 / A-14 / A-20 / A-21 / A-24: 样式规范与响应式约束到位', () => {
    // A-10
    expect(communicationCss).not.toContain('--wao-font-meta')
    expect(communicationCss).toMatch(/\.im \.im-ai-btn\s*\{[^}]*min-height:\s*28px;[^}]*white-space:\s*nowrap;/s)
    // A-12 & P1-2
    expect(communicationCss).toMatch(/\.im-row-title > span\.im-clip\s*\{[^}]*flex:\s*0 1 auto;/s)
    expect(communicationCss).toMatch(/\.im-row-title > small\s*\{[^}]*min-width:\s*3\.8em;[^}]*max-width:\s*84px;/s)
    expect(communicationCss).toMatch(/\.im \.im-contact\[aria-pressed='true'\] \.im-row-title > small\s*\{[^}]*color-mix\(in srgb,\s*var\(--wao-bg-card\)\s*55%,\s*transparent\)/s)
    // A-13
    expect(communicationCss).toMatch(/\.im-top\s*\{[^}]*container:\s*water-heading \/ inline-size;/s)
    // A-14
    expect(appLayoutSource).toContain('.shell:has(.tab-visible .im:not(.im-list)) .mobile-main-nav')
    expect(communicationCss).toContain('.im-tool-desktop')
    // A-18
    expect(communicationCss).toContain('body:has(.wao-context-menu) .im .im-message .im-hover-tools')
    // A-20
    expect(communicationCss).toContain('.im-inbox-empty-cta')
    // A-21 & P2-1
    expect(communicationCss).toMatch(/\.im-group-tabs\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto;[^}]*scrollbar-width:\s*none;/s)
    expect(communicationCss).toMatch(/\.im \.im-group-tabs button\.im-group-tabs-add\s*\{[^}]*margin-inline-start:\s*8px;/s)
    expect(communicationCss).toMatch(/\.im \.im-group-tabs button\.im-group-tabs-add::before\s*\{[^}]*width:\s*16px;[^}]*linear-gradient\(to right,\s*transparent,\s*var\(--wao-bg-card\)\)/s)
    // A-24
    expect(orcaHandoffDialogSource).toMatch(/\.orca-kbd\s*\{[^}]*margin-inline-start:\s*4px;[^}]*padding:\s*1px 5px;/s)
  })
})
