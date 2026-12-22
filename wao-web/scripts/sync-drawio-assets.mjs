#!/usr/bin/env node
/**
 * Sync and trim an official open-source jgraph/drawio release (Apache-2.0) into
 * `wao-web/public/drawio/` for 100% offline, zero-third-party-network embedded use in WAO.
 *
 * Usage:
 *   node wao-web/scripts/sync-drawio-assets.mjs
 *   node wao-web/scripts/sync-drawio-assets.mjs --version 33.0.7
 *   node wao-web/scripts/sync-drawio-assets.mjs --source-dir /tmp/drawio-33.0.7
 *   node wao-web/scripts/sync-drawio-assets.mjs --archive /tmp/drawio-v33.0.7.tar.gz
 */
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_VERSION = '33.0.7'
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = resolve(SCRIPT_DIR, '..')
const OUTPUT_DIR = resolve(WEB_ROOT, 'public/drawio')

const EXCLUDED_IMAGE_SUBSTRINGS = [
  'google-drive',
  'onedrive',
  'dropbox',
  'gitlab',
  'trello',
  'notion',
  'cloud-connector',
  'android-chrome',
  'apple-touch',
  'mstile',
  'icon-512',
  'icon-192',
  'browserconfig',
  'manifest.json',
]

const REQUIRED_WEBAPP_FILES = [
  'js/app.min.js',
  'js/stencils.min.js',
  'js/shapes-14-6-5.min.js',
  'resources/dia.txt',
  'resources/dia_zh.txt',
  'styles/grapheditor.css',
  'styles/high-contrast.css',
  'styles/default.xml',
  'styles/dark-default.xml',
  'styles/default-old.xml',
  'styles/thumb_horz.png',
  'styles/thumb_vertical.png',
  'styles/fonts/ArchitectsDaughter-Regular.ttf',
  'img/LICENSE',
]

const REQUIRED_WEBAPP_DIRS = [
  'mxgraph/css',
  'mxgraph/images',
  'stencils',
  'img/lib/clip_art',
  'img/lib/azure2',
  'img/lib/sap',
]

const FORBIDDEN_EXTERNAL_DOMAINS = [
  'diagrams.net',
  'draw.io',
  'googleapis.com',
  'gstatic.com',
  'googleusercontent.com',
  'googletagmanager.com',
  'google-analytics.com',
]

