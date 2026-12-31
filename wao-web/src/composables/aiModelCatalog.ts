import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { fetchCodexModels, type CodexModelCatalog } from '@/api/codexModels'

/** 目录刷新只校验已选能力，不替换成员草稿里的模型和深度。 */
export function useAiModelCatalog(
  draft: Ref<{ model: string; reasoningEffort: string } | null>,
  allowDefault = false,
) {
  const catalog = ref<CodexModelCatalog | null>(null),
    catalogError = ref(''),
    catalogLoading = ref(false)
  let generation = 0,
    interval: ReturnType<typeof setInterval> | undefined,
    windowBlurred = false
  const selectedModel = computed(() =>
    catalog.value?.models.find((item) => item.id === (draft.value?.model || 'gpt-6-astra')),
  )
  const selectedEfforts = computed(() => selectedModel.value?.reasoningEfforts || [])
  const validationError = computed(() => {
    if (!draft.value) return ''
    if (!draft.value.model && !allowDefault) return '请选择处理模型'
    if (catalogError.value && !catalog.value)
      return '模型目录暂不可读取，已有选择保留；请刷新目录后保存'
    if (!catalog.value) return '正在确认模型目录，请稍后保存'
    if (!selectedModel.value)
      return '模型目录中找不到已选模型，已有选择保留；请刷新目录或明确选择可用模型'
    if (!selectedEfforts.value.includes(draft.value.reasoningEffort))
      return '当前模型不支持所选思考深度，请重新选择'
    return ''
  })
  async function loadModels() {
    const ticket = ++generation
    catalogLoading.value = true
    catalogError.value = ''
    try {
      const value = await fetchCodexModels()
      if (ticket === generation) catalog.value = value
    } catch {
      if (ticket === generation) catalogError.value = '模型目录暂不可读取，已有选择保留'
    } finally {
      if (ticket === generation) catalogLoading.value = false
    }
  }
  function reset() {
    generation++
    catalog.value = null
    catalogError.value = ''
    void loadModels()
  }
  const isPageHidden = () =>
    typeof document !== 'undefined' && (document.visibilityState === 'hidden' || document.hidden)
  const stopInterval = () => {
    if (interval !== undefined) {
      clearInterval(interval)
      interval = undefined
    }
  }
  const startInterval = () => {
    if (interval !== undefined || isPageHidden() || windowBlurred) return
    interval = setInterval(() => {
      if (isPageHidden() || windowBlurred) {
        stopInterval()
        return
      }
      void loadModels()
    }, 60_000)
  }
  const onWindowBlur = () => {
    windowBlurred = true
    stopInterval()
  }
  const onWindowFocus = () => {
    windowBlurred = false
    if (!isPageHidden()) startInterval()
  }
  const onVisibilityChange = () => {
    if (isPageHidden()) {
      stopInterval()
      return
    }
    if (!windowBlurred) {
      void loadModels()
      startInterval()
    }
  }
  onMounted(() => {
    if (!isPageHidden()) void loadModels()
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    startInterval()
  })
  onBeforeUnmount(() => {
    generation++
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    stopInterval()
  })
  return {
    catalog,
    catalogError,
    catalogLoading,
    selectedEfforts,
    validationError,
    loadModels,
    reset,
  }
}
