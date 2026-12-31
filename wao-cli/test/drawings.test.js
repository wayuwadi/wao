import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { run } from '../src/cli.js'
import { DRAWINGS_ACTIONS, MAC_ENDPOINT } from '../src/mac-login.js'

function capture() {
  let text = ''
  return {
    stream: { write(chunk) { text += chunk } },
    text: () => text,
  }
}

function fakeClient(handlers) {
  const calls = []
  const tools = DRAWINGS_ACTIONS.map(name => ({ name, inputSchema: { type: 'object', properties: {} } }))
  return {
    calls,
    factory: ({ url, token }) => ({
      async listTools() { return tools },
      async call(name, args) {
        calls.push({ url, token, name, args })
        if (handlers[name]) return handlers[name](args, { url, token })
        throw new Error(`unexpected tool: ${name}`)
      },
    }),
  }
}

test('wao drawings list forwards keyword/project-id/limit and outputs json', async () => {
  const out = capture()
  const mock = fakeClient({
    list_drawings: () => ({
      items: [{ id: 'dr1', title: '架构图', revision: 2, updatedAt: '2026-12-31T10:00:00', url: '/drawings?drawing=dr1' }],
      total: 1, offset: 0, limit: 10, hasMore: false,
    }),
  })
  await run(['drawings', 'list', '--keyword', '架构', '--project-id', 'p1', '--limit', '10', '--output', 'json'], {
    stdout: out.stream,
    tokenProvider: async () => 'wao_workspace_' + 'a'.repeat(43),
    clientFactory: mock.factory,
  })
  assert.deepEqual(mock.calls[0].args, { keyword: '架构', project_id: 'p1', limit: 10 })
  const parsed = JSON.parse(out.text())
  assert.equal(parsed.items[0].id, 'dr1')
  assert.equal(parsed.items[0].url, '/drawings?drawing=dr1')
})

test('wao drawings get defaults to metadata only and supports --include-scene', async () => {
  const out1 = capture()
  const out2 = capture()
  const mock = fakeClient({
    get_drawing: (args) => args.include_scene
      ? { id: 'dr1', title: '看板', revision: 3, url: '/drawings?drawing=dr1', scene: { elements: [{ id: 'e1' }], appState: {}, files: {} } }
      : { id: 'dr1', title: '看板', revision: 3, url: '/drawings?drawing=dr1' },
  })
  const opts = { tokenProvider: async () => 'wao_workspace_' + 'b'.repeat(43), clientFactory: mock.factory }

  await run(['drawings', 'get', 'dr1', '--output', 'json'], { ...opts, stdout: out1.stream })
  assert.deepEqual(mock.calls[0].args, { drawing_id: 'dr1' })
  assert.equal(JSON.parse(out1.text()).scene, undefined)

  await run(['drawings', 'get', 'dr1', '--include-scene', '--output', 'json'], { ...opts, stdout: out2.stream })
  assert.deepEqual(mock.calls[1].args, { drawing_id: 'dr1', include_scene: true })
  assert.equal(JSON.parse(out2.text()).scene.elements.length, 1)
})

