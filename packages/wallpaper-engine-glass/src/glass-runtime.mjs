import { READABILITY_FLOOR, READABILITY_FLOOR_DARK, GLASS_STYLE_ID, buildGlassCss } from './glass-css.mjs';

const GLASS_SUBPACKAGE_VERSION = '1.0.0';

const GLASS_ATTRS = [
  'data-we-glass-active',
  'data-we-glass-settings',
  'data-we-glass-chat',
  'data-we-glass-left-sidebar',
  'data-we-glass-right-sidebar',
  'data-we-glass-bubble',
  'data-we-glass-plugin-card',
  'data-we-glass-plugin-scroll',
  'data-we-glass-window-mode',
  'data-we-glass-framed-surround',
  'data-we-glass-framed-text-shadow',
  'data-we-glass-page',
  'data-we-glass-window',
];

const GLASS_CSS_VARS = [
  '--we-glass-blur',
  '--we-glass-alpha',
  '--we-glass-border-alpha',
  '--we-glass-fidelity',
  '--we-glass-surface-tint-light',
  '--we-glass-surface-tint-dark',
  '--we-glass-surface-tint-rgb-light',
  '--we-glass-surface-tint-rgb-dark',
  '--we-glass-tint-light',
  '--we-glass-tint-dark',
  '--we-glass-tint-rgb-light',
  '--we-glass-tint-rgb-dark',
  '--we-glass-settings-blur',
  '--we-glass-settings-alpha',
  '--we-glass-settings-tint-light',
  '--we-glass-settings-tint-dark',
  '--we-glass-settings-tint-rgb-light',
  '--we-glass-settings-tint-rgb-dark',
  '--we-glass-chat-blur',
  '--we-glass-chat-alpha',
  '--we-glass-chat-fidelity',
  '--we-glass-chat-floor',
  '--we-glass-chat-tint-light',
  '--we-glass-chat-tint-dark',
  '--we-glass-chat-tint-rgb-light',
  '--we-glass-chat-tint-rgb-dark',
  '--we-glass-bubble-blur',
  '--we-glass-bubble-alpha',
  '--we-glass-bubble-backdrop',
  '--we-glass-bubble-bg-image',
  '--we-glass-bubble-tint-light',
  '--we-glass-bubble-tint-dark',
  '--we-glass-bubble-tint-rgb-light',
  '--we-glass-bubble-tint-rgb-dark',
  '--we-glass-plugin-card-blur',
  '--we-glass-plugin-card-alpha',
  '--we-glass-plugin-card-backdrop',
  '--we-glass-plugin-card-bg-image',
  '--we-glass-plugin-card-tint-light',
  '--we-glass-plugin-card-tint-dark',
  '--we-glass-plugin-card-tint-rgb-light',
  '--we-glass-plugin-card-tint-rgb-dark',
  '--we-glass-left-blur',
  '--we-glass-left-alpha',
  '--we-glass-left-radius',
  '--we-glass-left-tint-light',
  '--we-glass-left-tint-dark',
  '--we-glass-left-tint-rgb-light',
  '--we-glass-left-tint-rgb-dark',
  '--we-glass-right-blur',
  '--we-glass-right-alpha',
  '--we-glass-right-radius',
  '--we-glass-right-tint-light',
  '--we-glass-right-tint-dark',
  '--we-glass-right-tint-rgb-light',
  '--we-glass-right-tint-rgb-dark',
  '--we-glass-framed-blur',
  '--we-glass-framed-alpha',
  '--we-glass-framed-backdrop',
  '--we-glass-framed-bg-image',
  '--we-glass-framed-tint-light',
  '--we-glass-framed-tint-dark',
  '--we-glass-framed-tint-rgb-light',
  '--we-glass-framed-tint-rgb-dark',
  '--we-glass-framed-radius',
  '--we-glass-framed-gap',
  '--we-glass-framed-text-shadow',
  '--we-readability-floor-base',
  '--we-readability-floor',
  '--we-readability-base',
];

let ownedThemeAttr = false;
let themeObserver = null;
let lastAppliedSettings = null;
let isApplyingThemeSync = false;
let cachedGlassCss = '';
let appliedTransparentTitleBarOverlay = false;
let lastTitleBarSig = '';
let titleBarSyncTimer = null;
const lastCssVarMap = new Map();

const FRAMED_SURROUND_ID = 'ag-we-framed-glass-surround';
let framedBound = false;
let framedRaf = 0;
let framedResizeObserver = null;
let framedMutationObserver = null;
let framedObservedTarget = null;
let lastFramedClipVal = '';

function parseRadiusPx(raw, maxR) {
  const n = parseFloat(String(raw || '0'));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(maxR, n);
}

function buildFramedCutoutPath(W, H, x, y, w, h, tl, tr, br, bl) {
  const f = (n) => Number(n).toFixed(1);
  const maxR = Math.max(0, Math.min(w / 2, h / 2));
  const rTL = Math.max(0, Math.min(maxR, tl));
  const rTR = Math.max(0, Math.min(maxR, tr));
  const rBR = Math.max(0, Math.min(maxR, br));
  const rBL = Math.max(0, Math.min(maxR, bl));
  const x2 = x + w;
  const y2 = y + h;
  const inner = [
    `M ${f(x + rTL)} ${f(y)}`,
    `H ${f(x2 - rTR)}`,
    rTR > 0 ? `A ${f(rTR)} ${f(rTR)} 0 0 1 ${f(x2)} ${f(y + rTR)}` : '',
    `V ${f(y2 - rBR)}`,
    rBR > 0 ? `A ${f(rBR)} ${f(rBR)} 0 0 1 ${f(x2 - rBR)} ${f(y2)}` : '',
    `H ${f(x + rBL)}`,
    rBL > 0 ? `A ${f(rBL)} ${f(rBL)} 0 0 1 ${f(x)} ${f(y2 - rBL)}` : '',
    `V ${f(y + rTL)}`,
    rTL > 0 ? `A ${f(rTL)} ${f(rTL)} 0 0 1 ${f(x + rTL)} ${f(y)}` : '',
    'Z',
  ].filter(Boolean).join(' ');
  return `path(evenodd, "M 0 0 H ${f(W)} V ${f(H)} H 0 Z ${inner}")`;
}

