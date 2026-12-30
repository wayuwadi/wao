import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/directMedia'
import DirectMediaCompanionBar from '@/components/chat/media/DirectMediaCompanionBar.vue'
import DirectMediaFloatingPip from '@/components/chat/media/DirectMediaFloatingPip.vue'
import DirectMediaScreenPickerModal from '@/components/chat/media/DirectMediaScreenPickerModal.vue'
import DirectMediaScreenStage from '@/components/chat/media/DirectMediaScreenStage.vue'
import DirectMediaSignal from '@/components/chat/media/DirectMediaSignal.vue'
import DirectMediaTopbarControls from '@/components/chat/media/DirectMediaTopbarControls.vue'
import { DIRECT_MEDIA_PIP_SCOPE_KEY, resolveDirectMediaPeer, useDirectMedia } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'

const push = vi.fn()
const mockRoute = { name: 'communication', path: '/communication' }
vi.mock('vue-router', () => ({ useRouter: () => ({ push, currentRoute: { value: mockRoute } }) }))
vi.mock('@/api/directMedia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/directMedia')>()
  return {
    ...actual,
    readDirectMediaState: vi.fn(),
    reportDirectMediaPresence: vi.fn(async () => null),
    sendDirectMediaSignal: vi.fn(async () => undefined),
    sendDirectMediaOfflineKeepalive: vi.fn(),
  }
})

const ROOM = 'room-direct-1'
const PEER = { memberId: 'bob', name: '娃弟' }
const mediaDir = resolve(dirname(fileURLToPath(import.meta.url)), '../components/chat/media')

function peerState(overrides: Partial<api.DirectMediaParticipant> = {}): api.DirectMediaState {
  return {
    roomId: ROOM,
    participants: [
      {
        memberId: 'bob',
        sessionId: 'bob-session',
        cameraOn: false,
        screenOn: false,
        audioOn: false,
        watching: false,
        updatedAt: 1,
        ...overrides,
      },
    ],
    iceServers: [],
  }
}

function engageLocally(store: ReturnType<typeof useDirectMedia>, options: { peerCamera?: boolean } = {}) {
  store.peers = { [ROOM]: PEER }
  store.roomStates = { [ROOM]: peerState({ cameraOn: !!options.peerCamera, watching: true }) }
  store.activeRoomId = ROOM
  store.cameraOn = true
  store.watching = true
}

