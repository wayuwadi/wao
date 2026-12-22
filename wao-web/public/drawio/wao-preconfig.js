/**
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
    if (/^(?:https?:)?\/\//i.test(String(src || ''))) {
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
    if (/^(?:https?:)?\/\//i.test(String(src || ''))) return;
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