function ensureFramedSurroundEl() {
  if (typeof document === 'undefined' || !document.body) return null;
  let el = typeof document.getElementById === 'function' ? document.getElementById(FRAMED_SURROUND_ID) : null;
  if (!el && typeof document.createElement === 'function') {
    el = document.createElement('div');
    el.id = FRAMED_SURROUND_ID;
    if (typeof el.setAttribute === 'function') {
      el.setAttribute('translate', 'no');
      el.setAttribute('data-ag-owned', '1');
      el.setAttribute('data-we-glass-owned', '1');
    }
    const wpRoot = typeof document.getElementById === 'function' ? document.getElementById('ag-we-wallpaper-root') : null;
    if (wpRoot && wpRoot.parentNode === document.body && typeof document.body.insertBefore === 'function') {
      document.body.insertBefore(el, wpRoot.nextSibling || null);
    } else if (typeof document.body.insertBefore === 'function' && document.body.firstChild) {
      document.body.insertBefore(el, document.body.firstChild);
    } else if (typeof document.body.appendChild === 'function') {
      document.body.appendChild(el);
    }
  }
  return el;
}

function updateFramedSurroundClip() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (document.documentElement.getAttribute('data-we-glass-window-mode') !== 'framed') return;
  const el = ensureFramedSurroundEl();
  if (!el) return;
  if (typeof document.querySelector !== 'function') return;

  let target = framedObservedTarget && framedObservedTarget.isConnected ? framedObservedTarget : null;
  if (!target) {
    try {
      target = document.querySelector('[data-main-content-body]');
    } catch {}
  }

  if (target && framedResizeObserver && framedObservedTarget !== target) {
    try {
      if (framedObservedTarget) framedResizeObserver.unobserve(framedObservedTarget);
      framedResizeObserver.observe(target);
      framedObservedTarget = target;
    } catch {}
  }

  if (!target || typeof target.getBoundingClientRect !== 'function') {
    lastFramedClipVal = '';
    try { el.removeAttribute('data-ready'); } catch {}
    return;
  }

  const r = target.getBoundingClientRect();
  const W = (typeof window !== 'undefined' && Number(window.innerWidth)) || (document.documentElement && Number(document.documentElement.clientWidth)) || 0;
  const H = (typeof window !== 'undefined' && Number(window.innerHeight)) || (document.documentElement && Number(document.documentElement.clientHeight)) || 0;
  if (!r || r.width < 16 || r.height < 16 || W <= 0 || H <= 0) {
    lastFramedClipVal = '';
    try { el.removeAttribute('data-ready'); } catch {}
    return;
  }

  let tl = 12;
  let tr = 12;
  let br = 12;
  let bl = 12;
  if (typeof getComputedStyle === 'function') {
    try {
      const cs = getComputedStyle(target);
      const maxR = Math.min(r.width / 2, r.height / 2);
      tl = parseRadiusPx(cs.borderTopLeftRadius, maxR);
      tr = parseRadiusPx(cs.borderTopRightRadius, maxR);
      br = parseRadiusPx(cs.borderBottomRightRadius, maxR);
      bl = parseRadiusPx(cs.borderBottomLeftRadius, maxR);
    } catch {}
  }

  const clipVal = buildFramedCutoutPath(W, H, r.left, r.top, r.width, r.height, tl, tr, br, bl);
  if (el.style && clipVal !== lastFramedClipVal) {
    lastFramedClipVal = clipVal;
    try {
      el.style.clipPath = clipVal;
      el.style.webkitClipPath = clipVal;
    } catch {}
  }
  setAttrIfChanged(el, 'data-ready', '1');
}

function scheduleFramedClipUpdate() {
  if (framedRaf) return;
  const raf = (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function')
    ? window.requestAnimationFrame.bind(window)
    : null;
  if (raf) {
    framedRaf = raf(() => {
      framedRaf = 0;
      if (isMounted()) updateFramedSurroundClip();
    });
  } else {
    updateFramedSurroundClip();
  }
}

function disposeFramedSurround() {
  if (framedRaf) {
    try {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(framedRaf);
      }
    } catch {}
    framedRaf = 0;
  }
  if (framedResizeObserver) {
    try { framedResizeObserver.disconnect(); } catch {}
    framedResizeObserver = null;
  }
  framedObservedTarget = null;
  lastFramedClipVal = '';
  if (framedMutationObserver) {
    try { framedMutationObserver.disconnect(); } catch {}
    framedMutationObserver = null;
  }
  if (framedBound) {
    try {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', scheduleFramedClipUpdate);
      }
      if (typeof window !== 'undefined' && window.__agWeGlassFramedCleanup === disposeFramedSurround) {
        delete window.__agWeGlassFramedCleanup;
      }
    } catch {}
    framedBound = false;
  }
  if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
    try {
      const el = document.getElementById(FRAMED_SURROUND_ID);
      if (el && typeof el.remove === 'function') el.remove();
      else if (el && el.parentNode && typeof el.parentNode.removeChild === 'function') el.parentNode.removeChild(el);
    } catch {}
  }
}

