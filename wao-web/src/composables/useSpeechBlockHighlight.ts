import { nextTick, onBeforeUnmount, watch, type Ref } from 'vue'
import { useSpeechReaderStore, type SpeechSourceType } from '@/stores/speechReader'
import { queryReadableBlocks } from '@/utils/speechSegments'

const ACTIVE_CLASS = 'wao-speech-active-block'

/**
 * 为知识库文档 / 小记阅读正文提供无侵入的当前朗读句/段落柔和高亮跟随。
 * 仅操作 DOM class，不修改 ProseMirror 文档状态或草稿。
 */
export function useSpeechBlockHighlight(options: {
  containerRef: Ref<HTMLElement | null>
  sourceType: SpeechSourceType
  sourceId: () => string
}) {
  const speech = useSpeechReaderStore()
  let highlightedEl: HTMLElement | null = null

  function clearHighlight() {
    if (highlightedEl) {
      highlightedEl.classList.remove(ACTIVE_CLASS)
      highlightedEl.removeAttribute('data-speech-active')
      highlightedEl = null
    }
  }

  function applyHighlight() {
    clearHighlight()
    const id = options.sourceId()
    if (!id || !speech.isReadingSource(options.sourceType, id)) return
    const blockIndex = speech.activeSegment?.blockIndex
    if (typeof blockIndex !== 'number' || blockIndex < 0) return
    const blocks = queryReadableBlocks(options.containerRef.value)
    const target = blocks[blockIndex]
    if (!target) return
    target.classList.add(ACTIVE_CLASS)
    target.setAttribute('data-speech-active', 'true')
    highlightedEl = target
    if (typeof target.scrollIntoView === 'function') {
      try {
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      } catch {
        target.scrollIntoView()
      }
    }
  }

  watch(
    () => [
      speech.active,
      speech.sourceType,
      speech.sourceId,
      speech.currentIndex,
      options.sourceId(),
    ],
    () => {
      void nextTick(applyHighlight)
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    clearHighlight()
  })

  return { clearHighlight, applyHighlight }
}
