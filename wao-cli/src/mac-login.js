import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const MAC_ENDPOINT = 'https://wao.wayuwa.cn/api/mcp/workspace'
export const MAC_ACCOUNT = 'workspace-mac-v1'
const actions = ['get_workspace_info', 'list_projects', 'list_tasks', 'get_task', 'create_task',
  'list_notes', 'get_document', 'create_note']
const errors = {
  locked: '请在 WAO Mac 联网登录并解锁工作区。',
  cancelled: '已取消 Mac 身份验证，没有签发连接。',
  changed: '登录会话已变化，请重新确认当前账号。',
  exists: '本机已有连接，请用 wao auth status 核对，未覆盖原凭据。',
  failed: '签发结果待核对，请先检查能力中心的「Mac · 小记与待办」，不要重复签发。',
  revoked: '新连接未能安全保存，已吊销本次签发。',
  busy: '另一个授权请求正在处理，请稍后查看 wao auth status。',
}

// The socket carries only a fixed request and a status code. No tokens, URLs or scopes.
export function requestMacLogin(dev, directory = join(homedir(), 'Library/Application Support/WAO-CLI')) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(directory, dev ? 'dev.sock' : 'mac.sock'))
    let reply = ''
    const fail = (message) => { socket.destroy(); reject(new Error(message)) }
    socket.setTimeout(110000, () => fail(errors.failed))
    socket.once('error', (error) => fail(['ENOENT', 'ECONNREFUSED'].includes(error.code)
      ? `请启动并登录支持自动签发的${dev ? 'WAO 开发版' : 'WAO Mac'}，如已运行请检查升级。` : errors.failed))
    socket.once('connect', () => socket.write('wao-cli-v1\n'))
    socket.on('data', (chunk) => {
      reply += chunk.toString('utf8')
      if (reply.length > 24) fail(errors.failed)
    })
    socket.once('end', () => {
      const result = reply.trim()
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
