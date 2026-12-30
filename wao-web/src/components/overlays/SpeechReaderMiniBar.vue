<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  formatSleepCountdown,
  formatSpeechRate,
  SLEEP_TIMER_OPTIONS,
  SPEECH_RATES,
  useSpeechReaderStore,
  type SleepTimerMinutes,
  type SpeechRate,
  type SpeechVoiceOption,
} from '@/stores/speechReader'
import WaoPopover from '@/components/ui/WaoPopover.vue'

const speech = useSpeechReaderStore()
const router = useRouter()

const controlsOpen = ref(false)
const voiceListOpen = ref(false)
const controlsBtnRef = ref<HTMLElement | null>(null)

const chineseVoices = computed(() => speech.voices.filter(v => v.isChinese))
const otherVoices = computed(() => speech.voices.filter(v => !v.isChinese))

const progressPercent = computed(() => `${Math.round(speech.progressRatio * 100)}%`)

const KNOWN_VOICE_LABELS: Array<[RegExp, string]> = [
  [/xiaoxiao/i, '晓晓 · 自然女声'],
  [/yunxi/i, '云希 · 自然男声'],
  [/yunyang/i, '云扬 · 沉稳男声'],
  [/xiaoyi/i, '晓伊 · 温和女声'],
  [/yunjian/i, '云健 · 朗润男声'],
  [/ting[\s-]*ting/i, '婷婷 · 清晰女声'],
  [/meijia/i, '美佳 · 柔和女声'],
  [/sinji/i, '善怡 · 温和女声'],
  [/yaoyao/i, '瑶瑶 · 清晰女声'],
  [/huihui/i, '慧慧 · 经典女声'],
  [/kangkang/i, '康康 · 经典男声'],
]

function formatVoiceDisplayName(voice: SpeechVoiceOption): string {
  const rawName = (voice.name || '').trim()
  for (const [pattern, friendly] of KNOWN_VOICE_LABELS) {
    if (pattern.test(rawName)) return friendly
  }
  const cleaned = rawName
    .replace(/^(?:Microsoft|Google|Apple)\s+/i, '')
    .replace(/\bOnline\s*\(Natural\)/gi, '')
    .replace(/\(Natural\)/gi, '')
    .replace(/\s*-\s*Chinese\s*\([^)]*\)/gi, '')
    .replace(/\s*\((?:zh[-_][A-Za-z]+|Chinese[^)]*)\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return cleaned || rawName || '系统默认中文语音'
}

function formatVoiceRegionTag(voice: SpeechVoiceOption): string {
  const lang = (voice.lang || '').toLowerCase()
  if (lang === 'zh-cn' || lang === 'zh_cn' || lang.startsWith('zh-hans')) return '普通话'
  if (lang === 'zh-hk' || lang.startsWith('zh-yue')) return '粤语'
  if (lang === 'zh-tw' || lang.startsWith('zh-hant')) return '国语'
  if (lang.startsWith('zh')) return '中文'
  return voice.lang || '其他'
}

const currentVoiceOption = computed<SpeechVoiceOption | null>(() => {
  if (!speech.voices.length) return null
  return speech.voices.find(v => v.voiceURI === speech.selectedVoiceURI) ?? speech.voices[0] ?? null
})

const currentVoiceDisplayName = computed(() =>
  currentVoiceOption.value ? formatVoiceDisplayName(currentVoiceOption.value) : '系统默认中文语音',
)

const currentVoiceRegion = computed(() =>
  currentVoiceOption.value ? formatVoiceRegionTag(currentVoiceOption.value) : '普通话',
)

const subtitleText = computed(() => {
  if (speech.isUnsupported) {
    return speech.unsupportedReason || '当前环境暂不支持语音朗读，已静音回退'
  }
  const seg = speech.activeSegment
  const indexText = `${speech.currentIndex + 1}/${speech.segments.length}`
  if (speech.status === 'ended') {
    return `朗读已完成（共 ${speech.segments.length} 段） · 点击重播`
  }
  if (!seg) return indexText
  const prefix = speech.status === 'paused' ? '已暂停' : '朗读中'
  const excerpt = seg.text.length > 44 ? `${seg.text.slice(0, 44)}…` : seg.text
  return `${prefix} ${indexText} · ${excerpt}`
})

