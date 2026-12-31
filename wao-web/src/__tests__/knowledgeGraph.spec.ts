import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import type { Doc, KnowledgeBase, Task } from '@/types'
import {
  buildKnowledgeGraph,
  computeNodeRadius,
  KNOWLEDGE_GRAPH_NODE_STYLES,
  nodeKey,
  searchKnowledgeGraphNodes,
} from '@/utils/knowledgeGraph'

function makeDoc(overrides: Partial<Doc> & { id: string; title: string }): Doc {
  return {
    author: 'u1',
    created: '2026-12-30T08:00:00Z',
    updated: '2026-12-31T08:00:00Z',
    links: [],
    blocks: [],
    backlinks: [],
    kbId: 'kb-1',
    ...overrides,
  }
}

function makeTask(id: string, title: string): Task {
  return {
    id,
    title,
    status: '进行中',
    pr: 'P1',
    project: null,
    owner: 'u1',
    due: '2026-12-31',
    desc: '',
    tags: [],
    subs: [],
    comments: [],
  } as unknown as Task
}

const sampleKbs: KnowledgeBase[] = [
  { id: 'kb-1', name: '架构手册', icon: 'ri-book-2-line', color: '', project: null, desc: '', folders: [] },
  { id: 'kb-notes', name: '小记', icon: 'ri-quill-pen-fill', color: '', project: null, desc: '', folders: [], notes: true },
]

