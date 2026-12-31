import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const MAC_ENDPOINT = 'https://wao.wayuwa.cn/api/mcp/workspace'
export const MAC_PAGES_ACCOUNT = 'workspace-mac-pages-v1'
export const MAC_DRAWINGS_ACCOUNT = 'workspace-mac-drawings-v1'
export const MAC_ACCOUNT = 'workspace-mac-v1'
const actions = ['get_workspace_info', 'list_projects', 'list_tasks', 'get_task', 'create_task',
  'list_notes', 'get_document', 'create_note']
export const DRAWINGS_ACTIONS = ['get_workspace_info', 'list_drawings', 'get_drawing',
  'create_drawing', 'update_drawing', 'share_drawing']
const errors = {
  locked: '请在 WAO Mac 联网登录并解锁工作区。',
  cancelled: '已取消 Mac 身份验证，没有签发连接。',
  changed: '登录会话已变化，请重新确认当前账号。',
  exists: '本机已有连接，请用 wao auth status 核对，未覆盖原凭据。',
  failed: '签发结果待核对，请先检查能力中心的「我的连接」，不要重复签发。',
  revoked: '新连接未能安全保存，已吊销本次签发。',
  busy: '另一个授权请求正在处理，请稍后查看 wao auth status。',
}

// The socket carries only a fixed request and a status code. No tokens, URLs or scopes.
export function requestMacLogin(dev, directory = join(homedir(), 'Library/Application Support/WAO-CLI'), scope = false) {
  const mode = scope === true ? 'pages' : scope === false ? 'workspace' : scope
  const wire = mode === 'pages' ? 'wao-web-v1\n' : mode === 'drawings' ? 'wao-drw-v1\n' : 'wao-cli-v1\n'
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(directory, dev ? 'dev.sock' : 'mac.sock'))
    let reply = ''
    const fail = (message) => { socket.destroy(); reject(new Error(message)) }
    socket.setTimeout(110000, () => fail(errors.failed))
    socket.once('error', (error) => fail(['ENOENT', 'ECONNREFUSED'].includes(error.code)
      ? `请启动并登录支持自动签发的${dev ? 'WAO 开发版' : 'WAO Mac'}，如已运行请检查升级。` : errors.failed))
    socket.once('connect', () => socket.write(wire))
    socket.on('data', (chunk) => {
      reply += chunk.toString('utf8')
      if (reply.length > 24) fail(errors.failed)
    })
    socket.once('end', () => {
      const result = reply.trim()
      if (!result && mode === 'pages') return fail('WAO Mac 未响应页面授权，请检查 App 版本，先核对「我的连接」再重试。')
      if (!result && mode === 'drawings') return fail('WAO Mac 未响应画板授权，请检查 App 版本，先核对「我的连接」再重试。')
      if (result === 'ok') resolve()
      else fail(Object.hasOwn(errors, result) ? errors[result] : errors.failed)
    })
  })
}

export async function loginMac({ url, dev, tokenProvider, clientFactory, request = requestMacLogin,
  platform = process.platform }) {
  if (platform !== 'darwin' || url !== MAC_ENDPOINT) throw new Error('Mac 自动签发仅用于本机 macOS 和 WAO 官方线上工作区。')
  if (await tokenProvider()) throw new Error(errors.exists)
  await request(dev)
  const token = await tokenProvider()
  if (!token) throw new Error(errors.failed)
  const client = clientFactory({ url, token })
  const tools = await client.listTools()
  if (tools.length !== actions.length || !actions.every(name => tools.some(tool => tool.name === name))) {
    throw new Error('已连接，但操作范围与预期不一致，请检查能力中心。')
  }
  const identity = await client.call('get_workspace_info')
  if (!identity?.member?.id) throw new Error('已连接，尚未核实成员身份。')
  return { member: identity.member, toolCount: tools.length, endpoint: url }
}

