import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { installDrawingZoom } from '@/utils/drawingZoom'

function setup() {
  const state = { zoom: { value: 0.11 }, width: 1000, height: 800, offsetLeft: 20, offsetTop: 30,
    scrollX: 0, scrollY: 0, shouldCacheIgnoreZoom: false }
  const updateScene = vi.fn(({ appState }) => Object.assign(state, appState))
  const host = document.createElement('div')
  host.innerHTML = '<button class="zoom-in-button zoom-button"><span>+</span></button><canvas class="excalidraw__canvas static"></canvas><canvas class="excalidraw__canvas interactive"></canvas>'
  const dispose = installDrawingZoom(host, { getAppState: () => state, updateScene } as unknown as ExcalidrawImperativeAPI)
  return { state, updateScene, dispose, button: host.querySelector('span')!, canvas: host.querySelector<HTMLCanvasElement>('canvas.interactive')!, layer: host.querySelector('canvas.static') as HTMLCanvasElement }
}

beforeEach(() => vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] }))
afterEach(() => { vi.useRealTimers() })

it('连续点击累积目标比例，中心不漂移，停下只清晰重绘一次', () => {
  const { layer, button, state, updateScene, dispose } = setup()
  button.click()
  button.click()
  vi.advanceTimersByTime(48)
  expect(updateScene).not.toHaveBeenCalled()
  expect(layer.style.transform).toContain('scale(')
  button.click()
  vi.advanceTimersByTime(400)
  expect(state.zoom.value).toBeCloseTo(0.41)
  expect(500 / state.zoom.value - state.scrollX).toBeCloseTo(500 / 0.11)
  expect(updateScene.mock.calls.filter(([s]) => !s.appState.shouldCacheIgnoreZoom)).toHaveLength(1)
  expect(updateScene.mock.calls.every(([s]) => Object.keys(s).join() === 'appState')).toBe(true)
  dispose()
})

it('一帧内只提交一次滚轮缩放，保留光标锚点，卸载停止更新', () => {
  const { canvas, state, updateScene, dispose } = setup()
  const wheel = () => canvas.dispatchEvent(new WheelEvent('wheel', {
    ctrlKey: true, deltaY: -1, clientX: 120, clientY: 230, bubbles: true, cancelable: true,
  }))
  for (let i = 0; i < 30; i++) expect(wheel()).toBe(false)
  vi.advanceTimersByTime(17)
  expect(updateScene).not.toHaveBeenCalled()
  vi.advanceTimersByTime(100)
  expect(updateScene).toHaveBeenCalledTimes(1)
  expect(state.zoom.value).toBeCloseTo(0.41)
  expect(200 / state.zoom.value - state.scrollY).toBeCloseTo(200 / 0.11)
  wheel()
  dispose()
  vi.advanceTimersByTime(500)
  expect(updateScene).toHaveBeenCalledTimes(1)
  expect(wheel()).toBe(true)
})

it('Mac 连续捏合的每一帧都不触发编辑器更新，结束后只重绘一次', () => {
  const { canvas, layer, state, updateScene, dispose } = setup()
  const send = (type: string, scale: number) => canvas.dispatchEvent(Object.assign(
    new MouseEvent(type, { clientX: 120, clientY: 230, bubbles: true, cancelable: true }), { scale }))
  expect(send('gesturestart', 1)).toBe(false)
  for (let i = 1; i <= 60; i++) {
    send('gesturechange', 1 + i / 60)
    vi.advanceTimersByTime(16)
  }
  expect(updateScene).not.toHaveBeenCalled()
  expect(layer.style.transform).toContain('scale(2)')
  send('gestureend', 2)
  expect(layer.style.transform).toBe('')
  expect(canvas.style.opacity).toBe('')
  expect(updateScene).toHaveBeenCalledTimes(1)
  expect(state.zoom.value).toBeCloseTo(0.22)
  expect(100 / state.zoom.value - state.scrollX).toBeCloseTo(100 / 0.11)
  dispose()
})

it('页面层和画布同帧缩放，保留编辑器定位并在结束后清理临时变换', () => {
  const { layer, button, updateScene, dispose } = setup()
  const page = document.createElement('div')
  page.className = 'excalidraw__embeddable-container'
  page.style.transform = 'translate(50px, 80px) scale(0.11)'
  layer.after(page)
  button.click()
  vi.advanceTimersByTime(20)
  expect(Number(page.style.scale)).toBeCloseTo(.21 / .11)
  expect(page.style.translate).toContain('px')
  vi.advanceTimersByTime(180)
  expect(page.style.translate).toBe('')
  expect(page.style.scale).toBe('')
  expect(page.style.transform).toBe('translate(50px, 80px) scale(0.11)')
  expect(updateScene).toHaveBeenCalledTimes(1)
  dispose()
})

it('不把异常的触控板坐标传给编辑器', () => {
  const { canvas, updateScene, dispose } = setup()
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale: 2, clientX: NaN, clientY: 1 })
    canvas.dispatchEvent(e)
  }
  vi.advanceTimersByTime(1500)
  expect(updateScene).not.toHaveBeenCalled()
  dispose()
})
