import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import { edgeBootstrapHtml } from './edge-build.mjs'

const sha = 'a'.repeat(40)
const origin = 'https://wao.wayuwa.cn'
const node = 'https://linux2.wayuwa.cn:9443'
const path = `/releases/${sha}/assets/app.js`
const asset = new TextEncoder().encode('export const value = 42')
const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', asset)).toString('hex')
const manifest = { release: sha, files: { 'assets/app.js': { size: asset.length, sha256: digest } } }
const config = { schema: 1, enabled: true, staticEnabled: true, forceCloud: false, allowedReleases: [sha], nodes: [{ origin: node, enabled: true }] }

function privateMediaHarness(extra = {}) {
  let account = 'account-a'
  const h = harness({
    config: { ...config, apiEnabled: true, mediaEnabled: true, forceCloud: false }, ...extra,
    respond: async (url, options) => {
      const custom = await extra.respond?.(url, options)
      if (custom) return custom
      if (url === '/api/edge/csrf') return Response.json({ data: { csrf: account } })
      if (url === '/api/edge/tickets') return Response.json({ data: { ticket: 'single-use' } })
      if (/\/api\/edge\/(ready|exchange|session)$/.test(url)) return Response.json({ data: {} })
      if (url === node + '/api/files/sample/download') return new Response(account, {
        headers: { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename=test.txt', 'Set-Cookie': 'do-not-forward' },
      })
    },
  })
  return { ...h, switchAccount: value => { account = value } }
}

test('private downloads get fresh root authority per request and never cache identity or cookies', async () => {
  const h = privateMediaHarness()
  const first = await h.request(origin + '/api/files/sample/download')
  assert.equal(await first.text(), 'account-a')
  assert.equal(first.headers.get('cache-control'), 'private, no-store')
  assert.equal(first.headers.get('set-cookie'), null)
  assert.match(first.headers.get('content-disposition'), /^attachment/)
  h.switchAccount('account-b')
  assert.equal(await (await h.request(origin + '/api/files/sample/download')).text(), 'account-b')
  const tickets = h.calls.filter(call => call.url === '/api/edge/tickets')
  assert.equal(tickets.length, 2)
  assert.equal(tickets[1].options.headers['X-WAO-CSRF'], 'account-b')
  assert.equal(h.calls.filter(call => call.url === origin + '/api/files/sample/download').length, 0)
})

test('private auth rejection stops immediately; ticket URLs and media writes stay untouched', async () => {
  const h = privateMediaHarness({ respond: url => url === '/api/edge/csrf' ? new Response('', { status: 401 }) : null })
  const response = await h.request(origin + '/api/files/sample/download')
  assert.equal(response.status, 401)
  assert.equal(h.calls.filter(call => call.url.startsWith(node) && !call.url.endsWith('/ready')).length, 0)
  assert.equal(h.request(origin + '/api/files/sample/download?ticket=one'), undefined)
  assert.equal(h.request(origin + '/api/files/sample/download', { method: 'POST' }), undefined)
})

test('media ranges preserve status and range headers without forwarding cookies', async () => {
  const h = privateMediaHarness({ respond: (url, options) => {
    if (!url.endsWith('/stream')) return null
    assert.equal(options.headers.get('range'), 'bytes=2-4')
    return new Response('234', { status: 206, headers: { 'Content-Type': 'video/mp4',
      'Content-Range': 'bytes 2-4/10', 'Accept-Ranges': 'bytes', 'Content-Length': '3', 'Set-Cookie': 'private' } })
  } })
  const response = await h.request(origin + '/api/files/sample/stream', { headers: { Range: 'bytes=2-4' }, destination: 'video' })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(await response.text(), '234')
})

test('unsafe inline downloads fall back once; body failures after headers never replay', async () => {
  const unsafe = privateMediaHarness({ respond: url => url === node + '/api/files/sample/download'
    ? new Response('<script>bad</script>', { headers: { 'Content-Type': 'text/html' } }) : null })
  assert.equal(await (await unsafe.request(origin + '/api/files/sample/download')).text(), 'cloud same release')
  assert.equal(unsafe.calls.filter(call => call.url === origin + '/api/files/sample/download').length, 1)
  const broken = privateMediaHarness({ respond: url => url === node + '/api/files/sample/download'
    ? new Response(new ReadableStream({ pull(controller) { controller.error(new Error('lost stream')) } }),
      { headers: { 'Content-Disposition': 'attachment; filename=test.txt' } }) : null })
  const response = await broken.request(origin + '/api/files/sample/download')
  await assert.rejects(response.text(), /lost stream/)
  assert.equal(broken.calls.filter(call => call.url === origin + '/api/files/sample/download').length, 0)
})

function harness(overrides = {}) {
  const listeners = new Map()
  const calls = []
  const self = { clients: { get: async () => overrides.previous }, location: { origin }, addEventListener: (name, fn) => listeners.set(name, fn) }
  const fetch = async (input, options) => {
    const url = typeof input === 'string' ? input : input.url
    calls.push({ url, options })
    if (url === '/_edge/routing.json') return Response.json(overrides.config || config)
    if (url.endsWith('/release-manifest.json')) return Response.json(overrides.manifest || manifest)
    if (overrides.respond) {
      const response = await overrides.respond(url, options)
      if (response) return response
    }
    if (url.startsWith(node)) {
      if (overrides.nodeFailure) throw new Error('Network unavailable')
      return new Response(overrides.corrupt ? 'wrong' : (overrides.body ?? asset), { headers: { 'content-type': overrides.contentType || 'text/javascript', 'set-cookie': 'must-not-forward' } })
    }
    return new Response('cloud same release', { headers: { 'content-type': 'text/javascript' } })
  }
  vm.runInNewContext(readFileSync(new URL('../public/edge-static-worker.js', import.meta.url), 'utf8'),
    { self, fetch, caches: overrides.caches, URL, Response, Headers, ReadableStream, Uint8Array, TextDecoder, AbortController, AbortSignal, crypto: webcrypto, setTimeout, clearTimeout })
  return {
    calls,
    request(url = origin + path, options = {}) {
      let pending
      const request = new Request(url, options)
      if (options.destination) Object.defineProperty(request, 'destination', { value: options.destination })
      if (options.drawingReload || options.coldNavigation) Object.defineProperty(request, 'mode', { value: 'navigate' })
      listeners.get('fetch')({ request, replacesClientId: options.drawingReload ? 'previous' : '', respondWith(value) { pending = value } })
      return pending
    },
  }
}

test('public asset goes directly to a node without cookies and retains same-origin relative imports', async () => {
  const h = harness()
  const response = await h.request()
  assert.equal(await response.text(), new TextDecoder().decode(asset))
  assert.equal(response.url, '')
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(response.headers.get('x-wao-static-route'), 'linux2.wayuwa.cn')
  assert.equal(h.calls.at(-1).options.credentials, 'omit')
})

test('public in-page images route anonymously while the original URL remains unchanged', async () => {
  const h = harness({ config: { ...config, publicImagesEnabled: true }, contentType: 'image/png' })
  const response = await h.request(origin + '/api/images/img123/raw', { destination: 'image' })
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), asset)
  assert.equal(response.headers.get('x-wao-image-route'), 'linux2.wayuwa.cn')
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(response.url, '')
  assert.equal(h.calls.at(-1).options.credentials, 'omit')
})

