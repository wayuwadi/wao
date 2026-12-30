import { describe, expect, it } from 'vitest'
import {
  buildNaturalHighlightSummary,
  isIosOnlyReleaseHighlight,
  sanitizeReleaseEdition,
  sanitizeReleaseHighlight,
} from '@/utils/releaseDisplay'
import type { ReleaseEdition, ReleaseHighlight } from '@/types/featureExplorer'

describe('Web 更新展示过滤与摘要兜底', () => {
  it('识别并过滤纯 iOS 提交来源的亮点，保留 Web 亮点', () => {
    const iosItem: ReleaseHighlight = {
      id: 'ios-1',
      sourceSubject: 'feat(ios): 重构待办多级子任务树 (#414)',
      featureId: 'changelog',
      eyebrow: '功能改进',
      title: '重构待办多级子任务树',
      summary: '这项变化尚未附带功能介绍和使用步骤。',
      points: [],
    }
    const webItem: ReleaseHighlight = {
      id: 'web-1',
      sourceSubject: 'feat(chat): 落地聊天分支回复协议 (#413)',
      featureId: 'changelog',
      eyebrow: '功能改进',
      title: '落地聊天分支回复协议',
      summary: '这项变化尚未附带功能介绍和使用步骤。',
      points: [],
      steps: [],
    }

    expect(isIosOnlyReleaseHighlight(iosItem)).toBe(true)
    expect(isIosOnlyReleaseHighlight(webItem)).toBe(false)

    const edition: ReleaseEdition = {
      id: 'git-release-demo',
      publishedOn: '2026-12-30',
      attention: 'feature',
      title: '本次发布的全部变化',
      intro: '本次改动尚未附带使用说明，完整提交记录可在「最近更新」查看。',
      highlights: [iosItem, webItem],
    }

    const sanitized = sanitizeReleaseEdition(edition)
    expect(sanitized.highlights).toHaveLength(1)
    expect(sanitized.highlights[0]!.id).toBe('web-1')
    expect(sanitized.highlights[0]!.summary).not.toMatch(/尚未附带|功能介绍和使用步骤/)
    expect(sanitized.highlights[0]!.summary).toBe('已落地聊天分支回复协议。')
    expect(sanitized.highlights[0]!.steps).toBeUndefined()
    expect(sanitized.intro).not.toContain('尚未附带使用说明')
    expect(sanitized.title).toBe('落地聊天分支回复协议')
  })

  it('当整批亮点全为纯 iOS 提交时收敛为维护更新', () => {
    const edition: ReleaseEdition = {
      id: 'git-release-ios-only',
      publishedOn: '2026-12-30',
      attention: 'feature',
      title: '补齐自我对话空间「我」',
      intro: '以下汇总从上次发布到当前构建的全部功能变化；维护记录保留在「最近更新」。',
      highlights: [
        {
          id: 'ios-only',
          sourceSubject: 'feat(ios): 补齐自我对话空间「我」',
          featureId: 'changelog',
          eyebrow: '功能改进',
          title: '补齐自我对话空间「我」',
          summary: '这项变化尚未附带功能介绍和使用步骤。',
          points: [],
        },
      ],
    }

    const sanitized = sanitizeReleaseEdition(edition)
    expect(sanitized.attention).toBe('maintenance')
    expect(sanitized.title).toBe('日常维护更新')
    expect(sanitized.highlights).toEqual([])
  })

  it('保留有效手工摘要和非空步骤，不破坏正常条目', () => {
    const valid: ReleaseHighlight = {
      id: 'manual-1',
      featureId: 'notes',
      eyebrow: '功能改进',
      title: '快速小记支持浮层',
      summary: '在任意页面随时记录灵感。',
      points: ['支持快捷键呼出'],
      steps: ['按快捷键打开浮层'],
    }
    expect(sanitizeReleaseHighlight(valid)).toBe(valid)
  })

  it('根据 scope 和清洗后标题生成自然克制中文摘要', () => {
    expect(
      buildNaturalHighlightSummary({
        sourceSubject: 'fix(weread): 修复继续阅读与封面空白 (#402)',
        eyebrow: '体验修复',
        title: '修复继续阅读与封面空白',
        featureId: 'changelog',
      }),
    ).toBe('微信读书已修复继续阅读与封面空白。')
  })
})
