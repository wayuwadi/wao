<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import SiteFooter from '@/components/SiteFooter.vue'
import IntroAmbientLayer from '@/components/intro/IntroAmbientLayer.vue'
import IntroHeroWindow from '@/components/intro/IntroHeroWindow.vue'
import IntroCoreHub from '@/components/intro/IntroCoreHub.vue'
import IntroFlowsStage from '@/components/intro/IntroFlowsStage.vue'
import IntroDetailsGallery from '@/components/intro/IntroDetailsGallery.vue'
import IntroInspectModal from '@/components/intro/IntroInspectModal.vue'
import { useIntroStageEngine } from '@/composables/useIntroStageEngine'
import {
  BRAND_LOGO_URL,
  FAQ_ITEMS,
  HERO_METRICS,
  INTRO_ACTS,
  INTRO_THEMES,
  INTRO_THEME_STORAGE_KEY,
  type BentoDetailItem,
  type IntroTheme,
} from '@/data/introLanding'

const session = useSessionStore()
const pageRef = ref<HTMLElement | null>(null)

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
const previousRootColorScheme =
  typeof document !== 'undefined' ? document.documentElement.style.colorScheme : ''

function syncRootScrollbar(theme: IntroTheme) {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.introScrollbar = theme
  document.documentElement.style.colorScheme = theme === 'light' ? 'light' : 'dark'
}

watch(introTheme, (theme) => syncRootScrollbar(theme), { immediate: true })

onUnmounted(() => {
  if (typeof document === 'undefined') return
  delete document.documentElement.dataset.introScrollbar
  document.documentElement.style.colorScheme = previousRootColorScheme
})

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

const navActs = computed(() => INTRO_ACTS.filter((act) => Boolean(act.navLabel)))

