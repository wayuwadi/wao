import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCleanOrcaEnv,
  buildFinalPrompt,
  buildRelayPromptAndAttachments,
  buildTopicTurnPromptAndAttachments,
  cleanupOldHandoffDirs,
  deliverToOrca,
  discoverLocalOrca,
  filterLocalHostedBots,
  isRemoteBotEntry,
  loadOrCreateDeviceId,
  loadRelayCredentials,
  normalizeRelayPlatform,
  normalizeRelayToken,
  readLocalHostedBotIds,
  removeRelayCredentials,
  resolveOrcaExecutable,
  resolveRelayEndpoint,
  runRelay,
  storeRelayCredentials,
} from '../src/relay.js'

const VALID_RELAY_TOKEN = 'wao_orca_relay_' + 'R'.repeat(43)

test('normalizeRelayToken accepts only wao_orca_relay_ tokens and rejects workspace/connector tokens', () => {
  assert.equal(normalizeRelayToken(VALID_RELAY_TOKEN), VALID_RELAY_TOKEN)
  assert.equal(normalizeRelayToken(`Token: ${VALID_RELAY_TOKEN}\n`), VALID_RELAY_TOKEN)
  assert.throws(() => normalizeRelayToken('wao_workspace_' + 'A'.repeat(43)), /wao_orca_relay_/)
  assert.throws(() => normalizeRelayToken('wao_orca_' + 'B'.repeat(43)), /wao_orca_relay_/)
  assert.throws(() => normalizeRelayToken('invalid'), /wao_orca_relay_/)
})

test('resolveRelayEndpoint enforces HTTPS for remote and allows localhost HTTP', () => {
  assert.deepEqual(resolveRelayEndpoint('https://wao.example.test'), {
    origin: 'https://wao.example.test',
  })
  assert.deepEqual(resolveRelayEndpoint('http://127.0.0.1:9000/api/orca'), {
    origin: 'http://127.0.0.1:9000',
  })
  assert.throws(() => resolveRelayEndpoint('http://wao.example.test'), /HTTPS/)
  assert.throws(() => resolveRelayEndpoint('https://u:p@wao.example.test'), /账号或密钥/)
  assert.throws(() => resolveRelayEndpoint('https://wao.example.test/prefix/sub'), /路径前缀/)
})

test('normalizeRelayPlatform and buildCleanOrcaEnv strip all ORCA_* variables while keeping OS basics', () => {
  assert.equal(normalizeRelayPlatform('win32'), 'windows')
  assert.equal(normalizeRelayPlatform('darwin'), 'macos')
  assert.equal(normalizeRelayPlatform('linux'), 'linux')

  const cleaned = buildCleanOrcaEnv(
    {
      ORCA_CLI_COMMAND: 'C:\\fake\\orca.exe',
      ORCA_AGENT_SESSION_ID: 'sess-1',
      ORCA_TERMINAL_HANDLE: 'term-1',
      ORCA_ENVIRONMENT: 'Windows2',
      AWS_SECRET_ACCESS_KEY: 'drop-me',
      LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
      SystemRoot: 'C:\\Windows',
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      PATH: 'C:\\Windows\\System32',
    },
    'win32',
  )
  for (const forbidden of [
    'ORCA_CLI_COMMAND',
    'ORCA_AGENT_SESSION_ID',
    'ORCA_TERMINAL_HANDLE',
    'ORCA_ENVIRONMENT',
    'AWS_SECRET_ACCESS_KEY',
  ]) {
    assert.equal(Object.hasOwn(cleaned, forbidden), false, `must drop ${forbidden}`)
  }
  assert.equal(cleaned.LOCALAPPDATA, 'C:\\Users\\demo\\AppData\\Local')
  assert.equal(cleaned.SystemRoot, 'C:\\Windows')
  assert.equal(cleaned.HTTPS_PROXY, 'http://127.0.0.1:7897')
})

test('resolveOrcaExecutable prefers WAO_ORCA_CLI then platform install path then PATH', () => {
  const existing = new Set([
    'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
    'C:\\custom\\orca.exe',
    'C:\\bin\\orca.exe',
  ])
  const exists = (p) => existing.has(p)

  assert.equal(
    resolveOrcaExecutable({
      platform: 'win32',
      env: {
        WAO_ORCA_CLI: 'C:\\custom\\orca.exe',
        LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
        PATH: 'C:\\bin',
      },
      exists,
    }),
    'C:\\custom\\orca.exe',
  )

  assert.equal(
    resolveOrcaExecutable({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local', PATH: 'C:\\bin' },
      exists,
    }),
    'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
  )

  assert.equal(
    resolveOrcaExecutable({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\missing', PATH: 'C:\\bin' },
      exists,
    }),
    'C:\\bin\\orca.exe',
  )
})

