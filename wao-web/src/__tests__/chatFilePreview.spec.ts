import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { strToU8, zipSync } from 'fflate'
import { chatFileKind, isPlayableVideo, loadChatDocumentPreview, videoMimeType } from '@/utils/chatFilePreview'
import { renderChatFileMarkdown } from '@/utils/markdown'
import ChatFileCard from '@/components/chat/ChatFileCard.vue'
import ChatFilePreview from '@/components/chat/ChatFilePreview.vue'
import MaterialPreview from '@/components/files/MaterialPreview.vue'
import * as conversationsApi from '@/api/conversations'

const wrappers: VueWrapper[] = []
afterEach(() => {
  wrappers.splice(0).forEach(w => w.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function office(parts: Record<string, string>) {
  const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([path, contents]) => [path, strToU8(contents)])))
  return new Blob([new Uint8Array(bytes)])
}

describe('聊天附件预览', () => {
  it('从历史附件的八位字节类型识别 Markdown，并移除会自动联网的内容', async () => {
    expect(chatFileKind('对账.MD', 'application/octet-stream')).toBe('markdown')
    const file = new Blob(['# 对账\n\n| 文件 |\n| --- |\n| 结果 |\n\n![跟踪](https://example.test/pixel)\n[x](https://example.test)'])
    const preview = await loadChatDocumentPreview(file, 'markdown')
    expect(preview.kind).toBe('markdown')
    const html = renderChatFileMarkdown(preview.kind !== 'pdf' ? preview.text : '')
    expect(html).toContain('<h1>对账</h1>')
    expect(html).toContain('<table>')
    expect(html).not.toContain('example.test')
  })

  it('有界读取 Office 正文，保持 XLSX 的共享字符串及值', async () => {
    const xlsx = office({
      'xl/sharedStrings.xml': '<sst><si><t>收入</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>42</v></c></row></sheetData></worksheet>',
    })
    const preview = await loadChatDocumentPreview(xlsx, 'xlsx')
    expect(preview).toMatchObject({ text: expect.stringContaining('收入\t42'), truncated: false })
    const docx = office({ 'word/document.xml': '<document><p><r><t>合同条款</t></r></p></document>' })
    expect(await loadChatDocumentPreview(docx, 'docx')).toMatchObject({ text: '合同条款' })
    const pptx = office({ 'ppt/slides/slide2.xml': '<sld><p><t>次页内容</t></p></sld>' })
    expect(await loadChatDocumentPreview(pptx, 'pptx')).toMatchObject({ text: expect.stringContaining('次页内容') })
  })

  it('单文件 HTML 保留 2 MB 后的内容，按附件上限拒绝超大文件', async () => {
    expect(chatFileKind('页面.HTM', 'application/octet-stream')).toBe('html')
    expect(chatFileKind('页面', 'text/html; charset=utf-8')).toBe('html')
    const source = '<body>' + 'a'.repeat(2 * 1024 * 1024) + '<p>最后一页</p></body>'
    expect(await loadChatDocumentPreview(new Blob([source]), 'html')).toEqual({ kind: 'html', text: source })
    await expect(loadChatDocumentPreview(new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]), 'html')).rejects.toThrow('20 MB')
  })

  it('大文档只显示预览范围，损坏和不支持的文件仍走原件下载入口', async () => {
    const file = new Blob(['a'.repeat(2 * 1024 * 1024 + 10)])
    const preview = await loadChatDocumentPreview(file, 'text')
    expect(preview).toMatchObject({ truncated: true, text: 'a'.repeat(2 * 1024 * 1024) })
    await expect(loadChatDocumentPreview(new Blob(['坏文档']), 'docx')).rejects.toThrow('请下载原文件')
    expect(chatFileKind('数据.7z', 'application/octet-stream')).toBe('other')
  })

  it('识别常见视频格式并排除音频 MIME 的 mp4 语音消息', () => {
    for (const [name, mime, expected] of [
      ['video-1.mp4', 'application/octet-stream', 'video/mp4'],
      ['DEMO.MOV', 'application/octet-stream', 'video/quicktime'],
      ['clip.webm', '', 'video/webm'],
      ['clip.m4v', 'video/x-m4v', 'video/x-m4v'],
      ['clip.ogv', 'application/octet-stream', 'video/ogg'],
      ['stream', 'video/mp4; codecs=avc1', 'video/mp4'],
    ] as const) {
      expect(isPlayableVideo(name, mime)).toBe(true)
      expect(chatFileKind(name, mime)).toBe('video')
      expect(videoMimeType(name, mime)).toBe(expected)
    }
    expect(isPlayableVideo('voice.mp4', 'audio/mp4')).toBe(false)
    expect(chatFileKind('voice.mp4', 'audio/mp4')).toBe('other')
  })

  it('ChatFileCard 点击视频直接流式预览，不整块拉取 Blob 并保留下载原文件', async () => {
    const readSpy = vi.spyOn(conversationsApi, 'readConversationFile')
    const wrapper = mount(ChatFileCard, {
      props: { name: 'video-1.mp4', mediaType: 'application/octet-stream', source: '/api/conversations/r/files/1' },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    expect(wrapper.text()).toContain('播放视频')
    await wrapper.get('button.chat-file-main').trigger('click')
    await flushPromises()
    const video = wrapper.get('video')
    expect(video.attributes('src')).toBe('/api/conversations/r/files/1')
    expect(video.attributes('controls')).toBeDefined()
    expect(video.attributes('playsinline')).toBeDefined()
    expect(video.attributes('preload')).toBe('metadata')
    expect(readSpy).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('下载原文件')
    expect(wrapper.text()).not.toContain('此格式可下载后打开')
  })

  it('本地视频预览创建 ObjectURL，切换与卸载时暂停、释放并撤销 URL', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:video-1')
      .mockReturnValueOnce('blob:video-2')
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

    const first = new File([new Uint8Array([1, 2, 3])], 'first.mp4', { type: 'application/octet-stream' })
    const second = new File([new Uint8Array([4, 5, 6])], 'second.mov', { type: '' })
    const wrapper = mount(ChatFilePreview, {
      props: { name: 'first.mp4', kind: 'video', source: first, mediaType: 'application/octet-stream' },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    expect(wrapper.get('video').attributes('src')).toBe('blob:video-1')
    expect((createSpy.mock.calls[0]?.[0] as Blob).type).toBe('video/mp4')

    await wrapper.setProps({ name: 'second.mov', source: second, mediaType: '' })
    await flushPromises()
    expect(pauseSpy).toHaveBeenCalled()
    expect(loadSpy).toHaveBeenCalled()
    expect(revokeSpy).toHaveBeenCalledWith('blob:video-1')
    expect(wrapper.get('video').attributes('src')).toBe('blob:video-2')
    expect((createSpy.mock.calls[1]?.[0] as Blob).type).toBe('video/quicktime')

    wrapper.unmount()
    wrappers.splice(wrappers.indexOf(wrapper), 1)
    expect(revokeSpy).toHaveBeenCalledWith('blob:video-2')
  })

  it('视频解码失败时优雅降级为提示、重试和下载原文件，重试可重新挂载播放器', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    const wrapper = mount(ChatFilePreview, {
      props: { name: 'hevc.mov', kind: 'video', source: '/api/conversations/r/files/9', mediaType: 'video/quicktime' },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    const videoEl = wrapper.get('video').element as HTMLVideoElement
    Object.defineProperty(videoEl, 'error', { value: { code: 4 }, configurable: true })
    await wrapper.get('video').trigger('error')
    await flushPromises()
    expect(wrapper.find('video').exists()).toBe(false)
    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('暂不支持播放此视频编码或格式')
    expect(alert.text()).toContain('下载原文件')
    await alert.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.get('video').attributes('src')).toBe('/api/conversations/r/files/9')
  })

  it('MaterialPreview 支持 chat / file / private / received 四类视频来源', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:received-video')
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

    const base = { source: 's', author: 'a', time: 't', stamp: 1, category: 'media', text: '', size: '10 MB', bytes: 10 * 1024 * 1024, stable: true }
    const chatItem = { ...base, kind: 'chat' as const, key: 'c1', name: 'chat.mp4', url: '/api/conversations/r/files/2', chat: { room: 'r', seq: 2, idx: 0, name: 'chat.mp4', contentType: 'application/octet-stream', author: 'a', title: 't', createdAt: '' } }
    const wrapper = mount(MaterialPreview, { props: { item: chatItem, expanded: true } })
    wrappers.push(wrapper)
    expect(wrapper.get('video').attributes('src')).toBe('/api/conversations/r/files/2')

    const fileItem = { ...base, kind: 'file' as const, key: 'f1', name: 'lib.mp4', url: '/api/files/f%2F1/download', bytes: 64 * 1024 * 1024, file: { id: 'f/1', name: 'lib.mp4', size: '64 MB', by: 'a', time: 't', icon: '', link: '/api/files/f%2F1/download', contentType: 'video/mp4' } }
    await wrapper.setProps({ item: fileItem })
    await flushPromises()
    expect(wrapper.get('video').attributes('src')).toBe('/api/files/f%2F1/stream')

    const privateItem = { ...base, kind: 'private' as const, key: 'p1', name: 'priv.mov', url: '/api/materials/files/abc/versions/2', personal: { id: 'abc', name: 'priv.mov', revision: 2, byteSize: 100, trashed: false, updatedAt: '' } }
    await wrapper.setProps({ item: privateItem })
    await flushPromises()
    expect(wrapper.get('video').attributes('src')).toBe('/api/materials/files/abc/versions/2/stream')

    const receivedItem = { kind: 'received' as const, key: 'r1', name: 'share.mp4', bytes: 4, url: '', blob: new Blob([new Uint8Array([1, 2, 3, 4])]) }
    await wrapper.setProps({ item: receivedItem })
    await flushPromises()
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.get('video').attributes('src')).toBe('blob:received-video')
    wrapper.unmount()
    wrappers.splice(wrappers.indexOf(wrapper), 1)
    expect(revokeSpy).toHaveBeenCalledWith('blob:received-video')
  })

  it('ChatFilePreview 文本/代码附件默认折叠底部查找/跳行栏，按 Cmd+F 或 Esc 切换激活态且不双蓝高亮', async () => {
    const file = new File(['line 1\nline 2\nconst answer = 42\n'], 'app.ts', { type: 'text/plain' })
    const wrapper = mount(ChatFilePreview, {
      props: { name: 'app.ts', kind: 'text', source: file, mediaType: 'text/plain' },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    await flushPromises()
    await vi.waitFor(() => expect(document.body.querySelector('.file-reader')).not.toBeNull())
    const previewEl = () => document.body.querySelector('.attachment-preview')!
    expect(previewEl().classList.contains('search-panels-collapsed')).toBe(true)
    expect(previewEl().classList.contains('search-panel-active')).toBe(false)

    const searchBtn = Array.from(document.body.querySelectorAll('.reader-tools button')).find((b) =>
      b.textContent?.includes('搜索'),
    ) as HTMLButtonElement
    searchBtn.click()
    await flushPromises()
    expect(previewEl().classList.contains('search-panels-collapsed')).toBe(false)
    expect(previewEl().classList.contains('search-panel-active')).toBe(true)

    const sourceBtn = Array.from(document.body.querySelectorAll('.reader-tools button')).find((b) =>
      b.textContent?.includes('源码'),
    ) as HTMLButtonElement
    sourceBtn.click()
    await flushPromises()
    expect(previewEl().classList.contains('search-panels-collapsed')).toBe(true)
    expect(previewEl().classList.contains('search-panel-active')).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))
    await flushPromises()
    expect(previewEl().classList.contains('search-panels-collapsed')).toBe(false)
    expect(previewEl().classList.contains('search-panel-active')).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(previewEl().classList.contains('search-panels-collapsed')).toBe(true)
    expect(previewEl().classList.contains('search-panel-active')).toBe(false)
  })
})
