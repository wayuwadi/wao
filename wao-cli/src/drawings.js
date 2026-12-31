import { createInterface } from 'node:readline/promises'
import { readUtf8 } from './content.js'
import { MAC_ENDPOINT } from './mac-login.js'

export const DRAWINGS_HELP = `用法：
  wao drawings list [--keyword 关键词] [--project-id ID] [--limit N] [--offset N] [--output json]
  wao drawings get ID [--include-scene] [--output json]
  wao drawings create --title 标题 [--scene-file scene.json|-] [--project-id ID] [--request-id HEX32] [--output json]
  wao drawings update ID --expected-revision REV [--scene-file scene.json|-] [--title 标题] [--output json]
  wao drawings share ID [--validity 1h|1d|7d|permanent] [--yes] [--output json]

授权：
  wao auth login --mac --scope drawings   独立签发或复用 WAO 画板授权（可改用 --mac-dev）
  wao auth status --scope drawings        检查画板授权及可用工具
  wao auth logout --scope drawings        仅移除 Mac 画板专用凭据

说明：
  list 默认仅返回元信息（id、title、revision、updatedAt、url），不读取全量 scene。
  get 默认仅返回元信息；显式传 --include-scene 时返回完整 { elements, files, appState }。
  create/update 默认严格私有，绝不生成 /s/drawing 公开分享链接；update 必须提供 --expected-revision 防覆盖。
  share 仅在显式调用时生成对外只读分享链接；自动化请显式传 --yes。`

const ALLOWED_FLAGS = {
  list: new Set(['keyword', 'project-id', 'limit', 'offset']),
  get: new Set(['include-scene']),
  create: new Set(['title', 'scene-file', 'project-id', 'request-id']),
  update: new Set(['expected-revision', 'scene-file', 'title']),
  share: new Set(['validity', 'yes']),
}
const BOOL_FLAGS = new Set(['include-scene', 'yes'])
const VALIDITIES = new Set(['1h', '1d', '7d', 'permanent'])

