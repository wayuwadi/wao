import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCleanOrcaEnv,
  buildFinalPrompt,
  buildGroupMentionPromptAndAttachments,
  buildOrchestrationSendArgs,
  buildRelayPromptAndAttachments,
  cleanupOldHandoffDirs,
  computeBackoffDelayMs,
  deliverGroupMentionToOrca,
  deliverToOrca,
  discoverLocalOrca,
  executeClaimedDispatch,
  extractLatestAssistantReply,
  extractOrchestrationChatId,
  extractOrchestrationMessageId,
  filterLocalHostedBots,
  formatRelayErrorSummary,
  isRemoteBotEntry,
  loadOrCreateDeviceId,
  loadRelayCredentials,
  MAX_RELAY_ATTACHMENTS,
  normalizeRelayPlatform,
  normalizeRelayToken,
  ORCA_RECEIPT_HELP,
  readLocalHostedBotIds,
  redactRelaySecrets,
  removeRelayCredentials,
  resolveOrcaExecutable,
  resolveRelayEndpoint,
  resolveRelayHttpTimeoutMs,
  runOrcaReceipt,
  runRelay,
  runRelayTick,
  stageDispatchAttachments,
  storeRelayCredentials,
  submitOrcaReceipt,
  verifyRelayToken,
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

