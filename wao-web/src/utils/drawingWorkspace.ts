// Each browser tab keeps its own workspace across reloads. A new window can
// resume the last workspace saved by the same account and member.
export function drawingWorkspace(account: string | undefined, member: string) {
  const key = 'wao:drawing-tabs:' + JSON.stringify([account, member])
  const legacy = 'wao:last-drawing:' + member
  function read() {
    try {
      const raw = sessionStorage.getItem(key) ?? localStorage.getItem(key)
      if (raw) {
        const value = JSON.parse(raw)
        if (Array.isArray(value.ids)) {
          const ids = [...new Set<string>(value.ids.filter((id: unknown) => typeof id === 'string' && id))]
          return { ids, legacy: false, active: ids.includes(value.active) ? String(value.active) : ids[0] ?? '' }
        }
      }
      const active = localStorage.getItem(legacy) ?? ''
      return { ids: active ? [active] : [], active, legacy: !!active }
    } catch { return { ids: [] as string[], active: '', legacy: false } }
  }
  function write(ids: string[], active: string) {
    const raw = JSON.stringify({ ids, active })
    try { sessionStorage.setItem(key, raw) } catch { /* optional window state */ }
    try {
      localStorage.setItem(key, raw)
      localStorage.removeItem(legacy)
    } catch { /* storage is optional */ }
  }
  return { read, write }
}
