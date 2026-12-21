import { createInterface } from 'node:readline'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { StringDecoder } from 'node:string_decoder'
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readMacCredential, writeMacCredential } from './auth.js'

const exec = promisify(execFile)
export const CONNECTOR_KEYCHAIN_SERVICE = 'cn.wayuwa.wao.orca-connector'
export const CONNECTOR_KEYCHAIN_ACCOUNT = 'connector-token'
export const CONNECTOR_TOKEN_PREFIX = 'wao_orca_'
export const CONNECTOR_TOKEN_MIN_LENGTH = 52
export const CONNECTOR_TOKEN_MAX_LENGTH = 128
const CONNECTOR_TOKEN_EXACT_RE = /^wao_orca_[A-Za-z0-9_-]{43,119}$/
const ANSI_ESCAPE_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|[@-Z\\-_])/g
const MAX_TOKEN_INPUT_CHARS = 16_384
const QUOTE_PAIRS = [
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['“', '”'],
  ['‘', '’'],
]
const SAFE_TOPIC_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const DOWNLOAD_PATH_RE = /^\/api\/orca-connector\/topics\/[A-Za-z0-9_-]{1,64}\/files\/\d+(?:\/\d+)?$/
const DEFAULT_CONNECTOR_URL = 'https://wao.wayuwa.cn'
const MCP_SUFFIX = '/api/mcp/orca-connector'
const PROTOCOL_VERSION = '2025-11-25'
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
const CACHE_RETENTION_MS = 7 * 24 * 3600 * 1000

export const CONNECTOR_HELP = `WAO Orca 双向连接器 CLI & stdio MCP 桥接

用法：
  wao connector login [--url https://wao.wayuwa.cn] [--token-stdin]
      安全输入 wao_orca_ 令牌并存入 macOS 钥匙串（或 0600 配置文件），同时校验连接
  wao connector status [--url ...] [--output json|table]
      检查连接器连通性、端点地址与服务端实时工具目录
  wao connector logout
      删除本机保存的连接器令牌与配置
  wao connector mcp [--bot-name <Bot名>] [--url ...]
      启动零依赖 stdio JSON-RPC 2.0 MCP Server（供 orca bot tools add 挂载）

环境变量：
  WAO_ORCA_TOKEN   覆盖钥匙串中的连接器令牌（可选）
  WAO_ORCA_URL     覆盖连接器服务地址（默认 https://wao.wayuwa.cn）`

function stripOuterQuotes(value) {
  let current = value.trim()
  let changed = true
  while (changed && current.length >= 2) {
    changed = false
    for (const [open, close] of QUOTE_PAIRS) {
      if (current.startsWith(open) && current.endsWith(close)) {
        current = current.slice(open.length, -close.length).trim()
        changed = true
        break
      }
    }
  }
  return current
}

export function normalizeConnectorToken(input) {
  let cleaned = String(input ?? '').replace(ANSI_ESCAPE_RE, '').trim()
  cleaned = stripOuterQuotes(cleaned)
  if (/^authorization\s*:\s*/i.test(cleaned)) {
    cleaned = stripOuterQuotes(cleaned.replace(/^authorization\s*:\s*/i, ''))
  }
  if (/^bearer\s+/i.test(cleaned)) {
    cleaned = stripOuterQuotes(cleaned.replace(/^bearer\s+/i, ''))
  }
  if (!cleaned) {
    throw new Error('未输入连接器令牌，请粘贴在 WAO 设置中签发的完整一次性 wao_orca_... 令牌')
  }
  if (cleaned.startsWith('wao_workspace_')) {
    throw new Error('检测到工作区令牌（wao_workspace_），请改用 Orca 连接器设置中签发的完整一次性 wao_orca_... 令牌')
  }
  if (!cleaned.startsWith(CONNECTOR_TOKEN_PREFIX)) {
    throw new Error('连接器令牌格式无效：必须以 wao_orca_ 开头，请粘贴签发时展示的完整一次性 wao_orca_... 令牌，而不是令牌名称或短前缀')
  }
  if (cleaned.endsWith('…') || cleaned.endsWith('...') || cleaned.length < CONNECTOR_TOKEN_MIN_LENGTH) {
    throw new Error(`连接器令牌长度不足（至少 ${CONNECTOR_TOKEN_MIN_LENGTH} 位），请粘贴签发时展示的完整一次性 wao_orca_... 令牌，而不是令牌列表中的短前缀`)
  }
  if (cleaned.length > CONNECTOR_TOKEN_MAX_LENGTH || !CONNECTOR_TOKEN_EXACT_RE.test(cleaned)) {
    throw new Error('连接器令牌格式无效，请只粘贴单个完整的一次性 wao_orca_... 令牌（不能包含空格、换行或多余内容）')
  }
  return cleaned
}

