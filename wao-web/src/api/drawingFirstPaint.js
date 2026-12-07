// Inlined in the versioned HTML so a first-time reader need not wait for JS chunks.
// Use canvas primitives only. No shared text, links or styles are parsed as markup.
;(() => {
  if (location.pathname !== '/s/drawing' || document.hidden) return
  const token = location.hash.slice(1)
  if (!/^ds_[A-Za-z0-9_-]{43}$/.test(token)) return
  const controller = new AbortController()
  const result = fetch('/api/share/drawings/current?knownRevision=0&preview=true', {
    signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', headers: { 'X-Drawing-Share-Token': token },
  }).then(async response => {
    if (!response.ok) throw Object.assign(new Error('无法读取草图'), { status: response.status })
    const body = await response.json()
    if (body.code !== 0 || !body.data) throw new Error('无法读取草图')
    return body.data
  })
  const pending = window.waoFirstDrawing = { token, controller, result }
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-label', '草图速览')
  const stop = () => {
    if (window.waoFirstDrawing === pending) {
      delete window.waoFirstDrawing
      controller.abort()
    }
    canvas.remove()
    window.removeEventListener('hashchange', stop)
    window.removeEventListener('pagehide', stop)
  }
  window.addEventListener('hashchange', stop)
  window.addEventListener('pagehide', stop)
  const timeout = setTimeout(() => controller.abort(), 30000)
  result.then(({ scene, expiresAt }) => {
    const lifetime = expiresAt ? Math.min(5000, Date.parse(expiresAt) - Date.now()) : 5000
    if (window.waoFirstDrawing !== pending || token !== location.hash.slice(1) || !(lifetime > 0)) return stop()
    setTimeout(stop, lifetime)
    const elements = scene?.elements
    if (!elements?.length) return
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
    for (const e of elements) {
      x = Math.min(x, e.x)
      y = Math.min(y, e.y)
      right = Math.max(right, e.x + e.width)
      bottom = Math.max(bottom, e.y + e.height)
    }
    const w = canvas.width = Math.min(4096, innerWidth * Math.min(2, devicePixelRatio))
    const h = canvas.height = Math.min(4096, innerHeight * Math.min(2, devicePixelRatio))
    const scale = 0.94 * Math.min(w / Math.max(1, right - x), h / Math.max(1, bottom - y))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = scene.appState?.viewBackgroundColor || '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.translate(w / 2, h / 2)
    ctx.scale(scale, scale)
    ctx.translate(-(right + x) / 2, -(bottom + y) / 2)
    const images = new Map()
    function draw() {
      for (const e of elements) {
        ctx.save()
        ctx.translate(e.x + e.width / 2, e.y + e.height / 2)
        ctx.rotate(e.angle || 0)
        ctx.translate(-e.width / 2, -e.height / 2)
        ctx.fillStyle = ctx.strokeStyle = e.strokeColor || '#222'
        ctx.lineWidth = e.strokeWidth || 1
        if (e.type === 'text') {
          ctx.font = Number(e.fontSize) + 'px sans-serif'
          String(e.text).split('\n').forEach((line, i) => ctx.fillText(line, 0, e.fontSize * (1 + i * (e.lineHeight || 1.25))))
        } else if (e.type === 'image') {
          const image = images.get(e.fileId)
          if (image?.naturalWidth) ctx.drawImage(image, 0, 0, e.width, e.height)
          else { ctx.fillStyle = '#e9ecf2'; ctx.fillRect(0, 0, e.width, e.height) }
        } else if (Array.isArray(e.points)) {
          ctx.beginPath()
          for (const p of e.points) ctx.lineTo(p[0], p[1])
          ctx.stroke()
        } else {
          ctx.fillStyle = e.backgroundColor || 'transparent'
          ctx.fillRect(0, 0, e.width, e.height)
          ctx.strokeRect(0, 0, e.width, e.height)
        }
        ctx.restore()
      }
    }
    draw()
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none'
    document.getElementById('app')?.append(canvas)
    for (const f of Object.values(scene.files || {})) {
      if (!/^data:image\/(png|jpeg|gif|webp|bmp|avif);base64,/i.test(f.dataURL)) continue
      const image = new Image()
      image.src = f.dataURL
      images.set(f.id, image)
    }
    Promise.allSettled([...images.values()].map(image => image.decode())).then(() => {
      if (canvas.isConnected) draw()
    })
  }).catch(stop).finally(() => clearTimeout(timeout))
})()