const timerChipLabel = computed(() => {
  if (speech.sleepTimerMinutes === 0 || speech.sleepRemainingSec <= 0) return '定时'
  return formatSleepCountdown(speech.sleepRemainingSec)
})

function sleepLabel(mins: SleepTimerMinutes): string {
  return mins === 0 ? '关' : `${mins}分`
}

function closeControls() {
  controlsOpen.value = false
  voiceListOpen.value = false
}

function toggleControls() {
  if (!controlsOpen.value) {
    speech.refreshVoices()
    controlsOpen.value = true
  } else {
    closeControls()
  }
}

function toggleVoiceList() {
  if (!voiceListOpen.value) {
    speech.refreshVoices()
  }
  voiceListOpen.value = !voiceListOpen.value
}

function openSourceRoute() {
  if (!speech.sourceRoute) return
  void router.push(speech.sourceRoute)
}

function onPickVoice(voiceURI: string) {
  speech.setVoice(voiceURI)
  voiceListOpen.value = false
}

function onPickRate(nextRate: SpeechRate) {
  speech.setRate(nextRate)
}

function onPickSleep(mins: SleepTimerMinutes) {
  speech.setSleepTimer(mins)
}

onMounted(() => {
  speech.refreshVoices()
})
</script>

<template>
  <Teleport to="body">
    <aside
      v-if="speech.active"
      class="speech-mini-host"
      role="region"
      aria-label="语音朗读播放器"
      data-testid="speech-mini-bar"
    >
      <div class="speech-mini-bar" :class="{ 'is-unsupported': speech.isUnsupported }">
        <div class="speech-progress-track" aria-hidden="true">
          <div class="speech-progress-fill" :style="{ width: progressPercent }" />
        </div>

        <div class="speech-left">
          <button
            type="button"
            class="speech-play-btn"
            :aria-label="speech.isPlaying ? '暂停朗读' : '开始或继续朗读'"
            :title="speech.isPlaying ? '暂停朗读' : '开始朗读'"
            data-testid="speech-play-toggle"
            @click="speech.togglePlayPause()"
          >
            <i
              :class="
                speech.isUnsupported
                  ? 'ri-volume-mute-line'
                  : speech.isPlaying
                    ? 'ri-pause-fill'
                    : 'ri-play-fill'
              "
              aria-hidden="true"
            />
          </button>

          <div class="speech-step-group" role="group" aria-label="句段切换">
            <button
              type="button"
              class="speech-icon-btn"
              :disabled="!speech.canPrev"
              aria-label="上一句"
              title="上一句"
              data-testid="speech-prev-btn"
              @click="speech.prev()"
            >
              <i class="ri-skip-back-fill" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="speech-icon-btn"
              :disabled="!speech.canNext"
              aria-label="下一句"
              title="下一句"
              data-testid="speech-next-btn"
              @click="speech.next()"
            >
              <i class="ri-skip-forward-fill" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            class="speech-meta"
            :disabled="!speech.sourceRoute"
            :title="speech.sourceRoute ? `返回：${speech.sourceTitle}` : speech.sourceTitle"
            @click="openSourceRoute"
          >
            <span class="speech-title-row">
              <span class="speech-title">{{ speech.sourceTitle }}</span>
              <span v-if="speech.isUnsupported" class="speech-mute-badge" data-testid="speech-unsupported-badge">
                静音跟随
              </span>
            </span>
            <span class="speech-sub" data-testid="speech-subtitle">{{ subtitleText }}</span>
          </button>
        </div>

        <div class="speech-right">
          <button
            type="button"
            class="speech-pill-btn wao-tabular"
            :class="{ active: speech.rate !== 1.0 }"
            title="切换朗读倍速"
            aria-label="切换朗读倍速"
            data-testid="speech-rate-btn"
            @click="speech.cycleRate()"
          >
            {{ formatSpeechRate(speech.rate) }}
          </button>

          <button
            ref="controlsBtnRef"
            type="button"
            class="speech-pill-btn"
            :class="{ active: controlsOpen || speech.sleepTimerMinutes > 0 }"
            aria-haspopup="dialog"
            :aria-expanded="controlsOpen"
            aria-label="语音、倍速与定时关闭设置"
            title="语音、倍速与定时关闭"
            data-testid="speech-controls-trigger"
            @click="toggleControls"
          >
            <i class="ri-equalizer-line" aria-hidden="true" />
            <span class="wao-tabular">{{ speech.sleepTimerMinutes > 0 ? timerChipLabel : '语音·定时' }}</span>
          </button>

          <button
            type="button"
            class="speech-icon-btn speech-close-btn"
            aria-label="停止并关闭朗读播放器"
            title="停止并关闭"
            data-testid="speech-stop-btn"
            @click="closeControls(); speech.stop()"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>
      </div>

      <WaoPopover
        v-if="controlsOpen && controlsBtnRef"
        :anchor="controlsBtnRef"
        width="340px"
        :above="true"
        :offset="29"
        aria-label="语音朗读设置"
        data-testid="speech-controls-popover"
        @close="closeControls"
      >
        <div class="speech-pop">
          <div class="speech-pop-head">
            <strong class="speech-pop-title">语音朗读设置</strong>
            <span class="speech-pop-count wao-tabular">{{ speech.currentIndex + 1 }} / {{ speech.segments.length }} 段</span>
          </div>

          <section class="speech-pop-section">
            <div class="speech-pop-label">
              <i class="ri-voiceprint-line" aria-hidden="true" />
              <span>中文朗读语音</span>
            </div>
            <div v-if="speech.isUnsupported" class="speech-pop-fallback" role="status">
              {{ speech.unsupportedReason }}
            </div>
            <div v-else class="speech-voice-picker">
              <button
                type="button"
                class="speech-voice-trigger"
                :class="{ open: voiceListOpen }"
                :aria-expanded="voiceListOpen"
                aria-haspopup="listbox"
                data-testid="speech-voice-trigger"
                @click="toggleVoiceList"
              >
                <span class="speech-voice-trigger-name">{{ currentVoiceDisplayName }}</span>
                <span class="speech-voice-trigger-right">
                  <span class="speech-voice-region">{{ currentVoiceRegion }}</span>
                  <i
                    :class="voiceListOpen ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'"
                    aria-hidden="true"
                  />
                </span>
              </button>

              <div
                v-if="voiceListOpen"
                class="speech-voice-list"
                role="listbox"
                aria-label="选择朗读语音"
                data-testid="speech-voice-list"
              >
                <div v-if="!speech.voices.length" class="speech-voice-empty">
                  使用系统默认中文语音
                </div>
                <template v-else>
                  <div v-if="chineseVoices.length" class="speech-voice-group-label">推荐中文语音</div>
                  <button
                    v-for="v in chineseVoices"
                    :key="v.voiceURI"
                    type="button"
                    role="option"
                    class="speech-voice-option"
                    :class="{ active: speech.selectedVoiceURI === v.voiceURI }"
                    :aria-selected="speech.selectedVoiceURI === v.voiceURI"
                    :data-testid="`speech-voice-opt-${v.voiceURI}`"
                    @click="onPickVoice(v.voiceURI)"
                  >
                    <span class="speech-voice-option-main">
                      <span class="speech-voice-option-name">{{ formatVoiceDisplayName(v) }}</span>
                      <span class="speech-voice-option-tag">{{ formatVoiceRegionTag(v) }}</span>
                    </span>
                    <i
                      v-if="speech.selectedVoiceURI === v.voiceURI"
                      class="ri-check-line speech-voice-check"
                      aria-hidden="true"
                    />
                  </button>

                  <div v-if="otherVoices.length" class="speech-voice-group-label">其他可用语音</div>
                  <button
                    v-for="v in otherVoices"
                    :key="v.voiceURI"
                    type="button"
                    role="option"
                    class="speech-voice-option"
                    :class="{ active: speech.selectedVoiceURI === v.voiceURI }"
                    :aria-selected="speech.selectedVoiceURI === v.voiceURI"
                    :data-testid="`speech-voice-opt-${v.voiceURI}`"
                    @click="onPickVoice(v.voiceURI)"
                  >
                    <span class="speech-voice-option-main">
                      <span class="speech-voice-option-name">{{ formatVoiceDisplayName(v) }}</span>
                      <span class="speech-voice-option-tag">{{ formatVoiceRegionTag(v) }}</span>
                    </span>
                    <i
                      v-if="speech.selectedVoiceURI === v.voiceURI"
                      class="ri-check-line speech-voice-check"
                      aria-hidden="true"
                    />
                  </button>
                </template>
              </div>
            </div>
          </section>

          <section class="speech-pop-section">
            <div class="speech-pop-label">
              <i class="ri-speed-line" aria-hidden="true" />
              <span>朗读倍速</span>
            </div>
            <div class="speech-option-grid is-five" role="radiogroup" aria-label="朗读倍速">
              <button
                v-for="r in SPEECH_RATES"
                :key="r"
                type="button"
                role="radio"
                class="speech-opt-pill wao-tabular"
                :class="{ active: speech.rate === r }"
                :aria-checked="speech.rate === r"
                :data-testid="`speech-rate-opt-${r}`"
                @click="onPickRate(r)"
              >
                {{ formatSpeechRate(r) }}
              </button>
            </div>
          </section>

          <section class="speech-pop-section">
            <div class="speech-pop-label-row">
              <span class="speech-pop-label">
                <i class="ri-timer-line" aria-hidden="true" />
                <span>定时关闭</span>
              </span>
              <span v-if="speech.sleepTimerMinutes > 0 && speech.sleepRemainingSec > 0" class="speech-timer-remain wao-tabular" data-testid="speech-sleep-countdown">
                剩余 {{ formatSleepCountdown(speech.sleepRemainingSec) }}
              </span>
            </div>
            <div class="speech-option-grid is-four" role="radiogroup" aria-label="定时关闭">
              <button
                v-for="mins in SLEEP_TIMER_OPTIONS"
                :key="mins"
                type="button"
                role="radio"
                class="speech-opt-pill"
                :class="{ active: speech.sleepTimerMinutes === mins }"
                :aria-checked="speech.sleepTimerMinutes === mins"
                :data-testid="`speech-sleep-opt-${mins}`"
                @click="onPickSleep(mins)"
              >
                {{ sleepLabel(mins) }}
              </button>
            </div>
          </section>
        </div>
      </WaoPopover>
    </aside>
  </Teleport>
