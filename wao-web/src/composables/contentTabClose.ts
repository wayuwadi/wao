import { inject, onBeforeUnmount, provide, type InjectionKey } from 'vue'
import { usePageVisibility } from './pageVisibility'

type CloseTab = () => boolean
const handlersKey: InjectionKey<Map<string, CloseTab>> = Symbol('content-tab-handlers')
export const pageKey: InjectionKey<string> = Symbol('content-tab-page')

/** Keep cached and floating editors separate, even when both have a selected tab. */
export function provideContentTabClose() {
  const handlers = new Map<string, CloseTab>()
  provide(handlersKey, handlers)
  return (key: string) => handlers.get(key)?.() ?? false
}

export function useContentTabClose(close: CloseTab) {
  const handlers = inject(handlersKey, null)
  if (!handlers) return
  const key = inject(pageKey, '')
  const visible = usePageVisibility()
  const handle = () => visible.value && close()
  handlers.set(key, handle)
  onBeforeUnmount(() => {
    if (handlers.get(key) === handle) handlers.delete(key)
  })
}
