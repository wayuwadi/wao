import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import LookupSettingsPanel from '@/components/settings/LookupSettingsPanel.vue'
import { autoCollect } from '@/composables/lookupPreferences'
import { settingsCategory, searchSettings } from '@/utils/settingsNavigation'

afterEach(() => {
  delete window.waoDesktop
  localStorage.clear()
})
it('网页版独立设置单词和短语自动收录，按账号隔离', async () => {
  expect(settingsCategory('lookup')).toBe('lookup')
  expect(searchSettings('划词')[0]?.id).toBe('lookup')
  const panel = mount(LookupSettingsPanel, { props: { owner: 'a' } })
  expect(panel.text()).toContain('WAO Mac 版')
  await panel.get('[aria-label="自动收录英文短语"]').setValue(false)
  expect(autoCollect('Pursuing goal', 'a')).toBe(false)
  expect(autoCollect('curious', 'a')).toBe(true)
  expect(autoCollect('Pursuing goal', 'b')).toBe(true)
  panel.unmount()
})
it('Mac 开启浮条与录制快捷键互相独立，快捷键冲突显示错误，支持 Slash/F 键录制与失焦/报错恢复暂停态', async () => {
  const toggle = vi.fn()
  const bind = vi.fn().mockRejectedValueOnce(new Error('快捷键已占用')).mockResolvedValue(undefined)
  const setRecordingPaused = vi.fn(async () => {})
  const permission = vi.fn()
  Object.assign(window, {
    waoDesktop: {
      lookupSettings: {
        read: () => ({ enabled: false, shortcut: '' }),
        toggle,
        bind,
        setRecordingPaused,
      },
      screenshotPermissions: async () => ({ accessibility: false }),
      openScreenshotPermissions: permission,
    },
  })
  const panel = mount(LookupSettingsPanel, { props: { owner: 'a' } })
  await flushPromises()
  expect(panel.text()).toContain('未授权')
  await panel.get('[aria-label="在其他 App 中划词"]').setValue(true)
  await flushPromises()
  expect(toggle).toHaveBeenCalledWith(true)
  expect(bind).not.toHaveBeenCalled()

  // 录制期间暂停，bind 抛错后必须恢复暂停态
  const record = panel.get('[aria-label="录制划词快捷键"]')
  await record.trigger('click')
  expect(setRecordingPaused).toHaveBeenLastCalledWith(true)
  await record.trigger('keydown', { code: 'KeyL', key: 'l', altKey: true, metaKey: true })
  await flushPromises()
  expect(bind).toHaveBeenCalledWith('CommandOrControl+Alt+L')
  expect(panel.text()).toContain('快捷键已占用')
  expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

  // window.blur 与 visibilitychange(hidden) 均恢复暂停态
  setRecordingPaused.mockClear()
  await record.trigger('click')
  expect(setRecordingPaused).toHaveBeenLastCalledWith(true)
  window.dispatchEvent(new Event('blur'))
  await flushPromises()
  expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

  // 支持 Slash 与功能键录制
  await record.trigger('click')
  await record.trigger('keydown', { code: 'Slash', key: '?', metaKey: true, shiftKey: true })
  await flushPromises()
  expect(bind).toHaveBeenLastCalledWith('CommandOrControl+Shift+Slash')

  await record.trigger('click')
  await record.trigger('keydown', { code: 'F6', key: 'F6', metaKey: true })
  await flushPromises()
  expect(bind).toHaveBeenLastCalledWith('CommandOrControl+F6')

  panel.unmount()
})
