import { DEFAULTS, sanitizeSettings, sanitizeSettingsPatch } from '../shared/settings-schema.mjs';
import { ensureCoreCss, removeCoreCss } from './core-css.mjs';
import { extractWallpaperTint, parseHexTintFallback } from './auto-tint.mjs';
import { createWallpaperLayer } from './wallpaper-layer.mjs';
import { createFontEngine } from './font-engine.mjs';
import { createRotationController } from './rotation-controller.mjs';
import { createSettingsUi } from './settings-ui.mjs';

const GLASS_STYLE_EL_ID = 'ag-we-glass-css';
const GLASS_POLL_MS = 12000;
const EXT_STORAGE_KEY = 'ag_we_ext_settings_v1';
const CLIENT_EXT_KEYS = [
  'glassWindowMode',
  'glassAutoTint',
  'framedSurroundMode',
  'framedSurroundBlur',
  'framedSurroundTransparency',
  'framedSurroundColor',
  'framedWindowRadius',
  'framedWindowGap',
  'framedTextShadow',
  'framedTextShadowStrength',
  'chatBubbleGlassMode',
  'chatBubbleBlur',
  'chatBubbleTransparency',
  'chatBubbleColor',
  'pluginCardGlassMode',
  'pluginCardScrollMode',
  'pluginCardBlur',
  'pluginCardTransparency',
  'pluginCardColor',
  'leftSidebarRadius',
  'leftSidebarCorners',
  'rightSidebarRadius',
  'rightSidebarCorners',
  'wallpaperDimMode',
  'batterySaverEnabled',
  'batterySaverMode',
  'idlePauseMin',
  'shortcutsEnabled',
  'perWallpaperEnabled',
  'perWallpaperOverrides',
  'savedProfiles',
];

const PER_WP_OVERRIDE_KEYS = [
  'wallpaperOpacity',
  'wallpaperBlur',
  'wallpaperDim',
  'wallpaperDimMode',
  'wallpaperFilter',
  'framedTextShadowStrength',
];

const PROFILE_EXCLUDE_KEYS = new Set([
  'savedProfiles',
  'perWallpaperOverrides',
  'customWeDirs',
  'hiddenIds',
  'favoriteIds',
  'userProps',
]);

