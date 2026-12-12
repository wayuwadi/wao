import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { musicProgress } from '@/api/neteaseMusic'
import MusicPanel from '@/components/nav/MusicPanel.vue'

const mountPlayer = () => mount(MusicPanel, { props: { compact: false } })
const song = { open: true, title: '晚风', artist: '示例', playing: true, time: '01:05 / 03:15' }

afterEach(() => {
  delete window.waoMusic
  vi.useRealTimers()
})

it('网页版直接打开独立的网易播放器，无需本机配置', () => {
  const view = mountPlayer()
  const link = view.get('a')
  expect(link.attributes('href')).toBe('https://music.163.com/')
  expect(link.attributes('target')).toBe('_blank')
  expect(link.attributes('rel')).toContain('noopener')
  expect(view.text()).not.toContain('终端')
  view.unmount()
})

it('按需打开，等待扫码时不显示假曲目或假进度，选歌后显示正在播放的信息', async () => {
  vi.useFakeTimers()
  const host = vi.fn().mockResolvedValueOnce({ open: true, needsLogin: true }).mockResolvedValue(song)
  window.waoMusic = host
  const view = mountPlayer()
  expect(host).not.toHaveBeenCalled()
  await view.get('.entry').trigger('click')
  await flushPromises()
  expect(host).toHaveBeenCalledWith({ op: 'open' })
  expect(view.text()).toContain('扫码登录')
  expect(view.find('.controls').exists()).toBe(false)
  await vi.advanceTimersByTimeAsync(350)
  expect(host).toHaveBeenLastCalledWith({ op: 'status' })
  expect(view.text()).toContain('晚风')
  expect(view.text()).toContain('示例')
  expect(view.text()).toContain('01:05 / 03:15')
  await view.setProps({ compact: true })
  expect(view.find('[aria-label="暂停"]').exists()).toBe(true)
  view.unmount()
  await vi.advanceTimersByTimeAsync(5000)
  expect(host).toHaveBeenCalledTimes(2)
})

it('切歌、暂停、继续和关闭使用同一播放器，关闭后停止检测', async () => {
  vi.useFakeTimers()
  const host = vi.fn().mockResolvedValue(song)
  window.waoMusic = host
  const view = mountPlayer()
  await view.get('.entry').trigger('click')
  await flushPromises()
  for (const [label, op] of [['上一首','prev'],['下一首','next'],['暂停','toggle'],['播放','toggle'],['停止并关闭播放器','close']]) {
    if (label === '暂停') host.mockResolvedValueOnce({ ...song, playing: false })
    if (op === 'close') host.mockResolvedValueOnce({ open: false })
    await view.get(`[aria-label="${label}"]`).trigger('click')
    await flushPromises()
    expect(host).toHaveBeenLastCalledWith({ op })
  }
  await vi.advanceTimersByTimeAsync(5000)
  expect(host).toHaveBeenCalledTimes(6)
  expect(view.text()).not.toContain('晚风')
  view.unmount()
})

it('迟到的进度不能让已关闭的播放器重新出现', async () => {
  vi.useFakeTimers()
  let resolve!: (v: unknown) => void
  const host = vi.fn().mockResolvedValueOnce(song)
    .mockReturnValueOnce(new Promise(r => { resolve = r }))
    .mockResolvedValueOnce({ open: false })
  window.waoMusic = host
  const view = mountPlayer()
  await view.get('.entry').trigger('click')
  await vi.advanceTimersByTimeAsync(400)
  await view.get('[aria-label="停止并关闭播放器"]').trigger('click')
  resolve(song)
  await flushPromises()
  expect(view.find('.controls').exists()).toBe(false)
  view.unmount()
})

it('进度不超过总时长', () => {
  expect(musicProgress('01:05 / 02:10')).toBe(50)
  expect(musicProgress('00:00 / 00:00')).toBe(0)
  expect(musicProgress('加载中')).toBe(0)
  expect(musicProgress('01:10 / 00:59')).toBe(100)
})
