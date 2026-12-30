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
  /** 公开官网在移动端居中完整保留版权信息，不影响工作区既有紧凑页脚。 */
  showCopyrightOnMobile?: boolean
}>()
// Both packaged clients install the bridge before the shared app starts.
const showSiteFooter = !desktopHost()
const isMobile = useIsMobile()
const compact = computed(() => isMobile.value)
const showMobileCopyright = computed(() => !compact.value || Boolean(props.showCopyrightOnMobile))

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
    :class="{
      'reserve-mobile-actions': reserveMobileActions,
      'has-brand': showBrand && !compact,
      'compact-mobile': compact,
      'mobile-centered-copyright': compact && showCopyrightOnMobile,
    }"
    aria-label="网站备案信息"
  >
    <div class="footer-info">
      <a href="/download">浏览器使用</a>
      <span v-if="showMobileCopyright" class="separator">·</span>
      <span v-if="showMobileCopyright">© {{ new Date().getFullYear() }} {{ site?.siteName ?? 'WAO' }}</span>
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
    flex: 0 0 auto;
    min-height: 40px;
    padding: var(--wao-space-1) 12px calc(var(--wao-space-1) + env(safe-area-inset-bottom));
    flex-wrap: nowrap;
    justify-content: flex-start;
    color: var(--wao-text-3);
    font-size: var(--wao-font-caption);
  }
  .site-footer .footer-info {
    flex-wrap: nowrap;
    justify-content: flex-start;
    overflow: hidden;
    white-space: nowrap;
  }
  .site-footer .footer-info a,
  .site-footer .footer-info span {
    white-space: nowrap;
  }
  .site-footer.reserve-mobile-actions {
    padding: var(--wao-space-1) 72px var(--wao-space-1) 12px;
  }
  .site-footer.has-brand {
    display: flex;
    gap: 8px;
  }
  .footer-brand { display: none; }
  .site-footer.compact-mobile {
    flex: 0 0 auto;
    min-height: 40px;
    padding: 0 12px;
    color: var(--wao-text-3);
  }
  .site-footer.compact-mobile.reserve-mobile-actions {
    padding-right: 72px;
  }
  .site-footer.mobile-centered-copyright {
    justify-content: center;
    text-align: center;
  }
  .site-footer.mobile-centered-copyright .footer-info {
    justify-content: center;
    flex-wrap: wrap;
    overflow: visible;
  }
}
</style>
