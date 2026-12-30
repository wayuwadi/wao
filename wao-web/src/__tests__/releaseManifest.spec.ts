import { describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import { fetchWebRelease, parseReleaseEdition, parseReleaseDemo } from '@/api/version'
import { CURRENT_RELEASE } from '@/data/featureCatalog'
import { MODULES } from '@/config/nav'
import type { ReleaseHighlight } from '@/types/featureExplorer'
vi.mock('axios', () => ({ default: { get: vi.fn() } }))
const sampleHighlight: ReleaseHighlight = CURRENT_RELEASE.highlights[0] ?? {
  featureId: 'notes',
  eyebrow: '功能改进',
  title: '示例功能说明',
  summary: '小记已更新：示例功能说明。',
  points: [],
}
describe('公开版本清单', () => {
  it('新登记动作保留说明与安全标识，旧制品不执行未知路由', () => {
    const data = {...CURRENT_RELEASE,highlights:[{...sampleHighlight,action:{target:'future-registered-entry',label:'查看新功能'}}]}
    expect(parseReleaseEdition(data)).toEqual(data)
  })
  it('仅接受登记且属于该功能的体验入口，保留发布区间及阅读演示', () => {
    const item={ ...sampleHighlight, featureId:'notes' as const, action:{target:'notes-reading',label:'进入阅读'}, demo:{presentation:'inline' as const,kind:'notes-reading' as const,alt:'阅读编辑示意'} }
    const data={ ...CURRENT_RELEASE, baseSha:'a'.repeat(40), rangeVerified:true, prominence:'minor' as const, highlights:[item] }
    expect(parseReleaseEdition(data)).toEqual(data)
    expect(parseReleaseEdition({...data,highlights:[{...item,action:{target:'workspace-connections',label:'外部入口'}}]})).toBeNull()
    expect(parseReleaseEdition({...data,highlights:[{...item,action:{target:'https://evil.test',label:'外部入口'}}]})).toBeNull()
    expect(parseReleaseEdition({...data,baseSha:'unknown'})).toBeNull()
    expect(parseReleaseEdition({...data,rangeVerified:'true'})).toBeNull()
    expect(parseReleaseEdition({...data,highlights:[{...item,action:{...item.action,url:'https://evil.test'}}]})).toEqual(data)
  })
  it('兼容旧清单并保留新步骤与专用演示，拒绝外部图和目录穿越',()=>{
    const base=sampleHighlight
    const demo={presentation:'window' as const,kind:'notes-layout' as const,alt:'记录区示意'}
    const enriched={...CURRENT_RELEASE,highlights:[{...base,steps:['点击记录'],demo}]}
    expect(parseReleaseEdition(enriched)).toEqual(enriched)
    for(const image of ['https://evil.test/x.png','assets/release-guides/../secret.png','assets/release-guides/x.svg','assets/release-guides/x.png?token=x'])
      expect(parseReleaseDemo({presentation:'inline',image,alt:'测试'})).toBeNull()
    expect(parseReleaseDemo({...demo,kind:'invented'})).toBeNull()
    expect(parseReleaseDemo({...demo,image:'assets/release-guides/x.png'})).toBeNull()
    expect(parseReleaseEdition({...enriched,highlights:[{...enriched.highlights[0],steps:['']}]})).toBeNull()
  })
  it('当前说明全部对应已有路由，并保留缺少说明的旧制品兼容性', async () => {
    expect(parseReleaseEdition(CURRENT_RELEASE)).toEqual(CURRENT_RELEASE)
    for (const item of CURRENT_RELEASE.highlights)
      expect(MODULES[item.featureId]?.path).toBeTruthy()
    vi.mocked(axios.get).mockResolvedValue({ data: { version: 'old1234' } })
    expect(await fetchWebRelease()).toEqual({ version: 'old1234', release: null })
  })
  it('拒绝格式错误和外部 URL 功能 id，不传递未知字段', async () => {
    expect(parseReleaseEdition({ ...CURRENT_RELEASE, highlights: [null] })).toBeNull()
    expect(
      parseReleaseEdition({
        ...CURRENT_RELEASE,
        highlights: [{ ...CURRENT_RELEASE.highlights[0], featureId: 'https://evil.test' }],
      }),
    ).toBeNull()
    expect(parseReleaseEdition({ ...CURRENT_RELEASE, externalUrl: 'https://evil.test' })).toEqual(
      CURRENT_RELEASE,
    )
    vi.mocked(axios.get).mockResolvedValue({
      data: { version: 'bad1234', release: { title: '不完整' } },
    })
    await expect(fetchWebRelease()).rejects.toThrow('更新说明格式无效')
  })
  it('解析版本清单时过滤纯 iOS 亮点并清理旧占位文案与空步骤', () => {
    const raw = {
      id: 'git-release-demo',
      publishedOn: '2026-12-30',
      attention: 'feature' as const,
      title: '本次发布的全部变化',
      intro: '以下汇总从上次发布到当前构建的全部功能变化；维护记录保留在「最近更新」。',
      highlights: [
        {
          id: 'ios-414',
          sourceSubject: 'feat(ios): 重构待办多级子任务树 (#414)',
          featureId: 'changelog',
          eyebrow: '功能改进',
          title: '重构待办多级子任务树',
          summary: '这项变化尚未附带功能介绍和使用步骤。',
          points: [],
        },
        {
          id: 'web-412',
          sourceSubject: 'feat(web): 合并主页 Orca 胶囊与左下角统一通知中心 (#412)',
          featureId: 'changelog',
          eyebrow: '功能改进',
          title: '合并主页 Orca 胶囊与左下角统一通知中心',
          summary: '这项变化尚未附带功能介绍和使用步骤。',
          points: [],
          steps: [],
        },
      ],
    }
    const parsed = parseReleaseEdition(raw)
    expect(parsed).not.toBeNull()
    expect(parsed!.highlights).toHaveLength(1)
    expect(parsed!.highlights[0]!.id).toBe('web-412')
    expect(parsed!.highlights[0]!.summary).toBe('网页端已合并主页 Orca 胶囊与左下角统一通知中心。')
    expect(parsed!.highlights[0]!.steps).toBeUndefined()
  })
})
