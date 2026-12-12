import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useDataStore } from '@/stores/data'
import ChatLinkCard from '@/components/chat/ChatLinkCard.vue'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import { drawingShareUrl } from '@/api/drawingShare'
import { publicOrigin, shareUrl } from '@/utils/share'
import type { Task } from '@/types'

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

  it('外链、混排、引用、代码和夹带附件的链接都保留原文', () => {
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
