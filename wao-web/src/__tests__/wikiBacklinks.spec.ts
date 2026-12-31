import { describe, expect, it } from 'vitest'
import { computed, isProxy, reactive, toRaw } from 'vue'
import { isWaoInternalUrl, normalizedLinkUrl, parseWaoInternalUrl, sanitizeContentHtml } from '@/utils/contentLinks'
import {
  buildWikiBacklinkIndex,
  collectWikiBacklinks,
  extractWaoLinksFromDoc,
  extractWaoLinksFromRichDoc,
  extractWaoLinksFromText,
  searchWikiLinkCandidates,
  touchWikiDocsShallow,
} from '@/utils/wikiBacklinks'
import type { Doc, RichDocNode, Task } from '@/types'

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

  it('200+ 响应式文档下基于 toRaw 构建倒排索引，不追踪深层 RichDocNode、支持 wao:// 快路径与 O(1) 动态刷新', () => {
    const richNodeTargets = new Set<object>()
    const makeDeepRichDoc = (idx: number, withLinkTarget?: string): RichDocNode => {
      const paragraphs: RichDocNode[] = Array.from({ length: 12 }, (_, p) => {
        const textNode: RichDocNode = withLinkTarget && p === 0
          ? {
              type: 'text',
              text: '核心目标小记',
              marks: [{ type: 'link', attrs: { href: `wao://note/${withLinkTarget}` } }],
            }
          : { type: 'text', text: `第 ${idx}-${p} 段普通正文内容，不含站内双链协议。` }
        const para: RichDocNode = { type: 'paragraph', content: [textNode] }
        richNodeTargets.add(textNode)
        richNodeTargets.add(para)
        return para
      })
      const root: RichDocNode = { type: 'doc', content: paragraphs }
      richNodeTargets.add(root)
      return root
    }

    const rawDocsMap: Record<string, Doc> = {}
    rawDocsMap['note-target'] = makeDoc({
      id: 'note-target',
      kbId: 'kb-notes',
      title: '目标小记',
      rev: 1,
      updated: '2026-12-31T08:00:00+08:00',
      content: { version: 1, markdown: '普通小记正文', document: makeDeepRichDoc(0) },
    })
    for (let i = 1; i <= 220; i++) {
      const linksTarget = i === 15 ? 'note-target' : undefined
      rawDocsMap[`doc-${i}`] = makeDoc({
        id: `doc-${i}`,
        kbId: i % 2 === 0 ? 'kb-notes' : 'kb-main',
        title: `文档 ${i}`,
        rev: 1,
        updated: '2026-12-31T08:00:00+08:00',
        content: {
          version: 1,
          markdown: linksTarget ? `引用 [核心目标小记](wao://note/${linksTarget})` : `普通正文 ${i}`,
          document: makeDeepRichDoc(i, linksTarget),
        },
      })
    }

    const reactiveDocs = reactive(rawDocsMap)
    const trackedTargets = new Set<object>()
    const index = computed(
      () => {
        touchWikiDocsShallow(reactiveDocs)
        return buildWikiBacklinkIndex(reactiveDocs, { noteKbIds: new Set(['kb-notes']) })
      },
      {
        onTrack(event) {
          if (event.target && typeof event.target === 'object') {
            trackedTargets.add(toRaw(event.target))
          }
        },
      },
    )

    // 1. 首次构建索引：不得追踪任何 RichDocNode，且不得把 RichDocNode 包进 Vue Proxy
    const initialBacklinks = index.value.getBacklinks('note', 'note-target')
    expect(initialBacklinks).toHaveLength(1)
    expect(initialBacklinks[0]).toMatchObject({
      sourceId: 'doc-15',
      sourceType: 'doc',
      title: '文档 15',
    })
    for (const node of richNodeTargets) {
      expect(trackedTargets.has(node)).toBe(false)
      expect(isProxy(node)).toBe(false)
    }

    // 2. O(1) 多次查表结果一致且支持服务端 backlinks 合并去重
    const merged = index.value.getBacklinks(
      'note',
      'note-target',
      [
        { type: 'doc', id: 'doc-15', snippet: '重复服务端条目' },
        { type: 'doc', id: 'doc-server', snippet: '服务端历史引用' },
      ],
      (link) => `文档 · ${link.id}`,
    )
    expect(merged.map((item) => item.sourceId)).toEqual(['doc-15', 'doc-server'])
    expect(merged[1]).toMatchObject({ fromServer: true, title: '文档 · doc-server' })

    // 3. 动态新增含 wao:// 双链的小记与编辑已有文档后，倒排索引正确刷新
    reactiveDocs['note-new-ref'] = makeDoc({
      id: 'note-new-ref',
      kbId: 'kb-notes',
      title: '新增引用小记',
      rev: 1,
      updated: '2026-12-31T09:00:00+08:00',
      content: { version: 1, markdown: '新增指向 [目标小记](wao://note/note-target)', document: null },
    })
    expect(index.value.getBacklinks('note', 'note-target').map((item) => item.sourceId)).toEqual([
      'doc-15',
      'note-new-ref',
    ])

    // 编辑 doc-15 移除引用并递增 rev
    reactiveDocs['doc-15']!.rev = 2
    reactiveDocs['doc-15']!.updated = '2026-12-31T09:10:00+08:00'
    reactiveDocs['doc-15']!.content = { version: 1, markdown: '已移除双链', document: null }
    expect(index.value.getBacklinks('note', 'note-target').map((item) => item.sourceId)).toEqual([
      'note-new-ref',
    ])

    // 4. collectWikiBacklinks 直接传入响应式文档数组也不触发深层 RichDocNode 追踪
    trackedTargets.clear()
    const directComputed = computed(
      () => collectWikiBacklinks('note', 'note-target', Object.values(toRaw(reactiveDocs))),
      {
        onTrack(event) {
          if (event.target && typeof event.target === 'object') {
            trackedTargets.add(toRaw(event.target))
          }
        },
      },
    )
    expect(directComputed.value.map((item) => item.sourceId)).toEqual(['note-new-ref'])
    for (const node of richNodeTargets) {
      expect(trackedTargets.has(node)).toBe(false)
    }
  })
})
