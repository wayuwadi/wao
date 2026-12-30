<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSessionStore } from '@/stores/session'
import SiteFooter from '@/components/SiteFooter.vue'
import IntroHeroWindow from '@/components/intro/IntroHeroWindow.vue'
import IntroAiAndWorkflows from '@/components/intro/IntroAiAndWorkflows.vue'
import IntroEcosystemAndBento from '@/components/intro/IntroEcosystemAndBento.vue'
import IntroInspectModal from '@/components/intro/IntroInspectModal.vue'
import {
  BRAND_LOGO_URL,
  COMPARE_TRADITIONAL,
  COMPARE_WAO,
  FAQ_ITEMS,
  INTRO_THEMES,
  INTRO_THEME_STORAGE_KEY,
  NAV_ANCHORS,
  type BentoDetailItem,
  type IntroTheme,
} from '@/data/introLanding'

const session = useSessionStore()

function readSavedIntroTheme(): IntroTheme {
  try {
    const raw = localStorage.getItem(INTRO_THEME_STORAGE_KEY)
    if (raw === 'dark' || raw === 'light' || raw === 'cyber') return raw
  } catch {
    /* 忽略受限存储环境 */
  }
  return 'dark'
}

const introTheme = ref<IntroTheme>(readSavedIntroTheme())

function setIntroTheme(theme: IntroTheme) {
  introTheme.value = theme
  try {
    localStorage.setItem(INTRO_THEME_STORAGE_KEY, theme)
  } catch {
    /* 忽略受限存储环境 */
  }
}

const isAuthed = computed(() => session.authed)
const inspectingItem = ref<BentoDetailItem | null>(null)
const openFaqIds = ref<string[]>([FAQ_ITEMS[0]?.id ?? 'what-is-wao'])

function toggleFaq(id: string) {
  if (openFaqIds.value.includes(id)) {
    openFaqIds.value = openFaqIds.value.filter((item) => item !== id)
  } else {
    openFaqIds.value = [...openFaqIds.value, id]
  }
}

function isFaqOpen(id: string) {
  return openFaqIds.value.includes(id)
}
</script>

