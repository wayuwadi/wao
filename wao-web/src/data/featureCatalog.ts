import type { ReleaseEdition } from '@/types/featureExplorer'

/** 按可靠发布区间生成的说明；边界不可验证时仅说明 HEAD。 */
export const CURRENT_RELEASE = __WAO_BUILD_RELEASE__

let releaseHistoryPromise: Promise<ReleaseEdition[]> | null = null

/** 保留已确认的历史记录，通过独立异步 chunk 按需加载；功能目录只在 navigationCatalog.ts 维护。 */
export function loadReleaseHistory(): Promise<ReleaseEdition[]> {
  if (!releaseHistoryPromise) {
    releaseHistoryPromise = import('virtual:wao-release-history').then(({ default: archive }) => [
      CURRENT_RELEASE,
      ...archive.filter(item => item.id !== CURRENT_RELEASE.id),
    ])
  }
  return releaseHistoryPromise
}
