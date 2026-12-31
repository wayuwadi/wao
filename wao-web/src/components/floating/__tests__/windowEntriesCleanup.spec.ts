import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, onUnmounted } from 'vue'

const mocks = vi.hoisted(() => {
  const drawingBridge = {
    context: vi.fn(),
    adapter: vi.fn(),
    capture: vi.fn(),
    signal: vi.fn(),
    close: vi.fn(),
  }
  const quickNoteBridge = {
    context: vi.fn(),
    close: vi.fn(),
  }
  const floatingBridge = {
    context: vi.fn(),
    adapter: vi.fn(),
    signal: vi.fn(),
    close: vi.fn(),
  }
  const drawingUnmountSpy = vi.fn()
  const quickNoteUnmountSpy = vi.fn()
  const floatingUnmountSpy = vi.fn()
  const drawingEditorCloseActive = vi.fn(() => false)
  const drawingPrepareWindowMove = vi.fn(async () => {})

  return {
    drawingBridge,
    quickNoteBridge,
    floatingBridge,
    drawingUnmountSpy,
    quickNoteUnmountSpy,
    floatingUnmountSpy,
    drawingEditorCloseActive,
    drawingPrepareWindowMove,
  }
})

vi.mock('remixicon/fonts/remixicon.css', () => ({}))
vi.mock('@/styles/tokens.css', () => ({}))
vi.mock('@/styles/action-icons.css', () => ({}))
vi.mock('@/assets/base.css', () => ({}))

vi.mock('@/config/actionIcons', () => ({
  applyPersonalActionIcons: vi.fn(),
}))

vi.mock('@/utils/noteDraftStorage', () => ({
  prepareNoteDraftStorage: vi.fn(async () => {}),
}))

vi.mock('@/components/ui/MarkdownEditor.vue', () => ({
  default: defineComponent({ name: 'MockMarkdownEditor', render: () => h('div') }),
}))

vi.mock('@/components/ui/ToastHost.vue', () => ({
  default: defineComponent({ name: 'MockToastHost', render: () => h('div') }),
}))

vi.mock('@/components/ui/ConfirmActionHost.vue', () => ({
  default: defineComponent({ name: 'MockConfirmActionHost', render: () => h('div') }),
}))

vi.mock('@/views/DrawingsGalleryView.vue', () => ({
  default: defineComponent({
    name: 'MockDrawingsGalleryView',
    setup(_, { expose }) {
      expose({
        prepareWindowMove: mocks.drawingPrepareWindowMove,
        closeActiveDrawing: mocks.drawingEditorCloseActive,
      })
      onUnmounted(() => {
        mocks.drawingUnmountSpy()
      })
      return () => h('div', { 'data-testid': 'mock-drawings-gallery' })
    },
  }),
}))

vi.mock('@/components/notes/QuickNoteWindow.vue', () => ({
  default: defineComponent({
    name: 'MockQuickNoteWindow',
    setup(_, { expose }) {
      expose({
        saveForUpgrade: vi.fn(async () => true),
        flushDraft: vi.fn(async () => true),
      })
      onUnmounted(() => {
        mocks.quickNoteUnmountSpy()
      })
      return () => h('div', { 'data-testid': 'mock-quick-note' })
    },
  }),
}))

vi.mock('@/components/floating/FloatingModuleShell.vue', () => ({
  default: defineComponent({
    name: 'MockFloatingModuleShell',
    setup() {
      onUnmounted(() => {
        mocks.floatingUnmountSpy()
      })
      return () => h('div', { 'data-testid': 'mock-floating-shell' })
    },
  }),
}))

vi.mock('@/components/drawings/drawingWindowBridge', () => ({
  connectDrawingWindow: vi.fn(() => mocks.drawingBridge),
}))

vi.mock('@/components/notes/quickNoteBridge', () => ({
  connectQuickNote: vi.fn(() => mocks.quickNoteBridge),
}))

vi.mock('@/components/floating/floatingModuleBridge', () => ({
  connectFloatingModuleWindow: vi.fn(() => mocks.floatingBridge),
}))

vi.mock('@/stores/preferences', () => ({
  usePreferenceStore: vi.fn(() => ({
    noteAiDefaults: null,
    prepareForMember: vi.fn(),
    load: vi.fn(async () => {}),
  })),
}))

vi.mock('@/stores/data', () => ({
  useDataStore: vi.fn(() => ({
    apiLive: false,
    reloadVault: vi.fn(async () => {}),
    hydrate: vi.fn(async () => {}),
  })),
}))

import { mountDrawingWindow } from '@/components/drawings/drawingWindowEntry'
import { mountQuickNote } from '@/components/notes/quickNoteEntry'
import { mountFloatingModuleWindow } from '@/components/floating/floatingModuleEntry'

const sampleMember = {
  id: 'm1',
  name: '测试成员',
  shortName: '测',
  role: 'member',
  avatarColor: '#3b82f6',
  email: 'test@example.com',
}