</template>

<style scoped>
.speech-mini-host {
  position: fixed;
  left: 50%;
  bottom: var(--wao-space-2);
  transform: translateX(-50%);
  width: min(680px, calc(100vw - 32px));
  z-index: var(--wao-z-panel);
  pointer-events: none;
}

.speech-mini-bar {
  position: relative;
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-speech-border);
  background: var(--wao-speech-bg);
  color: var(--wao-text);
  box-shadow: var(--wao-speech-shadow);
  backdrop-filter: blur(12px);
  overflow: hidden;
}

.speech-progress-track {
  position: absolute;
  left: 30px;
  right: 30px;
  bottom: 2px;
  height: 2px;
  background: var(--wao-speech-progress-track);
  border-radius: var(--wao-radius-pill);
  overflow: hidden;
}

.speech-progress-fill {
  height: 100%;
  background: var(--wao-speech-progress-fill);
  border-radius: var(--wao-radius-pill);
  transition: width 0.24s ease;
}

.speech-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.speech-play-btn {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border: 0;
  border-radius: 50%;
  background: var(--wao-speech-play-bg);
  color: var(--wao-speech-play-fg);
  display: grid;
  place-items: center;
  font-size: var(--wao-font-card-title);
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.speech-play-btn:hover {
  background: var(--wao-speech-play-hover);
}

.speech-step-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.speech-icon-btn {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--wao-text-2);
  display: grid;
  place-items: center;
  font-size: var(--wao-font-body);
  cursor: pointer;
}