describe('双人私聊伴随媒体界面', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    vi.mocked(api.readDirectMediaState).mockResolvedValue(peerState())
    push.mockClear()
    mockRoute.name = 'communication'
    mockRoute.path = '/communication'
  })

  afterEach(() => {
    useDirectMedia().$dispose()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('仅双人私聊显示入口：群聊、自我对话、话题房与缺少对端时一律隐藏', () => {
    const people = [
      { memberId: 'alice', name: '娃哥' },
      { memberId: 'bob', name: '娃弟' },
    ]
    expect(resolveDirectMediaPeer({ direct: true }, people, 'alice', '娃弟')).toEqual({ memberId: 'bob', name: '娃弟' })
    expect(resolveDirectMediaPeer({ direct: false }, people, 'alice')).toBeNull()
    expect(resolveDirectMediaPeer({ direct: true, isSelfChat: true }, people, 'alice')).toBeNull()
    expect(resolveDirectMediaPeer({ direct: true, topic: { id: 't' } }, people, 'alice')).toBeNull()
    expect(resolveDirectMediaPeer({ direct: true }, [{ memberId: 'alice' }], 'alice')).toBeNull()
    expect(
      resolveDirectMediaPeer({ direct: true }, [...people, { memberId: 'carol', name: '小卡' }], 'alice'),
    ).toBeNull()
  })

  it('顶栏精简为微信风单色线框复合图标 + 3 项极简菜单与对方开启非对称轻提示；可见时登记私聊页面', async () => {
    vi.mocked(api.readDirectMediaState).mockResolvedValue(peerState({ cameraOn: true, watching: true }))
    const store = useDirectMedia()
    const watchPeer = vi.spyOn(store, 'watchPeer').mockResolvedValue()
    const wrapper = mount(DirectMediaTopbarControls, { props: { roomId: ROOM, peer: PEER, visible: true } })
    await flushPromises()
    expect(store.surfaces).toEqual([ROOM])
    expect(wrapper.get('[data-testid="dm-topbar"]').attributes('data-tauri-drag-region')).toBe('false')
    const trigger = wrapper.get('[data-testid="dm-call-menu-trigger"]')
    expect(trigger.find('svg.dm-call-compound-svg').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dm-call-menu"]').exists()).toBe(false)
    await trigger.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-menu-audio"]').text()).toBe('语音通话')
    expect(wrapper.get('[data-testid="dm-menu-video"]').text()).toBe('视频通话')
    expect(wrapper.get('[data-testid="dm-menu-screen"]').text()).toBe('共享屏幕')
    const invite = wrapper.get('[data-testid="dm-invite-camera"]')
    expect(invite.text()).toContain('对方已开启摄像头')
    expect(invite.attributes('role')).toBe('status')
    await invite.findAll('button')[0]!.trigger('click')
    expect(watchPeer).toHaveBeenCalledWith(ROOM, PEER)
    await wrapper.setProps({ visible: false })
    expect(store.surfaces).toEqual([])
    wrapper.unmount()
  })

  it('开启中的顶栏：复合图标亮起活跃语义态，菜单点击视频通话可关闭摄像头；仅共享屏幕进行中时显示状态与展开/停止入口', async () => {
    const store = useDirectMedia()
    engageLocally(store)
    const stopCamera = vi.spyOn(store, 'stopCamera').mockResolvedValue()
    const stopScreenShare = vi.spyOn(store, 'stopScreenShare').mockResolvedValue()
    const wrapper = mount(DirectMediaTopbarControls, { props: { roomId: ROOM, peer: PEER, visible: true } })
    await flushPromises()
    const trigger = wrapper.get('[data-testid="dm-call-menu-trigger"]')
    expect(trigger.classes()).toContain('is-live')
    expect(wrapper.find('[data-testid="dm-screen-active-chip"]').exists()).toBe(false)
    await trigger.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="dm-menu-video"]').trigger('click')
    expect(stopCamera).toHaveBeenCalled()

    // 仅共享屏幕进行中（摄像头关闭）：保留清晰状态与展开/停止出口，避免找不到退出
    store.cameraOn = false
    store.screenOn = true
    store.stageFloating = true
    await flushPromises()
    const chip = wrapper.get('[data-testid="dm-screen-active-chip"]')
    expect(chip.text()).toContain('共享中')
    expect(chip.find('.dm-live-dot.is-screen').exists()).toBe(true)
    await wrapper.get('[data-testid="dm-screen-expand"]').trigger('click')
    expect(store.stageFloating).toBe(false)
    await wrapper.get('[data-testid="dm-screen-stop"]').trigger('click')
    expect(stopScreenShare).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('摄像头开启后伴随画面本地卡右下角提供「共享屏幕」入口，点击不误触焦点放大，同时保留开麦/静音按钮', async () => {
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    const startScreenShare = vi.spyOn(store, 'startScreenShare').mockResolvedValue()
    const wrapper = mount(DirectMediaCompanionBar, {
      props: { roomId: ROOM, peerName: PEER.name, peer: PEER },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-mic-toggle"]').exists()).toBe(true)
    const shareBtn = wrapper.get('[data-testid="dm-camera-screen-toggle"]')
    expect(shareBtn.text()).toContain('共享屏幕')
    expect(shareBtn.attributes('aria-pressed')).toBe('false')
    await shareBtn.trigger('click')
    expect(startScreenShare).toHaveBeenCalledWith(ROOM, PEER)
    expect(store.focusMine).toBe(false)
    wrapper.unmount()
  })

  it('伴随条：仅本地自拍镜像，对端不镜像；点击对方画面进入焦点放大', async () => {
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    const wrapper = mount(DirectMediaCompanionBar, { props: { roomId: ROOM, peerName: PEER.name } })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-companion"]').exists()).toBe(true)
    const peerTile = wrapper.get('[data-testid="dm-peer-tile"]')
    expect(peerTile.find('video').classes()).not.toContain('is-mirrored')
    expect(wrapper.get('.dm-tile.is-mine video').classes()).toContain('is-mirrored')
    await peerTile.trigger('click')
    expect(store.focusPeer).toBe(true)
    expect(wrapper.get('.dm-tiles').classes()).toContain('is-focus')
    expect(wrapper.findAll('[data-testid^="dm-reaction-"]').map((item) => item.text())).toEqual(['👍', '❤️', '😂', '🎉'])
    await wrapper.get('[data-testid="dm-collapse"]').trigger('click')
    expect(store.companionCollapsed).toBe(true)
    expect(wrapper.find('[data-testid="dm-companion"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('共享屏幕舞台：16:9 画面绝不镜像，100/125/150% 缩放，放大全屏后出现聊天抽屉开关', async () => {
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    store.screenOn = true
    store.screenSourceLabel = 'Cursor'
    const wrapper = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })
    await flushPromises()
    expect(wrapper.text()).toContain('你正在共享：Cursor')
    expect(wrapper.get('.dm-stage-viewport video').classes()).not.toContain('is-mirrored')
    expect(wrapper.findAll('.dm-stage-pip')).toHaveLength(2)
    await wrapper.get('[data-testid="dm-zoom-125"]').trigger('click')
    expect(store.stageZoom).toBe(125)
    expect(wrapper.get('[data-testid="dm-zoom-125"]').attributes('aria-checked')).toBe('true')
    await wrapper.get('[data-testid="dm-zoom-150"]').trigger('click')
    expect(store.stageZoom).toBe(150)
    await wrapper.get('[data-testid="dm-fullscreen"]').trigger('click')
    expect(store.stageFullscreen).toBe(true)
    expect(store.chatDrawerOpen).toBe(false)
    const teleported = document.body.querySelector('[data-testid="dm-stage"]') as HTMLElement
    expect(teleported).not.toBeNull()
    expect(teleported.parentElement).toBe(document.body)
    expect(teleported.classList.contains('is-immersive')).toBe(true)
    expect(teleported.getAttribute('data-tauri-drag-region')).toBe('false')
    ;(teleported.querySelector('[data-testid="dm-chat-drawer"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(store.chatDrawerOpen).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(store.stageFullscreen).toBe(false)

    // 共享屏幕期间发生权限/设备错误或静音开口提醒时，舞台内仍清晰可见且可操作
    store.notice = { tone: 'warning', text: '没有摄像头权限，请允许后重试' }
    store.mutedSpeechHint = true
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-stage-notice"]').text()).toContain('没有摄像头权限')
    expect(wrapper.get('[data-testid="dm-stage-muted-hint"]').text()).toContain('你当前处于静音状态')
    wrapper.unmount()
  })

  it('跨页防忘关悬浮条：醒目指示灯 + 一键全部停止 + 返回私聊；拖拽手柄不阻止 mousedown', async () => {
    const store = useDirectMedia()
    engageLocally(store)
    store.screenOn = true
    const stopAll = vi.spyOn(store, 'stopAll').mockResolvedValue()
    const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()
    const pip = wrapper.get('[data-testid="dm-floating-pip"]')
    expect(pip.text()).toContain('正在共享屏幕 · 摄像头已开启')
    expect(pip.findAll('.dm-live-dot')).toHaveLength(2)
    await wrapper.get('[data-testid="dm-pip-back"]').trigger('click')
    expect(push).toHaveBeenCalledWith({ path: '/communication', query: { room: ROOM } })
    await wrapper.get('[data-testid="dm-pip-stop"]').trigger('click')
    expect(stopAll).toHaveBeenCalledWith('user')
    expect(wrapper.get('[data-testid="dm-signal"]').classes()).toContain('align-end')

    const handle = wrapper.get('.dm-pip-handle')
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    handle.element.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    await handle.trigger('keydown', { key: 'ArrowLeft' })
    expect(store.pipPosition).not.toBeNull()

    for (const file of readdirSync(mediaDir).filter((name) => name.endsWith('.vue'))) {
      expect(readFileSync(resolve(mediaDir, file), 'utf8')).not.toContain('mousedown.prevent')
    }
    wrapper.unmount()
  })

  it('返回私聊页面后悬浮条隐藏，切到角落小窗时显示「停靠回顶栏」', async () => {
    const store = useDirectMedia()
    engageLocally(store)
    store.surfaces = [ROOM]
    const wrapper = mount(DirectMediaFloatingPip)
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(false)
    store.setLayoutMode('corner')
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-pip-back"]').text()).toContain('停靠回顶栏')
    await wrapper.get('[data-testid="dm-pip-back"]').trigger('click')
    expect(store.layoutMode).toBe('docked')
    expect(push).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('Mac 原生选屏面板：区分整个屏幕 / 应用窗口，选中后开始共享', async () => {
    const store = useDirectMedia()
    store.peers = { [ROOM]: PEER }
    const choose = vi.spyOn(store, 'chooseScreenSource').mockResolvedValue()
    const wrapper = mount(DirectMediaScreenPickerModal, {
      global: {
        stubs: {
          SettingsDialogShell: {
            props: ['title', 'description'],
            template: '<div role="dialog"><h2>{{ title }}</h2><slot /><slot name="footer" /></div>',
          },
        },
      },
    })
    store.picker = {
      open: true,
      loading: false,
      error: '',
      roomId: ROOM,
      forceTakeover: false,
      sources: [
        { id: 'display-1', kind: 'display', title: '内建视网膜显示器', width: 2880, height: 1800 },
        { id: 'display-2', kind: 'display', title: 'Studio Display', width: 5120, height: 2880 },
        { id: 'window-9', kind: 'window', title: 'RoomThread.vue', appName: 'Cursor', width: 1600, height: 1000 },
        { id: 'window-10', kind: 'window', title: 'WAO 设计规范', appName: 'Safari', width: 1440, height: 900 },
        { id: 'window-11', kind: 'window', title: '伴随摄像头 · 视觉稿', appName: 'Figma', width: 1600, height: 1000 },
      ],
    }
    await flushPromises()
    expect(wrapper.get('h2').text()).toBe('选择要共享给娃弟的内容')
    expect(wrapper.get('[data-testid="dm-picker-tab-display"]').text()).toContain('2')
    expect(wrapper.get('[data-testid="dm-picker-grid"]').classes()).toContain('is-two-col')
    expect(wrapper.find('[data-testid="dm-picker-source-window-9"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="dm-picker-start"]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-testid="dm-picker-tab-window"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-picker-grid"]').classes()).not.toContain('is-two-col')
    await wrapper.get('[data-testid="dm-picker-source-window-9"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-picker-source-window-9"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.text()).toContain('Cursor · 1600×1000')
    await wrapper.get('[data-testid="dm-picker-start"]').trigger('click')
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ id: 'window-9' }))

    // 底部溢出渐隐遮罩：有溢出时显示，滚到底或无溢出时自动隐藏
    const gridEl = wrapper.get('[data-testid="dm-picker-grid"]').element as HTMLElement
    Object.defineProperty(gridEl, 'clientHeight', { configurable: true, value: 260 })
    Object.defineProperty(gridEl, 'scrollHeight', { configurable: true, value: 480 })
    gridEl.scrollTop = 40
    await wrapper.get('[data-testid="dm-picker-grid"]').trigger('scroll')
    expect(wrapper.find('[data-testid="dm-picker-fade"]').exists()).toBe(true)
    gridEl.scrollTop = 220
    await wrapper.get('[data-testid="dm-picker-grid"]').trigger('scroll')
    expect(wrapper.find('[data-testid="dm-picker-fade"]').exists()).toBe(false)

    // 应用窗口 <= 2 项时同样收敛为 2 列避免右侧空列
    store.picker = {
      ...store.picker,
      sources: [
        { id: 'window-9', kind: 'window', title: 'RoomThread.vue', appName: 'Cursor', width: 1600, height: 1000 },
      ],
    }
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-picker-grid"]').classes()).toContain('is-two-col')

    store.picker = { ...store.picker, sources: [], error: 'denied' }
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-picker-guide"]').text()).toContain('屏幕与系统录音')
    wrapper.unmount()
  })

  it('网络信号微标：默认 align=start 防左缘裁切，支持 align=end 与深色弱网未亮条', () => {
    const startSignal = mount(DirectMediaSignal, {
      props: { quality: { level: 'fair', rttMs: 220, lossPct: 3.5, fps: 18 }, status: 'connected', tone: 'dark' },
    })
    const root = startSignal.get('[data-testid="dm-signal"]')
    expect(root.classes()).toContain('align-start')
    expect(root.classes()).toContain('tone-dark')
    expect(root.classes()).toContain('is-fair')
    expect(startSignal.findAll('.dm-signal-bar')).toHaveLength(3)
    expect(startSignal.findAll('.dm-signal-bar.is-on')).toHaveLength(2)
    expect(startSignal.text()).toContain('网络一般')
    expect(startSignal.text()).toContain('220 毫秒')
    startSignal.unmount()

    const endSignal = mount(DirectMediaSignal, {
      props: { quality: { level: 'poor', rttMs: 480, lossPct: 11, fps: 8 }, status: 'connected', align: 'end' },
    })
    expect(endSignal.get('[data-testid="dm-signal"]').classes()).toContain('align-end')
    expect(endSignal.findAll('.dm-signal-bar.is-on')).toHaveLength(1)
    endSignal.unmount()
  })

  it('communication.css 精确排除 WaoSelect 触发器与选项，避免聊天区按钮重置清空边框底色且不提升权重', () => {
    const css = readFileSync(resolve(mediaDir, '../../../styles/communication.css'), 'utf8')
    expect(css).toContain('.im button:not(.wao-button, .wao-select-trigger, .wao-select-option)')
  })
})

describe('双人私聊伴随媒体界面 · 真机联调修复', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    vi.mocked(api.readDirectMediaState).mockResolvedValue(peerState())
    push.mockClear()
    mockRoute.name = 'communication'
    mockRoute.path = '/communication'
  })

  afterEach(() => {
    useDirectMedia().$dispose()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('共享屏幕舞台：点击摄像头小卡放大为主画面、再点共享屏幕切回；摄像头主画面时隐藏缩放；悬浮小窗按钮收起整个工作区', async () => {
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    store.screenOn = true
    store.screenSourceLabel = '内建视网膜显示器'
    const wrapper = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-stage-main"]').attributes('data-focus')).toBe('screen')
    expect(wrapper.find('[data-testid="dm-zoom-125"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="dm-local-preview-chip"]').text()).toContain('正在获取屏幕画面')
    store.localScreenReady = true
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-local-preview-chip"]').text()).toContain('本地预览')

    const peerTile = wrapper.get('[data-testid="dm-stage-tile-peer-camera"]')
    expect(peerTile.attributes('aria-label')).toContain('点击切换为主画面')
    expect(peerTile.attributes('title')).toContain('点击切换为主画面')
    await peerTile.trigger('click')
    const main = wrapper.get('[data-testid="dm-stage-main"]')
    expect(main.attributes('data-focus')).toBe('peer-camera')
    expect(main.attributes('role')).toBe('button')
    expect(main.attributes('title')).toBe('点击切回共享屏幕')
    expect(wrapper.find('[data-testid="dm-zoom-125"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="dm-stage-focus-hint"]').text()).toContain('点击切回共享屏幕')
    const screenTile = wrapper.get('[data-testid="dm-stage-tile-screen"]')
    expect(screenTile.attributes('aria-label')).toBe('点击切回共享屏幕')

    // 顶栏提示是真正可点击的按钮：点击切回共享屏幕。
    const hint = wrapper.get('[data-testid="dm-stage-focus-hint"]')
    expect(hint.element.tagName).toBe('BUTTON')
    expect(hint.attributes('type')).toBe('button')
    await hint.trigger('click')
    expect(wrapper.get('[data-testid="dm-stage-main"]').attributes('data-focus')).toBe('screen')
    expect(wrapper.find('[data-testid="dm-stage-focus-hint"]').exists()).toBe(false)

    // 底栏设备按钮随弹窗开关高亮。
    const deviceButton = wrapper.get('[aria-label="切换摄像头、麦克风与扬声器"]')
    expect(deviceButton.classes()).not.toContain('is-active')
    store.devicePanelOpen = true
    await flushPromises()
    expect(deviceButton.classes()).toContain('is-active')
    store.devicePanelOpen = false
    await flushPromises()
    await wrapper.get('[data-testid="dm-stage-tile-peer-camera"]').trigger('click')

    // 再点另一格：我的摄像头为主画面；点击主画面切回共享屏幕。
    await wrapper.get('[data-testid="dm-stage-tile-my-camera"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-stage-main"]').attributes('data-focus')).toBe('my-camera')
    expect(wrapper.get('[data-testid="dm-stage-main"] video').classes()).toContain('is-mirrored')
    await wrapper.get('[data-testid="dm-stage-main"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-stage-main"]').attributes('data-focus')).toBe('screen')
    await wrapper.get('[data-testid="dm-stage-tile-peer-camera"]').trigger('click')
    await wrapper.get('[data-testid="dm-stage-tile-screen"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-stage-main"]').attributes('data-focus')).toBe('screen')

    const float = wrapper.get('[data-testid="dm-stage-float"]')
    expect(float.text()).toContain('悬浮小窗')
    await float.trigger('click')
    expect(store.stageFloating).toBe(true)
    expect(wrapper.find('[data-testid="dm-stage"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('看对方共享时同样有悬浮小窗；悬浮工作区含主画面 + 可互换小画中画 + 控麦控摄 + 还原停靠 / 全屏 / 退出观看，拖拽不阻止 mousedown', async () => {
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    store.cameraOn = false
    store.roomStates = { [ROOM]: peerState({ cameraOn: true, screenOn: true, watching: true }) }
    const stage = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })
    await flushPromises()
    expect(stage.text()).toContain('娃弟正在共享屏幕')
    await stage.get('[data-testid="dm-stage-float"]').trigger('click')
    stage.unmount()

    const toggleMic = vi.spyOn(store, 'toggleMicrophone').mockResolvedValue()
    const startCamera = vi.spyOn(store, 'startCamera').mockResolvedValue()
    const stopAll = vi.spyOn(store, 'stopAll').mockResolvedValue()
    const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()
    const pip = wrapper.get('[data-testid="dm-floating-pip"]')
    expect(pip.attributes('data-mode')).toBe('workspace')
    expect(wrapper.get('[data-testid="dm-pip-main"]').attributes('data-focus')).toBe('screen')
    // 画中画是主画面下方的独立缩略条（不嵌在主画面内覆盖共享画面），每格带悬停切换角标。
    const workspaceEl = wrapper.get('[data-testid="dm-pip-workspace"]').element
    const thumbs = workspaceEl.querySelector('.dm-pip-thumbs')!
    expect(thumbs.parentElement).toBe(workspaceEl)
    expect(thumbs.previousElementSibling?.getAttribute('data-testid')).toBe('dm-pip-main')
    expect(wrapper.get('[data-testid="dm-pip-main"]').element.contains(thumbs)).toBe(false)
    expect(wrapper.find('[data-testid="dm-pip-tile-peer-camera"] .dm-pip-thumb-tip').exists()).toBe(true)
    expect(pip.classes()).toContain('is-workspace')
    await wrapper.get('[data-testid="dm-pip-tile-peer-camera"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-pip-main"]').attributes('data-focus')).toBe('peer-camera')
    await wrapper.get('[data-testid="dm-pip-main"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-pip-main"]').attributes('data-focus')).toBe('screen')
    await wrapper.get('[data-testid="dm-pip-mic"]').trigger('click')
    expect(toggleMic).toHaveBeenCalled()
    await wrapper.get('[data-testid="dm-pip-camera"]').trigger('click')
    expect(startCamera).toHaveBeenCalledWith(ROOM, PEER)
    expect(wrapper.get('[data-testid="dm-pip-stop-share"]').text()).toContain('退出观看')

    const handle = wrapper.get('.dm-pip-handle')
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    handle.element.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    await handle.trigger('keydown', { key: 'ArrowUp' })
    expect(store.pipPosition).not.toBeNull()

    // 切离私聊页（不可见）时一键还原停靠：回到该私聊并恢复顶部舞台。
    await wrapper.get('[data-testid="dm-pip-dock"]').trigger('click')
    await flushPromises()
    expect(store.stageFloating).toBe(false)
    expect(push).toHaveBeenCalledWith({ path: '/communication', query: { room: ROOM } })

    store.toggleStageFloating(true)
    await flushPromises()
    await wrapper.get('[data-testid="dm-pip-fullscreen"]').trigger('click')
    await flushPromises()
    expect(store.stageFullscreen).toBe(true)
    expect(store.stageFloating).toBe(false)

    store.toggleStageFloating(true)
    await flushPromises()
    await wrapper.get('[data-testid="dm-pip-stop-share"]').trigger('click')
    expect(stopAll).toHaveBeenCalledWith('user')
    wrapper.unmount()
  })

  it('纯摄像头态：对方与自己的画面都可点击切换为主画面并来回切回', async () => {
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    const wrapper = mount(DirectMediaCompanionBar, { props: { roomId: ROOM, peerName: PEER.name } })
    await flushPromises()
    const mine = wrapper.get('[data-testid="dm-mine-tile"]')
    expect(mine.attributes('aria-label')).toContain('点击切换为主画面')
    await mine.trigger('click')
    expect(store.focusMine).toBe(true)
    expect(wrapper.get('.dm-tiles').classes()).toContain('is-focus-mine')
    await wrapper.get('[data-testid="dm-peer-tile"]').trigger('click')
    expect(store.focusPeer).toBe(true)
    expect(store.focusMine).toBe(false)
    expect(wrapper.get('.dm-tiles').classes()).toContain('is-focus')
    await wrapper.get('[data-testid="dm-peer-tile"]').trigger('click')
    expect(store.focusPeer).toBe(false)
    wrapper.unmount()
  })

  it('设备弹窗：授权前 0 个麦克风显示「未授权麦克风」与一键授权，开麦按钮不被禁用；授权后显示真实列表', async () => {
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    const authorize = vi.spyOn(store, 'authorizeMicrophone').mockImplementation(async () => {
      store.devices = {
        cameras: [{ deviceId: 'cam-1', label: 'MacBook Pro的相机' }],
        microphones: [{ deviceId: 'mic-1', label: 'MacBook Pro麦克风' }],
        speakers: [],
        revealed: { camera: true, microphone: true },
        hidden: { camera: 0, microphone: 0 },
      }
      store.microphoneAccess = 'granted'
      return true
    })
    vi.spyOn(store, 'refreshDevices').mockResolvedValue()
    vi.spyOn(store, 'refreshMicrophoneAccess').mockResolvedValue()
    store.devices = {
      cameras: [{ deviceId: 'cam-1', label: 'MacBook Pro的相机' }],
      microphones: [],
      speakers: [],
      revealed: { camera: true, microphone: false },
      hidden: { camera: 0, microphone: 1 },
    }
    const wrapper = mount(DirectMediaCompanionBar, { props: { roomId: ROOM, peerName: PEER.name }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-mic-toggle"]').attributes('disabled')).toBeUndefined()
    store.devicePanelOpen = true
    await flushPromises()
    const field = document.querySelector('[data-testid="dm-devices-mic"]') as HTMLElement
    expect(field.dataset.micState).toBe('unauthorized')
    expect(field.textContent).toContain('未授权麦克风')
    expect(field.textContent).not.toContain('未检测到可用麦克风')
    const button = document.querySelector('[data-testid="dm-mic-authorize"]') as HTMLButtonElement
    expect(button.textContent).toContain('授权并检测麦克风')
    button.click()
    await flushPromises()
    expect(authorize).toHaveBeenCalled()
    expect((document.querySelector('[data-testid="dm-devices-mic"]') as HTMLElement).dataset.micState).toBe('ready')

    // 已授权但确实 0 个硬件设备：才提示「未检测到可用麦克风」。
    store.devices = { ...store.devices, microphones: [], revealed: { camera: true, microphone: true } }
    await flushPromises()
    expect((document.querySelector('[data-testid="dm-devices-mic"]') as HTMLElement).dataset.micState).toBe('none')
    expect(document.querySelector('[data-testid="dm-mic-none"]')?.textContent).toContain('未检测到可用麦克风')
    wrapper.unmount()
  })

  it('NAT 穿透失败：显示需要 TURN 的提示、重试按钮与候选类型诊断浮层', async () => {
    const store = useDirectMedia()
    engageLocally(store)
    store.screenOn = true
    store.connection = 'failed'
    store.diagnostics = {
      phase: 'failed',
      iceState: 'failed',
      signalingState: 'stable',
      localCandidates: { host: 2, srflx: 1, prflx: 0, relay: 0 },
      remoteCandidates: { host: 1, srflx: 0, prflx: 0, relay: 0 },
      stunConfigured: true,
      turnConfigured: false,
      iceFailed: true,
      selectedPair: null,
    }
    const retry = vi.spyOn(store, 'retryConnection').mockImplementation(() => undefined)
    const wrapper = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name }, attachTo: document.body })
    await flushPromises()
    const status = wrapper.get('[data-testid="dm-link-status"]')
    expect(status.attributes('data-phase')).toBe('nat-failed')
    expect(wrapper.get('[data-testid="dm-link-text"]').text()).toContain('需中继服务 TURN')
    await wrapper.get('[data-testid="dm-retry"]').trigger('click')
    expect(retry).toHaveBeenCalled()
    await wrapper.get('[data-testid="dm-diag-toggle"]').trigger('click')
    await flushPromises()
    const diag = document.querySelector('[data-testid="dm-diag"]') as HTMLElement
    expect(diag.querySelector('[data-testid="dm-diag-local"]')?.textContent).toContain('host 2 · srflx 1 · relay 0')
    expect(diag.querySelector('[data-testid="dm-diag-turn"]')?.textContent).toContain('未配置')
    expect(diag.querySelector('[data-testid="dm-diag-advice"]')?.textContent).toContain('TURN')

    // 本地共享已就绪而对方尚未观看：明确「等待对方观看」，绝不显示「正在连接」。
    store.connection = 'idle'
    store.diagnostics = { ...store.diagnostics, iceFailed: false, phase: 'signaling' }
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-link-status"]').attributes('data-phase')).toBe('waiting-peer')
    expect(wrapper.get('[data-testid="dm-link-text"]').text()).toContain('等待对方观看')
    expect(wrapper.text()).not.toContain('正在连接')
    wrapper.unmount()
  })

  it('远端视频被自动播放策略拦截（NotAllowedError）时给出轻点恢复播放', async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValueOnce(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
      .mockResolvedValue()
    const { default: DirectMediaVideo } = await import('@/components/chat/media/DirectMediaVideo.vue')
    const stream = { id: 's', getTracks: () => [] } as unknown as MediaStream
    const wrapper = mount(DirectMediaVideo, { props: { stream, label: '娃弟' } })
    await flushPromises()
    const video = wrapper.get('video').element as HTMLVideoElement
    expect(video.autoplay).toBe(true)
    expect(video.hasAttribute('playsinline')).toBe(true)
    expect(video.muted).toBe(true)
    const resume = wrapper.get('[data-testid="dm-video-resume"]')
    expect(resume.text()).toContain('轻点恢复播放')
    await resume.trigger('click')
    await flushPromises()
    expect(play).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="dm-video-resume"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('回归：对端未加入 / 双端均无活跃媒体时切到知识库，悬浮窗严禁渲染「正在观看…」', async () => {
    const store = useDirectMedia()
    store.peers = { [ROOM]: PEER }
    store.roomStates = { [ROOM]: { roomId: ROOM, participants: [], iceServers: [] } }
    // 即使残留 watching 与 activeRoomId（例如历史异常态），双端无活跃媒体也绝不渲染浮框
    store.activeRoomId = ROOM
    store.watching = true
    store.surfaces = []
    const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()
    expect(store.showFloatingPip).toBe(false)
    expect(wrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('正在观看')
    wrapper.unmount()
  })

  it('回归：观看对端共享切去知识库时显示浮框，对端停流或空 participants 返回后浮框自动消失；点击全部停止立即清零', async () => {
    const store = useDirectMedia()
    store.peers = { [ROOM]: PEER }
    store.roomStates = { [ROOM]: peerState({ cameraOn: true, watching: true }) }
    store.activeRoomId = ROOM
    store.watching = true
    store.surfaces = []
    const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('正在观看娃弟')

    // 模拟对端停流或服务端重启返回空 participants
    store.handleEvent({
      roomId: ROOM,
      event: 'state',
      data: { roomId: ROOM, participants: [], iceServers: [] },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.activeRoomId).toBe('')

    // 再次进入本端摄像头（对端未进入）并切到知识库：浮框保留；点击全部停止后彻底消失
    store.peers = { [ROOM]: PEER }
    store.roomStates = { [ROOM]: { roomId: ROOM, participants: [], iceServers: [] } }
    store.activeRoomId = ROOM
    store.cameraOn = true
    store.watching = true
    store.surfaces = []
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('摄像头已开启')
    await wrapper.get('[data-testid="dm-pip-stop"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(false)
    expect(store.cameraOn).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.activeRoomId).toBe('')
    wrapper.unmount()
  })

  it('真全屏观影：Teleport 脱离容器、工具条静止 2.5s 自动隐藏、打开抽屉/提示/移动鼠标时常显并支持浏览器全屏同步', async () => {
    vi.useFakeTimers()
    try {
      const store = useDirectMedia()
      engageLocally(store, { peerCamera: true })
      store.cameraOn = false
      store.roomStates = { [ROOM]: peerState({ cameraOn: true, screenOn: true, watching: true }) }

      const wrapper = mount(DirectMediaScreenStage, {
        props: { roomId: ROOM, peerName: PEER.name },
        attachTo: document.body,
      })
      await flushPromises()

      const stageNode = wrapper.get('[data-testid="dm-stage"]').element as HTMLElement
      let fsEl: Element | null = null
      const requestFullscreen = vi.fn(() => {
        fsEl = stageNode
        return Promise.resolve()
      })
      const exitFullscreen = vi.fn(() => {
        fsEl = null
        return Promise.resolve()
      })
      Object.defineProperty(stageNode, 'requestFullscreen', { configurable: true, value: requestFullscreen })
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl })
      Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen })

      await wrapper.get('[data-testid="dm-fullscreen"]').trigger('click')
      await flushPromises()
      expect(requestFullscreen).toHaveBeenCalledTimes(1)
      expect(store.stageFullscreen).toBe(true)
      expect(store.chatDrawerOpen).toBe(false)
      expect(stageNode.parentElement).toBe(document.body)
      expect(stageNode.getAttribute('data-tauri-drag-region')).toBe('false')
      expect(stageNode.classList.contains('is-chrome-hidden')).toBe(false)

      // 鼠标静止 2.5s 自动隐藏顶底工具条
      vi.advanceTimersByTime(2_600)
      await flushPromises()
      expect(stageNode.classList.contains('is-chrome-hidden')).toBe(true)

      // 移动鼠标唤醒工具条
      stageNode.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
      await flushPromises()
      expect(stageNode.classList.contains('is-chrome-hidden')).toBe(false)

      // 打开「边看边聊」抽屉时：先静默退出浏览器元素全屏 Top Layer（不误退出 Teleport 影院态）并保持工具条常显
      store.toggleChatDrawer(true)
      await flushPromises()
      expect(exitFullscreen).toHaveBeenCalledTimes(1)
      document.dispatchEvent(new Event('fullscreenchange'))
      await flushPromises()
      expect(store.stageFullscreen).toBe(true)
      vi.advanceTimersByTime(3_000)
      await flushPromises()
      expect(stageNode.classList.contains('is-chrome-hidden')).toBe(false)

      // 关闭抽屉后恢复自动隐藏
      store.toggleChatDrawer(false)
      await flushPromises()
      vi.advanceTimersByTime(2_600)
      await flushPromises()
      expect(stageNode.classList.contains('is-chrome-hidden')).toBe(true)

      // 重新进入浏览器元素全屏后再由系统触发 fullscreenchange 同步退出
      ;(stageNode.querySelector('[data-testid="dm-fullscreen"]') as HTMLButtonElement).click()
      await flushPromises()
      expect(store.stageFullscreen).toBe(false)
      await wrapper.get('[data-testid="dm-fullscreen"]').trigger('click')
      await flushPromises()
      expect(store.stageFullscreen).toBe(true)
      fsEl = null
      document.dispatchEvent(new Event('fullscreenchange'))
      await flushPromises()
      expect(store.stageFullscreen).toBe(false)

      // 校验 CSS 解除 .main 与 .im 的 container-type/isolation 隔离、抬升抽屉至 3201 且 WaoPopover 回退层高于全屏舞台
      const dmCss = readFileSync(resolve(mediaDir, 'directMedia.css'), 'utf8')
      expect(dmCss).toContain('.main:has(.im-thread.dm-immersive.dm-drawer-open)')
      expect(dmCss).toContain('.im:has(.im-thread.dm-immersive.dm-drawer-open)')
      expect(dmCss).toContain('container-type: normal')
      expect(dmCss).toContain('isolation: auto')
      expect(dmCss).toContain('z-index: 3201')
      const popoverVue = readFileSync(resolve(mediaDir, '../../ui/WaoPopover.vue'), 'utf8')
      expect(popoverVue).toContain('z-index: 3300')

      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Mac 原生悬浮窗接管时隐藏 DOM 卡片但强制保留 <audio> 播放槽与恢复按钮；纯网页/旧壳无缝降级回 DOM 浮框', async () => {
    const openFloatingPip = vi.fn(async () => true)
    const closeFloatingPip = vi.fn(async () => undefined)
    window.waoDirectMedia = {
      getCapabilities: vi.fn(async () => ({
        nativeScreenCapture: true,
        nativeFloatingPip: true,
        nativeShareBorder: true,
        nativeWindowFullscreen: true,
      })),
      openFloatingPip,
      updateFloatingPip: openFloatingPip,
      closeFloatingPip,
      pushFloatingPipFrame: vi.fn(async () => undefined),
      onFloatingPipAction: vi.fn(() => () => undefined),
    }
    try {
      const store = useDirectMedia()
      engageLocally(store, { peerCamera: true })
      store.screenOn = true
      store.toggleStageFloating(true)
      store.remoteAudio = { id: 'remote-audio', getTracks: () => [] } as unknown as MediaStream
      store.audioBlocked = true

      const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
      await flushPromises()

      expect(store.nativeFloatingPipActive).toBe(true)
      // DOM 悬浮卡片已隐藏，但远端音频槽与恢复播放按钮必须保留
      expect(wrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(false)
      expect(wrapper.find('audio.dm-audio-sink').exists()).toBe(true)
      expect(wrapper.find('[data-testid="dm-audio-resume"]').exists()).toBe(true)
      expect(openFloatingPip).toHaveBeenCalled()

      // 停止媒体：同步调用 closeFloatingPip
      await store.stopAll('user')
      await flushPromises()
      expect(closeFloatingPip).toHaveBeenCalled()
      wrapper.unmount()
    } finally {
      delete window.waoDirectMedia
    }

    // 纯网页/旧壳无 openFloatingPip：优雅回退到 DOM 悬浮框，零报错
    const webStore = useDirectMedia()
    engageLocally(webStore)
    webStore.screenOn = true
    webStore.toggleStageFloating(true)
    const webWrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()
    expect(webStore.nativeFloatingPipActive).toBe(false)
    expect(webWrapper.find('[data-testid="dm-floating-pip"]').exists()).toBe(true)
    webWrapper.unmount()
  })

  it('回归 P1-4 / P2-3：独立消息窗路由保留 /communication/window；离屏抽帧在 readyState < 2 时跳过黑帧', async () => {
    vi.useFakeTimers()
    const pushFloatingPipFrame = vi.fn(async () => undefined)
    const openFloatingPip = vi.fn(async () => true)
    window.waoDirectMedia = {
      getCapabilities: vi.fn(async () => ({
        nativeScreenCapture: true,
        nativeFloatingPip: true,
      })),
      openFloatingPip,
      updateFloatingPip: openFloatingPip,
      closeFloatingPip: vi.fn(async () => undefined),
      pushFloatingPipFrame,
      onFloatingPipAction: vi.fn(() => () => undefined),
    }

    const origCreateElement = document.createElement.bind(document)
    let sampledVideo: HTMLVideoElement | null = null
    let videoReadyState = 1
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreateElement(tag)
      if (tag === 'video') {
        sampledVideo = el as HTMLVideoElement
        Object.defineProperty(el, 'videoWidth', { configurable: true, get: () => 640 })
        Object.defineProperty(el, 'videoHeight', { configurable: true, get: () => 360 })
        Object.defineProperty(el, 'readyState', { configurable: true, get: () => videoReadyState })
        Object.defineProperty(el, 'play', { configurable: true, value: () => Promise.resolve() })
      } else if (tag === 'canvas') {
        Object.defineProperty(el, 'getContext', {
          configurable: true,
          value: () => ({ drawImage: vi.fn() }),
        })
        Object.defineProperty(el, 'toDataURL', {
          configurable: true,
          value: () => 'data:image/jpeg;base64,RkFLRQ==',
        })
      }
      return el
    }) as typeof document.createElement)

    try {
      mockRoute.name = 'communication-window'
      mockRoute.path = '/communication/window'
      const store = useDirectMedia()
      engageLocally(store, { peerCamera: true })
      store.cameraOn = false
      store.roomStates = { [ROOM]: peerState({ screenOn: true, watching: true }) }
      store.remoteScreen = { id: 'remote-screen', getTracks: () => [] } as unknown as MediaStream
      store.toggleStageFloating(true)

      const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
      await flushPromises()
      expect(store.nativeFloatingPipActive).toBe(true)
      expect(sampledVideo).not.toBeNull()

      // readyState === 1 (HAVE_METADATA) 时绝不推送黑帧
      vi.advanceTimersByTime(200)
      await flushPromises()
      expect(pushFloatingPipFrame).not.toHaveBeenCalled()

      // readyState === 2 (HAVE_CURRENT_DATA) 后正常推送
      videoReadyState = 2
      vi.advanceTimersByTime(100)
      await flushPromises()
      expect(pushFloatingPipFrame).toHaveBeenCalledWith('main', 'RkFLRQ==')

      // 独立消息窗下触发导航请求应保持 /communication/window
      store.pipNavigationRequest = { seq: 99, roomId: ROOM, fullscreen: false }
      await flushPromises()
      expect(push).toHaveBeenCalledWith({ path: '/communication/window', query: { room: ROOM } })

      wrapper.unmount()
    } finally {
      delete window.waoDirectMedia
      vi.useRealTimers()
    }
  })

  it('direct-media-pip-v2：1 行隐私微胶囊隐藏画面并暂停原生帧推送，双击微胶囊还原；双坐标独立记忆与 20px 边缘磁吸', async () => {
    localStorage.removeItem(DIRECT_MEDIA_PIP_SCOPE_KEY)
    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    store.surfaces = []

    const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()

    // 展开态：32px 顶栏含 📌 与 −，底栏为居中 6 键纯图标胶囊 dock（含共享屏幕切换）
    expect(wrapper.get('[data-testid="dm-pip-scope"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.findAll('[data-testid="dm-pip-dock-bar"] > button')).toHaveLength(6)
    const startScreenShare = vi.spyOn(store, 'startScreenShare').mockResolvedValue()
    await wrapper.get('[data-testid="dm-pip-screen"]').trigger('click')
    expect(startScreenShare).toHaveBeenCalledWith(ROOM, PEER)
    startScreenShare.mockRestore()
    expect(wrapper.find('[data-testid="dm-pip-media"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dm-pip-sub-thumb"]').exists()).toBe(true)

    // 拖拽展开态松手距左/顶边缘 <= 20px：自动磁吸留 16px 边距并记住展开态坐标
    const panelEl = wrapper.get('[data-testid="dm-floating-pip"]').element as HTMLElement
    Object.defineProperty(panelEl, 'offsetWidth', { configurable: true, value: 324 })
    Object.defineProperty(panelEl, 'offsetHeight', { configurable: true, value: 244 })
    vi.spyOn(panelEl, 'getBoundingClientRect').mockReturnValue({
      left: 300,
      top: 200,
      right: 624,
      bottom: 444,
      width: 324,
      height: 244,
      x: 300,
      y: 200,
      toJSON: () => ({}),
    })
    const handle = wrapper.get('.dm-pip-handle')
    handle.element.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 320, clientY: 210, bubbles: true }))
    handle.element.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 32, clientY: 20, bubbles: true }))
    handle.element.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 32, clientY: 20, bubbles: true }))
    await flushPromises()
    expect(store.pipPosition).toEqual({ x: 16, y: 16 })

    // 点击 📌 切换 scope 并持久化
    await wrapper.get('[data-testid="dm-pip-scope"]').trigger('click')
    expect(store.pipScope).toBe('always-on-top')
    expect(localStorage.getItem(DIRECT_MEDIA_PIP_SCOPE_KEY)).toBe('always-on-top')
    expect(wrapper.get('[data-testid="dm-pip-scope"]').attributes('aria-pressed')).toBe('true')

    // 点击 − 最小化为 1 行隐私微胶囊：隐藏全部视频画面，保留不断流状态
    await wrapper.get('[data-testid="dm-pip-minimize"]').trigger('click')
    await flushPromises()
    expect(store.pipMinimized).toBe(true)
    expect(wrapper.get('[data-testid="dm-floating-pip"]').attributes('data-minimized')).toBe('true')
    expect(wrapper.find('[data-testid="dm-pip-micropill"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dm-pip-media"]').exists()).toBe(false)
    expect(wrapper.find('video').exists()).toBe(false)

    // 独立拖动微胶囊态：写入 pipMinimizedPosition，不覆盖展开态 pipPosition
    const minHandle = wrapper.get('[data-testid="dm-pip-micropill"]')
    Object.defineProperty(panelEl, 'offsetWidth', { configurable: true, value: 236 })
    Object.defineProperty(panelEl, 'offsetHeight', { configurable: true, value: 34 })
    vi.spyOn(panelEl, 'getBoundingClientRect').mockReturnValue({
      left: 500,
      top: 400,
      right: 736,
      bottom: 434,
      width: 236,
      height: 34,
      x: 500,
      y: 400,
      toJSON: () => ({}),
    })
    minHandle.element.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 520, clientY: 410, bubbles: true }))
    minHandle.element.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 420, clientY: 310, bubbles: true }))
    await flushPromises()
    expect(store.pipMinimizedPosition).toEqual({ x: 400, y: 300 })
    expect(store.pipPosition).toEqual({ x: 16, y: 16 })

    // 双击微胶囊还原展开态，恢复展开态坐标
    await minHandle.trigger('dblclick')
    await flushPromises()
    expect(store.pipMinimized).toBe(false)
    expect(wrapper.find('[data-testid="dm-pip-media"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="dm-floating-pip"]').attributes('style')).toContain('left: 16px')

    wrapper.unmount()
    localStorage.removeItem(DIRECT_MEDIA_PIP_SCOPE_KEY)
  })

  it('direct-media-pip-v2：minimized === true 立即停止向原生浮窗推帧，展开后恢复推帧', async () => {
    vi.useFakeTimers()
    const pushFloatingPipFrame = vi.fn(async () => undefined)
    const openFloatingPip = vi.fn(async () => true)
    window.waoDirectMedia = {
      getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true, nativeFloatingPip: true })),
      openFloatingPip,
      updateFloatingPip: openFloatingPip,
      closeFloatingPip: vi.fn(async () => undefined),
      pushFloatingPipFrame,
      onFloatingPipAction: vi.fn(() => () => undefined),
    }

    const origCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreateElement(tag)
      if (tag === 'video') {
        Object.defineProperty(el, 'videoWidth', { configurable: true, get: () => 640 })
        Object.defineProperty(el, 'videoHeight', { configurable: true, get: () => 360 })
        Object.defineProperty(el, 'readyState', { configurable: true, get: () => 2 })
        Object.defineProperty(el, 'play', { configurable: true, value: () => Promise.resolve() })
      } else if (tag === 'canvas') {
        Object.defineProperty(el, 'getContext', { configurable: true, value: () => ({ drawImage: vi.fn() }) })
        Object.defineProperty(el, 'toDataURL', { configurable: true, value: () => 'data:image/jpeg;base64,RkFLRQ==' })
      }
      return el
    }) as typeof document.createElement)

    try {
      const store = useDirectMedia()
      engageLocally(store, { peerCamera: true })
      store.remoteCamera = { id: 'remote-cam', getTracks: () => [] } as unknown as MediaStream
      store.surfaces = []
      const wrapper = mount(DirectMediaFloatingPip, { attachTo: document.body })
      await flushPromises()

      vi.advanceTimersByTime(120)
      await flushPromises()
      expect(pushFloatingPipFrame.mock.calls.length).toBeGreaterThan(0)

      // 切换为最小化隐私微胶囊：立刻停止帧采样推送
      store.setPipMinimized(true)
      await flushPromises()
      const countWhenMinimized = pushFloatingPipFrame.mock.calls.length
      vi.advanceTimersByTime(500)
      await flushPromises()
      expect(pushFloatingPipFrame.mock.calls.length).toBe(countWhenMinimized)

      // 恢复展开态：重新开始推送
      store.setPipMinimized(false)
      await flushPromises()
      vi.advanceTimersByTime(150)
      await flushPromises()
      expect(pushFloatingPipFrame.mock.calls.length).toBeGreaterThan(countWhenMinimized)

      wrapper.unmount()
    } finally {
      delete window.waoDirectMedia
      vi.useRealTimers()
    }
  })

  it('direct-media-pip-v2：私聊顶栏显式纯语音绿色条、伴随栏设置 scope 切换与浏览器轻提示、无视频柔和首字头像与静音开口提醒', async () => {
    localStorage.removeItem(DIRECT_MEDIA_PIP_SCOPE_KEY)
    const store = useDirectMedia()
    store.peers = { [ROOM]: PEER }
    store.roomStates = { [ROOM]: peerState() }
    store.activeRoomId = ROOM
    store.explicitAudioOnly = true
    store.micOn = true
    store.watching = true
    store.surfaces = [ROOM]

    // 1. 私聊顶栏常驻醒目绿色「语音通话中 · 静音 · 挂断」胶囊条（无孤立尾点，竖线分隔）
    const topbar = mount(DirectMediaTopbarControls, { props: { roomId: ROOM, peer: PEER, visible: true } })
    await flushPromises()
    const audioBar = topbar.get('[data-testid="dm-audio-only-bar"]')
    expect(audioBar.text()).toContain('语音通话中')
    expect(audioBar.text()).toContain('静音')
    expect(audioBar.text()).toContain('挂断')
    expect(audioBar.find('.dm-audio-pill-divider').exists()).toBe(true)
    expect(audioBar.find('.dm-audio-pill-sep').exists()).toBe(false)
    // 静音状态无尾部孤立「·」
    store.micOn = false
    await flushPromises()
    expect(audioBar.get('.dm-audio-pill-status').text()).toBe('语音通话中 · 已静音')
    const stopAll = vi.spyOn(store, 'stopAll').mockResolvedValue()
    await topbar.get('[data-testid="dm-audio-bar-hangup"]').trigger('click')
    expect(stopAll).toHaveBeenCalledWith('user')
    stopAll.mockRestore()
    topbar.unmount()

    // 2. 私聊页激活时双静音提示去重 + 措辞统一：伴随横幅展示，浮窗不重复渲染；离页后由浮窗内展示
    store.surfaces = [ROOM]
    store.layoutMode = 'corner'
    store.micOn = false
    store.mutedSpeechHint = true
    store.pipMinimized = false
    const audioComp = mount(DirectMediaCompanionBar, { props: { roomId: ROOM, peerName: PEER.name } })
    const pip = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()
    expect(audioComp.get('[data-testid="dm-muted-hint"]').text()).toContain('你当前处于静音状态 · 点击开麦')
    expect(pip.find('[data-testid="dm-pip-muted-hint"]').exists()).toBe(false)

    // 纯语音无视频展开浮窗：第 4 枚全屏按钮为明确禁用弱化态并提供清晰提示，点击不触发跳转
    const fsBtn = pip.get('[data-testid="dm-pip-fullscreen"]')
    expect(fsBtn.attributes('aria-disabled')).toBe('true')
    expect(fsBtn.classes()).toContain('is-disabled')
    expect(fsBtn.attributes('title')).toBe('开启视频或共享后可全屏')
    await fsBtn.trigger('click')
    expect(push).not.toHaveBeenCalled()

    // 切离私聊页后：由浮窗展示柔和圆形首字头像占位与统一措辞静音开口提醒
    store.surfaces = []
    await flushPromises()
    const placeholder = pip.get('[data-testid="dm-pip-audio-placeholder"]')
    expect(placeholder.text()).toContain('娃')
    expect(pip.get('[data-testid="dm-pip-muted-hint"]').text()).toContain('你当前处于静音状态 · 点击开麦')
    audioComp.unmount()
    pip.unmount()

    // 3. 伴随栏无视频流时右卡「我」头像占位补齐首字，与左卡「娃」对称；设置弹窗含 scope 切换与浏览器轻提示
    engageLocally(store, { peerCamera: true })
    store.explicitAudioOnly = false
    store.localCamera = null
    store.remoteCamera = null
    store.surfaces = [ROOM]
    store.layoutMode = 'docked'
    vi.spyOn(store, 'refreshDevices').mockResolvedValue()
    vi.spyOn(store, 'refreshMicrophoneAccess').mockResolvedValue()
    const comp = mount(DirectMediaCompanionBar, { props: { roomId: ROOM, peerName: PEER.name }, attachTo: document.body })
    await flushPromises()
    expect(comp.get('[data-testid="dm-peer-tile"] .dm-video-avatar').text()).toBe('娃')
    expect(comp.get('[data-testid="dm-mine-tile"] .dm-video-avatar').text()).toBe('我')
    store.devicePanelOpen = true
    await flushPromises()
    const scopeSetting = document.querySelector('[data-testid="dm-scope-setting"]') as HTMLElement
    expect(scopeSetting).not.toBeNull()
    expect(document.querySelector('[data-testid="dm-scope-browser-hint"]')?.textContent).toContain('桌面客户端')
    ;(document.querySelector('[data-testid="dm-scope-always-on-top"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(store.pipScope).toBe('always-on-top')
    expect(localStorage.getItem(DIRECT_MEDIA_PIP_SCOPE_KEY)).toBe('always-on-top')
    comp.unmount()
    localStorage.removeItem(DIRECT_MEDIA_PIP_SCOPE_KEY)
  })

  it('L1 止血：伴随状态条 NAT 报错防截断、图标按钮防挤压、连接诊断 tooltip 向上弹出且移出立即隐藏、窄宽顶栏保护对端姓名', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const root = resolve(process.cwd(), 'src')
    const directMediaCss = readFileSync(resolve(root, 'components/chat/media/directMedia.css'), 'utf8')
    const linkStatusSource = readFileSync(resolve(root, 'components/chat/media/DirectMediaLinkStatus.vue'), 'utf8')
    const companionBarSource = readFileSync(resolve(root, 'components/chat/media/DirectMediaCompanionBar.vue'), 'utf8')
    const communicationCss = readFileSync(resolve(root, 'styles/communication.css'), 'utf8')
    const topbarSource = readFileSync(resolve(root, 'components/chat/media/DirectMediaTopbarControls.vue'), 'utf8')

    // 1. 图标按钮与控制按钮防压缩成扁椭圆
    expect(directMediaCss).toMatch(/\.dm-ui button\.dm-ctl\[type='button'\]\s*\{[^}]*flex-shrink:\s*0;/s)
    expect(directMediaCss).toMatch(/\.dm-ui button\.dm-ctl\.is-icon\[type='button'\]\s*\{[^}]*flex:\s*none;[^}]*width:\s*28px;[^}]*min-width:\s*28px;[^}]*height:\s*28px;/s)

    // 2. 窄宽私聊顶栏保护对端姓名不被挤成单字省略号
    expect(communicationCss).toMatch(/\.im-title-wrap\.is-direct-presence\s*\{[^}]*min-width:\s*112px;/s)
    expect(communicationCss).toMatch(/\.im-title-wrap\.is-direct-presence > button\.im-name\s*\{[^}]*flex:\s*0 0 auto;/s)
    expect(topbarSource).toMatch(/@container water-heading \(max-width:\s*860px\)/)

    // 3. 伴随状态条 NAT 穿透失败态：整行展开错误文案不截断，连接诊断使用受控向上 tooltip 且无原生 title
    expect(companionBarSource).toContain('.dm-companion-bar.has-link-alert')
    expect(linkStatusSource).toMatch(/\.dm-link\.is-nat-failed \.dm-link-text[\s\S]*white-space:\s*normal;/)

    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    store.connection = 'failed'
    store.diagnostics = {
      phase: 'failed',
      iceState: 'failed',
      signalingState: 'stable',
      localCandidates: { host: 2, srflx: 1, prflx: 0, relay: 0 },
      remoteCandidates: { host: 1, srflx: 0, prflx: 0, relay: 0 },
      stunConfigured: true,
      turnConfigured: false,
      iceFailed: true,
      selectedPair: null,
    }
    const wrapper = mount(DirectMediaCompanionBar, {
      props: { roomId: ROOM, peerName: PEER.name },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.get('.dm-companion-bar').classes()).toContain('has-link-alert')
    expect(wrapper.get('[data-testid="dm-link-text"]').text()).toBe(
      'NAT 穿透失败：当前网络受限或代理拦截，需中继服务 TURN',
    )

    const diagToggle = wrapper.get('[data-testid="dm-diag-toggle"]')
    expect(diagToggle.attributes('title')).toBeUndefined()
    expect(diagToggle.attributes('aria-label')).toBe('连接诊断')

    const tooltip = wrapper.get('[data-testid="dm-diag-tooltip"]')
    expect(tooltip.attributes('data-placement')).toBe('above')
    expect(tooltip.classes()).toContain('is-above')
    expect(tooltip.classes()).not.toContain('is-visible')

    // 悬停显示、移出立即隐藏
    await diagToggle.trigger('pointerenter')
    expect(tooltip.classes()).toContain('is-visible')
    await diagToggle.trigger('pointerleave')
    expect(tooltip.classes()).not.toContain('is-visible')

    // 聚焦显示、点击展开诊断弹窗时立即隐藏 tooltip
    await diagToggle.trigger('focus')
    expect(tooltip.classes()).toContain('is-visible')
    await diagToggle.trigger('click')
    await flushPromises()
    expect(tooltip.classes()).not.toContain('is-visible')
    expect(document.querySelector('[data-testid="dm-diag"]')).not.toBeNull()

    wrapper.unmount()

    // 4. DOM 悬浮小窗标题优先级与 Mac 原生 PipTitleResolver 对齐：观看远端屏幕时开摄像头不覆写看屏语义
    store.roomStates[ROOM] = {
      roomId: ROOM,
      iceServers: [],
      participants: [
        {
          sessionId: 'peer-s1',
          memberId: PEER.memberId,
          cameraOn: false,
          screenOn: true,
          audioOn: false,
          watching: true,
          updatedAt: Date.now(),
        },
      ],
    }
    store.cameraOn = true
    store.screenOn = false
    store.watching = true
    store.stageFloating = true
    store.pipMinimized = false
    const pip = mount(DirectMediaFloatingPip, { attachTo: document.body })
    await flushPromises()
    expect(pip.get('.dm-pip-title').text()).toBe('正在查看娃弟的屏幕 · 摄像头已开启')
    pip.unmount()
  })

  it('达芬奇后置抽检热修：nat-failed/failed 红点与左卡降级文案、reconnecting 琥珀黄点、紧凑占位底部安全区', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const root = resolve(process.cwd(), 'src')
    const videoSource = readFileSync(resolve(root, 'components/chat/media/DirectMediaVideo.vue'), 'utf8')
    const directMediaCss = readFileSync(resolve(root, 'components/chat/media/directMedia.css'), 'utf8')
    const linkStatusSource = readFileSync(resolve(root, 'components/chat/media/DirectMediaLinkStatus.vue'), 'utf8')

    // P0: 占位容器预留底部安全区与紧凑尺寸容器查询
    expect(videoSource).toContain('container: dm-video-card / size;')
    expect(videoSource).toMatch(/\.dm-video-placeholder\s*\{[^}]*padding:\s*6px 10px 28px;/s)
    expect(videoSource).toMatch(/@container dm-video-card \(max-height:\s*108px\) or \(max-width:\s*200px\)/)
    // P1: 语义红点/琥珀黄点样式
    expect(directMediaCss).toMatch(/\.dm-live-dot\.is-error\s*\{[^}]*--wao-dm-live-error/s)
    expect(directMediaCss).toMatch(/\.dm-live-dot\.is-reconnecting\s*\{[^}]*--wao-dm-live-reconnecting/s)
    // P2: 诊断上弹 tooltip 间距
    expect(linkStatusSource).toMatch(/\.dm-diag-tip\.is-above\s*\{[^}]*bottom:\s*calc\(100% \+ 4px\);/s)

    const store = useDirectMedia()
    engageLocally(store, { peerCamera: true })
    store.remoteCamera = null
    store.connection = 'failed'
    store.diagnostics = {
      phase: 'failed',
      iceState: 'failed',
      signalingState: 'stable',
      localCandidates: { host: 2, srflx: 1, prflx: 0, relay: 0 },
      remoteCandidates: { host: 1, srflx: 0, prflx: 0, relay: 0 },
      stunConfigured: true,
      turnConfigured: false,
      iceFailed: true,
      selectedPair: null,
    }
    const wrapper = mount(DirectMediaCompanionBar, {
      props: { roomId: ROOM, peerName: PEER.name },
      attachTo: document.body,
    })
    await flushPromises()

    // nat-failed: 红点 + 左卡降级为「连接失败」
    const dot = wrapper.get('[data-testid="dm-companion-live-dot"]')
    expect(dot.classes()).toContain('is-error')
    expect(dot.attributes('data-state')).toBe('error')
    expect(wrapper.get('[data-testid="dm-peer-tile"] .dm-video-wait').text()).toBe('连接失败')

    // failed（非 nat-failed）同样红点 + 「连接失败」
    store.diagnostics = { ...store.diagnostics, iceFailed: false }
    await flushPromises()
    expect(dot.classes()).toContain('is-error')
    expect(wrapper.get('[data-testid="dm-peer-tile"] .dm-video-wait').text()).toBe('连接失败')

    // reconnecting: 琥珀黄点 + 「重新连接中…」
    store.connection = 'reconnecting'
    store.diagnostics = { ...store.diagnostics, phase: 'ice', iceState: 'checking', iceFailed: false }
    await flushPromises()
    expect(dot.classes()).toContain('is-reconnecting')
    expect(dot.classes()).not.toContain('is-error')
    expect(dot.attributes('data-state')).toBe('reconnecting')
    expect(wrapper.get('[data-testid="dm-peer-tile"] .dm-video-wait').text()).toBe('重新连接中…')

    // connected: 恢复绿点与默认占位文案
    store.connection = 'connected'
    await flushPromises()
    expect(dot.classes()).not.toContain('is-error')
    expect(dot.classes()).not.toContain('is-reconnecting')
    expect(dot.attributes('data-state')).toBe('live')
    expect(wrapper.get('[data-testid="dm-peer-tile"] .dm-video-wait').text()).toBe('正在接通画面…')

    wrapper.unmount()
  })

  it('关闭摄像头与挂断彻底解耦：屏幕共享底栏/伴随控制栏/顶栏/浮窗关闭摄像头保持通话并切为「开启摄像头」，显式挂断才调用 stopAll', async () => {
    const store = useDirectMedia()
    // 1. 报障场景：对方共享屏幕 + 摄像头 + 语音，本端开摄像头且静音
    store.peers = { [ROOM]: PEER }
    store.roomStates = { [ROOM]: peerState({ cameraOn: true, screenOn: true, audioOn: true, watching: true }) }
    store.activeRoomId = ROOM
    store.cameraOn = true
    store.micOn = false
    store.watching = true
    store.surfaces = [ROOM]

    const stopAllSpy = vi.spyOn(store, 'stopAll').mockResolvedValue()
    const startCameraSpy = vi.spyOn(store, 'startCamera').mockResolvedValue()
    const stage = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })
    await flushPromises()

    const stageCamBtn = stage.get('[data-testid="dm-stage-camera"]')
    expect(stageCamBtn.text()).toContain('关闭摄像头')
    await stageCamBtn.trigger('click')
    await flushPromises()
    // 仅关闭本地摄像头，绝不触发 stopAll，舞台与开麦按钮维持存活且按钮切为「开启摄像头」
    expect(store.cameraOn).toBe(false)
    expect(store.engaged).toBe(true)
    expect(stopAllSpy).not.toHaveBeenCalled()
    expect(stage.get('[data-testid="dm-stage-camera"]').text()).toContain('开启摄像头')
    expect(stage.find('[data-testid="dm-stage-mic"]').exists()).toBe(true)
    // 再次点击可重新开启摄像头
    await stage.get('[data-testid="dm-stage-camera"]').trigger('click')
    expect(startCameraSpy).toHaveBeenCalledWith(ROOM, PEER)
    // 显式点击「退出观看」才调用 stopAll('user')
    await stage.get('[data-testid="dm-stage-hangup"]').trigger('click')
    expect(stopAllSpy).toHaveBeenCalledWith('user')
    stage.unmount()

    // 2. 伴随控制栏（双摄像头通话）：关闭摄像头保留对方画面并切为「开启摄像头」，独立「挂断」按钮调用 stopAll
    stopAllSpy.mockClear()
    startCameraSpy.mockClear()
    store.roomStates = { [ROOM]: peerState({ cameraOn: true, screenOn: false, audioOn: true, watching: true }) }
    store.cameraOn = true
    store.micOn = true
    const comp = mount(DirectMediaCompanionBar, { props: { roomId: ROOM, peerName: PEER.name, peer: PEER } })
    await flushPromises()
    expect(comp.get('[data-testid="dm-stop-camera"]').text()).toContain('关闭摄像头')
    await comp.get('[data-testid="dm-stop-camera"]').trigger('click')
    await flushPromises()
    expect(store.cameraOn).toBe(false)
    expect(store.micOn).toBe(true)
    expect(stopAllSpy).not.toHaveBeenCalled()
    expect(comp.find('[data-testid="dm-companion"]').exists()).toBe(true)
    expect(comp.get('[data-testid="dm-stop-camera"]').text()).toContain('开启摄像头')
    await comp.get('[data-testid="dm-stop-camera"]').trigger('click')
    expect(startCameraSpy).toHaveBeenCalledWith(ROOM, PEER)
    await comp.get('[data-testid="dm-hangup"]').trigger('click')
    expect(stopAllSpy).toHaveBeenCalledWith('user')
    comp.unmount()

    // 3. 双方语音通话中关闭最后一个摄像头（无远端视频/屏幕）：顶栏展示语音通话中胶囊与显式挂断
    stopAllSpy.mockClear()
    store.roomStates = { [ROOM]: peerState({ cameraOn: false, screenOn: false, audioOn: true, watching: true }) }
    store.cameraOn = false
    store.micOn = true
    store.explicitAudioOnly = false
    const topbar = mount(DirectMediaTopbarControls, { props: { roomId: ROOM, peer: PEER, visible: true } })
    await flushPromises()
    expect(topbar.find('[data-testid="dm-audio-only-bar"]').exists()).toBe(true)
    await topbar.get('[data-testid="dm-audio-bar-hangup"]').trigger('click')
    expect(stopAllSpy).toHaveBeenCalledWith('user')
    topbar.unmount()
  })
})