test('filterLocalHostedBots and readLocalHostedBotIds keep only locally hosted bots and drop paired remote bots', async () => {
  const fakeHome = await mkdtemp(join(tmpdir(), 'wao-relay-home-'))
  try {
    const localBotDir = join(fakeHome, '.orca', 'bots', 'wao-local-1')
    await mkdir(localBotDir, { recursive: true })
    await writeFile(
      join(localBotDir, 'bot.json'),
      JSON.stringify({ id: '97160ca8-79d6-4c27-80e2-3631bf527429', name: 'WAO-研发负责人（24h）' }),
      'utf8',
    )

    const localInfo = await readLocalHostedBotIds(fakeHome)
    assert.equal(localInfo.botsDirExists, true)
    assert.deepEqual([...localInfo.ids], ['97160ca8-79d6-4c27-80e2-3631bf527429'])

    const rawBots = [
      {
        id: '97160ca8-79d6-4c27-80e2-3631bf527429',
        name: 'WAO-研发负责人（24h）',
        agent: 'antigravity',
        paused: false,
        specialty: '7×24 运行在 Home-Win32G https://secret.test /Users/a/code',
        chats: { home: true },
      },
      {
        // 来自配对远端机器的 Bot：即使没有额外远端字段，也不在本机 ~/.orca/bots 中
        id: 'mac-paired-bot-2222',
        name: 'Mac 端专员',
        agent: 'codex',
        paused: false,
        specialty: '运行在 MacBook Pro',
        chats: { home: true },
      },
      {
        // 显式带有配对服务器标记的远端 Bot
        id: '97160ca8-79d6-4c27-80e2-3631bf527429',
        name: '误标远端副本',
        on: 'Windows2',
        paused: false,
      },
    ]

    assert.equal(isRemoteBotEntry({ id: 'x', on: 'Windows2' }), true)
    assert.equal(isRemoteBotEntry({ id: 'x', onClient: 'MacBook' }), true)
    assert.equal(isRemoteBotEntry({ id: 'x', host: { kind: 'environment', name: 'Windows2' } }), true)
    assert.equal(isRemoteBotEntry({ id: 'x', host: { kind: 'local' } }), false)

    const { bots, filteredRemoteCount } = filterLocalHostedBots(rawBots, localInfo.ids)
    assert.equal(bots.length, 1)
    assert.equal(bots[0].id, '97160ca8-79d6-4c27-80e2-3631bf527429')
    assert.equal(bots[0].name, 'WAO-研发负责人（24h）')
    assert.equal(bots[0].hasHomeChat, true)
    assert.ok(!bots[0].specialty.includes('https://'))
    assert.ok(!bots[0].specialty.includes('/Users/'))
    assert.equal(filteredRemoteCount, 1) // mac-paired-bot-2222 filtered (3rd skipped as duplicate id)
  } finally {
    await rm(fakeHome, { recursive: true, force: true })
  }
})

