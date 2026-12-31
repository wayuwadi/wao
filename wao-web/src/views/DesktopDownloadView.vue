<script setup lang="ts">
import WaoLogo from '@/components/WaoLogo.vue'
import { computed, onMounted, ref } from 'vue'
import fruitKernelRaccoon from '@/assets/wao-fruit-kernel-raccoon.png'
import {
  detectDesktopPlatform,
  orderedDesktopDownloads,
  type DesktopPlatform,
} from '@/utils/desktopDownload'

interface LatestManifest {
  version?: string
  pub_date?: string
}

const platform = ref<DesktopPlatform>('other')
const latest = ref<LatestManifest | null>(null)
const loading = ref(true)
const available = ref<Record<'windows' | 'macos', boolean>>({ windows: false, macos: false })

const downloads = computed(() => orderedDesktopDownloads(platform.value))
const versionText = computed(() => (latest.value?.version ? `历史版本 v${latest.value.version}` : '版本信息暂不可用'))
const primaryDownloadId = computed<'windows' | 'macos' | null>(() => {
  const firstAvailable = downloads.value.find((item) => available.value[item.id])
  return firstAvailable?.id ?? null
})

async function exists(url: string) {
  try {
    const response = await fetch(url, { method: 'HEAD', cache: 'no-store' })
    return response.ok
  } catch {
    return false
  }
}

onMounted(async () => {
  platform.value = detectDesktopPlatform(navigator.userAgent, navigator.platform)
  try {
    const [manifestResponse, windows, macos] = await Promise.all([
      fetch('/downloads/desktop/latest.json', { cache: 'no-store' }),
      exists('/downloads/desktop/WAO-Pet-windows-x64-setup.exe'),
      exists('/downloads/desktop/WAO-Pet-macos-universal.dmg'),
    ])
    const contentType = manifestResponse.headers.get('content-type') ?? ''
    if (manifestResponse.ok && contentType.includes('application/json')) {
      latest.value = (await manifestResponse.json()) as LatestManifest
    }
    available.value = latest.value?.version ? { windows, macos } : { windows: false, macos: false }
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <main class="desktop-page">
    <article class="utility-card">
      <header class="card-header">
        <a class="brand" href="/" aria-label="返回 WAO">
          <WaoLogo wordmark />
          <span class="brand-tag">历史桌面宠物</span>
        </a>
        <a class="btn-secondary" href="/">
          <i class="ri-arrow-left-line" aria-hidden="true"></i>
          返回网页版
        </a>
      </header>

      <section class="hero">
        <div class="hero-copy">
          <h1>历史桌面宠物安装包</h1>
          <p class="lead">当前仅维护浏览器版本，此处保留旧桌面宠物安装包与说明，不再发布客户端新版。</p>
          <div class="status" role="status">
            <i :class="loading ? 'ri-time-line' : 'ri-checkbox-circle-line'" aria-hidden="true"></i>
            <span>{{ loading ? '正在读取发布状态…' : versionText }}</span>
          </div>
        </div>
        <div class="pet-preview" aria-label="WAO 桌面宠物预览">
          <img :src="fruitKernelRaccoon" alt="WAO 果核狸桌面宠物" />
        </div>
      </section>

      <section class="downloads" aria-labelledby="download-title">
        <div class="section-heading">
          <h2 id="download-title">选择平台下载</h2>
          <p>已优先排序当前系统，也可手动下载另一平台。</p>
        </div>

        <div class="download-list">
          <div
            v-for="item in downloads"
            :key="item.id"
            class="download-row"
            :class="{ recommended: platform === item.id }"
          >
            <div class="platform-meta">
              <div class="platform-icon" aria-hidden="true">
                <i :class="item.id === 'windows' ? 'ri-windows-fill' : 'ri-apple-fill'"></i>
              </div>
              <div class="platform-text">
                <div class="platform-title">
                  <h3>{{ item.label }}</h3>
                  <span v-if="platform === item.id" class="recommended-label">适合当前电脑</span>
                </div>
                <p>{{ item.detail }}</p>
                <small>{{ item.fileName }}</small>
              </div>
            </div>

            <div class="platform-action">
              <a
                v-if="available[item.id]"
                :href="item.href"
                download
                :class="primaryDownloadId === item.id ? 'btn-primary' : 'btn-secondary'"
              >
                <i class="ri-download-cloud-2-line" aria-hidden="true"></i>
                下载安装包
              </a>
              <button v-else type="button" class="btn-disabled" disabled>
                <i class="ri-time-line" aria-hidden="true"></i>
                {{ loading ? '正在检查…' : '未找到历史安装包' }}
              </button>
            </div>
          </div>
        </div>
      </section>

      <aside class="install-note">
        <i class="ri-information-line" aria-hidden="true"></i>
        <div>
          <strong>首次安装提示</strong>
          <p>
            历史自用版本未包含商业代码签名：Windows 可能触发 SmartScreen，macOS 需在“隐私与安全性”中确认打开。
          </p>
        </div>
      </aside>
    </article>
  </main>
</template>

<style scoped>
.desktop-page {
  min-height: 100vh;
  padding: 36px 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  color: var(--wao-text);
  background: var(--wao-bg-sub);
  font-family: var(--wao-font);
}

.utility-card {
  width: min(760px, 100%);
  padding: 28px;
  box-sizing: border-box;
  background: var(--wao-bg-card);
  border: 1px solid var(--border-subtle, var(--wao-line));
  border-radius: var(--wao-radius-modal);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--wao-divider);
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--wao-text);
  text-decoration: none;
}

.brand-tag {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-2);
}