function syncFramedSurround(enabled) {
  if (!enabled) {
    disposeFramedSurround();
    return;
  }
  if (!framedBound) {
    if (typeof window !== 'undefined' && typeof window.__agWeGlassFramedCleanup === 'function') {
      try { window.__agWeGlassFramedCleanup(); } catch {}
    }
    try {
      if (typeof ResizeObserver === 'function') {
        framedResizeObserver = new ResizeObserver(() => scheduleFramedClipUpdate());
        if (typeof document !== 'undefined' && document.documentElement) {
          framedResizeObserver.observe(document.documentElement);
        }
        const shellEl = typeof document !== 'undefined' && typeof document.querySelector === 'function'
          ? document.querySelector('.agy-shell')
          : null;
        if (shellEl) framedResizeObserver.observe(shellEl);
      }
      if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
        const root = (typeof document.querySelector === 'function' && document.querySelector('.agy-shell')) || document.body;
        if (root) {
          framedMutationObserver = new MutationObserver((records) => {
            if (!framedObservedTarget || !framedObservedTarget.isConnected) {
              scheduleFramedClipUpdate();
              return;
            }
            if (Array.isArray(records) && records.length > 0) {
              let layoutRelevant = false;
              for (let i = 0; i < records.length; i++) {
                const t = records[i] && records[i].target;
                if (!t || t.nodeType !== 1) continue;
                // Ignore all mutations strictly inside the chat/content body or our own elements;
                // streaming tokens inside [data-main-content-body] never move its outer cutout rect.
                if (t === framedObservedTarget || (typeof framedObservedTarget.contains === 'function' && framedObservedTarget.contains(t))) {
                  continue;
                }
                if (typeof t.closest === 'function' && t.closest('#ag-we-studio-modal, #ag-we-settings-sec, #ag-we-quick-fab, #ag-we-fab-menu, #ag-we-wallpaper-root, #ag-we-framed-glass-surround')) {
                  continue;
                }
                layoutRelevant = true;
                break;
              }
              if (!layoutRelevant) return;
            }
            scheduleFramedClipUpdate();
          });
          framedMutationObserver.observe(root, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style', 'data-side-panel-docked', 'data-side-panel-maximized'],
          });
        }
      }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', scheduleFramedClipUpdate, { passive: true });
      }
      if (typeof window !== 'undefined') {
        window.__agWeGlassFramedCleanup = disposeFramedSurround;
      }
      framedBound = true;
    } catch {}
  }
  ensureFramedSurroundEl();
  updateFramedSurroundClip();
  scheduleFramedClipUpdate();
}

function cleanupLegacySubpageScrollArtifacts() {
  if (typeof window !== 'undefined' && typeof window.__agWeGlassScrollCleanup === 'function') {
    try { window.__agWeGlassScrollCleanup(); } catch {}
    try { delete window.__agWeGlassScrollCleanup; } catch {}
  }
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    try {
      const stale = document.querySelectorAll('[data-we-scrolled], [data-we-top-fade], [style*="--we-scroll-progress"]');
      for (let i = 0; i < stale.length; i++) {
        const el = stale[i];
        el.removeAttribute('data-we-scrolled');
        el.removeAttribute('data-we-top-fade');
        if (el.style && typeof el.style.removeProperty === 'function') {
          el.style.removeProperty('--we-scroll-progress');
          el.style.removeProperty('-webkit-mask-image');
          el.style.removeProperty('mask-image');
          el.style.removeProperty('opacity');
        }
      }
    } catch {}
  }
}

function syncTitleBarOverlay(active, isDark) {
  if (typeof window === 'undefined' || !window.electronNative || typeof window.electronNative.setTitleBarOverlay !== 'function') {
    return;
  }
  const wcoH = Math.round(
    (typeof navigator !== 'undefined' &&
      navigator.windowControlsOverlay &&
      typeof navigator.windowControlsOverlay.getTitlebarAreaRect === 'function'
      ? navigator.windowControlsOverlay.getTitlebarAreaRect().height
      : 0) || 30,
  );
  const symbolColor = isDark ? '#f1f5f9' : '#0a0a0c';
  const sig = `${active ? 1 : 0}:${isDark ? 1 : 0}:${wcoH}`;
  if (active && sig === lastTitleBarSig && appliedTransparentTitleBarOverlay) return;
  try {
    if (active) {
      const res = window.electronNative.setTitleBarOverlay({ color: '#00000000', symbolColor, height: wcoH });
      if (res && typeof res.catch === 'function') res.catch(() => {});
      appliedTransparentTitleBarOverlay = true;
      lastTitleBarSig = sig;
    } else if (appliedTransparentTitleBarOverlay) {
      let nativeBg = '';
      if (typeof getComputedStyle === 'function' && typeof document !== 'undefined' && document.documentElement) {
        try {
          nativeBg = getComputedStyle(document.documentElement).getPropertyValue('--sidebar').trim();
        } catch {}
      }
      if (!nativeBg) nativeBg = isDark ? '#0B0B0E' : '#FAFAFA';
      const res = window.electronNative.setTitleBarOverlay({ color: nativeBg, symbolColor, height: wcoH });
      if (res && typeof res.catch === 'function') res.catch(() => {});
      appliedTransparentTitleBarOverlay = false;
      lastTitleBarSig = '';
    }
  } catch {}
}

function normalizeHex(hex) {
  if (typeof hex !== 'string') return '';
  const raw = hex.trim();
  const m6 = /^#?([0-9a-fA-F]{6})$/.exec(raw);
  if (m6) return '#' + m6[1].toLowerCase();
  const m3 = /^#?([0-9a-fA-F]{3})$/.exec(raw);
  if (m3) {
    const s = m3[1].toLowerCase();
    return '#' + s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  }
  return '';
}

function toRgbTriple(hex, fallback) {
  const norm = normalizeHex(hex) || normalizeHex(fallback) || '#111827';
  const h = norm.slice(1);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(', ');
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function formatSidebarRadius(raw, fallback) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fb = fallback || { tl: 0, tr: 8, br: 8, bl: 0 };
  const tl = Math.round(clampNum(src.tl, 0, 28, fb.tl));
  const tr = Math.round(clampNum(src.tr, 0, 28, fb.tr));
  const br = Math.round(clampNum(src.br, 0, 28, fb.br));
  const bl = Math.round(clampNum(src.bl, 0, 28, fb.bl));
  return `${tl}px ${tr}px ${br}px ${bl}px`;
}

function transparencyToAlpha(pct) {
  const clamped = clampNum(pct, 0, 100, 45);
  return Math.max(0.06, Math.min(0.56, 0.56 - (clamped / 100) * 0.50));
}

