<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Popover } from 'ant-design-vue'
import { buildStages, formatUpdateChangeAuthor, formatUpdateChangeTime } from '@/utils/updateProgress'

const props = defineProps<{ host: NonNullable<Window['waoDesktop']>; compact: boolean }>()
const update = computed(() => props.host.update)
const building = computed(() => update.value.phase === 'building')
const available = computed(() => update.value.phase === 'available')
const stages = [
  { id: 'sync', label: '同步' }, { id: 'check', label: '检查' },
  { id: 'package', label: '打包' }, { id: 'verify', label: '验签' },
]
const stage = computed(() => buildStages[update.value.buildStage ?? 'prepare'] ?? buildStages.prepare)
const activeStep = computed(() => stages.findIndex(item => item.id === update.value.buildStage))
const elapsed = ref('00:00')
watch(building, (active, _, onCleanup) => {
  if (!active) return
  const started = update.value.buildStartedAt || Date.now()
  function tick() {
    const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000))
    elapsed.value = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
  }
  tick()
  const clock = setInterval(tick, 1000)
  onCleanup(() => clearInterval(clock))
}, { immediate: true })
const action = computed(() => {
  if (available.value) return update.value.problem ? '重试升级' : '立即升级'
  return update.value.kind === 'ui' ? '保存并刷新' : '重启并升级'
})
const label = computed(() => building.value
  ? `${stage.value.title}，查看升级进度`
  : update.value.behind
  ? `${action.value}到 ${update.value.version}，落后 ${update.value.behind} 个版本${available.value ? '，就绪后自动关闭并升级重启' : '，更新包已就绪'}`
  : `${action.value}到 ${update.value.version}`)