describe('independent floating window entries cleanup on pagehide', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>'
    document.body.inert = false
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.waoTheme
    delete document.documentElement.dataset.waoTime
    vi.clearAllMocks()

    mocks.drawingBridge.context.mockResolvedValue({
      accountId: 'acc-1',
      member: sampleMember,
      drawing: 'd-1',
    })
    mocks.drawingBridge.close.mockImplementation(() => {})

    mocks.quickNoteBridge.context.mockResolvedValue({
      accountId: 'acc-1',
      member: sampleMember,
      defaults: {},
      theme: 'light',
    })
    mocks.quickNoteBridge.close.mockImplementation(() => {})

    mocks.floatingBridge.context.mockResolvedValue({
      accountId: 'acc-1',
      member: sampleMember,
      theme: 'light',
      waoTimeCyber: false,
      floating: true,
    })
    mocks.floatingBridge.close.mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    document.body.inert = false
  })

  it('drawingWindowEntry removes custom window listeners, unmounts app, and closes bridge idempotently on pagehide', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    mocks.drawingBridge.close.mockImplementation(() => {
      throw new Error('drawing bridge close boom')
    })

    await mountDrawingWindow('tok-drawing', vi.fn())
    expect(document.querySelector('[data-testid="mock-drawings-gallery"]')).not.toBeNull()

    const closeTabCall = addSpy.mock.calls.find(([type]) => type === 'wao-close-active-tab')
    const dockCall = addSpy.mock.calls.find(([type]) => type === 'wao-dock-drawings')
    const pagehideCall = addSpy.mock.calls.find(([type]) => type === 'pagehide')

    expect(closeTabCall).toBeDefined()
    expect(dockCall).toBeDefined()
    expect(pagehideCall).toBeDefined()

    const closeTabListener = closeTabCall![1] as EventListener
    const dockListener = dockCall![1] as EventListener
    const pagehideListener = pagehideCall![1] as EventListener

    // Dispatch pagehide and verify paired listener removal + unmount + exception-safe bridge.close
    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow()
    expect(document.querySelector('[data-testid="mock-drawings-gallery"]')).toBeNull()

    expect(removeSpy).toHaveBeenCalledWith('wao-close-active-tab', closeTabListener)
    expect(removeSpy).toHaveBeenCalledWith('wao-dock-drawings', dockListener)
    expect(mocks.drawingUnmountSpy).toHaveBeenCalledTimes(1)
    expect(mocks.drawingBridge.close).toHaveBeenCalledTimes(1)

    // Idempotency: invoking pagehide listener again does nothing
    expect(() => pagehideListener(new Event('pagehide'))).not.toThrow()
    expect(mocks.drawingUnmountSpy).toHaveBeenCalledTimes(1)
    expect(mocks.drawingBridge.close).toHaveBeenCalledTimes(1)

    // Custom events after pagehide no longer invoke dock/closeActiveDrawing
    mocks.drawingBridge.signal.mockClear()
    mocks.drawingEditorCloseActive.mockClear()
    window.dispatchEvent(new Event('wao-close-active-tab'))
    window.dispatchEvent(new Event('wao-dock-drawings'))
    expect(mocks.drawingEditorCloseActive).not.toHaveBeenCalled()
    expect(mocks.drawingBridge.signal).not.toHaveBeenCalled()
  })

  it('quickNoteEntry unmounts app and closes bridge idempotently and safely on pagehide', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    mocks.quickNoteBridge.close.mockImplementation(() => {
      throw new Error('quick-note bridge close boom')
    })

    await mountQuickNote('tok-qn', vi.fn(async () => {}), vi.fn())
    expect(document.querySelector('[data-testid="mock-quick-note"]')).not.toBeNull()

    const pagehideCall = addSpy.mock.calls.find(([type]) => type === 'pagehide')
    expect(pagehideCall).toBeDefined()
    const pagehideListener = pagehideCall![1] as EventListener

    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow()
    expect(document.querySelector('[data-testid="mock-quick-note"]')).toBeNull()
    expect(mocks.quickNoteUnmountSpy).toHaveBeenCalledTimes(1)
    expect(mocks.quickNoteBridge.close).toHaveBeenCalledTimes(1)

    // Idempotency: calling cleanup again must not re-run unmount or bridge.close
    expect(() => pagehideListener(new Event('pagehide'))).not.toThrow()
    expect(mocks.quickNoteUnmountSpy).toHaveBeenCalledTimes(1)
    expect(mocks.quickNoteBridge.close).toHaveBeenCalledTimes(1)
  })

  it('floatingModuleEntry removes appearance/storage listeners, unmounts app, and closes bridge idempotently and safely on pagehide', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    mocks.floatingBridge.close.mockImplementation(() => {
      throw new Error('floating bridge close boom')
    })

    await mountFloatingModuleWindow('todo', 'tok-float', vi.fn())
    expect(document.querySelector('[data-testid="mock-floating-shell"]')).not.toBeNull()

    const appearanceCall = addSpy.mock.calls.find(([type]) => type === 'wao-appearance-sync')
    const storageCall = addSpy.mock.calls.find(([type]) => type === 'storage')
    const pagehideCall = addSpy.mock.calls.find(([type]) => type === 'pagehide')

    expect(appearanceCall).toBeDefined()
    expect(storageCall).toBeDefined()
    expect(pagehideCall).toBeDefined()

    const appearanceListener = appearanceCall![1] as EventListener
    const storageListener = storageCall![1] as EventListener
    const pagehideListener = pagehideCall![1] as EventListener

    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow()
    expect(document.querySelector('[data-testid="mock-floating-shell"]')).toBeNull()

    expect(removeSpy).toHaveBeenCalledWith('wao-appearance-sync', appearanceListener)
    expect(removeSpy).toHaveBeenCalledWith('storage', storageListener)
    expect(mocks.floatingUnmountSpy).toHaveBeenCalledTimes(1)
    expect(mocks.floatingBridge.close).toHaveBeenCalledTimes(1)

    // Idempotency: calling cleanup again must not re-run unmount or bridge.close
    expect(() => pagehideListener(new Event('pagehide'))).not.toThrow()
    expect(mocks.floatingUnmountSpy).toHaveBeenCalledTimes(1)
    expect(mocks.floatingBridge.close).toHaveBeenCalledTimes(1)

    // Appearance events after pagehide no longer mutate theme
    document.documentElement.dataset.theme = 'light'
    window.dispatchEvent(new CustomEvent('wao-appearance-sync', { detail: { theme: 'dark' } }))
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