function weClampSurfaceColor(hex, isDark, fidelity) {
  const dark = typeof isDark === 'string' ? isDark === 'dark' : Boolean(isDark);
  const norm = normalizeHex(hex);
  if (!norm) return dark ? '#111827' : '#ffffff';

  const fidRaw = Number(fidelity);
  const f = (fidelity === undefined || fidelity === null)
    ? 1
    : (Number.isFinite(fidRaw) ? Math.min(1, Math.max(0, fidRaw)) : 1);

  const hexDigits = norm.slice(1);
  const rgb = [0, 2, 4].map((i) => parseInt(hexDigits.slice(i, i + 2), 16));
  const s2l = (c) => {
    const u = c / 255;
    return u <= 0.03928 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
  };
  const lum = (c) => 0.2126 * s2l(c[0]) + 0.7152 * s2l(c[1]) + 0.0722 * s2l(c[2]);

  const floor = dark ? READABILITY_FLOOR_DARK : READABILITY_FLOOR;
  const darkFactor = dark ? 0.4 : 1;
  const aMin = floor + 0.10 * darkFactor * (1 - floor);

  const passes = (c) => {
    const comp = c.map((v) => v * aMin + (dark ? 255 : 0) * (1 - aMin));
    const contrast = dark ? 1.05 / (lum(comp) + 0.05) : (lum(comp) + 0.05) / 0.05;
    return contrast >= 4.6;
  };

  const toHex = (c) =>
    '#' + c.map((v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0')).join('');

  let clamped = rgb;
  if (!passes(rgb)) {
    const target = dark ? [0, 0, 0] : [255, 255, 255];
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 12; i++) {
      const t = (lo + hi) / 2;
      const c = rgb.map((v, j) => v * (1 - t) + target[j] * t);
      if (passes(c)) hi = t;
      else lo = t;
    }
    clamped = rgb.map((v, j) => v * (1 - hi) + target[j] * hi);
  }

  if (f >= 1) return toHex(clamped);
  return toHex(clamped.map((v, j) => v * f + rgb[j] * (1 - f)));
}

function detectIsDarkTheme() {
  if (typeof document === 'undefined') return true;
  const html = document.documentElement;
  const body = document.body;

  const agTheme = html && typeof html.getAttribute === 'function' ? html.getAttribute('data-ag-cs-theme') : '';
  if (agTheme === 'light') return false;
  if (agTheme === 'dark') return true;

  const nodes = [body, html];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const cl = el && el.classList;
    if (cl && typeof cl.contains === 'function') {
      if (cl.contains('theme-light') || cl.contains('light-theme') || cl.contains('light')) return false;
      if (cl.contains('theme-dark') || cl.contains('dark-theme') || cl.contains('dark')) return true;
    }
  }
  return true;
}

function ensureGlassStyleTag() {
  if (typeof document === 'undefined') return null;
  const docEl = document.documentElement;
  const host = document.head || docEl;
  if (!host) return null;

  let styleEl = typeof document.getElementById === 'function' ? document.getElementById(GLASS_STYLE_ID) : null;
  if (!styleEl && typeof document.createElement === 'function') {
    styleEl = document.createElement('style');
    styleEl.id = GLASS_STYLE_ID;
    if (typeof styleEl.setAttribute === 'function') {
      styleEl.setAttribute('translate', 'no');
      styleEl.setAttribute('data-ag-owned', '1');
      styleEl.setAttribute('data-we-glass-owned', '1');
    }
    if (typeof host.appendChild === 'function') {
      host.appendChild(styleEl);
    }
  }
  if (!cachedGlassCss) cachedGlassCss = buildGlassCss();
  if (styleEl && styleEl.textContent !== cachedGlassCss) {
    styleEl.textContent = cachedGlassCss;
  }
  return styleEl;
}

function setAttrIfChanged(el, name, value) {
  if (!el || typeof el.setAttribute !== 'function') return;
  const next = String(value);
  const cur = typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
  if (cur !== next) {
    el.setAttribute(name, next);
  }
}

function ensureThemeObserver() {
  if (themeObserver || typeof MutationObserver !== 'function' || typeof document === 'undefined') return;
  try {
    themeObserver = new MutationObserver(() => {
      if (isApplyingThemeSync || !lastAppliedSettings || !isMounted()) return;
      const html = document.documentElement;
      const wantTheme = detectIsDarkTheme() ? 'dark' : 'light';
      const curTheme = html && typeof html.getAttribute === 'function' ? html.getAttribute('data-we-cs-theme') : null;
      if (curTheme === wantTheme) return;
      isApplyingThemeSync = true;
      try {
        applyGlass(lastAppliedSettings);
      } finally {
        try { if (typeof themeObserver?.takeRecords === 'function') themeObserver.takeRecords(); } catch {}
        isApplyingThemeSync = false;
      }
    });
    if (document.documentElement) {
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-ag-cs-theme'],
      });
    }
    if (document.body) {
      themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
  } catch {
    themeObserver = null;
  }
}