const {
  activeActIndex,
  scrollProgress,
  scrollPercentLabel,
  scrollSpeed,
  reducedMotion,
  jumpToAct,
} = useIntroStageEngine({
  rootRef: pageRef,
  actCount: INTRO_ACTS.length,
  isModalOpen: () => inspectingItem.value !== null,
})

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
  <div
    ref="pageRef"
    class="intro-page"
    :data-intro-theme="introTheme"
    :data-reduced-motion="reducedMotion ? 'true' : 'false'"
    data-testid="intro-page"
  >
    <div class="intro-ambient-glow" aria-hidden="true" />
    <IntroAmbientLayer
      :progress="scrollProgress"
      :scroll-speed="scrollSpeed"
      :reduced-motion="reducedMotion"
      :theme="introTheme"
    />

    <!-- Centered Floating Glass Nav Island -->
    <header class="nav-wrap">
      <nav class="nav-island" aria-label="WAO 官网主导航" data-testid="intro-nav-island">
        <RouterLink
          to="/intro"
          class="nav-brand"
          aria-label="WAO 官网首页"
          @click.prevent="jumpToAct(0)"
        >
          <img
            :src="BRAND_LOGO_URL"
            alt=""
            class="brand-mark"
            width="22"
            height="22"
            aria-hidden="true"
          />
          <span class="brand-word">WAO</span>
        </RouterLink>

        <div class="nav-links">
          <button
            v-for="act in navActs"
            :key="act.id"
            type="button"
            class="nav-link"
            :class="{ active: activeActIndex === act.index }"
            :data-testid="`nav-jump-${act.index}`"
            @click="jumpToAct(act.index)"
          >
            {{ act.navLabel }}
          </button>
        </div>

        <span class="nav-sep" aria-hidden="true" />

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
          v-if="isAuthed"
          to="/"
          class="nav-cta"
          data-testid="nav-primary-cta"
        >
          返回工作台
        </RouterLink>
        <RouterLink
          v-else
          to="/login"
          class="nav-cta"
          data-testid="nav-primary-cta"
        >
          登录
        </RouterLink>
      </nav>
    </header>

    <!-- Right Vernier Telemetry Rail -->
    <aside class="vernier-rail" aria-label="滚动目录游标" data-testid="vernier-rail">
      <div class="vernier-pct wao-mono wao-tabular" data-testid="vernier-pct">
        {{ scrollPercentLabel }}
      </div>
      <button
        v-for="act in INTRO_ACTS"
        :key="act.id"
        type="button"
        class="vernier-dot"
        :class="{ active: activeActIndex === act.index }"
        :aria-current="activeActIndex === act.index ? 'location' : undefined"
        :data-testid="`vernier-dot-${act.index}`"
        @click="jumpToAct(act.index)"
      >
        <span class="vernier-lbl wao-mono">{{ act.code }}</span>
        <span class="vernier-pip" aria-hidden="true" />
      </button>
    </aside>

    <main class="intro-main">
      <!-- ACT 01: COCKPIT -->
      <section id="top" class="act" data-act-index="0" data-act-snap="full">
        <div class="act-inner">
          <div class="kicker wao-mono">
            <span class="kicker-dot" aria-hidden="true" />
            <span>AI-NATIVE LIFE OS</span>
          </div>

          <h1 class="hero-title">一个空间，把沟通、知识与 AI 织成日常</h1>
          <p class="act-sub">
            私密即时协同、飞书级文档画板、录音书摘与数字分身，融于同一座安静驾驶舱。
          </p>

          <div class="hero-actions">
            <RouterLink
              v-if="isAuthed"
              to="/"
              class="intro-btn intro-btn-primary"
              data-testid="hero-primary-cta"
            >
              返回工作台
            </RouterLink>
            <RouterLink
              v-else
              to="/login"
              class="intro-btn intro-btn-primary"
              data-testid="hero-primary-cta"
            >
              立即进入工作区
            </RouterLink>
            <button
              type="button"
              class="intro-btn intro-btn-ghost"
              data-testid="hero-explore-btn"
              @click="jumpToAct(1)"
            >
              探索智能光核 ↓
            </button>
          </div>

          <IntroHeroWindow />

          <div class="hero-metrics">
            <div v-for="metric in HERO_METRICS" :key="metric.value" class="metric-item">
              <div class="metric-val wao-mono">{{ metric.value }}</div>
              <div class="metric-lbl">{{ metric.label }}</div>
            </div>
          </div>
        </div>
      </section>

      <!-- ACT 02: CORE HUB -->
      <section id="hub" class="act" data-act-index="1" data-act-snap="full">
        <div class="act-inner">
          <div class="kicker wao-mono">
            <span class="kicker-dot" aria-hidden="true" />
            <span>02 · CORE HUB</span>
          </div>

          <h2 class="act-title">一颗智能光核，串联你的全部输入与行动</h2>
          <p class="act-sub">悬停或点击 4 枚能力节点观察光束汇聚，按住中央光核体验脉冲共鸣。</p>

          <IntroCoreHub :reduced-motion="reducedMotion" :theme="introTheme" />
        </div>
      </section>

      <!-- ACT 03: FLOWS -->
      <section id="flows" class="act" data-act-index="2" data-act-snap="full">
        <div class="act-inner">
          <div class="kicker wao-mono">
            <span class="kicker-dot" aria-hidden="true" />
            <span>03 · CORE FLOWS</span>
          </div>

          <h2 class="act-title">四条自然闭环，取代十几个碎片工具</h2>
          <p class="act-sub">高频日常在同一上下文自然衔接，零切换损耗。</p>

          <IntroFlowsStage />
        </div>
      </section>

      <!-- ACT 04: DETAILS GALLERY -->
      <section id="gallery" class="act" data-act-index="3" data-act-snap="entry">
        <div class="act-inner">
          <div class="kicker wao-mono">
            <span class="kicker-dot" aria-hidden="true" />
            <span>04 · CRAFTED DETAILS</span>
          </div>

          <h2 class="act-title">打磨到像素级的日常细节</h2>
          <p class="act-sub">横滑浏览 6 项高频工艺，点击卡片检视详情。</p>

          <IntroDetailsGallery @inspect="inspectingItem = $event" />
        </div>
      </section>

      <!-- ACT 05: START -->
      <section id="start" class="act act-start" data-act-index="4" data-act-snap="full">
        <div class="start-glow" aria-hidden="true" />
        <div class="act-inner">
          <div class="kicker wao-mono">
            <span class="kicker-dot" aria-hidden="true" />
            <span>05 · START WITH WAO</span>
          </div>

          <h2 class="act-title">私密、克制，只为高频日常而建</h2>
          <p class="act-sub">三端同源接力，打开浏览器或桌面端即可开始。</p>

          <div class="start-cards">
            <article class="start-card start-card-primary">
              <div class="start-card-tag wao-mono">WEB</div>
              <h3 class="start-card-title">Web 工作台</h3>
              <p class="start-card-desc">
                即开即用聊天、文档、导图、待办、录音与书房。
              </p>
              <RouterLink
                v-if="isAuthed"
                to="/"
                class="intro-btn intro-btn-primary"
                data-testid="bottom-primary-cta"
              >
                返回工作台
              </RouterLink>
              <RouterLink
                v-else
                to="/login"
                class="intro-btn intro-btn-primary"
                data-testid="bottom-primary-cta"
              >
                立即进入 WAO
              </RouterLink>
            </article>

            <article class="start-card">
              <div class="start-card-tag wao-mono">MACOS · IOS</div>
              <h3 class="start-card-title">macOS &amp; iOS 原生协同</h3>
              <p class="start-card-desc">
                伴随视频浮窗、全局查词、⌘⇧Y 录音与 Orca 中继。
              </p>
              <RouterLink
                to="/download"
                class="intro-btn intro-btn-ghost"
                data-testid="bottom-download-cta"
              >
                下载桌面端
              </RouterLink>
            </article>
          </div>
        </div>
      </section>

      <!-- TAIL 06: FREE SCROLL FAQ + FOOTER -->
      <section id="faq" class="faq-section" data-act-index="5" data-act-snap="free">
        <div class="faq-inner">
          <div class="kicker wao-mono">
            <span class="kicker-dot" aria-hidden="true" />
            <span>06 · FAQ</span>
          </div>
          <h2 class="act-title">常见问题</h2>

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
                <span class="faq-plus wao-mono" aria-hidden="true">
                  {{ isFaqOpen(faq.id) ? '−' : '+' }}
                </span>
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
        </div>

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
              <button type="button" class="footer-top-btn" @click="jumpToAct(0)">回到顶部</button>
              <RouterLink to="/download" data-testid="nav-download-cta">桌面端下载</RouterLink>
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
      </section>
    </main>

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
  transition:
    background-color 0.4s cubic-bezier(0.22, 1, 0.36, 1),
    color 0.3s cubic-bezier(0.22, 1, 0.36, 1);
}