// The HTTP-only publish operation never appears in tools/list. Verify both
// the identity snapshot and the real HTTP preflight before accepting a grant.
export async function pagesConnection({ url, mac, projectId, tokenProvider, pagesTokenProvider,
  clientFactory, platform = process.platform, env = process.env, request = requestMacLogin }) {
  const officialMac = platform === 'darwin' && url === MAC_ENDPOINT
  if (mac && !officialMac) throw new Error('Mac 自动签发仅用于本机 macOS 和 WAO 官方线上工作区。')
  if (mac && env.WAO_TOKEN?.trim()) throw new Error('已设置 WAO_TOKEN，请先移除该变量再申请 Mac 页面授权。')
  const useKeychain = officialMac && !env.WAO_TOKEN?.trim()
  let dedicated = useKeychain ? await pagesTokenProvider() : null
  if (!dedicated && mac) {
    await request(mac === '--mac-dev', undefined, true)
    dedicated = await pagesTokenProvider()
    if (!dedicated) throw new Error(errors.failed)
  }
  const token = dedicated || await tokenProvider()
  const hint = useKeychain ? ' 可用 wao auth login --mac --scope pages 单独授权。' : ''
  if (!token) throw new Error('未找到页面发布凭据，请使用具备发布 HTML 页面权限的工作区令牌。' + hint)
  const client = clientFactory({ url, token })
  let member
  if (dedicated) {
    const tools = await client.listTools()
    if (tools.length !== 1 || tools[0].name !== 'get_workspace_info') throw new Error('Mac 页面连接工具范围异常。')
    const info = await client.call('get_workspace_info')
    if (!info?.member?.id || !Array.isArray(info.capabilities) || info.capabilities.length !== 2 ||
        !['get_workspace_info', 'publish_html'].every(name => info.capabilities.includes(name)) ||
        info.permissions?.hostedHtml !== true || info.permissions?.write !== false) {
      throw new Error('Mac 页面连接身份或权限范围异常，请检查「我的连接」。')
    }
    member = info.member
  }
  try { await client.checkHostedPagePermission(projectId) }
  catch (error) {
    if (!dedicated && !projectId && error.code === 'PUBLISH_DENIED') throw new Error(error.message + hint)
    throw error
  }
  return { client, status: { endpoint: url, source: dedicated ? 'mac-pages' : 'workspace',
    member, projectId, publishHtml: true } }
}

export async function drawingsConnection({ url, mac, tokenProvider, drawingsTokenProvider,
  clientFactory, platform = process.platform, env = process.env, request = requestMacLogin }) {
  const officialMac = platform === 'darwin' && url === MAC_ENDPOINT
  if (mac && !officialMac) throw new Error('Mac 自动签发仅用于本机 macOS 和 WAO 官方线上工作区。')
  if (mac && env.WAO_TOKEN?.trim()) throw new Error('已设置 WAO_TOKEN，请先移除该变量再申请 Mac 画板授权。')
  const useKeychain = officialMac && !env.WAO_TOKEN?.trim()
  let dedicated = useKeychain && drawingsTokenProvider ? await drawingsTokenProvider() : null
  if (!dedicated && mac) {
    await request(mac === '--mac-dev', undefined, 'drawings')
    dedicated = await drawingsTokenProvider()
    if (!dedicated) throw new Error(errors.failed)
  }
  const token = dedicated || await tokenProvider()
  const hint = useKeychain ? ' 可用 wao auth login --mac --scope drawings 单独授权。' : ''
  if (!token) throw new Error('未找到画板凭据，请使用具备 WAO 画板权限的工作区令牌。' + hint)
  const client = clientFactory({ url, token })
  const tools = await client.listTools()
  const drawingTools = tools.map(tool => tool.name).filter(name => DRAWINGS_ACTIONS.includes(name) && name !== 'get_workspace_info')
  let member
  if (dedicated) {
    if (tools.length !== DRAWINGS_ACTIONS.length || !DRAWINGS_ACTIONS.every(name => tools.some(tool => tool.name === name))) {
      throw new Error('Mac 画板连接工具范围异常，请检查「我的连接」。')
    }
    const info = await client.call('get_workspace_info')
    if (!info?.member?.id || !Array.isArray(info.capabilities) || info.capabilities.length !== DRAWINGS_ACTIONS.length ||
        !DRAWINGS_ACTIONS.every(name => info.capabilities.includes(name))) {
      throw new Error('Mac 画板连接身份或权限范围异常，请检查「我的连接」。')
    }
    member = info.member
  } else if (!drawingTools.length) {
    throw new Error('当前工作区令牌未授权任何画板操作。' + hint)
  } else if (tools.some(tool => tool.name === 'get_workspace_info')) {
    const info = await client.call('get_workspace_info')
    member = info?.member
  }
  return { client, status: { endpoint: url, source: dedicated ? 'mac-drawings' : 'workspace',
    member, toolCount: tools.length, drawingsTools: drawingTools } }
}
