import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import {
  deleteWeReadBinding,
  fetchWeReadBinding,
  fetchWeReadOverview,
  importToWeRead,
  saveWeReadBinding,
  type SaveWeReadBindingPayload,
  type WeReadBinding,
  type WeReadImportSourceType,
  type WeReadOverview,
} from '@/api/weread'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'

export const useWeReadStore = defineStore('weread', () => {
  const session = useSessionStore()
  const binding = ref<WeReadBinding | null>(null)
  const bindingLoaded = ref(false)
  const bindingLoading = ref(false)
  const bindingError = ref('')
  const overview = ref<WeReadOverview | null>(null)
  const overviewLoading = ref(false)
  const overviewError = ref('')
  const importingKey = ref('')
  const cooldownUntil = ref(0)
  const pendingFocusBookId = ref<string | null>(null)
  const pendingFocusVersion = ref(0)
  let generation = 0

  const bound = computed(() => Boolean(binding.value?.bound))
  const keyHint = computed(() => binding.value?.keyHint ?? '')
  const shareReadingEnabled = computed(() => binding.value?.shareReadingEnabled ?? true)

  function requestFocusNotes(bookId?: string | null) {
    pendingFocusBookId.value = (bookId || '').trim()
    pendingFocusVersion.value += 1
  }

  function consumeFocusNotes(): string | null {
    const id = pendingFocusBookId.value
    pendingFocusBookId.value = null
    return id
  }

  function reset() {
    generation++
    binding.value = null
    bindingLoaded.value = false
    bindingLoading.value = false
    bindingError.value = ''
    overview.value = null
    overviewLoading.value = false
    overviewError.value = ''
    importingKey.value = ''
    cooldownUntil.value = 0
    pendingFocusBookId.value = null
  }

  watch(
    () => session.readOwner,
    () => {
      reset()
    },
    { flush: 'sync' },
  )

  async function loadBinding(force = false): Promise<WeReadBinding | null> {
    if (!session.readOwner) return null
    if (bindingLoaded.value && !force) return binding.value
    if (bindingLoading.value) return binding.value
    const req = generation
    bindingLoading.value = true
    bindingError.value = ''
    try {
      const result = await fetchWeReadBinding()
      if (req !== generation) return null
      binding.value = result
      bindingLoaded.value = true
      return result
    } catch (cause) {
      if (req !== generation) return null
      bindingError.value = cause instanceof Error ? cause.message : '读取微信读书绑定状态失败'
      return null
    } finally {
      if (req === generation) bindingLoading.value = false
    }
  }

  async function saveBinding(payload: SaveWeReadBindingPayload): Promise<WeReadBinding> {
    const req = generation
    const updated = await saveWeReadBinding(payload)
    if (req === generation) {
      binding.value = updated
      bindingLoaded.value = true
      bindingError.value = ''
      if (payload.apiKey) {
        overview.value = null
        cooldownUntil.value = 0
      }
    }
    return updated
  }

  async function unbind(): Promise<void> {
    const req = generation
    await deleteWeReadBinding()
    if (req === generation) {
      binding.value = { bound: false, keyHint: null, shareReadingEnabled: true, lastSyncedAt: null }
      bindingLoaded.value = true
      overview.value = null
      overviewError.value = ''
      cooldownUntil.value = 0
    }
  }

  async function loadOverview(refresh = false): Promise<WeReadOverview | null> {
    if (!session.readOwner) return null
    if (!bindingLoaded.value) {
      await loadBinding()
    }
    if (!bound.value) {
      overview.value = null
      return null
    }
    if (overviewLoading.value) return overview.value
    const req = generation
    overviewLoading.value = true
    overviewError.value = ''
    try {
      const data = await fetchWeReadOverview(refresh)
      if (req !== generation) return null
      overview.value = data
      if (data.cooldownRemainingSec && data.cooldownRemainingSec > 0) {
        cooldownUntil.value = Date.now() + data.cooldownRemainingSec * 1000
      } else if (refresh && !data.stale) {
        cooldownUntil.value = Date.now() + 30_000
      }
      if (data.error) overviewError.value = data.error
      return data
    } catch (cause) {
      if (req !== generation) return null
      overviewError.value = cause instanceof Error ? cause.message : '拉取微信读书数据失败'
      return overview.value
    } finally {
      if (req === generation) overviewLoading.value = false
    }
  }

  async function sendToWeRead(sourceType: WeReadImportSourceType, sourceId: string): Promise<boolean> {
    const key = `${sourceType}:${sourceId}`
    if (importingKey.value) return false
    importingKey.value = key
    try {
      const res = await importToWeRead(sourceType, sourceId)
      toast(`已将《${res.title}》送到微信读书书架，打开微信读书即可听读划线`, 'ri-book-open-line')
      return true
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '送到微信读书失败，请稍后重试'
      toast(msg, 'ri-error-warning-line')
      return false
    } finally {
      if (importingKey.value === key) importingKey.value = ''
    }
  }

  return {
    binding,
    bindingLoaded,
    bindingLoading,
    bindingError,
    bound,
    keyHint,
    shareReadingEnabled,
    overview,
    overviewLoading,
    overviewError,
    importingKey,
    cooldownUntil,
    pendingFocusBookId,
    pendingFocusVersion,
    loadBinding,
    saveBinding,
    unbind,
    loadOverview,
    sendToWeRead,
    requestFocusNotes,
    consumeFocusNotes,
    reset,
  }
})