.speech-icon-btn:hover:not(:disabled) {
  background: var(--wao-speech-pill-bg);
  color: var(--wao-text);
}

.speech-icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.speech-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 0;
  padding: 2px 4px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font: inherit;
}

.speech-meta:disabled {
  cursor: default;
}

.speech-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.speech-title {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.speech-mute-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.speech-sub {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.speech-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.speech-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-speech-pill-bg);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.speech-pill-btn:hover {
  background: var(--wao-speech-pill-hover);
  color: var(--wao-text);
}

.speech-pill-btn.active {
  background: var(--wao-speech-pill-active-bg);
  border-color: var(--wao-speech-pill-active-line);
  color: var(--wao-speech-pill-active-fg);
}

.speech-close-btn {
  margin-left: 2px;
}

/* Popover 控制面板 */
.speech-pop {
  display: grid;
  gap: 14px;
  padding: 6px 4px;
}

.speech-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--wao-divider);
}

.speech-pop-title {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}

.speech-pop-count {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.speech-pop-section {
  display: grid;
  gap: 8px;
}

.speech-pop-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.speech-pop-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-2);
}

.speech-timer-remain {
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-speech-pill-active-fg);
}

.speech-pop-fallback {
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

/* 三主题一致自绘语音选择控件（原位折叠滚动列表，避免浮层套浮层） */
.speech-voice-picker {
  display: grid;
  gap: 6px;
}

.speech-voice-trigger {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}

.speech-voice-trigger:hover,
.speech-voice-trigger.open {
  border-color: var(--wao-speech-pill-active-line);
  background: var(--wao-bg-card);
}

.speech-voice-trigger-name {
  min-width: 0;
  flex: 1;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.speech-voice-trigger-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  color: var(--wao-text-3);
}

.speech-voice-region {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-speech-pill-bg);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}

