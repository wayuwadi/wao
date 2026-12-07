<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { fetchPublicSiteInfo, type SiteInfo } from '@/api/system'
import WaoLogo from '@/components/WaoLogo.vue'
import { desktopHost } from '@/utils/desktopHost'
import { useIsMobile } from '@/composables/viewport'

const props = defineProps<{
  /** 登录后应用的悬浮新建入口会占据手机右下角，需为它额外留白。 */
  reserveMobileActions?: boolean
  /** 应用壳右下角的品牌签名，独立于侧栏折叠状态。 */
  showBrand?: boolean
  /** 任务工作区的手机页脚只保留浏览器入口与备案链接。 */
  compactMobile?: boolean
}>()
// Both packaged clients install the bridge before the shared app starts.
const showSiteFooter = !desktopHost()
const isMobile = useIsMobile()
const compact = computed(() => props.compactMobile && isMobile.value)

const site = ref<SiteInfo | null>(null)

onMounted(async () => {
  if (!showSiteFooter) return
  try {
    site.value = await fetchPublicSiteInfo()
  } catch {
    /* 备案接口短暂不可用时不影响页面主体功能。 */
  }
})
</script>

<template>
  <footer
    v-if="showSiteFooter"
    class="site-footer"
    :class="{ 'reserve-mobile-actions': reserveMobileActions, 'has-brand': showBrand && !compact, 'compact-mobile': compact }"
    aria-label="网站备案信息"
  >
    <div class="footer-info">
      <a href="/download">浏览器使用</a>
      <span v-if="!compact" class="separator">·</span>
      <span v-if="!compact">© {{ new Date().getFullYear() }} {{ site?.siteName ?? 'WAO' }}</span>
      <span v-if="!compact && site?.description" class="separator">·</span>
      <span v-if="!compact && site?.description">{{ site?.description }}</span>
      <span v-if="site?.icpNumber" class="separator">·</span>
      <a v-if="site?.icpNumber" :href="site?.icpUrl" target="_blank" rel="noopener noreferrer">{{
        site?.icpNumber
      }}</a>
    </div>
    <span v-if="showBrand && !compact" class="footer-brand"><WaoLogo wordmark /><span class="brand-tagline">Life OS</span></span>
  </footer>
</template>

<style scoped>
.site-footer {
  min-height: 44px;
  box-sizing: border-box;
  padding: 12px 20px 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--wao-text-faint, #979baa);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}
.site-footer a {
  color: inherit;
  text-decoration: none;
}
.footer-info { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.site-footer.has-brand { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; color: var(--wao-text-3, #5a5e6b); }
.footer-brand { display: inline-flex; align-items: center; gap: 5px; justify-self: end; white-space: nowrap; }
.footer-brand :deep(.wao-logo) { gap: 5px; }
.footer-brand :deep(.wao-logo-symbol) { width: 21px; height: 21px; }
.footer-brand :deep(.wao-logo-name) { font-size: 12px; font-weight: 500; }
.site-footer a:hover {
  color: var(--wao-primary, #4358d6);
  text-decoration: underline;
}
.separator {
  color: var(--wao-line-strong, #d8dbe5);
}
@media (max-width: 760px) {
  .site-footer {
    padding: 12px 8px calc(12px + env(safe-area-inset-bottom));
    font-size: var(--wao-font-caption);
  }
  .site-footer.reserve-mobile-actions {
    padding: 12px 52px calc(58px + env(safe-area-inset-bottom)) 8px;
  }
  .site-footer.has-brand { gap: 8px; }
  .footer-brand .brand-tagline { display: none; }
  .site-footer.compact-mobile {
    flex: 0 0 auto;
    min-height: 44px;
    padding: 0 var(--wao-space-1);
    color: var(--wao-text-3);
  }
  .site-footer.compact-mobile.reserve-mobile-actions {
    padding-right: calc(var(--wao-space-1) * 7);
  }
}
</style>