function start() {
  if (building.value) {
    show(true)
    timer = setTimeout(() => show(false), 5000)
    return
  }
  show(false)
  void props.host.restartUpdate()
}
const changeItems = computed(() =>
  (update.value.changes ?? []).map((title, index) => {
    const rawAuthor = update.value.changeAuthors?.[index]
    return {
      title,
      time: formatUpdateChangeTime(update.value.changeTimes?.[index]),
      author: formatUpdateChangeAuthor(rawAuthor),
      rawAuthor: typeof rawAuthor === 'string' ? rawAuthor.trim() : '',
    }
  }),
)
const hasChangeTimes = computed(() => changeItems.value.some(item => item.time !== null))
const hasChangeAuthors = computed(() => changeItems.value.some(item => Boolean(item.author)))
const hasChangeMeta = computed(() => hasChangeTimes.value || hasChangeAuthors.value)
const open = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
function show(visible: boolean) {
  clearTimeout(timer)
  open.value = visible
}
watch([() => update.value.phase, () => update.value.version, () => update.value.problem], ([phase]) => {
  show(phase === 'building' || !!update.value.problem || (phase === 'ready' && !update.value.behind))
  if (open.value) timer = setTimeout(() => show(false), phase === 'building' ? 5000 : 8000)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <Popover v-if="available || building || update.phase === 'ready'" :open="open" placement="rightBottom" :trigger="['hover', 'focus']"
    :arrow="false" @open-change="show">
    <button type="button" class="update-trigger" :class="{ compact }"
      :aria-label="label" :aria-expanded="open" :aria-busy="building" @keydown.esc.stop="show(false)" @click="start">

      <span v-if="building" class="build-status" aria-hidden="true">
        <span>{{ stage.label }}</span>
        <span class="elapsed">{{ elapsed }}</span>
      </span>
      <span v-else :key="update.version" class="update-icon" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
          stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 16V4m-5 5 5-5 5 5" />
        </svg>
      </span>
      <span v-if="!compact && !building">{{ action }}<template v-if="update.behind"> · {{ update.behind }} 个版本</template></span>
    </button>
    <template #content>
      <div v-if="building" class="update-tip build-tip" @pointerenter="show(true)" @focusin="show(true)">
        <div class="build-heading">
          <strong role="status">{{ stage.title }}</strong>
          <span class="elapsed">已用 {{ elapsed }}</span>
        </div>
        <div class="update-versions">{{ update.current }} → {{ update.version }}</div>
        <ol v-if="update.buildStage !== 'waiting'" aria-label="构建步骤">
          <li v-for="(item, index) in stages" :key="item.id" :class="{ done: index < activeStep }"
            :aria-current="index === activeStep ? 'step' : undefined">
            <span class="segment" />
            <i v-if="index < activeStep" class="ri-check-line" aria-hidden="true" />{{ item.label }}
          </li>
        </ol>
        <p v-if="update.buildStage === 'waiting'">同一版本打包完成后会直接复用，无需再次点击。</p>
        <p>可继续使用 WAO，就绪后会自动关闭并升级重启。</p>
      </div>
      <div v-else class="update-tip" role="status">
        <template v-if="update.behind">
          <div class="update-header-row">
            <strong>{{ available ? (update.problem ? '准备未完成' : '后台准备中') : '更新已就绪' }} · 落后 {{ update.behind }} 个版本</strong>
            <span class="update-versions wao-tabular">{{ update.current }} → {{ update.version }}</span>
          </div>
          <ul v-if="changeItems.length" :class="{ 'with-times': hasChangeMeta }" aria-label="最近更新" tabindex="0">
            <li v-for="(item, index) in changeItems" :key="index">
              <template v-if="hasChangeMeta">
                <span class="change-meta">
                  <template v-if="hasChangeTimes">
                    <time
                      v-if="item.time"
                      class="change-time wao-tabular"
                      :datetime="item.time.iso"
                      :title="item.time.full"
                    >{{ item.time.short }}</time>
                    <span v-else class="change-time" aria-hidden="true">—</span>
                  </template>
                  <span
                    v-if="hasChangeAuthors"
                    class="change-author"
                    :title="item.rawAuthor || undefined"
                  >{{ item.author || '—' }}</span>
                </span>
                <span class="change-title">{{ item.title }}</span>
              </template>
              <template v-else>{{ item.title }}</template>
            </li>
          </ul>
          <div v-if="update.behind > (update.changes?.length || 0)" class="update-versions">仅列出最近 {{ update.changes?.length }} 项</div>
          <p v-if="available">可继续使用 WAO。现在点击升级，将在更新包就绪后自动关闭并升级重启。</p>
          <p v-else>点击后直接关闭并升级重启，无需等待构建。</p>
        </template>
        <template v-else>
          <div class="update-header-row">
            <strong>{{ action }}到 {{ update.version }}</strong>
          </div>
          <p v-if="update.message.startsWith('请等待')">{{ update.message }}</p>
          <p v-else-if="update.notes">{{ update.notes }}</p>
        </template>
        <p v-if="update.problem" class="update-error" role="alert">{{ update.problem }}</p>
        <div class="update-actions">
          <a
            role="button"
            tabindex="0"
            class="update-action-primary"
            @click.prevent="start"
            @keydown.enter.space.prevent="start"
          >{{ action }}</a>
          <a
            role="button"
            tabindex="0"
            class="update-action-later"
            @click.prevent="show(false)"
            @keydown.enter.space.prevent="show(false)"
          >稍后</a>
        </div>
      </div>
    </template>
  </Popover>
</template>

<style scoped>
.update-trigger {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 40px;
  margin: 0 10px var(--wao-space-1);
  padding: 0 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.update-trigger[aria-busy="true"] {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.build-status, .build-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.build-status { width: 100%; font-weight: var(--wao-weight-heading); line-height: 1.4; }
.compact .build-status { flex-direction: column; gap: 0; white-space: nowrap; }
.elapsed { font-size: var(--wao-font-caption); font-variant-numeric: tabular-nums; font-weight: 400; white-space: nowrap; }
.build-heading { flex-wrap: wrap; }
.build-heading .elapsed { color: var(--wao-text-3); }
.build-tip { width: min(308px, 65vw); }
.build-tip ol {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  list-style: none;
  margin: var(--wao-space-2) 0;
  padding: 0;
  gap: 6px;
  text-align: center;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.segment {
  display: block;
  height: 4px;
  margin-bottom: 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-line);
  overflow: hidden;
}
.done, [aria-current="step"] { color: var(--wao-primary-text); }
.done .segment { background: var(--wao-primary); }
[aria-current="step"] { font-weight: var(--wao-weight-heading); }
[aria-current="step"] .segment { background: var(--wao-primary-line); }
[aria-current="step"] .segment::before {
  content: "";
  display: block;
  width: 60%;
  height: 100%;
  background: var(--wao-primary);
  border-radius: inherit;
}
.update-trigger.compact { justify-content: center; }
.update-icon {
  box-sizing: border-box;
  display: grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-primary-line);
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.update-trigger:hover, .update-trigger:focus-visible { color: var(--wao-primary-text); }
.update-trigger:hover .update-icon, .update-trigger:focus-visible .update-icon { border-color: currentColor; }
.update-trigger:active .update-icon { background: var(--wao-primary); color: var(--wao-on-primary); }
.update-trigger:focus-visible { outline: 2px solid var(--wao-primary); }
.update-header-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
}
.update-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: var(--wao-space-2);
}
.update-action-primary,
.update-action-later {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 0 12px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
}
.update-action-primary {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border: 1px solid var(--wao-primary);
}
.update-action-primary:hover {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
  color: var(--wao-on-primary);
}
.update-action-later {
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  border: 1px solid var(--wao-line);
}
.update-action-later:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.update-action-primary:focus-visible,
.update-action-later:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.update-tip { max-width: min(440px, 78vw); max-height: 70dvh; overflow: auto; overflow-wrap: anywhere; color: var(--wao-text); }
.update-tip p { margin: var(--wao-space-1) 0 0; white-space: pre-line; max-height: 10em; overflow: auto; color: var(--wao-text-3); }
.update-tip ul {
  max-height: 34dvh; overflow: auto; overscroll-behavior: contain; margin: var(--wao-space-1) 0;
  padding: var(--wao-space-1) 0 var(--wao-space-1) var(--wao-space-2);
  border-block: 1px solid var(--wao-line); font-size: var(--wao-font-help); line-height: 1.6;
}
.update-tip ul.with-times {
  list-style: none;
  padding-left: 0;
}
.update-tip ul.with-times li {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 2px 10px;
  align-items: baseline;
}
.change-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.change-time {
  min-width: 74px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.change-author {
  display: inline-block;
  min-width: 36px;
  padding: 0 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  text-align: center;
}
.change-title {
  min-width: 0;
  color: var(--wao-text);
}
@media (max-width: 480px) {
  .update-tip ul.with-times li {
    grid-template-columns: minmax(0, 1fr);
  }
}
.update-tip ul li + li { margin-top: var(--wao-space-1); }
.update-versions, .update-tip p { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.update-tip .update-error { color: var(--wao-danger-strong); }
</style>