function mount(opts = {}) {
  const win = opts.win || (typeof window !== 'undefined' ? window : globalThis);
  const doc = opts.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
  const g = typeof globalThis !== 'undefined' ? globalThis : win;

  if (g.__agWeRuntime && typeof g.__agWeRuntime.destroy === 'function') {
    try { g.__agWeRuntime.destroy(); } catch {}
  } else if (win && win !== g && win.__agWeRuntime && typeof win.__agWeRuntime.destroy === 'function') {
    try { win.__agWeRuntime.destroy(); } catch {}
  }

  let baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  const version = String(opts.version || '1.0.0');

  function readExtSettingsCache() {
    try {
      const ls = win && win.localStorage;
      if (!ls || typeof ls.getItem !== 'function') return null;
      const raw = ls.getItem(EXT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeExtSettingsCache(cfg) {
    try {
      const ls = win && win.localStorage;
      if (!ls || typeof ls.setItem !== 'function' || !cfg) return;
      const out = {};
      for (let i = 0; i < CLIENT_EXT_KEYS.length; i++) {
        const k = CLIENT_EXT_KEYS[i];
        if (Object.prototype.hasOwnProperty.call(cfg, k)) out[k] = cfg[k];
      }
      ls.setItem(EXT_STORAGE_KEY, JSON.stringify(out));
    } catch {}
  }

  function hasExtKey(patch) {
    if (!patch || typeof patch !== 'object') return false;
    for (let i = 0; i < CLIENT_EXT_KEYS.length; i++) {
      if (Object.prototype.hasOwnProperty.call(patch, CLIENT_EXT_KEYS[i])) return true;
    }
    return false;
  }

  let destroyed = false;
  let localSettingsRev = 0;
  let pendingQueueCount = 0;
  const initialExt = readExtSettingsCache();
  let settings = initialExt ? sanitizeSettingsPatch(initialExt, DEFAULTS) : sanitizeSettings(DEFAULTS);
  let inventory = { wallpapers: [], steamDir: '', installDir: '', warnings: [] };
  let glassStatus = { enabled: false, version: null, port: null, reason: 'init' };
  let systemFontsState = { fonts: [], loading: false, error: '', approximate: false };
  let autoTintState = { activeId: '', dominant: '', lightTint: '', darkTint: '', loading: false };
  let autoTintSeq = 0;

  let glassTimer = 0;
  let glassInFlightPromise = null;
  let glassStateSeq = 0;
  let glassBundleFetchPromise = null;
  let persistTimer = 0;
  let persistChain = Promise.resolve();
  let themeObserver = null;
  let pendingLiveRaf = 0;
  const liveScope = { wp: false, glass: false, fonts: false, rot: false };

  const WALLPAPER_KEYS = new Set([
    'enabled', 'activeId', 'paused', 'wallpaperOpacity', 'wallpaperBlur', 'wallpaperDim', 'wallpaperDimMode',
    'wallpaperFit', 'wallpaperFilter', 'sceneLive', 'sceneFps', 'videoFpsCap',
    'muted', 'volume', 'pauseOnBlur', 'pauseOnHidden', 'batterySaverEnabled', 'batterySaverMode', 'idlePauseMin', 'userProps',
  ]);
  const FONT_KEYS = new Set([
    'fontsEnabled', 'uiFontFamily', 'codeFontFamily', 'uiFontSize',
    'codeFontSize', 'uiFontWeight', 'uiLineHeight', 'uiLetterSpacing',
  ]);
  const ROTATION_KEYS = new Set([
    'enabled', 'activeId', 'rotationEnabled', 'rotationIntervalMin', 'rotationOrder',
    'rotationScope', 'filterTypes', 'filterSource', 'filterRatings', 'filterVisibility',
    'hiddenIds', 'favoriteIds',
  ]);

  function isGlassKey(k) {
    return (
      k === 'showQuickButton' ||
      k.startsWith('glass') ||
      k.startsWith('framed') ||
      k.startsWith('leftSidebar') ||
      k.startsWith('rightSidebar') ||
      k.startsWith('settingsWindow') ||
      k.startsWith('conversation') ||
      k.startsWith('chatBubble') ||
      k.startsWith('pluginCard')
    );
  }

  function classifyPatchScope(patch) {
    const scope = { wp: false, glass: false, fonts: false, rot: false, keys: [] };
    if (!patch || typeof patch !== 'object') return scope;
    const keys = Object.keys(patch);
    scope.keys = keys;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (WALLPAPER_KEYS.has(k)) scope.wp = true;
      if (isGlassKey(k)) scope.glass = true;
      if (FONT_KEYS.has(k)) scope.fonts = true;
      if (ROTATION_KEYS.has(k)) scope.rot = true;
    }
    return scope;
  }

  function flushLiveScope() {
    if (pendingLiveRaf) {
      try { win.cancelAnimationFrame?.(pendingLiveRaf); } catch {}
      pendingLiveRaf = 0;
    }
    if (destroyed) return;
    const doWp = liveScope.wp;
    const doGlass = liveScope.glass;
    const doFonts = liveScope.fonts;
    const doRot = liveScope.rot;
    liveScope.wp = false;
    liveScope.glass = false;
    liveScope.fonts = false;
    liveScope.rot = false;
    if (doWp) {
      wallpaperLayer.update(settings, inventory.wallpapers, baseUrl);
      if (settings.glassAutoTint) refreshAutoTint();
    }
    if (doGlass) {
      refreshAutoTint();
      void syncGlassLayer();
    }
    if (doFonts) fontEngine.apply(settings);
    if (doRot) rotationController.update(settings, inventory.wallpapers);
  }

  function detectTheme() {
    if (!doc || !doc.documentElement) return 'dark';
    const html = doc.documentElement;
    const body = doc.body;
    const csAttr = html.getAttribute('data-ag-cs-theme') || html.getAttribute('data-theme');
    if (csAttr === 'light') return 'light';
    if (csAttr === 'dark') return 'dark';
    if (html.classList && (html.classList.contains('light') || html.classList.contains('theme-light') || html.classList.contains('light-theme'))) {
      return 'light';
    }
    if (body && body.classList && (body.classList.contains('light') || body.classList.contains('light-theme') || body.classList.contains('theme-light'))) {
      return 'light';
    }
    if (html.classList && (html.classList.contains('dark') || html.classList.contains('theme-dark') || html.classList.contains('dark-theme'))) {
      return 'dark';
    }
    if (body && body.classList && (body.classList.contains('dark') || body.classList.contains('dark-theme') || body.classList.contains('theme-dark'))) {
      return 'dark';
    }
    const fallbackAttr = html.getAttribute('data-we-cs-theme');
    if (fallbackAttr === 'light') return 'light';
    return 'dark';
  }

  function syncThemeAttr() {
    if (destroyed || !doc || !doc.documentElement) return false;
    const next = detectTheme();
    const cur = doc.documentElement.getAttribute('data-we-theme');
    if (cur !== next) {
      doc.documentElement.setAttribute('data-we-theme', next);
      return true;
    }
    return false;
  }

  function getGlassSubpackage() {
    return (win && win.__agWeGlassSubpackage) || (g && g.__agWeGlassSubpackage) || null;
  }

  function stripAllGlassArtifacts() {
    const sub = getGlassSubpackage();
    if (sub && typeof sub.disposeGlassLayer === 'function') {
      try { sub.disposeGlassLayer(); } catch {}
    }
    if (!doc) return;
    for (const target of [doc.documentElement, doc.body]) {
      if (!target || typeof target.getAttributeNames !== 'function') continue;
      for (const attr of target.getAttributeNames()) {
        if (attr.startsWith('data-we-glass-')) {
          target.removeAttribute(attr);
        }
      }
    }
    const glassStyle = doc.getElementById ? doc.getElementById(GLASS_STYLE_EL_ID) : null;
    if (glassStyle && typeof glassStyle.remove === 'function') glassStyle.remove();
  }

  async function ensureGlassBundleLoaded(forceRefresh = false) {
    const existing = getGlassSubpackage();
    if (existing && !forceRefresh) return existing;
    if (!baseUrl || typeof win.fetch !== 'function') return existing;
    if (!glassBundleFetchPromise) {
      glassBundleFetchPromise = win.fetch(baseUrl + '/api/glass-bundle.js', { cache: 'no-store' })
        .then((res) => (res && res.ok ? res.text() : ''))
        .then((code) => {
          if (destroyed || !code || !code.trim()) return getGlassSubpackage();
          if (win.__agWeGlassBundleCode !== code || !getGlassSubpackage()) {
            try {
              const fn = new Function('window', 'globalThis', code);
              fn(win, g);
              win.__agWeGlassBundleCode = code;
            } catch {
              try {
                (0, eval)(code);
                win.__agWeGlassBundleCode = code;
              } catch {}
            }
          }
          return getGlassSubpackage();
        })
        .catch(() => getGlassSubpackage())
        .finally(() => {
          glassBundleFetchPromise = null;
        });
    }
    return glassBundleFetchPromise;
  }

  function getEffectiveGlassSettings() {
    if (settings.glassAutoTint && settings.enabled && settings.activeId && autoTintState.activeId === settings.activeId && autoTintState.darkTint && autoTintState.lightTint) {
      return Object.assign({}, settings, {
        glassColorDark: autoTintState.darkTint,
        glassColorLight: autoTintState.lightTint,
      });
    }
    return settings;
  }

  function resolveMediaUrl(relOrAbs) {
    const s = String(relOrAbs || '').trim();
    if (!s) return '';
    if (/^(https?:|data:|blob:)/i.test(s)) return s;
    if (!baseUrl) return s;
    return s.startsWith('/') ? baseUrl + s : baseUrl + '/' + s;
  }

  function refreshAutoTint() {
    if (destroyed) return;
    if (!settings.glassAutoTint || !settings.enabled || !settings.activeId) {
      if (autoTintState.activeId || autoTintState.loading) {
        autoTintSeq += 1;
        autoTintState = { activeId: '', dominant: '', lightTint: '', darkTint: '', loading: false };
      }
      return;
    }
    const targetId = settings.activeId;
    if (autoTintState.activeId === targetId && !autoTintState.loading && autoTintState.darkTint) {
      return;
    }
    const item = (inventory.wallpapers || []).find((w) => w && w.id === targetId) || null;
    if (!item) return;

    const seq = ++autoTintSeq;
    const fallback = parseHexTintFallback(item.schemeColor);
    autoTintState = {
      activeId: targetId,
      dominant: fallback ? fallback.dominant : '',
      lightTint: fallback ? fallback.lightTint : '',
      darkTint: fallback ? fallback.darkTint : '',
      loading: true,
    };

    const previewSrc = resolveMediaUrl(
      item.previewUrl || item.preview || (item.type === 'image' ? (item.mediaUrl || item.media || ('/media/' + encodeURIComponent(item.id))) : ('/preview/' + encodeURIComponent(item.id)))
    );
    if (!previewSrc) {
      autoTintState.loading = false;
      return;
    }
    void extractWallpaperTint(previewSrc, { win, doc }).then((res) => {
      if (destroyed || seq !== autoTintSeq || !settings.glassAutoTint || settings.activeId !== targetId) return;
      if (res) {
        autoTintState = {
          activeId: targetId,
          dominant: res.dominant,
          lightTint: res.lightTint,
          darkTint: res.darkTint,
          loading: false,
        };
      } else {
        autoTintState = Object.assign({}, autoTintState, { loading: false });
      }
      void syncGlassLayer();
      pushUiUpdate();
    });
  }

  async function syncGlassLayer(forceRefresh = false) {
    if (destroyed) return;
    if (!glassStatus.enabled) {
      stripAllGlassArtifacts();
      return;
    }
    let sub = getGlassSubpackage();
    if (!sub || forceRefresh) sub = await ensureGlassBundleLoaded(forceRefresh);
    if (destroyed || !glassStatus.enabled) {
      if (!glassStatus.enabled) stripAllGlassArtifacts();
      return;
    }
    if (sub && typeof sub.applyGlass === 'function') {
      try { sub.applyGlass(getEffectiveGlassSettings()); } catch {}
    }
  }

  async function apiJson(pathname, init = {}) {
    if (!baseUrl || typeof win.fetch !== 'function') return { ok: false, status: 0, data: null };
    try {
      const headers = Object.assign({ 'Content-Type': 'application/json' }, init.headers || {});
      const res = await win.fetch(baseUrl + pathname, Object.assign({}, init, { headers, cache: 'no-store' }));
      const data = await res.json().catch(() => null);
      return { ok: Boolean(res.ok), status: res.status || 0, data };
    } catch (err) {
      return { ok: false, status: 0, data: { error: String(err?.message || err) } };
    }
  }

  function pushUiUpdate(extra = {}) {
    if (destroyed) return;
    settingsUi.update(Object.assign({
      settings,
      inventory,
      glassStatus,
      systemFontsState,
      autoTintState,
      layerState: wallpaperLayer.getDebugState(),
    }, extra));
  }

  function applyAllLayers() {
    if (destroyed) return;
    ensureCoreCss(doc);
    syncThemeAttr();
    wallpaperLayer.update(settings, inventory.wallpapers, baseUrl);
    fontEngine.apply(settings);
    rotationController.update(settings, inventory.wallpapers);
    refreshAutoTint();
    void syncGlassLayer();
    pushUiUpdate();
  }

  function queueChain(task) {
    pendingQueueCount += 1;
    persistChain = persistChain
      .then(task)
      .catch(() => {})
      .finally(() => {
        pendingQueueCount = Math.max(0, pendingQueueCount - 1);
      });
    return persistChain;
  }

  function enqueuePersist(rev) {
    return queueChain(async () => {
      if (destroyed) return;
      const snapshot = settings;
      const res = await apiJson('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(snapshot),
      });
      if (destroyed || rev !== localSettingsRev || persistTimer || pendingQueueCount > 1) return;
      if (res.ok && res.data && (res.data.settings || res.data.enabled !== undefined)) {
        settings = sanitizeSettingsPatch(res.data.settings || res.data, settings);
      }
    });
  }

  function flushPendingPersist() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
      return enqueuePersist(localSettingsRev);
    }
    return persistChain;
  }

  function runSerialized(fn) {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
      enqueuePersist(localSettingsRev);
    }
    let out;
    const p = queueChain(async () => {
      if (destroyed) return;
      out = await fn();
    });
    return p.then(() => out);
  }

  function applyServerMutation(revBefore, serverSettings, fallbackDelta, allowOverwrite = true) {
    if (destroyed) return;
    if (allowOverwrite && serverSettings && localSettingsRev === revBefore && !persistTimer && pendingQueueCount <= 1) {
      settings = sanitizeSettingsPatch(serverSettings, settings);
    } else if (fallbackDelta && typeof fallbackDelta === 'object') {
      settings = sanitizeSettingsPatch(fallbackDelta, settings);
    }
    applyAllLayers();
  }

  function applySettingsPatch(patch, patchOpts = {}) {
    if (destroyed || !patch || typeof patch !== 'object') return settings;
    if (patchOpts.skipPersist) {
      if (persistTimer || pendingQueueCount > 0) return settings;
      const next = sanitizeSettingsPatch(patch, settings);
      if (JSON.stringify(next) === JSON.stringify(settings)) return settings;
      settings = next;
      applyAllLayers();
      return settings;
    }

    localSettingsRev += 1;
    const rev = localSettingsRev;
    settings = sanitizeSettingsPatch(patch, settings);
    if (hasExtKey(patch)) writeExtSettingsCache(settings);
    const scope = classifyPatchScope(patch);

    if (patchOpts.live) {
      liveScope.wp = liveScope.wp || scope.wp;
      liveScope.glass = liveScope.glass || scope.glass;
      liveScope.fonts = liveScope.fonts || scope.fonts;
      liveScope.rot = liveScope.rot || scope.rot;

      settingsUi.update({ settings, silent: true });

      if (typeof win.requestAnimationFrame === 'function') {
        if (!pendingLiveRaf) {
          pendingLiveRaf = win.requestAnimationFrame(() => {
            pendingLiveRaf = 0;
            flushLiveScope();
          });
        }
      } else {
        flushLiveScope();
      }

      if (persistTimer) clearTimeout(persistTimer);
      persistTimer = setTimeout(() => {
        persistTimer = 0;
        void enqueuePersist(localSettingsRev);
      }, 220);
      return settings;
    }

    if (patchOpts.liveCommit) {
      liveScope.wp = liveScope.wp || scope.wp;
      liveScope.glass = liveScope.glass || scope.glass;
      liveScope.fonts = liveScope.fonts || scope.fonts;
      liveScope.rot = liveScope.rot || scope.rot;
      flushLiveScope();
      settingsUi.update({ settings, silent: true });
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = 0;
      }
      void enqueuePersist(rev);
      return settings;
    }

    // Discrete patch: cancel any pending rAF, flush merged scope + UI update
    liveScope.wp = liveScope.wp || scope.wp;
    liveScope.glass = liveScope.glass || scope.glass;
    liveScope.fonts = liveScope.fonts || scope.fonts;
    liveScope.rot = liveScope.rot || scope.rot;
    flushLiveScope();
    pushUiUpdate({ changedKeys: scope.keys });

    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
    }
    void enqueuePersist(rev);
    return settings;
  }

  function pickCurrentWallpaperOverride() {
    const out = {};
    for (let i = 0; i < PER_WP_OVERRIDE_KEYS.length; i++) {
      const k = PER_WP_OVERRIDE_KEYS[i];
      if (Object.prototype.hasOwnProperty.call(settings, k)) out[k] = settings[k];
    }
    return out;
  }

  function selectWallpaper(id) {
    const cleanId = typeof id === 'string' ? id : '';
    const prevId = settings.activeId || '';
    const patch = cleanId ? { enabled: true, activeId: cleanId } : { activeId: '' };
    if (settings.perWallpaperEnabled) {
      if (prevId && prevId !== cleanId) {
        patch.perWallpaperOverrides = { [prevId]: pickCurrentWallpaperOverride() };
      }
      const saved = cleanId && settings.perWallpaperOverrides && settings.perWallpaperOverrides[cleanId];
      if (saved && typeof saved === 'object') {
        for (let i = 0; i < PER_WP_OVERRIDE_KEYS.length; i++) {
          const k = PER_WP_OVERRIDE_KEYS[i];
          if (Object.prototype.hasOwnProperty.call(saved, k)) patch[k] = saved[k];
        }
      }
    }
    return applySettingsPatch(patch);
  }

  function buildProfileSnapshot(cur) {
    const snap = {};
    for (const [k, v] of Object.entries(cur || {})) {
      if (PROFILE_EXCLUDE_KEYS.has(k) || !Object.prototype.hasOwnProperty.call(DEFAULTS, k)) continue;
      if (v && typeof v === 'object' && !Array.isArray(v)) snap[k] = Object.assign({}, v);
      else if (Array.isArray(v)) snap[k] = v.slice();
      else snap[k] = v;
    }
    return snap;
  }

  async function refreshInventory(force = false) {
    const res = await apiJson('/api/inventory' + (force ? '?refresh=1' : ''), { method: 'GET' });
    if (destroyed) return inventory;
    if (res.ok && res.data) {
      inventory = {
        wallpapers: Array.isArray(res.data.wallpapers) ? res.data.wallpapers : (Array.isArray(res.data.items) ? res.data.items : []),
        steamDir: res.data.steamDir || res.data.installDir || '',
        installDir: res.data.installDir || res.data.steamDir || '',
        warnings: Array.isArray(res.data.warnings) ? res.data.warnings : [],
      };
      applyAllLayers();
    }
    return inventory;
  }

  async function refreshSystemFonts(force = false) {
    systemFontsState = Object.assign({}, systemFontsState, { loading: true, error: '' });
    pushUiUpdate();
    const res = await apiJson('/api/system-fonts' + (force ? '?refresh=1' : ''), { method: 'GET' });
    if (destroyed) return systemFontsState;
    if (res.ok && res.data && Array.isArray(res.data.fonts)) {
      systemFontsState = {
        fonts: res.data.fonts,
        loading: false,
        error: '',
        approximate: Boolean(res.data.approximate),
      };
    } else {
      systemFontsState = Object.assign({}, systemFontsState, {
        loading: false,
        error: (res.data && res.data.error) || '无法读取系统字体',
      });
    }
    pushUiUpdate();
    return systemFontsState;
  }

  async function runGlassProbeOnce() {
    if (destroyed || !baseUrl) return glassStatus;
    const seq = ++glassStateSeq;
    const res = await apiJson('/api/glass-status', { method: 'GET' });
    if (destroyed || seq !== glassStateSeq) return glassStatus;
    if (res.ok && res.data) {
      const nextEnabled = Boolean(res.data.enabled);
      const changed = nextEnabled !== glassStatus.enabled || res.data.version !== glassStatus.version;
      glassStatus = {
        enabled: nextEnabled,
        version: res.data.version || null,
        port: res.data.port || null,
        reason: res.data.reason || (nextEnabled ? 'ok' : 'disabled'),
      };
      if (changed) {
        await syncGlassLayer(true);
        if (!destroyed) {
          ensureCoreCss(doc);
          pushUiUpdate();
        }
      }
    }
    return glassStatus;
  }

  async function checkGlassStatus() {
    if (destroyed || !baseUrl) return glassStatus;
    if (glassInFlightPromise) {
      await glassInFlightPromise.catch(() => {});
      if (destroyed) return glassStatus;
      if (glassInFlightPromise) return glassInFlightPromise;
    }
    const p = runGlassProbeOnce().finally(() => {
      if (glassInFlightPromise === p) glassInFlightPromise = null;
    });
    glassInFlightPromise = p;
    return p;
  }

  async function onGlassStateChanged(enabled, bundleReadyOrSettings) {
    if (destroyed) return;
    glassStateSeq += 1;
    const prevEnabled = Boolean(glassStatus.enabled);
    const nextEnabled = Boolean(enabled);
    let settingsUpdated = false;
    if (bundleReadyOrSettings && typeof bundleReadyOrSettings === 'object' && 'enabled' in bundleReadyOrSettings) {
      if (!persistTimer && pendingQueueCount === 0) {
        const next = sanitizeSettingsPatch(bundleReadyOrSettings, settings);
        if (JSON.stringify(next) !== JSON.stringify(settings)) {
          settings = next;
          localSettingsRev += 1;
          settingsUpdated = true;
        }
      }
    }
    const sub = getGlassSubpackage();
    const alreadyMounted = Boolean(sub && typeof sub.isMounted === 'function' && sub.isMounted());
    const glassChanged = prevEnabled !== nextEnabled;
    const needsGlassAction = glassChanged || (nextEnabled && !alreadyMounted) || (!nextEnabled && alreadyMounted) || settingsUpdated;

    if (glassChanged || glassStatus.reason === 'init') {
      glassStatus = Object.assign({}, glassStatus, {
        enabled: nextEnabled,
        reason: nextEnabled ? 'cdp-push' : 'disabled',
      });
    }
    if (!needsGlassAction) return;

    if (nextEnabled) {
      await syncGlassLayer();
    } else {
      stripAllGlassArtifacts();
    }
    if (destroyed) return;
    if (settingsUpdated) {
      wallpaperLayer.update(settings, inventory.wallpapers, baseUrl);
      fontEngine.apply(settings);
      rotationController.update(settings, inventory.wallpapers);
    }
    ensureCoreCss(doc);
    pushUiUpdate();
  }

  let lastLayerBadgeSig = '';
  const wallpaperLayer = createWallpaperLayer({
    win,
    doc,
    baseUrl,
    settings,
    wallpapers: inventory.wallpapers,
    onStateChange: (layerState) => {
      const sig = `${layerState?.liveStatus || ''}|${Boolean(layerState?.paused)}|${layerState?.activeId || ''}`;
      if (sig === lastLayerBadgeSig) return;
      lastLayerBadgeSig = sig;
      pushUiUpdate({ layerState, changedKeys: ['layerState'] });
    },
  });

  const fontEngine = createFontEngine({ doc });

  const rotationController = createRotationController({
    win,
    doc,
    settings,
    wallpapers: inventory.wallpapers,
    onSelect: (id) => selectWallpaper(id),
  });

  const settingsUi = createSettingsUi({
    win,
    doc,
    settings,
    inventory,
    glassStatus,
    systemFontsState,
    actions: {
      getBaseUrl: () => baseUrl,
      onPatchSettings: (patch, pOpts) => applySettingsPatch(patch, pOpts),
      onSelectWallpaper: (id) => selectWallpaper(id),
      onNextWallpaper: () => rotationController.nextNow(),
      onHideWallpaper: (id) => runSerialized(async () => {
        const revBefore = localSettingsRev;
        const res = await apiJson('/api/library/hide', { method: 'POST', body: JSON.stringify({ id }) });
        if (destroyed || !res.ok) return;
        const nextHidden = Array.isArray(res.data?.hiddenIds)
          ? res.data.hiddenIds
          : Array.from(new Set([...(settings.hiddenIds || []), id]));
        const delta = { hiddenIds: nextHidden };
        if (settings.activeId === id || res.data?.settings?.activeId === '') delta.activeId = '';
        applyServerMutation(revBefore, res.data?.settings, delta, true);
      }),
      onRestoreWallpaper: (id, all) => runSerialized(async () => {
        const revBefore = localSettingsRev;
        const res = await apiJson('/api/library/restore', {
          method: 'POST',
          body: JSON.stringify(all ? { all: true } : { id }),
        });
        if (destroyed || !res.ok) return;
        const nextHidden = Array.isArray(res.data?.hiddenIds)
          ? res.data.hiddenIds
          : (all ? [] : (settings.hiddenIds || []).filter((x) => x !== id));
        applyServerMutation(revBefore, res.data?.settings, { hiddenIds: nextHidden }, true);
      }),
      onToggleFavorite: (id) => {
        const favs = new Set(Array.isArray(settings.favoriteIds) ? settings.favoriteIds : []);
        if (favs.has(id)) favs.delete(id);
        else favs.add(id);
        applySettingsPatch({ favoriteIds: Array.from(favs) });
      },
      onUploadBase64: async (payload) => {
        settingsUi.setStatus('正在上传…');
        const res = await apiJson('/api/uploads', { method: 'POST', body: JSON.stringify(payload) });
        if (res.ok) {
          settingsUi.setStatus('上传成功', 'ok');
          await refreshInventory(true);
          const id = res.data?.item?.id || res.data?.upload?.id;
          if (id) selectWallpaper(id);
        } else {
          settingsUi.setStatus('上传失败: ' + ((res.data && res.data.error) || res.status), 'error');
        }
      },
      onUploadPick: async () => {
        settingsUi.setStatus('正在打开文件选择器…');
        const res = await apiJson('/api/uploads', { method: 'POST', body: JSON.stringify({ action: 'pick' }) });
        const pickedId = res.data?.item?.id || res.data?.upload?.id;
        if (res.ok && (res.data?.canceled || res.data?.cancelled)) {
          settingsUi.setStatus('已取消选择');
        } else if (res.ok && pickedId) {
          settingsUi.setStatus('导入成功', 'ok');
          await refreshInventory(true);
          selectWallpaper(pickedId);
        } else if (!res.ok) {
          settingsUi.setStatus('导入失败: ' + ((res.data && res.data.error) || res.status), 'error');
        }
      },
      onDeleteUpload: (id) => runSerialized(async () => {
        const res = await apiJson('/api/uploads/' + encodeURIComponent(id), { method: 'DELETE' });
        if (destroyed || !res.ok) return;
        const delta = {
          hiddenIds: (settings.hiddenIds || []).filter((x) => x !== id),
          favoriteIds: (settings.favoriteIds || []).filter((x) => x !== id),
        };
        if (settings.activeId === id) delta.activeId = '';
        settings = sanitizeSettingsPatch(delta, settings);
        applyAllLayers();
        await refreshInventory(true);
        if (!destroyed) settingsUi.setStatus('已删除上传壁纸', 'ok');
      }),
      onAddWeDir: (dirPath) => runSerialized(async () => {
        const revBefore = localSettingsRev;
        const res = await apiJson('/api/we-dirs', { method: 'POST', body: JSON.stringify({ path: dirPath }) });
        if (destroyed) return;
        if (res.ok) {
          const nextDirs = Array.isArray(res.data?.customWeDirs)
            ? res.data.customWeDirs
            : (Array.isArray(res.data?.settings?.customWeDirs)
              ? res.data.settings.customWeDirs
              : Array.from(new Set([...(settings.customWeDirs || []), dirPath])));
          applyServerMutation(revBefore, res.data?.settings, { customWeDirs: nextDirs }, true);
          await refreshInventory(true);
          if (!destroyed) settingsUi.setStatus('目录已添加', 'ok');
        } else {
          settingsUi.setStatus('添加目录失败: ' + ((res.data && res.data.error) || res.status), 'error');
        }
      }),
      onPickWeDir: async () => {
        await flushPendingPersist();
        if (destroyed) return;
        const revBefore = localSettingsRev;
        const res = await apiJson('/api/we-dirs', { method: 'POST', body: JSON.stringify({ action: 'pick' }) });
        if (destroyed) return;
        if (res.ok && (res.data?.canceled || res.data?.cancelled)) {
          settingsUi.setStatus('已取消选择');
        } else if (res.ok) {
          const nextDirs = Array.isArray(res.data?.customWeDirs)
            ? res.data.customWeDirs
            : res.data?.settings?.customWeDirs;
          applyServerMutation(revBefore, res.data?.settings, Array.isArray(nextDirs) ? { customWeDirs: nextDirs } : null, true);
          await refreshInventory(true);
          if (!destroyed) settingsUi.setStatus('目录已添加', 'ok');
        } else {
          settingsUi.setStatus('选择目录失败: ' + ((res.data && res.data.error) || res.status), 'error');
        }
      },
      onRemoveWeDir: (dirPath) => runSerialized(async () => {
        const revBefore = localSettingsRev;
        const res = await apiJson('/api/we-dirs', { method: 'DELETE', body: JSON.stringify({ path: dirPath }) });
        if (destroyed || !res.ok) return;
        const nextDirs = Array.isArray(res.data?.customWeDirs)
          ? res.data.customWeDirs
          : (Array.isArray(res.data?.settings?.customWeDirs)
            ? res.data.settings.customWeDirs
            : (settings.customWeDirs || []).filter((d) => d !== dirPath));
        applyServerMutation(revBefore, res.data?.settings, { customWeDirs: nextDirs }, true);
        await refreshInventory(true);
      }),
      onRescanInventory: async () => {
        settingsUi.setStatus('正在扫描壁纸库…');
        await refreshInventory(true);
        settingsUi.setStatus('扫描完成 (' + inventory.wallpapers.length + ' 项)', 'ok');
      },
      onRefreshSystemFonts: () => refreshSystemFonts(true),
      onResetFonts: () => {
        applySettingsPatch({
          fontsEnabled: DEFAULTS.fontsEnabled,
          uiFontFamily: DEFAULTS.uiFontFamily,
          codeFontFamily: DEFAULTS.codeFontFamily,
          uiFontSize: DEFAULTS.uiFontSize,
          codeFontSize: DEFAULTS.codeFontSize,
          uiFontWeight: DEFAULTS.uiFontWeight,
          uiLineHeight: DEFAULTS.uiLineHeight,
          uiLetterSpacing: DEFAULTS.uiLetterSpacing,
        });
      },
      onSaveProfile: (name, overwriteId) => {
        const cleanName = String(name || '').trim().slice(0, 48);
        if (!cleanName) return;
        const list = Array.isArray(settings.savedProfiles) ? settings.savedProfiles.slice() : [];
        const snapshot = buildProfileSnapshot(settings);
        const now = Date.now();
        const existingIdx = overwriteId
          ? list.findIndex((p) => p && p.id === overwriteId)
          : list.findIndex((p) => p && p.name === cleanName);
        if (existingIdx >= 0) {
          list[existingIdx] = { id: list[existingIdx].id, name: cleanName, updatedAt: now, snapshot };
        } else {
          list.unshift({ id: 'prof_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6), name: cleanName, updatedAt: now, snapshot });
        }
        applySettingsPatch({ savedProfiles: list.slice(0, 24) });
        settingsUi.setStatus('方案「' + cleanName + '」已保存', 'ok');
      },
      onApplyProfile: (profileId) => {
        const list = Array.isArray(settings.savedProfiles) ? settings.savedProfiles : [];
        const hit = list.find((p) => p && p.id === profileId);
        if (!hit || !hit.snapshot) return;
        applySettingsPatch(hit.snapshot);
        settingsUi.setStatus('已切换方案「' + hit.name + '」', 'ok');
      },
      onDeleteProfile: (profileId) => {
        const list = (Array.isArray(settings.savedProfiles) ? settings.savedProfiles : []).filter((p) => p && p.id !== profileId);
        applySettingsPatch({ savedProfiles: list });
        settingsUi.setStatus('方案已删除');
      },
      onSaveCurrentWallpaperOverride: () => {
        if (!settings.activeId) return;
        applySettingsPatch({
          perWallpaperEnabled: true,
          perWallpaperOverrides: { [settings.activeId]: pickCurrentWallpaperOverride() },
        });
        settingsUi.setStatus('已为当前壁纸记住专属调参', 'ok');
      },
      onClearCurrentWallpaperOverride: () => {
        if (!settings.activeId) return;
        applySettingsPatch({ perWallpaperOverrides: { [settings.activeId]: null } });
        settingsUi.setStatus('已清除当前壁纸的专属记忆');
      },
      onExportConfig: () => {
        try {
          const payload = JSON.stringify({
            plugin: 'wallpaper-engine',
            version,
            exportedAt: new Date().toISOString(),
            settings,
          }, null, 2);
          const BlobCtor = win.Blob || (typeof Blob === 'function' ? Blob : null);
          const UrlApi = win.URL || (typeof URL !== 'undefined' ? URL : null);
          if (!BlobCtor || !UrlApi || typeof UrlApi.createObjectURL !== 'function' || !doc) return;
          const blob = new BlobCtor([payload], { type: 'application/json;charset=utf-8' });
          const url = UrlApi.createObjectURL(blob);
          const a = doc.createElement('a');
          a.href = url;
          a.download = 'wallpaper-engine-config.json';
          doc.body?.appendChild?.(a);
          a.click?.();
          a.remove?.();
          setTimeout(() => { try { UrlApi.revokeObjectURL(url); } catch {} }, 1000);
          settingsUi.setStatus('配置 JSON 已导出', 'ok');
        } catch (err) {
          settingsUi.setStatus('导出失败: ' + String(err?.message || err), 'error');
        }
      },
      onImportConfig: (rawText) => {
        try {
          const parsed = JSON.parse(String(rawText || ''));
          const candidate = parsed && typeof parsed === 'object' && parsed.settings && typeof parsed.settings === 'object'
            ? parsed.settings
            : parsed;
          if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
            settingsUi.setStatus('配置文件格式无效', 'error');
            return;
          }
          applySettingsPatch(candidate);
          settingsUi.setStatus('配置已导入并应用', 'ok');
        } catch (err) {
          settingsUi.setStatus('导入 JSON 解析失败: ' + String(err?.message || err), 'error');
        }
      },
    },
  });

  const isTypingTarget = (target) => {
    if (!target || target.nodeType !== 1) return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return false;
  };

  const onGlobalKeyDown = (e) => {
    if (destroyed || !e || settings.shortcutsEnabled === false) return;
    if (e.repeat || !e.ctrlKey || !e.altKey || e.metaKey || e.shiftKey) return;
    if (isTypingTarget(e.target)) return;
    const code = String(e.code || '');
    const key = String(e.key || '').toLowerCase();
    if (code === 'KeyP' || key === 'p') {
      e.preventDefault?.();
      applySettingsPatch({ paused: !settings.paused });
    } else if (code === 'KeyN' || key === 'n') {
      e.preventDefault?.();
      rotationController.next();
    } else if (code === 'KeyW' || key === 'w') {
      e.preventDefault?.();
      applySettingsPatch({ enabled: !settings.enabled });
    } else if (code === 'KeyM' || key === 'm') {
      e.preventDefault?.();
      applySettingsPatch({ glassWindowMode: settings.glassWindowMode === 'framed' ? 'fullbleed' : 'framed' });
    }
  };
  try { win.addEventListener?.('keydown', onGlobalKeyDown, true); } catch {}

  const onVisibilityChange = () => {
    if (destroyed) return;
    if (doc && !doc.hidden) {
      void checkGlassStatus();
    }
  };

  try { doc?.addEventListener?.('visibilitychange', onVisibilityChange); } catch {}

  const MO = win.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
  if (MO && doc && doc.documentElement) {
    try {
      let isHandlingThemeMut = false;
      let lastObservedTheme = detectTheme();
      const handleThemeMut = () => {
        if (destroyed || isHandlingThemeMut) return;
        const themeChanged = syncThemeAttr();
        const nextTheme = detectTheme();
        if (!themeChanged && nextTheme === lastObservedTheme) return;
        lastObservedTheme = nextTheme;
        if (!glassStatus.enabled) return;
        const sub = getGlassSubpackage();
        if (!sub || typeof sub.applyGlass !== 'function') return;
        isHandlingThemeMut = true;
        try {
          sub.applyGlass(getEffectiveGlassSettings());
        } catch {
        } finally {
          try { themeObserver?.takeRecords?.(); } catch {}
          isHandlingThemeMut = false;
        }
      };
      themeObserver = new MO(handleThemeMut);
      themeObserver.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-ag-cs-theme', 'data-theme'],
      });
      if (doc.body) {
        themeObserver.observe(doc.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
      }
    } catch {
      themeObserver = null;
    }
  }

  glassTimer = setInterval(() => {
    if (destroyed || (doc && doc.hidden)) return;
    void checkGlassStatus();
  }, GLASS_POLL_MS);
  if (typeof glassTimer?.unref === 'function') glassTimer.unref();

  ensureCoreCss(doc);
  syncThemeAttr();
  applyAllLayers();

  // Initial bootstrap load (each request applies immediately without blocking others)
  const bootstrapPromise = Promise.allSettled([
    apiJson('/api/settings', { method: 'GET' }).then((res) => {
      if (destroyed) return;
      if (localSettingsRev === 0 && !persistTimer && pendingQueueCount === 0 && res.ok && res.data) {
        const raw = res.data.settings || res.data;
        const ext = readExtSettingsCache();
        const mergedRaw = raw && typeof raw === 'object' ? Object.assign({}, raw) : {};
        if (ext) {
          for (let i = 0; i < CLIENT_EXT_KEYS.length; i++) {
            const k = CLIENT_EXT_KEYS[i];
            if (!Object.prototype.hasOwnProperty.call(mergedRaw, k) && Object.prototype.hasOwnProperty.call(ext, k)) {
              mergedRaw[k] = ext[k];
            }
          }
        }
        settings = sanitizeSettings(mergedRaw);
        applyAllLayers();
      }
    }),
    apiJson('/api/inventory', { method: 'GET' }).then((res) => {
      if (destroyed) return;
      if (res.ok && res.data) {
        const d = res.data;
        inventory = {
          wallpapers: Array.isArray(d.wallpapers) ? d.wallpapers : (Array.isArray(d.items) ? d.items : []),
          steamDir: d.steamDir || d.installDir || '',
          installDir: d.installDir || d.steamDir || '',
          warnings: Array.isArray(d.warnings) ? d.warnings : [],
        };
        applyAllLayers();
      }
    }),
    apiJson('/api/glass-status', { method: 'GET' }).then(async (res) => {
      if (destroyed) return;
      if (glassStateSeq === 0 && glassStatus.reason !== 'cdp-push' && res.ok && res.data) {
        const gData = res.data;
        glassStatus = {
          enabled: Boolean(gData.enabled),
          version: gData.version || null,
          port: gData.port || null,
          reason: gData.reason || 'init',
        };
        await syncGlassLayer(true);
        if (!destroyed) {
          ensureCoreCss(doc);
          pushUiUpdate();
        }
      }
    }),
    apiJson('/api/system-fonts', { method: 'GET' }).then((res) => {
      if (destroyed) return;
      if (res.ok && res.data && Array.isArray(res.data.fonts)) {
        systemFontsState = {
          fonts: res.data.fonts,
          loading: false,
          error: '',
          approximate: Boolean(res.data.approximate),
        };
        pushUiUpdate();
      }
    }),
  ]);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (glassTimer) {
      try { clearInterval(glassTimer); } catch {}
      glassTimer = 0;
    }
    if (persistTimer) {
      try { clearTimeout(persistTimer); } catch {}
      persistTimer = 0;
    }
    if (pendingLiveRaf) {
      try { win.cancelAnimationFrame?.(pendingLiveRaf); } catch {}
      pendingLiveRaf = 0;
    }
    if (themeObserver) {
      try { themeObserver.disconnect(); } catch {}
      themeObserver = null;
    }
    try { doc?.removeEventListener?.('visibilitychange', onVisibilityChange); } catch {}
    try { win.removeEventListener?.('keydown', onGlobalKeyDown, true); } catch {}

    rotationController.destroy();
    wallpaperLayer.destroy();
    fontEngine.destroy();
    settingsUi.destroy();
    stripAllGlassArtifacts();
    removeCoreCss(doc);

    if (doc && doc.documentElement) {
      doc.documentElement.removeAttribute('data-we-theme');
    }
    if (g.__agWeRuntime === runtime) {
      delete g.__agWeRuntime;
    }
    if (win && win !== g && win.__agWeRuntime === runtime) {
      delete win.__agWeRuntime;
    }
  }

  const runtime = {
    version,
    baseUrl,
    getSettings: () => settings,
    getInventory: () => inventory,
    getGlassStatus: () => glassStatus,
    applySettingsPatch,
    selectWallpaper,
    openStudio: (tab) => settingsUi.openStudio(tab),
    closeStudio: () => settingsUi.closeStudio(),
    onGlassStateChanged,
    refreshInventory,
    refreshSystemFonts,
    checkGlassStatus,
    rotationController,
    wallpaperLayer,
    fontEngine,
    settingsUi,
    readyPromise: bootstrapPromise,
    destroy,
  };

  g.__agWeRuntime = runtime;
  if (win && win !== g) win.__agWeRuntime = runtime;
  return runtime;
}

export { mount };