test('prompt builders format handoff and topic_turn identically to desktop relay protocol', () => {
  const handoffClaimed = {
    dispatch: {
      id: '0123456789abcdef0123456789abcdef',
      botId: 'bot_win_1',
      botName: 'WAO-研发负责人（24h）',
      mode: 'new_chat',
      roomId: 'room1',
      includeQuotes: true,
      selectedAttachments: ['1:0', '2:0'],
      dispatchKind: 'handoff',
    },
    leaseToken: 'b'.repeat(32),
    instruction: '先排查原因，不要改配置',
    roomTitle: '娃哥',
    direct: true,
    messages: [
      {
        seq: 2,
        author: '娃哥',
        body: '中文引号测试 "hello" `code` $HOME',
        replySeq: 1,
        quote: '原需求',
        quoteAuthor: '娃弟',
        quoteFileName: 'ref.png',
        quoteMediaType: 'image/png',
        fileName: 'shot1.png',
        mediaType: 'image/png',
        createdAt: '2026-12-21T08:00:00',
      },
    ],
    quotedMessages: [
      { seq: 1, author: '娃弟', body: '原需求', fileName: 'ref.png', mediaType: 'image/png' },
    ],
    attachments: [{ seq: 2, idx: 1, fileName: 'clip.mp4', mediaType: 'video/mp4' }],
  }

  const h = buildRelayPromptAndAttachments(handoffClaimed)
  assert.equal(h.subject, '中文引号测试 "hello" `code` $HOME')
  assert.ok(h.body.includes('补充指令：先排查原因，不要改配置'))
  assert.ok(h.body.includes('### 引用上下文'))
  assert.equal(h.attachments.length, 2)
  assert.equal(h.attachments[0].path, '/api/orca/dispatches/0123456789abcdef0123456789abcdef/files/1')
  assert.equal(h.attachments[1].path, '/api/orca/dispatches/0123456789abcdef0123456789abcdef/files/2')

  const finalNewChat = buildFinalPrompt(
    h.body,
    [{ marker: '[图1]', fileName: 'shot1.png', localPath: 'C:\\WAO\\01-shot1.png' }],
    true,
  )
  assert.ok(finalNewChat.includes('C:\\WAO\\01-shot1.png'))
  assert.ok(finalNewChat.includes('单向转交'))

  const topicClaimed = {
    ...handoffClaimed,
    dispatch: { ...handoffClaimed.dispatch, dispatchKind: 'topic_turn', mode: 'new_chat' },
    topic: { topicId: 'topic_1', title: '排查 Windows 转发', parentRoomTitle: '娃哥' },
  }
  const t = buildTopicTurnPromptAndAttachments(topicClaimed)
  assert.equal(t.subject, '排查 Windows 转发')
  assert.ok(t.body.includes('【WAO 话题同步 · 双向模式】'))
  assert.ok(t.body.includes('wao_reply_topic'))
  assert.ok(!buildFinalPrompt(t.body, [], false).includes('单向转交'))
})

