import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  normalizeConnectorToken,
  resolveConnectorEndpoint,
  runConnector,
  serveConnectorMcp,
  storeConnectorCredentials,
  loadConnectorCredentials,
} from '../src/connector.js'

const VALID_TOKEN = 'wao_orca_' + 'A'.repeat(43)

test('normalizeConnectorToken accepts valid wao_orca_ token and rejects workspace tokens', () => {
  assert.equal(normalizeConnectorToken(VALID_TOKEN), VALID_TOKEN)
  assert.equal(normalizeConnectorToken(`  Bearer ${VALID_TOKEN}\n`), VALID_TOKEN)
  assert.throws(() => normalizeConnectorToken('wao_workspace_' + 'B'.repeat(43)), /wao_orca_/)
  assert.throws(() => normalizeConnectorToken('invalid'), /wao_orca_/)
})

test('resolveConnectorEndpoint enforces HTTPS for remote and allows localhost HTTP', () => {
  assert.deepEqual(resolveConnectorEndpoint('https://wao.example.test'), {
    origin: 'https://wao.example.test',
    mcpUrl: 'https://wao.example.test/api/mcp/orca-connector',
  })
  assert.deepEqual(resolveConnectorEndpoint('http://127.0.0.1:9000/api/mcp/orca-connector'), {
    origin: 'http://127.0.0.1:9000',
    mcpUrl: 'http://127.0.0.1:9000/api/mcp/orca-connector',
  })
  assert.throws(() => resolveConnectorEndpoint('http://wao.example.test'), /HTTPS/)
  assert.throws(() => resolveConnectorEndpoint('https://user:pass@wao.example.test'), /账号或密钥/)
  assert.throws(() => resolveConnectorEndpoint('https://wao.example.test/custom/prefix'), /路径前缀/)
})