export function resolveConnectorEndpoint(rawUrl) {
  const input = String(rawUrl || DEFAULT_CONNECTOR_URL).trim()
  let parsed
  try {
    parsed = new URL(input)
  } catch {
    throw new Error('WAO 连接器地址格式无效')
  }
  if (parsed.username || parsed.password) {
    throw new Error('WAO 连接器地址不得包含账号或密钥')
  }
  const localHttp = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !localHttp) {
    throw new Error('远程 WAO 连接器地址必须使用 HTTPS')
  }
  const pathname = parsed.pathname.replace(/\/+$/, '')
  if (pathname && pathname !== '' && pathname !== MCP_SUFFIX && pathname !== '/api/mcp/workspace') {
    throw new Error('WAO 连接器地址不支持自定义路径前缀，请使用站点根地址或 /api/mcp/orca-connector')
  }
  const origin = parsed.origin
  return { origin, mcpUrl: origin + MCP_SUFFIX }
}

export function defaultConfigPath(home = homedir()) {
  return join(home, '.config', 'wao', 'orca-connector.json')
}

export function defaultCacheRoot(home = homedir()) {
  return join(home, 'Library', 'Caches', 'WAO', 'orca-connector-files')
}

async function readConfigFile(configPath) {
  try {
    const raw = await readFile(configPath, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

async function writeConfigFile(configPath, payload) {
  const dir = dirname(configPath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try { await chmod(dir, 0o700) } catch { /* ignore */ }
  await writeFile(configPath, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  try { await chmod(configPath, 0o600) } catch { /* ignore */ }
}

export async function storeConnectorCredentials({
  token,
  url,
  platform = process.platform,
  configPath = defaultConfigPath(),
  keychainWriter = writeMacCredential,
  keychainReader,
}) {
  const cleanToken = normalizeConnectorToken(token)
  const { origin } = resolveConnectorEndpoint(url)
  const config = { url: origin }
  if (platform === 'darwin') {
    let wroteKeychain = false
    try {
      await keychainWriter(CONNECTOR_KEYCHAIN_SERVICE, CONNECTOR_KEYCHAIN_ACCOUNT, cleanToken, { replace: true })
      wroteKeychain = true
    } catch {
      // 钥匙串不可用时降级到严格 0600 权限文件。
    }
    if (wroteKeychain) {
      const reader = keychainReader ?? (keychainWriter === writeMacCredential ? readMacCredential : null)
      if (reader) {
        const verified = await reader(CONNECTOR_KEYCHAIN_SERVICE, CONNECTOR_KEYCHAIN_ACCOUNT)
        if (verified !== cleanToken) {
          throw new Error('写入 macOS 钥匙串后回读校验不一致，请检查钥匙串权限后重试')
        }
      }
      await writeConfigFile(configPath, config)
      return { storage: 'keychain', url: origin }
    }
  }
  await writeConfigFile(configPath, { ...config, token: cleanToken })
  return { storage: 'file-0600', url: origin }
}

export async function loadConnectorCredentials({
  env = process.env,
  platform = process.platform,
  explicitUrl,
  configPath = defaultConfigPath(),
  keychainReader = readMacCredential,
} = {}) {
  const saved = await readConfigFile(configPath)
  const resolved = resolveConnectorEndpoint(explicitUrl || env.WAO_ORCA_URL || saved.url || DEFAULT_CONNECTOR_URL)
  let token = env.WAO_ORCA_TOKEN?.trim() || null
  if (!token && platform === 'darwin') {
    try {
      token = await keychainReader(CONNECTOR_KEYCHAIN_SERVICE, CONNECTOR_KEYCHAIN_ACCOUNT)
    } catch {
      token = null
    }
  }
  if (!token && typeof saved.token === 'string' && saved.token.trim()) {
    token = saved.token.trim()
  }
  return { ...resolved, token }
}

export async function removeConnectorCredentials({
  platform = process.platform,
  configPath = defaultConfigPath(),
} = {}) {
  if (platform === 'darwin') {
    try {
      await exec('/usr/bin/security', [
        'delete-generic-password', '-a', CONNECTOR_KEYCHAIN_ACCOUNT, '-s', CONNECTOR_KEYCHAIN_SERVICE,
      ])
    } catch (error) {
      if (error.code !== 44) throw new Error('无法删除 macOS 钥匙串中的连接器令牌')
    }
  }
  await rm(configPath, { force: true })
}

export async function readConnectorTokenInput({ stdin, stdout, fromStdin = false }) {
  if (fromStdin) {
    const decoder = new StringDecoder('utf8')
    let value = ''
    for await (const chunk of stdin) {
      value += typeof chunk === 'string' ? chunk : decoder.write(chunk)
      if (value.length > MAX_TOKEN_INPUT_CHARS) {
        throw new Error('输入内容过长，请只粘贴单个完整的一次性 wao_orca_... 令牌')
      }
    }
    value += decoder.end()
    return value.trim()
  }
  if (!stdin.isTTY) {
    throw new Error('非交互终端请使用 --token-stdin 或设置 WAO_ORCA_TOKEN 环境变量')
  }
  stdout.write('粘贴以 wao_orca_ 开头的连接器令牌（输入时不显示）：')
  const decoder = new StringDecoder('utf8')
  const chars = []
  let pendingEsc = ''
  let inBracketedPaste = false
  let sawPasteNewline = false
  const previousRaw = stdin.isRaw
  if (typeof stdin.setRawMode === 'function') stdin.setRawMode(true)
  stdin.resume()
  return await new Promise((resolvePromise, reject) => {
    let settled = false
    const cleanup = () => {
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      stdin.off('error', onError)
      if (typeof stdin.setRawMode === 'function') {
        try { stdin.setRawMode(Boolean(previousRaw)) } catch { /* ignore */ }
      }
      if (typeof stdin.pause === 'function') stdin.pause()
    }
    const finish = (value) => {
      if (settled) return
      settled = true
      cleanup()
      stdout.write('\n')
      resolvePromise(value)
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      cleanup()
      stdout.write('\n')
      reject(err)
    }
    const onError = (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }
    const onEnd = () => {
      const tail = decoder.end()
      if (tail) chars.push(...tail)
      finish(chars.join('').trim())
    }
    const onData = (buf) => {
      const text = typeof buf === 'string' ? buf : decoder.write(buf)
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (pendingEsc) {
          pendingEsc += ch
          if (pendingEsc.length === 2) {
            if (ch !== '[' && ch !== 'O') pendingEsc = ''
            continue
          }
          if (pendingEsc.startsWith('\u001b[')) {
            const code = ch.charCodeAt(0)
            if (code >= 0x40 && code <= 0x7e) {
              if (pendingEsc === '\u001b[200~') {
                inBracketedPaste = true
                sawPasteNewline = false
              } else if (pendingEsc === '\u001b[201~') {
                inBracketedPaste = false
                if (sawPasteNewline && chars.join('').trim().length > 0) {
                  finish(chars.join('').trim())
                  return
                }
              }
              pendingEsc = ''
            } else if (pendingEsc.length > 32) {
              pendingEsc = ''
            }
            continue
          }
          if (pendingEsc.startsWith('\u001bO') && pendingEsc.length >= 3) {
            pendingEsc = ''
          }
          continue
        }
        if (ch === '\u001b') {
          pendingEsc = '\u001b'
          continue
        }
        if (ch === '\u0003') {
          fail(new Error('已取消输入'))
          return
        }
        if (ch === '\u0004') {
          if (!inBracketedPaste) {
            finish(chars.join('').trim())
            return
          }
          continue
        }
        if (ch === '\r' || ch === '\n') {
          if (inBracketedPaste) {
            if (chars.join('').trim().length > 0) sawPasteNewline = true
            continue
          }
          // 忽略同一粘贴块里的前导换行，避免误截断为空串
          if (chars.join('').trim().length === 0 && /[^\r\n\s]/.test(text.slice(i + 1))) {
            continue
          }
          finish(chars.join('').trim())
          return
        }
        if (ch === '\u007f' || ch === '\u0008') {
          if (!inBracketedPaste) chars.pop()
          continue
        }
        if (ch < ' ' && ch !== '\t') continue
        if (chars.length >= MAX_TOKEN_INPUT_CHARS) {
          fail(new Error('输入内容过长，请只粘贴单个完整的一次性 wao_orca_... 令牌'))
          return
        }
        chars.push(ch)
      }
    }
    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.on('error', onError)
  })
}

export async function connectorRpc({ mcpUrl, token, method, params = {}, id = 1, fetchImpl = fetch }) {
  if (!token) throw new Error('尚未登录 Orca 连接器，请先运行 wao connector login')
  const response = await fetchImpl(mcpUrl, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: 'Bearer ' + token,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })
  if (response.status === 401) {
    throw new Error('Orca 连接器令牌无效或已吊销（HTTP 401）')
  }
  if (!response.ok) {
    throw new Error(`WAO 连接器请求失败（HTTP ${response.status}）`)
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error('WAO 连接器返回了非 JSON 响应，请检查服务地址是否正确')
  }
  if (payload?.error) {
    throw new Error(payload.error.message || 'WAO 连接器返回错误')
  }
  return payload?.result
}

export function sanitizeAttachmentFilename(raw, fallback = 'attachment') {
  const base = String(raw || '')
    .split(/[/\\]/)
    .pop()
    ?.replace(/[\u0000-\u001f:*?"<>|]/g, '_')
    .replace(/^[ .]+|[ .]+$/g, '')
  if (!base || base === '.' || base === '..') return fallback
  if (base.length <= 120) return base
  const dot = base.lastIndexOf('.')
  if (dot > 0 && base.length - dot <= 16) {
    return base.slice(0, Math.max(1, 120 - (base.length - dot))) + base.slice(dot)
  }
  return base.slice(0, 120)
}

async function cleanupOldCacheDirs(cacheRoot, nowMs = Date.now()) {
  try {
    const entries = await readdir(cacheRoot, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const full = join(cacheRoot, entry.name)
      const info = await stat(full).catch(() => null)
      if (info && nowMs - info.mtimeMs > CACHE_RETENTION_MS) {
        await rm(full, { recursive: true, force: true }).catch(() => {})
      }
    }
  } catch {
    /* best-effort cache cleanup */
  }
}

export async function downloadConnectorAttachment({
  origin,
  downloadPath,
  token,
  topicId,
  seq,
  idx = 0,
  fileName,
  cacheRoot = defaultCacheRoot(),
  fetchImpl = fetch,
}) {
  if (!SAFE_TOPIC_ID_RE.test(String(topicId || ''))) {
    throw new Error('话题标识无效')
  }
  if (!DOWNLOAD_PATH_RE.test(String(downloadPath || ''))) {
    throw new Error('附件下载地址无效')
  }
  const url = origin + downloadPath
  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: '*/*',
    },
  })
  if (response.status === 401) throw new Error('连接器令牌无效或已吊销')
  if (response.status === 404) throw new Error('附件不存在、已撤回或无权访问')
  if (!response.ok) throw new Error(`下载话题附件失败（HTTP ${response.status}）`)
  const arrayBuffer = await response.arrayBuffer()
  const bytes = Buffer.from(arrayBuffer)
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new Error('附件为空或超过 20 MB 上限')
  }

  await mkdir(cacheRoot, { recursive: true, mode: 0o700 })
  try { await chmod(cacheRoot, 0o700) } catch { /* ignore */ }
  await cleanupOldCacheDirs(cacheRoot)

  const topicDir = join(cacheRoot, topicId)
  await mkdir(topicDir, { recursive: true, mode: 0o700 })
  try { await chmod(topicDir, 0o700) } catch { /* ignore */ }

  const safeName = sanitizeAttachmentFilename(fileName, `attachment-${seq}-${idx}`)
  const targetPath = join(topicDir, `${seq}-${idx}-${safeName}`)
  await writeFile(targetPath, bytes, { mode: 0o600 })
  try { await chmod(targetPath, 0o600) } catch { /* ignore */ }
  return { localPath: targetPath, byteSize: bytes.length }
}

export async function serveConnectorMcp({
  stdin,
  stdout,
  origin,
  mcpUrl,
  tokenProvider,
  botName,
  cacheRoot = defaultCacheRoot(),
  version = '1.0.0',
  fetchImpl = fetch,
}) {
  const lines = createInterface({ input: stdin, crlfDelay: Infinity, terminal: false })
  let initialized = false
  let ready = false
  const send = (body) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
  const fail = (id, code, message) => send({ id, error: { code, message } })

  for await (const line of lines) {
    if (!line.trim()) continue
    let request
    try { request = JSON.parse(line) } catch { fail(null, -32700, '无效的 JSON'); continue }
    const { id, method, params } = request ?? {}
    const isRequestId = typeof id === 'string' || Number.isSafeInteger(id)
    if (request?.jsonrpc !== '2.0' || typeof method !== 'string' || (id !== undefined && !isRequestId)) {
      fail(null, -32600, '无效的 JSON-RPC 请求')
      continue
    }
    if (id === undefined) {
      if (initialized && method === 'notifications/initialized') ready = true
      continue
    }
    if (method === 'ping') {
      send({ id, result: {} })
      continue
    }
    if (method === 'initialize') {
      initialized = true
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : ''
      const protocolVersion = ['2025-03-26', '2025-06-18', PROTOCOL_VERSION].includes(requested)
        ? requested : PROTOCOL_VERSION
      send({
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'wao-orca-connector', title: 'WAO Orca 话题连接器', version },
          instructions: '读取 WAO 话题历史请调用 wao_read_topic，查看图片请调用 wao_get_attachment 并用 read_file 读取返回的 localPath；完成后请调用 wao_reply_topic 回写话题并更新状态。',
        },
      })
      continue
    }
    if (!initialized && !ready) {
      fail(id, -32000, '连接器尚未初始化')
      continue
    }
    let token
    try {
      token = await tokenProvider()
    } catch (err) {
      fail(id, -32001, err.message || '无法读取连接器令牌')
      continue
    }
    if (!token) {
      fail(id, -32001, '尚未配置 WAO Orca 连接器令牌，请先运行 wao connector login')
      continue
    }

    if (method === 'tools/list') {
      try {
        const remote = await connectorRpc({ mcpUrl, token, method: 'tools/list', params: {}, id, fetchImpl })
        send({ id, result: remote })
      } catch (err) {
        fail(id, -32603, err.message || '获取工具列表失败')
      }
      continue
    }

    if (method !== 'tools/call') {
      fail(id, -32601, '不支持的方法：' + method)
      continue
    }
    const toolName = params?.name
    if (typeof toolName !== 'string' || !toolName) {
      fail(id, -32602, '缺少工具名称')
      continue
    }
    const toolArgs = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? { ...params.arguments }
      : {}
    if (botName && ['wao_reply_topic', 'wao_set_topic_status'].includes(toolName) && !toolArgs.bot_name) {
      toolArgs.bot_name = botName
    }

    try {
      const remote = await connectorRpc({
        mcpUrl,
        token,
        method: 'tools/call',
        params: { name: toolName, arguments: toolArgs },
        id,
        fetchImpl,
      })
      if (toolName === 'wao_get_attachment' && remote && !remote.isError) {
        const data = remote.structuredContent?.data ?? safeParseJson(remote.content?.[0]?.text)
        if (data?.downloadPath) {
          const downloaded = await downloadConnectorAttachment({
            origin,
            downloadPath: data.downloadPath,
            token,
            topicId: data.topicId,
            seq: data.seq,
            idx: data.idx ?? 0,
            fileName: data.fileName,
            cacheRoot,
            fetchImpl,
          })
          const enriched = { ...data, localPath: downloaded.localPath, downloadedBytes: downloaded.byteSize }
          send({
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(enriched) }],
              structuredContent: { data: enriched },
              isError: false,
            },
          })
          continue
        }
      }
      send({ id, result: remote })
    } catch (err) {
      send({
        id,
        result: {
          content: [{ type: 'text', text: err.message || '调用 WAO 连接器失败' }],
          isError: true,
        },
      })
    }
  }
}