.intro-ambient-glow {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 540px;
  background: var(--wao-intro-brand-glow);
  pointer-events: none;
  z-index: 0;
}

/* Floating Centered Glass Capsule Nav */
.nav-wrap {
  position: fixed;
  top: 14px;
  left: 0;
  right: 0;
  z-index: var(--wao-z-sticky);
  display: flex;
  justify-content: center;
  padding: 0 16px;
  pointer-events: none;
}

.nav-island {
  pointer-events: auto;
  height: 50px;
  padding: 5px 7px 5px 16px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-nav-bg);
  border: 1px solid var(--wao-intro-border-strong);
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  box-shadow: var(--wao-intro-nav-shadow);
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: 100%;
}

.nav-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--wao-intro-text);
  text-decoration: none;
  flex-shrink: 0;
}

.nav-brand:hover {
  color: var(--wao-intro-text);
  text-decoration: none;
}

.brand-mark {
  width: 22px;
  height: 22px;
  display: block;
}

.brand-word {
  font-size: var(--wao-intro-text-base);
  font-weight: 700;
  letter-spacing: 0.04em;
}

.nav-links {
  display: flex;
  align-items: center;
  gap: 3px;
}

.nav-link {
  border: 0;
  background: transparent;
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-xs);
  font-weight: 500;
  padding: 6px 11px;
  border-radius: var(--wao-intro-radius-pill);
  cursor: pointer;
  white-space: nowrap;
  transition:
    color 0.2s ease,
    background-color 0.2s ease;
}

.nav-link:hover,
.nav-link.active {
  color: var(--wao-intro-text);
  background: var(--wao-intro-surface-hover);
}

.nav-sep {
  width: 1px;
  height: 18px;
  background: var(--wao-intro-border-strong);
  flex-shrink: 0;
}

.theme-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  background: var(--wao-intro-surface-2);
  border: 1px solid var(--wao-intro-border);
  border-radius: var(--wao-intro-radius-pill);
  padding: 2px;
  flex-shrink: 0;
}

.theme-btn {
  border: 0;
  background: transparent;
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 500;
  padding: 4px 9px;
  border-radius: var(--wao-intro-radius-pill);
  cursor: pointer;
  white-space: nowrap;
  line-height: 1.3;
  transition:
    background-color 0.18s ease,
    color 0.18s ease;
}

.theme-btn:hover {
  color: var(--wao-intro-text);
}

.theme-btn.active {
  background: var(--wao-intro-seg-active-bg);
  color: var(--wao-intro-seg-active-fg);
  font-weight: 600;
}