test('image rollout defaults off; private files, navigation, query tickets and uploads stay untouched', async () => {
  const h = harness()
  const image = origin + '/api/images/img123/raw'
  assert.equal(await (await h.request(image, { destination: 'image' })).text(), 'cloud same release')
  assert.equal(h.calls.some(c => c.url.startsWith(node)), false)
  for (const [url, options] of [[image, {}], [image, { destination: 'document' }],
    [origin + '/api/files/file123/download', { destination: 'image' }],
    [image + '?ticket=private', { destination: 'image' }],
    [image, { destination: 'image', method: 'POST', body: 'upload' }],
    [image, { destination: 'image', headers: { Range: 'bytes=0-10' } }]]) {
    assert.equal(h.request(url, options), undefined)
  }
})

test('image network failure, HTML response, empty or oversized body fall back exactly once', async () => {
  for (const change of [{ nodeFailure: true }, { contentType: 'text/html' }, { body: '' },
    { body: new Uint8Array(10 * 1024 * 1024 + 1) }]) {
    const h = harness({ config: { ...config, publicImagesEnabled: true }, contentType: 'image/png', ...change })
    const url = origin + '/api/images/img123/raw'
    assert.equal(await (await h.request(url, { destination: 'image' })).text(), 'cloud same release')
    assert.equal(h.calls.filter(c => c.url === url).length, 1)
  }
})

test('network failure, corrupt bytes and wrong release fall back to the exact original request', async () => {
  for (const options of [{ nodeFailure: true }, { corrupt: true }, { manifest: { ...manifest, release: 'b'.repeat(40) } }]) {
    const h = harness(options)
    assert.equal(await (await h.request()).text(), 'cloud same release')
    assert.equal(h.calls.at(-1).url, origin + path)
  }
})