function parseDrawingsArgs(words, action) {
  const allowed = ALLOWED_FLAGS[action]
  const flags = new Map()
  const positional = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (!word.startsWith('--')) {
      positional.push(word)
      continue
    }
    const name = word.slice(2)
    if (!allowed.has(name)) {
      throw new Error(`wao drawings ${action} 不支持 --${name}；运行 wao drawings --help 查看用法`)
    }
    if (flags.has(name)) throw new Error(`重复选项 --${name}`)
    if (BOOL_FLAGS.has(name)) {
      const next = words[i + 1]
      if (next === 'true' || next === 'false') {
        flags.set(name, next === 'true')
        i++
      } else {
        flags.set(name, true)
      }
      continue
    }
    const value = words[++i]
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} 缺少值`)
    flags.set(name, value)
  }
  const needsId = ['get', 'update', 'share'].includes(action)
  if (needsId && positional.length !== 1) throw new Error(`wao drawings ${action} 需要一个画板 ID`)
  if (!needsId && positional.length > 0) throw new Error(`wao drawings ${action} 不接受位置参数`)
  return { id: positional[0], flags }
}

function parseInteger(raw, flag, min, max) {
  const value = Number(raw)
  if (!String(raw).trim() || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`--${flag} 必须是 ${min} 到 ${max} 之间的整数`)
  }
  return value
}

async function readSceneFile(path, stdin) {
  const raw = await readUtf8(path, stdin)
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('--scene-file 必须是有效的 JSON 文件')
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new Error('--scene-file 顶层必须是 JSON 对象')
  }
  if (!Array.isArray(parsed.elements)) {
    throw new Error('--scene-file 缺少有效的 elements 数组')
  }
  return parsed
}

export async function confirmDrawingShare(id, validity, stdin, stdout) {
  if (!stdin.isTTY) {
    throw new Error('生成对外公开分享链接需要交互确认；确认画板内容可公开后，自动化可显式使用 --yes')
  }
  stdout.write(`即将为画板 ${id} 生成对外只读分享链接（有效期：${validity}）。\n确认画板内容可公开后，输入 yes 继续：\n`)
  const prompt = createInterface({ input: stdin, output: stdout })
  try {
    const answer = (await prompt.question('> ')).trim().toLowerCase()
    if (answer !== 'yes' && answer !== 'y') throw new Error('已取消分享')
  } finally {
    prompt.close()
  }
}

async function resolveDrawingsToken({ url, platform, env, tokenProvider, drawingsTokenProvider }) {
  const officialMac = platform === 'darwin' && url === MAC_ENDPOINT
  if (officialMac && !env.WAO_TOKEN?.trim() && drawingsTokenProvider) {
    const dedicated = await drawingsTokenProvider()
    if (dedicated) return dedicated
  }
  return tokenProvider()
}

export async function runDrawings(rest, {
  url,
  stdout,
  stderr,
  stdin,
  tokenProvider,
  drawingsTokenProvider,
  clientFactory,
  formatOutput,
  output,
  platform = process.platform,
  env = process.env,
  confirmShare = confirmDrawingShare,
}) {
  if (rest.length === 1 || rest.includes('--help') || rest.includes('-h')) {
    stdout.write(DRAWINGS_HELP + '\n')
    return
  }
  const action = rest[1]
  if (!['list', 'get', 'create', 'update', 'share'].includes(action)) {
    throw new Error(`未知画板操作：${action}；运行 wao drawings --help 查看用法`)
  }
  const { id, flags } = parseDrawingsArgs(rest.slice(2), action)
  const token = await resolveDrawingsToken({ url, platform, env, tokenProvider, drawingsTokenProvider })
  const client = clientFactory({ url, token })

  if (action === 'list') {
    const args = {}
    if (flags.has('keyword')) args.keyword = flags.get('keyword')
    if (flags.has('project-id')) args.project_id = flags.get('project-id')
    if (flags.has('limit')) args.limit = parseInteger(flags.get('limit'), 'limit', 1, 100)
    if (flags.has('offset')) args.offset = parseInteger(flags.get('offset'), 'offset', 0, Number.MAX_SAFE_INTEGER)
    const data = await client.call('list_drawings', args)
    stdout.write(`${formatOutput(data, output)}\n`)
    return
  }

  if (action === 'get') {
    const args = { drawing_id: id }
    if (flags.get('include-scene')) args.include_scene = true
    const data = await client.call('get_drawing', args)
    stdout.write(`${formatOutput(data, output)}\n`)
    return
  }

  if (action === 'create') {
    const title = flags.get('title')?.trim()
    if (!title) throw new Error('缺少必填选项 --title')
    const args = { title }
    if (flags.has('project-id')) args.project_id = flags.get('project-id')
    if (flags.has('request-id')) args.request_id = flags.get('request-id')
    if (flags.has('scene-file')) args.scene = await readSceneFile(flags.get('scene-file'), stdin)
    const data = await client.call('create_drawing', args)
    stdout.write(`${formatOutput(data, output)}\n`)
    return
  }

  if (action === 'update') {
    if (!flags.has('expected-revision')) throw new Error('缺少必填选项 --expected-revision')
    const expectedRevision = parseInteger(flags.get('expected-revision'), 'expected-revision', 1, Number.MAX_SAFE_INTEGER)
    if (!flags.has('scene-file') && !flags.has('title')) {
      throw new Error('更新画板至少需要提供 --scene-file 或 --title')
    }
    const args = { drawing_id: id, expected_revision: expectedRevision }
    if (flags.has('title')) args.title = flags.get('title').trim()
    if (flags.has('scene-file')) args.scene = await readSceneFile(flags.get('scene-file'), stdin)
    const data = await client.call('update_drawing', args)
    stdout.write(`${formatOutput(data, output)}\n`)
    return
  }

  const validity = flags.get('validity') || '7d'
  if (!VALIDITIES.has(validity)) throw new Error('--validity 仅支持 1h、1d、7d 或 permanent')
  if (!flags.get('yes')) {
    await confirmShare(id, validity, stdin, output === 'json' ? stderr : stdout)
  }
  const data = await client.call('share_drawing', { drawing_id: id, validity })
  const enriched = data && typeof data === 'object' && typeof data.shareUrl === 'string'
    ? { ...data, publicUrl: new URL(data.shareUrl, new URL(url).origin).toString() }
    : data
  stdout.write(`${formatOutput(enriched, output)}\n`)
}
