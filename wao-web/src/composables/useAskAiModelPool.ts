import { computed, ref } from 'vue'
import {
  fetchAskAiModels,
  refreshAskAiModels,
  type AskAiModelCatalog,
  type AskAiModelOption,
} from '@/api/askAiModels'

export const ASK_AI_MODEL_STORAGE_KEY = 'wao-ask-ai-model-v1'
export const AUTO_ASK_AI_MODEL = 'auto'

function readStoredModel(): string {
  try {
    const raw = localStorage.getItem(ASK_AI_MODEL_STORAGE_KEY)?.trim()
    return raw || AUTO_ASK_AI_MODEL
  } catch {
    return AUTO_ASK_AI_MODEL
  }
}

function writeStoredModel(value: string) {
  try {
    if (!value || value === AUTO_ASK_AI_MODEL) {
      localStorage.setItem(ASK_AI_MODEL_STORAGE_KEY, AUTO_ASK_AI_MODEL)
    } else {
      localStorage.setItem(ASK_AI_MODEL_STORAGE_KEY, value)
    }
  } catch {
    /* 浏览器禁用 localStorage 时仅保留内存偏好 */
  }
}

const selectedModel = ref<string>(readStoredModel())
const catalog = ref<AskAiModelCatalog | null>(null)
const loading = ref(false)
const refreshing = ref(false)
const error = ref('')
let inFlight: Promise<AskAiModelCatalog | null> | null = null

export function formatAskAiCooldown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '即将恢复'
  if (seconds < 60) return `${Math.ceil(seconds)}秒`
  const mins = Math.ceil(seconds / 60)
  return `${mins}分钟`
}

function reconcileSelection(nextCatalog: AskAiModelCatalog | null) {
  if (!nextCatalog || !nextCatalog.groups.length) return
  const current = selectedModel.value
  if (!current || current === AUTO_ASK_AI_MODEL) return
  const exists = nextCatalog.groups.some((g) => g.models.some((m) => m.key === current))
  if (!exists) {
    selectedModel.value = AUTO_ASK_AI_MODEL
    writeStoredModel(AUTO_ASK_AI_MODEL)
  }
}

export function useAskAiModelPool() {
  const allModels = computed<AskAiModelOption[]>(() =>
    (catalog.value?.groups ?? []).flatMap((group) => group.models),
  )

  const selectedOption = computed<AskAiModelOption | null>(() => {
    if (!selectedModel.value || selectedModel.value === AUTO_ASK_AI_MODEL) return null
    return allModels.value.find((m) => m.key === selectedModel.value) ?? null
  })

  const selectedLabel = computed(() => {
    if (!selectedModel.value || selectedModel.value === AUTO_ASK_AI_MODEL) return '自动优选'
    if (selectedOption.value) return selectedOption.value.label
    const colon = selectedModel.value.indexOf(':')
    return colon > 0 ? selectedModel.value.slice(colon + 1) : selectedModel.value
  })

  const availableCount = computed(() => allModels.value.filter((m) => m.available).length)
  const totalCount = computed(() => allModels.value.length)

  function selectModel(key: string) {
    const normalized = key?.trim() || AUTO_ASK_AI_MODEL
    selectedModel.value = normalized
    writeStoredModel(normalized)
  }

  async function loadModels(forceRefresh = false): Promise<AskAiModelCatalog | null> {
    if (!forceRefresh && inFlight) return inFlight
    if (forceRefresh) refreshing.value = true
    else loading.value = true
    error.value = ''
    const task = (forceRefresh ? refreshAskAiModels() : fetchAskAiModels())
      .then((data) => {
        catalog.value = data
        reconcileSelection(data)
        return data
      })
      .catch((cause) => {
        error.value = cause instanceof Error && cause.message ? cause.message : '无法读取可用模型列表，请稍后重试'
        return catalog.value
      })
      .finally(() => {
        loading.value = false
        refreshing.value = false
        if (inFlight === task) inFlight = null
      })
    if (!forceRefresh) inFlight = task
    return task
  }

  return {
    selectedModel,
    catalog,
    loading,
    refreshing,
    error,
    allModels,
    selectedOption,
    selectedLabel,
    availableCount,
    totalCount,
    selectModel,
    loadModels,
  }
}

/** 仅供单测重置模块级共享状态。 */
export function resetAskAiModelPoolForTests() {
  selectedModel.value = readStoredModel()
  catalog.value = null
  loading.value = false
  refreshing.value = false
  error.value = ''
  inFlight = null
}
