import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as boardApi from '@/api/board'
import * as conversationsApi from '@/api/conversations'
import DirectMediaScreenStage from '@/components/chat/media/DirectMediaScreenStage.vue'
import { clearToasts, runToastAction, useToastHost } from '@/composables/toast'
import { useDataStore } from '@/stores/data'
import {
  ANNOTATION_FADE_MS,
  ANNOTATION_HOLD_MS,
  ANNOTATION_LIFETIME_MS,
  ANNOTATION_MAX_POINTS,
  useDirectMedia,
} from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'
import { FakeStream, FakeTrack } from './directMediaFakes'

const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, currentRoute: { value: { name: 'communication', path: '/communication' } } }),
}))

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

const ROOM = 'room-wave6c'
const PEER = { memberId: 'bob', name: '娃弟' }

function setupScreenStage(owner: 'me' | 'peer') {
  const store = useDirectMedia()
  store.peers = { [ROOM]: PEER }
  store.roomStates = {
    [ROOM]: {
      roomId: ROOM,
      transportMode: 'livekit',
      participants: [
        {
          memberId: 'bob',
          sessionId: 'bob-s1',
          cameraOn: false,
          screenOn: owner === 'peer',
          audioOn: false,
          watching: true,
          updatedAt: 1,
        },
      ],
      iceServers: [],
    },
  }
  store.activeRoomId = ROOM
  store.screenOn = owner === 'me'
  store.watching = owner === 'peer'
  store.connection = 'connected'
  const fakeStream = new FakeStream([new FakeTrack('video', { label: 'screen' })]) as unknown as MediaStream
  if (owner === 'me') {
    store.localScreen = fakeStream
  } else {
    store.remoteScreen = fakeStream
  }
  return store
}

function mockVideoFrameReady(video: HTMLVideoElement, width = 1280, height = 720) {
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: width })
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: height })
  video.dispatchEvent(new Event('loadeddata'))
}