.hero {
  padding: 24px 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 24px;
  border-bottom: 1px solid var(--wao-divider);
}

.hero h1 {
  margin: 0;
  font-size: var(--wao-font-title);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.lead {
  margin: 10px 0 0;
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text-3);
}

.status {
  margin-top: 16px;
  padding: 6px 12px;
  width: fit-content;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.status i {
  color: var(--wao-primary-text);
}

.pet-preview {
  width: 96px;
  height: 96px;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.pet-preview img {
  width: 80px;
  height: 80px;
  object-fit: contain;
}

.downloads {
  padding: 22px 0;
}

.section-heading h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  color: var(--wao-text);
}

.section-heading p {
  margin: 6px 0 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.download-list {
  margin-top: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.download-row {
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.download-row.recommended {
  background: var(--wao-primary-tint);
}

.platform-meta {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 14px;
}

.platform-icon {
  width: 42px;
  height: 42px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-title);
}

.platform-text {
  min-width: 0;
}

.platform-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.platform-title h3 {
  margin: 0;
  font-size: var(--wao-font-card-title);
  color: var(--wao-text);
}

.recommended-label {
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.platform-text p {
  margin: 4px 0 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.platform-text small {
  display: block;
  margin-top: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  word-break: break-all;
}

.platform-action {
  flex: 0 0 auto;
}

.btn-primary,
.btn-secondary,
.btn-disabled {
  height: 36px;
  padding: 0 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}

.btn-primary {
  border: 1px solid var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  cursor: pointer;
}

.btn-primary:hover {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}

.btn-secondary {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  cursor: pointer;
}

.btn-secondary:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.btn-disabled {
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  cursor: not-allowed;
}

.install-note {
  padding-top: 18px;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  border-top: 1px solid var(--wao-divider);
  color: var(--wao-text-2);
}

.install-note > i {
  margin-top: 2px;
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-card-title);
}

.install-note strong {
  display: block;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}

.install-note p {
  margin: 4px 0 0;
  font-size: var(--wao-font-caption);
  line-height: var(--wao-line-body);
  color: var(--wao-text-3);
}

@media (max-width: 680px) {
  .desktop-page {
    padding: 18px 12px;
    align-items: flex-start;
  }

  .utility-card {
    padding: 20px 16px;
  }

  .hero {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }

  .download-row {
    flex-direction: column;
    align-items: stretch;
  }

  .platform-action .btn-primary,
  .platform-action .btn-secondary,
  .platform-action .btn-disabled {
    width: 100%;
    box-sizing: border-box;
  }
}
</style>
