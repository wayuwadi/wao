// Anonymous readers need neither the signed-in workspace nor its local draft migrations.
async function start() {
  if (location.pathname === '/s/drawing') {
    const view = import('./shareDrawingEntry')
    const { preloadDrawing } = await import('./api/publicDrawing')
    preloadDrawing()
    const { mountDrawing } = await view
    mountDrawing()
  } else await import('./main')
}
void start().catch(() => {
  if (document.getElementById('app')?.childElementCount) return
  const box = document.createElement('p')
  box.setAttribute('role', 'alert')
  box.textContent = '页面资源暂时无法加载，请稍后刷新重试。'
  document.body.append(box)
})
