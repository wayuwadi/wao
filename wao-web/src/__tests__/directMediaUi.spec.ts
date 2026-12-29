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
import { resolveDirectMediaPeer, useDirectMedia } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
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

  it('顶栏双入口 + 对方开启摄像头的非对称轻提示，无弹窗；可见时登记私聊页面', async () => {
    vi.mocked(api.readDirectMediaState).mockResolvedValue(peerState({ cameraOn: true, watching: true }))
    const store = useDirectMedia()
    const watchPeer = vi.spyOn(store, 'watchPeer').mockResolvedValue()
    const wrapper = mount(DirectMediaTopbarControls, { props: { roomId: ROOM, peer: PEER, visible: true } })
    await flushPromises()
    expect(store.surfaces).toEqual([ROOM])
    expect(wrapper.get('[data-testid="dm-topbar"]').attributes('data-tauri-drag-region')).toBe('false')
    expect(wrapper.get('[data-testid="dm-camera-toggle"]').text()).toContain('摄像头')
    expect(wrapper.get('[data-testid="dm-screen-toggle"]').text()).toContain('共享屏幕')
    const invite = wrapper.get('[data-testid="dm-invite-camera"]')
    expect(invite.text()).toContain('对方已开启摄像头')
    expect(invite.attributes('role')).toBe('status')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await invite.findAll('button')[0]!.trigger('click')
    expect(watchPeer).toHaveBeenCalledWith(ROOM, PEER)
    await wrapper.setProps({ visible: false })
    expect(store.surfaces).toEqual([])
    wrapper.unmount()
  })

  it('开启中的顶栏：摄像头绿灯「摄像头中」、共享红灯「共享中」，点击即停止', async () => {
    const store = useDirectMedia()
    engageLocally(store)
    store.screenOn = true
    const stopCamera = vi.spyOn(store, 'stopCamera').mockResolvedValue()
    const wrapper = mount(DirectMediaTopbarControls, { props: { roomId: ROOM, peer: PEER, visible: true } })
    await flushPromises()
    const camera = wrapper.get('[data-testid="dm-camera-toggle"]')
    expect(camera.attributes('aria-pressed')).toBe('true')
    expect(camera.text()).toContain('摄像头中')
    expect(camera.find('.dm-live-dot').exists()).toBe(true)
    const screen = wrapper.get('[data-testid="dm-screen-toggle"]')
    expect(screen.text()).toContain('共享中')
    expect(screen.find('.dm-live-dot.is-screen').exists()).toBe(true)
    await camera.trigger('click')
    expect(stopCamera).toHaveBeenCalled()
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
    expect(wrapper.get('[data-testid="dm-stage"]').classes()).toContain('is-immersive')
    await wrapper.get('[data-testid="dm-chat-drawer"]').trigger('click')
    expect(store.chatDrawerOpen).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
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
