import type { FileItem, ImageItem, HostedPage } from '@/types'
import { versionUrl, type PrivateFile, type ChatMaterial } from '@/api/materials'
import { fileUrl } from '@/api/conversations'
import { fileDisplayName } from '@/utils/files'
import {
  formatResourceBytes,
  fileCategory,
  normalizedResourceText,
  resourceBytes,
} from '@/utils/resourceLibrary'
import { absoluteUrl } from '@/utils/share'

export type MaterialSource =
  | { kind: 'private'; personal: PrivateFile }
  | { file: FileItem; kind: 'file' }
  | { image: ImageItem; kind: 'image' }
  | { page: HostedPage; kind: 'page' }
  | { chat: ChatMaterial; kind: 'chat' }
  | { link: SavedLink; kind: 'link' }
export type Material = MaterialSource & {
  key: string
  name: string
  source: string
  author: string
  time: string
  stamp: number
  category: string
  text: string
  size: string
  bytes: number | null
  url: string
  thumb?: string
  projectId?: string | null
  stable: boolean
}
export interface SavedLink {
  id: string
  name: string
  url: string
  createdAt: string
}
export interface MaterialFolder {
  id: string
  name: string
  keys: string[]
}
export interface Library {
  stars: string[]
  folders: MaterialFolder[]
  links: SavedLink[]
}

export function safeLink(url: string) {
  try {
    const value = new URL(url)
    return ['https:', 'http:'].includes(value.protocol) && !value.username && !value.password
      ? value.href
      : ''
  } catch {
    return ''
  }
}

export function decodeLibrary(raw: string | null): Library {
  if (!raw) return { stars: [], folders: [], links: [] }
  const v = JSON.parse(raw) as Library
  const strings = (values: string[]) =>
    Array.isArray(values) && values.every((x) => typeof x === 'string')
  if (
    !strings(v.stars) ||
    !Array.isArray(v.folders) ||
    !Array.isArray(v.links) ||
    v.folders.some(
      (f) => typeof f?.name !== 'string' || typeof f.id !== 'string' || !strings(f.keys),
    ) ||
    v.links.some(
      (l) =>
        typeof l?.name !== 'string' ||
        typeof l.id !== 'string' ||
        typeof l.createdAt !== 'string' ||
        !safeLink(l.url),
    )
  ) {
    throw new Error('资料配置格式无效')
  }
  return v
}

export function materialRows(
  files: FileItem[],
  images: ImageItem[],
  pages: HostedPage[],
  chat: ChatMaterial[],
  links: SavedLink[],
  projects: Map<string, string>,
  members: Map<string, string>,
  personal: PrivateFile[] = [],
): Material[] {
  const rows: Material[] = []
  function make(
    item: MaterialSource,
    id: string | undefined,
    name: string,
    source: string,
    url: string,
    date?: string | null,
    author = '',
    time = '',
    blob?: FileItem | ImageItem,
    projectId?: string | null,
    thumb?: string,
    extra = '',
  ) {
    const location = (projectId && projects.get(projectId)) || source
    rows.push({
      ...item,
      key: item.kind + ':' + (id || url),
      stable: !!id,
      name,
      source: location,
      url,
      author,
      time: time || date?.slice(0, 10) || '',
      stamp: Date.parse(date || '') || 0,
      category:
        item.kind === 'file'
          ? fileCategory(item.file)
          : item.kind === 'chat'
            ? thumb
              ? 'image'
              : fileCategory(item.chat)
            : item.kind,
      text: normalizedResourceText(name, source, location, author, extra, blob?.name),
      size: blob?.size || '',
      bytes: blob ? resourceBytes(blob) : null,
      projectId,
      thumb,
    })
  }
  for (const f of personal) {
    if (f.trashed) continue
    make({ kind: 'private', personal: f }, f.id, f.name, '个人资料', versionUrl(f), f.updatedAt)
    const row = rows[rows.length - 1]!
    row.size = formatResourceBytes(f.byteSize)
    row.bytes = f.byteSize
    row.category = /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(f.name) ? 'image' : fileCategory(f)
  }
  for (const f of files)
    make(
      { kind: 'file', file: f },
      f.id,
      fileDisplayName(f),
      members.get(f.by) ? members.get(f.by) + ' 上传' : '文件库',
      f.link,
      f.createdAt,
      members.get(f.by) || f.by,
      f.time,
      f,
      f.projectId,
      undefined,
      f.by,
    )
  for (const i of images)
    make(
      { kind: 'image', image: i },
      i.id,
      i.name,
      i.from || '图片',
      i.url,
      i.createdAt,
      '',
      i.time,
      i,
      i.projectId,
      i.previewUrl || i.url,
    )
  for (const p of pages)
    make(
      { kind: 'page', page: p },
      p.id,
      p.title,
      p.published === false ? '已下线' : p.sourceType === 'AI_RUN_REPORT' ? 'AI 报告' : '网页托管',
      p.url,
      p.updatedAtIso,
      '',
      p.updatedAt,
      undefined,
      p.projectId,
      undefined,
      p.fileName + ' ' + p.url,
    )
  for (const c of chat) {
    const url = fileUrl(c.room, c.seq, c.idx)
    make(
      { kind: 'chat', chat: c },
      [c.room, c.seq, c.idx].join(':'),
      c.name,
      c.title || '消息',
      url,
      c.createdAt,
      c.author,
      '',
      undefined,
      undefined,
      c.contentType?.startsWith('image/') ? url + '?preview=true' : undefined,
      '消息',
    )
  }
  for (const link of links)
    make(
      { kind: 'link', link },
      link.id,
      link.name,
      new URL(link.url).hostname,
      link.url,
      link.createdAt,
      '',
      '',
      undefined,
      undefined,
      undefined,
      link.url,
    )
  return rows.sort((a, b) => b.stamp - a.stamp)
}

export function materialReference(row: Material) {
  if (row.kind === 'chat')
    return absoluteUrl(
      '/communication?room=' + encodeURIComponent(row.chat.room) + '&message=' + row.chat.seq,
    )
  if (row.kind === 'link') return row.url
  return absoluteUrl('/files?material=' + encodeURIComponent(row.key))
}

export function materialMarkdown(rows: Material[]) {
  return rows
    .map(
      (row) =>
        '[' +
        row.name.replace(/[\r\n]/g, ' ').replace(/[\\[\]<>]/g, '\\$&') +
        '](' +
        materialReference(row).replace(/\(/g, '%28').replace(/\)/g, '%29') +
        ')',
    )
    .join('\n\n')
}