test('wao drawings create reads --scene-file (.excalidraw & waoHtml/waoManagedZone) and stays private', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-drw-'))
  try {
    const file = join(dir, 'board.excalidraw')
    const scene = {
      type: 'excalidraw',
      version: 2,
      elements: [{
        id: 'emb-1',
        type: 'embeddable',
        link: 'https://wao-html.invalid/page',
        customData: {
          waoHtml: { name: 'card.html', source: '<div>hi</div>' },
          waoManagedZone: { zoneId: 'z1' },
        },
      }],
      appState: { viewBackgroundColor: '#ffffff' },
      files: {},
    }
    await writeFile(file, JSON.stringify(scene), 'utf8')
    const out = capture()
    const mock = fakeClient({
      create_drawing: (args) => ({ id: 'dr_new', title: args.title, revision: 1, url: '/drawings?drawing=dr_new' }),
    })
    await run(['drawings', 'create', '--title', '私有看板', '--scene-file', file, '--project-id', 'p1', '--output', 'json'], {
      stdout: out.stream,
      tokenProvider: async () => 'wao_workspace_' + 'c'.repeat(43),
      clientFactory: mock.factory,
    })
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].name, 'create_drawing')
    assert.equal(mock.calls[0].args.title, '私有看板')
    assert.equal(mock.calls[0].args.project_id, 'p1')
    assert.equal(mock.calls[0].args.scene.elements[0].customData.waoHtml.name, 'card.html')
    assert.deepEqual(mock.calls[0].args.scene.elements[0].customData.waoManagedZone, { zoneId: 'z1' })
    const result = JSON.parse(out.text())
    assert.equal(result.url, '/drawings?drawing=dr_new')
    assert.equal(result.shareUrl, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('wao drawings update enforces --expected-revision and propagates 409 conflict', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wao-drw-upd-'))
  try {
    const file = join(dir, 'scene.json')
    await writeFile(file, JSON.stringify({ elements: [], appState: {}, files: {} }), 'utf8')
    const mock = fakeClient({
      update_drawing: (args) => {
        if (args.expected_revision === 1) throw new Error('409 CONFLICT: 画板版本冲突')
        return { id: args.drawing_id, title: args.title, revision: 3, url: `/drawings?drawing=${args.drawing_id}` }
      },
    })
    const opts = { tokenProvider: async () => 'wao_workspace_' + 'd'.repeat(43), clientFactory: mock.factory }

    await assert.rejects(
      () => run(['drawings', 'update', 'dr1', '--expected-revision', '1', '--scene-file', file], { ...opts, stdout: capture().stream }),
      /409 CONFLICT/,
    )

    const out = capture()
    await run(['drawings', 'update', 'dr1', '--expected-revision', '2', '--scene-file', file, '--title', '已合并', '--output', 'json'], {
      ...opts, stdout: out.stream,
    })
    assert.equal(mock.calls[1].args.expected_revision, 2)
    assert.equal(mock.calls[1].args.title, '已合并')
    assert.equal(JSON.parse(out.text()).revision, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('wao drawings share requires --yes in non-TTY and returns publicUrl when confirmed', async () => {
  const stdin = new PassThrough()
  stdin.isTTY = false
  const mock = fakeClient({
    share_drawing: (args) => ({
      id: 'sh1',
      drawingId: args.drawing_id,
      validity: args.validity,
      token: 'ds_' + 'z'.repeat(43),
      shareUrl: '/s/drawing#ds_' + 'z'.repeat(43),
      url: `/drawings?drawing=${args.drawing_id}`,
    }),
  })
  const opts = {
    stdin,
    tokenProvider: async () => 'wao_workspace_' + 'e'.repeat(43),
    clientFactory: mock.factory,
  }

  await assert.rejects(
    () => run(['drawings', 'share', 'dr1'], { ...opts, stdout: capture().stream }),
    /--yes/,
  )
  assert.equal(mock.calls.length, 0)

  const out = capture()
  await run(['drawings', 'share', 'dr1', '--validity', '1d', '--yes', '--output', 'json'], { ...opts, stdout: out.stream })
  assert.deepEqual(mock.calls[0].args, { drawing_id: 'dr1', validity: '1d' })
  const result = JSON.parse(out.text())
  assert.equal(result.publicUrl, 'http://localhost:9000/s/drawing#ds_' + 'z'.repeat(43))
})

test('wao auth login/status/logout --scope drawings works with Mac keychain and drawings command prefers dedicated token', async () => {
  let stored = null
  const requested = []
  const removed = []
  const mock = fakeClient({
    get_workspace_info: () => ({ member: { id: 'wg', name: '娃哥' }, capabilities: DRAWINGS_ACTIONS }),
    list_drawings: () => ({ items: [], total: 0, offset: 0, limit: 50, hasMore: false }),
  })
  const common = {
    platform: 'darwin',
    env: {},
    tokenProvider: async () => 'wao_workspace_' + '0'.repeat(43),
    drawingsTokenProvider: async () => stored,
    requestMac: async (dev, _dir, scope) => {
      requested.push({ dev, scope })
      stored = 'wao_workspace_' + '9'.repeat(43)
    },
    tokenRemover: async (opts) => { removed.push(opts); stored = null },
    clientFactory: mock.factory,
  }

  const loginOut = capture()
  await run(['auth', 'login', '--mac', '--scope', 'drawings', '--output', 'json'], { ...common, stdout: loginOut.stream })
  assert.deepEqual(requested, [{ dev: false, scope: 'drawings' }])
  assert.equal(JSON.parse(loginOut.text()).source, 'mac-drawings')

  const listOut = capture()
  await run(['--url', MAC_ENDPOINT, 'drawings', 'list', '--output', 'json'], { ...common, stdout: listOut.stream })
  const listCall = mock.calls.find(c => c.name === 'list_drawings')
  assert.equal(listCall.token, 'wao_workspace_' + '9'.repeat(43))

  const statusOut = capture()
  await run(['--url', MAC_ENDPOINT, 'auth', 'status', '--scope', 'drawings', '--output', 'json'], { ...common, stdout: statusOut.stream })
  assert.equal(JSON.parse(statusOut.text()).drawingsTools.length, 5)

  const logoutOut = capture()
  await run(['auth', 'logout', '--scope', 'drawings'], { ...common, stdout: logoutOut.stream })
  assert.equal(removed[0].scope, 'drawings')
  assert.match(logoutOut.text(), /画板专用凭据/)
})