function safeParseJson(raw) {
  if (typeof raw !== 'string') return null
  try { return JSON.parse(raw) } catch { return null }
}

function parseConnectorFlags(words) {
  const flags = new Map()
  const positional = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word === '--token-stdin' || word === '--help' || word === '-h') {
      flags.set(word, true)
      continue
    }
    if (word === '--url' || word === '--bot-name' || word === '--output') {
      const value = words[++i]
      if (!value || value.startsWith('--')) throw new Error(word + ' 缺少值')
      flags.set(word, value)
      continue
    }
    if (word.startsWith('--')) throw new Error('不支持的选项：' + word)
    positional.push(word)
  }
  return { flags, positional }
}

export async function runConnector(words, {
  stdin,
  stdout,
  output = 'table',
  explicitUrl,
  env = process.env,
  platform = process.platform,
  configPath = defaultConfigPath(),
  cacheRoot = defaultCacheRoot(),
  version = '1.0.0',
  fetchImpl = fetch,
  keychainReader = readMacCredential,
  keychainWriter = writeMacCredential,
} = {}) {
  const action = words[0]
  const rest = words.slice(1)
  if (!action || action === 'help' || action === '--help' || action === '-h') {
    stdout.write(CONNECTOR_HELP + '\n')
    return
  }
  const { flags, positional } = parseConnectorFlags(rest)
  if (flags.has('--help') || flags.has('-h')) {
    stdout.write(CONNECTOR_HELP + '\n')
    return
  }
  if (positional.length > 0) {
    throw new Error('wao connector ' + action + ' 不接受多余参数')
  }
  const effectiveUrl = flags.get('--url') || explicitUrl
  const effectiveOutput = flags.get('--output') || output

  if (action === 'login') {
    const resolved = resolveConnectorEndpoint(effectiveUrl || env.WAO_ORCA_URL || DEFAULT_CONNECTOR_URL)
    const raw = await readConnectorTokenInput({ stdin, stdout, fromStdin: flags.has('--token-stdin') })
    const token = normalizeConnectorToken(raw)
    let listed
    try {
      listed = await connectorRpc({ mcpUrl: resolved.mcpUrl, token, method: 'tools/list', params: {}, fetchImpl })
    } catch (err) {
      throw new Error(`连接器校验失败，未写入本机凭据：${err.message}`)
    }
    if (!Array.isArray(listed?.tools)) {
      throw new Error('连接器校验失败，未写入本机凭据：服务端未返回有效的工具目录')
    }
    const stored = await storeConnectorCredentials({
      token,
      url: resolved.origin,
      platform,
      configPath,
      keychainWriter,
      keychainReader: keychainReader !== readMacCredential || keychainWriter === writeMacCredential ? keychainReader : undefined,
    })
    const toolCount = listed.tools.length
    if (effectiveOutput === 'json') {
      stdout.write(JSON.stringify({ ok: true, url: resolved.origin, mcpUrl: resolved.mcpUrl, storage: stored.storage, toolCount }) + '\n')
    } else {
      stdout.write(`WAO Orca 连接器已验证（${toolCount} 项工具），凭据已安全存入 ${stored.storage}。\n`)
    }
    return
  }

  if (action === 'logout') {
    await removeConnectorCredentials({ platform, configPath })
    stdout.write('已清除本机 WAO Orca 连接器凭据。\n')
    return
  }

  if (action === 'status') {
    const creds = await loadConnectorCredentials({ env, platform, explicitUrl: effectiveUrl, configPath, keychainReader })
    if (!creds.token) throw new Error('尚未配置连接器令牌，请先运行 wao connector login')
    try {
      normalizeConnectorToken(creds.token)
    } catch {
      throw new Error('本机保存的连接器令牌格式无效（可能被截断或误存），请重新运行 wao connector login 粘贴完整的 wao_orca_... 令牌')
    }
    const listed = await connectorRpc({ mcpUrl: creds.mcpUrl, token: creds.token, method: 'tools/list', params: {}, fetchImpl })
    const toolNames = Array.isArray(listed?.tools) ? listed.tools.map(t => t.name) : []
    const summary = {
      status: 'connected',
      endpoint: creds.mcpUrl,
      toolCount: toolNames.length,
      tools: toolNames,
    }
    if (effectiveOutput === 'json') {
      stdout.write(JSON.stringify(summary, null, 2) + '\n')
    } else {
      stdout.write(`连接正常：${creds.mcpUrl}（${toolNames.length} 项工具：${toolNames.join(', ')}）\n`)
    }
    return
  }

  if (action === 'mcp') {
    const creds = await loadConnectorCredentials({ env, platform, explicitUrl: effectiveUrl, configPath, keychainReader })
    await serveConnectorMcp({
      stdin,
      stdout,
      origin: creds.origin,
      mcpUrl: creds.mcpUrl,
      tokenProvider: async () => {
        const latest = await loadConnectorCredentials({ env, platform, explicitUrl: effectiveUrl, configPath, keychainReader })
        return latest.token
      },
      botName: flags.get('--bot-name') || env.WAO_ORCA_BOT_NAME || undefined,
      cacheRoot,
      version,
      fetchImpl,
    })
    return
  }

  throw new Error(`未知 connector 子命令：${action}。运行 wao connector help 查看用法`)
}