test('force-cloud, disabled node, unknown release and untrusted origin never contact a node', async () => {
  for (const change of [{ forceCloud: true }, { enabled: false }, { staticEnabled: false }, { allowedReleases: [] },
    { nodes: [{ origin: 'https://attacker.invalid', enabled: true }] }, { nodes: [{ origin: node, enabled: false }] }]) {
    const h = harness({ config: { ...config, ...change } })
    assert.equal(await (await h.request()).text(), 'cloud same release')
    assert.equal(h.calls.length, 2)
  }
})

test('API, navigation, credentials in queries, range and writes are never intercepted or retried', () => {
  const h = harness()
  for (const [url, options] of [[origin + '/api/tasks', {}], [origin + '/tasks', {}],
    [origin + path + '?ticket=private', {}], [origin + path, { method: 'POST', body: 'change' }],
    [origin + path, { headers: { Range: 'bytes=0-10' } }], [node + path, {}]]) {
    assert.equal(h.request(url, options), undefined)
  }
  assert.equal(h.calls.length, 0)
})

test('failed node is cooled down and not retried for each chunk', async () => {
  const h = harness({ nodeFailure: true })
  await h.request()
  const count = h.calls.filter((c) => c.url.startsWith(node)).length
  await h.request()
  assert.equal(h.calls.filter((c) => c.url.startsWith(node)).length, count)
})

