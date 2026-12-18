<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { calendarIso } from '@/utils/calendarRange'

const props = withDefaults(
  defineProps<{
    modelValue: string | null
    today?: string
    min?: string
    placeholder?: string
    ariaLabel?: string
    disabled?: boolean
  }>(),
  {
    today: () => calendarIso(new Date()),
    min: '',
    placeholder: '选择日期',
    ariaLabel: '选择日期',
    disabled: false,
  },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const labels = ['一', '二', '三', '四', '五', '六', '日']
const open = ref(false)
const triggerRef = ref<HTMLButtonElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const panelStyle = ref<Record<string, string>>({})
const viewYear = ref(2026)
const viewMonth = ref(0)

function syncViewFromValue() {
  const base = props.modelValue && /^\d{4}-\d{2}-\d{2}$/.test(props.modelValue) ? props.modelValue : props.today
  const [y, m] = base.split('-').map(Number)
  viewYear.value = y || new Date().getFullYear()
  viewMonth.value = (m || 1) - 1
}

const displayText = computed(() => {
  if (!props.modelValue || !/^\d{4}-\d{2}-\d{2}$/.test(props.modelValue)) return props.placeholder
  const [y, m, d] = props.modelValue.split('-').map(Number)
  return `${y}年${m}月${d}日`
})

const cells = computed(() => {
  const first = new Date(viewYear.value, viewMonth.value, 1)
  const offset = (first.getDay() + 6) % 7
  return Array.from({ length: 42 }, (_, i) => {
    const dt = new Date(viewYear.value, viewMonth.value, i + 1 - offset)
    const iso = calendarIso(dt)
    return {
      iso,
      day: dt.getDate(),
      inMonth: dt.getMonth() === viewMonth.value,
      isToday: iso === props.today,
      isSelected: iso === props.modelValue,
      disabled: !!props.min && iso < props.min,
    }
  })
})

function shiftMonth(delta: number) {
  const next = new Date(viewYear.value, viewMonth.value + delta, 1)
  viewYear.value = next.getFullYear()
  viewMonth.value = next.getMonth()
}

function updatePosition() {
  const el = triggerRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const panelWidth = 268
  const panelHeight = 312
  const spaceAbove = rect.top
  const spaceBelow = window.innerHeight - rect.bottom
  const placeAbove = spaceAbove >= panelHeight + 12 || (spaceAbove > spaceBelow && spaceBelow < panelHeight)
  const top = placeAbove
    ? Math.max(8, rect.top - panelHeight - 6)
    : Math.min(window.innerHeight - panelHeight - 8, rect.bottom + 6)
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8))
  panelStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  }
}

async function toggle() {
  if (props.disabled) return
  if (open.value) {
    open.value = false
    return
  }
  syncViewFromValue()
  open.value = true
  await nextTick()
  updatePosition()
}

function pick(iso: string) {
  if (props.min && iso < props.min) return
  emit('update:modelValue', iso)
  open.value = false
}

function pickToday() {
  if (props.min && props.today < props.min) return
  emit('update:modelValue', props.today)
  open.value = false
}

function onPointerDown(event: PointerEvent) {
  if (!open.value) return
  const target = event.target as Node | null
  if (target && (triggerRef.value?.contains(target) || panelRef.value?.contains(target))) return
  open.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (open.value && event.key === 'Escape') {
    event.stopPropagation()
    open.value = false
  }
}

watch(open, (visible) => {
  if (visible) {
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeydown, true)
    window.addEventListener('resize', updatePosition)
  } else {
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('resize', updatePosition)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', updatePosition)
})
</script>

<template>
  <button
    ref="triggerRef"
    type="button"
    class="cal-date-trigger"
    :class="{ open, placeholder: !modelValue }"
    :disabled="disabled"
    :aria-label="ariaLabel"
    :aria-expanded="open"
    @click="toggle"
  >
    {{ displayText }}
  </button>
  <Teleport to="body">
    <div v-if="open" ref="panelRef" class="cal-date-popover" :style="panelStyle" role="dialog" :aria-label="ariaLabel">
      <div class="cdp-head">
        <span class="cdp-title">{{ viewYear }}年 {{ viewMonth + 1 }}月</span>
        <div class="cdp-nav">
          <button type="button" aria-label="上个月" @click="shiftMonth(-1)">
            <i class="ri-arrow-left-s-line" aria-hidden="true" />
          </button>
          <button type="button" aria-label="下个月" @click="shiftMonth(1)">
            <i class="ri-arrow-right-s-line" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div class="cdp-dows">
        <span v-for="d in labels" :key="d">{{ d }}</span>
      </div>
      <div class="cdp-grid">
        <button
          v-for="c in cells"
          :key="c.iso"
          type="button"
          class="cdp-cell wao-tabular"
          :class="{
            other: !c.inMonth,
            today: c.isToday,
            selected: c.isSelected,
          }"
          :disabled="c.disabled"
          :aria-label="c.iso"
          :aria-pressed="c.isSelected"
          @click="pick(c.iso)"
        >
          {{ c.day }}
        </button>
      </div>
      <div class="cdp-foot">
        <button type="button" class="cdp-today" :disabled="!!min && today < min" @click="pickToday">今天</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.cal-date-trigger {
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  white-space: nowrap;
  cursor: pointer;
}
.cal-date-trigger.placeholder {
  color: var(--wao-text-faint);
}
.cal-date-trigger:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}
.cal-date-trigger.open,
.cal-date-trigger:focus-visible {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
  outline: none;
}
.cal-date-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.cal-date-popover {
  position: fixed;
  z-index: 260;
  width: 268px;
  padding: 12px 12px 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
  color: var(--wao-text);
  user-select: none;
}
.cdp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px 10px;
}
.cdp-title {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}
.cdp-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.cdp-nav button {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.cdp-nav button:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.cdp-dows,
.cdp-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  place-items: center;
}
.cdp-dows {
  padding-bottom: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.cdp-grid {
  row-gap: 4px;
}
.cdp-cell {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.cdp-cell.other {
  color: var(--wao-text-faint);
}
.cdp-cell:hover:not(:disabled):not(.selected) {
  background: var(--wao-bg-hover);
}
.cdp-cell.today:not(.selected) {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
  font-weight: 500;
}
.cdp-cell.selected {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 600;
}
.cdp-cell:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.cdp-foot {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--wao-divider);
  display: flex;
  justify-content: center;
}
.cdp-today {
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-help);
  padding: 4px 16px;
  cursor: pointer;
}
.cdp-today:hover:not(:disabled) {
  background: var(--wao-primary-soft);
}
.cdp-today:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
