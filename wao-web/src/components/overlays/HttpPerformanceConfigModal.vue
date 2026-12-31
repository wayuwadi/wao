<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  fetchHttpPerformanceInspectionConfig,
  saveHttpPerformanceInspectionConfig,
  type HttpPerformanceInspectionConfig,
} from '@/api/board'
import { fetchWebhookEndpoints, type FeishuWebhookEndpoint } from '@/api/system'
import { toast } from '@/composables/toast'

const emit = defineEmits<{
  close: []
  saved: [config: HttpPerformanceInspectionConfig]
}>()

const form = reactive<HttpPerformanceInspectionConfig>({
  enabled: true,
  frequency: 'DAILY',
  time: '06:30',
  windowHours: 24,
  topN: 10,
  maxEndpointsPerRun: 10,
  notificationWebhookId: null,
})
const webhooks = ref<FeishuWebhookEndpoint[]>([])
const loading = ref(true)
const loaded = ref(false)
const saving = ref(false)
const error = ref('')
const primaryInput = ref<HTMLInputElement | null>(null)

function requestClose() {
  if (!saving.value) emit('close')
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [config, targets] = await Promise.all([
      fetchHttpPerformanceInspectionConfig(),
      fetchWebhookEndpoints(),
    ])
    Object.assign(form, config)
    webhooks.value = targets
    loaded.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '巡检配置读取失败，请重试'
  } finally {
    loading.value = false
  }
  if (loaded.value) {
    await nextTick()
    primaryInput.value?.focus()
  }
}

async function save() {
  if (saving.value || !loaded.value) return
  if (form.maxEndpointsPerRun > form.topN) {
    error.value = '单次最多治理接口数不能超过 Top N 候选数'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const result = await saveHttpPerformanceInspectionConfig({ ...form })
    Object.assign(form, result)
    emit('saved', result)
    toast('HTTP 性能巡检配置已生效', 'ri-check-line')
    emit('close')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '配置保存失败，当前输入已保留'
  } finally {
    saving.value = false
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    requestClose()
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void save()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <div class="mask" @click.self="requestClose">
    <form
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="http-perf-config-title"
      @submit.prevent="save"
      @keydown.ctrl.enter.prevent="save()"
      @keydown.meta.enter.prevent="save()"
    >
      <header>
        <h2 id="http-perf-config-title">HTTP 性能巡检设置</h2>
        <button
          type="button"
          class="close-btn"
          aria-label="关闭"
          title="关闭（Esc）"
          :disabled="saving"
          @click="requestClose"
        >
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </header>
      <div v-if="loading" class="state" aria-busy="true"></div>
      <div v-else-if="!loaded" class="load-error" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        <span>{{ error }}</span>
        <button type="button" @click="load">重新读取</button>
      </div>
      <template v-else>
        <label class="switch-row">
          <input v-model="form.enabled" type="checkbox" />
          <span>启用自动巡检</span>
        </label>
        <div class="grid" :inert="saving || undefined">
          <label>
            <span>频率</span>
            <select v-model="form.frequency">
              <option value="DAILY">每天</option>
              <option value="WEEKDAYS">工作日</option>
              <option value="WEEKLY">每周一</option>
            </select>
          </label>
          <label>
            <span>执行时间</span>
            <input ref="primaryInput" v-model="form.time" type="time" autofocus required />
          </label>
          <label>
            <span>指标窗口</span>
            <div class="unit">
              <input
                v-model.number="form.windowHours"
                type="number"
                min="1"
                max="168"
                placeholder="1–168"
                required
              />
              <b>小时</b>
            </div>
          </label>
          <label>
            <span>每轮候选接口数</span>
            <input
              v-model.number="form.topN"
              type="number"
              min="1"
              max="20"
              placeholder="1–20"
              required
            />
          </label>
          <label>
            <span>每轮最多治理数量</span>
            <div class="unit">
              <input
                v-model.number="form.maxEndpointsPerRun"
                type="number"
                min="1"
                :max="form.topN"
                placeholder="1–20"
                required
              />
              <b>个接口</b>
            </div>
          </label>
          <label>
            <span>启动通知群</span>
            <select v-model="form.notificationWebhookId">
              <option :value="null">系统默认通知群</option>
              <option
                v-for="item in webhooks.filter((entry) => entry.enabled)"
                :key="item.id"
                :value="item.id"
              >
                {{ item.name }}
              </option>
            </select>
          </label>
        </div>
        <div v-if="error" class="error" role="alert">{{ error }}</div>
      </template>
      <footer>
        <span class="foot-tip">{{ loaded ? '⌘/Ctrl + Enter 保存' : '' }}</span>
        <button type="button" class="ghost" :disabled="saving" @click="requestClose">取消</button>
        <button type="submit" class="primary" :disabled="loading || !loaded || saving">
          {{ saving ? '保存中…' : '保存设置' }}
        </button>
      </footer>
    </form>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-modal);
  background: var(--wao-mask-bg);
  display: grid;
  place-items: center;
  padding: 18px;
}
.dialog {
  width: min(600px, 100%);
  max-height: calc(100vh - 36px);
  overflow: auto;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-modal);
  padding: 20px 22px;
}
.dialog header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.dialog h2 {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.close-btn {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.close-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.close-btn:disabled {
  opacity: 0.45;
  cursor: wait;
}
.state {
  min-height: 220px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.load-error {
  min-height: 220px;
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 8px;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  text-align: center;
}
.load-error button {
  border: 0;
  background: transparent;
  color: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.switch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 16px;
  padding: 12px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  cursor: pointer;
}
.switch-row > input {
  margin: 0;
  accent-color: var(--wao-text-2);
}
.switch-row > span {
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text);
}
.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 18px;
}
.grid label {
  display: grid;
  gap: 7px;
  align-content: start;
}
.grid label > span {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.grid input,
.grid select {
  width: 100%;
  height: 36px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  padding: 0 10px;
  box-sizing: border-box;
}
.grid input:focus,
.grid select:focus {
  outline: none;
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
.unit {
  display: flex;
  align-items: center;
  gap: 7px;
}
.unit b {
  white-space: nowrap;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  font-weight: 500;
}
.error {
  margin-top: 14px;
  padding: 9px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}
.dialog footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid var(--wao-divider);
}
.foot-tip {
  margin-right: auto;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.ghost,
.primary {
  height: 34px;
  padding: 0 14px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.ghost {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
}
.ghost:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.primary {
  border: 0;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 500;
}
.primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.primary:disabled,
.ghost:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.close-btn:focus-visible,
.ghost:focus-visible,
.primary:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
@media (max-width: 620px) {
  .grid {
    grid-template-columns: 1fr;
  }
  .dialog footer {
    flex-wrap: wrap;
  }
  .foot-tip {
    flex-basis: 100%;
  }
}
</style>