<template>
  <div class="intro-page" :data-intro-theme="introTheme" data-testid="intro-page">
    <div class="intro-ambient-glow" aria-hidden="true" />
    <div class="intro-ambient-grid" aria-hidden="true" />

    <!-- Section 1A: Minimal Sticky Topbar -->
    <header class="intro-nav">
      <div class="intro-nav-inner">
        <RouterLink to="/intro" class="intro-brand" aria-label="WAO 官网首页">
          <img
            :src="BRAND_LOGO_URL"
            alt=""
            class="brand-mark"
            width="24"
            height="24"
            aria-hidden="true"
          />
          <span class="brand-word">WAO</span>
          <span class="brand-tag wao-mono">Life OS</span>
        </RouterLink>

        <nav class="intro-anchors" aria-label="官网导航">
          <a v-for="anchor in NAV_ANCHORS" :key="anchor.href" :href="anchor.href">
            {{ anchor.label }}
          </a>
        </nav>

        <div class="intro-nav-actions">
          <div class="theme-seg" role="group" aria-label="官网主题切换">
            <button
              v-for="item in INTRO_THEMES"
              :key="item.id"
              type="button"
              class="theme-btn"
              :class="{ active: introTheme === item.id }"
              :aria-pressed="introTheme === item.id"
              :data-testid="`intro-theme-${item.id}`"
              @click="setIntroTheme(item.id)"
            >
              {{ item.label }}
            </button>
          </div>

          <RouterLink
            to="/download"
            class="intro-btn intro-btn-ghost nav-secondary-cta"
            data-testid="nav-download-cta"
          >
            下载桌面端
          </RouterLink>

          <RouterLink
            v-if="isAuthed"
            to="/"
            class="intro-btn intro-btn-primary"
            data-testid="nav-primary-cta"
          >
            返回工作台
          </RouterLink>
          <RouterLink
            v-else
            to="/login"
            class="intro-btn intro-btn-primary"
            data-testid="nav-primary-cta"
          >
            登录
          </RouterLink>
        </div>
      </div>
    </header>

    <main class="intro-container">
      <!-- Section 1B: Hero & Interactive macOS Window -->
      <section class="intro-hero">
        <div class="hero-eyebrow">
          <span class="eyebrow-dot" aria-hidden="true" />
          <span class="wao-mono">Web · macOS 桌面 · iOS 原生三端同源</span>
        </div>

        <h1 class="hero-title">
          把沟通、思考、创作与 <span class="nowrap-phrase">AI&nbsp;队友，</span><br />融进同一个克制的空间
        </h1>

        <p class="hero-lead">
          WAO 是为个人与亲密小团队打造的 AI 原生 <span class="nowrap-phrase">Life&nbsp;OS</span>。
          <br />
          从一条聊天消息出发，自然长出待办、飞书级文档、无框导图、录音纪要、书摘与 Orca 结单回执。
        </p>

        <div class="hero-cta-row">
          <RouterLink
            v-if="isAuthed"
            to="/"
            class="intro-btn intro-btn-primary intro-btn-lg"
            data-testid="hero-primary-cta"
          >
            返回工作台
          </RouterLink>
          <RouterLink
            v-else
            to="/login"
            class="intro-btn intro-btn-primary intro-btn-lg"
            data-testid="hero-primary-cta"
          >
            登录进入 WAO
          </RouterLink>
          <RouterLink
            to="/download"
            class="intro-btn intro-btn-ghost intro-btn-lg"
            data-testid="hero-download-cta"
          >
            下载桌面端
          </RouterLink>
        </div>

        <IntroHeroWindow />
      </section>

      <!-- Sections 2 & 3: AI Teammates + Core Workflow 6 Modules -->
      <IntroAiAndWorkflows />

      <!-- Sections 4 & 5: Open Ecosystem / Dual Device + 12-tile Bento -->
      <IntroEcosystemAndBento @inspect="inspectingItem = $event" />

      <!-- Section 6: Product Philosophy Comparison -->
      <section id="philosophy" class="intro-section">
        <div class="sec-head">
          <div class="sec-kicker">Philosophy</div>
          <h2 class="sec-title">为一体化而生，而非生硬拼接</h2>
          <p class="sec-desc">
            少切五个窗口，多保十分专注。所有灵感、讨论、任务与 AI 交付都在同一套上下文里自然衔接。
          </p>
        </div>

        <div class="compare-grid">
          <article class="compare-card">
            <div class="compare-head">
              <span class="compare-badge">传统割裂工具</span>
              <span class="compare-sub wao-mono">6 Apps · 频繁复制</span>
            </div>
            <ul class="compare-list">
              <li v-for="(item, idx) in COMPARE_TRADITIONAL" :key="idx">
                <span class="cmp-mark cmp-mark-muted" aria-hidden="true">×</span>
                <span>{{ item }}</span>
              </li>
            </ul>
          </article>

          <article class="compare-card compare-card-wao">
            <div class="compare-head">
              <span class="compare-badge compare-badge-brand">WAO 一体化 Life OS</span>
              <span class="compare-sub wao-mono">1 Space · 0 上下文丢失</span>
            </div>
            <ul class="compare-list compare-list-wao">
              <li v-for="(item, idx) in COMPARE_WAO" :key="idx">
                <span class="cmp-mark cmp-mark-brand" aria-hidden="true">✓</span>
                <span>{{ item }}</span>
              </li>
            </ul>
          </article>
        </div>
      </section>

      <!-- Section 7: FAQ Accordion -->
      <section id="faq" class="intro-section">
        <div class="sec-head">
          <div class="sec-kicker">Frequently Asked Questions</div>
          <h2 class="sec-title">常见问题</h2>
          <p class="sec-desc">关于定位、隐私安全、平台支持与 AI 接入的真实说明。</p>
        </div>

        <div class="faq-list" data-testid="intro-faq-list">
          <div
            v-for="faq in FAQ_ITEMS"
            :key="faq.id"
            class="faq-item"
            :class="{ open: isFaqOpen(faq.id) }"
          >
            <button
              type="button"
              class="faq-trigger"
              :aria-expanded="isFaqOpen(faq.id)"
              :aria-controls="`faq-panel-${faq.id}`"
              :data-testid="`faq-trigger-${faq.id}`"
              @click="toggleFaq(faq.id)"
            >
              <span class="faq-q-text">{{ faq.question }}</span>
              <span class="faq-plus" aria-hidden="true">{{ isFaqOpen(faq.id) ? '−' : '+' }}</span>
            </button>
            <div
              v-show="isFaqOpen(faq.id)"
              :id="`faq-panel-${faq.id}`"
              class="faq-panel"
              :data-testid="`faq-panel-${faq.id}`"
            >
              {{ faq.answer }}
            </div>
          </div>
        </div>
      </section>
    </main>

    <!-- Section 8: Bottom CTA & Minimalist Footer -->
    <section class="intro-cta-band">
      <div class="intro-cta-glow" aria-hidden="true" />
      <div class="cta-inner">
        <div class="cta-emblem" aria-hidden="true">
          <img
            :src="BRAND_LOGO_URL"
            alt=""
            class="cta-logo"
            width="36"
            height="36"
          />
        </div>
        <h2 class="cta-title">开启你的 WAO 空间</h2>
        <p class="cta-desc">克制、顺手、由内而外为高频思考与 AI 协同打磨。</p>
        <div class="hero-cta-row cta-actions">
          <RouterLink
            v-if="isAuthed"
            to="/"
            class="intro-btn intro-btn-primary intro-btn-lg"
            data-testid="bottom-primary-cta"
          >
            返回工作台
          </RouterLink>
          <RouterLink
            v-else
            to="/login"
            class="intro-btn intro-btn-primary intro-btn-lg"
            data-testid="bottom-primary-cta"
          >
            立即进入 WAO
          </RouterLink>
          <RouterLink
            to="/download"
            class="intro-btn intro-btn-ghost intro-btn-lg"
            data-testid="bottom-download-cta"
          >
            下载桌面端
          </RouterLink>
        </div>
      </div>
    </section>

    <footer class="intro-footer">
      <div class="intro-footer-inner">
        <div class="footer-left">
          <img
            :src="BRAND_LOGO_URL"
            alt=""
            class="footer-logo"
            width="18"
            height="18"
            aria-hidden="true"
          />
          <span>WAO Life OS · 克制、本质、常伴左右</span>
        </div>

        <nav class="footer-links" aria-label="页脚导航">
          <RouterLink to="/intro">产品介绍</RouterLink>
          <RouterLink to="/download">桌面端下载</RouterLink>
          <RouterLink to="/breathe" data-testid="footer-breathe-link">呼吸片刻</RouterLink>
          <RouterLink :to="isAuthed ? '/' : '/login'">
            {{ isAuthed ? '返回工作台' : '登录' }}
          </RouterLink>
        </nav>
      </div>

      <div class="intro-site-footer-wrap">
        <SiteFooter />
      </div>
    </footer>

    <!-- 12-tile Bento Detail Inspect Modal -->
    <IntroInspectModal :item="inspectingItem" @close="inspectingItem = null" />
  </div>
