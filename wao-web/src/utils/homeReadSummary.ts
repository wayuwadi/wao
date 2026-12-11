const KEY_PREFIX = 'wao-home-summary-v1:'
const MAX_AGE = 24 * 60 * 60_000
type Section = 'codex' | 'agy' | 'tianren'
type Values = Record<string, string>

export function readHomeSummary(section: Section, owner: string): Values {
  if (!owner) return {}
  try {
    const entry = JSON.parse(localStorage.getItem(KEY_PREFIX + section) || 'null')
    if (entry?.owner !== owner || !Number.isFinite(entry.updatedAt) ||
        entry.updatedAt > Date.now() || Date.now() - entry.updatedAt >= MAX_AGE ||
        !entry.values || typeof entry.values !== 'object') return {}
    return Object.fromEntries(Object.entries(entry.values)
      .filter(([, value]) => typeof value === 'string' && value.length <= 80)) as Values
  } catch {
    return {}
  }
}

export function saveHomeSummary(section: Section, owner: string, values: Values) {
  if (!owner) return
  try {
    localStorage.setItem(KEY_PREFIX + section, JSON.stringify({ owner, updatedAt: Date.now(), values }))
  } catch { /* The live request can still be displayed without local storage. */ }
}

export function clearHomeSummaries(section?: Section) {
  try {
    for (const key of section ? [section] : ['codex', 'agy', 'tianren']) localStorage.removeItem(KEY_PREFIX + key)
  } catch { /* The next account also checks the owner before reading. */ }
}