function applyGlass(settings) {
  if (typeof document === 'undefined' || !document.documentElement) return false;
  const cfg = settings && typeof settings === 'object' ? settings : {};
  lastAppliedSettings = cfg;
  const html = document.documentElement;
  const rawStyle = html.style;
  if (!rawStyle || typeof rawStyle.setProperty !== 'function') return false;
  // Diff-cached CSS var setter: only mutates DOM style when a custom property actually changes
  const style = {
    setProperty(name, value) {
      const str = String(value);
      if (lastCssVarMap.get(name) === str) return;
      lastCssVarMap.set(name, str);
      rawStyle.setProperty(name, str);
    },
  };

  ensureGlassStyleTag();

  const isDark = detectIsDarkTheme();
  const nextTheme = isDark ? 'dark' : 'light';
  const prevWeTheme = typeof html.getAttribute === 'function' ? html.getAttribute('data-we-cs-theme') : null;
  if (!prevWeTheme || ownedThemeAttr) {
    setAttrIfChanged(html, 'data-we-cs-theme', nextTheme);
    ownedThemeAttr = true;
  }

  const mode = cfg.glassMode && typeof cfg.glassMode === 'object' ? cfg.glassMode : {};
  const isCustom = (surface) => mode[surface] === 'custom';
  const hasVal = (v) => v !== undefined && v !== null && v !== '';
  const pickVal = (surface, ownVal, globalVal) => (isCustom(surface) && hasVal(ownVal) ? ownVal : globalVal);

  const globalColorLight = normalizeHex(cfg.glassColorLight) || '#ffffff';
  const globalColorDark = normalizeHex(cfg.glassColorDark) || '#111827';
  const globalBlur = clampNum(cfg.glassBlur, 0, 40, 18);
  const globalTrans = clampNum(cfg.glassTransparency, 0, 100, 45);
  const globalAlpha = transparencyToAlpha(globalTrans);
  const borderAlpha = clampNum(cfg.glassBorderAlpha, 0, 100, 32) / 100;
  const globalFidelityPct = clampNum(cfg.glassFidelity, 0, 100, 85);
  const globalFidelity = globalFidelityPct / 100;

  const tintLight = weClampSurfaceColor(globalColorLight, false, globalFidelity);
  const tintDark = weClampSurfaceColor(globalColorDark, true, globalFidelity);
  const tintRgbLight = toRgbTriple(tintLight, '#ffffff');
  const tintRgbDark = toRgbTriple(tintDark, '#111827');

  setAttrIfChanged(html, 'data-we-glass-active', 'on');
  setAttrIfChanged(html, 'data-we-glass-settings', mode.settingsWindow === 'off' ? 'off' : 'on');
  setAttrIfChanged(html, 'data-we-glass-chat', mode.conversation === 'off' ? 'off' : 'on');
  setAttrIfChanged(html, 'data-we-glass-left-sidebar', cfg.leftSidebarGlass !== false && mode.leftSidebar !== 'off' ? 'on' : 'off');
  setAttrIfChanged(html, 'data-we-glass-right-sidebar', cfg.rightSidebarGlass !== false && mode.rightSidebar !== 'off' ? 'on' : 'off');

  style.setProperty('--we-glass-blur', globalBlur + 'px');
  style.setProperty('--we-glass-alpha', globalAlpha.toFixed(4));
  style.setProperty('--we-glass-border-alpha', borderAlpha.toFixed(4));
  style.setProperty('--we-glass-fidelity', globalFidelity.toFixed(4));
  style.setProperty('--we-glass-surface-tint-light', tintLight);
  style.setProperty('--we-glass-surface-tint-dark', tintDark);
  style.setProperty('--we-glass-surface-tint-rgb-light', tintRgbLight);
  style.setProperty('--we-glass-surface-tint-rgb-dark', tintRgbDark);
  style.setProperty('--we-glass-tint-light', tintLight);
  style.setProperty('--we-glass-tint-dark', tintDark);
  style.setProperty('--we-glass-tint-rgb-light', tintRgbLight);
  style.setProperty('--we-glass-tint-rgb-dark', tintRgbDark);

  const floorBase = isDark ? READABILITY_FLOOR_DARK : READABILITY_FLOOR;
  style.setProperty('--we-readability-floor-base', String(floorBase));
  style.setProperty('--we-readability-floor', (floorBase * globalFidelity).toFixed(4));
  style.setProperty('--we-readability-base', isDark ? tintDark : tintLight);

  // Settings window surface
  const settingsBlur = clampNum(pickVal('settingsWindow', cfg.settingsWindowBlur, globalBlur), 0, 40, globalBlur);
  const settingsTrans = clampNum(pickVal('settingsWindow', cfg.settingsWindowTransparency, globalTrans), 0, 100, globalTrans);
  const settingsAlpha = transparencyToAlpha(settingsTrans);
  const settingsRawLight = pickVal('settingsWindow', cfg.settingsWindowColor, globalColorLight);
  const settingsRawDark = pickVal('settingsWindow', cfg.settingsWindowColor, globalColorDark);
  const settingsTintLight = weClampSurfaceColor(settingsRawLight, false, globalFidelity);
  const settingsTintDark = weClampSurfaceColor(settingsRawDark, true, globalFidelity);
  style.setProperty('--we-glass-settings-blur', settingsBlur + 'px');
  style.setProperty('--we-glass-settings-alpha', settingsAlpha.toFixed(4));
  style.setProperty('--we-glass-settings-tint-light', settingsTintLight);
  style.setProperty('--we-glass-settings-tint-dark', settingsTintDark);
  style.setProperty('--we-glass-settings-tint-rgb-light', toRgbTriple(settingsTintLight, tintLight));
  style.setProperty('--we-glass-settings-tint-rgb-dark', toRgbTriple(settingsTintDark, tintDark));

  // Chat / conversation surface
  const chatBlur = clampNum(pickVal('conversation', cfg.conversationBlur, globalBlur), 0, 40, globalBlur);
  const chatTrans = clampNum(pickVal('conversation', cfg.conversationTransparency, globalTrans), 0, 100, globalTrans);
  const chatAlpha = transparencyToAlpha(chatTrans);
  const chatFidRaw = hasVal(cfg.conversationFidelity) ? cfg.conversationFidelity : cfg.chatGlassFidelity;
  const chatFidelity = clampNum(pickVal('conversation', chatFidRaw, globalFidelityPct), 0, 100, globalFidelityPct) / 100;
  const chatRawLight = pickVal('conversation', cfg.conversationColor, globalColorLight);
  const chatRawDark = pickVal('conversation', cfg.conversationColor, globalColorDark);
  const chatTintLight = weClampSurfaceColor(chatRawLight, false, chatFidelity);
  const chatTintDark = weClampSurfaceColor(chatRawDark, true, chatFidelity);
  const chatTintRgbLight = toRgbTriple(chatTintLight, tintLight);
  const chatTintRgbDark = toRgbTriple(chatTintDark, tintDark);
  style.setProperty('--we-glass-chat-blur', chatBlur + 'px');
  style.setProperty('--we-glass-chat-alpha', chatAlpha.toFixed(4));
  style.setProperty('--we-glass-chat-fidelity', chatFidelity.toFixed(4));
  style.setProperty('--we-glass-chat-floor', (floorBase * chatFidelity).toFixed(4));
  style.setProperty('--we-glass-chat-tint-light', chatTintLight);
  style.setProperty('--we-glass-chat-tint-dark', chatTintDark);
  style.setProperty('--we-glass-chat-tint-rgb-light', chatTintRgbLight);
  style.setProperty('--we-glass-chat-tint-rgb-dark', chatTintRgbDark);

  // Chat message bubble & plugin card surfaces (synced with conversation composer or independent)
  const applySubSurfaceVars = (opts) => {
    const isCustom = opts.modeVal === 'custom';
    setAttrIfChanged(html, opts.attrName, isCustom ? 'custom' : 'sync');
    if (isCustom) {
      const sBlur = clampNum(hasVal(opts.blurVal) ? opts.blurVal : chatBlur, 0, 40, chatBlur);
      const sTrans = clampNum(hasVal(opts.transVal) ? opts.transVal : chatTrans, 0, 100, chatTrans);
      const sAlpha = Math.max(0, Math.min(0.82, 0.82 * (1 - sTrans / 100)));
      const sBackdrop = sBlur <= 0 ? 'none' : ('blur(' + sBlur + 'px) var(--we-glass-backdrop-fx)');
      const sheenScale = Math.max(0, 1 - (sTrans / 100) * 0.90);
      const sBgImage = sTrans >= 98
        ? 'none'
        : isDark
          ? 'linear-gradient(180deg, rgba(255, 255, 255, ' + (0.13 * sheenScale).toFixed(4) + ') 0%, rgba(255, 255, 255, ' + (0.03 * sheenScale).toFixed(4) + ') 40%, rgba(255, 255, 255, ' + (0.055 * sheenScale).toFixed(4) + ') 100%)'
          : 'linear-gradient(180deg, rgba(255, 255, 255, ' + (0.22 * sheenScale).toFixed(4) + ') 0%, rgba(255, 255, 255, ' + (0.045 * sheenScale).toFixed(4) + ') 40%, rgba(255, 255, 255, ' + (0.09 * sheenScale).toFixed(4) + ') 100%)';
      const rawLight = hasVal(opts.colorVal) ? opts.colorVal : chatRawLight;
      const rawDark = hasVal(opts.colorVal) ? opts.colorVal : chatRawDark;
      const sTintLight = weClampSurfaceColor(rawLight, false, chatFidelity);
      const sTintDark = weClampSurfaceColor(rawDark, true, chatFidelity);
      style.setProperty(opts.varPrefix + '-blur', sBlur + 'px');
      style.setProperty(opts.varPrefix + '-alpha', sAlpha.toFixed(4));
      style.setProperty(opts.varPrefix + '-backdrop', sBackdrop);
      style.setProperty(opts.varPrefix + '-bg-image', sBgImage);
      style.setProperty(opts.varPrefix + '-tint-light', sTintLight);
      style.setProperty(opts.varPrefix + '-tint-dark', sTintDark);
      style.setProperty(opts.varPrefix + '-tint-rgb-light', toRgbTriple(sTintLight, chatTintLight));
      style.setProperty(opts.varPrefix + '-tint-rgb-dark', toRgbTriple(sTintDark, chatTintDark));
    } else {
      const syncBackdrop = chatBlur <= 0 ? 'none' : ('blur(' + chatBlur + 'px) var(--we-glass-backdrop-fx)');
      style.setProperty(opts.varPrefix + '-blur', chatBlur + 'px');
      style.setProperty(opts.varPrefix + '-alpha', chatAlpha.toFixed(4));
      style.setProperty(opts.varPrefix + '-backdrop', syncBackdrop);
      style.setProperty(opts.varPrefix + '-bg-image', 'linear-gradient(180deg, var(--we-glass-sheen-top) 0%, var(--we-glass-sheen-mid) 40%, var(--we-glass-sheen-bot) 100%)');
      style.setProperty(opts.varPrefix + '-tint-light', chatTintLight);
      style.setProperty(opts.varPrefix + '-tint-dark', chatTintDark);
      style.setProperty(opts.varPrefix + '-tint-rgb-light', chatTintRgbLight);
      style.setProperty(opts.varPrefix + '-tint-rgb-dark', chatTintRgbDark);
    }
  };

  applySubSurfaceVars({
    attrName: 'data-we-glass-bubble',
    varPrefix: '--we-glass-bubble',
    modeVal: cfg.chatBubbleGlassMode,
    blurVal: cfg.chatBubbleBlur,
    transVal: cfg.chatBubbleTransparency,
    colorVal: cfg.chatBubbleColor,
  });

  applySubSurfaceVars({
    attrName: 'data-we-glass-plugin-card',
    varPrefix: '--we-glass-plugin-card',
    modeVal: cfg.pluginCardGlassMode,
    blurVal: cfg.pluginCardBlur,
    transVal: cfg.pluginCardTransparency,
    colorVal: cfg.pluginCardColor,
  });

  // Left sidebar surface
  const leftBlur = clampNum(pickVal('leftSidebar', cfg.leftSidebarBlur, globalBlur), 0, 40, globalBlur);
  const leftTrans = clampNum(pickVal('leftSidebar', cfg.leftSidebarTransparency, globalTrans), 0, 100, globalTrans);
  const leftAlpha = transparencyToAlpha(leftTrans);
  const leftRawLight = pickVal('leftSidebar', cfg.leftSidebarColor, globalColorLight);
  const leftRawDark = pickVal('leftSidebar', cfg.leftSidebarColor, globalColorDark);
  const leftTintLight = weClampSurfaceColor(leftRawLight, false, globalFidelity);
  const leftTintDark = weClampSurfaceColor(leftRawDark, true, globalFidelity);
  style.setProperty('--we-glass-left-blur', leftBlur + 'px');
  style.setProperty('--we-glass-left-alpha', leftAlpha.toFixed(4));
  style.setProperty('--we-glass-left-radius', formatSidebarRadius(cfg.leftSidebarCorners, { tl: 0, tr: 8, br: 8, bl: 0 }));
  style.setProperty('--we-glass-left-tint-light', leftTintLight);
  style.setProperty('--we-glass-left-tint-dark', leftTintDark);
  style.setProperty('--we-glass-left-tint-rgb-light', toRgbTriple(leftTintLight, tintLight));
  style.setProperty('--we-glass-left-tint-rgb-dark', toRgbTriple(leftTintDark, tintDark));

  // Right sidebar / aux pane surface
  const rightBlur = clampNum(pickVal('rightSidebar', cfg.rightSidebarBlur, globalBlur), 0, 40, globalBlur);
  const rightTrans = clampNum(pickVal('rightSidebar', cfg.rightSidebarTransparency, globalTrans), 0, 100, globalTrans);
  const rightAlpha = transparencyToAlpha(rightTrans);
  const rightRawLight = pickVal('rightSidebar', cfg.rightSidebarColor, globalColorLight);
  const rightRawDark = pickVal('rightSidebar', cfg.rightSidebarColor, globalColorDark);
  const rightTintLight = weClampSurfaceColor(rightRawLight, false, globalFidelity);
  const rightTintDark = weClampSurfaceColor(rightRawDark, true, globalFidelity);
  style.setProperty('--we-glass-right-blur', rightBlur + 'px');
  style.setProperty('--we-glass-right-alpha', rightAlpha.toFixed(4));
  style.setProperty('--we-glass-right-radius', formatSidebarRadius(cfg.rightSidebarCorners, { tl: 8, tr: 0, br: 0, bl: 8 }));
  style.setProperty('--we-glass-right-tint-light', rightTintLight);
  style.setProperty('--we-glass-right-tint-dark', rightTintDark);
  style.setProperty('--we-glass-right-tint-rgb-light', toRgbTriple(rightTintLight, tintLight));
  style.setProperty('--we-glass-right-tint-rgb-dark', toRgbTriple(rightTintDark, tintDark));

  const windowMode = cfg.glassWindowMode === 'framed' ? 'framed' : 'fullbleed';
  setAttrIfChanged(html, 'data-we-glass-window-mode', windowMode);

  // Framed mode dedicated surround surface, window geometry, and plain-text shadow protection
  const framedCustom = cfg.framedSurroundMode === 'custom';
  setAttrIfChanged(html, 'data-we-glass-framed-surround', framedCustom ? 'custom' : 'sync');
  if (framedCustom) {
    const fBlur = clampNum(hasVal(cfg.framedSurroundBlur) ? cfg.framedSurroundBlur : leftBlur, 0, 40, leftBlur);
    const fTrans = clampNum(hasVal(cfg.framedSurroundTransparency) ? cfg.framedSurroundTransparency : leftTrans, 0, 100, leftTrans);
    const fAlpha = Math.max(0, Math.min(0.84, 0.84 * (1 - fTrans / 100)));
    const fBackdrop = fBlur <= 0 ? 'none' : ('blur(' + fBlur + 'px) var(--we-glass-backdrop-fx)');
    const sheenScale = Math.max(0, 1 - (fTrans / 100) * 0.90);
    const fBgImage = fTrans >= 98
      ? 'none'
      : isDark
        ? 'linear-gradient(180deg, rgba(255, 255, 255, ' + (0.13 * sheenScale).toFixed(4) + ') 0%, rgba(255, 255, 255, ' + (0.03 * sheenScale).toFixed(4) + ') 38%, rgba(255, 255, 255, ' + (0.055 * sheenScale).toFixed(4) + ') 100%)'
        : 'linear-gradient(180deg, rgba(255, 255, 255, ' + (0.22 * sheenScale).toFixed(4) + ') 0%, rgba(255, 255, 255, ' + (0.045 * sheenScale).toFixed(4) + ') 38%, rgba(255, 255, 255, ' + (0.09 * sheenScale).toFixed(4) + ') 100%)';
    const fRawLight = hasVal(cfg.framedSurroundColor) ? cfg.framedSurroundColor : leftRawLight;
    const fRawDark = hasVal(cfg.framedSurroundColor) ? cfg.framedSurroundColor : leftRawDark;
    const fTintLight = weClampSurfaceColor(fRawLight, false, globalFidelity);
    const fTintDark = weClampSurfaceColor(fRawDark, true, globalFidelity);
    style.setProperty('--we-glass-framed-blur', fBlur + 'px');
    style.setProperty('--we-glass-framed-alpha', fAlpha.toFixed(4));
    style.setProperty('--we-glass-framed-backdrop', fBackdrop);
    style.setProperty('--we-glass-framed-bg-image', fBgImage);
    style.setProperty('--we-glass-framed-tint-light', fTintLight);
    style.setProperty('--we-glass-framed-tint-dark', fTintDark);
    style.setProperty('--we-glass-framed-tint-rgb-light', toRgbTriple(fTintLight, leftTintLight));
    style.setProperty('--we-glass-framed-tint-rgb-dark', toRgbTriple(fTintDark, leftTintDark));
  } else {
    const syncFramedBackdrop = leftBlur <= 0 ? 'none' : ('blur(' + leftBlur + 'px) var(--we-glass-backdrop-fx)');
    style.setProperty('--we-glass-framed-blur', leftBlur + 'px');
    style.setProperty('--we-glass-framed-alpha', leftAlpha.toFixed(4));
    style.setProperty('--we-glass-framed-backdrop', syncFramedBackdrop);
    style.setProperty('--we-glass-framed-bg-image', 'linear-gradient(180deg, var(--we-glass-sheen-top) 0%, var(--we-glass-sheen-mid) 38%, var(--we-glass-sheen-bot) 100%)');
    style.setProperty('--we-glass-framed-tint-light', leftTintLight);
    style.setProperty('--we-glass-framed-tint-dark', leftTintDark);
    style.setProperty('--we-glass-framed-tint-rgb-light', toRgbTriple(leftTintLight, tintLight));
    style.setProperty('--we-glass-framed-tint-rgb-dark', toRgbTriple(leftTintDark, tintDark));
  }

  const framedRadius = Math.round(clampNum(cfg.framedWindowRadius, 0, 24, 12));
  const framedGap = Math.round(clampNum(cfg.framedWindowGap, 0, 20, 8));
  const framedShadowStrength = clampNum(cfg.framedTextShadowStrength, 0, 100, 55);
  const framedShadowOn = cfg.framedTextShadow !== false && framedShadowStrength > 0;
  style.setProperty('--we-glass-framed-radius', framedRadius + 'px');
  style.setProperty('--we-glass-framed-gap', framedGap + 'px');
  style.setProperty('--we-glass-framed-text-shadow', (framedShadowStrength / 100).toFixed(3));
  setAttrIfChanged(html, 'data-we-glass-framed-text-shadow', framedShadowOn ? 'on' : 'off');

  if (typeof html.removeAttribute === 'function') {
    try { html.removeAttribute('data-we-glass-plugin-scroll'); } catch {}
  }

  cleanupLegacySubpageScrollArtifacts();
  ensureThemeObserver();
  syncFramedSurround(windowMode === 'framed');
  syncTitleBarOverlay(true, isDark);
  if (typeof setTimeout === 'function' && typeof clearTimeout === 'function') {
    if (titleBarSyncTimer) {
      clearTimeout(titleBarSyncTimer);
      titleBarSyncTimer = null;
    }
    titleBarSyncTimer = setTimeout(() => {
      titleBarSyncTimer = null;
      if (isMounted()) syncTitleBarOverlay(true, detectIsDarkTheme());
    }, 150);
  }
  return true;
}

