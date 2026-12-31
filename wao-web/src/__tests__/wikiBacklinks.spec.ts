import { describe, expect, it } from 'vitest'
import { isWaoInternalUrl, normalizedLinkUrl, parseWaoInternalUrl, sanitizeContentHtml } from '@/utils/contentLinks'
import {
  collectWikiBacklinks,
  extractWaoLinksFromDoc,
  extractWaoLinksFromRichDoc,
  extractWaoLinksFromText,
  searchWikiLinkCandidates,
} from '@/utils/wikiBacklinks'
import type { Doc, Task } from '@/types'

const makeDoc = (patch: Partial<Doc> & { id: string }): Doc => ({
  kbId: 'kb-main',
  title: '示例文档',
  blocks: [],
  content: { version: 1, markdown: '', document: null },
  links: [],
  backlinks: [],
  ...patch,
} as Doc)

const makeTask = (patch: Partial<Task> & { id: string }): Task => ({
  title: '示例待办',
  owner: 'me',
  project: 'p1',
  pr: 'P2',
  status: '进行中',
  ...patch,
} as Task)

describe('wao:// 站内链接校验与净化', () => {
  it('识别合法 wao://(doc|note|task)/<id> 并拒绝危险或未知协议', () => {
    expect(parseWaoInternalUrl('wao://doc/doc-101')).toEqual({ type: 'doc', id: 'doc-101' })
    expect(parseWaoInternalUrl('wao://note/note_42')).toEqual({ type: 'note', id: 'note_42' })
    expect(parseWaoInternalUrl('wao://task/task.9')).toEqual({ type: 'task', id: 'task.9' })
    expect(isWaoInternalUrl('wao://doc/doc-101')).toBe(true)
    expect(normalizedLinkUrl('wao://doc/doc-101')).toBe('wao://doc/doc-101')

    expect(parseWaoInternalUrl('wao://admin/drop')).toBeNull()
    expect(parseWaoInternalUrl('javascript:alert(1)')).toBeNull()
    expect(normalizedLinkUrl('javascript:alert(1)')).toBeNull()
  })

  it('sanitizeContentHtml 保留 wao:// 超链接并移除脚本/事件属性', () => {
    const clean = sanitizeContentHtml('<p><a href="wao://doc/d1" onclick="alert(1)">架构设计</a><a href="javascript:evil()">坏链接</a></p>')
    expect(clean).toContain('href="wao://doc/d1"')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('javascript:')
  })
})

describe('wikiBacklinks 扫描、合并去重与候选搜索', () => {
  it('从 Markdown 与 Tiptap JSON 提取 wao:// 引用与单行上下文摘录', () => {
    const fromMd = extractWaoLinksFromText('详见 [架构规范](wao://doc/d-arch) 与 [晨间小记](wao://note/n-morning)。')
    expect(fromMd).toHaveLength(2)
    expect(fromMd[0]).toMatchObject({ type: 'doc', id: 'd-arch', label: '架构规范' })
    expect(fromMd[0]!.snippet).toContain('架构规范')

    const fromRich = extractWaoLinksFromRichDoc({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: '参考 ' },
          { type: 'text', text: '排期清单', marks: [{ type: 'link', attrs: { href: 'wao://task/t-plan' } }] },
          { type: 'text', text: ' 确认时间块。' },
        ],
      }],
    })
    expect(fromRich).toHaveLength(1)
    expect(fromRich[0]).toMatchObject({ type: 'task', id: 't-plan', label: '排期清单' })
    expect(fromRich[0]!.snippet).toBe('参考 排期清单 确认时间块。')
  })

  it('collectWikiBacklinks 汇总文档/小记引用并与后端 doc.backlinks 合并去重', () => {
    const targetDoc = makeDoc({ id: 'd-target', title: '目标方案' })
    const referencingDoc = makeDoc({
      id: 'd-source',
      title: '周报汇总',
      content: { version: 1, markdown: '本周推进详见 [目标方案](wao://doc/d-target) 关键里程碑。', document: null },
    })
    const referencingNote = makeDoc({
      id: 'n-source',
      kbId: 'kb-notes',
      title: '灵感随手记',
      content: { version: 1, markdown: '联想到 [目标方案](wao://doc/d-target) 可以复用到小记。', document: null },
    })
    const archivedDoc = makeDoc({
      id: 'd-archived',
      content: { version: 1, markdown: '[目标方案](wao://doc/d-target)', document: null },
    })
    const selfDoc = makeDoc({
      id: 'd-target',
      content: { version: 1, markdown: '自引用 [目标方案](wao://doc/d-target)', document: null },
    })

    const results = collectWikiBacklinks(
      'doc',
      targetDoc.id,
      [referencingDoc, referencingNote, archivedDoc, selfDoc],
      [
        { type: 'doc', id: 'd-source', snippet: '服务端重复摘录' },
        { type: 'doc', id: 'd-server-only', snippet: '来自后端索引的旧引用' },
      ],
      { archivedIds: new Set(['d-archived']), resolveTitle: (link) => `文档 · ${link.id}` },
    )

    expect(results).toHaveLength(3)
    expect(results.map(item => [item.sourceId, item.sourceType])).toEqual([
      ['d-source', 'doc'],
      ['n-source', 'note'],
      ['d-server-only', 'doc'],
    ])
    expect(results[0]!.snippet).toContain('本周推进详见')
    expect(results[1]!.title).toBe('灵感随手记')
    expect(results[2]!.fromServer).toBe(true)
    expect(extractWaoLinksFromDoc(referencingNote)).toHaveLength(1)
  })

  it('searchWikiLinkCandidates 模糊搜索文档/小记/待办并排除当前文档', () => {
    const docs = [
      makeDoc({ id: 'd-self', title: '时间块复盘文档' }),
      makeDoc({ id: 'd-1', title: '时间块设计规范' }),
      makeDoc({ id: 'n-1', kbId: 'kb-notes', title: '时间块灵感小记' }),
    ]
    const tasks = [
      makeTask({ id: 't-1', title: '完成时间块单测' }),
      makeTask({ id: 't-abandoned', title: '已放弃时间块', status: '已放弃' }),
    ]

    const hits = searchWikiLinkCandidates('时间块', { docs, tasks, excludeId: 'd-self' })
    expect(hits.map(item => `${item.type}:${item.id}`)).toEqual([
      'doc:d-1',
      'note:n-1',
      'task:t-1',
    ])
  })
})
