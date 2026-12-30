import { fileURLToPath, URL } from 'node:url'
import { readFileSync, readdirSync, existsSync } from 'node:fs'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { webUpdateNotice } from '@plugin-web-update-notification/vite'
import vueDevTools from 'vite-plugin-vue-devtools'
// @ts-expect-error Build-only JavaScript helper, exercised through node:test.
import { offlineDrawingsBuild } from './scripts/offline-drawings-build.mjs'
// @ts-expect-error Build-only JavaScript helper.
import { edgeBuildPlugin } from './scripts/edge-build.mjs'
// @ts-expect-error Build-only JavaScript helper, exercised through node:test.
import { releaseHighlightsPlugin } from './scripts/release-highlights.mjs'
// @ts-expect-error Build-only helper, covered by real Git fixture tests.
import { readGitRelease, gitReleasePlugin, loadReleaseChanges } from './scripts/git-release.mjs'
import releaseHistory from './src/data/releaseHistory.json'
import curatedRelease from './src/data/currentRelease.json'
// @ts-expect-error Development-only JavaScript helper; serves an independently built game.
import { gameAssetsDevPlugin } from './scripts/game-dev-assets.mjs'

const desktop = process.env.WAO_BUNDLED_WORKSPACE === '1'
const buildCommitSha = desktop ? undefined : process.env.WAO_GIT_SHA?.trim()
const buildVersion = buildCommitSha ? buildCommitSha.slice(0, 7) : undefined
if (buildCommitSha && !/^[0-9a-f]{40}$/.test(buildCommitSha))
  throw new Error('WAO_GIT_SHA must be a full Git SHA')

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))
const actionRegistryPath = fileURLToPath(new URL('./src/data/releaseActions.json', import.meta.url))
const changeGuides = loadReleaseChanges(repositoryRoot)
const legacyGuides = [curatedRelease, ...releaseHistory].filter(item => item.sourceSubject && !changeGuides.some((guide: { sourceSubject: string }) => guide.sourceSubject === item.sourceSubject))
const allGuides = [...changeGuides, ...legacyGuides].filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
const gitRelease = readGitRelease(repositoryRoot, buildCommitSha, process.env.WAO_GIT_HISTORY, undefined, {
  baseSha: process.env.WAO_CHANGE_BASE,
  rangeFile: process.env.WAO_GIT_RELEASE_RANGE,
  guides: allGuides,
  actions: existsSync(actionRegistryPath) ? JSON.parse(readFileSync(actionRegistryPath, 'utf8')) : [],
})
// 档案只展示构建 HEAD 已包含的变化；新说明无需重复手填两份 JSON。
const mergedSubjects = new Map<string, number>(gitRelease.history.commits.map((item: { subject: string }, index: number) => [item.subject.replace(/\s*\(#\d+\)$/, '').trim(), index]))
const confirmedGuides = allGuides.filter((item: { sourceSubject: string }) => mergedSubjects.has(item.sourceSubject.trim()))
confirmedGuides.sort((a: { sourceSubject: string; publishedOn: string }, b: { sourceSubject: string; publishedOn: string }) =>
  b.publishedOn.localeCompare(a.publishedOn) || mergedSubjects.get(a.sourceSubject.trim())! - mergedSubjects.get(b.sourceSubject.trim())!)
const archive = [...confirmedGuides, ...releaseHistory].filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)

const isTopLevelNodeModule = (id: string, pattern: RegExp) =>
  pattern.test(id) && !/[\\/]node_modules[\\/].+[\\/]node_modules[\\/]/.test(id)

// https://vite.dev/config/
export default defineConfig({
  // 网页和 Mac 开发版可同时运行。共用预构建缓存会让懒加载的编辑器与主界面加载不同的 Vue 实例。
  cacheDir: desktop ? 'node_modules/.vite-desktop' : 'node_modules/.vite',
  base: buildCommitSha ? `/releases/${buildCommitSha}/` : '/',
  build: {
    rolldownOptions: {
      input: { index: 'index.html', offlineDrawings: 'src/offlineDrawingsEntry.ts' },
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'preload-helper',
              test: /vite\/preload-helper/,
              priority: 50,
            },
            {
              name: 'release-history',
              test: /virtual:wao-release-history/,
              priority: 40,
            },
            {
              name: 'vendor-vue',
              test: /[\\/]node_modules[\\/](vue|@vue|vue-router|pinia)[\\/]/,
              priority: 38,
            },
            {
              name: 'vendor-react',
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 36,
            },
            {
              name: 'vendor-ui-helpers',
              test: /[\\/]node_modules[\\/](@babel[\\/]runtime|resize-observer-polyfill|stylis)[\\/]/,
              priority: 35,
            },
            {
              name: 'vendor-lazy-helpers',
              test: /[\\/]node_modules[\\/](tslib|w3c-keyname|uuid)[\\/]/,
              priority: 35,
            },
            {
              name: 'vendor-floating-ui',
              test: /[\\/]node_modules[\\/]@floating-ui[\\/]/,
              priority: 34,
            },
            {
              name: 'vendor-katex',
              test: (id) => isTopLevelNodeModule(id, /[\\/]node_modules[\\/]katex[\\/]/),
              priority: 32,
            },
            {
              name: 'vendor-highlight',
              test: /[\\/]node_modules[\\/](lowlight|highlight\.js)[\\/]/,
              priority: 32,
            },
            {
              name: 'vendor-markdown',
              test: (id) => isTopLevelNodeModule(id, /[\\/]node_modules[\\/](marked|dompurify)[\\/]/),
              priority: 32,
            },
            {
              name: 'vendor-http',
              test: /[\\/]node_modules[\\/]axios[\\/]/,
              priority: 28,
            },
            {
              name: 'vendor-prosemirror',
              test: /[\\/]node_modules[\\/](prosemirror-[^\\/]+|rope-sequence|orderedmap)[\\/]/,
              priority: 26,
            },
            {
              name: 'vendor-antd',
              test: /[\\/]node_modules[\\/](ant-design-vue|@ant-design|dom-align|@ctrl[\\/]tinycolor|vue-types|@emotion)[\\/]/,
              includeDependenciesRecursively: false,
              priority: 25,
            },
            {
              name: 'vendor-tiptap',
              test: /[\\/]node_modules[\\/]@tiptap[\\/]/,
              priority: 22,
            },
            {
              name: 'vendor-codemirror',
              test: /[\\/]node_modules[\\/](@codemirror|@lezer|codemirror)[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-echarts',
              test: /[\\/]node_modules[\\/](echarts|zrender)[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-exceljs',
              test: /[\\/]node_modules[\\/]exceljs[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-pdfjs',
              test: /[\\/]node_modules[\\/]pdfjs-dist[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-docx',
              test: /[\\/]node_modules[\\/](mammoth|jszip|@xmldom|xmlbuilder)[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-livekit',
              test: /[\\/]node_modules[\\/](livekit-client|@livekit|sdp-transform|webrtc-adapter)[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
  plugins: [
    {
      name: 'wao-release-history',
      resolveId(id: string) {
        if (id === 'virtual:wao-release-history') return '\0virtual:wao-release-history'
      },
      load(id: string) {
        if (id === '\0virtual:wao-release-history') {
          return `export default ${JSON.stringify(archive)}`
        }
      },
    },
    desktop && {
      name: 'wao-desktop-entry',
      transformIndexHtml: {
        order: 'pre' as const,
        handler: () => readFileSync(new URL('../wao-client/index.html', import.meta.url), 'utf8')
          .replace('/src/main.ts', '/@desktop-entry'),
      },
      resolveId(id: string) {
        if (id === '/@desktop-entry') return fileURLToPath(new URL('../wao-client/src/desktop-entry.js', import.meta.url))
      },
    },
    !desktop && offlineDrawingsBuild(),
    vue(),
    gameAssetsDevPlugin(),
    // 调试插件按需开启，避免真实数据页面的调试采集拖慢浏览器验收。
    process.env.WAO_VUE_DEVTOOLS === 'true' ? vueDevTools() : undefined,
    !desktop && webUpdateNotice({
      injectFileBase: '/',
      ...(buildVersion
        ? { versionType: 'custom', customVersion: buildVersion }
        : { versionType: 'git_commit_hash' }),
      checkInterval: 60_000,
      hiddenDefaultNotification: true,
      checkOnLoadFileError: false,
      logVersion: false,
    }),
    {
      name: 'wao-drawing-fonts',
      apply: 'build',
      generateBundle() {
        const fonts = new URL('./node_modules/@excalidraw/excalidraw/dist/prod/fonts/', import.meta.url)
        for (const family of readdirSync(fonts, { withFileTypes: true })) {
          if (!family.isDirectory()) continue
          for (const file of readdirSync(new URL(family.name + '/', fonts))) {
            if (!file.endsWith('.woff2')) continue
            const path = family.name + '/' + file
            this.emitFile({ type: 'asset', fileName: 'assets/fonts/' + path, source: readFileSync(new URL(path, fonts)) })
          }
        }
      },
    },
    !desktop && edgeBuildPlugin(buildCommitSha),
    gitReleasePlugin(gitRelease),
    !desktop && releaseHighlightsPlugin(gitRelease.edition, [gitRelease.edition, ...archive.filter(item => item.id !== gitRelease.edition.id)]),
  ],
  // Excalidraw 用该常量在 React / Preact 运行时间选择；WAO 使用 React 岛。
  define: {
    'process.env.IS_PREACT': false,
    __WAO_BUILD_RELEASE__: JSON.stringify(gitRelease.edition),
  },
  // Load ELK separately inside the tidy worker, only for full layouts.
  worker: { format: 'es' },
  resolve: {
    dedupe: ['vue'],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: desktop ? undefined : {
      '/api': {
        target: 'http://localhost:9000',
        changeOrigin: true,
      },
      '/livekit-rtc': {
        target: 'http://localhost:9000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
})