function clearGlassAttributes(el) {
  if (!el || typeof el.removeAttribute !== 'function') return;
  for (let i = 0; i < GLASS_ATTRS.length; i++) {
    try { el.removeAttribute(GLASS_ATTRS[i]); } catch {}
  }
  if (typeof el.getAttributeNames === 'function') {
    try {
      const names = el.getAttributeNames();
      for (let i = 0; i < names.length; i++) {
        if (String(names[i]).startsWith('data-we-glass-')) {
          el.removeAttribute(names[i]);
        }
      }
    } catch {}
  } else if (el.attributes && typeof el.attributes.length === 'number') {
    try {
      const toRemove = [];
      for (let i = 0; i < el.attributes.length; i++) {
        const attr = el.attributes[i];
        if (attr && typeof attr.name === 'string' && attr.name.startsWith('data-we-glass-')) {
          toRemove.push(attr.name);
        }
      }
      for (let i = 0; i < toRemove.length; i++) {
        el.removeAttribute(toRemove[i]);
      }
    } catch {}
  }
}

function clearGlassStyleProps(el) {
  const s = el && el.style;
  if (!s || typeof s.removeProperty !== 'function') return;
  for (let i = 0; i < GLASS_CSS_VARS.length; i++) {
    try { s.removeProperty(GLASS_CSS_VARS[i]); } catch {}
  }
  if (typeof s.length === 'number' && typeof s.item === 'function') {
    try {
      const extra = [];
      for (let i = 0; i < s.length; i++) {
        const prop = s.item(i);
        if (typeof prop === 'string' && (prop.startsWith('--we-glass-') || prop.startsWith('--we-readability-'))) {
          extra.push(prop);
        }
      }
      for (let i = 0; i < extra.length; i++) {
        s.removeProperty(extra[i]);
      }
    } catch {}
  }
}