</template>

<style scoped>
.intro-page {
  min-height: 100vh;
  background: var(--wao-intro-bg);
  color: var(--wao-intro-text);
  position: relative;
  overflow-x: clip;
  font-family: var(--wao-font);
  line-height: 1.6;
}

.intro-ambient-glow {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 580px;
  background: var(--wao-intro-brand-glow);
  pointer-events: none;
  z-index: 0;
}

.intro-ambient-grid {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 520px;
  background-image: radial-gradient(var(--wao-intro-grid-dot) 1px, transparent 1px);
  background-size: 24px 24px;
  mask-image: linear-gradient(to bottom, var(--wao-intro-bg) 0%, transparent 100%);
  pointer-events: none;
  z-index: 0;
}

/* Sticky Topbar */
.intro-nav {
  position: sticky;
  top: 0;
  z-index: var(--wao-z-sticky);
  background: var(--wao-intro-nav-bg);
  backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--wao-intro-border);
}

.intro-nav-inner {
  max-width: 1140px;
  margin: 0 auto;
  padding: 12px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.intro-brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--wao-intro-text);
  text-decoration: none;
  flex-shrink: 0;
}

.intro-brand:hover {
  color: var(--wao-intro-text);
  text-decoration: none;
}

.brand-mark {
  width: 24px;
  height: 24px;
  display: block;
}

.brand-word {
  font-size: var(--wao-intro-text-md);
  font-weight: 700;
  letter-spacing: -0.02em;
}

.brand-tag {
  padding: 2px 7px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
}

.intro-anchors {
  display: flex;
  align-items: center;
  gap: 22px;
}

.intro-anchors a {
  color: var(--wao-intro-text-2);
  text-decoration: none;
  font-size: var(--wao-intro-text-sm);
  font-weight: 500;
  transition: color 0.15s ease;
}

.intro-anchors a:hover {
  color: var(--wao-intro-text);
  text-decoration: none;
}

.intro-nav-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.theme-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  gap: 2px;
  background: var(--wao-intro-surface-2);
  border: 1px solid var(--wao-intro-border);
  border-radius: var(--wao-intro-radius-sm);
}

