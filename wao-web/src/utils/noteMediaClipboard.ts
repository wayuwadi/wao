import { renderMarkdown } from './markdown'
import type { RichDocContent } from '@/types'
export { copyOriginalImage } from './imageClipboard'

/** 保留正文、资源链接和图号，原图通过独立的图片剪贴板步骤复制。 */
export function noteMediaCopyText(content: RichDocContent): string {
  const root = new DOMParser().parseFromString(renderMarkdown(content.markdown), 'text/html').body
  root.querySelectorAll('img').forEach((image, index) => image.replaceWith(`[图 ${index + 1}${image.alt ? `：${image.alt}` : ''}]`))
  root.querySelectorAll('a').forEach(link => {
    const target = link.getAttribute('href')
    if (target && target !== link.textContent) link.append(` (${target})`)
  })
  root.querySelectorAll('br').forEach(node => node.replaceWith('\n'))
  root.querySelectorAll('li').forEach(node => node.prepend('• '))
  root.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,pre,tr,blockquote').forEach(node => node.append('\n\n'))
  root.querySelectorAll('td,th').forEach(node => node.append('\t'))
  return (root.textContent ?? '').trim()
}
