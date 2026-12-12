import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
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