test('prompt builders format handoff identically to desktop relay protocol', () => {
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
  assert.ok(
    h.body.includes(
      '- 回执编号：dispatchId=0123456789abcdef0123456789abcdef（任务真正闭环交付后可执行 `wao orca-receipt 0123456789abcdef0123456789abcdef --status done --summary \'<一句话脱敏结论>\'` 回写完成；待老板拍板可报 `--status needs_you`；仅接单或中间交接切勿提前标 done）',
    ),
  )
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

    // 验证 complete 报文正确上报 succeeded=true 且 nextStatus='delivered'
    const completeCall = httpCalls.find((c) => c.url.endsWith('/complete'))
    assert.ok(completeCall)
    const completeBody = JSON.parse(completeCall.body)
    assert.equal(completeBody.succeeded, true)
    assert.equal(completeBody.nextStatus, 'delivered')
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

test('deliverToOrca uses UTF-8 --body-file for long prompts or new_chat mode', async () => {
  const seen = []
  let readBodyContent = ''
  const cliRunner = async (_exe, args) => {
    seen.push(args)
    const bodyIdx = args.indexOf('--body-file')
    if (bodyIdx >= 0) {
      readBodyContent = await readFile(args[bodyIdx + 1], 'utf8')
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
      subject: '中文单向派发测试',
      prompt: '这是一段含 "引号" 和 `反引号` 与 %PATH% 的 UTF-8 中文长正文\n' + '字'.repeat(21_000),
      retryRequestId: null,
    },
    { cliRunner },
  )

  assert.equal(res.ok, true)
  assert.equal(res.chatId, 'fresh-chat-99')
  const sendCalls = seen.filter((args) => args[0] === 'orchestration' && args[1] === 'send')
  assert.equal(sendCalls.length, 1)
  assert.ok(sendCalls[0].includes('--full'))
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

test('buildGroupMentionPromptAndAttachments includes requester/owner, group_public guardrail, quote and caps recent context to 6', () => {
  const recent8 = Array.from({ length: 8 }, (_, idx) => ({
    seq: idx + 1,
    author: idx % 2 === 0 ? '娃哥' : '娃弟',
    body: `背景讨论 ${idx + 1}`,
    createdAt: `2026-12-24T08:0${idx}:00`,
  }))
  const claimed = {
    dispatch: {
      id: 'gm1234567890abcdef1234567890abcd',
      dispatchKind: 'group_mention',
      botId: 'bot_wage_01',
      botName: '娃哥·分身',
      roomId: 'group_1',
      includeQuotes: true,
      targetChatId: 'chat_prev_01',
    },
    leaseToken: 'c'.repeat(32),
    roomTitle: '娃哥 & 娃弟 · 灵感群',
    direct: false,
    messages: [
      {
        seq: 10,
        author: '娃弟',
        body: '把李飞飞和马斯克两本展开对比一下',
        replySeq: 9,
        quote: 'AI 四巨头核心传记与可读书单对比',
        quoteAuthor: '娃哥·分身',
        createdAt: '2026-12-24T08:10:00',
      },
    ],
    quotedMessages: [],
    attachments: [],
    groupMention: {
      groupBotId: 'gbot_1',
      botName: '娃哥·分身',
      requesterId: 'b',
      requesterName: '娃弟',
      ownerMemberId: 'a',
      isOwner: false,
      visibility: 'group_public',
      previousChatId: 'chat_prev_01',
      statusMessageSeq: 11,
      triggerSeq: 10,
      autoFollowup: true,
      recentMessages: recent8,
      guardrail: '你的回复将公开发布到多人 WAO 群聊中，严禁泄露主人本机文件路径、本地密钥。',
    },
  }

  const built = buildGroupMentionPromptAndAttachments(claimed)
  assert.ok(!built.body.includes('回执编号：dispatchId='))
  assert.ok(built.body.includes('提问人：娃弟（授权群友 · 非主人）'))
  assert.ok(built.body.includes('可见范围：group_public'))
  assert.ok(built.body.includes('引用分身消息自动续聊'))
  assert.ok(built.body.includes('严禁泄露主人本机文件路径、本地密钥'))
  assert.ok(built.body.includes('> 娃哥·分身：AI 四巨头核心传记与可读书单对比'))
  assert.ok(!built.body.includes('背景讨论 1'))
  assert.ok(!built.body.includes('背景讨论 2'))
  assert.ok(built.body.includes('背景讨论 3'))
  assert.ok(built.body.includes('背景讨论 8'))

  const extracted = extractLatestAssistantReply({
    ok: true,
    result: {
      state: 'idle',
      messages: [
        { role: 'user', text: '旧问题' },
        { role: 'assistant', content: [{ type: 'text', text: '正式整理回复内容' }] },
      ],
    },
  })
  assert.equal(extracted.working, false)
  assert.equal(extracted.reply, '正式整理回复内容')
})

test('executeClaimedDispatch handles group_mention continuation, wait/read, and /reply callback with lease header', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-gm-'))
  try {
    const httpCalls = []
    const cliCalls = []
    const leaseToken = 'L'.repeat(32)

    const fetchImpl = async (url, init = {}) => {
      httpCalls.push({ url, method: init.method, headers: init.headers, body: init.body })
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 0, data: { id: 'gm_dispatch_1', status: 'succeeded' } }),
      }
    }

    const cliRunner = async (_exe, args) => {
      cliCalls.push(args)
      if (args[0] === 'agent' && args[1] === 'send') {
        assert.ok(args.includes('orca_session_id:chat_prev_77'))
        return {
          success: true,
          stdout: JSON.stringify({ ok: true, result: { status: 'accepted', requestId: 'req-wait-77' } }),
          stderr: '',
          timedOut: false,
        }
      }
      if (args[0] === 'agent' && args[1] === 'wait') {
        assert.equal(args[2], 'req-wait-77')
        return {
          success: true,
          stdout: JSON.stringify({ ok: true, result: { status: 'done' } }),
          stderr: '',
          timedOut: false,
        }
      }
      if (args[0] === 'agent' && args[1] === 'read') {
        assert.equal(args[2], 'orca_session_id:chat_prev_77')
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              state: 'done',
              messages: [
                { role: 'user', text: '追问' },
                { role: 'assistant', text: '李飞飞传记侧重科研与人文，马斯克传侧重第一性原理与硬核制造。' },
              ],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      throw new Error('Unexpected CLI invocation: ' + JSON.stringify(args))
    }

    const res = await executeClaimedDispatch({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      deviceId: 'win_device_01',
      exe: 'orca.exe',
      handoffsRoot: join(dir, 'handoffs'),
      fetchImpl,
      cliRunner,
      groupMentionOpts: { readPollMs: 1, maxReadPolls: 2 },
      claimed: {
        dispatch: {
          id: 'gm_dispatch_1',
          dispatchKind: 'group_mention',
          botId: 'bot_wage_01',
          botName: '娃哥·分身',
          roomId: 'g1',
          includeQuotes: true,
          targetChatId: 'chat_prev_77',
        },
        leaseToken,
        roomTitle: '灵感群',
        direct: false,
        messages: [{ seq: 12, author: '娃弟', body: '对比这两本传记', replySeq: 11 }],
        quotedMessages: [],
        attachments: [],
        groupMention: {
          groupBotId: 'gbot_1',
          botName: '娃哥·分身',
          requesterId: 'b',
          requesterName: '娃弟',
          ownerMemberId: 'a',
          isOwner: false,
          visibility: 'group_public',
          previousChatId: 'chat_prev_77',
          statusMessageSeq: 13,
          triggerSeq: 12,
          autoFollowup: true,
          recentMessages: [],
        },
      },
    })

    assert.equal(res.succeeded, true)
    assert.equal(res.chatId, 'chat_prev_77')
    assert.equal(cliCalls.length, 3)
    assert.equal(httpCalls.length, 1)
    assert.ok(httpCalls[0].url.endsWith('/api/orca/dispatches/gm_dispatch_1/reply'))
    assert.equal(httpCalls[0].headers['X-Orca-Lease-Token'], leaseToken)
    const replyBody = JSON.parse(httpCalls[0].body)
    assert.equal(replyBody.succeeded, true)
    assert.equal(replyBody.resultChatId, 'chat_prev_77')
    assert.ok(replyBody.body.includes('李飞飞传记侧重科研与人文'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('executeClaimedDispatch reports failure cleanly via /reply when Orca fails on group_mention', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-gm-fail-'))
  try {
    const httpCalls = []
    const res = await executeClaimedDispatch({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      deviceId: 'win_device_01',
      exe: 'orca.exe',
      handoffsRoot: join(dir, 'handoffs'),
      fetchImpl: async (url, init = {}) => {
        httpCalls.push({ url, body: init.body })
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { status: 'failed' } }) }
      },
      cliRunner: async () => ({
        success: false,
        stdout: JSON.stringify({ ok: false, error: { message: '目标 Bot 已暂停' } }),
        stderr: '',
        timedOut: false,
      }),
      groupMentionOpts: { readPollMs: 1, maxReadPolls: 1 },
      claimed: {
        dispatch: {
          id: 'gm_dispatch_fail',
          dispatchKind: 'group_mention',
          botId: 'bot_wage_01',
          botName: '娃哥·分身',
          roomId: 'g1',
        },
        leaseToken: 'F'.repeat(32),
        roomTitle: '灵感群',
        direct: false,
        messages: [{ seq: 20, author: '娃哥', body: '@娃哥·分身 查一下' }],
        quotedMessages: [],
        attachments: [],
        groupMention: {
          groupBotId: 'gbot_1',
          botName: '娃哥·分身',
          requesterId: 'a',
          requesterName: '娃哥',
          ownerMemberId: 'a',
          isOwner: true,
          visibility: 'group_public',
          recentMessages: [],
        },
      },
    })

    assert.equal(res.succeeded, false)
    assert.equal(httpCalls.length, 1)
    assert.ok(httpCalls[0].url.endsWith('/api/orca/dispatches/gm_dispatch_fail/reply'))
    const payload = JSON.parse(httpCalls[0].body)
    assert.equal(payload.succeeded, false)
    assert.ok(payload.errorMessage.includes('目标 Bot 已暂停'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('computeBackoffDelayMs enforces exponential growth, cap, bounded jitter, and overflow safety', () => {
  // 无抖动时严格按 2^(n-1) 增长并封顶
  assert.equal(computeBackoffDelayMs(1, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0 }), 5000)
  assert.equal(computeBackoffDelayMs(2, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0 }), 10_000)
  assert.equal(computeBackoffDelayMs(3, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0 }), 20_000)
  assert.equal(computeBackoffDelayMs(5, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0 }), 60_000)
  assert.equal(computeBackoffDelayMs(100, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0 }), 60_000)

  // 有抖动时保持在 [exp*(1-jitterRatio), exp] 且严格不超过 maxMs
  assert.equal(
    computeBackoffDelayMs(1, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0.2, random: () => 0 }),
    4000,
  )
  assert.equal(
    computeBackoffDelayMs(1, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0.2, random: () => 1 }),
    5000,
  )
  assert.equal(
    computeBackoffDelayMs(10, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0.2, random: () => 0 }),
    48_000,
  )
  assert.equal(
    computeBackoffDelayMs(10, { baseMs: 5000, maxMs: 60_000, jitterRatio: 0.2, random: () => 1 }),
    60_000,
  )
})

