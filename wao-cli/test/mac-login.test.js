import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { loginMac, MAC_ENDPOINT, requestMacLogin } from '../src/mac-login.js'
import { run } from '../src/cli.js'

const actions = ['get_workspace_info', 'list_projects', 'list_tasks', 'get_task', 'create_task',
  'list_notes', 'get_document', 'create_note']
function fixture() {
  let count = 0
  return {
    platform: 'darwin', url: MAC_ENDPOINT,
    tokenProvider: async () => count ? 'fixture' : null,
    request: async () => { count++ },
    get count() { return count },
    clientFactory({url, token}) {
      assert.equal(url, MAC_ENDPOINT)
      assert.equal(token, 'fixture')
      return { listTools: async () => actions.map(name => ({name})), call: async (name) => {
        assert.equal(name, 'get_workspace_info')
        return { member: { id: 'sample' } }
      } }
    }
  }
}

test('Mac 签发后验证身份和完整目录，已有令牌不会再次签发', async () => {
  const options = fixture()
  assert.deepEqual(await loginMac(options), {member: {id:'sample'}, toolCount:8,endpoint:MAC_ENDPOINT})
  await assert.rejects(loginMac(options), /已有连接/)
  assert.equal(options.count, 1)
})

test('自定义地址、非 Mac、混用登录参数均在签发之前拒绝', async () => {
  const opts = fixture()
  await assert.rejects(loginMac({...opts, platform:'linux'}), /macOS/)
  await assert.rejects(run(['auth','login','--mac','--url','https://example.test/api/mcp/workspace'],opts), /官方/)
  await assert.rejects(run(['auth','login','--mac','--token-stdin'],opts), /用法/)
  assert.equal(opts.count, 0)
})

test('权限漂移或身份缺失不会宣告验证成功', async () => {
  for (const list of [actions.slice(1), [...actions,'extra'],actions]) {
    await assert.rejects(loginMac({...fixture(),clientFactory:()=>({
      listTools:async()=>list.map(name=>({name})), call:async()=>({})
    })}), /身份|范围/)
  }
})

test('本机通道只传固定请求和状态，取消与未知回复都不回显原文', {skip:process.platform==='win32'}, async () => {
  const dir = await mkdtemp('/tmp/wao-grant-')
  const replies = ['cancelled','private-data','ok']
  const server = createServer(peer => peer.once('data', data => {
    assert.equal(String(data),'wao-cli-v1\n')
    peer.end(replies.shift())
  }))
  try {
    server.listen(join(dir,'mac.sock'))
    await once(server,'listening')
    await assert.rejects(requestMacLogin(false,dir), /已取消/)
    await assert.rejects(requestMacLogin(false,dir), e => /待核对/.test(e.message) && !e.message.includes('private-data'))
    await requestMacLogin(false,dir)
    await assert.rejects(requestMacLogin(true,dir), /开发版/)
  } finally {
    server.close()
    await rm(dir,{recursive:true,force:true})
  }
})

function pageFixture() {
  const calls = []
  let token
  const info = { member: { id: 'member' }, capabilities: ['publish_html', 'get_workspace_info'],
    permissions: { hostedHtml: true, write: false } }
  return {
    calls, info, platform: 'darwin', env: {},
    stdout: { write: text => calls.push(JSON.parse(text)) },
    requestMac: async (dev, dir, pages) => {
      assert.equal(pages, true)
      calls.push(dev ? 'dev' : 'mac')
      token = 'fixture-pages'
    },
    pagesTokenProvider: async () => token,
    tokenProvider: async () => assert.fail('不得读取或覆盖小记凭据'),
    clientFactory: ({ token, url }) => {
      assert.equal(token, 'fixture-pages')
      assert.equal(url, MAC_ENDPOINT)
      return {
        listTools: async () => [{ name: 'get_workspace_info' }],
        call: async name => { assert.equal(name, 'get_workspace_info'); return info },
        checkHostedPagePermission: async id => calls.push('check:' + (id || '')),
        publishHostedPage: async ({ slug }) => { calls.push('post'); return { slug, url: '/api/pages/' + slug } },
        verifyHostedPage: async () => { calls.push('verify'); return { ok: true, status: 200 } },
      }
    },
  }
}

