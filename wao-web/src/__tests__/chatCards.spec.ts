import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { copyToClipboard } from '@/utils/clipboard'
import { useDataStore } from '@/stores/data'
import ChatLinkCard from '@/components/chat/ChatLinkCard.vue'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import { drawingShareUrl } from '@/api/drawingShare'
import { publicOrigin, shareUrl } from '@/utils/share'
import type { Task } from '@/types'

vi.mock('@/utils/clipboard', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/clipboard')>(), copyToClipboard: vi.fn(),
}))

const recording = 'https://R.QQ.COM:443/wetype/voicerecorder?share_token=demo%2B123&name=示例#片段'
const origin = publicOrigin()
const segment = (body: string, richBody?: string) => buildMessageSegments({ body, richBody, attachments: [] })[0]

describe('聊天卡片', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it.each([
    ['/todo?task=t', 'task'], ['/s/t/t/sub', 'task'], ['/notes?note=n', 'note'],
    ['/s/n/example', 'document'], ['/kb/book?doc=d', 'document'],
    ['/calendar?date=2026-12-19&importantDateId=e', 'event'], ['/drawings?drawing=d', 'drawing'],
  ])('识别单独发送的 %s，保留完整跳转地址', (path, kind) => {
    const href = origin + path
    expect(segment(href)).toMatchObject({ kind: 'link', link: { kind, href } })
    expect(segment(href, '<p>' + href + '</p>')).toMatchObject({ kind: 'link', link: { kind, href } })
  })

  it('草图标题沿用发送文字，片段只保留在跳转地址，链接菜单仍可用', () => {
    const href = drawingShareUrl('example')
    const card = segment('展厅草图', '<p><a href="' + href + '">展厅草图</a></p>')
    if (card?.kind !== 'link') throw new Error('未生成链接卡片')
    const wrapper = mount(ChatLinkCard, { props: { link: card.link } })
    expect(wrapper.get('strong').text()).toBe('展厅草图')
    expect(wrapper.text()).not.toContain('example')
    expect(wrapper.get('a').attributes()).toMatchObject({ href, target: '_blank', rel: 'noopener noreferrer' })
    expect(wrapper.get('a + .im-link-options').attributes('aria-haspopup')).toBe('menu')
    expect(wrapper.find('.card-content').exists()).toBe(false)
    wrapper.unmount()
  })

  it('子任务只展示已加载的对应条目，移除后回退，不借用主任务的状态或日期', async () => {
    const card = segment(shareUrl('a', 's'))
    if (card?.kind !== 'link') throw new Error('未生成待办卡片')
    const data = useDataStore()
    data.tasks = [{ id: 'a', title: '主任务', due: '2026-12-01', status: '已完成',
      subs: [{ id: 's', text: '核对场地', done: false, status: '待验证', due: '2026-12-02' }] } as Task]
    const wrapper = mount(ChatLinkCard, { props: { link: card.link } })
    expect(wrapper.get('strong').text()).toBe('核对场地')
    expect(wrapper.findAll('dd').map(field => field.text())).toEqual(['待验证', '2026-12-02'])
    data.tasks = []
    await wrapper.vm.$nextTick()
    expect(wrapper.get('strong').text()).toBe('子任务详情')
    expect(wrapper.find('dl').exists()).toBe(false)
    wrapper.unmount()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it.each([
    [recording, '微信输入法 · 录音分享'],
    ['https://mp.weixin.qq.com/s/example', '微信公众号文章'],
    ['https://www.bilibili.com/video/example', '哔哩哔哩 · 视频'],
    ['https://docs.qq.com/sheet/example', '腾讯文档'],
    ['https://team.feishu.cn/wiki/example', '飞书知识库'],
    ['https://www.yuque.com/team/book/doc', '语雀文档'],
    ['https://github.com/team/project/pull/13', 'team/project #13'],
  ])('独立外链只根据站点与路径生成卡片 %s', (href, title) => {
    expect(segment(href)).toMatchObject({ kind: 'link', link: { kind: 'web', href, title } })
  })

  it('录音地址不主动访问或显示参数，复制原字符串，剪贴板禁用时可手动选中', async () => {
    const preview = vi.fn()
    vi.stubGlobal('waoPreviewLinkHead', preview)
    const card = segment(recording, '<p><a href="' + recording.replace('&', '&amp;') + '">会议录音</a></p>')
    if (card?.kind !== 'link') throw new Error('未生成录音卡片')
    const wrapper = mount(ChatLinkCard, { props: { link: card.link }, attachTo: document.body })
    expect(wrapper.get('strong').text()).toBe('会议录音')
    expect(wrapper.text()).toContain('r.qq.com')
    expect(wrapper.text()).not.toContain('share_token')
    expect(wrapper.get('a').attributes('href')).toBe(recording)
    const copy = wrapper.get('.link-tool')
    vi.mocked(copyToClipboard).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await copy.trigger('click')
    expect(copyToClipboard).toHaveBeenCalledWith(recording)
    expect(wrapper.find('input').exists()).toBe(false)
    await copy.trigger('click')
    await flushPromises()
    const input = wrapper.get('input').element
    expect(input.value.slice(input.selectionStart!, input.selectionEnd!)).toBe(recording)
    expect(preview).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('按需读取纯文本预览，失败可重试，编辑后忽略旧响应', async () => {
    const card = segment(recording)
    const next = segment('https://mp.weixin.qq.com/s/example')
    if (card?.kind !== 'link' || next?.kind !== 'link') throw new Error('未生成链接卡片')
    let resolve!: (head: string) => void
    const preview = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('<title>标题</title><meta property="og:title" content="访谈"><meta name="description" content="音频 &amp; 速记"><img src="x"><script>alert(1)</script>')
      .mockReturnValueOnce(new Promise<string>(done => { resolve = done }))
    vi.stubGlobal('waoPreviewLinkHead', preview)
    vi.stubGlobal('waoOpenExternalLink', vi.fn())
    const wrapper = mount(ChatLinkCard, { props: { link: card.link } })
    const action = wrapper.get('button[title^="预览"]')
    await action.trigger('click')
    await flushPromises()
    expect(action.text()).toBe('重试')
    await action.trigger('click')
    await flushPromises()
    expect(wrapper.get('.card-excerpt').text()).toBe('访谈 · 音频 & 速记')
    expect(wrapper.find('img,script').exists()).toBe(false)
    await action.trigger('click')
    expect(wrapper.find('.card-excerpt').exists()).toBe(false)
    await action.trigger('click')
    expect(action.attributes('disabled')).toBeDefined()
    await wrapper.setProps({ link: next.link })
    resolve('<title>旧的录音</title>')
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧的录音')
    expect(wrapper.get('strong').text()).toBe('微信公众号文章')
    wrapper.unmount()
  })

  it('浏览器预览交给现有侧栏，未知站点不冒用来源', async () => {
    const href = 'https://r.qq.com.other.example/wetype/voicerecorder'
    expect(segment(href)?.kind).toBe('text')
    expect(segment('https://a:b@r.qq.com/wetype/voicerecorder')?.kind).toBe('text')
    expect(segment(recording + ' 请听一下')?.kind).toBe('text')
    expect(segment(recording, '<p><a href="' + href + '">' + recording + '</a></p>')?.kind).toBe('html')
    const card = segment('采访', '<p><a href="' + href + '">采访</a></p>')
    if (card?.kind !== 'link') throw new Error('未生成带标题的外链卡片')
    const wrapper = mount(ChatLinkCard, { props: { link: card.link } })
    expect(wrapper.text()).toContain('r.qq.com.other.example')
    await wrapper.get('button[title^="预览"]').trigger('click')
    expect(wrapper.emitted('preview')).toEqual([[href, '采访']])
    wrapper.unmount()
  })

  it('未识别外链、混排、引用、代码和夹带附件的链接都保留原文', () => {
    const href = shareUrl('t')
    for (const body of ['https://example.org/s/t/t', href + ' 请查看', href + '，请查看', href + '.', href + '\n' + href, origin + '/todo']) {
      expect(segment(body)).toEqual({ kind: 'text', text: body })
    }
    const link = '<a href="' + href + '">待办</a>'
    for (const html of ['<p>看一下' + link + '</p>', '<p>' + link + link + '</p>', '<code>' + href + '</code>',
      '<blockquote>' + link + '</blockquote>', '<a href="javascript:alert(1)">危险</a>']) {
      expect(segment(href, html)?.kind).toBe('html')
    }
    const attachments = [{ idx: 0, fileName: 'readme.txt', mediaType: 'text/plain', source: '/files/1' }]
    expect(buildMessageSegments({ body: href, attachments }).map(item => item.kind)).toEqual(['file', 'text'])
  })

  it('只有机器人卡片拆分标题，普通富文本不变', () => {
    const richBody = '<p><strong>安排 &amp; 提醒</strong></p><p>明天见</p>'
    expect(segment('', richBody)?.kind).toBe('html')
    expect(buildMessageSegments({ bot: true, body: '', richBody, attachments: [] })).toEqual([
      { kind: 'bot', title: '安排 & 提醒', html: '<p>明天见</p>' },
    ])
  })
})
