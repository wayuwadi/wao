import { installKnowledgeResume } from '@/utils/knowledgeResume'
import { createRouter, createWebHistory } from 'vue-router'
import { legacyCapabilityRedirect } from '@/utils/capabilityRoutes'
import { desktopHost } from '@/utils/desktopHost'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'

export function legacyNotificationSettingsRedirect() {
  return { path: '/settings', query: { tab: 'notifications' }, replace: true } as const
}

const router = createRouter({
  // Static release paths are independent of the public application's routes.
  history: createWebHistory('/'),
  routes: [
    {
      path: '/communication/window',
      name: 'communication-window',
      component: () => import('@/views/CommunicationView.vue'),
      meta: { module: 'communication' },
    },
    {
      path: '/design',
      name: 'design-reference',
      component: () => import('@/views/DesignReferenceView.vue'),
      meta: { public: true },
    },
    {
      path: '/connection-recovery',
      name: 'connection-recovery',
      component: () => import('@/views/ConnectionRecoveryView.vue'),
      meta: { public: true },
    },
    {
      path: '/intro',
      name: 'intro',
      component: () => import('@/views/IntroView.vue'),
      meta: { public: true },
    },
    {
      path: '/breathe',
      alias: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/auth/feishu/callback',
      name: 'feishu-callback',
      component: () => import('@/views/FeishuCallbackView.vue'),
      meta: { public: true },
    },
    {
      path: '/auth/claim',
      name: 'auth-claim',
      component: () => import('@/views/AccountClaimView.vue'),
      meta: { public: true },
    },
    {
      path: '/download',
      name: 'client-download',
      component: () => import('@/views/ClientDownloadView.vue'),
      meta: { public: true },
    },
    {
      path: '/download/archive',
      name: 'historical-client-download',
      component: () => import('@/views/HistoricalClientDownloadView.vue'),
      meta: { public: true },
    },
    {
      path: '/desktop',
      name: 'desktop-download',
      component: () => import('@/views/DesktopDownloadView.vue'),
      meta: { public: true },
    },
    // 文件下载页：公开免登录，但要人点一次并过一道人机校验才换得到一次下载。
    {
      path: '/f/:id',
      name: 'file-download',
      component: () => import('@/views/FileDownloadView.vue'),
      meta: { public: true },
    },
    {
      path: '/s/m/:token',
      name: 'material-share',
      component: () => import('@/views/MaterialShareView.vue'),
      meta: { public: true },
    },
    // 任务分享页：公开只读，免登录。/s/t/:id 含子任务；/s/t/:id/:subId 只含该子任务。
    {
      path: '/s/t/:id/:subId?',
      name: 'share-task',
      component: () => import('@/views/ShareTaskView.vue'),
      meta: { public: true },
    },
    // 文档与小记共用作者明确生成的限时令牌分享。
    {
      path: '/s/n/:token',
      name: 'share-note',
      component: () => import('@/views/ShareDocView.vue'),
      meta: { public: true },
    },
    {
      path: '/s/drawing',
      name: 'share-drawing',
      component: () => import('@/views/ShareDrawingView.vue'),
      meta: { public: true },
    },
    // 旧文档 ID 分享页仅显示迁移提示，不再读取正文。
    {
      path: '/s/d/:id',
      name: 'share-doc',
      component: () => import('@/views/ShareDocView.vue'),
      meta: { public: true },
    },
    // “天人一卦”结果分享页：凭不可猜测 token 公开只读，不含成员与私有 AI 对话。
    {
      path: '/s/tianren/:token',
      name: 'share-tianren',
      component: () => import('@/views/TianrenShareView.vue'),
      meta: { public: true },
    },
    {
      path: '/desktop-pet',
      name: 'desktop-pet',
      component: () => import('@/views/DesktopPetView.vue'),
      meta: { public: true },
    },
    ...['/hub', '/skills', '/skills/publish', '/skills/manage', '/skills/reviews', '/skills/:handle/:slug',
      '/pets', '/pets/create', '/pets/manage', '/pets/:id'].map(path => ({ path, redirect: legacyCapabilityRedirect })),
    {
      path: '/',
      component: () => import('@/layouts/CapabilityAwareLayout.vue'),
      children: [
        ...[
          { path: 'capabilities', name: 'capabilities', public: true },
          { path: 'capabilities/skills/:handle/:slug', name: 'capability-skill', public: true },
          { path: 'capabilities/pets/:id', name: 'capability-pet', public: true },
          { path: 'capabilities/publish/:kind(skill|pet)', name: 'capability-publish', public: false },
          { path: 'capabilities/reviews/skill', name: 'capability-review', public: false },
        ].map(item => ({ path: item.path, name: item.name, component: () => import('@/views/CapabilityCenterView.vue'),
          meta: { public: item.public, module: 'capabilities', tabKind: 'module' } })),

        {
          path: '',
          name: 'home',
          beforeEnter: to => to.query.view === 'governance'
            ? { name: 'navigation', query: to.query, hash: to.hash }
            : undefined,
          component: () => import('@/views/HomeView.vue'),
          meta: { module: 'home', tabKind: 'module' },
        },
        {
          path: 'navigation',
          name: 'navigation',
          component: () => import('@/views/NavigationView.vue'),
          meta: { module: 'navigation', tabKind: 'module' },
        },
        {
          path: 'features',
          name: 'changelog',
          component: () => import('@/views/FeatureExplorerView.vue'),
          meta: { module: 'changelog', tabKind: 'module' },
        },
        {
          path: 'changelog',
          redirect: '/features',
        },
        {
          path: 'projects',
          name: 'projects',
          redirect: '/todo',
          meta: { module: 'projects', tabKind: 'module' },
        },
        {
          path: 'projects/:id',
          name: 'project',
          redirect: to => {
            const { view, ...context } = to.query
            return { path: '/todo', query: { ...context, list: String(to.params.id), ...(view === 'list' && { layout: 'table' }) } }
          },
          meta: { module: 'projects', tabKind: 'project' },
        },
        ...['wao/hub', 'wao/skills', 'wao/skills/:pathMatch(.*)*'].map(path => ({ path, redirect: legacyCapabilityRedirect })),
        {
          path: 'calendar',
          name: 'calendar',
          component: () => import('@/views/CalendarView.vue'),
          meta: { module: 'calendar', tabKind: 'module' },
        },
        {
          path: 'skill-connections',
          name: 'skill-connections',
          redirect: legacyCapabilityRedirect,
          meta: { module: 'skill-connections', tabKind: 'module' },
        },
        {
          path: 'todo',
          name: 'todo',
          component: () => import('@/views/TodoView.vue'),
          meta: { module: 'todo', tabKind: 'module' },
        },
        { path: 'focus', redirect: '/todo' },
        { path: 'countdowns', redirect: { path: '/calendar', query: { dates: '1' } } },
        { path: 'habits', name: 'habits', component: () => import('@/views/HabitsView.vue'), meta: { module: 'habits', tabKind: 'module' } },
        {
          path: 'communication',
          name: 'communication',
          component: () => import('@/views/CommunicationView.vue'),
          meta: { module: 'communication', tabKind: 'module' },
        },
        {
          path: 'chat',
          name: 'chat',
          redirect: (to) => ({ path: '/', query: { ...to.query, chat: '1' }, replace: true }),
        },
        {
          path: 'chat-reviews',
          name: 'chat-reviews',
          redirect: (to) => ({
            path: '/',
            query: { ...to.query, chat: '1', review: to.query.review ?? '1' },
            replace: true,
          }),
        },
        {
          path: 'notes',
          name: 'notes',
          component: () => import('@/views/KnowledgeWorkspaceView.vue'),
          meta: { module: 'notes', tabKind: 'module' },
        },
        {
          path: 'knowledge',
          name: 'knowledge',
          component: () => import('@/views/KnowledgeWorkspaceView.vue'),
          meta: { module: 'knowledge', tabKind: 'module' },
        },
        {
          path: 'kb/:id',
          name: 'kb',
          component: () => import('@/views/KnowledgeWorkspaceView.vue'),
          meta: { module: 'knowledge', tabKind: 'kb' },
        },
        {
          path: 'files',
          name: 'files',
          component: () => import('@/views/FilesView.vue'),
          props: { startSection: 'all' },
          meta: { module: 'files', tabKind: 'module' },
        },
        {
          path: 'reference-images',
          name: 'reference-images',
          component: () => import('@/views/ReferenceImagesView.vue'),
          meta: { module: 'reference-images', tabKind: 'module' },
        },
        { path: 'digital-members', name: 'digital-members', component: () => import('@/views/DigitalMembersView.vue'), meta: { module: 'digital-members', tabKind: 'module' } },
        {
          path: 'automation',
          name: 'automation',
          component: () => import('@/views/AutomationView.vue'),
          meta: { module: 'automation', tabKind: 'module' },
        },
        {
          path: 'request-monitoring',
          name: 'request-monitoring',
          component: () => import('@/views/RequestMonitoringView.vue'),
          meta: { module: 'request-monitoring', tabKind: 'module' },
        },
        {
          path: 'lookup',
          name: 'lookup',
          component: () => import('@/views/LookupView.vue'),
          meta: { module: 'lookup', tabKind: 'module' },
        },
        {
          path: 'text-polish',
          name: 'text-polish',
          component: () => import('@/views/TextPolishView.vue'),
          meta: { module: 'text-polish', tabKind: 'module' },
        },
        {
          path: 'drawings',
          name: 'drawings',
          component: () => import('@/views/KnowledgeWorkspaceView.vue'),
          meta: { module: 'drawings', tabKind: 'module' },
        },
        {
          path: 'voice-recordings',
          name: 'voice-recordings',
          component: () => import('@/views/KnowledgeWorkspaceView.vue'),
          meta: { module: 'knowledge', tabKind: 'module' },
        },
        {
          path: 'reading',
          name: 'reading',
          component: () => import('@/views/KnowledgeWorkspaceView.vue'),
          meta: { module: 'knowledge', tabKind: 'module' },
        },
        {
          path: 'drawings-new',
          redirect: { name: 'drawings' },
        },
        {
          path: 'tianren',
          name: 'tianren',
          component: () => import('@/views/TianrenView.vue'),
          meta: { module: 'tianren', tabKind: 'module' },
        },
        {
          path: 'dashboard',
          name: 'dashboard',
          component: () => import('@/views/DashboardView.vue'),
          meta: { module: 'dashboard', tabKind: 'module' },
        },
        { path: 'media-agent', component: () => import('@/views/NotFoundView.vue') },
        { path: 'apps/media-agent', component: () => import('@/views/NotFoundView.vue') },
        { path: 'apps/weknora', component: () => import('@/views/NotFoundView.vue') },
        { path: 'apps/jumpserver', component: () => import('@/views/NotFoundView.vue') },
        {
          path: 'apps/:appId',
          name: 'external-app',
          component: () => import('@/views/ExternalAppView.vue'),
          meta: { tabKind: 'external' },
        },
        {
          path: 'quick-links/:linkId',
          name: 'quick-link',
          component: () => import('@/views/QuickLinkView.vue'),
          meta: { tabKind: 'quick-link' },
        },
        {
          path: 'chat-links/:linkId',
          name: 'chat-link',
          component: () => import('@/views/ChatLinkView.vue'),
          meta: { tabKind: 'chat-link' },
        },
        {
          path: 'vault',
          name: 'vault',
          component: () => import('@/views/VaultView.vue'),
          meta: { module: 'vault', tabKind: 'module' },
        },
        {
          path: 'notification-settings',
          redirect: legacyNotificationSettingsRedirect,
        },
        {
          path: 'settings',
          name: 'settings',
          component: () => import('@/views/SettingsView.vue'),
          meta: { module: 'settings', tabKind: 'module' },
        },
      ],
    },
    {
      path: '/:pathMatch(.*)*',
      name: 'not-found',
      component: () => import('@/views/NotFoundView.vue'),
      meta: { public: true },
    },
  ],
})

