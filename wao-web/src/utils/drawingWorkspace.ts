// Each browser tab keeps its own workspace across reloads. A new window can
// resume the last workspace saved by the same account and member.
export function drawingWorkspace(account: string | undefined, member: string) {
  const key = 'wao:drawing-tabs:' + JSON.stringify([account, member])
  const legacy = 'wao:last-drawing:' + member
  function read() {
    try {
      const raw = window.waoDesktop
        ? localStorage.getItem(key) ?? sessionStorage.getItem(key)
        : sessionStorage.getItem(key) ?? localStorage.getItem(key)
      if (raw) {
        const value = JSON.parse(raw)
        if (Array.isArray(value.ids)) {
          const ids = [...new Set<string>(value.ids.filter((id: unknown) => typeof id === 'string' && id))]
          return {
            ids,
            legacy: false,
            active: ids.includes(value.active) ? String(value.active) : ids[0] ?? '',
            explicitEmpty: value.active === '',
          }
        }
      }
      const active = localStorage.getItem(legacy) ?? ''
      return { ids: active ? [active] : [], active, legacy: !!active, explicitEmpty: false }
    } catch { return { ids: [] as string[], active: '', legacy: false, explicitEmpty: false } }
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

const identityKey = 'wao:drawing-offline-owner'
export function setOfflineDrawingOwner(account?: string, member?: string) {
  try {
    if (account && member) localStorage.setItem(identityKey, JSON.stringify([account, member]))
    else localStorage.removeItem(identityKey)
  } catch { /* private browsing may disable persistent storage */ }
}

export function offlineDrawingOwner(): [string, string] | undefined {
  try {
    const pair = JSON.parse(localStorage.getItem(identityKey) ?? 'null')
    if (Array.isArray(pair) && pair.length === 2 && pair.every(v => typeof v === 'string' && v)) return [pair[0], pair[1]]
  } catch { /* no authorized local workspace */ }
}
