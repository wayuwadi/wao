import { shallowReactive } from 'vue'
import { readAccessDenied } from '@/utils/readRecovery'

interface ReadSnapshot<T> {
  data: T | undefined
  updatedAt: number
  pending: boolean
  error: string
}

export function createReadSnapshots<T>(identity: () => string, limit = 12) {
  const entries = shallowReactive(new Map<string, ReadSnapshot<T>>())
  const pending = new Map<string, Promise<void>>()

  function get(key: string) {
    return entries.get(key)
  }

  function set(key: string, entry: ReadSnapshot<T>) {
    entries.delete(key)
    entries.set(key, entry)
    if (entries.size > limit) entries.delete(entries.keys().next().value!)
  }

  function update(key: string, transform: (previous: T) => T) {
    const previous = get(key)
    if (previous?.data !== undefined) set(key, { ...previous, data: transform(previous.data) })
  }

  function invalidate(keep?: string) {
    pending.clear()
    const previous = keep ? get(keep) : undefined
    entries.clear()
    if (keep && previous) set(keep, { ...previous, updatedAt: 0, pending: false })
  }

  function read(key: string, fetch: () => Promise<T>, failure: string, maxAge = 0): Promise<void> {
    const owner = identity()
    if (!owner) return Promise.resolve()
    const inFlight = pending.get(key)
    if (inFlight) return inFlight
    const previous = get(key)
    if (previous?.data !== undefined && !previous.error && Date.now() - previous.updatedAt < maxAge)
      return Promise.resolve()

    set(key, { data: previous?.data, updatedAt: previous?.updatedAt ?? 0, pending: true, error: '' })
    const isCurrent = () => identity() === owner && pending.get(key) === request
    const request = Promise.resolve().then(async () => {
      if (!isCurrent()) return
      try {
        const data = await fetch()
        if (isCurrent()) set(key, { data, updatedAt: Date.now(), pending: false, error: '' })
      } catch (cause: unknown) {
        if (!isCurrent()) return
        if (readAccessDenied(cause)) invalidate()
        set(key, {
          data: get(key)?.data,
          updatedAt: previous?.updatedAt ?? 0,
          pending: false,
          error: cause instanceof Error && cause.message ? cause.message : failure,
        })
      }
    }).finally(() => {
      if (pending.get(key) === request) pending.delete(key)
    })
    pending.set(key, request)
    return request
  }
  return { get, read, update, invalidate }
}