.theme-btn {
  border: 0;
  background: transparent;
  color: var(--wao-intro-text-3);
  padding: 4px 8px;
  border-radius: var(--wao-intro-radius-xs);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 500;
  cursor: pointer;
  line-height: 1.3;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.theme-btn:hover {
  color: var(--wao-intro-text);
}

.theme-btn.active {
  background: var(--wao-intro-surface-3);
  color: var(--wao-intro-text);
  font-weight: 600;
}

.intro-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: var(--wao-intro-radius-sm);
  font-size: var(--wao-intro-text-sm);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition:
    transform 0.15s ease,
    background-color 0.15s ease,
    border-color 0.15s ease;
}

.intro-btn:hover {
  text-decoration: none;
  transform: translateY(-1px);
}

.intro-btn-primary {
  background: var(--wao-intro-btn-primary-bg);
  color: var(--wao-intro-btn-primary-fg);
  border: 1px solid transparent;
}

.intro-btn-primary:hover {
  background: var(--wao-intro-btn-primary-hover);
  color: var(--wao-intro-btn-primary-fg);
}

.intro-btn-ghost {
  background: var(--wao-intro-btn-ghost-bg);
  color: var(--wao-intro-text);
  border: 1px solid var(--wao-intro-border-strong);
}

.intro-btn-ghost:hover {
  background: var(--wao-intro-btn-ghost-hover);
  border-color: var(--wao-intro-border-hover);
  color: var(--wao-intro-text);
}

.intro-btn-lg {
  padding: 10px 20px;
  font-size: var(--wao-intro-text-base);
}

/* Main Container */
.intro-container {
  max-width: 1140px;
  margin: 0 auto;
  padding: 0 24px;
  position: relative;
  z-index: 1;
}

/* Hero */
.intro-hero {
  text-align: center;
  padding: 38px 0 54px;
}

.nowrap-phrase {
  white-space: nowrap;
}

.hero-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 13px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface);
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-xs);
  margin-bottom: 18px;
}

.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-intro-brand);
}

.hero-title {
  margin: 0 auto 14px;
  max-width: 820px;
  font-size: var(--wao-intro-text-hero);
  line-height: 1.14;
  letter-spacing: -0.036em;
  font-weight: 700;
  color: var(--wao-intro-text);
}

.hero-lead {
  margin: 0 auto 24px;
  max-width: 720px;
  font-size: var(--wao-intro-text-md);
  color: var(--wao-intro-text-2);
  line-height: 1.68;
}

.hero-cta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-bottom: 34px;
}

/* Shared Section Chrome */
.intro-section {
  padding: 72px 0;
  border-top: 1px solid var(--wao-intro-border);
}

.sec-head {
  max-width: 660px;
  margin-bottom: 30px;
}

.sec-kicker {
  font-size: var(--wao-intro-text-xs);
  font-family: var(--wao-font-mono);
  color: var(--wao-intro-brand-text);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin-bottom: 8px;
  font-weight: 600;
}

.sec-title {
  margin: 0 0 10px;
  font-size: var(--wao-intro-text-h2);
  line-height: 1.18;
  letter-spacing: -0.028em;
  color: var(--wao-intro-text);
  font-weight: 700;
}

.sec-desc {
  margin: 0;
  font-size: var(--wao-intro-text-md);
  color: var(--wao-intro-text-2);
  line-height: 1.65;
}

/* Philosophy Compare */
.compare-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.compare-card {
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
  border-radius: var(--wao-intro-radius-lg);
  padding: 22px 24px;
  display: grid;
  gap: 16px;
  align-content: start;
}

.compare-card-wao {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-compare-wao-bg);
  box-shadow: var(--wao-intro-shadow-card);
}

.compare-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.compare-badge {
  padding: 4px 10px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
}

.compare-badge-brand {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}

.compare-sub {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.compare-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 12px;
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text-2);
  line-height: 1.6;
}

.compare-list-wao {
  color: var(--wao-intro-text);
}

.compare-list li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  text-wrap: pretty;
}

.cmp-mark {
  width: 19px;
  height: 19px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
  margin-top: 3px;
  flex-shrink: 0;
}

.cmp-mark-muted {
  background: var(--wao-intro-surface-3);
  color: var(--wao-intro-text-3);
}

.cmp-mark-brand {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}

/* FAQ Accordion */
.faq-list {
  display: grid;
  gap: 10px;
}