test('页面授权单独签发并回验，后续不弹窗，登出只删除专用项', async () => {
  const opts = pageFixture()
  const login = ['auth', 'login', '--mac', '--scope', 'pages', '--output', 'json']
  await run(login, opts)
  await run(['auth', 'status', '--scope', 'pages', '--url', MAC_ENDPOINT, '--output', 'json'], opts)
  await run(login, opts)
  await run(['pages', 'status', '--url', MAC_ENDPOINT, '--project-id', 'demo', '--output', 'json'], opts)
  assert.deepEqual(opts.calls.filter(c => typeof c === 'string'), ['mac', 'check:', 'check:', 'check:', 'check:demo'])
  assert.equal(opts.calls.at(-1).member.id, 'member')
  assert.equal(opts.calls.at(-1).source, 'mac-pages')
  assert.ok(!JSON.stringify(opts.calls).includes('fixture-pages'))
  await run(['auth', 'logout', '--scope', 'pages'], { ...opts, stdout: { write() {} },
    tokenRemover: async args => assert.deepEqual(args, { url: MAC_ENDPOINT, pages: true }) })
  await assert.rejects(run(['auth', 'logout', '--scope', 'unknown'], opts), /用法/)
})

test('显式 Mac 发布只签发一次，用户拒绝公开不上传，权限漂移时停止', async () => {
  const opts = pageFixture()
  const dir = await mkdtemp(join(tmpdir(), 'wao-publish-'))
  try {
    const file = join(dir, 'demo.html')
    await writeFile(file, '<h1>示例</h1>')
    const args = ['pages', 'publish', '--file', file, '--title', '示例', '--slug', 'demo', '--output', 'json']
    await assert.rejects(run([...args, '--mac-dev'], { ...opts,
      confirmHostedPage: async () => { throw new Error('取消发布') } }), /取消发布/)
    assert.deepEqual(opts.calls, ['dev', 'check:'])
    await run([...args, '--yes', '--url', MAC_ENDPOINT], opts)
    assert.deepEqual(opts.calls.slice(2, 5), ['check:', 'post', 'verify'])
    assert.equal(opts.calls.at(-1).url, 'https://wao.wayuwa.cn/api/pages/demo')
    opts.info.capabilities.push('create_note')
    await assert.rejects(run([...args, '--yes', '--mac'], opts), /范围异常/)
    assert.equal(opts.calls.filter(c => c === 'post').length, 1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('页面申请拒绝环境覆盖、平台或地址不匹配、混合授权和取消后重试', async () => {
  const opts = pageFixture()
  const login = ['auth', 'login', '--mac', '--scope', 'pages']
  await assert.rejects(run(login, { ...opts, env: { WAO_TOKEN: 'explicit' } }), /WAO_TOKEN/)
  await assert.rejects(run(login, { ...opts, platform: 'linux' }), /官方/)
  await assert.rejects(run([...login, '--url', 'https://example.test'], opts), /官方/)
  await assert.rejects(run([...login, '--token-stdin'], opts), /用法/)
  await assert.rejects(run(['pages', 'status', '--mac'], opts))
  assert.deepEqual(opts.calls, [])
  await assert.rejects(run(login, { ...opts, requestMac: async () => {
    opts.calls.push('cancel')
    throw new Error('已取消')
  } }), /已取消/)
  assert.deepEqual(opts.calls, ['cancel'])
})

test('Mac 页面请求只发送独立的固定指令', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp('/tmp/wao-pages-')
  const server = createServer(peer => peer.once('data', data => {
    assert.equal(String(data), 'wao-web-v1\n')
    peer.end('ok')
  }))
  try {
    server.listen(join(dir, 'dev.sock'))
    await once(server, 'listening')
    await requestMacLogin(true, dir, true)
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('普通页面检查尊重显式令牌和实例，专用凭据失效不回退或重新签发', async () => {
  const opts = pageFixture()
  const status = ['pages', 'status', '--output', 'json', '--url']
  for (const [url, env] of [[MAC_ENDPOINT, { WAO_TOKEN: 'explicit' }], ['https://example.test/api/mcp/workspace', {}]]) {
    await run([...status, url], { ...opts, env,
      pagesTokenProvider: async () => assert.fail('不应使用 Mac 页面凭据'),
      tokenProvider: async () => 'explicit',
      clientFactory: args => {
        assert.deepEqual(args, { url, token: 'explicit' })
        return { checkHostedPagePermission: async () => true }
      },
    })
    assert.equal(opts.calls.at(-1).source, 'workspace')
  }
  await assert.rejects(run(['auth', 'login', '--mac', '--scope', 'pages'], { ...opts,
    pagesTokenProvider: async () => 'revoked',
    clientFactory: () => ({ listTools: async () => { throw new Error('已吊销') } }),
  }), /已吊销/)
  assert.equal(opts.calls.length, 2)
})
