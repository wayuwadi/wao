import { feishuLinkIcon } from './chatLinks'

// 仅凭地址识别来源，不请求网站图标，也不把路径中的分享码或查询参数当作标题。
function site(url: URL) {
  const path = url.pathname
  if (url.protocol !== 'https:' || url.port) return
  if (url.hostname === 'r.qq.com' && /^\/wetype\/voicerecorder\/?$/.test(path)) {
    return { title: '微信输入法 · 录音分享', icon: 'ri-mic-line', preview: true }
  }
  if (url.hostname === 'mp.weixin.qq.com' && /^\/s(?:\/|$)/.test(path)) {
    return { title: '微信公众号文章', icon: 'ri-article-line', preview: true }
  }
  if (url.hostname === 'www.bilibili.com' && path.startsWith('/video/')) {
    return { title: '哔哩哔哩 · 视频', icon: 'ri-video-line', preview: true }
  }
  if (url.hostname === 'github.com') {
    const repo = path.match(/^\/([\w-]+\/[\w.-]+)(?:\/(issues|pull)\/(\d+))?\/?$/)
    if (repo) return { title: repo[1] + (repo[2] ? ' #' + repo[3] : ''), icon: 'ri-github-line', preview: true }
  }
  if (url.hostname === 'www.yuque.com' && /^\/[^/]+\/[^/]+\/.+/.test(path)) {
    return { title: '语雀文档', icon: 'ri-book-2-line', preview: true }
  }
  if (url.hostname === 'docs.qq.com' && /^\/(doc|sheet|slide|form|pdf|aio)\//.test(path)) {
    return { title: '腾讯文档', icon: 'ri-file-text-line' }
  }
  const icon = feishuLinkIcon(url)
  if (icon) {
    const title = icon === 'ri-book-2-line' ? '飞书知识库' : icon === 'ri-sticky-note-line' ? '飞书笔记' : '飞书文档'
    return { title, icon }
  }
}

export function webCard(url: URL, href: string, label: string) {
  const source = site(url)
  if (!source && !label) return
  return {
    kind: 'web' as const, href, label, host: url.host, title: label || source?.title || url.host,
    icon: source?.icon ?? 'ri-links-line', preview: !!source?.preview,
  }
}

// 在惰性模板中解析，绝不挂载站点 DOM。只取有限的纯文本，不加载图片和脚本。
export function webCardSummary(head: string) {
  const template = document.createElement('template')
  template.innerHTML = head
  const root = template.content
  const text = (value?: string | null) => value?.replace(/\s+/g, ' ').trim() || ''
  const title = text(root.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content)
    || text(root.querySelector('title')?.textContent)
  const description = text(root.querySelector<HTMLMetaElement>('meta[property="og:description"]')?.content)
    || text(root.querySelector<HTMLMetaElement>('meta[name="description"]')?.content)
  return [title, description !== title ? description : ''].filter(Boolean).join(' · ').slice(0, 300)
}