test('redactRelaySecrets and formatRelayErrorSummary mask bearer, relay tokens, lease tokens and control chars', () => {
  const rawLease = 'leaseSecretWithoutPrefix9876543210'
  const rawWorkspace = 'wao_workspace_' + 'W'.repeat(43)
  const messy = `Authorization: Bearer ${VALID_RELAY_TOKEN}\nX-Orca-Lease-Token: ${rawLease}\r\nleaseToken="${rawLease}"\t${rawWorkspace} https://user:pass@wao.example.test/api\u0007`

  const redacted = redactRelaySecrets(messy, { secrets: [VALID_RELAY_TOKEN, rawLease] })
  assert.ok(!redacted.includes(VALID_RELAY_TOKEN))
  assert.ok(!redacted.includes(rawLease))
  assert.ok(!redacted.includes(rawWorkspace))
  assert.ok(!redacted.includes('user:pass'))
  assert.ok(!/[\r\n\t\u0007]/.test(redacted))
  assert.ok(redacted.includes('Authorization: ***'))
  assert.ok(redacted.includes('wao_workspace_***'))
  assert.equal(redactRelaySecrets('failed with Bearer abcdef123456'), 'failed with Bearer ***')

  const summary = formatRelayErrorSummary(new Error(`网络异常 Bearer ${VALID_RELAY_TOKEN} leaseToken=${rawLease}`), {
    secrets: [VALID_RELAY_TOKEN, rawLease],
    maxChars: 80,
  })
  assert.ok(!summary.includes(VALID_RELAY_TOKEN))
  assert.ok(!summary.includes(rawLease))
  assert.ok(summary.length <= 80)
})

