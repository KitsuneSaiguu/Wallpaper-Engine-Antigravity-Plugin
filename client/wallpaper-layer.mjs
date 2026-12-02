import { applyAgWeNoTrAttrs } from './core-css.mjs';

const WALLPAPER_ROOT_ID = 'ag-we-wallpaper-root';

function createWallpaperLayer(opts = {}) {
  const win = opts.win || (typeof window !== 'undefined' ? window : globalThis);
  const doc = opts.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
  const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : null;

  let baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  let settings = opts.settings || {};
  let wallpapers = Array.isArray(opts.wallpapers) ? opts.wallpapers : [];
  let destroyed = false;
  let winBlurred = false;
  let liveStatus = 'idle'; // 'idle' | 'loading' | 'ready' | 'fallback' | 'error'
  let liveStats = null;
  let lastPointerSentAt = 0;
  let lastPointerSig = '';
  let pointerRaf = 0;
  let pendingPointer = null;
  let vpWidth = (win && Number(win.innerWidth)) || 1;
  let vpHeight = (win && Number(win.innerHeight)) || 1;
  const lastWpVars = new Map();
  let lastLiveSent = null;

  let rootEl = null;
  let dimEl = null;
  let activeKey = '';
  let mediaNodes = []; // active elements inside rootEl (poster, iframe, video, img, slides)
  let retiringBatches = []; // outgoing media batches held during crossfade until incoming is revealed
  let crossfadeTimer = 0;
  let activeIframe = null;
  let activeVideo = null;
  let activePoster = null;
  let slideTimer = 0;
  let slideFetchAbort = false;
  let bodyObserver = null;
  let listenersBound = false;

  // Smart power saver state (Feature 7)
  let onBattery = false;
  let batteryRef = null;
  let batteryBound = false;
  let idlePaused = false;
  let lastActivityAt = Date.now();
  let idleCheckTimer = 0;

  const FILTER_CSS_MAP = {
    none: '',
    blur: 'blur(6px)',
    grayscale: 'grayscale(1)',
    sepia: 'sepia(0.85)',
    vivid: 'saturate(1.45) contrast(1.08)',
    warm: 'sepia(0.28) saturate(1.22) brightness(1.03)',
    cool: 'saturate(0.9) hue-rotate(-14deg) brightness(1.02)',
    invert: 'invert(0.92)',
    brighten: 'brightness(1.22)',
    darken: 'brightness(0.74)',
    contrast: 'contrast(1.32)',
  };

  function clampNum(v, lo, hi, fb) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fb;
    return Math.min(hi, Math.max(lo, n));
  }

  function resolveUrl(relOrAbs) {
    const s = String(relOrAbs || '').trim();
    if (!s) return '';
    if (/^(https?:|data:|blob:)/i.test(s)) return s;
    if (!baseUrl) return s;
    return s.startsWith('/') ? baseUrl + s : baseUrl + '/' + s;
  }

  function isBrowserHoleActive() {
    const body = doc && doc.body;
    if (!body || typeof body.getAttribute !== 'function') return false;
    return (
      body.getAttribute('data-has-browser-hole') === 'true' ||
      body.getAttribute('data-has-drawer-browser-hole') === 'true'
    );
  }

  function syncHoleAttr() {
    if (!doc || !doc.documentElement) return false;
    const hole = isBrowserHoleActive();
    if (hole) doc.documentElement.setAttribute('data-we-wallpaper-hole', '1');
    else doc.documentElement.removeAttribute('data-we-wallpaper-hole');
    if (rootEl) {
      rootEl.hidden = hole;
      if (rootEl.style) rootEl.style.display = hole ? 'none' : '';
    }
    return hole;
  }

  function isBatteryPaused() {
    return Boolean(settings.batterySaverEnabled !== false && onBattery && settings.batterySaverMode === 'pause');
  }

  function isBatteryThrottled() {
    return Boolean(settings.batterySaverEnabled !== false && onBattery && settings.batterySaverMode !== 'pause');
  }

  function getEffectiveSceneFps() {
    const baseFps = Number(settings.sceneFps) || 30;
    return isBatteryThrottled() ? Math.min(15, baseFps) : baseFps;
  }

  function getPowerMode() {
    if (isBatteryPaused()) return 'battery-paused';
    if (idlePaused) return 'idle-paused';
    if (isBatteryThrottled()) return 'battery-throttle';
    return 'normal';
  }

  function isEffectivelyPaused() {
    if (settings.paused) return true;
    if (isBrowserHoleActive()) return true;
    if (isBatteryPaused()) return true;
    if (idlePaused) return true;
    if (doc && doc.hidden && settings.pauseOnHidden !== false) return true;
    if (winBlurred && settings.pauseOnBlur !== false) return true;
    return false;
  }

  function applyVisualVars() {
    const html = doc && doc.documentElement;
    if (!html || !html.style) return;
    const fitRaw = String(settings.wallpaperFit || 'cover');
    const fitCss = fitRaw === 'center' ? 'none' : (fitRaw === 'contain' || fitRaw === 'fill' ? fitRaw : 'cover');
    const opacity = clampNum(settings.wallpaperOpacity, 0, 100, 88) / 100;
    const blurPx = clampNum(settings.wallpaperBlur, 0, 30, 0);
    const dimPct = clampNum(settings.wallpaperDim, -85, 85, 0);
    const dimMode = settings.wallpaperDimMode === 'overlay' ? 'overlay' : 'optical';
    const presetFilter = FILTER_CSS_MAP[String(settings.wallpaperFilter || 'none')] || '';

    const parts = [];
    let effectiveBlur = blurPx;
    if (settings.wallpaperFilter === 'blur') effectiveBlur = Math.max(blurPx, 6);
    if (effectiveBlur > 0) parts.push('blur(' + effectiveBlur + 'px)');
    if (presetFilter && settings.wallpaperFilter !== 'blur') parts.push(presetFilter);

    let dimBg = 'transparent';
    if (dimPct < 0) {
      const d = Math.abs(dimPct) / 100;
      if (dimMode === 'optical') {
        const brightness = Math.max(0.18, 1 - d * 0.72).toFixed(3);
        const contrast = (1 + d * 0.12).toFixed(3);
        const saturate = (1 + d * 0.16).toFixed(3);
        parts.push('brightness(' + brightness + ') contrast(' + contrast + ') saturate(' + saturate + ')');
        dimBg = 'rgba(4, 6, 10, ' + (d * 0.28).toFixed(4) + ')';
      } else {
        dimBg = 'rgba(8, 10, 14, ' + d.toFixed(4) + ')';
      }
    } else if (dimPct > 0) {
      const d = dimPct / 100;
      dimBg = 'rgba(246, 248, 252, ' + d.toFixed(4) + ')';
    }

    const blurPad = effectiveBlur > 0 ? Math.min(60, Math.ceil(effectiveBlur * 2)) : 0;

    const nextVars = [
      ['--we-wp-fit', fitCss],
      ['--we-wp-opacity', String(opacity)],
      ['--we-wp-filter', parts.length ? parts.join(' ') : 'none'],
      ['--we-wp-blur-pad', blurPad + 'px'],
      ['--we-wp-dim', String(dimPct / 100)],
      ['--we-wp-dim-bg', dimBg],
    ];
    for (let i = 0; i < nextVars.length; i++) {
      const k = nextVars[i][0];
      const v = nextVars[i][1];
      if (lastWpVars.get(k) !== v) {
        lastWpVars.set(k, v);
        html.style.setProperty(k, v);
      }
    }
  }

  function clearVisualVars() {
    lastWpVars.clear();
    const html = doc && doc.documentElement;
    if (!html || !html.style) return;
    for (const k of ['--we-wp-fit', '--we-wp-opacity', '--we-wp-filter', '--we-wp-blur-pad', '--we-wp-dim', '--we-wp-dim-bg']) {
      html.style.removeProperty(k);
    }
  }

  function ensureRoot() {
    if (destroyed || !doc || !doc.body) return null;
    if (rootEl && rootEl.parentElement === doc.body) return rootEl;
    const old = doc.getElementById ? doc.getElementById(WALLPAPER_ROOT_ID) : null;
    if (old) {
      try { old.remove(); } catch {}
    }
    const root = doc.createElement('div');
    root.id = WALLPAPER_ROOT_ID;
    applyAgWeNoTrAttrs(root);
    root.setAttribute('aria-hidden', 'true');

    const dim = doc.createElement('div');
    dim.className = 'ag-we-wp-dim';
    applyAgWeNoTrAttrs(dim);
    root.appendChild(dim);

    if (doc.body.firstChild && typeof doc.body.insertBefore === 'function') {
      doc.body.insertBefore(root, doc.body.firstChild);
    } else {
      doc.body.appendChild(root);
    }
    rootEl = root;
    dimEl = dim;
    return rootEl;
  }

  function stopSlideshow() {
    slideFetchAbort = true;
    if (slideTimer) {
      try { clearInterval(slideTimer); } catch {}
      slideTimer = 0;
    }
  }

  function releaseVideo(v) {
    if (!v) return;
    try { if (typeof v.pause === 'function') v.pause(); } catch {}
    try { if (typeof v.removeAttribute === 'function') v.removeAttribute('src'); } catch {}
    try { v.src = ''; } catch {}
    try { if (typeof v.load === 'function') v.load(); } catch {}
  }

  function releaseIframe(f) {
    if (!f) return;
    try { f.src = 'about:blank'; } catch {}
  }

  function disposeNodeList(nodes) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node) continue;
      if (node.tagName === 'VIDEO') releaseVideo(node);
      else if (node.tagName === 'IFRAME') releaseIframe(node);
      try { node.remove?.(); } catch {}
    }
  }

  function flushRetiringBatches() {
    if (crossfadeTimer) {
      try { clearTimeout(crossfadeTimer); } catch {}
      crossfadeTimer = 0;
    }
    if (!retiringBatches.length) return;
    const batches = retiringBatches;
    retiringBatches = [];
    for (const batch of batches) {
      if (batch.safetyTimer) {
        try { clearTimeout(batch.safetyTimer); } catch {}
      }
      disposeNodeList(batch.nodes);
    }
  }

  function retireCurrentMediaForCrossfade() {
    stopSlideshow();
    slideFetchAbort = true;
    if (pointerRaf) {
      try { win.cancelAnimationFrame?.(pointerRaf); } catch {}
      pointerRaf = 0;
    }
    pendingPointer = null;

    // Keep at most 1 retiring batch in flight to prevent memory buildup on rapid switches
    if (retiringBatches.length > 0) flushRetiringBatches();

    const outgoing = mediaNodes.slice();
    mediaNodes = [];
    activeVideo = null;
    activeIframe = null;
    activePoster = null;
    lastLiveSent = null;
    lastPointerSig = '';
    liveStatus = 'idle';
    liveStats = null;

    if (!outgoing.length) return false;
    for (const node of outgoing) {
      if (node && node.classList) {
        node.classList.remove('ag-we-wp-incoming', 'is-revealed');
        node.classList.add('ag-we-wp-outgoing');
      }
    }
    const batch = {
      nodes: outgoing,
      safetyTimer: setTimeout(() => {
        const idx = retiringBatches.indexOf(batch);
        if (idx >= 0) retiringBatches.splice(idx, 1);
        disposeNodeList(batch.nodes);
      }, 1800),
    };
    retiringBatches.push(batch);
    return true;
  }

  function unmountMedia() {
    stopSlideshow();
    slideFetchAbort = true;
    flushRetiringBatches();
    if (pointerRaf) {
      try { win.cancelAnimationFrame?.(pointerRaf); } catch {}
      pointerRaf = 0;
    }
    pendingPointer = null;

    if (activeVideo) {
      releaseVideo(activeVideo);
      activeVideo = null;
    }
    if (activeIframe) {
      releaseIframe(activeIframe);
      activeIframe = null;
    }
    activePoster = null;

    disposeNodeList(mediaNodes);
    mediaNodes = [];
    activeKey = '';
    lastLiveSent = null;
    lastPointerSig = '';
    liveStatus = 'idle';
    liveStats = null;
    if (rootEl && rootEl.style) rootEl.style.backgroundColor = '';
  }

  function sendLiveCmd(action, payload) {
    if (!activeIframe || !activeIframe.contentWindow) return;
    try {
      activeIframe.contentWindow.postMessage({ type: 'we:cmd', action, payload }, '*');
    } catch {}
  }

  function getActiveItem() {
    if (!settings.enabled || !settings.activeId) return null;
    return wallpapers.find((w) => w && w.id === settings.activeId) || null;
  }

  function getMergedUserProps(item) {
    const out = {};
    if (item && Array.isArray(item.userPropDefs)) {
      for (const d of item.userPropDefs) {
        if (!d || !d.name) continue;
        const ptype = d.ptype || d.type;
        if (ptype === 'text' || ptype === 'group') continue;
        if (d.default !== undefined && d.default !== null) out[d.name] = d.default;
        else if (d.value !== undefined && d.value !== null) out[d.name] = d.value;
      }
    }
    const overrides = settings.userProps && item && settings.userProps[item.id];
    if (overrides && typeof overrides === 'object') {
      Object.assign(out, overrides);
    }
    return out;
  }

  function syncLiveControls(item, force = false) {
    if (!activeIframe) return;
    const paused = isEffectivelyPaused();
    const fitRaw = String(settings.wallpaperFit || 'cover');
    const fps = getEffectiveSceneFps();
    const muted = Boolean(settings.muted);
    const volume = muted ? 0 : clampNum(settings.volume, 0, 100, 30) / 100;
    const filterObj = {
      filter: settings.wallpaperFilter || 'none',
      blur: clampNum(settings.wallpaperBlur, 0, 30, 0),
      opacity: clampNum(settings.wallpaperOpacity, 0, 100, 88),
      dim: clampNum(settings.wallpaperDim, 0, 85, 25),
    };
    const filterSig = `${filterObj.filter}|${filterObj.blur}|${filterObj.opacity}|${filterObj.dim}`;
    const propsMap = getMergedUserProps(item);
    const propsSig = Object.keys(propsMap).length ? JSON.stringify(propsMap) : '{}';
    const prev = !force && lastLiveSent && lastLiveSent.iframe === activeIframe ? lastLiveSent : null;

    if (!prev || prev.paused !== paused) sendLiveCmd('setPaused', { paused });
    if (!prev || prev.fit !== fitRaw) sendLiveCmd('setFit', { fit: fitRaw });
    if (!prev || prev.fps !== fps) sendLiveCmd('setFps', { fps });
    if (!prev || prev.muted !== muted || prev.volume !== volume) sendLiveCmd('setVolume', { muted, volume });
    if (!prev || prev.filterSig !== filterSig) sendLiveCmd('setFilter', filterObj);
    if (!prev || prev.propsSig !== propsSig) sendLiveCmd('setProps', { props: propsMap });

    lastLiveSent = { iframe: activeIframe, paused, fit: fitRaw, fps, muted, volume, filterSig, propsSig };
  }

  function syncVideoControls() {
    if (!activeVideo) return;
    const muted = Boolean(settings.muted);
    const vol = clampNum(settings.volume, 0, 100, 30) / 100;
    try {
      activeVideo.muted = muted;
      activeVideo.volume = muted ? 0 : vol;
    } catch {}

    if (isEffectivelyPaused()) {
      try { if (typeof activeVideo.pause === 'function') activeVideo.pause(); } catch {}
    } else {
      try {
        if (typeof activeVideo.play === 'function') {
          const p = activeVideo.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              // Autoplay blocked when unmuted: fallback to muted playback
              if (!activeVideo.muted) {
                try {
                  activeVideo.muted = true;
                  activeVideo.play()?.catch?.(() => {});
                } catch {}
              }
            });
          }
        }
      } catch {}
    }
  }

  function buildLiveUrl(item) {
    const type = item.type === 'web' ? 'web' : 'scene';
    const src = type === 'web'
      ? (item.webLiveSrc || item.webEntryUrl || item.entryUrl || item.fileRel || 'index.html')
      : (item.sceneLiveSrc || item.entry || item.fileRel || 'scene.pkg');
    const mediaBase = item.sceneFilesBase
      ? resolveUrl(item.sceneFilesBase)
      : (baseUrl + '/scene-files/' + encodeURIComponent(item.id));
    const fitRaw = String(settings.wallpaperFit || 'cover');
    const fps = getEffectiveSceneFps();
    const muted = Boolean(settings.muted);
    const vol = muted ? 0 : clampNum(settings.volume, 0, 100, 30) / 100;
    const paused = isEffectivelyPaused();
    const qs = [
      'type=' + encodeURIComponent(type),
      'id=' + encodeURIComponent(item.id),
      'src=' + encodeURIComponent(src),
      'mediaBase=' + encodeURIComponent(mediaBase),
      'fit=' + encodeURIComponent(fitRaw),
      'sceneFps=' + encodeURIComponent(String(fps)),
      'muted=' + (muted ? '1' : '0'),
      'volume=' + encodeURIComponent(String(vol)),
      'paused=' + (paused ? '1' : '0'),
    ].join('&');
    return baseUrl + '/scene-live/index.html?' + qs;
  }

  function insertIntoRoot(node) {
    if (!rootEl) return;
    if (dimEl && dimEl.parentElement === rootEl && typeof rootEl.insertBefore === 'function') {
      rootEl.insertBefore(node, dimEl);
    } else {
      rootEl.appendChild(node);
    }
    mediaNodes.push(node);
  }

  function mountSlideshow(item, slideUrls) {
    const urls = slideUrls.map(resolveUrl).filter(Boolean);
    if (urls.length === 0) return;

    const imgA = doc.createElement('img');
    imgA.className = 'ag-we-wp-media ag-we-wp-slide is-active';
    applyAgWeNoTrAttrs(imgA);
    imgA.alt = '';
    imgA.draggable = false;
    imgA.src = urls[0];
    insertIntoRoot(imgA);

    if (urls.length < 2) return;

    const imgB = doc.createElement('img');
    imgB.className = 'ag-we-wp-media ag-we-wp-slide';
    applyAgWeNoTrAttrs(imgB);
    imgB.alt = '';
    imgB.draggable = false;
    imgB.src = urls[1];
    insertIntoRoot(imgB);

    const layers = [imgA, imgB];
    let topIdx = 0;
    let slideIdx = 0;
    const intervalMs = clampNum(item.slideIntervalMs, 3000, 3600000, 15000);

    slideTimer = setInterval(() => {
      if (destroyed || isEffectivelyPaused()) return;
      slideIdx = (slideIdx + 1) % urls.length;
      const incoming = layers[1 - topIdx];
      const outgoing = layers[topIdx];
      incoming.src = urls[slideIdx];
      incoming.classList.add('is-active');
      outgoing.classList.remove('is-active');
      topIdx = 1 - topIdx;
    }, intervalMs);
  }

  function mountWallpaper(item, { crossfade = false } = {}) {
    const root = ensureRoot();
    if (!root) return;

    if (item.schemeColor && root.style) {
      root.style.backgroundColor = item.schemeColor;
    }

    const incomingNodes = [];
    let revealed = false;
    let fallbackRevealTimer = 0;
    const markIncoming = (node) => {
      if (crossfade && node && node.classList) {
        node.classList.add('ag-we-wp-incoming');
        incomingNodes.push(node);
      }
    };
    const revealIncoming = () => {
      if (!crossfade || revealed || destroyed) return;
      revealed = true;
      if (fallbackRevealTimer) {
        try { clearTimeout(fallbackRevealTimer); } catch {}
        fallbackRevealTimer = 0;
      }
      const doReveal = () => {
        if (destroyed) return;
        for (const n of incomingNodes) {
          if (n && n.classList) n.classList.add('is-revealed');
        }
        if (crossfadeTimer) {
          try { clearTimeout(crossfadeTimer); } catch {}
        }
        crossfadeTimer = setTimeout(() => {
          crossfadeTimer = 0;
          flushRetiringBatches();
          for (const n of incomingNodes) {
            if (n && n.classList) n.classList.remove('ag-we-wp-incoming', 'is-revealed');
          }
        }, 310);
      };
      if (typeof win.requestAnimationFrame === 'function') {
        win.requestAnimationFrame(() => doReveal());
      } else {
        doReveal();
      }
    };
    if (crossfade) {
      fallbackRevealTimer = setTimeout(() => {
        fallbackRevealTimer = 0;
        revealIncoming();
      }, 650);
    }

    const useLive = (item.type === 'scene' || item.type === 'web') && settings.sceneLive !== false;

    if (useLive) {
      liveStatus = 'loading';
      const posterUrl = resolveUrl(item.previewUrl || item.preview || '');
      if (posterUrl) {
        const poster = doc.createElement('img');
        poster.className = 'ag-we-wp-media ag-we-wp-poster';
        applyAgWeNoTrAttrs(poster);
        poster.alt = '';
        poster.draggable = false;
        markIncoming(poster);
        poster.addEventListener?.('load', revealIncoming, { once: true });
        poster.addEventListener?.('error', revealIncoming, { once: true });
        poster.src = posterUrl;
        insertIntoRoot(poster);
        activePoster = poster;
      }

      const iframe = doc.createElement('iframe');
      iframe.className = 'ag-we-wp-media ag-we-live-frame';
      applyAgWeNoTrAttrs(iframe);
      iframe.setAttribute('frameborder', '0');
      iframe.setAttribute('scrolling', 'no');
      iframe.setAttribute('allow', 'autoplay');
      iframe.setAttribute('tabindex', '-1');
      iframe.setAttribute('aria-hidden', 'true');
      markIncoming(iframe);
      iframe.addEventListener('load', () => {
        if (destroyed || iframe !== activeIframe) return;
        syncLiveControls(item, true);
        if (!posterUrl) revealIncoming();
      });
      iframe.src = buildLiveUrl(item);
      insertIntoRoot(iframe);
      activeIframe = iframe;
      syncLiveControls(item);
      return;
    }

    if (item.type === 'video' || (item.type === 'scene' && (item.sceneVideo || item.videoUrl))) {
      const videoUrl = resolveUrl(
        item.type === 'video'
          ? (item.mediaUrl || item.media || ('/media/' + encodeURIComponent(item.id)))
          : (item.sceneVideo || item.videoUrl)
      );
      const video = doc.createElement('video');
      video.className = 'ag-we-wp-media';
      applyAgWeNoTrAttrs(video);
      video.loop = true;
      video.autoplay = true;
      video.playsInline = true;
      video.muted = Boolean(settings.muted);
      video.volume = Boolean(settings.muted) ? 0 : clampNum(settings.volume, 0, 100, 30) / 100;
      video.setAttribute('loop', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('preload', 'auto');
      video.setAttribute('tabindex', '-1');
      video.setAttribute('aria-hidden', 'true');
      markIncoming(video);
      video.addEventListener?.('loadeddata', revealIncoming, { once: true });
      video.addEventListener?.('canplay', revealIncoming, { once: true });
      video.addEventListener?.('error', revealIncoming, { once: true });
      video.src = videoUrl;
      insertIntoRoot(video);
      activeVideo = video;
      syncVideoControls();
      return;
    }

    // Image / Preset slideshow / Non-live fallback preview
    if (item.type === 'image' && Array.isArray(item.slideUrls) && item.slideUrls.length >= 2) {
      mountSlideshow(item, item.slideUrls);
      revealIncoming();
      return;
    }
    if (item.type === 'image' && Array.isArray(item.slides) && item.slides.length >= 2) {
      const slideUrls = item.slides.map((s) =>
        /^https?:|^data:|^blob:|^\//i.test(String(s))
          ? String(s)
          : '/media/' + encodeURIComponent(item.id) + '?slide=' + encodeURIComponent(String(s))
      );
      mountSlideshow(item, slideUrls);
      revealIncoming();
      return;
    }

    const imgUrl = resolveUrl(
      item.mediaUrl || item.media || item.previewUrl || item.preview || ('/media/' + encodeURIComponent(item.id))
    );
    const img = doc.createElement('img');
    img.className = 'ag-we-wp-media';
    applyAgWeNoTrAttrs(img);
    img.alt = '';
    img.draggable = false;
    markIncoming(img);
    img.addEventListener?.('load', revealIncoming, { once: true });
    img.addEventListener?.('error', revealIncoming, { once: true });
    img.src = imgUrl;
    insertIntoRoot(img);

    // Optional lazy slides fetch if server uses slidesUrl
    if (item.type === 'image' && item.slidesUrl && typeof win.fetch === 'function') {
      slideFetchAbort = false;
      const targetId = item.id;
      win.fetch(resolveUrl(item.slidesUrl))
        .then((r) => (r && r.ok ? r.json() : null))
        .then((data) => {
          if (destroyed || slideFetchAbort) return;
          const cur = getActiveItem();
          if (!cur || cur.id !== targetId) return;
          const arr = Array.isArray(data?.images) ? data.images.map((x) => (typeof x === 'string' ? x : x?.url)).filter(Boolean) : [];
          if (arr.length >= 2) {
            unmountMedia();
            activeKey = computeKey(cur);
            mountSlideshow(cur, arr);
          }
        })
        .catch(() => {});
    }
  }

  function computeKey(item) {
    if (!item) return '';
    const live = (item.type === 'scene' || item.type === 'web') && settings.sceneLive !== false;
    const slideKey = Array.isArray(item.slides) ? item.slides.join('|') : '';
    const mediaSrc = item.mediaUrl || item.media || item.sceneLiveSrc || item.webLiveSrc || '';
    return [item.id, item.type, live ? 'live' : 'static', mediaSrc, slideKey, baseUrl].join('\0');
  }

  function render() {
    if (destroyed || !doc) return;
    const html = doc.documentElement;
    const item = getActiveItem();
    if (!item) {
      unmountMedia();
      if (html) html.setAttribute('data-we-wallpaper', 'off');
      clearVisualVars();
      syncHoleAttr();
      if (onStateChange) onStateChange(getDebugState());
      return;
    }

    ensureRoot();
    if (html) html.setAttribute('data-we-wallpaper', 'on');
    applyVisualVars();
    syncHoleAttr();

    const wantKey = computeKey(item);
    if (wantKey !== activeKey) {
      const hadActive = Boolean(activeKey && mediaNodes.length > 0);
      if (hadActive) retireCurrentMediaForCrossfade();
      else unmountMedia();
      activeKey = wantKey;
      mountWallpaper(item, { crossfade: hadActive });
    } else {
      syncLiveControls(item);
      syncVideoControls();
    }

    if (onStateChange) onStateChange(getDebugState());
  }

  function flushPointer() {
    pointerRaf = 0;
    const p = pendingPointer;
    pendingPointer = null;
    if (!p || !activeIframe || destroyed || isEffectivelyPaused()) return;
    const sig = `${Math.round(p.u * 400)},${Math.round(p.v * 400)},${p.buttons}`;
    if (sig === lastPointerSig) return;
    lastPointerSig = sig;
    lastPointerSentAt = Date.now();
    sendLiveCmd('pointer', p);
  }

  function queuePointer(e, buttons) {
    if (!activeIframe || destroyed || isEffectivelyPaused()) return;
    const w = vpWidth > 1 ? vpWidth : ((win && win.innerWidth) || 1);
    const h = vpHeight > 1 ? vpHeight : ((win && win.innerHeight) || 1);
    pendingPointer = {
      u: clampNum(e.clientX / w, 0, 1, 0.5),
      v: clampNum(e.clientY / h, 0, 1, 0.5),
      buttons: buttons & 1,
    };
    const now = Date.now();
    if (typeof win.requestAnimationFrame === 'function') {
      if (!pointerRaf && now - lastPointerSentAt >= 32) {
        pointerRaf = win.requestAnimationFrame(flushPointer);
      }
    } else if (now - lastPointerSentAt >= 33) {
      flushPointer();
    }
  }

  function syncPlaybackStateNow() {
    if (destroyed) return;
    const item = getActiveItem();
    if (item) {
      syncLiveControls(item);
      syncVideoControls();
    }
    if (onStateChange) onStateChange(getDebugState());
  }

  function noteUserActivity() {
    const now = Date.now();
    if (now - lastActivityAt < 800 && !idlePaused) return;
    lastActivityAt = now;
    if (idlePaused) {
      idlePaused = false;
      syncPlaybackStateNow();
    }
  }

  function syncIdleTimer() {
    const mins = clampNum(settings.idlePauseMin, 0, 60, 0);
    if (mins <= 0) {
      if (idleCheckTimer) {
        try { clearInterval(idleCheckTimer); } catch {}
        idleCheckTimer = 0;
      }
      if (idlePaused) {
        idlePaused = false;
        syncPlaybackStateNow();
      }
      return;
    }
    if (!idleCheckTimer) {
      idleCheckTimer = setInterval(() => {
        if (destroyed) return;
        const limitMs = clampNum(settings.idlePauseMin, 0, 60, 0) * 60000;
        if (limitMs <= 0) return;
        const shouldPause = Date.now() - lastActivityAt >= limitMs;
        if (shouldPause !== idlePaused) {
          idlePaused = shouldPause;
          syncPlaybackStateNow();
        }
      }, 10000);
    }
  }

  const onBatteryChange = () => {
    if (destroyed || !batteryRef) return;
    const nextOnBat = batteryRef.charging === false;
    if (nextOnBat !== onBattery) {
      onBattery = nextOnBat;
      syncPlaybackStateNow();
    }
  };

  function bindBatteryMonitor() {
    if (batteryBound || destroyed) return;
    const nav = (win && win.navigator) || (typeof navigator !== 'undefined' ? navigator : null);
    if (!nav || typeof nav.getBattery !== 'function') return;
    batteryBound = true;
    try {
      Promise.resolve(nav.getBattery()).then((bat) => {
        if (destroyed || !bat) return;
        batteryRef = bat;
        onBattery = bat.charging === false;
        try {
          bat.addEventListener?.('chargingchange', onBatteryChange);
          bat.addEventListener?.('levelchange', onBatteryChange);
        } catch {}
        syncPlaybackStateNow();
      }).catch(() => {});
    } catch {}
  }

  const onMouseMove = (e) => {
    noteUserActivity();
    queuePointer(e, e.buttons || 0);
  };
  const onMouseDown = (e) => {
    noteUserActivity();
    queuePointer(e, 1);
  };
  const onMouseUp = (e) => queuePointer(e, 0);
  const onActivityEvent = () => noteUserActivity();
  const onResize = () => {
    vpWidth = (win && Number(win.innerWidth)) || 1;
    vpHeight = (win && Number(win.innerHeight)) || 1;
  };

  const onVisibilityChange = () => {
    if (destroyed) return;
    const item = getActiveItem();
    if (item) {
      syncLiveControls(item);
      syncVideoControls();
    }
  };

  const onBlur = () => {
    if (destroyed) return;
    winBlurred = true;
    const item = getActiveItem();
    if (item) {
      syncLiveControls(item);
      syncVideoControls();
    }
  };

  const onFocus = () => {
    if (destroyed) return;
    winBlurred = false;
    const item = getActiveItem();
    if (item) {
      syncLiveControls(item);
      syncVideoControls();
    }
  };

  const onMessage = (ev) => {
    if (destroyed || !ev || !ev.data || ev.data.type !== 'we:event') return;
    if (activeIframe && ev.source && activeIframe.contentWindow && ev.source !== activeIframe.contentWindow) return;
    const kind = ev.data.event;
    if (ev.data.stats) liveStats = ev.data.stats;
    if (kind === 'ready' || kind === 'frame') {
      if (liveStatus !== 'ready') {
        liveStatus = 'ready';
        if (activePoster && activePoster.classList) activePoster.classList.add('is-hidden');
        const item = getActiveItem();
        if (item) syncLiveControls(item);
        if (onStateChange) onStateChange(getDebugState());
      }
    } else if (kind === 'fallback' || kind === 'error') {
      liveStatus = kind;
      if (activePoster && activePoster.classList) activePoster.classList.remove('is-hidden');
      if (onStateChange) onStateChange(getDebugState());
    }
  };

  function bindListeners() {
    if (listenersBound || destroyed) return;
    listenersBound = true;
    try { doc?.addEventListener?.('visibilitychange', onVisibilityChange); } catch {}
    try {
      win.addEventListener?.('blur', onBlur);
      win.addEventListener?.('focus', onFocus);
      win.addEventListener?.('message', onMessage);
      win.addEventListener?.('mousemove', onMouseMove, { capture: true, passive: true });
      win.addEventListener?.('mousedown', onMouseDown, { capture: true, passive: true });
      win.addEventListener?.('mouseup', onMouseUp, { capture: true, passive: true });
      win.addEventListener?.('keydown', onActivityEvent, { capture: true, passive: true });
      win.addEventListener?.('wheel', onActivityEvent, { capture: true, passive: true });
      win.addEventListener?.('resize', onResize, { passive: true });
    } catch {}
    bindBatteryMonitor();
    syncIdleTimer();

    const MO = win.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
    if (MO && doc && doc.body) {
      try {
        bodyObserver = new MO(() => {
          if (destroyed) return;
          syncHoleAttr();
          const item = getActiveItem();
          if (item) {
            syncLiveControls(item);
            syncVideoControls();
          }
        });
        bodyObserver.observe(doc.body, {
          attributes: true,
          attributeFilter: ['data-has-browser-hole', 'data-has-drawer-browser-hole'],
        });
      } catch {
        bodyObserver = null;
      }
    }
  }

  function update(nextSettings, nextWallpapers, nextBaseUrl) {
    if (destroyed) return;
    if (nextSettings) settings = nextSettings;
    if (Array.isArray(nextWallpapers)) wallpapers = nextWallpapers;
    if (typeof nextBaseUrl === 'string' && nextBaseUrl) baseUrl = nextBaseUrl.replace(/\/+$/, '');
    bindListeners();
    syncIdleTimer();
    render();
  }

  function getDebugState() {
    return {
      destroyed,
      enabled: Boolean(settings.enabled),
      activeId: settings.activeId || '',
      liveStatus,
      liveStats,
      paused: isEffectivelyPaused(),
      onBattery,
      idlePaused,
      powerMode: getPowerMode(),
      effectiveSceneFps: getEffectiveSceneFps(),
      browserHole: isBrowserHoleActive(),
      hasIframe: Boolean(activeIframe),
      hasVideo: Boolean(activeVideo),
      hasPoster: Boolean(activePoster),
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unmountMedia();
    if (idleCheckTimer) {
      try { clearInterval(idleCheckTimer); } catch {}
      idleCheckTimer = 0;
    }
    if (batteryRef) {
      try {
        batteryRef.removeEventListener?.('chargingchange', onBatteryChange);
        batteryRef.removeEventListener?.('levelchange', onBatteryChange);
      } catch {}
      batteryRef = null;
    }
    if (bodyObserver) {
      try { bodyObserver.disconnect(); } catch {}
      bodyObserver = null;
    }
    if (listenersBound) {
      listenersBound = false;
      try { doc?.removeEventListener?.('visibilitychange', onVisibilityChange); } catch {}
      try {
        win.removeEventListener?.('blur', onBlur);
        win.removeEventListener?.('focus', onFocus);
        win.removeEventListener?.('message', onMessage);
        win.removeEventListener?.('mousemove', onMouseMove, true);
        win.removeEventListener?.('mousedown', onMouseDown, true);
        win.removeEventListener?.('mouseup', onMouseUp, true);
        win.removeEventListener?.('keydown', onActivityEvent, true);
        win.removeEventListener?.('wheel', onActivityEvent, true);
        win.removeEventListener?.('resize', onResize);
      } catch {}
    }
    if (rootEl) {
      try { rootEl.remove(); } catch {}
      rootEl = null;
      dimEl = null;
    }
    if (doc && doc.documentElement) {
      doc.documentElement.removeAttribute('data-we-wallpaper');
      doc.documentElement.removeAttribute('data-we-wallpaper-hole');
    }
    clearVisualVars();
  }

  bindListeners();

  return {
    update,
    destroy,
    getDebugState,
    sendLiveCmd,
  };
}

export {
  WALLPAPER_ROOT_ID,
  createWallpaperLayer,
};