.nav-cta {
  height: 36px;
  padding: 0 15px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-btn-primary-bg);
  color: var(--wao-intro-btn-primary-fg);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  flex-shrink: 0;
  box-shadow: var(--wao-intro-btn-primary-shadow);
  transition:
    transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1),
    filter 0.2s ease;
}

.nav-cta:hover {
  color: var(--wao-intro-btn-primary-fg);
  text-decoration: none;
  transform: translateY(-1px);
  filter: brightness(1.06);
}

/* Right Vernier Rail */
.vernier-rail {
  position: fixed;
  right: 18px;
  top: 50%;
  transform: translateY(-50%);
  z-index: var(--wao-z-sticky);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
  padding: 10px 6px;
}

.vernier-pct {
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--wao-intro-vernier-pct);
  margin-bottom: 4px;
  user-select: none;
}

.vernier-dot {
  border: 0;
  background: transparent;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  color: var(--wao-intro-vernier-label);
  font-size: var(--wao-intro-text-2xs);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  transition: color 0.24s ease;
}

.vernier-lbl {
  opacity: 0;
  transform: translateX(8px);
  transition:
    opacity 0.24s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  white-space: nowrap;
}

.vernier-rail:hover .vernier-lbl,
.vernier-dot:focus-visible .vernier-lbl,
.vernier-dot.active .vernier-lbl {
  opacity: 1;
  transform: translateX(0);
}

.vernier-pip {
  width: 14px;
  height: 2px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-vernier-pip);
  transition:
    width 0.34s cubic-bezier(0.34, 1.56, 0.64, 1),
    background-color 0.24s ease,
    box-shadow 0.24s ease;
}

.vernier-dot:hover .vernier-pip {
  width: 22px;
  background: var(--wao-intro-vernier-pip-hover);
}

.vernier-dot.active {
  color: var(--wao-intro-vernier-label-active);
  font-weight: 700;
}

.vernier-dot.active .vernier-pip {
  width: 30px;
  background: var(--wao-intro-vernier-pip-active);
  box-shadow: var(--wao-intro-vernier-pip-shadow);
}

/* Acts Stage Layout */
.intro-main {
  position: relative;
  z-index: 2;
}

.act {
  min-height: 100vh;
  width: 100%;
  padding: 82px 116px 40px 116px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  position: relative;
}

.act-inner {
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  position: relative;
  z-index: 1;
}

.kicker {
  font-size: var(--wao-intro-text-2xs);
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--wao-intro-brand-text);
  margin-bottom: 12px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}

.kicker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-intro-brand);
  box-shadow: var(--wao-intro-vernier-pip-shadow);
}

.hero-title,
.act-title {
  margin: 0;
  text-align: center;
  letter-spacing: -0.03em;
  line-height: 1.15;
  font-weight: 700;
  color: var(--wao-intro-text);
  background: var(--wao-intro-heading-grad);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
}

.hero-title {
  font-size: var(--wao-intro-text-hero);
  max-width: 960px;
  text-wrap: balance;
}

.act-title {
  font-size: var(--wao-intro-text-h2);
  max-width: 780px;
}

.act-sub {
  margin: 12px 0 0;
  font-size: var(--wao-intro-text-md);
  color: var(--wao-intro-text-2);
  text-align: center;
  max-width: 620px;
  line-height: 1.65;
}

/* Shared Buttons */
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  margin: 20px 0 24px;
}

.intro-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 10px 22px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-base);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition:
    transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1),
    background-color 0.2s ease,
    border-color 0.2s ease,
    filter 0.2s ease;
}

.intro-btn:hover {
  text-decoration: none;
  transform: translateY(-1px);
}

.intro-btn-primary {
  border: 1px solid transparent;
  background: var(--wao-intro-btn-primary-bg);
  color: var(--wao-intro-btn-primary-fg);
  box-shadow: var(--wao-intro-btn-primary-shadow);
}

.intro-btn-primary:hover {
  background: var(--wao-intro-btn-primary-hover);
  color: var(--wao-intro-btn-primary-fg);
}

.intro-btn-ghost {
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-btn-ghost-bg);
  color: var(--wao-intro-text);
}

.intro-btn-ghost:hover {
  background: var(--wao-intro-btn-ghost-hover);
  border-color: var(--wao-intro-border-hover);
  color: var(--wao-intro-text);
}

/* Act 01 Metrics */
.hero-metrics {
  margin-top: 22px;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 40px;
}

