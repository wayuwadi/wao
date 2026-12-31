<script setup lang="ts">
import { computed, ref } from 'vue'
import { usePreferenceStore } from '@/stores/preferences'
import { useSessionStore } from '@/stores/session'
import { PAGE_LAYOUT_OPTIONS, readPageLayoutAttempt, rememberPageLayoutAttempt, type PageLayoutStyle } from '@/utils/pageLayout'

const preferences = usePreferenceStore()
const session = useSessionStore()
// The parent keys this component by member, so pending UI never crosses accounts.
const memberId = session.currentUser.id
const pending = ref(readPageLayoutAttempt(memberId))
const saving = ref(false)
const error = ref('')
const storageError = ref('')
const pendingName = computed(() => PAGE_LAYOUT_OPTIONS.find(option => option.value === pending.value)?.name)
const ready = computed(() => preferences.loaded && !preferences.loading && !preferences.loadError)

async function save(style: PageLayoutStyle) {
  if (saving.value || !ready.value) return
  pending.value = style
  storageError.value = rememberPageLayoutAttempt(memberId, style) ? '' : '浏览器暂不能保留这次选择，刷新前请重试保存。'
  saving.value = true
  error.value = ''
  try {
    await preferences.setPageLayoutStyle(style)
    if (session.currentUser.id !== memberId) return
    pending.value = null
    storageError.value = rememberPageLayoutAttempt(memberId, null) ? '' : '布局已保存，但浏览器未能清理上次选择。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '页面布局保存失败'
  } finally { saving.value = false }
}
</script>

<template>
  <section class="page-layout-preference" aria-labelledby="page-layout-title">
    <header class="layout-head">
      <h2 id="page-layout-title">页面布局</h2>
      <span class="layout-status" role="status" aria-live="polite">{{ saving ? '保存中…' : preferences.loadError ? '读取失败' : !ready ? '读取中…' : error || pending ? '尚未保存' : '已保存' }}</span>
    </header>
    <div v-if="preferences.loadError" class="layout-message" role="alert">
      <span>{{ preferences.loadError }}</span>
      <button type="button" :disabled="preferences.loading" @click="preferences.load(true)">重新读取</button>
    </div>
    <p v-else-if="!ready" class="layout-loading" aria-busy="true"></p>
    <div v-else class="layout-choices" role="radiogroup" aria-label="页面布局">
      <button
        v-for="option in PAGE_LAYOUT_OPTIONS"
        :key="option.value"
        type="button"
        role="radio"
        :aria-checked="preferences.pageLayoutStyle === option.value"
        :disabled="saving"
        :class="['layout-choice', option.value, { selected: preferences.pageLayoutStyle === option.value }]"
        @click="save(option.value)"
      >
        <span class="layout-thumbnail" aria-hidden="true">
          <span class="thumbnail-side"></span>
          <span class="thumbnail-frame">
            <span class="thumbnail-title"></span>
            <span class="thumbnail-content"><i></i><i></i><i></i></span>
          </span>
        </span>
        <span class="choice-title">
          <i :class="preferences.pageLayoutStyle === option.value ? 'ri-radio-button-line' : 'ri-checkbox-blank-circle-line'" aria-hidden="true"></i>
          <span>{{ option.name }}</span>
        </span>
      </button>
    </div>
    <div v-if="pending && !saving && ready" class="layout-message" role="alert">
      <span>{{ error ? `${error}，已保留原有布局。` : `上次选择“${pendingName}”尚未保存，当前仍使用已保存布局。` }}</span>
      <button type="button" @click="save(pending)">重试保存“{{ pendingName }}”</button>
    </div>
    <p v-if="storageError" class="layout-message" role="alert">{{ storageError }}</p>
  </section>
</template>

<style scoped>
.page-layout-preference {
  margin: var(--wao-space-2) 0;
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  container: page-layout-options / inline-size;
}

.layout-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--wao-space-2);
}

h2 {
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  margin: 0;
  color: var(--wao-text);
}

.layout-status {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.layout-choices {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wao-space-1);
  margin-top: var(--wao-space-2);
}

.layout-choice {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  min-width: 0;
  text-align: left;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  padding: 10px;
  font: inherit;
  cursor: pointer;
  transition: border-color 0.16s ease, background-color 0.16s ease;
}

.layout-choice:hover:not(:disabled) {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}

.layout-choice.selected {
  border: 1.5px solid var(--wao-text-2);
  background: var(--wao-bg-sub);
}

.layout-choice:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.layout-choice:disabled {
  opacity: 0.65;
  cursor: wait;
}

.choice-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.choice-title i {
  color: var(--wao-text-3);
}

.layout-choice.selected .choice-title i {
  color: var(--wao-text);
}

.layout-thumbnail {
  width: 100%;
  height: 60px;
  display: flex;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control-inner);
  background: var(--wao-bg-sub);
}

.thumbnail-side {
  width: 15%;
  flex: none;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-line-control);
}

.thumbnail-frame {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.thumbnail-title {
  width: 78%;
  height: 6px;
  background: var(--wao-line-strong);
  border-radius: var(--wao-radius-checkbox);
}

.thumbnail-content {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 3px;
  height: 30px;
  width: 76%;
  padding: 4px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-checkbox);
}

.thumbnail-content i {
  display: block;
  min-width: 0;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-line-control);
}

.thumbnail-content i:first-child {
  grid-column: 1 / -1;
}

.fluid .thumbnail-title,
.fluid .thumbnail-content {
  width: 100%;
}

.fluid .thumbnail-content {
  grid-template-columns: 1fr 1fr 1fr;
}

.fluid .thumbnail-content i:first-child {
  grid-column: auto;
}

.centered .thumbnail-frame {
  flex: 0 0 54%;
  margin-inline: auto;
}

.centered .thumbnail-title {
  width: 88%;
}

.layout-message {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  margin: var(--wao-space-2) 0 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.layout-message button {
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 6px 10px;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  cursor: pointer;
}

.layout-loading {
  margin: var(--wao-space-2) 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

@container page-layout-options (max-width: 480px) {
  .layout-choices {
    grid-template-columns: minmax(0, 1fr);
  }
  .layout-thumbnail {
    width: 120px;
  }
}

@container page-layout-options (min-width: 340px) and (max-width: 480px) {
  .layout-choice {
    flex-direction: row;
    align-items: center;
    gap: 12px;
  }
  .layout-thumbnail {
    width: 100px;
    flex: none;
  }
}

@media (pointer: coarse) {
  .layout-message button {
    min-height: 44px;
  }
}
</style>
