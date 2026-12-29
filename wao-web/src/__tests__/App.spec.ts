import { describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { requireSessionRecovery, resumeSessionRequests } from '@/utils/sessionRecovery'

import { shallowMount } from '@vue/test-utils'
import { toast, useToastHost } from '@/composables/toast'
import { useSessionStore } from '@/stores/session'
import { createPinia } from 'pinia'
import App from '../App.vue'

describe('App', () => {
  it('登录过期与原账号恢复不卸载编辑页面或清空输入', async () => {
    const pinia = createPinia()
    const wrapper = shallowMount(App, {
      global: {
        plugins: [pinia],
        stubs: { RouterView: { template: '<textarea />' } },
        renderStubDefaultSlot: true,
      },
    })
    const session = useSessionStore(pinia)
    const account = { accountId: 'a1', member: { id: 'u1' } } as never
    session.accept(account)
    const editor = wrapper.get('textarea').element
    await wrapper.get('textarea').setValue('还没有保存的草稿')
    requireSessionRecovery()
    await nextTick()
    expect(wrapper.find('session-recovery-stub').exists()).toBe(true)
    expect(wrapper.get('textarea').element).toBe(editor)
    session.accept(account)
    await nextTick()
    expect(wrapper.find('session-recovery-stub').exists()).toBe(false)
    expect(wrapper.get('textarea').element).toBe(editor)
    expect((editor as HTMLTextAreaElement).value).toBe('还没有保存的草稿')
    wrapper.unmount()
    resumeSessionRequests()
  })
  it('只保留公开路由也可安全使用的全局宿主', () => {
    const wrapper = shallowMount(App, {
      global: {
        plugins: [createPinia()],
        stubs: ['RouterView'],
        renderStubDefaultSlot: true,
      },
    })
    expect(wrapper.find('router-view-stub').exists()).toBe(true)
    expect(wrapper.find('toast-host-stub').exists()).toBe(true)
    expect(wrapper.find('ai-assistant-panel-stub').exists()).toBe(false)
    wrapper.unmount()
  })
  it('账号切换立即清除上一账号的持久提示', () => {
    const pinia = createPinia()
    const wrapper = shallowMount(App, {
      global: {
        plugins: [pinia],
        stubs: ['RouterView'],
        renderStubDefaultSlot: true,
      },
    })
    const session = useSessionStore(pinia)
    session.account = { member: { id: 'first' } } as never
    toast('仅上一账号的错误', 'ri-error-warning-line')
    expect(useToastHost().items).toHaveLength(1)
    session.account = { member: { id: 'second' } } as never
    expect(useToastHost().items).toHaveLength(0)
    wrapper.unmount()
  })
  it('收到 wao-open-notes 时跳转至 /notes 并在卸载后移除监听', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/notes', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()
    const pushSpy = vi.spyOn(router, 'push')
    const wrapper = shallowMount(App, {
      global: {
        plugins: [createPinia(), router],
        stubs: ['RouterView'],
        renderStubDefaultSlot: true,
      },
    })
    try {
      window.dispatchEvent(new CustomEvent('wao-open-notes'))
      expect(pushSpy).toHaveBeenCalledTimes(1)
      expect(pushSpy).toHaveBeenLastCalledWith('/notes')
    } finally {
      wrapper.unmount()
    }
    window.dispatchEvent(new CustomEvent('wao-open-notes'))
    expect(pushSpy).toHaveBeenCalledTimes(1)
  })
  it('收到 wao-open-voice-recordings 时跳转录音纪要并通知聚焦最新一条，卸载后移除监听', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/voice-recordings', name: 'voice-recordings', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()
    const pushSpy = vi.spyOn(router, 'push')
    const focusLatest = vi.fn()
    window.addEventListener('wao-voice-recordings-focus-latest', focusLatest)
    const wrapper = shallowMount(App, {
      global: {
        plugins: [createPinia(), router],
        stubs: ['RouterView'],
        renderStubDefaultSlot: true,
      },
    })
    try {
      // 首次进入：路由跳转后再通知刷新聚焦
      window.dispatchEvent(new CustomEvent('wao-open-voice-recordings'))
      expect(pushSpy).toHaveBeenLastCalledWith({ name: 'voice-recordings' })
      await vi.waitFor(() => expect(focusLatest).toHaveBeenCalledTimes(1))
      expect(router.currentRoute.value.name).toBe('voice-recordings')
      // 已在录音纪要页重复触发：仍然通知刷新聚焦
      window.dispatchEvent(new CustomEvent('wao-open-voice-recordings'))
      await vi.waitFor(() => expect(focusLatest).toHaveBeenCalledTimes(2))
      expect(pushSpy).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
    }
    window.dispatchEvent(new CustomEvent('wao-open-voice-recordings'))
    expect(pushSpy).toHaveBeenCalledTimes(2)
    window.removeEventListener('wao-voice-recordings-focus-latest', focusLatest)
  })
})