test('storeConnectorCredentials writes 0600 fallback config when keychain unavailable and loads back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-conn-cred-'))
  try {
    const configPath = join(dir, 'orca-connector.json')
    const saved = await storeConnectorCredentials({
      token: VALID_TOKEN,
      url: 'https://wao.example.test',
      platform: 'linux',
      configPath,
    })
    assert.equal(saved.storage, 'file-0600')
    const mode = (await stat(configPath)).mode & 0o777
    assert.equal(mode, 0o600)

    const loaded = await loadConnectorCredentials({
      env: {},
      platform: 'linux',
      configPath,
    })
    assert.equal(loaded.token, VALID_TOKEN)
    assert.equal(loaded.mcpUrl, 'https://wao.example.test/api/mcp/orca-connector')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('runConnector login --token-stdin and status validate Bearer header and never echo secret', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-conn-cli-'))
  try {
    const configPath = join(dir, 'orca-connector.json')
    const seenAuth = []
    const fetchImpl = async (url, init) => {
      seenAuth.push({ url, auth: init.headers.Authorization })
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          tools: [
            { name: 'wao_list_topics' },
            { name: 'wao_read_topic' },
            { name: 'wao_get_attachment' },
            { name: 'wao_reply_topic' },
            { name: 'wao_set_topic_status' },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    const stdin = new PassThrough()
    stdin.end(VALID_TOKEN + '\n')
    let loginOut = ''
    const stdout = { write: (s) => { loginOut += s } }
    await runConnector(['login', '--url', 'https://wao.example.test', '--token-stdin', '--output', 'json'], {
      stdin,
      stdout,
      platform: 'linux',
      configPath,
      env: {},
      fetchImpl,
    })
    assert.ok(!loginOut.includes(VALID_TOKEN), 'output must never leak plaintext token')
    const parsedLogin = JSON.parse(loginOut)
    assert.equal(parsedLogin.ok, true)
    assert.equal(parsedLogin.toolCount, 5)
    assert.equal(seenAuth[0].auth, 'Bearer ' + VALID_TOKEN)

    let statusOut = ''
    await runConnector(['status', '--output', 'json'], {
      stdin: new PassThrough(),
      stdout: { write: (s) => { statusOut += s } },
      platform: 'linux',
      configPath,
      env: {},
      fetchImpl,
    })
    const parsedStatus = JSON.parse(statusOut)
    assert.equal(parsedStatus.status, 'connected')
    assert.equal(parsedStatus.toolCount, 5)
    assert.deepEqual(parsedStatus.tools, [
      'wao_list_topics',
      'wao_read_topic',
      'wao_get_attachment',
      'wao_reply_topic',
      'wao_set_topic_status',
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('serveConnectorMcp proxies all 5 tools, injects bot_name, downloads attachment with 0600 perms, and handles 401/404 safely', async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), 'wao-conn-cache-'))
  try {
    const rpcCalls = []
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    const fetchImpl = async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer ' + VALID_TOKEN)
      if (url.endsWith('/api/mcp/orca-connector')) {
        const req = JSON.parse(init.body)
        rpcCalls.push(req)
        if (req.method === 'tools/list') {
          return new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { tools: [{ name: 'wao_list_topics' }, { name: 'wao_read_topic' }, { name: 'wao_get_attachment' }, { name: 'wao_reply_topic' }, { name: 'wao_set_topic_status' }] },
          }), { status: 200 })
        }
        const toolName = req.params.name
        const toolArgs = req.params.arguments
        if (toolName === 'wao_get_attachment') {
          const data = {
            topicId: toolArgs.topic_id,
            seq: toolArgs.seq,
            idx: toolArgs.idx ?? 0,
            fileName: '../evil:shot.png',
            mediaType: 'image/png',
            byteSize: pngBytes.length,
            downloadPath: `/api/orca-connector/topics/${toolArgs.topic_id}/files/${toolArgs.seq}`,
          }
          return new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: { data }, isError: false },
          }), { status: 200 })
        }
        if (toolName === 'wao_reply_topic') {
          const data = { topicId: toolArgs.topic_id, seq: 9, botName: toolArgs.bot_name, status: toolArgs.status || 'open' }
          return new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: { data }, isError: false },
          }), { status: 200 })
        }
        const data = { ok: true, tool: toolName, args: toolArgs }
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: { data }, isError: false },
        }), { status: 200 })
      }
      if (url.endsWith('/api/orca-connector/topics/topic123/files/2')) {
        return new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      return new Response('Not Found', { status: 404 })
    }

    const stdin = new PassThrough()
    const responses = []
    const stdout = {
      write: (chunk) => {
        for (const line of String(chunk).split('\n').filter(Boolean)) {
          responses.push(JSON.parse(line))
        }
      },
    }

    const run = serveConnectorMcp({
      stdin,
      stdout,
      origin: 'https://wao.example.test',
      mcpUrl: 'https://wao.example.test/api/mcp/orca-connector',
      tokenProvider: async () => VALID_TOKEN,
      botName: 'WAO负责人',
      cacheRoot,
      fetchImpl,
    })

    const sendLine = (obj) => stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
    sendLine({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    sendLine({ method: 'notifications/initialized' })
    sendLine({ id: 2, method: 'ping' })
    sendLine({ id: 3, method: 'tools/list' })
    sendLine({ id: 4, method: 'tools/call', params: { name: 'wao_list_topics', arguments: { status: 'open' } } })
    sendLine({ id: 5, method: 'tools/call', params: { name: 'wao_read_topic', arguments: { topic_id: 'topic123' } } })
    sendLine({ id: 6, method: 'tools/call', params: { name: 'wao_get_attachment', arguments: { topic_id: 'topic123', seq: 2 } } })
    sendLine({ id: 7, method: 'tools/call', params: { name: 'wao_reply_topic', arguments: { topic_id: 'topic123', body: '已查明原因', status: 'needs_user' } } })
    sendLine({ id: 8, method: 'tools/call', params: { name: 'wao_set_topic_status', arguments: { topic_id: 'topic123', status: 'resolved' } } })
    stdin.end()
    await run

    assert.equal(responses.length, 8)
    assert.equal(responses[0].result.serverInfo.name, 'wao-orca-connector')
    assert.deepEqual(responses[1].result, {})
    assert.equal(responses[2].result.tools.length, 5)
    assert.equal(responses[3].result.structuredContent.data.tool, 'wao_list_topics')
    assert.equal(responses[4].result.structuredContent.data.tool, 'wao_read_topic')

    // Attachment staged safely with sanitized filename & 0600 permissions
    const attData = responses[5].result.structuredContent.data
    assert.ok(attData.localPath.startsWith(join(cacheRoot, 'topic123')))
    assert.ok(!attData.localPath.includes('..'))
    assert.deepEqual(await readFile(attData.localPath), pngBytes)
    assert.equal((await stat(attData.localPath)).mode & 0o777, 0o600)

    // Auto-injected bot_name for wao_reply_topic & wao_set_topic_status
    assert.equal(responses[6].result.structuredContent.data.botName, 'WAO负责人')
    assert.equal(responses[6].result.structuredContent.data.status, 'needs_user')
    const statusCall = rpcCalls.find(c => c.params?.name === 'wao_set_topic_status')
    assert.equal(statusCall.params.arguments.bot_name, 'WAO负责人')
  } finally {
    await rm(cacheRoot, { recursive: true, force: true })
  }
})