test('Windows DPAPI credential store isolates relay token from workspace token and round-trips cleanly', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows DPAPI integration check runs on win32')
    return
  }
  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-dpapi-'))
  try {
    const configPath = join(dir, 'orca-relay.json')
    const dpapiTokenPath = join(dir, 'orca-relay-token.dpapi')
    const saved = await storeRelayCredentials({
      token: VALID_RELAY_TOKEN,
      url: 'https://wao.example.test',
      platform: 'win32',
      configPath,
      dpapiTokenPath,
    })
    assert.equal(saved.storage, 'windows-dpapi')
    const cipherBytes = await readFile(dpapiTokenPath)
    assert.ok(!cipherBytes.toString('utf8').includes(VALID_RELAY_TOKEN), 'DPAPI file must not contain plaintext')

    const loaded = await loadRelayCredentials({
      env: {},
      platform: 'win32',
      configPath,
      dpapiTokenPath,
    })
    assert.equal(loaded.token, VALID_RELAY_TOKEN)
    assert.equal(loaded.source, 'windows-dpapi')
    assert.equal(loaded.origin, 'https://wao.example.test')

    await removeRelayCredentials({ platform: 'win32', configPath, dpapiTokenPath })
    const afterLogout = await loadRelayCredentials({
      env: {},
      platform: 'win32',
      configPath,
      dpapiTokenPath,
    })
    assert.equal(afterLogout.token, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('runRelay login, status, and start --once execute full heartbeat -> claim -> lease-bound attachment -> deliver -> complete', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-e2e-'))
  try {
    const fakeHome = join(dir, 'home')
    const localBotDir = join(fakeHome, '.orca', 'bots', 'wao-bot-1')
    await mkdir(localBotDir, { recursive: true })
    await writeFile(
      join(localBotDir, 'bot.json'),
      JSON.stringify({ id: 'bot_win_24h', name: 'WAO-研发负责人（24h）' }),
      'utf8',
    )

    const configPath = join(dir, 'orca-relay.json')
    const deviceIdPath = join(dir, 'orca-relay-device-id')
    const handoffsRoot = join(dir, 'handoffs')
    const fakeOrcaExe = join(dir, 'orca.exe')
    await writeFile(fakeOrcaExe, 'stub', 'utf8')

    // 预置一个过期缓存目录验证自动清理
    const staleDir = join(handoffsRoot, 'wao_stale_old')
    await mkdir(staleDir, { recursive: true })
    const oldDate = new Date(Date.now() - 10 * 24 * 3600 * 1000)
    await utimes(staleDir, oldDate, oldDate)

    const httpCalls = []
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const leaseToken = 'c'.repeat(32)
    const dispatchId = '0123456789abcdef0123456789abcdef'

    const fetchImpl = async (url, init = {}) => {
      httpCalls.push({ url, method: init.method || 'GET', headers: init.headers, body: init.body })
      assert.equal(init.headers.Authorization, 'Bearer ' + VALID_RELAY_TOKEN)
      if (url.endsWith('/api/orca/relay/verify')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { ok: true, tokenId: 'tok1', tokenName: 'Home-Win32G', scopes: ['relay:node'] },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/orca/nodes/heartbeat')) {
        const payload = JSON.parse(init.body)
        assert.equal(payload.platform, 'linux')
        assert.equal(payload.deviceLabel, 'Home-Win32G')
        assert.equal(payload.bots.length, 1)
        assert.equal(payload.bots[0].id, 'bot_win_24h')
        return new Response(
          JSON.stringify({ code: 0, data: { pendingDispatchCount: 1, serverNow: '2026-12-21T08:30:00' } }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/orca/dispatches/claim')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              dispatch: {
                id: dispatchId,
                botId: 'bot_win_24h',
                botName: 'WAO-研发负责人（24h）',
                mode: 'home',
                roomId: 'room_1',
                includeQuotes: false,
                selectedAttachments: ['5:0'],
                dispatchKind: 'handoff',
              },
              leaseToken,
              instruction: '检查 UTF-8 中文消息',
              roomTitle: '娃哥',
              direct: true,
              messages: [
                {
                  seq: 5,
                  author: '娃哥',
                  body: '请排查这个 Windows 截图',
                  fileName: '截图.png',
                  mediaType: 'image/png',
                  createdAt: '2026-12-21T08:29:00',
                },
              ],
              attachments: [],
              quotedMessages: [],
            },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith(`/api/orca/dispatches/${dispatchId}/files/5`)) {
        assert.equal(init.headers['X-Orca-Lease-Token'], leaseToken)
        return new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      if (url.endsWith(`/api/orca/dispatches/${dispatchId}/complete`)) {
        return new Response(
          JSON.stringify({ code: 0, data: { id: dispatchId, status: 'succeeded' } }),
          { status: 200 },
        )
      }
      return new Response('Not Found', { status: 404 })
    }

    const cliCalls = []
    const cliRunner = async (_exe, args) => {
      cliCalls.push(args)
      if (args[0] === 'status') {
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: { app: { running: true }, runtime: { reachable: true } },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      if (args[0] === 'bot' && args[1] === 'list') {
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              bots: [
                { id: 'bot_win_24h', name: 'WAO-研发负责人（24h）', agent: 'antigravity', paused: false, chats: { home: true } },
                { id: 'remote_mac_bot', name: 'Mac 远端 Bot', agent: 'codex', paused: false, chats: { home: true } },
              ],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      if (args[0] === 'bot' && args[1] === 'chats') {
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              chats: [{ id: '8624bb9a-d653-4aea-97ac-25eb6a6bcca3', home: true, closed: false }],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      if (args[0] === 'agent' && args[1] === 'send') {
        const textArg = args.find((a) => a.startsWith('--text='))
        assert.ok(textArg && textArg.includes('请排查这个 Windows 截图'))
        assert.ok(textArg.includes('截图.png'))
        return {
          success: true,
          stdout: JSON.stringify({ ok: true, result: { status: 'accepted' } }),
          stderr: '',
          timedOut: false,
        }
      }
      throw new Error('Unexpected CLI args: ' + JSON.stringify(args))
    }

    const sharedOpts = {
      platform: 'linux',
      home: fakeHome,
      env: { WAO_ORCA_CLI: fakeOrcaExe },
      configPath,
      deviceIdPath,
      handoffsRoot,
      fetchImpl,
      cliRunner,
    }

    // 1. login
    const stdin = new PassThrough()
    stdin.end(VALID_RELAY_TOKEN + '\n')
    let loginOut = ''
    await runRelay(['login', '--url', 'https://wao.example.test', '--token-stdin', '--output', 'json'], {
      ...sharedOpts,
      stdin,
      stdout: { write: (s) => { loginOut += s } },
    })
    assert.ok(!loginOut.includes(VALID_RELAY_TOKEN))
    assert.equal(JSON.parse(loginOut).ok, true)

    // 2. status --local-only (zero extra HTTP calls)
    const callsBeforeStatus = httpCalls.length
    let statusOut = ''
    await runRelay(['status', '--local-only', '--label', 'Home-Win32G', '--output', 'json'], {
      ...sharedOpts,
      stdout: { write: (s) => { statusOut += s } },
    })
    assert.equal(httpCalls.length, callsBeforeStatus)
    const parsedStatus = JSON.parse(statusOut)
    assert.equal(parsedStatus.loggedIn, true)
    assert.equal(parsedStatus.localBots.length, 1)
    assert.equal(parsedStatus.filteredRemoteBotsCount, 1)
    assert.equal(parsedStatus.deviceId, null) // read-only status does not mutate deviceId file

    // 3. start --once
    let startOut = ''
    await runRelay(['start', '--once', '--label', 'Home-Win32G', '--output', 'json'], {
      ...sharedOpts,
      stdout: { write: (s) => { startOut += s } },
    })
    const parsedStart = JSON.parse(startOut)
    assert.equal(parsedStart.execution.succeeded, true)
    assert.equal(parsedStart.execution.channel, 'agent_send')
    assert.equal(parsedStart.execution.chatId, '8624bb9a-d653-4aea-97ac-25eb6a6bcca3')

    // 验证过期旧目录已被自动清理
    await assert.rejects(() => stat(staleDir))

    // 验证 complete 报文正确上报 succeeded=true
    const completeCall = httpCalls.find((c) => c.url.endsWith('/complete'))
    assert.ok(completeCall)
    const completeBody = JSON.parse(completeCall.body)
    assert.equal(completeBody.succeeded, true)
    assert.equal(completeBody.leaseToken, leaseToken)
    assert.equal(completeBody.resultChatId, '8624bb9a-d653-4aea-97ac-25eb6a6bcca3')

    // deviceId 已持久化并保持稳定
    const id1 = await loadOrCreateDeviceId({ platform: 'linux', deviceIdPath })
    const id2 = await loadOrCreateDeviceId({ platform: 'linux', deviceIdPath })
    assert.equal(id1, id2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('deliverToOrca uses UTF-8 --body-file for long prompts or topic_turn with closed-chat fallback', async () => {
  const seen = []
  let readBodyContent = ''
  const cliRunner = async (_exe, args) => {
    seen.push(args)
    const bodyIdx = args.indexOf('--body-file')
    if (bodyIdx >= 0) {
      readBodyContent = await readFile(args[bodyIdx + 1], 'utf8')
    }
    if (args[0] === 'orchestration' && args.includes('old_closed_chat')) {
      return {
        success: false,
        stdout: JSON.stringify({ ok: false, error: { code: 'chat_closed', message: 'chat is closed' } }),
        stderr: '',
        timedOut: false,
      }
    }
    if (args[0] === 'orchestration' && args.includes('new')) {
      return {
        success: true,
        stdout: JSON.stringify({ ok: true, result: { chatId: 'orca_session_id:fresh-chat-99' } }),
        stderr: '',
        timedOut: false,
      }
    }
    return { success: false, stdout: '', stderr: 'unexpected', timedOut: false }
  }

  const res = await deliverToOrca(
    'orca.exe',
    {
      botId: 'bot_1',
      botName: 'WAO-研发负责人（24h）',
      mode: 'new_chat',
      dispatchKind: 'topic_turn',
      targetChatId: 'old_closed_chat',
      subject: '中文话题测试',
      prompt: '这是一段含 "引号" 和 `反引号` 与 %PATH% 的 UTF-8 中文长正文\n' + '字'.repeat(21_000),
      retryRequestId: null,
    },
    { cliRunner },
  )

  assert.equal(res.ok, true)
  assert.equal(res.chatId, 'fresh-chat-99')
  assert.equal(seen.length, 2)
  assert.ok(readBodyContent.includes('这是一段含 "引号"'))
  assert.ok(readBodyContent.length > 21_000)
})

test('discoverLocalOrca handles missing executable and offline Orca cleanly', async () => {
  const missing = await discoverLocalOrca({ exe: null })
  assert.equal(missing.installed, false)
  assert.equal(missing.running, false)

  const offline = await discoverLocalOrca({
    exe: 'orca.exe',
    cliRunner: async () => ({
      success: true,
      stdout: JSON.stringify({ ok: true, result: { app: { running: false }, runtime: { reachable: false } } }),
      stderr: '',
      timedOut: false,
    }),
  })
  assert.equal(offline.installed, true)
  assert.equal(offline.running, false)

  // cleanupOldHandoffDirs ignores non-existent root safely
  await cleanupOldHandoffDirs(join(tmpdir(), 'non-existent-wao-relay-dir-xyz'))
})
