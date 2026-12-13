import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount, flushPromises } from '@vue/test-utils'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/conversations'
import RoomCall from '@/components/chat/RoomCall.vue'
import { useRoomCall } from '@/stores/roomCall'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'

const call = { id: 'r', title: '测试通话', video: true, people: [] }
const audio = { enabled: true, stop: vi.fn() }
const video = { enabled: true, stop: vi.fn() }
const stream = { getAudioTracks: () => [audio], getVideoTracks: () => [video], getTracks: () => [audio, video] }
const getUserMedia = vi.fn().mockResolvedValue(stream)
const dialog = HTMLDialogElement.prototype
const { show, showModal, close } = dialog

beforeEach(() => {
  setActivePinia(createPinia())
  useSessionStore().account = { accountId: 'a', member: { id: 'a' } } as AuthSession
  vi.spyOn(api, 'joinCall').mockResolvedValue({ endpoint: 'local', servers: [] })
  vi.spyOn(api, 'endCall').mockResolvedValue(undefined)
  vi.spyOn(api, 'callState').mockResolvedValue([])
  vi.spyOn(useConversations(), 'refresh').mockResolvedValue(undefined)
  vi.stubGlobal('RTCPeerConnection', class {})
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia }, onLine: true })
  dialog.show = dialog.showModal = function () { this.open = true }
  dialog.close = function () { this.open = false }
  audio.enabled = video.enabled = true
})
afterEach(() => {
  Object.assign(dialog, { show, showModal, close })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('通话绑定当前登录成员，不会被其他会话替换', () => {
  const calls = useRoomCall()
  calls.open(call)
  calls.mini = true
  calls.open({ ...call, id: 'other' })
  expect(calls.active?.id).toBe('r')
  useSessionStore().account = null
  expect(calls.active).toBeUndefined()
  expect(calls.mini).toBe(false)
})

it('等待接通时缩小、静音、关摄像头和恢复共用同一条媒体流，挂断只清理一次', async () => {
  const view = mount(RoomCall, { props: { ...call, mini: false } })
  await flushPromises()
  const original = view.get('video').element
  await view.get('[aria-label="缩小通话"]').trigger('click')
  expect(view.emitted('update:mini')).toEqual([[true]])
  await view.setProps({ mini: true })
  expect(view.get('dialog').classes()).toContain('mini')
  await view.get('[aria-label="静音"]').trigger('click')
  await view.get('[aria-label="关闭摄像头"]').trigger('click')
  expect(audio.enabled).toBe(false)
  expect(video.enabled).toBe(false)
  await view.get('[aria-label="恢复大窗"]').trigger('click')
  expect(view.emitted('update:mini')).toEqual([[true], [false]])
  await view.setProps({ mini: false })
  expect(view.get('video').element).toBe(original)
  expect(getUserMedia).toHaveBeenCalledTimes(1)
  expect(api.joinCall).toHaveBeenCalledTimes(1)
  expect(api.endCall).not.toHaveBeenCalled()
  await view.get('[aria-label="挂断"]').trigger('click')
  view.unmount()
  expect(api.endCall).toHaveBeenCalledExactlyOnceWith('r', 'local')
  for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1)
})

it('关闭后才收到的入会结果会立即退会，不会启动轮询', async () => {
  let joined!: (info: { endpoint: string; servers: RTCIceServer[] }) => void
  vi.mocked(api.joinCall).mockReturnValueOnce(new Promise(done => joined = done))
  const view = mount(RoomCall, { props: call })
  await flushPromises()
  view.unmount()
  joined({ endpoint: 'late', servers: [] })
  await flushPromises()
  expect(api.endCall).toHaveBeenCalledExactlyOnceWith('r', 'late')
  expect(api.callState).not.toHaveBeenCalled()
  for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1)
})