function parseArgs(argv) {
  const args = {
    version: DEFAULT_VERSION,
    sourceDir: '',
    archive: '',
    outputDir: OUTPUT_DIR,
  }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--version' && argv[i + 1]) {
      args.version = argv[++i].replace(/^v/, '')
    } else if (token === '--source-dir' && argv[i + 1]) {
      args.sourceDir = resolve(argv[++i])
    } else if (token === '--archive' && argv[i + 1]) {
      args.archive = resolve(argv[++i])
    } else if (token === '--output' && argv[i + 1]) {
      args.outputDir = resolve(argv[++i])
    } else if (token === '--help' || token === '-h') {
      console.log(
        'Usage: node wao-web/scripts/sync-drawio-assets.mjs [--version 33.0.7] [--source-dir <dir>] [--archive <tar.gz>] [--output <dir>]',
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${token}`)
    }
  }
  return args
}

function buildPreConfigSource() {
  return `/**
 * WAO embedded offline diagram editor pre-configuration.
 * Loaded synchronously before js/app.min.js without any inline <script> so strict CSP works.
 */
(function () {
  var params = {};
  var rawQuery = window.location.search ? window.location.search.slice(1) : '';
  if (rawQuery) {
    var parts = rawQuery.split('&');
    for (var i = 0; i < parts.length; i++) {
      var idx = parts[i].indexOf('=');
      if (idx > 0) {
        params[parts[i].substring(0, idx)] = parts[i].substring(idx + 1);
      }
    }
  }

  // Enforce strictly offline, stealth, local-only mode with zero cloud connectors.
  params['offline'] = '1';
  params['stealth'] = '1';
  params['local'] = '1';
  params['math'] = '0';
  params['plugins'] = '0';
  params['picker'] = '0';
  params['gapi'] = '0';
  params['od'] = '0';
  params['gh'] = '0';
  params['gl'] = '0';
  params['tr'] = '0';
  params['ms365'] = '0';
  params['sync'] = 'manual';
  params['splash'] = '0';
  params['sw'] = '0';
  if (!params['lang']) {
    params['lang'] = 'zh';
  }

  window.urlParams = params;
  window.mxLoadedHash = window.location.hash || '';
  window.mxIsElectron = false;
  window.isLocalStorage = false;
  window.mxFusionThemeBuild = 'none';
  window.mxScriptsLoaded = false;
  window.mxWinLoaded = false;
  window.t0 = new Date();

  window.mxmeta = function (name, content, httpEquiv) {
    try {
      var meta = document.createElement('meta');
      if (name != null) meta.setAttribute('name', name);
      meta.setAttribute('content', content);
      if (httpEquiv != null) meta.setAttribute('http-equiv', httpEquiv);
      var first = document.getElementsByTagName('meta')[0];
      if (first && first.parentNode) first.parentNode.insertBefore(meta, first);
    } catch (_) {
      // ignore
    }
  };

  window.mxscript = function (src, onLoad, id, dataAppKey, _noWrite, onError) {
    // Block any accidental external script load in offline mode.
    if (/^(?:https?:)?\\/\\//i.test(String(src || ''))) {
      if (typeof onError === 'function') onError('Blocked external script: ' + src);
      return;
    }
    var script = document.createElement('script');
    script.setAttribute('type', 'text/javascript');
    script.setAttribute('defer', 'true');
    script.setAttribute('src', src);
    if (id != null) script.setAttribute('id', id);
    if (dataAppKey != null) script.setAttribute('data-app-key', dataAppKey);
    if (typeof onLoad === 'function') {
      var done = false;
      script.onload = script.onreadystatechange = function () {
        if (!done && (!this.readyState || this.readyState === 'complete')) {
          done = true;
          onLoad();
        }
      };
    }
    if (typeof onError === 'function') {
      script.onerror = function (err) {
        onError('Failed to load ' + src, err);
      };
    }
    var target = document.getElementsByTagName('script')[0];
    if (target && target.parentNode) target.parentNode.insertBefore(script, target);
  };

  window.mxinclude = function (src) {
    if (/^(?:https?:)?\\/\\//i.test(String(src || ''))) return;
    var script = document.createElement('script');
    script.type = 'text/javascript';
    script.async = true;
    script.src = src;
    var target = document.getElementsByTagName('script')[0];
    if (target && target.parentNode) target.parentNode.insertBefore(script, target);
  };

  // Relative local paths and disabled external endpoints.
  window.DRAWIO_PUBLIC_BUILD = true;
  window.DRAWIO_BASE_URL = './';
  window.DRAWIO_SERVER_URL = './';
  window.DRAWIO_LIGHTBOX_URL = './';
  window.DRAWIO_VIEWER_URL = null;
  window.DRAWIO_APP_ICON_URL = null;
  window.EXPORT_URL = '';
  window.PLANT_URL = '';
  window.DRAW_MATH_URL = '';
  window.ICONSEARCH_PATH = '';
  window.ICON_SERVICE_PATH = '';
  window.SAVE_URL = '';
  window.OPEN_URL = '';
  window.PROXY_URL = '';
  window.GENERATE_URL = '';
  window.NOTIFICATIONS_URL = null;
  window.REALTIME_URL = '';
  window.RT_WEBSOCKET_URL = '';
  window.DRAWIO_LOG_URL = '';
  window.ALLOW_CUSTOM_PLUGINS = false;
  window.PLUGINS_BASE_PATH = '';
  window.RESOURCES_PATH = 'resources';
  window.RESOURCE_BASE = 'resources/dia';
  window.STENCIL_PATH = 'stencils';
  window.SHAPES_PATH = 'shapes';
  window.IMAGE_PATH = 'images';
  window.GRAPH_IMAGE_PATH = 'img';
  window.STYLE_PATH = 'styles';
  window.CSS_PATH = 'styles';
  window.mxBasePath = 'mxgraph';
  window.mxImageBasePath = 'mxgraph/images';
  window.mxLoadResources = false;
  window.mxLanguageMap = {
    en: 'English',
    zh: '简体中文',
  };
  window.mxLanguages = ['zh'];
  window.DRAWIO_CONFIG = {
    defaultFonts: [
      'PingFang SC',
      'Helvetica',
      'Arial',
      'Microsoft YaHei',
      'Verdana',
      'Georgia',
      'Times New Roman',
      'Courier New',
    ],
    customFonts: [],
    enableCustomLibraries: false,
    showSplashOnStart: false,
  };

  window.onerror = function () {
    var status = document.getElementById('geStatus');
    if (status != null) {
      status.textContent = 'Page could not be loaded. Please try refreshing.';
    }
  };
})();
`
}

function buildPostConfigSource() {
  return `/**
 * WAO embedded offline diagram editor post-configuration and bootstrapper.
 * Loaded after app.min.js, stencils.min.js, and shapes-14-6-5.min.js.
 */
(function () {
  // Disable eval-based dynamic shape loading so strict CSP (script-src 'self') works without unsafe-eval.
  if (typeof window.mxStencilRegistry !== 'undefined' && window.mxStencilRegistry) {
    window.mxStencilRegistry.allowEval = false;
  }

  // Re-clear any remote endpoints that Init.js defaulted when preconfig used empty strings.
  window.DRAWIO_BASE_URL = './';
  window.DRAWIO_SERVER_URL = './';
  window.DRAWIO_LIGHTBOX_URL = '';
  window.DRAWIO_VIEWER_URL = null;
  window.EXPORT_URL = '';
  window.PLANT_URL = '';
  window.DRAW_MATH_URL = '';
  window.ICONSEARCH_PATH = '';
  window.ICON_SERVICE_PATH = '';
  window.SAVE_URL = '';
  window.OPEN_URL = '';
  window.PROXY_URL = '';
  window.GENERATE_URL = '';
  window.NOTIFICATIONS_URL = null;
  window.REALTIME_URL = '';
  window.RT_WEBSOCKET_URL = '';
  window.DRAWIO_LOG_URL = '';
  window.ALLOW_CUSTOM_PLUGINS = false;

  if (typeof window.Editor !== 'undefined' && window.Editor) {
    window.Editor.enableServiceWorker = false;
    window.Editor.GOOGLE_FONTS = '';
    window.Editor.GOOGLE_FONTS_CSS2 = '';
    window.Editor.sketchFontSource = '';
    if ('enableAi' in window.Editor) {
      window.Editor.enableAi = false;
    }
  }

  if (typeof window.App !== 'undefined' && typeof window.App.loadScripts === 'function') {
    var originalLoadScripts = window.App.loadScripts;
    window.App.loadScripts = function (scripts, onload, onerror) {
      var filtered = Array.isArray(scripts)
        ? scripts.filter(function (src) {
            return String(src || '').indexOf('extensions.min.js') === -1;
          })
        : [];
      if (filtered.length === 0) {
        if (typeof onload === 'function') onload();
        return;
      }
      return originalLoadScripts.call(this, filtered, onload, onerror);
    };
  }

  if (typeof window.mxscript === 'function') {
    var originalMxscript = window.mxscript;
    window.mxscript = function (src, onLoad, id, dataAppKey, noWrite, onError) {
      if (String(src || '').indexOf('extensions.min.js') !== -1) {
        if (typeof onError === 'function') {
          onError('Optional extensions bundle disabled in offline runtime');
        }
        return;
      }
      return originalMxscript.call(this, src, onLoad, id, dataAppKey, noWrite, onError);
    };
  }

  function startApp() {
    if (window.__waoDrawioStarted) return;
    window.__waoDrawioStarted = true;
    window.mxScriptsLoaded = true;
    window.mxWinLoaded = true;
    if (typeof window.App !== 'undefined' && typeof window.App.main === 'function') {
      window.App.main();
    }
  }

  if (document.readyState === 'complete') {
    startApp();
  } else {
    window.addEventListener('load', startApp, { once: true });
  }
})();
`
}

function buildEditorCssSource() {
  return `#geInfo {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 16px 16px 10vh 16px;
  text-align: center;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  color: #667085;
}

#geStatus:empty {
  display: none;
}
`
}

function buildIndexHtml() {
  return `<!DOCTYPE html>
<html>
<head>
  <title>WAO Diagram Editor</title>
  <meta charset="utf-8">
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <link rel="stylesheet" type="text/css" href="styles/grapheditor.css">
  <link rel="stylesheet" media="(forced-colors: active)" href="styles/high-contrast.css" id="high-contrast-stylesheet">
  <link rel="stylesheet" type="text/css" href="wao-editor.css">
  <script src="wao-preconfig.js"></script>
</head>
<body class="geEditor geClassic">
  <div id="geInfo">
    <div id="geStatus"></div>
  </div>
  <script src="js/app.min.js"></script>
  <script src="wao-postconfig.js"></script>
</body>
</html>
`
}

function copyFileEnsured(src, dest) {
  if (!existsSync(src)) {
    throw new Error(`Missing required source file: ${src}`)
  }
  mkdirSync(dirname(dest), { recursive: true })
  cpSync(src, dest)
}

function shouldKeepImageFile(relPath) {
  const normalized = relPath.replaceAll('\\', '/')
  if (normalized.startsWith('images/sidebar-')) return false
  if (normalized.startsWith('images/text-examples/')) return false
  const lower = normalized.toLowerCase()
  for (const needle of EXCLUDED_IMAGE_SUBSTRINGS) {
    if (lower.includes(needle)) return false
  }
  return true
}

function copyDirFiltered(srcDir, destDir, relRoot, predicate) {
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name)
    const destPath = join(destDir, entry.name)
    const relPath = relative(relRoot, srcPath).replaceAll('\\', '/')
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath, relRoot, predicate)
    } else if (entry.isFile()) {
      if (!predicate || predicate(relPath)) {
        copyFileEnsured(srcPath, destPath)
      }
    }
  }
}

function collectStats(rootDir) {
  let fileCount = 0
  let totalBytes = 0
  const extensions = new Set()

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        fileCount += 1
        totalBytes += statSync(fullPath).size
        const ext = extname(entry.name).toLowerCase()
        extensions.add(ext || '(no-ext)')
      }
    }
  }

  walk(rootDir)
  return { fileCount, totalBytes, extensions: [...extensions].sort() }
}

function measureZipBytes(rootDir) {
  const tempDir = mkdtempSync(join(tmpdir(), 'wao-drawio-zip-'))
  const zipPath = join(tempDir, 'drawio.zip')
  try {
    execFileSync('zip', ['-rq', zipPath, '.'], { cwd: rootDir, stdio: 'pipe' })
    return statSync(zipPath).size
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

function verifyZeroExternalLinks(outputDir) {
  for (const file of ['index.html', 'wao-editor.css', 'wao-preconfig.js', 'wao-postconfig.js']) {
    const fullPath = join(outputDir, file)
    const content = readFileSync(fullPath, 'utf8')
    const lower = content.toLowerCase()
    for (const domain of FORBIDDEN_EXTERNAL_DOMAINS) {
      if (lower.includes(domain)) {
        throw new Error(`Forbidden external domain "${domain}" found in ${file}`)
      }
    }
  }
  const indexHtml = readFileSync(join(outputDir, 'index.html'), 'utf8')
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(indexHtml)) {
    throw new Error('Inline <script> detected in index.html; violate CSP script-src self')
  }
  if (/<style\b[^>]*>/i.test(indexHtml)) {
    throw new Error(
      'Inline <style> detected in index.html; Tauri injects style-src nonce that disables unsafe-inline in WKWebView',
    )
  }
}

function resolveSourceTree(args) {
  if (args.sourceDir) {
    return { repoDir: args.sourceDir, cleanupDir: null }
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'wao-drawio-sync-'))
  const archivePath = args.archive || join(tempRoot, `drawio-v${args.version}.tar.gz`)
  if (!args.archive) {
    const url = `https://github.com/jgraph/drawio/archive/refs/tags/v${args.version}.tar.gz`
    console.log(`[drawio-sync] Downloading ${url} ...`)
    execFileSync('curl', ['-L', '--fail', '--silent', '--show-error', url, '-o', archivePath], {
      stdio: 'inherit',
    })
  }
  console.log(`[drawio-sync] Extracting ${archivePath} ...`)
  execFileSync('tar', ['-xzf', archivePath, '-C', tempRoot], { stdio: 'inherit' })
  const extractedName = readdirSync(tempRoot).find(
    (name) => name.startsWith('drawio-') && statSync(join(tempRoot, name)).isDirectory(),
  )
  if (!extractedName) {
    rmSync(tempRoot, { recursive: true, force: true })
    throw new Error('Could not locate extracted drawio-* directory')
  }
  return { repoDir: join(tempRoot, extractedName), cleanupDir: tempRoot }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const { repoDir, cleanupDir } = resolveSourceTree(args)
  try {
    const webappDir = join(repoDir, 'src/main/webapp')
    if (!existsSync(webappDir)) {
      throw new Error(`Invalid drawio source directory (missing src/main/webapp): ${repoDir}`)
    }

    rmSync(args.outputDir, { recursive: true, force: true })
    mkdirSync(args.outputDir, { recursive: true })

    // 1. Apache-2.0 LICENSE
    copyFileEnsured(join(repoDir, 'LICENSE'), join(args.outputDir, 'LICENSE'))

    // 2. Required core runtime files
    for (const rel of REQUIRED_WEBAPP_FILES) {
      copyFileEnsured(join(webappDir, rel), join(args.outputDir, rel))
    }

    // 3. Required directories (mxgraph ui assets, stencils, clip_art, azure2, sap)
    for (const relDir of REQUIRED_WEBAPP_DIRS) {
      copyDirFiltered(join(webappDir, relDir), join(args.outputDir, relDir), webappDir)
    }

    // 4. Core UI images (excluding cloud connector logos, text-examples, and bulky sidebar previews)
    copyDirFiltered(
      join(webappDir, 'images'),
      join(args.outputDir, 'images'),
      webappDir,
      shouldKeepImageFile,
    )

    // 5. Generate clean offline entry & pre/post config (zero inline script/style, zero external links)
    writeFileSync(join(args.outputDir, 'wao-editor.css'), buildEditorCssSource(), 'utf8')
    writeFileSync(join(args.outputDir, 'wao-preconfig.js'), buildPreConfigSource(), 'utf8')
    writeFileSync(join(args.outputDir, 'wao-postconfig.js'), buildPostConfigSource(), 'utf8')
    writeFileSync(join(args.outputDir, 'index.html'), buildIndexHtml(), 'utf8')

    // 6. Verify external-link and CSP invariants
    verifyZeroExternalLinks(args.outputDir)

    // 7. Report metrics
    const stats = collectStats(args.outputDir)
    const zipBytes = measureZipBytes(args.outputDir)
    const rawMb = (stats.totalBytes / (1024 * 1024)).toFixed(2)
    const zipMb = (zipBytes / (1024 * 1024)).toFixed(2)

    console.log(`[drawio-sync] Synced jgraph/drawio v${args.version} -> ${args.outputDir}`)
    console.log(`[drawio-sync] Files      : ${stats.fileCount}`)
    console.log(`[drawio-sync] Raw size   : ${rawMb} MB (${stats.totalBytes} bytes)`)
    console.log(`[drawio-sync] Zip size   : ${zipMb} MB (${zipBytes} bytes)`)
    console.log(`[drawio-sync] Extensions : ${stats.extensions.join(', ')}`)
  } finally {
    if (cleanupDir) {
      rmSync(cleanupDir, { recursive: true, force: true })
    }
  }
}

main()
