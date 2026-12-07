import { afterEach, expect, it, vi } from 'vitest'
import { drawingShareUrl } from '@/api/drawingShare'
import { publicNoteUrl } from '@/api/notePublicShare'
import { fileShareUrl, shareUrl, taskShareTarget, docOriginalUrl } from '@/utils/share'

afterEach(() => vi.unstubAllGlobals())

it.each(['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'])('桌面 %s 只复制公网链接，草图凭证仅在片段中', origin => {
  vi.stubGlobal('window', { location: new URL(origin) })
  const site = 'https://wao.wayuwa.cn'
  expect(drawingShareUrl('ds_sample-X_1')).toBe(site + '/s/drawing#ds_sample-X_1')
  expect(publicNoteUrl('sample')).toBe(site + '/s/n/sample')
  expect(publicNoteUrl('sample', true)).toBe(site + '/api/share/notes/sample.md')
  expect(shareUrl('t', 's')).toBe(site + '/s/t/t/s')
  expect(taskShareTarget(shareUrl('t'))).toEqual({ taskId: 't' })
  expect(taskShareTarget('https://wao.wayuwa.cn.invalid/s/t/t')).toBeNull()
  expect(fileShareUrl('f')).toBe(site + '/f/f')
  expect(docOriginalUrl('k', 'd')).toBe(site + '/kb/k?doc=d')
})

it('浏览器沿用当前站点，桌面桥接以正式站点对外分享', () => {
  vi.stubGlobal('window', { location: new URL('https://custom.example.org') })
  expect(drawingShareUrl('ds_test')).toBe('https://custom.example.org/s/drawing#ds_test')
  vi.stubGlobal('window', { location: new URL('http://localhost:5173'), waoDesktop: {} })
  expect(drawingShareUrl('ds_test')).toBe('https://wao.wayuwa.cn/s/drawing#ds_test')
})