test('build loader delays entry and styles while preserving main-site icons', () => {
  const html = `<html><link rel="icon" href="/releases/${sha}/brand/icon.png"><script type="module" crossorigin src="/releases/${sha}/assets/app.js"></script><link rel="modulepreload" href="/releases/${sha}/assets/dep.js"><link rel="stylesheet" crossorigin href="/releases/${sha}/assets/app.css"></html>`
  const output = edgeBootstrapHtml(html)
  assert.match(output, /src="\/edge-bootstrap.js"/)
  assert.match(output, /href="\/brand\/icon.png"/)
  assert.doesNotMatch(output, /rel="(?:stylesheet|modulepreload)"/)
  assert.match(output, /data-styles="\[&quot;\/releases\//)
  assert.throws(() => edgeBootstrapHtml('<script type="module" src="/assets/unversioned.js"></script>'))
})

test('an unresponsive connection aborts early while a responding slow body keeps its download budget', async () => {
  const source = readFileSync(new URL('../public/edge-static-worker.js', import.meta.url), 'utf8')
  const delays = []
  const context = {
    self: { addEventListener() {} }, AbortController, Uint8Array,
    setTimeout: (fn, ms) => { delays.push(ms); return setTimeout(fn, ms / 100) }, clearTimeout,
    fetch: (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')))),
  }
  const bounded = vm.runInNewContext(source + '\n;boundedFetch', context)
  await assert.rejects(bounded('https://node.invalid/asset', {}, 12000), /aborted/)
  assert.equal(delays[0], 1500)
  context.fetch = async () => new Response(new ReadableStream({
    start(controller) { setTimeout(() => { controller.enqueue(new Uint8Array([42])); controller.close() }, 35) },
  }))
  delays.length = 0
  const result = await bounded('https://node.invalid/asset', {}, 12000)
  assert.equal(result.bytes[0], 42)
  assert.equal(delays[0], 1500)
  assert.ok(delays[1] > 10000)
})

test('草图原页刷新断线保留当前页面，成功响应与权限拒绝正常送达', async () => {
  const url = origin + '/drawings?drawing=first'
  for (const status of [200, 403, 503, 0]) {
    const h = harness({ previous: { url }, respond: () => {
      if (!status) throw new TypeError('Failed to fetch')
      return new Response('', { status })
    } })
    assert.equal((await h.request(url, { drawingReload: true })).status, [0, 503].includes(status) ? 204 : status)
    assert.equal(h.request(origin + '/todo', { drawingReload: true }), undefined)
  }
  const h = harness({ previous: { url }, respond: () => new Response('', { status: 503 }) })
  assert.equal((await h.request(origin + '/drawings?drawing=other', { drawingReload: true })).status, 503)
})

test('离线冷启动可以打开预装的阅读器，服务端拒绝访问时仍传递真实响应', async () => {
  const cached = new Response('offline reader')
  for (const status of [403, 404, 503]) {
    const h = harness({ caches: { match: async () => cached }, respond: () => new Response('origin', { status }) })
    const response = await h.request(origin + '/drawings', { coldNavigation: true })
    assert.equal(await response.clone().text(), status === 503 ? 'offline reader' : 'origin')
    assert.equal(response.status, status === 503 ? 200 : status)
    assert.equal(h.request(origin + '/vault', { coldNavigation: true }), undefined)
  }
})

test('anonymous drawing paints before the app and removes the preview on link change', async () => {
  const source = readFileSync(new URL('../src/api/drawingFirstPaint.js', import.meta.url), 'utf8')
  const handlers = new Map()
  let mounted = false
  const ctx = new Proxy({}, { get: () => () => {} })
  const canvas = { style: {}, setAttribute() {}, getContext: () => ctx, remove() { mounted = false } }
  const window = {
    addEventListener: (name, handler) => handlers.set(name, handler),
    removeEventListener: name => handlers.delete(name),
  }
  const token = 'ds_' + 'b'.repeat(43)
  const context = { window, AbortController, innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2,
    location: { pathname: '/s/drawing', hash: '#' + token }, setTimeout() {}, clearTimeout() {},
    document: { createElement: () => canvas, getElementById: () => ({ append() { mounted = true } }) },
    fetch: async (url, opts) => {
      assert.equal(url, '/api/share/drawings/current?knownRevision=0&preview=true')
      assert.equal(opts.credentials, 'omit')
      assert.equal(opts.headers['X-Drawing-Share-Token'], token)
      return { ok: true, json: async () => ({ code: 0, data: { scene: {
        elements: [{ type: 'rectangle', x: 0, y: 0, width: 18, height: 30 }],
      } } }) }
    } }
  vm.runInNewContext(source, context)
  await window.waoFirstDrawing.result
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mounted, true)
  handlers.get('hashchange')()
  assert.equal(mounted, false)
  assert.equal(window.waoFirstDrawing, undefined)
})

test('embedded /drawio/ runtime assets cache offline by pathname and reject invalid or poisoned responses', async () => {
  const stores = new Map()
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map())
      const map = stores.get(name)
      return {
        async match(key) { return map.get(key)?.clone() },
        async put(key, resp) { map.set(key, resp.clone()) },
      }
    },
    async keys() { return [...stores.keys()] },
    async delete(name) { return stores.delete(name) },
  }

  let offline = false
  let poisoned = false
  const h = harness({
    caches,
    respond: async (url) => {
      if (offline) throw new TypeError('Failed to fetch')
      if (url.endsWith('/drawio/index.html')) {
        return new Response('<html>drawio</html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      }
      if (url.endsWith('/drawio/js/app.min.js')) {
        if (poisoned) return new Response('<html>SPA fallback</html>', { headers: { 'Content-Type': 'text/html' } })
        return new Response('window.App={};', { headers: { 'Content-Type': 'application/javascript' } })
      }
      return null
    },
  })

  // 1. Versioned release /releases/<sha>/drawio/index.html ignores query params and serves from cache offline
  const firstHtml = await h.request(`${origin}/releases/${sha}/drawio/index.html?embed=1&dark=0&_r=0`)
  assert.equal(await firstHtml.text(), '<html>drawio</html>')
  offline = true
  const offlineHtml = await h.request(`${origin}/releases/${sha}/drawio/index.html?embed=1&dark=1&_r=2`)
  assert.equal(await offlineHtml.text(), '<html>drawio</html>')

  // 2. Unversioned /drawio/js/app.min.js caches on success and falls back to cache when offline
  offline = false
  const firstJs = await h.request(`${origin}/drawio/js/app.min.js`)
  assert.equal(await firstJs.text(), 'window.App={};')
  offline = true
  const offlineJs = await h.request(`${origin}/drawio/js/app.min.js`)
  assert.equal(await offlineJs.text(), 'window.App={};')

  // 3. SPA HTML fallback is never poisoned into cache; unsafe traversal/POST/Range stay untouched
  offline = false
  poisoned = true
  stores.clear()
  const badJs = await h.request(`${origin}/drawio/js/app.min.js`)
  assert.equal(await badJs.text(), '<html>SPA fallback</html>')
  assert.equal(stores.get('wao-drawio-runtime-v1-root')?.size ?? 0, 0)
  for (const [url, options] of [
    [`${origin}/drawio/../secret.txt`, {}],
    [`${origin}/drawio/js/app.min.js`, { method: 'POST', body: 'x' }],
    [`${origin}/drawio/js/app.min.js`, { headers: { Range: 'bytes=0-5' } }],
  ]) {
    assert.equal(h.request(url, options), undefined)
  }
})