.metric-item {
  text-align: center;
}

.metric-val {
  font-size: var(--wao-intro-text-md);
  font-weight: 700;
  color: var(--wao-intro-text);
}

.metric-lbl {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
  margin-top: 2px;
}

/* Act 05 Start */
.act-start {
  overflow: hidden;
}

.start-glow {
  position: absolute;
  inset: 0;
  background: var(--wao-intro-cta-glow);
  pointer-events: none;
}

.start-cards {
  margin-top: 30px;
  width: 100%;
  max-width: 780px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}

.start-card {
  border-radius: var(--wao-intro-radius-lg);
  background: var(--wao-intro-bg-elev);
  border: 1px solid var(--wao-intro-border-strong);
  box-shadow: var(--wao-intro-shadow-card);
  backdrop-filter: blur(18px);
  padding: 26px;
  text-align: left;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.start-card-primary {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-compare-wao-bg);
}

.start-card-tag {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-brand-text);
  letter-spacing: 0.1em;
  font-weight: 600;
}

.start-card-title {
  margin: 0;
  font-size: var(--wao-intro-text-xl);
  font-weight: 700;
  color: var(--wao-intro-text);
}

.start-card-desc {
  margin: 0 0 10px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.65;
  flex: 1;
}

/* Tail 06: Free-Scroll FAQ + Footer */
.faq-section {
  width: 100%;
  border-top: 1px solid var(--wao-intro-border);
  padding: 68px 116px 0 116px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.faq-inner {
  width: 100%;
  max-width: 760px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.faq-list {
  width: 100%;
  margin-top: 26px;
  display: grid;
  gap: 10px;
}

.faq-item {
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-bg-elev);
  border-radius: var(--wao-intro-radius-md);
  overflow: hidden;
  transition: border-color 0.18s ease;
}

.faq-item.open {
  border-color: var(--wao-intro-border-strong);
}

.faq-trigger {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--wao-intro-text);
  padding: 15px 18px;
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
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-brand-text);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-intro-text-base);
  flex-shrink: 0;
}

.faq-panel {
  padding: 0 18px 16px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.7;
}

/* Footer */
.intro-footer {
  width: 100%;
  max-width: 760px;
  margin-top: 44px;
  border-top: 1px solid var(--wao-intro-border);
}

.intro-footer-inner {
  padding: 20px 0 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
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
  gap: 16px;
}

.footer-links a,
.footer-top-btn {
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--wao-intro-text-2);
  text-decoration: none;
  font-size: var(--wao-intro-text-xs);
  cursor: pointer;
}

.footer-links a:hover,
.footer-top-btn:hover {
  color: var(--wao-intro-brand-text);
  text-decoration: underline;
}

.intro-site-footer-wrap {
  --wao-text-faint: var(--wao-intro-text-3);
  --wao-text-3: var(--wao-intro-text-3);
  --wao-primary: var(--wao-intro-brand-text);
  --wao-line-strong: var(--wao-intro-border-strong);
  border-top: 1px solid var(--wao-intro-border);
}

@media (max-width: 1023px) {
  .vernier-rail,
  .nav-links,
  .nav-sep {
    display: none;
  }

  .act {
    min-height: auto;
    padding: 86px 20px 48px;
  }

  .faq-section {
    padding: 56px 20px 0;
  }

  .start-cards {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .nav-wrap {
    top: 10px;
    padding: 0 10px;
  }

  .nav-island {
    height: 50px;
    padding: 5px 6px 5px 12px;
    gap: 8px;
  }

  .brand-word {
    font-size: var(--wao-intro-text-sm);
  }

  .theme-seg {
    padding: 2px;
  }

  .theme-btn {
    min-height: 32px;
    padding: 0 9px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .nav-cta {
    min-height: 36px;
    height: 36px;
    padding: 0 14px;
    font-size: var(--wao-intro-text-xs);
  }

  .hero-title {
    font-size: var(--wao-intro-text-hero-mobile);
    line-height: 1.24;
  }

  .act-sub {
    font-size: var(--wao-intro-text-base);
  }

  .hero-metrics {
    gap: 20px;
  }

  .faq-trigger {
    padding: 14px;
    font-size: var(--wao-intro-text-base);
  }

  .faq-panel {
    padding: 0 14px 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .intro-page,
  .vernier-lbl,
  .vernier-pip,
  .intro-btn,
  .nav-cta {
    transition: none;
  }
}
</style>
