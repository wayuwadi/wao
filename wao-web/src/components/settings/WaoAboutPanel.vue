<script setup lang="ts">
import WaoLogo from '@/components/WaoLogo.vue'
import CompanionAvatar from '@/components/companions/CompanionAvatar.vue'
import { COMPANIONS, COMPANION_IDS } from '@/utils/companionIdentity'

const aboutFacts = [
  { label: '产品定位', value: '个人与团队轻协作空间' },
  { label: '支持形态', value: '浏览器 Web 与 Mac 桌面端' },
]

// 已公开且核对过标题的真实产品记录；不在关于页加载成员的私人小记。
const stories = [
  { id: 'a92ad78fc67c4e27b480a7c261fa0830', title: '让首页记住重要日子，也留住空白' },
  { id: '8c5c81f9f4734e2a996d804c7a98d4f6', title: 'WAO 首页新增随机写作入场动画并上线' },
]
</script>

<template>
  <article class="wao-about" aria-labelledby="wao-about-title">
    <h1 id="wao-about-title">关于 WAO</h1>

    <section class="brand-card" aria-labelledby="wao-brand-tagline">
      <div class="brand-head">
        <div class="brand-signature">
          <WaoLogo wordmark />
        </div>
        <h2 id="wao-brand-tagline" class="brand-tagline">让事务有序，让生活留白。</h2>
      </div>
      <dl class="about-kv">
        <div v-for="fact in aboutFacts" :key="fact.label" class="about-kv-row">
          <dt>{{ fact.label }}</dt>
          <dd>{{ fact.value }}</dd>
        </div>
      </dl>
    </section>

    <section class="about-section" aria-labelledby="wao-companions-title">
      <h2 id="wao-companions-title">认识四位伙伴</h2>
      <div class="companions">
        <div v-for="id in COMPANION_IDS" :key="id" class="companion-card">
          <div class="portrait"><CompanionAvatar :identity="id" :size="56" /></div>
          <div class="companion-copy">
            <h3>
              {{ COMPANIONS[id].name }}
              <span class="companion-role">{{ COMPANIONS[id].role }}</span>
            </h3>
            <p>{{ COMPANIONS[id].meaning }}</p>
          </div>
        </div>
      </div>
    </section>

    <section class="about-section" aria-labelledby="wao-more-title">
      <h2 id="wao-more-title">相关资源</h2>
      <div class="resource-links">
        <a class="about-link" href="/design" target="_blank" rel="noopener noreferrer">
          <i class="ri-layout-grid-line" aria-hidden="true"></i>
          <span><strong>设计参考</strong></span>
          <i class="ri-external-link-line" aria-hidden="true"></i>
        </a>
        <a class="about-link brand-resource-link" href="/brand/guide.html" target="_blank" rel="noopener noreferrer">
          <i class="ri-palette-line" aria-hidden="true"></i>
          <span><strong>品牌与素材</strong></span>
          <i class="ri-external-link-line" aria-hidden="true"></i>
        </a>
        <a class="about-link" href="/download" target="_blank" rel="noopener noreferrer">
          <i class="ri-window-line" aria-hidden="true"></i>
          <span><strong>浏览器使用</strong></span>
          <i class="ri-external-link-line" aria-hidden="true"></i>
        </a>
      </div>

      <div class="stories">
        <a v-for="story in stories" :key="story.id" class="about-link story-link" :href="`/s/d/${story.id}`" target="_blank" rel="noopener noreferrer">
          <span><strong>{{ story.title }}</strong></span>
          <i class="ri-external-link-line" aria-hidden="true"></i>
        </a>
      </div>
    </section>
  </article>
</template>

<style scoped>
.wao-about {
  max-width: 780px;
  color: var(--wao-text);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-3);
}

h1 {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}

h2,
h3,
p {
  margin: 0;
}

.brand-card {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}

.brand-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
}

.brand-signature {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  color: var(--wao-text);
}

.brand-signature :deep(.wao-logo-symbol) {
  width: 32px;
  height: 32px;
}

.brand-signature :deep(.wao-logo-name) {
  font-size: var(--wao-font-title);
}

.brand-tagline {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-body);
  color: var(--wao-text-3);
}

.about-kv {
  margin: 0;
  border-top: 1px solid var(--wao-divider);
}

.about-kv-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 10px 0;
  border-bottom: 1px solid var(--wao-divider);
}

.about-kv-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.about-kv-row dt {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.about-kv-row dd {
  margin: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  text-align: right;
}

.about-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.about-section > h2 {
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.companions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.companion-card {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}

.portrait {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
}

.companion-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.companion-copy h3 {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.companion-role {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  color: var(--wao-text-3);
}

.companion-copy p {
  font-size: var(--wao-font-help);
  line-height: 1.5;
  color: var(--wao-text-2);
}

.resource-links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.about-link {
  box-sizing: border-box;
  display: flex;
  gap: var(--wao-space-1);
  align-items: center;
  padding: 12px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text);
  background: var(--wao-bg-card);
  text-decoration: none;
  transition: border-color 0.16s ease, background-color 0.16s ease;
}

.about-link:hover {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}

.about-link:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.about-link > i:first-child {
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
}

.about-link > i:last-child {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  flex: none;
}

.about-link > span {
  flex: 1;
  min-width: 0;
}

.about-link strong {
  display: block;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.stories {
  border-top: 1px solid var(--wao-divider);
}

.story-link {
  padding: 11px 0;
  border: 0;
  border-bottom: 1px solid var(--wao-divider);
  border-radius: 0;
  background: transparent;
}

.story-link:hover {
  background: transparent;
}

.story-link:hover strong {
  color: var(--wao-primary-text);
}

@media (max-width: 650px) {
  .companions,
  .resource-links {
    grid-template-columns: 1fr;
  }
}
</style>