describe('knowledgeGraph 确定性关系图谱引擎', () => {
  it('提取 Markdown / 富文本 wao:// 链接并合并 doc.links 与 doc.backlinks，正确区分文档/小记/待办', () => {
    const docs: Record<string, Doc> = {
      d1: makeDoc({
        id: 'd1',
        title: '核心架构设计',
        content: {
          version: 1,
          markdown: '参考 [研发小记](wao://note/n1) 与 [待办清单](wao://task/t1)，并自引 [自身](wao://doc/d1)',
        },
        links: [{ type: 'doc', id: 'd2' }],
      }),
      d2: makeDoc({
        id: 'd2',
        title: '性能基线规范',
        content: {
          version: 1,
          markdown: '详见 [核心架构设计](wao://doc/d1)',
        },
        backlinks: [{ type: 'doc', id: 'd3', snippet: '服务端历史引用' }],
      }),
      d3: makeDoc({
        id: 'd3',
        title: '历史归档引用源',
      }),
      n1: makeDoc({
        id: 'n1',
        title: '灵感小记',
        kbId: 'kb-notes',
        content: {
          version: 1,
          markdown: '',
          document: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: '回看架构',
                    marks: [{ type: 'link', attrs: { href: 'wao://doc/d1' } }],
                  },
                ],
              },
            ],
          },
        },
      }),
      dIso: makeDoc({
        id: 'dIso',
        title: '孤立文档',
      }),
    }

    const tasks = [makeTask('t1', '完成 WebKit 压测')]

    const result = buildKnowledgeGraph({
      docs: reactive(docs),
      tasks: reactive(tasks),
      kbs: reactive(sampleKbs),
    })

    // 孤立文档不进入图谱
    const keys = new Set(result.nodes.map((n) => n.key))
    expect(keys.has('doc:d1')).toBe(true)
    expect(keys.has('doc:d2')).toBe(true)
    expect(keys.has('doc:d3')).toBe(true)
    expect(keys.has('note:n1')).toBe(true)
    expect(keys.has('task:t1')).toBe(true)
    expect(keys.has('doc:dIso')).toBe(false)

    // 无自环
    expect(result.edges.some((e) => e.source === e.target)).toBe(false)

    // 边覆盖 doc->note, doc->task, doc->doc (doc.links), doc->doc (wao://), doc->doc (server backlink), note->doc
    const edgeIds = new Set(result.edges.map((e) => e.id))
    expect(edgeIds.has('doc:d1->note:n1')).toBe(true)
    expect(edgeIds.has('doc:d1->task:t1')).toBe(true)
    expect(edgeIds.has('doc:d1->doc:d2')).toBe(true)
    expect(edgeIds.has('doc:d2->doc:d1')).toBe(true)
    expect(edgeIds.has('doc:d3->doc:d2')).toBe(true)
    expect(edgeIds.has('note:n1->doc:d1')).toBe(true)

    // d1 是核心枢纽，半径落在 [6, 14] 且大于叶子节点 t1
    const d1 = result.nodes.find((n) => n.key === 'doc:d1')!
    const t1 = result.nodes.find((n) => n.key === 'task:t1')!
    expect(d1.outDegree).toBe(3)
    expect(d1.inDegree).toBe(2)
    expect(d1.radius).toBeGreaterThan(t1.radius)
    expect(d1.radius).toBeLessThanOrEqual(14)
    expect(t1.radius).toBeGreaterThanOrEqual(6)
    expect(d1.showLabel).toBe(true)

    // 语义色全部使用 WAO CSS 变量，零硬编码色
    expect(KNOWLEDGE_GRAPH_NODE_STYLES.doc.fillVar).toBe('var(--wao-primary)')
    expect(KNOWLEDGE_GRAPH_NODE_STYLES.note.fillVar.startsWith('var(--wao-')).toBe(true)
    expect(KNOWLEDGE_GRAPH_NODE_STYLES.task.fillVar.startsWith('var(--wao-')).toBe(true)
  })

  it('相同输入两次构建产生完全确定性的坐标，且节点半径平滑收敛在 6–14px', () => {
    const docs: Record<string, Doc> = {
      a: makeDoc({ id: 'a', title: '节点 A', content: { version: 1, markdown: '[B](wao://doc/b) [C](wao://doc/c)' } }),
      b: makeDoc({ id: 'b', title: '节点 B', content: { version: 1, markdown: '[C](wao://doc/c)' } }),
      c: makeDoc({ id: 'c', title: '节点 C', content: { version: 1, markdown: '[A](wao://doc/a)' } }),
    }

    const r1 = buildKnowledgeGraph({ docs, kbs: sampleKbs })
    const r2 = buildKnowledgeGraph({ docs, kbs: sampleKbs })

    expect(r1.nodes.map((n) => [n.key, n.x, n.y])).toEqual(r2.nodes.map((n) => [n.key, n.x, n.y]))
    expect(computeNodeRadius(0, 10)).toBe(6)
    expect(computeNodeRadius(10, 10)).toBe(14)
    expect(computeNodeRadius(3, 10)).toBeGreaterThan(6)
    expect(computeNodeRadius(3, 10)).toBeLessThan(14)
  })

  it('当前 2 跳局部模式精准裁剪 3 跳外节点，并支持类型筛选', () => {
    // 链式拓扑：d0 -> d1 -> d2 -> d3，其中 d1 还连了 t1
    const docs: Record<string, Doc> = {
      d0: makeDoc({ id: 'd0', title: '起点', content: { version: 1, markdown: '[一层](wao://doc/d1)' } }),
      d1: makeDoc({ id: 'd1', title: '一层', content: { version: 1, markdown: '[二层](wao://doc/d2) [任务](wao://task/t1)' } }),
      d2: makeDoc({ id: 'd2', title: '二层', content: { version: 1, markdown: '[三层](wao://doc/d3)' } }),
      d3: makeDoc({ id: 'd3', title: '三层', content: { version: 1, markdown: '' } }),
    }
    const tasks = [makeTask('t1', '关联待办')]

    const local = buildKnowledgeGraph({
      docs,
      tasks,
      kbs: sampleKbs,
      scope: 'local',
      focusKey: nodeKey('doc', 'd0'),
    })
    const localKeys = new Set(local.nodes.map((n) => n.key))
    expect(localKeys.has('doc:d0')).toBe(true)
    expect(localKeys.has('doc:d1')).toBe(true)
    expect(localKeys.has('doc:d2')).toBe(true)
    expect(localKeys.has('task:t1')).toBe(true)
    expect(localKeys.has('doc:d3')).toBe(false)

    // 类型筛选去掉待办
    const docsOnly = buildKnowledgeGraph({
      docs,
      tasks,
      kbs: sampleKbs,
      scope: 'local',
      focusKey: nodeKey('doc', 'd0'),
      types: new Set(['doc']),
    })
    expect(docsOnly.nodes.every((n) => n.type === 'doc')).toBe(true)
    expect(docsOnly.nodes.some((n) => n.key === 'task:t1')).toBe(false)
  })

  it('超过 80 个连接节点时按连接度优先截断为 Top 80 并标记 truncated', () => {
    const docs: Record<string, Doc> = {}
    const hubLinks: string[] = []
    for (let i = 1; i <= 94; i++) {
      const id = `leaf-${i}`
      hubLinks.push(`[叶子${i}](wao://doc/${id})`)
      docs[id] = makeDoc({
        id,
        title: `叶子文档 ${i}`,
        content: { version: 1, markdown: i <= 5 ? '[核心枢纽](wao://doc/hub)' : '' },
      })
    }
    docs.hub = makeDoc({
      id: 'hub',
      title: '核心枢纽',
      content: { version: 1, markdown: hubLinks.join(' ') },
    })

    const result = buildKnowledgeGraph({ docs, kbs: sampleKbs })
    expect(result.workspaceConnectedNodes).toBe(95)
    expect(result.truncated).toBe(true)
    expect(result.nodes.length).toBe(80)
    expect(result.nodes[0]?.key).toBe('doc:hub')
  })

  it('0 连接工作区返回空图谱且搜索函数按匹配优先级排序', () => {
    const empty = buildKnowledgeGraph({
      docs: { d1: makeDoc({ id: 'd1', title: '无连接文档' }) },
      kbs: sampleKbs,
    })
    expect(empty.workspaceConnectedNodes).toBe(0)
    expect(empty.nodes).toEqual([])
    expect(empty.edges).toEqual([])

    const graph = buildKnowledgeGraph({
      docs: {
        d1: makeDoc({ id: 'd1', title: '图谱引擎', content: { version: 1, markdown: '[知识图谱说明](wao://doc/d2)' } }),
        d2: makeDoc({ id: 'd2', title: '知识图谱说明', content: { version: 1, markdown: '' } }),
      },
      kbs: sampleKbs,
    })
    const hits = searchKnowledgeGraphNodes(graph.nodes, '图谱')
    expect(hits.map((n) => n.id)).toEqual(['d1', 'd2'])
  })
})