function disposeGlassLayer() {
  if (typeof document === 'undefined') return false;

  if (titleBarSyncTimer) {
    if (typeof clearTimeout === 'function') {
      try { clearTimeout(titleBarSyncTimer); } catch {}
    }
    titleBarSyncTimer = null;
  }

  lastAppliedSettings = null;
  lastCssVarMap.clear();
  lastTitleBarSig = '';
  cleanupLegacySubpageScrollArtifacts();
  disposeFramedSurround();
  if (themeObserver) {
    try { themeObserver.disconnect(); } catch {}
    themeObserver = null;
  }

  const styleEl = typeof document.getElementById === 'function' ? document.getElementById(GLASS_STYLE_ID) : null;
  if (styleEl && typeof styleEl.remove === 'function') {
    styleEl.remove();
  } else if (styleEl && styleEl.parentNode && typeof styleEl.parentNode.removeChild === 'function') {
    styleEl.parentNode.removeChild(styleEl);
  }

  const html = document.documentElement;
  const body = document.body;

  clearGlassAttributes(html);
  clearGlassAttributes(body);

  if (ownedThemeAttr && html && typeof html.removeAttribute === 'function') {
    try { html.removeAttribute('data-we-cs-theme'); } catch {}
  }
  ownedThemeAttr = false;

  clearGlassStyleProps(html);
  clearGlassStyleProps(body);
  syncTitleBarOverlay(false, detectIsDarkTheme());

  return true;
}

function isMounted() {
  if (typeof document === 'undefined' || !document.documentElement) return false;
  const styleEl = typeof document.getElementById === 'function' ? document.getElementById(GLASS_STYLE_ID) : null;
  const active = typeof document.documentElement.getAttribute === 'function'
    ? document.documentElement.getAttribute('data-we-glass-active') === 'on'
    : false;
  return Boolean(styleEl && active);
}

const glassApi = {
  version: GLASS_SUBPACKAGE_VERSION,
  weClampSurfaceColor,
  applyGlass,
  disposeGlassLayer,
  isMounted,
};

if (typeof window !== 'undefined' && window) {
  window.__agWeGlassSubpackage = glassApi;
}
if (typeof globalThis !== 'undefined' && globalThis) {
  globalThis.__agWeGlassSubpackage = glassApi;
}

export { GLASS_SUBPACKAGE_VERSION, weClampSurfaceColor, applyGlass, disposeGlassLayer, isMounted };