router.beforeEach(async (to) => {
  if (to.path === '/settings' && to.query.tab === 'workspace-mcp') return { path: '/capabilities', query: { area: 'connections' }, replace: true }
  // 官网介绍页与静态分发页免登录秒开；服务端临时不可用也不应阻塞渲染。
  if (to.name === 'intro') {
    const session = useSessionStore()
    if (!session.initialized) void session.initialize()
    return true
  }
  if (to.name === 'client-download' || to.name === 'connection-recovery' || to.name === 'not-found' || to.name === 'share-drawing')
    return true
  const session = useSessionStore()
  await session.initialize()
  const isPublicRootLanding =
    to.name === 'home' && to.query.view !== 'governance' && to.query.chat !== '1'
  if (isPublicRootLanding && !session.authed) {
    return true
  }
  if (session.connectionError && !to.meta.public) {
    return { name: 'connection-recovery', query: { redirect: to.fullPath }, replace: true }
  }
  if (!to.meta.public && !session.authed) {
    return { name: 'login', query: to.fullPath !== '/' ? { redirect: to.fullPath } : undefined }
  }
  return true
})

installKnowledgeResume(
  router,
  () => {
    const session = useSessionStore()
    return session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''
  },
  (location) => {
    if (location.kind !== 'kb') return true
    const data = useDataStore()
    if (data.loadStates.knowledge === 'loaded') {
      const kb = data.kbById(location.kb)
      if (!kb || kb.notes) return false
    }
    if (location.doc && data.loadStates.docs === 'loaded') {
      const doc = data.docById(location.doc)
      if (!doc || doc.kbId !== location.kb || data.isDocArchived(location.doc)) return false
    }
    return true
  },
)

function syncDesktopActiveRoute(route: { path: string; meta?: Record<string, unknown> }) {
  const moduleName = typeof route.meta?.module === 'string' ? route.meta.module : null
  desktopHost()?.syncActiveModule?.({ module: moduleName, path: route.path })
}

router.afterEach((to) => {
  syncDesktopActiveRoute(to)
})

void router.isReady().then(() => {
  syncDesktopActiveRoute(router.currentRoute.value)
})

export default router