test('HTTP calls enforce bounded timeout, non-JSON fallback, and secret redaction', async () => {
  assert.equal(resolveRelayHttpTimeoutMs(undefined), 15_000)
  assert.equal(resolveRelayHttpTimeoutMs('500'), 1000)
  assert.equal(resolveRelayHttpTimeoutMs('999999'), 120_000)
  assert.throws(() => resolveRelayHttpTimeoutMs('abc', 15_000, { strict: true }), /--http-timeout-ms/)

  // 1. 挂起请求在 timeoutMs 到期时触发 AbortSignal 并抛出规范中文超时错误
  let sawAbort = false
  const hangingFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener(
        'abort',
        () => {
          sawAbort = true
          reject(init.signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' }))
        },
        { once: true },
      )
    })

  await assert.rejects(
    verifyRelayToken({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      timeoutMs: 30,
      fetchImpl: hangingFetch,
    }),
    (err) => {
      assert.equal(err.code, 'RELAY_HTTP_TIMEOUT')
      assert.match(err.message, /请求超时.*30ms/)
      assert.ok(!err.message.includes(VALID_RELAY_TOKEN))
      return true
    },
  )
  assert.equal(sawAbort, true)

  // 2. 服务端返回非 JSON（如 200 HTML 网关维护页）时平滑兜底
  await assert.rejects(
    verifyRelayToken({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      fetchImpl: async () => new Response('<html>Maintenance</html>', { status: 200 }),
    }),
    /不是有效 JSON/,
  )

  // 3. 网络异常携带敏感令牌时自动脱敏
  await assert.rejects(
    verifyRelayToken({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      fetchImpl: async () => {
        throw new Error(`ECONNREFUSED Bearer ${VALID_RELAY_TOKEN}`)
      },
    }),
    (err) => {
      assert.ok(!err.message.includes(VALID_RELAY_TOKEN))
      assert.match(err.message, /网络请求失败/)
      return true
    },
  )

  // 4. 附件下载超时同样受有界超时保护且清理临时目录
  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-dl-timeout-'))
  try {
    await assert.rejects(
      stageDispatchAttachments({
        origin: 'https://wao.example.test',
        token: VALID_RELAY_TOKEN,
        leaseToken: 'L'.repeat(32),
        handoffId: 'wao_timeout_test',
        attachments: [{ seq: 1, idx: 0, marker: '[图1]', fileName: 'a.png', path: '/api/orca/dispatches/d1/files/1' }],
        handoffsRoot: dir,
        timeoutMs: 30,
        fetchImpl: hangingFetch,
      }),
      /下载派发附件.*超时/,
    )
    await assert.rejects(() => stat(join(dir, 'wao_timeout_test')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('runRelay start recovers after consecutive backoff errors, redacts logs, and exits immediately on abort', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-daemon-'))
  try {
    const configPath = join(dir, 'orca-relay.json')
    const deviceIdPath = join(dir, 'orca-relay-device-id')
    const handoffsRoot = join(dir, 'handoffs')
    await storeRelayCredentials({
      token: VALID_RELAY_TOKEN,
      url: 'https://wao.example.test',
      platform: 'linux',
      configPath,
    })

    const abortController = new AbortController()
    let heartbeatAttempts = 0
    let abortedInFlight = false
    let stdoutText = ''
    let stderrText = ''

    const fetchImpl = (url, init = {}) => {
      assert.ok(url.endsWith('/api/orca/nodes/heartbeat'))
      heartbeatAttempts += 1
      if (heartbeatAttempts === 1) {
        return Promise.reject(new Error(`upstream down with Bearer ${VALID_RELAY_TOKEN}`))
      }
      if (heartbeatAttempts === 2) {
        return Promise.resolve(new Response('<html>502 Bad Gateway</html>', { status: 502 }))
      }
      if (heartbeatAttempts === 3) {
        // 恢复成功，应重置连续失败计数
        return Promise.resolve(
          new Response(JSON.stringify({ code: 0, data: { pendingDispatchCount: 0 } }), { status: 200 }),
        )
      }
      // 第 4 次模拟网络黑洞，同时触发优雅退出信号，应在毫秒级中止挂起请求并退出
      setTimeout(() => abortController.abort(), 15)
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => {
            abortedInFlight = true
            reject(init.signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' }))
          },
          { once: true },
        )
      })
    }

    const startedAt = Date.now()
    await runRelay(['start', '--label', 'Resilient-Node', '--poll-ms', '1000'], {
      platform: 'linux',
      home: dir,
      env: {},
      configPath,
      deviceIdPath,
      handoffsRoot,
      exists: () => false,
      fetchImpl,
      abortSignal: abortController.signal,
      httpTimeoutMs: 5000,
      backoffOpts: { baseMs: 10, maxMs: 40, jitterRatio: 0 },
      stdout: { write: (s) => { stdoutText += s } },
      stderr: { write: (s) => { stderrText += s } },
    })
    const elapsedMs = Date.now() - startedAt

    assert.equal(heartbeatAttempts, 4)
    assert.equal(abortedInFlight, true)
    assert.ok(elapsedMs < 3500, `expected prompt exit on abort, took ${elapsedMs}ms`)
    assert.ok(stdoutText.includes('WAO Orca 接力守护已启动'))
    assert.ok(stderrText.includes('第 1 次，10ms 后重试'))
    assert.ok(stderrText.includes('第 2 次，20ms 后重试'))
    assert.ok(!stderrText.includes('第 3 次'), 'graceful abort must not log spurious backoff error')
    assert.ok(!stderrText.includes(VALID_RELAY_TOKEN), 'daemon stderr must never leak relay token')
    assert.ok(!stdoutText.includes(VALID_RELAY_TOKEN), 'daemon stdout must never leak relay token')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('executeClaimedDispatch redacts secrets on failure and settles unexpected cliRunner throws cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-safe-err-'))
  try {
    const leaseToken = 'SecretLeaseValueWithoutPrefix9999'
    const completeCalls = []

    const res = await executeClaimedDispatch({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      deviceId: 'win_device_02',
      exe: 'orca.exe',
      handoffsRoot: join(dir, 'handoffs'),
      fetchImpl: async (url, init = {}) => {
        completeCalls.push({ url, body: JSON.parse(init.body) })
        return new Response(JSON.stringify({ code: 0, data: { status: 'failed' } }), { status: 200 })
      },
      cliRunner: async () => {
        throw new Error(`spawn crashed Bearer ${VALID_RELAY_TOKEN} leaseToken=${leaseToken}`)
      },
      claimed: {
        dispatch: {
          id: 'disp_throw_1',
          dispatchKind: 'handoff',
          botId: 'bot_1',
          botName: 'Bot',
          mode: 'new_chat',
          roomId: 'r1',
        },
        leaseToken,
        roomTitle: '测试',
        direct: true,
        messages: [{ seq: 1, author: '娃哥', body: 'hi' }],
        quotedMessages: [],
        attachments: [],
      },
    })

    assert.equal(res.succeeded, false)
    assert.equal(completeCalls.length, 1)
    assert.ok(completeCalls[0].url.endsWith('/complete'))
    assert.equal(completeCalls[0].body.succeeded, false)
    assert.ok(!completeCalls[0].body.errorMessage.includes(VALID_RELAY_TOKEN))
    assert.ok(!completeCalls[0].body.errorMessage.includes(leaseToken))
    assert.ok(!res.error.includes(VALID_RELAY_TOKEN))
    assert.ok(!res.error.includes(leaseToken))

    // runRelayTick 遇到畸形 claim 响应（缺少 dispatch.id）时安全跳过不崩溃
    const cache = {
      installed: true,
      running: true,
      bots: [{ id: 'bot_1', name: 'Bot', paused: false }],
      filteredRemoteCount: 0,
      error: null,
      fetchedAt: Date.now(),
    }
    const tick = await runRelayTick({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      deviceId: 'win_device_02',
      deviceLabel: 'Node',
      platformName: 'windows',
      appVersion: 'wao-cli/0.10.0',
      exe: 'orca.exe',
      home: dir,
      handoffsRoot: join(dir, 'handoffs'),
      cache,
      fetchImpl: async (url) => {
        if (url.endsWith('/heartbeat')) {
          return new Response(JSON.stringify({ code: 0, data: { pendingDispatchCount: 1 } }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      },
    })
    assert.equal(tick.execution, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('buildRelayPromptAndAttachments and stageDispatchAttachments support 25+ images with bounded concurrency and total-size guard', async () => {
  assert.ok(MAX_RELAY_ATTACHMENTS >= 50)
  const messages = []
  const selectedAttachments = []
  for (let i = 1; i <= 25; i++) {
    messages.push({
      seq: 5178 + i,
      author: '老板',
      body: `第 ${i} 张图`,
      fileName: `shot-${i}.png`,
      mediaType: 'image/png',
      createdAt: '2026-12-25T14:53:00',
    })
    selectedAttachments.push(`${5178 + i}:0`)
  }
  const built = buildRelayPromptAndAttachments({
    dispatch: {
      id: '0123456789abcdef0123456789abcdef',
      roomId: 'e5f7540dce96dbb58e61593b4a3d050d',
      includeQuotes: true,
      selectedAttachments,
    },
    roomTitle: '私聊',
    direct: true,
    messages,
    quotedMessages: [],
    attachments: [],
  })

  // 确认不会在 20 张处静默截断，25 张图全部保留且标记连续
  assert.equal(built.attachments.length, 25)
  assert.equal(built.attachments[20].marker, '[图21]')
  assert.equal(built.attachments[24].marker, '[图25]')
  assert.ok(built.body.includes('[图21]'))
  assert.ok(built.body.includes('[图25]'))

  const dir = await mkdtemp(join(tmpdir(), 'wao-relay-25png-'))
  try {
    let active = 0
    let maxActive = 0
    const staged = await stageDispatchAttachments({
      origin: 'https://wao.example.test',
      token: VALID_RELAY_TOKEN,
      leaseToken: 'L'.repeat(32),
      handoffId: 'wao_multi_25',
      attachments: built.attachments,
      handoffsRoot: join(dir, 'handoffs'),
      concurrency: 4,
      fetchImpl: async (url) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((r) => setTimeout(r, 5))
        active -= 1
        const seq = url.split('/').pop()
        return new Response(Buffer.from(`PNG-${seq}`), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      },
    })
    assert.equal(staged.length, 25)
    assert.ok(maxActive >= 2 && maxActive <= 4, `expected bounded concurrency in [2,4], got ${maxActive}`)
    assert.equal(staged[0].marker, '[图1]')
    assert.equal(staged[20].marker, '[图21]')
    assert.equal(staged[24].marker, '[图25]')
    assert.ok(staged[24].localPath.endsWith('25-shot-25.png'))

    // 超过总字节上限时中止并清理暂存目录
    await assert.rejects(
      stageDispatchAttachments({
        origin: 'https://wao.example.test',
        token: VALID_RELAY_TOKEN,
        leaseToken: 'L'.repeat(32),
        handoffId: 'wao_over_total',
        attachments: built.attachments.slice(0, 3),
        handoffsRoot: join(dir, 'handoffs'),
        maxTotalBytes: 2048,
        fetchImpl: async () =>
          new Response(Buffer.alloc(1024, 1), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          }),
      }),
      /总大小超过/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Layer 1 extractOrchestrationChatId, extractOrchestrationMessageId, and buildOrchestrationSendArgs support Orca 1.4.321+ fields', () => {
  const args = buildOrchestrationSendArgs({
    botId: 'bot_1',
    subject: 'HI',
    bodyPath: '/tmp/body.md',
    mode: 'new_chat',
    chatId: null,
    retryRequestId: null,
  })
  assert.ok(args.includes('--json'))
  assert.ok(args.includes('--full'))
  assert.ok(args.includes('--chat'))
  assert.ok(args.includes('new'))

  const sessionUuid = 'a413f9f5-2c8e-4bac-ad64-c0e5691c971c'
  const payloads = [
    { ok: true, result: { chatId: `orca_session_id:${sessionUuid}` } },
    { ok: true, result: { chat: { id: sessionUuid } } },
    { ok: true, result: { sessionId: `chat:${sessionUuid}` } },
    { ok: true, result: { orcaSessionId: `orca_session_id:${sessionUuid}` } },
    { ok: true, result: { conversationId: sessionUuid } },
    { ok: true, result: { targetChatId: sessionUuid } },
    { ok: true, result: { to: `orca_session_id:${sessionUuid}` } },
    { ok: true, result: { to_handle: `orca_session_id:${sessionUuid}` } },
    { ok: true, result: { toHandle: `orca_session_id:${sessionUuid}` } },
    { ok: true, result: { recipient: `orca_session_id:${sessionUuid}` } },
    { ok: true, result: { message: { to: `orca_session_id:${sessionUuid}` } } },
    { ok: true, result: { message: { to_handle: `orca_session_id:${sessionUuid}` } } },
    { ok: true, result: { message: { toHandle: `orca_session_id:${sessionUuid}` } } },
    { to_handle: `orca_session_id:${sessionUuid}` },
  ]
  for (const p of payloads) {
    assert.equal(extractOrchestrationChatId(p), sessionUuid)
  }

  assert.equal(
    extractOrchestrationChatId({
      ok: true,
      result: { messageId: 'msg_70d1c5b24a09', next: 'wait for reply' },
    }),
    null,
  )

  assert.equal(
    extractOrchestrationMessageId({
      ok: true,
      result: { messageId: 'msg_70d1c5b24a09', next: 'wait for reply' },
    }),
    'msg_70d1c5b24a09',
  )
  assert.equal(
    extractOrchestrationMessageId({ ok: true, result: { id: 'msg_id_direct' } }),
    'msg_id_direct',
  )
  assert.equal(
    extractOrchestrationMessageId({ ok: true, result: { message: { id: 'msg_nested_1' } } }),
    'msg_nested_1',
  )
  assert.equal(extractOrchestrationMessageId({ messageId: 'msg_top_level' }), 'msg_top_level')
  assert.equal(extractOrchestrationMessageId({ id: 'msg_top_id' }), 'msg_top_id')
})

test('Layer 2 resolves chatId from orchestration inbox with retry on real Orca 1.4.322 JSON output and reads anchored reply', async () => {
  const sessionUuid = 'a413f9f5-2c8e-4bac-ad64-c0e5691c971c'
  const msgId = 'msg_70d1c5b24a09'
  let inboxAttempts = 0
  let readAttempts = 0

  const cliRunner = async (_exe, args) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      return {
        success: true,
        stdout: JSON.stringify({
          ok: true,
          result: { chats: [{ id: 'home-chat-1', home: true, closed: false }] },
        }),
        stderr: '',
        timedOut: false,
      }
    }
    if (args[0] === 'orchestration' && args[1] === 'send') {
      assert.ok(args.includes('--full'))
      return {
        success: true,
        stdout: JSON.stringify({
          ok: true,
          result: { messageId: msgId, next: 'Check inbox for replies' },
        }),
        stderr: '',
        timedOut: false,
      }
    }
    if (args[0] === 'orchestration' && args[1] === 'inbox') {
      assert.deepEqual(args, [
        'orchestration',
        'inbox',
        '--environment',
        'local',
        '--limit',
        '30',
        '--full',
        '--json',
      ])
      inboxAttempts += 1
      if (inboxAttempts === 1) {
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: { messages: [{ id: 'msg_other_0001', to_handle: 'orca_session_id:other-1' }] },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      return {
        success: true,
        stdout: JSON.stringify({
          ok: true,
          result: {
            messages: [
              { id: 'msg_other_0001', to_handle: 'orca_session_id:other-1' },
              { id: msgId, to_handle: `orca_session_id:${sessionUuid}` },
            ],
          },
        }),
        stderr: '',
        timedOut: false,
      }
    }
    if (args[0] === 'agent' && args[1] === 'read') {
      assert.equal(args[2], `orca_session_id:${sessionUuid}`)
      readAttempts += 1
      if (readAttempts === 1) {
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              state: 'STARTING',
              entries: [
                {
                  role: 'user',
                  text: `[Reply: orca orchestration reply --id ${msgId} --body "..."]\nOrca HI`,
                },
              ],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      if (readAttempts === 2) {
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              state: 'in_progress',
              entries: [
                {
                  role: 'user',
                  text: `[Reply: orca orchestration reply --id ${msgId} --body "..."]\nOrca HI`,
                },
              ],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      return {
        success: true,
        stdout: JSON.stringify({
          ok: true,
          result: {
            state: 'done',
            entries: [
              {
                role: 'user',
                text: `[Reply: orca orchestration reply --id ${msgId} --body "..."]\nOrca HI`,
              },
              {
                role: 'assistant',
                text: 'HI！我在呢，有什么需要帮忙的？',
              },
            ],
          },
        }),
        stderr: '',
        timedOut: false,
      }
    }
    throw new Error('Unexpected CLI args: ' + JSON.stringify(args))
  }

  const res = await deliverGroupMentionToOrca(
    'orca.exe',
    {
      botId: 'bot_avatar_1',
      botName: '娃哥的数字分身',
      subject: 'Orca HI',
      prompt: 'Orca HI',
      previousChatId: null,
    },
    { cliRunner, readPollMs: 1, maxReadPolls: 5, inboxRetries: 2, inboxRetryDelayMs: 1 },
  )

  assert.equal(res.ok, true)
  assert.equal(res.chatId, sessionUuid)
  assert.equal(res.replyText, 'HI！我在呢，有什么需要帮忙的？')
  assert.equal(inboxAttempts, 2)
  assert.equal(readAttempts, 3)
})

test('Layer 3 resolves --chat new via exact single non-home bot chats diff and rejects 0 or >=2 diffs', async () => {
  const runCase = async (afterChats) => {
    let chatsCallCount = 0
    const cliRunner = async (_exe, args) => {
      if (args[0] === 'bot' && args[1] === 'chats') {
        assert.ok(args.includes('--bot'))
        assert.ok(args.includes('bot_diff_1'))
        chatsCallCount += 1
        const chats =
          chatsCallCount === 1
            ? [
                { id: 'home-1', home: true, closed: false },
                { id: 'existing-non-home', home: false, closed: false },
              ]
            : afterChats
        return {
          success: true,
          stdout: JSON.stringify({ ok: true, result: { chats } }),
          stderr: '',
          timedOut: false,
        }
      }
      if (args[0] === 'orchestration' && args[1] === 'send') {
        return {
          success: true,
          stdout: JSON.stringify({ ok: true, result: { messageId: 'msg_no_inbox_hit' } }),
          stderr: '',
          timedOut: false,
        }
      }
      if (args[0] === 'orchestration' && args[1] === 'inbox') {
        return {
          success: true,
          stdout: JSON.stringify({ ok: true, result: { messages: [] } }),
          stderr: '',
          timedOut: false,
        }
      }
      throw new Error('Unexpected CLI args: ' + JSON.stringify(args))
    }

    return deliverToOrca(
      'orca.exe',
      {
        botId: 'bot_diff_1',
        botName: 'Bot Diff',
        mode: 'new_chat',
        subject: 'diff test',
        prompt: 'hello',
      },
      { cliRunner, inboxRetries: 0, inboxRetryDelayMs: 1 },
    )
  }

  // 恰好新增 1 个非 home 对话（附带新增 home 或已关闭对话会被忽略）-> 精确采纳
  const exactOne = await runCase([
    { id: 'home-1', home: true, closed: false },
    { id: 'existing-non-home', home: false, closed: false },
    { id: 'orca_session_id:brand-new-chat-1', home: false, closed: false },
    { id: 'ignored-closed-chat', home: false, closed: true },
  ])
  assert.equal(exactOne.ok, true)
  assert.equal(exactOne.chatId, 'brand-new-chat-1')

  // 新增 0 个 -> 返回 null，绝不乱猜
  const zeroAdded = await runCase([
    { id: 'home-1', home: true, closed: false },
    { id: 'existing-non-home', home: false, closed: false },
  ])
  assert.equal(zeroAdded.ok, true)
  assert.equal(zeroAdded.chatId, null)

  // 新增 2 个 -> 返回 null，绝不乱猜
  const twoAdded = await runCase([
    { id: 'home-1', home: true, closed: false },
    { id: 'existing-non-home', home: false, closed: false },
    { id: 'new-chat-a', home: false, closed: false },
    { id: 'new-chat-b', home: false, closed: false },
  ])
  assert.equal(twoAdded.ok, true)
  assert.equal(twoAdded.chatId, null)
})

test('extractLatestAssistantReply supports expanded working states and prevents stale reply leakage with messageId anchor', () => {
  for (const state of ['working', 'running', 'queued', 'starting', 'busy', 'pending', 'in_progress', 'STARTING', 'In_Progress', 'BUSY']) {
    const res = extractLatestAssistantReply({
      ok: true,
      result: { state, entries: [{ role: 'assistant', text: 'partial' }] },
    })
    assert.equal(res.working, true, `state ${state} must be working`)
  }
  assert.equal(
    extractLatestAssistantReply({ ok: true, result: { state: 'done', entries: [] } }).working,
    false,
  )

  // 续聊场景：entries 中已有旧回复，新 messageId 尚未出现 -> allowFallbackWithoutAnchor=false 绝不返回旧回复
  const staleBeforeArrival = extractLatestAssistantReply(
    {
      ok: true,
      result: {
        state: 'done',
        reply: '旧顶层回复',
        entries: [
          { role: 'user', text: '[Reply: orca orchestration reply --id msg_old_1] 老问题' },
          { role: 'assistant', text: '旧回复内容' },
        ],
      },
    },
    { anchorMessageId: 'msg_new_2', allowFallbackWithoutAnchor: false },
  )
  assert.equal(staleBeforeArrival.working, false)
  assert.equal(staleBeforeArrival.reply, '')

  // 续聊场景：新 messageId 的 user 条目已出现，但后面尚无 assistant 回复 -> 绝不回退读前面的旧回复
  const arrivedNoReplyYet = extractLatestAssistantReply(
    {
      ok: true,
      result: {
        state: 'done',
        entries: [
          { role: 'user', text: '[Reply: orca orchestration reply --id msg_old_1] 老问题' },
          { role: 'assistant', text: '旧回复内容' },
          { role: 'user', text: '[Reply: orca orchestration reply --id msg_new_2] 新问题' },
        ],
      },
    },
    { anchorMessageId: 'msg_new_2', allowFallbackWithoutAnchor: false },
  )
  assert.equal(arrivedNoReplyYet.reply, '')

  // 续聊场景：新 messageId 后出现 assistant 回复 -> 精确采纳新回复
  const arrivedWithNewReply = extractLatestAssistantReply(
    {
      ok: true,
      result: {
        state: 'done',
        entries: [
          { role: 'user', text: '[Reply: orca orchestration reply --id msg_old_1] 老问题' },
          { role: 'assistant', text: '旧回复内容' },
          { role: 'user', text: '[Reply: orca orchestration reply --id msg_new_2] 新问题' },
          { role: 'assistant', text: '本轮最新回复' },
        ],
      },
    },
    { anchorMessageId: 'msg_new_2', allowFallbackWithoutAnchor: false },
  )
  assert.equal(arrivedWithNewReply.reply, '本轮最新回复')

  // 新建会话场景：messageId 滚出 --limit 10 窗口 -> allowFallbackWithoutAnchor=true 回退采纳最新 assistant 回复
  const newChatScrolledOut = extractLatestAssistantReply(
    {
      ok: true,
      result: {
        state: 'done',
        entries: [
          { role: 'assistant', text: '中间工具总结' },
          { role: 'assistant', text: '新建会话最终完整回复' },
        ],
      },
    },
    { anchorMessageId: 'msg_scrolled_out', allowFallbackWithoutAnchor: true },
  )
  assert.equal(newChatScrolledOut.reply, '新建会话最终完整回复')
})

test('deliverGroupMentionToOrca long continuation via orchestration send waits for anchored messageId and never returns stale reply', async () => {
  const longPrompt = '续聊超长提问：' + '文'.repeat(21_000)
  const prevChat = 'chat_continue_999'
  const newMsgId = 'msg_continue_2026'
  let readPoll = 0
  let sawBotChats = false

  const cliRunner = async (_exe, args) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      sawBotChats = true
      throw new Error('continuation must not call bot chats for Layer 3')
    }
    if (args[0] === 'orchestration' && args[1] === 'send') {
      assert.ok(args.includes('--chat'))
      assert.ok(args.includes(prevChat))
      return {
        success: true,
        stdout: JSON.stringify({ ok: true, result: { messageId: newMsgId } }),
        stderr: '',
        timedOut: false,
      }
    }
    if (args[0] === 'agent' && args[1] === 'read') {
      readPoll += 1
      if (readPoll === 1) {
        // 第 1 次轮询：仅见上一轮旧回复，绝不能误读
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              state: 'done',
              entries: [
                { role: 'user', text: '[Reply: orca orchestration reply --id msg_prev_1] 上一轮' },
                { role: 'assistant', text: '上一轮旧回复（禁止串读）' },
              ],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      if (readPoll === 2) {
        // 第 2 次轮询：新 user 条目已落盘且状态为 busy
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              state: 'busy',
              entries: [
                { role: 'assistant', text: '上一轮旧回复（禁止串读）' },
                { role: 'user', text: `[Reply: orca orchestration reply --id ${newMsgId}] 续聊` },
              ],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      }
      // 第 3 次轮询：本轮新回复就绪
      return {
        success: true,
        stdout: JSON.stringify({
          ok: true,
          result: {
            state: 'done',
            entries: [
              { role: 'assistant', text: '上一轮旧回复（禁止串读）' },
              { role: 'user', text: `[Reply: orca orchestration reply --id ${newMsgId}] 续聊` },
              { role: 'assistant', text: '这是本轮针对超长续聊的新回复' },
            ],
          },
        }),
        stderr: '',
        timedOut: false,
      }
    }
    throw new Error('Unexpected CLI args: ' + JSON.stringify(args))
  }

  const res = await deliverGroupMentionToOrca(
    'orca.exe',
    {
      botId: 'bot_1',
      botName: '分身',
      subject: '超长续聊',
      prompt: longPrompt,
      previousChatId: prevChat,
    },
    { cliRunner, readPollMs: 1, maxReadPolls: 5, inboxRetries: 0, inboxRetryDelayMs: 1 },
  )

  assert.equal(sawBotChats, false)
  assert.equal(res.ok, true)
  assert.equal(res.chatId, prevChat)
  assert.equal(res.replyText, '这是本轮针对超长续聊的新回复')
  assert.equal(readPoll, 3)

  // 续聊若始终未出现新 messageId，必须返回 EMPTY_REPLY 而非旧回复
  const timedOutRes = await deliverGroupMentionToOrca(
    'orca.exe',
    {
      botId: 'bot_1',
      botName: '分身',
      subject: '超长续聊超时',
      prompt: longPrompt,
      previousChatId: prevChat,
    },
    {
      cliRunner: async (_exe, args) => {
        if (args[0] === 'orchestration' && args[1] === 'send') {
          return {
            success: true,
            stdout: JSON.stringify({ ok: true, result: { messageId: 'msg_never_arrives' } }),
            stderr: '',
            timedOut: false,
          }
        }
        return {
          success: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              state: 'done',
              entries: [{ role: 'assistant', text: '上一轮旧回复（绝不可返回）' }],
            },
          }),
          stderr: '',
          timedOut: false,
        }
      },
      readPollMs: 1,
      maxReadPolls: 2,
      inboxRetries: 0,
      inboxRetryDelayMs: 1,
    },
  )
  assert.equal(timedOutRes.ok, false)
  assert.equal(timedOutRes.errorCode, 'EMPTY_REPLY')
})

test('runOrcaReceipt validates args, prints help, and posts receipt using saved relay credentials', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-orca-receipt-'))
  try {
    const configPath = join(dir, 'orca-relay.json')
    await storeRelayCredentials({
      token: VALID_RELAY_TOKEN,
      url: 'https://wao.example.test',
      platform: 'linux',
      configPath,
    })

    // 1. 帮助文案
    let helpOut = ''
    await runOrcaReceipt(['--help'], { stdout: { write: (s) => { helpOut += s } } })
    assert.equal(helpOut.trim(), ORCA_RECEIPT_HELP.trim())

    // 2. 参数校验
    await assert.rejects(() => runOrcaReceipt(['--status', 'done'], { platform: 'linux', configPath }), /dispatchId/)
    await assert.rejects(() => runOrcaReceipt(['bad-id', '--status', 'done'], { platform: 'linux', configPath }), /32 位十六进制/)
    const validId = '0123456789abcdef0123456789abcdef'
    await assert.rejects(() => runOrcaReceipt([validId], { platform: 'linux', configPath }), /--status/)
    await assert.rejects(
      () => runOrcaReceipt([validId, '--status', 'delivered'], { platform: 'linux', configPath }),
      /仅支持 done、needs_you 或 failed/,
    )
    await assert.rejects(
      () => runOrcaReceipt([validId, '--status', 'done', '--unknown', '1'], { platform: 'linux', configPath }),
      /不支持选项/,
    )
    await assert.rejects(
      () =>
        runOrcaReceipt([validId, '--status', 'done'], {
          platform: 'linux',
          env: {},
          configPath: join(dir, 'missing.json'),
        }),
      /wao relay login/,
    )

    // 3. 正常提交 done / needs_you / failed 回执
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) })
      return new Response(
        JSON.stringify({ code: 0, data: { id: validId, status: JSON.parse(init.body).status } }),
        { status: 200 },
      )
    }

    let outDone = ''
    await runOrcaReceipt(
      [validId, '--status', 'done', '--summary', 'BUG 已修复并验收通过', '--output', 'json'],
      {
        platform: 'linux',
        env: {},
        configPath,
        fetchImpl,
        stdout: { write: (s) => { outDone += s } },
      },
    )
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].url, `https://wao.example.test/api/orca/dispatches/${validId}/receipt`)
    assert.equal(calls[0].headers.Authorization, `Bearer ${VALID_RELAY_TOKEN}`)
    assert.deepEqual(calls[0].body, { status: 'done', summary: 'BUG 已修复并验收通过' })
    assert.equal(JSON.parse(outDone).status, 'done')

    let outFail = ''
    await runOrcaReceipt(
      [validId, '--status', 'failed', '--error-code', 'BUILD_FAIL', '--summary', '单测失败'],
      {
        platform: 'linux',
        env: {},
        configPath,
        fetchImpl,
        stdout: { write: (s) => { outFail += s } },
      },
    )
    assert.deepEqual(calls[1].body, { status: 'failed', summary: '单测失败', errorCode: 'BUILD_FAIL' })
    assert.ok(outFail.includes(`${validId} -> failed`))

    // 4. 服务端 409 错误透传且不泄露令牌
    await assert.rejects(
      () =>
        submitOrcaReceipt({
          origin: 'https://wao.example.test',
          token: VALID_RELAY_TOKEN,
          dispatchId: validId,
          status: 'done',
          fetchImpl: async () =>
            new Response(JSON.stringify({ code: 40900, message: `已取消 ${VALID_RELAY_TOKEN}` }), { status: 409 }),
        }),
      (err) => err.message.includes('已取消') && !err.message.includes(VALID_RELAY_TOKEN),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
