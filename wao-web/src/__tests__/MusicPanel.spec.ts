import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { musicTarget, setupCommand, type MusicItem } from '@/api/neteaseMusic'
import MusicPanel from '@/components/nav/MusicPanel.vue'

const mountPanel = () => mount(MusicPanel, { global: { stubs: { teleport: true } } })
const song: MusicItem = { kind: 'song', name: '晚风', id: 'a'.repeat(32), originalId: '12', artist: '示例' }

afterEach(() => {
  delete window.waoMusic
  vi.restoreAllMocks()
})

it('只提取官方歌曲和歌单的明文编号，移除参数和分享文本', () => {
  expect(musicTarget('分享 https://music.163.com/#/song?id=123&userid=77')).toBe('https://music.163.com/#/song?id=123')
  expect(musicTarget('https://y.music.163.com/m/playlist?id=456')).toBe('https://music.163.com/#/playlist?id=456')
  expect(musicTarget('https://music.163.com.fake.test/song?id=12')).toBe('')
  expect(musicTarget('https://music.163.com/song?id=xyz')).toBe('')
  expect(musicTarget('歌 & 曲')).toContain(encodeURIComponent('歌 & 曲'))
})

it('浏览器可回车打开歌曲，拒绝非官方链接并保留输入，Esc 退出', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const wrapper = mountPanel()
  const field = wrapper.get('input')
  await field.setValue('https://example.org')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.get('[role="alert"]').text()).toContain('完整链接')
  expect(field.element.value).toBe('https://example.org')
  expect(open).not.toHaveBeenCalled()
  await field.setValue('https://music.163.com/song?id=987')
  await wrapper.get('form').trigger('submit')
  expect(open).toHaveBeenCalledWith('https://music.163.com/#/song?id=987', '_blank', 'noopener,noreferrer')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(wrapper.emitted('close')).toHaveLength(1)
  wrapper.unmount()
})

it('按账号生成配置命令，拒绝异常目录名，配置后可以重试', async () => {
  expect(setupCommand({ status: 'login', key: '../x' })).toBe('')
  expect(setupCommand({ status: 'ready', key: 'a'.repeat(64) })).toContain('ncm-cli logout')
  const cli = vi.fn().mockResolvedValueOnce({ status: 'configure', key: 'a'.repeat(64) })
    .mockResolvedValue({ status: 'ready' })
  window.waoMusic = cli
  const wrapper = mountPanel()
  await flushPromises()
  expect(wrapper.get('code').text()).toContain('ncm-cli configure')
  expect(wrapper.get('code').text()).toContain('ncm-cli login')
  expect(wrapper.find('.controls').exists()).toBe(false)
  await wrapper.findAll('button').find(b => b.text() === '重新检测')!.trigger('click')
  await flushPromises()
  expect(wrapper.find('.controls').exists()).toBe(true)
  wrapper.unmount()
})

it('歌单查看、返回、整单播放和歌曲播放只发送必要编号', async () => {
  const list = { ...song, kind: 'playlist', name: '周末' }
  const cli = vi.fn().mockResolvedValueOnce({ status: 'ready' })
    .mockResolvedValueOnce({ status: 'ready', items: [list] })
    .mockResolvedValueOnce({ status: 'ready', items: [song, { ...song, id: '', name: '受限' }] })
    .mockResolvedValue({ status: 'ready' })
  window.waoMusic = cli
  const wrapper = mountPanel()
  await flushPromises()
  await wrapper.findAll('.sections button')[2]!.trigger('click')
  await flushPromises()
  expect(cli).toHaveBeenLastCalledWith({ op: 'created' })
  await wrapper.get('.name').trigger('click')
  await flushPromises()
  expect(cli).toHaveBeenLastCalledWith({ op: 'tracks', id: list.id, originalId: '12', kind: 'playlist' })
  expect(wrapper.get('[aria-label="播放受限"]').attributes('disabled')).toBeDefined()
  await wrapper.get('[aria-label="播放晚风"]').trigger('click')
  await flushPromises()
  expect(cli).toHaveBeenLastCalledWith({ op: 'play', id: song.id, originalId: '12', kind: 'song' })
  await wrapper.get('.heading button').trigger('click')
  await wrapper.get('[aria-label="播放周末"]').trigger('click')
  expect(cli).toHaveBeenLastCalledWith({ op: 'play', id: list.id, originalId: '12', kind: 'playlist' })
  wrapper.unmount()
})

it('搜索和播放防重入，失败保留列表，登录失效清空曲目', async () => {
  let resolve!: (response: unknown) => void
  const cli = vi.fn().mockResolvedValueOnce({ status: 'ready' })
    .mockReturnValueOnce(new Promise(r => { resolve = r }))
    .mockRejectedValueOnce('请求总量超限')
    .mockResolvedValueOnce({ status: 'login', key: 'b'.repeat(64) })
  window.waoMusic = cli
  const wrapper = mountPanel()
  await flushPromises()
  await wrapper.get('input').setValue(' 晚风 ')
  await wrapper.get('form').trigger('submit')
  await wrapper.get('form').trigger('submit')
  expect(cli).toHaveBeenCalledTimes(2)
  expect(cli).toHaveBeenLastCalledWith({ op: 'search', term: '晚风' })
  resolve({ status: 'ready', items: [song] })
  await flushPromises()
  await wrapper.get('[aria-label="暂停"]').trigger('click')
  await flushPromises()
  expect(cli).toHaveBeenLastCalledWith({ op: 'pause' })
  expect(wrapper.text()).toContain('请求总量超限')
  expect(wrapper.get('.name').text()).toContain('晚风')
  await wrapper.get('.sections button').trigger('click')
  await flushPromises()
  expect(cli).toHaveBeenLastCalledWith({ op: 'likes' })
  expect(wrapper.find('.track').exists()).toBe(false)
  expect(wrapper.text()).toContain('扫码授权')
  wrapper.unmount()
})

it('按需加载下一页歌单，打开歌单再返回仍保留列表', async () => {
  const list = { ...song, kind: 'playlist', name: '曲集' }
  const cli = vi.fn().mockResolvedValueOnce({ status: 'ready' })
    .mockResolvedValueOnce({ status: 'ready', items: [list], nextOffset: 100 })
    .mockResolvedValueOnce({ status: 'ready', items: [{ ...list, name: '曲集二', originalId: '34' }] })
    .mockResolvedValueOnce({ status: 'ready', items: [] })
  window.waoMusic = cli
  const wrapper = mountPanel()
  await flushPromises()
  await wrapper.findAll('.sections button')[3]!.trigger('click')
  await flushPromises()
  await wrapper.get('.results .wao-button').trigger('click')
  await flushPromises()
  expect(cli).toHaveBeenLastCalledWith({ op: 'collected', offset: 100 })
  expect(wrapper.findAll('.track')).toHaveLength(2)
  await wrapper.get('.name').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('暂无内容')
  await wrapper.get('.heading button').trigger('click')
  expect(wrapper.findAll('.track')).toHaveLength(2)
  wrapper.unmount()
})
