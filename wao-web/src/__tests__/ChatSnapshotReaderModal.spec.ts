import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ChatSnapshotCard from '@/components/chat/ChatSnapshotCard.vue'
import * as im from '@/api/conversations'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { clearToasts } from '@/composables/toast'
import type { ChatSnapshotV2 } from '@/utils/chatSnapshot'

vi.mock('@/api/conversations', async (original) => ({
  ...(await original<object>()),
  readConversationFile: vi.fn(),
}))

enableAutoUnmount(afterEach)

const router = createRouter({
  history: createMemoryHistory(),
  routes: ['/notes', '/todo', '/kb/:id', '/communication'].map((path) => ({
    path,
    component: { template: '<div />' },
  })),
})
const globalOpts = { plugins: [router] }
const body = () => new DOMWrapper(document.body)

function makeBlob(text: string): Blob {
  const bytes = new TextEncoder().encode(text)
  return {
    size: bytes.length,
    text: async () => text,
    slice: () => ({ arrayBuffer: async () => bytes.buffer }),
  } as unknown as Blob
}

describe('ChatSnapshotReaderModal 沉浸式富文本阅读弹窗', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    clearToasts()
    document.body.innerHTML = ''
    setActivePinia(createPinia())
    useSessionStore().accept({ member: { id: 'recipient', name: '收件人' } } as never)
    await router.push('/communication')
  })

  afterEach(() => {
    clearToasts()
  })

  it('卡片展示含图轻提示，点击打开沉浸式富文本阅读弹窗，完整渲染分割线/图片/编号列表/子任务且无任何违禁代码查看器元素', async () => {
    const payload: ChatSnapshotV2 = {
      v: 2,
      kind: 'task',
      sourceId: 't-99',
      title: 'Q1 家庭出行与装备清单整理',
      status: '进行中',
      due: '2026-12-31',
      markdown: [
        '出发前统一核对证件、充电装备与行程单。',
        '',
        '---',
        '',
        '![行前检查表](wao-snap-img://1)',
        '![外链XSS尝试](https://evil.example.com/pixel.png)',
        '',
        '1. 身份证与护照备份。',
        '2. 氮化镓多口充电器。',
        '3. 常用应急药品分装。',
      ].join('\n'),
      images: [
        { idx: 1, alt: '行前检查表', fileName: 'snap-1.png' },
        { idx: 2, alt: '补充图', fileName: 'snap-2.png' },
      ],
      subtasks: [
        { text: '确认往返航班', done: true, due: '2026-12-30' },
        { text: '核对随身包重量', done: false, markdown: '控制在 7kg 以内\n\n![称重图](wao-snap-img://2)' },
      ],
      capturedAt: '2026-12-31T17:15:00+08:00',
    }

    vi.mocked(im.readConversationFile).mockResolvedValueOnce(makeBlob(JSON.stringify(payload)))

    const [seg] = buildMessageSegments({
      body: '[待办] Q1 家庭出行与装备清单整理\n出发前统一核对证件、充电装备与行程单。',
      attachments: [
        { idx: 0, fileName: 'wao-task-v2-t-99.json', mediaType: 'application/octet-stream', source: '/api/conversations/r1/files/99' },
        { idx: 1, fileName: 'snap-1.png', mediaType: 'image/png', source: '/api/conversations/r1/files/99/1' },
        { idx: 2, fileName: 'snap-2.png', mediaType: 'image/png', source: '/api/conversations/r1/files/99/2' },
      ],
    })
    if (seg?.kind !== 'snapshot') throw new Error('expected snapshot segment')

    const wrapper = mount(ChatSnapshotCard, {
      props: { card: seg.card, item: seg.item, mine: false },
      global: globalOpts,
    })

    // 卡片底栏显示含图轻提示
    expect(wrapper.get('.card-footer').text()).toContain('待办 · 含 2 张图')
    expect(wrapper.get('.card-footer').text()).toContain('查看全文')

    // 点击打开阅读弹窗
    await wrapper.get('button.card-action').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(body().find('.snap-reader-dialog').exists()).toBe(true))

    const dialogText = body().get('.snap-reader-dialog').text()
    expect(dialogText).toContain('待办')
    expect(dialogText).toContain('进行中 · 12-31')
    expect(dialogText).toContain('Q1 家庭出行与装备清单整理')
    expect(dialogText).toContain('身份证与护照备份。')
    expect(dialogText).toContain('常用应急药品分装。')
    expect(dialogText).toContain('确认往返航班')

    // 界面纯净铁律：绝无 .txt / 行号 / 源码 / 搜索 / 跳行 / 换行 / 正则 / 技术自嗨横幅
    expect(dialogText).not.toContain('.txt')
    expect(dialogText).not.toContain('源码')
    expect(dialogText).not.toContain('跳行')
    expect(dialogText).not.toContain('区分大小写')
    expect(dialogText).not.toContain('隔离态')
    expect(dialogText).not.toContain('纯净副本')
    expect(dialogText).not.toContain('发送时的文字副本')

    // 结构化渲染：分割线 + 有序列表 + 仅允许同会话附件图片（拦截外链图片）
    expect(body().find('hr.snap-hr').exists()).toBe(true)
    expect(body().findAll('ol.snap-list li')).toHaveLength(3)
    const imgs = body().findAll('.snap-reader-body img')
    expect(imgs).toHaveLength(2)
    expect(imgs[0]?.attributes('src')).toBe('/api/conversations/r1/files/99/1')
    expect(imgs[1]?.attributes('src')).toBe('/api/conversations/r1/files/99/2')
    expect(body().html()).not.toContain('evil.example.com')

    // 点击内嵌图片打开灯箱，支持左右切换与 Esc 关闭灯箱
    await body().get('.snap-img-box').trigger('click')
    expect(body().find('.snap-lightbox').exists()).toBe(true)
    expect(body().get('.snap-lightbox-counter').text()).toContain('1 / 2')
    await body().get('[aria-label="下一张"]').trigger('click')
    expect(body().get('.snap-lightbox-counter').text()).toContain('2 / 2')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(body().find('.snap-lightbox').exists()).toBe(false)
    // 弹窗本身仍在
    expect(body().find('.snap-reader-dialog').exists()).toBe(true)

    // 顶栏「存为我的待办」调用 dataStore.addTask
    const data = useDataStore()
    const addTaskSpy = vi.spyOn(data, 'addTask').mockResolvedValue({} as never)
    const saveBtn = body().findAll('button').find((b) => b.text().includes('存为我的待办'))!
    await saveBtn.trigger('click')
    await flushPromises()
    expect(addTaskSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Q1 家庭出行与装备清单整理',
        due: '2026-12-31',
      }),
    )

    // Esc 再次按下彻底卸载弹窗（严格 v-if）
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(body().find('.snap-reader-dialog').exists()).toBe(false)
  })

  it('历史 v1 .txt 快照同样走新阅读弹窗并自动剥离首行重复标题与裸类型行', async () => {
    vi.mocked(im.readConversationFile).mockResolvedValueOnce(
      makeBlob('旧版小记标题\n\n小记\n\n真正的小记正文内容\n\n1. 要点一\n2. 要点二'),
    )
    const [seg] = buildMessageSegments({
      body: '[小记] 旧版小记标题\n真正的小记正文内容',
      attachments: [
        { idx: 0, fileName: 'wao-note-v1-legacy-9.txt', mediaType: 'text/plain', source: '/api/conversations/r1/files/5' },
      ],
    })
    if (seg?.kind !== 'snapshot') throw new Error('expected legacy snapshot')

    const wrapper = mount(ChatSnapshotCard, {
      props: { card: seg.card, item: seg.item, mine: false },
      global: globalOpts,
    })

    await wrapper.get('button.card-action').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(body().find('.snap-reader-dialog').exists()).toBe(true))

    const dialogText = body().get('.snap-reader-dialog').text()
    expect(dialogText).not.toContain('.txt')
    expect(dialogText).toContain('真正的小记正文内容')
    expect(body().findAll('ol.snap-list li')).toHaveLength(2)
    // 裸类型行「小记」不应在正文区重复出现
    expect(body().get('.snap-reader-body').text()).not.toMatch(/^小记/)
  })
})
