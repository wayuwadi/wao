import { shallowRef, onMounted, onBeforeUnmount } from 'vue'

// 只使用本机英语语音，朗读时不发送词条。
export function useLookupVoice() {
  const voice = shallowRef<SpeechSynthesisVoice>()
  function voices() {
    voice.value = window.speechSynthesis
      ?.getVoices()
      .find((v) => v.localService && /^en[-_]/i.test(v.lang))
  }
  function pronounce(text: string) {
    if (!voice.value) return
    const speech = new SpeechSynthesisUtterance(text)
    speech.voice = voice.value
    speech.lang = voice.value.lang
    window.speechSynthesis.speak(speech)
  }
  onMounted(() => {
    voices()
    window.speechSynthesis?.addEventListener('voiceschanged', voices)
  })
  onBeforeUnmount(() => window.speechSynthesis?.removeEventListener('voiceschanged', voices))
  return { voice, pronounce }
}