describe('Wave 6C：LiveKit 看屏协同临时白板批注与一键截帧', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    clearToasts()
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    push.mockClear()
  })

  afterEach(() => {
    useDirectMedia().$dispose()
    clearToasts()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('画笔/框选与激光笔互斥切换，关闭后恢复缩放平移，每条批注 4.2s 停留 + 0.8s 淡出自动清除', async () => {
    const store = setupScreenStage('peer')
    store.setStageZoom(125)
    const wrapper = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })

    const pointerBtn = wrapper.get('[data-testid="dm-pointer-toggle"]')
    const strokeBtn = wrapper.get('[data-testid="dm-annotate-stroke"]')
    const rectBtn = wrapper.get('[data-testid="dm-annotate-rect"]')
    const viewport = wrapper.get('[data-testid="dm-stage-main"]')

    // 初始关闭批注与激光笔：放大态允许拖拽平移
    expect(viewport.classes()).toContain('is-pannable')
    expect(strokeBtn.attributes('aria-pressed')).toBe('false')
    expect(rectBtn.attributes('aria-pressed')).toBe('false')

    // 开启激光笔 -> 再点画笔：互斥自动关闭激光笔，并禁用缩放拖拽
    await pointerBtn.trigger('click')
    expect(store.pointerEnabled).toBe(true)
    await strokeBtn.trigger('click')
    expect(store.pointerEnabled).toBe(false)
    expect(store.annotationTool).toBe('stroke')
    expect(strokeBtn.attributes('aria-pressed')).toBe('true')
    expect(viewport.classes()).not.toContain('is-pannable')
    expect(viewport.classes()).toContain('is-pointer-active')

    // 切换颜色并切至框选
    await wrapper.get('[data-testid="dm-annotate-color-coral"]').trigger('click')
    expect(store.annotationColor).toBe('coral')
    await rectBtn.trigger('click')
    expect(store.annotationTool).toBe('rect')
    expect(strokeBtn.attributes('aria-pressed')).toBe('false')
    expect(rectBtn.attributes('aria-pressed')).toBe('true')

    // 再次点击框选关闭 -> 恢复缩放拖拽平移
    await rectBtn.trigger('click')
    expect(store.annotationTool).toBe('none')
    expect(viewport.classes()).toContain('is-pannable')

    // 发送一条 80 点的画笔轨迹：自动抽稀 <= 60 点并渲染 SVG
    const densePoints: Array<[number, number]> = Array.from({ length: 80 }, (_, i) => [
      0.1 + 0.7 * (i / 79),
      0.2 + 0.5 * (i / 79),
    ])
    const sent = store.sendAnnotation('stroke', densePoints, 'amber')
    await flushPromises()
    expect(sent?.points.length).toBeLessThanOrEqual(ANNOTATION_MAX_POINTS)
    expect(wrapper.findAll('[data-testid="dm-annotation-item"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="dm-annotation-item"]').attributes('data-fading')).toBe('false')

    // 4.2s 后进入 0.8s 平滑淡出态
    vi.advanceTimersByTime(ANNOTATION_HOLD_MS)
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-annotation-item"]').attributes('data-fading')).toBe('true')

    // 再过 0.8s（总计 5.0s）自动移除
    vi.advanceTimersByTime(ANNOTATION_FADE_MS + 10)
    await flushPromises()
    expect(wrapper.findAll('[data-testid="dm-annotation-item"]')).toHaveLength(0)

    wrapper.unmount()
  })

  it('共享方「清空批注」即时清屏，「允许对方标注」关闭屏蔽远端批注，组件卸载清理全部 5s 定时器', async () => {
    const store = setupScreenStage('me')
    const wrapper = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })

    store.receiveAnnotationEvent({
      v: 1,
      id: 'remote-1',
      kind: 'rect',
      color: 'indigo',
      points: [[0.2, 0.2], [0.6, 0.6]],
      senderName: '娃弟',
      ts: Date.now(),
    })
    await flushPromises()
    expect(wrapper.findAll('[data-testid="dm-annotation-item"]')).toHaveLength(1)

    // 共享方点击「清空批注」
    await wrapper.get('[data-testid="dm-annotate-clear"]').trigger('click')
    await flushPromises()
    expect(store.annotations).toHaveLength(0)
    expect(wrapper.findAll('[data-testid="dm-annotation-item"]')).toHaveLength(0)

    // 关闭「允许对方标注」总开关 -> 屏蔽远端批注
    await wrapper.get('[data-testid="dm-allow-pointer-toggle"]').trigger('click')
    expect(store.allowRemotePointer).toBe(false)
    store.receiveAnnotationEvent({
      v: 1,
      id: 'remote-blocked',
      kind: 'stroke',
      color: 'coral',
      points: [[0.1, 0.1], [0.4, 0.4]],
      senderName: '娃弟',
      ts: Date.now(),
    })
    await flushPromises()
    expect(store.annotations).toHaveLength(0)

    // 重新允许后添加批注，然后卸载组件 -> 验证 onBeforeUnmount 完整清理定时器
    await wrapper.get('[data-testid="dm-allow-pointer-toggle"]').trigger('click')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    store.sendAnnotation('rect', [[0.15, 0.25], [0.55, 0.75]], 'amber')
    await flushPromises()
    expect(store.annotations).toHaveLength(1)

    wrapper.unmount()
    expect(store.annotations).toHaveLength(0)
    expect(clearTimeoutSpy).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(ANNOTATION_LIFETIME_MS + 100)
    expect(store.annotations).toHaveLength(0)
  })

  it('一键「截帧」：无活跃视频帧时禁用不报错；有帧时离屏 canvas 导出 PNG 并支持「发到当前私聊」与「存为小记附图」', async () => {
    setupScreenStage('peer')
    const data = useDataStore()
    const sendSpy = vi.spyOn(conversationsApi, 'send').mockResolvedValue(101)
    const uploadSpy = vi.spyOn(boardApi, 'apiUploadImage').mockResolvedValue({
      id: 'img-cap-1',
      name: 'wao-screen.png',
      size: '42 KB',
      time: '刚刚',
      from: '看屏截帧',
      url: '/api/images/img-cap-1',
      c1: '#11141c',
      c2: '#1b202b',
    })
    const addNoteSpy = vi.spyOn(data, 'addNote').mockResolvedValue('note-cap-1')

    const mockBlob = new Blob(['fake-png-bytes'], { type: 'image/png' })
    const drawImageSpy = vi.fn()
    const originalCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const el = originalCreateElement(tagName, options)
      if (tagName.toLowerCase() === 'canvas') {
        const canvas = el as HTMLCanvasElement
        canvas.getContext = vi.fn(() => ({ drawImage: drawImageSpy })) as unknown as typeof canvas.getContext
        canvas.toBlob = vi.fn((cb: BlobCallback) => cb(mockBlob))
      }
      return el
    }) as typeof document.createElement)

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:wao-capture-preview')
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    const wrapper = mount(DirectMediaScreenStage, {
      props: { roomId: ROOM, peerName: PEER.name },
      attachTo: document.body,
    })

    // 1. 无活跃视频帧时，截帧按钮禁用且点击不报错
    const captureBtn = wrapper.get('[data-testid="dm-capture-frame"]')
    expect((captureBtn.element as HTMLButtonElement).disabled).toBe(true)
    await captureBtn.trigger('click')
    expect(document.body.querySelector('[data-testid="dm-capture-popover"]')).toBeNull()

    // 2. 视频首帧到达后，截帧按钮启用，点击后离屏 canvas 导出 PNG 并打开浮卡
    const videoEl = wrapper.get('video').element as HTMLVideoElement
    mockVideoFrameReady(videoEl, 1280, 720)
    await flushPromises()
    expect((captureBtn.element as HTMLButtonElement).disabled).toBe(false)

    await captureBtn.trigger('click')
    await flushPromises()
    expect(drawImageSpy).toHaveBeenCalledWith(videoEl, 0, 0, 1280, 720)
    expect(createObjectUrlSpy).toHaveBeenCalledWith(mockBlob)
    const popover = document.body.querySelector('[data-testid="dm-capture-popover"]')
    expect(popover).not.toBeNull()
    expect(popover?.textContent).toMatch(/wao-screen-\d{8}-\d{6}\.png/)

    // 3. 输入备注并点击「发到当前私聊」
    const input = document.body.querySelector('[data-testid="dm-capture-note-input"]') as HTMLInputElement
    input.value = '这里接口超时需要排查'
    input.dispatchEvent(new Event('input'))
    await flushPromises()

    const sendChatBtn = document.body.querySelector('[data-testid="dm-capture-send-chat"]') as HTMLButtonElement
    sendChatBtn.click()
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledWith(
      ROOM,
      expect.objectContaining({ body: '这里接口超时需要排查' }),
      expect.any(File),
    )
    const sentFile = sendSpy.mock.calls[0]![2] as File
    expect(sentFile.name).toMatch(/^wao-screen-\d{8}-\d{6}\.png$/)
    expect(sentFile.type).toBe('image/png')
    expect(document.body.querySelector('[data-testid="dm-capture-popover"]')).toBeNull()
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:wao-capture-preview')

    // 4. 再次截帧并点击「存为小记附图」，验证 toast 附「去查看」跳转
    await captureBtn.trigger('click')
    await flushPromises()
    const saveNoteBtn = document.body.querySelector('[data-testid="dm-capture-save-note"]') as HTMLButtonElement
    saveNoteBtn.click()
    await flushPromises()

    expect(uploadSpy).toHaveBeenCalledWith(expect.any(File), '看屏截帧')
    expect(addNoteSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/images/img-cap-1'),
      expect.stringMatching(/^看屏截帧 · \d{2}-\d{2} \d{2}:\d{2}$/),
      undefined,
      undefined,
      ['看屏截帧'],
    )
    const toastHost = useToastHost()
    const noteToast = toastHost.items.find((item) => item.action?.label === '去查看')
    expect(noteToast).toBeTruthy()
    await runToastAction(noteToast!.id)
    expect(push).toHaveBeenCalledWith({ path: '/notes', query: { note: 'note-cap-1' } })

    wrapper.unmount()
  })

  it('Wave 6D 抛光：共享方「允许对方标注」使用 tinted 状态而非实心高亮，自由画笔徽标按包围盒 minY 锚定且截帧浮卡带轻背板', async () => {
    const store = setupScreenStage('me')
    store.screenSourceLabel = '整个屏幕 ·'
    const wrapper = mount(DirectMediaScreenStage, {
      props: { roomId: ROOM, peerName: PEER.name },
      attachTo: document.body,
    })

    // 1. 标题去掉末尾孤立分隔点
    expect(wrapper.get('.dm-stage-badge').text()).toBe('你正在共享：整个屏幕')

    // 2. 允许对方标注使用 dm-perm-toggle.is-enabled 而非 is-active（与画笔实心高亮区分）
    const permBtn = wrapper.get('[data-testid="dm-allow-pointer-toggle"]')
    expect(permBtn.classes()).toContain('dm-perm-toggle')
    expect(permBtn.classes()).toContain('is-enabled')
    expect(permBtn.classes()).not.toContain('is-active')
    expect(permBtn.find('.dm-perm-dot').exists()).toBe(true)

    await wrapper.get('[data-testid="dm-annotate-stroke"]').trigger('click')
    expect(wrapper.get('[data-testid="dm-annotate-stroke"]').classes()).toContain('is-active')

    // 3. 向上拱起的自由画笔：徽标按整条路径最小 Y（0.25）而非起点 Y（0.55）锚定
    store.sendAnnotation('stroke', [[0.2, 0.55], [0.35, 0.25], [0.5, 0.52]], 'amber')
    await flushPromises()
    const badgeStyle = wrapper.get('[data-testid="dm-annotation-badge"]').attributes('style') || ''
    expect(badgeStyle).toContain('top: 25%')
    expect(badgeStyle).not.toContain('55%')

    wrapper.unmount()
  })
})
