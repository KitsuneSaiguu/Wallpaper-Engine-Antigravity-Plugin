if (!globalThis.WebWallGL) {
  throw new Error('WebWallGL 引擎未加载（./engine/webwallgl.global.min.js）');
}

const { createScene, httpSource, fileSource, createMediaSource } = globalThis.WebWallGL;

const params = new URLSearchParams(location.search);
const pageType = String(params.get('type') || 'scene').toLowerCase();
const pageId = params.get('id') || '';
const pageSrc = params.get('src') || '';
const pageMediaBase = params.get('mediaBase') || '';

const FITS = new Set(['cover', 'contain', 'stretch']);
function fitOf(v) {
  const s = String(v || 'cover').toLowerCase();
  if (s === 'center') return 'contain';
  if (s === 'fill' || s === 'stretch') return 'stretch';
  return FITS.has(s) ? s : 'cover';
}

function parseBoolParam(raw, fallback = false) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return fallback;
}

function normalizeVolume(rawVol, muted) {
  if (muted) return 0;
  const n = Number(rawVol);
  if (!Number.isFinite(n)) return 1;
  const scaled = n > 1 ? n / 100 : n;
  return Math.max(0, Math.min(1, scaled));
}

const WALLPAPER_FILTERS = {
  none: '',
  blur: 'blur(14px)',
  grayscale: 'grayscale(1)',
  sepia: 'sepia(0.75)',
  vivid: 'saturate(1.6)',
  warm: 'sepia(0.35) saturate(1.35) brightness(1.05)',
  cool: 'sepia(0.25) hue-rotate(175deg) saturate(1.3) brightness(1.03)',
  invert: 'invert(1)',
  brighten: 'brightness(1.3)',
  darken: 'brightness(0.72)',
  contrast: 'contrast(1.35)',
};

const host = document.getElementById('wp');

let current = {
  id: pageId,
  type: pageType,
  src: pageSrc,
  mediaBase: pageMediaBase,
};

let desiredPaused = parseBoolParam(params.get('paused'), false);
let initialMuted = params.has('muted') ? parseBoolParam(params.get('muted'), true) : true;
let volume = params.has('volume')
  ? normalizeVolume(params.get('volume'), initialMuted)
  : (initialMuted ? 0 : 1);
let pendingProps = null;

function postParentEvent(event, stats) {
  try {
    if (window.parent && typeof window.parent.postMessage === 'function') {
      window.parent.postMessage({ type: 'we:event', event, stats: stats || null }, '*');
    }
  } catch {
    /* ignore postMessage failures */
  }
}