.speech-voice-list {
  max-height: 168px;
  overflow-y: auto;
  padding: 4px;
  display: grid;
  gap: 2px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.speech-voice-empty {
  padding: 8px 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.speech-voice-group-label {
  padding: 4px 8px 2px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-3);
}

.speech-voice-option {
  width: 100%;
  padding: 6px 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}

.speech-voice-option:hover {
  background: var(--wao-speech-pill-hover);
  color: var(--wao-text);
}

.speech-voice-option.active {
  background: var(--wao-speech-pill-active-bg);
  border-color: var(--wao-speech-pill-active-line);
  color: var(--wao-speech-pill-active-fg);
  font-weight: 600;
}

.speech-voice-option-main {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
}

.speech-voice-option-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.speech-voice-option-tag {
  flex-shrink: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-weight: 500;
}

.speech-voice-option.active .speech-voice-option-tag {
  color: var(--wao-speech-pill-active-fg);
}

.speech-voice-check {
  flex-shrink: 0;
  font-size: var(--wao-font-body);
}

.speech-option-grid {
  display: grid;
  gap: 6px;
}

.speech-option-grid.is-five {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}

.speech-option-grid.is-four {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.speech-opt-pill {
  height: 32px;
  padding: 0 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-speech-pill-bg);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}

.speech-opt-pill:hover {
  background: var(--wao-speech-pill-hover);
  color: var(--wao-text);
}

.speech-opt-pill.active {
  background: var(--wao-speech-pill-active-bg);
  border-color: var(--wao-speech-pill-active-line);
  color: var(--wao-speech-pill-active-fg);
}

@media (max-width: 720px) {
  .speech-mini-host {
    bottom: 10px;
    width: calc(100vw - 16px);
  }

  .speech-mini-bar {
    border-radius: var(--wao-radius-card);
    padding: 8px 10px;
    gap: 6px;
  }

  .speech-step-group {
    display: none;
  }
}
</style>
