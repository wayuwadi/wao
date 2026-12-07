import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { installDrawingZoom } from '@/utils/drawingZoom'

function setup() {
  const state = { zoom: { value: 0.11 }, width: 1000, height: 800, offsetLeft: 20, offsetTop: 30,
    scrollX: 0, scrollY: 0, shouldCacheIgnoreZoom: false }
  const updateScene = vi.fn(({ appState }) => Object.assign(state, appState))
  const host = document.createElement('div')
  host.innerHTML = '<button class="zoom-in-button zoom-button"><span>+</span></button><canvas></canvas>'
  const dispose = installDrawingZoom(host, { getAppState: () => state, updateScene } as unknown as ExcalidrawImperativeAPI)
  return { state, updateScene, dispose, button: host.querySelector('span')!, canvas: host.querySelector('canvas')! }
}

beforeEach(() => vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] }))
afterEach(() => { vi.useRealTimers() })

it('连续点击累积目标比例，中心不漂移，停下只清晰重绘一次', () => {
  const { button, state, updateScene, dispose } = setup()
  button.click()
  button.click()
  vi.advanceTimersByTime(48)
  expect(state.zoom.value).toBeGreaterThan(0.11)
  expect(state.zoom.value).toBeLessThan(0.31)
  expect(state.shouldCacheIgnoreZoom).toBe(true)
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
  expect(updateScene).toHaveBeenCalledTimes(1)
  expect(state.zoom.value).toBeCloseTo(0.41)
  expect(200 / state.zoom.value - state.scrollY).toBeCloseTo(200 / 0.11)
  wheel()
  dispose()
  vi.advanceTimersByTime(500)
  expect(updateScene).toHaveBeenCalledTimes(1)
  expect(wheel()).toBe(true)
})