function resolveSceneDirUrl(cfg) {
  const base = String(cfg.mediaBase || '').replace(/\/+$/, '');
  const src = String(cfg.src || '').trim();
  if (/^https?:\/\//i.test(src)) {
    return src.replace(/[?#].*$/, '').replace(/\/[^/]*\.(?:pkg|json)$/i, '');
  }
  if (!base) return '';
  if (/\/scene-files$/i.test(base)) {
    return src ? `${base}/${src.replace(/^\/+/, '')}` : '';
  }
  // mediaBase is already `${origin}/scene-files/${id}`
  if (!src || src === cfg.id || /^[^/]+\.(?:pkg|json)$/i.test(src)) {
    return base;
  }
  const cleanRel = src.replace(/^\/+/, '').replace(/\/[^/]*\.(?:pkg|json)$/i, '');
  if (!cleanRel || cleanRel === cfg.id) return base;
  return `${base}/${cleanRel}`;
}

function resolveWebEntryUrl(cfg) {
  const src = String(cfg.src || '').trim();
  if (!src) return '';
  if (/^https?:\/\//i.test(src)) return src;
  const base = String(cfg.mediaBase || '').replace(/\/+$/, '');
  if (base) {
    if (src.startsWith('/')) {
      try {
        return new URL(src, new URL(base, location.href).origin).href;
      } catch {
        return src;
      }
    }
    return `${base}/${src.replace(/^\/+/, '')}`;
  }
  try {
    return new URL(src, location.href).href;
  } catch {
    return src;
  }
}

/** Web wallpaper source: `entryUrl` is the HTML entry; project.json sits next to it. */
function webSource(entryUrl) {
  const dir = entryUrl.replace(/[?#].*$/, '').replace(/\/[^/]*$/, '');
  let project = null;
  return {
    key: dir,
    project() {
      project ??= fetch(`${dir}/project.json`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((p) => ({ ...(p && typeof p === 'object' ? p : {}), type: 'web' }));
      return project;
    },
    async webEntry() {
      return { url: entryUrl };
    },
    scenePkg() {
      return Promise.reject(new Error('网页壁纸没有 scene.pkg'));
    },
  };
}

function sourceOf(cfg) {
  if (cfg.type === 'web') {
    const entryUrl = resolveWebEntryUrl(cfg);
    return entryUrl ? webSource(entryUrl) : null;
  }
  const dirUrl = resolveSceneDirUrl(cfg);
  return dirUrl ? httpSource(dirUrl) : null;
}

const inst = createScene(host, {
  fit: fitOf(params.get('fit')),
  fps: Number(params.get('sceneFps')) || 30,
  volume,
  renderDpr: Number(params.get('renderDpr')) || 0,
  videoTexScale: Number(params.get('vidscale')) || 0,
  ...(params.get('autoq') === '0' ? { autoQuality: false } : {}),
  ...(params.get('bake') === '0' ? { bake: false } : {}),
});

const webState = { loaded: false, error: null };
let fallbackFrame = null;
let loadGeneration = 0;
let loadSettled = false;
let readySent = false;
let firstFrameSent = false;
const LOAD_HANG_MS = 30000;
let loadWatchdog = null;
let frameReportTimer = null;

function getStatsSnapshot() {
  const st = inst.stats || {};
  return {
    type: current.type || null,
    id: current.id || '',
    src: current.src || '',
    fps: Math.round(Number(st.fps) || 0),
    running: Boolean(st.running),
    paused: Boolean(inst.paused),
    webLoaded: current.type === 'web' ? webState.loaded : null,
    webError: current.type === 'web' ? webState.error : null,
    fallback: Boolean(fallbackFrame),
  };
}

function applyPropsObject(rawProps) {
  if (!rawProps || typeof rawProps !== 'object') return;
  const flat = {};
  const wire = {};
  for (const [k, v] of Object.entries(rawProps)) {
    const val = v && typeof v === 'object' && 'value' in v ? v.value : v;
    flat[k] = val;
    wire[k] = { value: val };
  }
  pendingProps = flat;
  try {
    inst.setProperties(flat);
  } catch {
    /* ignore before scene mount */
  }
  // Also forward to same-origin web wallpaper listener if present and not already handled
  try {
    const frame = host.querySelector('iframe:not(.we-fallback)');
    if (frame && frame.contentWindow) {
      const cw = frame.contentWindow;
      if (typeof cw.__weApplyProps === 'function') {
        cw.__weApplyProps(wire);
      } else if (cw.wallpaperPropertyListener && typeof cw.wallpaperPropertyListener.applyUserProperties === 'function') {
        cw.wallpaperPropertyListener.applyUserProperties(wire);
      }
    }
  } catch {
    /* sandboxed cross-origin web frame receives props via WebWallGL postMessage bridge */
  }
}

function watchWebFrame(frame) {
  if (!frame || frame.dataset.weWatched) return;
  frame.dataset.weWatched = '1';
  frame.addEventListener('load', () => {
    webState.loaded = true;
    if (pendingProps) applyPropsObject(pendingProps);
    if (loadSettled && !readySent) {
      readySent = true;
      postParentEvent('ready', getStatsSnapshot());
    }
  });
  frame.addEventListener('error', () => {
    webState.error = 'iframe error';
    postParentEvent('error', { ...getStatsSnapshot(), message: 'iframe error' });
  });
}

new MutationObserver(() => {
  for (const f of host.querySelectorAll('iframe:not(.we-fallback)')) {
    watchWebFrame(f);
  }
}).observe(host, { childList: true, subtree: true });

function disarmLoadWatchdog() {
  if (loadWatchdog !== null) {
    clearTimeout(loadWatchdog);
    loadWatchdog = null;
  }
}

function clearFallback() {
  fallbackFrame?.remove();
  fallbackFrame = null;
  window.frameElement?.classList?.remove('we-live-fallback-ready');
}

function showFallback(reason = 'load-failed') {
  if (fallbackFrame) return;
  loadSettled = false;
  disarmLoadWatchdog();
  try {
    inst.release();
  } catch {
    /* already released */
  }
  const f = document.createElement('iframe');
  f.className = 'we-fallback';
  f.setAttribute('sandbox', 'allow-scripts');
  f.src = new URL('./default-wallpaper/index.html', import.meta.url).href;
  fallbackFrame = f;
  const generation = loadGeneration;
  f.addEventListener('load', () => {
    if (generation === loadGeneration && fallbackFrame === f && current.type === 'scene') {
      try {
        window.frameElement?.classList?.add('we-live-fallback-ready');
      } catch {
        /* cross-origin frameElement unavailable */
      }
    }
  }, { once: true });
  host.appendChild(f);
  postParentEvent('fallback', { ...getStatsSnapshot(), reason });
}

function handleLoadError(err) {
  const message = String(err?.message ?? err ?? 'unknown error');
  if (current.type === 'web') webState.error = message;
  postParentEvent('error', { ...getStatsSnapshot(), message });
  showFallback(message);
}

inst.on('error', (err) => {
  if (loadSettled) handleLoadError(err);
});

function loadCurrent(source) {
  const generation = ++loadGeneration;
  loadSettled = false;
  readySent = false;
  firstFrameSent = false;
  disarmLoadWatchdog();
  clearFallback();
  webState.loaded = false;
  webState.error = null;

  const src = source ?? sourceOf(current);
  if (!src) {
    handleLoadError(new Error(current.type === 'web' ? '网页壁纸缺少 src' : '场景壁纸缺少 mediaBase/src'));
    return;
  }

  loadWatchdog = setTimeout(() => {
    loadWatchdog = null;
    if (generation !== loadGeneration || loadSettled) return;
    handleLoadError(new Error(`load() ${LOAD_HANG_MS}ms 未落定`));
  }, LOAD_HANG_MS);

  inst
    .load(src)
    .then(() => {
      if (generation !== loadGeneration) return;
      disarmLoadWatchdog();
      loadSettled = true;
      inst.setVolume(volume);
      if (pendingProps) applyPropsObject(pendingProps);
      if (desiredPaused) inst.pause();
      else inst.resume();
      if (current.type !== 'web' || webState.loaded) {
        readySent = true;
        postParentEvent('ready', getStatsSnapshot());
      } else {
        // Fallback ready signal if web iframe already loaded synchronously or takes a moment
        setTimeout(() => {
          if (generation === loadGeneration && !readySent && !fallbackFrame) {
            readySent = true;
            postParentEvent('ready', getStatsSnapshot());
          }
        }, 400);
      }
    })
    .catch((err) => {
      if (generation !== loadGeneration) return;
      disarmLoadWatchdog();
      if (!fallbackFrame) handleLoadError(err);
    });
}

function applyFilter(id) {
  const key = typeof id === 'string' ? id : 'none';
  host.style.filter = WALLPAPER_FILTERS[key] ?? '';
}

if (params.has('filter')) {
  applyFilter(params.get('filter'));
}

let mediaInit = null;
let mediaControls = null;
let mediaSrc = null;
function applyMedia(rebuild) {
  if (!mediaInit && !mediaControls) {
    mediaSrc = null;
    inst.setMedia(null);
    return;
  }
  const init = mediaInit ?? { hasMedia: false };
  if (mediaSrc && !rebuild) {
    mediaSrc.set(init);
    return;
  }
  mediaSrc = createMediaSource(init, mediaControls ?? undefined);
  inst.setMedia(mediaSrc);
}

window.__wpStats = {
  frame: () => inst.stats,
};

window.__wp = {
  setWallpaper(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    current = {
      id: cfg.id ?? current.id,
      type: String(cfg.type || 'scene').toLowerCase(),
      src: cfg.src || '',
      mediaBase: cfg.mediaBase ?? current.mediaBase,
    };
    if (cfg.fit) inst.setFit(fitOf(cfg.fit));
    if (cfg.sceneFps) inst.setFps(Number(cfg.sceneFps) || 30);
    if ('muted' in cfg || 'volume' in cfg) {
      const m = 'muted' in cfg ? Boolean(cfg.muted) : volume === 0;
      const v = 'volume' in cfg ? cfg.volume : volume;
      volume = normalizeVolume(v, m);
      inst.setVolume(volume);
    }
    if ('paused' in cfg) {
      desiredPaused = Boolean(cfg.paused);
    }
    if ('filter' in cfg && typeof cfg.filter === 'string') {
      applyFilter(cfg.filter);
    }
    if (cfg.props && typeof cfg.props === 'object') {
      pendingProps = cfg.props;
    }
    loadCurrent();
  },
  pause() {
    desiredPaused = true;
    inst.pause();
  },
  resume() {
    desiredPaused = false;
    inst.resume();
  },
  setFit(fit) {
    inst.setFit(fitOf(fit));
  },
  setVolume(v, muted = false) {
    volume = normalizeVolume(v, muted);
    inst.setVolume(volume);
  },
  release() {
    loadGeneration++;
    loadSettled = false;
    disarmLoadWatchdog();
    inst.release();
  },
  restore() {
    if (fallbackFrame) loadCurrent();
    else {
      loadSettled = true;
      inst.restore();
    }
  },
  setRenderDpr(dpr) {
    inst.setRenderDpr(Number(dpr) || 0);
  },
  setSceneFps(fps) {
    inst.setFps(Number(fps) || 30);
  },
  setQuality(patch) {
    inst.setQuality(patch ?? {});
  },
  getQuality() {
    return inst.getQuality();
  },
  setFilter(id) {
    applyFilter(id);
  },
  updateWebProps(wire) {
    applyPropsObject(wire);
  },
  pushPointer(u, v, buttons, mods) {
    inst.pushPointer(Number(u) || 0, Number(v) || 0, Number(buttons) || 0, Number(mods) || 0);
  },
  pointerLeave() {
    inst.pointerLeave();
  },
  pushWheel(dx, dy, mode, mods) {
    inst.pushWheel(Number(dx) || 0, Number(dy) || 0, Number(mode) || 0, Number(mods) || 0);
  },
  loadSceneFile(file, project) {
    current = { ...current, type: 'scene' };
    loadCurrent(fileSource(file, project));
  },
  setAudioBridge(fn) {
    inst.setAudio(typeof fn === 'function' ? { snapshot: () => fn() } : null);
  },
  capture(maxWidth) {
    const src = inst.canvas instanceof HTMLCanvasElement ? inst.canvas : host.querySelector('canvas');
    if (!src || !src.width || !src.height) return null;
    try {
      const limit = maxWidth && maxWidth > 0 ? maxWidth : 0;
      if (!limit || src.width <= limit) return src.toDataURL('image/jpeg', 0.85);
      const off = document.createElement('canvas');
      off.width = limit;
      off.height = Math.max(1, Math.round(src.height * (limit / src.width)));
      const ctx = off.getContext('2d');
      if (!ctx) return src.toDataURL('image/jpeg', 0.85);
      ctx.drawImage(src, 0, 0, off.width, off.height);
      return off.toDataURL('image/jpeg', 0.85);
    } catch {
      return null;
    }
  },
  getProperties() {
    return inst.getProperties() ?? null;
  },
  setMedia(init) {
    mediaInit = init && typeof init === 'object' ? init : null;
    applyMedia(false);
  },
  setMediaControl(controls) {
    mediaControls = controls && typeof controls === 'object' ? controls : null;
    applyMedia(true);
  },
  setOcclusion(payload) {
    inst.setOcclusion(payload ?? null);
  },
  getState() {
    return getStatsSnapshot();
  },
};

window.__weSetOcclusion = (payload) => {
  try {
    inst.setOcclusion(payload ?? null);
  } catch {
    /* ignore */
  }
};

// Cross-origin command channel from parent host (Antigravity vscode-file:// -> 127.0.0.1)
window.addEventListener('message', (ev) => {
  const msg = ev && ev.data;
  if (!msg || typeof msg !== 'object' || msg.type !== 'we:cmd') return;
  if (ev.source && window.parent !== window && ev.source !== window.parent && ev.source !== window) {
    return;
  }
  const action = String(msg.action || '');
  const payload = msg.payload;
  try {
    switch (action) {
      case 'setWallpaper':
        window.__wp.setWallpaper(payload);
        break;
      case 'setPaused': {
        const paused = typeof payload === 'boolean' ? payload : Boolean(payload && payload.paused);
        if (paused) window.__wp.pause();
        else window.__wp.resume();
        break;
      }
      case 'setFit': {
        const fit = typeof payload === 'string' ? payload : (payload && payload.fit);
        window.__wp.setFit(fit);
        break;
      }
      case 'setFps': {
        const fps = typeof payload === 'number' ? payload : (payload && (payload.sceneFps ?? payload.fps));
        window.__wp.setSceneFps(fps);
        break;
      }
      case 'setVolume': {
        if (payload && typeof payload === 'object') {
          window.__wp.setVolume(payload.volume, Boolean(payload.muted));
        } else {
          window.__wp.setVolume(payload, false);
        }
        break;
      }
      case 'setFilter': {
        // Core CSS on parent owns visual filter/opacity/blur/dim for embedded live iframes.
        // Only apply internal host.style.filter when running standalone or explicitly requested without parent CSS vars.
        if (window.parent !== window) {
          host.style.filter = '';
          break;
        }
        if (typeof payload === 'string') {
          window.__wp.setFilter(payload);
        } else if (payload && typeof payload === 'object' && !('opacity' in payload) && !('dim' in payload)) {
          window.__wp.setFilter(payload.filter);
        } else {
          window.__wp.setFilter('none');
        }
        break;
      }
      case 'setProps': {
        const props = payload && typeof payload === 'object' && payload.props && typeof payload.props === 'object' && !('value' in payload.props)
          ? payload.props
          : payload;
        applyPropsObject(props);
        break;
      }
      case 'pointer': {
        if (!payload || typeof payload !== 'object') break;
        if (payload.kind === 'leave') {
          window.__wp.pointerLeave();
        } else if (payload.kind === 'wheel') {
          window.__wp.pushWheel(payload.dx, payload.dy, payload.mode, payload.mods);
        } else {
          window.__wp.pushPointer(payload.u, payload.v, payload.buttons, payload.mods);
        }
        break;
      }
      case 'setOcclusion':
        window.__wp.setOcclusion(payload);
        break;
      case 'getStats':
        postParentEvent('frame', getStatsSnapshot());
        break;
      default:
        break;
    }
  } catch {
    /* keep renderer resilient */
  }
});

let lastPostedStatsSig = '';
let lastPostedStatsAt = 0;
frameReportTimer = setInterval(() => {
  if (fallbackFrame || inst.paused) return;
  const snap = getStatsSnapshot();
  if (!firstFrameSent && (snap.running || snap.fps > 0 || snap.webLoaded)) {
    firstFrameSent = true;
    lastPostedStatsAt = Date.now();
    lastPostedStatsSig = `${snap.running ? 1 : 0}:${snap.paused ? 1 : 0}:${snap.fps}`;
    postParentEvent('frame', snap);
    return;
  }
  if (!firstFrameSent) return;
  const now = Date.now();
  const sig = `${snap.running ? 1 : 0}:${snap.paused ? 1 : 0}:${snap.fps}`;
  if ((snap.running || snap.fps > 0) && (now - lastPostedStatsAt >= 4000 || (sig !== lastPostedStatsSig && now - lastPostedStatsAt >= 2000))) {
    lastPostedStatsAt = now;
    lastPostedStatsSig = sig;
    postParentEvent('frame', snap);
  }
}, 1000);
frameReportTimer?.unref?.();

document.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('pagehide', () => {
  if (frameReportTimer) {
    clearInterval(frameReportTimer);
    frameReportTimer = null;
  }
  loadGeneration++;
  loadSettled = false;
  disarmLoadWatchdog();
  clearFallback();
  try {
    inst.destroy();
  } catch {
    /* ignore */
  }
});

loadCurrent();
