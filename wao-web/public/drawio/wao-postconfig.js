/**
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
