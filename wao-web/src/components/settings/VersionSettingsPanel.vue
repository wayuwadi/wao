<script setup lang="ts">
import { ref } from 'vue'
import { fetchWebVersion } from '@/api/version'
import { openReleaseHighlights, reloadToLatestVersion } from '@/utils/versionUpdate'
import { useDataStore } from '@/stores/data'

const data = useDataStore()
const current = document.querySelector('script[data-v]')?.getAttribute('data-v') || ''
const latest = ref('')
const busy = ref(false)
const error = ref('')
const refreshing = ref(false)

async function refresh() {
  refreshing.value = true
  try {
    if (!(await data.flushWorkspace())) {
      error.value = '有草稿保存失败，已保留当前页面，请重试保存后再刷新。'
      return
    }
    reloadToLatestVersion(latest.value)
  } catch {
    error.value = '保存草稿失败，未刷新页面，请重试。'
  } finally {
    refreshing.value = false
  }
}

async function check() {
  busy.value = true
  error.value = ''
  try {
    latest.value = await fetchWebVersion()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '检查失败，请重试'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="version-settings" aria-labelledby="version-settings-title">
    <div class="version-head">
      <h2 id="version-settings-title">版本与更新</h2>
      <div class="version-head-actions">
        <button class="btn-primary" type="button" :disabled="busy" @click="check">
          {{ busy ? '正在检查…' : error ? '重试检查' : '检查更新' }}
        </button>
        <button
          v-if="latest && current && latest !== current"
          class="btn-ghost"
          type="button"
          :disabled="refreshing"
          @click="refresh"
        >
          {{ refreshing ? '正在保存草稿…' : '保存后刷新页面' }}
        </button>
      </div>
    </div>

    <dl class="version-kv">
      <div class="kv-row">
        <dt>当前版本</dt>
        <dd><code>{{ current || '本地开发版本' }}</code></dd>
      </div>
      <div v-if="latest" class="kv-row">
        <dt>服务器版本</dt>
        <dd><code>{{ latest }}</code></dd>
      </div>
      <div v-if="error || latest" class="kv-row">
        <dt>更新状态</dt>
        <dd>
          <span v-if="error" class="status-error" role="alert">{{ error }}</span>
          <span v-else class="status-note" role="status">
            {{
              current === latest
                ? '当前已是最新版本'
                : current
                  ? '发现新版本，请先保存正在编辑的内容再刷新。'
                  : '已获取服务器版本；本地开发环境不进行自动更新。'
            }}
          </span>
        </dd>
      </div>
    </dl>

    <div class="release-actions">
      <button class="btn-ghost" type="button" @click="openReleaseHighlights">查看本次更新</button>
      <RouterLink class="feature-link" to="/features">探索全部功能</RouterLink>
    </div>
  </section>
</template>

<style scoped>
.version-settings {
  max-width: 680px;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}

.version-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
}

.version-head h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.version-head-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.version-kv {
  margin: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--wao-divider);
}

.kv-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 10px 0;
  border-bottom: 1px solid var(--wao-divider);
}

.kv-row dt {
  flex: none;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.kv-row dd {
  margin: 0;
  text-align: right;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  min-width: 0;
}

.kv-row code {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
  color: var(--wao-text);
}

.status-error {
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.status-note {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.release-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
}

.feature-link {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  text-decoration: none;
}

.feature-link:hover {
  text-decoration: underline;
}

.feature-link:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
</style>
