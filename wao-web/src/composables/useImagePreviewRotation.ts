import { computed, onBeforeUnmount, onMounted, ref, watch, type CSSProperties, type Ref } from 'vue'
import {
  buildPreviewTransform,
  isQuarterTurn,
  measureImageRotatedFitScale,
  stepRotation,
  type PreviewRotation,
} from '@/utils/imagePreviewTransform'

export interface UseImagePreviewRotationOptions {
  container: Ref<HTMLElement | null | undefined>
  image: Ref<HTMLImageElement | null | undefined>
  padX?: number | ((el: HTMLElement) => number)
  padY?: number | ((el: HTMLElement) => number)
}

function resolvePad(
  pad: number | ((el: HTMLElement) => number) | undefined,
  el: HTMLElement,
): number {
  if (typeof pad === 'function') return pad(el)
  return pad ?? 0
}

export function useImagePreviewRotation(options: UseImagePreviewRotationOptions) {
  const rotation = ref<PreviewRotation>(0)
  const fitScale = ref(1)

  function syncFitScale() {
    if (!isQuarterTurn(rotation.value)) {
      fitScale.value = 1
      return
    }
    const container = options.container.value
    const image = options.image.value
    if (!container || !image) {
      fitScale.value = 1
      return
    }
    const availableWidth = Math.max(1, container.clientWidth - resolvePad(options.padX, container))
    const availableHeight = Math.max(1, container.clientHeight - resolvePad(options.padY, container))
    fitScale.value = measureImageRotatedFitScale(
      image,
      availableWidth,
      availableHeight,
      rotation.value,
    )
  }

  function rotate(delta: number) {
    rotation.value = stepRotation(rotation.value, delta)
    syncFitScale()
  }

  function resetRotation() {
    rotation.value = 0
    fitScale.value = 1
  }

  const imageTransform = computed(() =>
    buildPreviewTransform({ fitScale: fitScale.value, rotation: rotation.value }),
  )

  const imageStyle = computed<CSSProperties | undefined>(() =>
    imageTransform.value ? { transform: imageTransform.value } : undefined,
  )

  function onResize() {
    if (isQuarterTurn(rotation.value)) syncFitScale()
  }

  let observer: ResizeObserver | undefined
  watch(
    options.container,
    (el) => {
      observer?.disconnect()
      observer = undefined
      if (el && typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(onResize)
        observer.observe(el)
      }
      if (el && isQuarterTurn(rotation.value)) syncFitScale()
    },
    { immediate: true },
  )

  onMounted(() => {
    window.addEventListener('resize', onResize)
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = undefined
    window.removeEventListener('resize', onResize)
  })

  return {
    rotation,
    fitScale,
    syncFitScale,
    rotate,
    resetRotation,
    imageTransform,
    imageStyle,
  }
}