.faq-item {
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
  border-radius: var(--wao-intro-radius-md);
  overflow: hidden;
  transition: border-color 0.16s ease;
}

.faq-item.open {
  border-color: var(--wao-intro-border-strong);
}

.faq-trigger {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--wao-intro-text);
  padding: 16px 18px;
  text-align: left;
  font-size: var(--wao-intro-text-md);
  font-weight: 600;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.faq-q-text {
  line-height: 1.45;
}

.faq-plus {
  width: 24px;
  height: 24px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-intro-text-base);
  flex-shrink: 0;
}

.faq-panel {
  padding: 0 18px 18px;
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text-2);
  line-height: 1.7;
}

/* Bottom CTA Band */
.intro-cta-band {
  position: relative;
  border-top: 1px solid var(--wao-intro-border);
  padding: 68px 24px;
  text-align: center;
  overflow: hidden;
}

.intro-cta-glow {
  position: absolute;
  inset: 0;
  background: var(--wao-intro-cta-glow);
  pointer-events: none;
}

.cta-inner {
  position: relative;
  z-index: 1;
  max-width: 600px;
  margin: 0 auto;
  display: grid;
  justify-items: center;
  gap: 12px;
}

.cta-emblem {
  width: 60px;
  height: 60px;
  border-radius: var(--wao-intro-radius-lg);
  border: 1px solid var(--wao-intro-brand-line);
  background: var(--wao-intro-surface);
  box-shadow: var(--wao-intro-shadow-card);
  display: grid;
  place-items: center;
  margin-bottom: 4px;
}

.cta-logo {
  width: 34px;
  height: 34px;
}

.cta-title {
  margin: 0;
  font-size: var(--wao-intro-text-cta);
  letter-spacing: -0.028em;
  color: var(--wao-intro-text);
  font-weight: 700;
}

.cta-desc {
  margin: 0 0 8px;
  font-size: var(--wao-intro-text-md);
  color: var(--wao-intro-text-2);
}

.cta-actions {
  margin-bottom: 0;
}

/* Footer */
.intro-footer {
  border-top: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
}

.intro-footer-inner {
  max-width: 1140px;
  margin: 0 auto;
  padding: 22px 24px 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
}

.footer-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.footer-logo {
  width: 18px;
  height: 18px;
}

.footer-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 18px;
}

.footer-links a {
  color: var(--wao-intro-text-2);
  text-decoration: none;
  font-size: var(--wao-intro-text-xs);
}

.footer-links a:hover {
  color: var(--wao-intro-text);
  text-decoration: underline;
}

.intro-site-footer-wrap {
  --wao-text-faint: var(--wao-intro-text-3);
  --wao-text-3: var(--wao-intro-text-3);
  --wao-primary: var(--wao-intro-brand-text);
  --wao-line-strong: var(--wao-intro-border-strong);
  border-top: 1px solid var(--wao-intro-border);
}

@media (max-width: 860px) {
  .intro-anchors {
    display: none;
  }

  .compare-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .intro-nav-inner {
    padding: 10px 14px;
    gap: 8px;
  }

  .brand-tag,
  .nav-secondary-cta {
    display: none;
  }

  .theme-btn {
    padding: 4px 6px;
    font-size: var(--wao-intro-text-2xs);
  }

  .intro-btn {
    min-height: 36px;
    padding: 7px 14px;
    font-size: var(--wao-intro-text-xs);
  }

  .intro-btn-lg {
    min-height: 44px;
    padding: 10px 18px;
    font-size: var(--wao-intro-text-sm);
  }

  .intro-container {
    padding: 0 16px;
  }

  .intro-hero {
    padding: 34px 0 44px;
  }

  .hero-lead {
    text-wrap: balance;
  }

  .hero-lead br {
    display: none;
  }

  .intro-section {
    padding: 52px 0;
  }

  .compare-card {
    padding: 18px;
  }

  .faq-trigger {
    padding: 14px 15px;
    font-size: var(--wao-intro-text-base);
  }

  .faq-panel {
    padding: 0 15px 15px;
    font-size: var(--wao-intro-text-sm);
  }

  .intro-cta-band {
    padding: 48px 16px;
  }

  .intro-footer-inner {
    padding: 18px 16px 10px;
  }
}

@media (max-width: 480px) {
  .hero-title {
    font-size: var(--wao-intro-text-hero-mobile);
    letter-spacing: -0.025em;
    line-height: 1.24;
  }
}
</style>
