<script setup lang="ts">
import { RouterLink, useRouter } from 'vue-router'
import WaoButton from '@/components/ui/WaoButton.vue'

const router = useRouter()
const previous = router.options.history.state.back
const canGoBack = typeof previous === 'string' && previous.startsWith('/') && !previous.startsWith('//')
</script>

<template>
  <main class="missing-page">
    <section aria-labelledby="missing-heading">
      <p class="eyebrow">WAO · 404</p>
      <h1 id="missing-heading">找不到这个页面</h1>
      <p>地址可能有误，或入口已经调整。你可以检查链接，或从全部功能重新查找。</p>
      <nav aria-label="页面恢复操作">
        <RouterLink class="action-link primary" to="/navigation">查找功能</RouterLink>
        <RouterLink class="action-link" to="/">返回首页</RouterLink>
        <WaoButton v-if="canGoBack" variant="secondary" @click="router.back()">返回上一页</WaoButton>
      </nav>
    </section>
  </main>
</template>

<style scoped>
.missing-page { min-height: 100dvh; display: grid; place-items: center; padding: var(--wao-space-3); background: var(--wao-bg-page); color: var(--wao-text); }
section { width: min(100%, 520px); padding: 28px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); }
.eyebrow { margin: 0; font-size: var(--wao-font-caption); color: var(--wao-text-3); }
h1 { font-size: var(--wao-font-title); font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading); margin: 12px 0; color: var(--wao-text); }
p { margin: 0; line-height: var(--wao-line-body); font-size: var(--wao-font-body); color: var(--wao-text-3); }
nav { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 22px; }
.action-link { display: inline-flex; align-items: center; justify-content: center; min-height: var(--wao-control-height); padding: 8px 16px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); color: var(--wao-text); background: var(--wao-bg-card); font: inherit; font-size: var(--wao-font-body); line-height: 1.5; white-space: nowrap; text-decoration: none; cursor: pointer; }
.action-link:hover { background: var(--wao-bg-hover); text-decoration: none; }
.action-link.primary { background: var(--wao-primary); border-color: var(--wao-primary); color: var(--wao-on-primary); }
.action-link.primary:hover { background: var(--wao-primary-hover); }
.action-link:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
</style>
