import {
  BUILTIN_FONTS,
  DEFAULTS,
  FILTER_VALUES,
  FIT_VALUES,
  GLASS_PRESETS,
  RATING_VALUES,
  SOURCE_VALUES,
  TYPE_VALUES,
  systemFontKeyOf,
} from '../shared/settings-schema.mjs';
import { applyAgWeNoTrAttrs } from './core-css.mjs';
import { filterWallpapers, normalizeWallpaperRating } from './rotation-controller.mjs';

const SETTINGS_SEC_ID = 'ag-we-settings-sec';
const SETTINGS_NAV_BTN_ID = 'ag-we-settings-nav-btn';
const QUICK_FAB_ID = 'ag-we-quick-fab';
const FAB_MENU_ID = 'ag-we-fab-menu';
const STUDIO_MODAL_ID = 'ag-we-studio-modal';

function createSettingsUi(opts = {}) {
  const win = opts.win || (typeof window !== 'undefined' ? window : globalThis);
  const doc = opts.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
  const actions = opts.actions || {};

  let settings = opts.settings || {};
  let inventory = opts.inventory || { wallpapers: [], steamDir: '', warnings: [] };
  let glassStatus = opts.glassStatus || { enabled: false, version: null, reason: 'not-running' };
  let systemFontsState = opts.systemFontsState || { fonts: [], loading: false, error: '', approximate: false };
  let autoTintState = opts.autoTintState || { activeId: '', dominant: '', lightTint: '', darkTint: '', loading: false };
  let layerState = opts.layerState || { liveStatus: 'idle', paused: false, powerMode: 'normal' };

  let destroyed = false;
  let modalOpen = false;
  let activeTab = 'library';
  let searchQuery = '';
  let statusNotice = '';
  let statusTone = '';
  let mountObserver = null;
  let mountScheduled = false;
  let isDraggingControl = false;
  let deferredRenderWhileDrag = false;
  let gridObserver = null;
  let searchTimer = 0;
  const GRID_BATCH_SIZE = 48;

  let fabEl = null;
  let fabMenuEl = null;
  let fabMenuDocBound = false;
  let secEl = null;
  let navBtnEl = null;
  let navWrapEl = null;
  let modalEl = null;

  // Safe restricted WE condition evaluator (no eval / Function)
  const COND_OPS = ['===', '!==', '&&', '||', '==', '!=', '>=', '<=', '>', '<', '!', '(', ')', '.', '-'];
  const condCache = new Map();

  function tokenizeCond(src) {
    const tokens = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
      if (c === "'" || c === '"') {
        const end = src.indexOf(c, i + 1);
        if (end < 0) throw new Error('unterminated');
        tokens.push({ k: 'str', v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      if (c >= '0' && c <= '9') {
        let j = i;
        while (j < src.length && /[0-9.]/.test(src[j])) j++;
        tokens.push({ k: 'num', v: src.slice(i, j) });
        i = j;
        continue;
      }
      if (/[A-Za-z_$]/.test(c)) {
        let j = i;
        while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
        tokens.push({ k: 'id', v: src.slice(i, j) });
        i = j;
        continue;
      }
      const op = COND_OPS.find((o) => src.startsWith(o, i));
      if (!op) throw new Error('bad-char');
      tokens.push({ k: 'op', v: op });
      i += op.length;
    }
    return tokens;
  }

  function looseEq(a, b) {
    if (a === b) return true;
    if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
    if (typeof a === typeof b) return false;
    const na = Number(a);
    const nb = Number(b);
    return !Number.isNaN(na) && !Number.isNaN(nb) && na === nb;
  }

  function parseCond(tokens) {
    let pos = 0;
    const peek = () => tokens[pos];
    const eat = (v) => {
      const t = peek();
      if (!t || t.k !== 'op' || t.v !== v) throw new Error('expect');
      pos++;
    };
    const or = () => {
      let left = and();
      while (peek() && peek().k === 'op' && peek().v === '||') {
        pos++;
        const right = and();
        const l = left;
        left = (v) => Boolean(l(v)) || Boolean(right(v));
      }
      return left;
    };
    const and = () => {
      let left = cmp();
      while (peek() && peek().k === 'op' && peek().v === '&&') {
        pos++;
        const right = cmp();
        const l = left;
        left = (v) => Boolean(l(v)) && Boolean(right(v));
      }
      return left;
    };
    const cmp = () => {
      const left = unary();
      const t = peek();
      if (t && t.k === 'op' && ['==', '!=', '===', '!==', '>', '<', '>=', '<='].includes(t.v)) {
        pos++;
        const right = unary();
        const op = t.v;
        if (op === '==' || op === '===') return (v) => looseEq(left(v), right(v));
        if (op === '!=' || op === '!==') return (v) => !looseEq(left(v), right(v));
        return (v) => {
          const x = Number(left(v));
          const y = Number(right(v));
          if (Number.isNaN(x) || Number.isNaN(y)) return false;
          if (op === '>') return x > y;
          if (op === '<') return x < y;
          if (op === '>=') return x >= y;
          return x <= y;
        };
      }
      return left;
    };
    const unary = () => {
      const t = peek();
      if (t && t.k === 'op' && t.v === '!') { pos++; const inner = unary(); return (v) => !inner(v); }
      if (t && t.k === 'op' && t.v === '-') { pos++; const inner = unary(); return (v) => -Number(inner(v)); }
      return primary();
    };
    const primary = () => {
      const t = peek();
      if (!t) throw new Error('end');
      if (t.k === 'op' && t.v === '(') { pos++; const inner = or(); eat(')'); return inner; }
      if (t.k === 'num') { pos++; const n = Number(t.v); return () => n; }
      if (t.k === 'str') { pos++; const s = t.v; return () => s; }
      if (t.k === 'id') {
        pos++;
        if (t.v === 'true') return () => true;
        if (t.v === 'false') return () => false;
        const name = t.v;
        if (peek() && peek().k === 'op' && peek().v === '.') {
          pos++;
          const m = peek();
          if (!m || m.k !== 'id' || m.v !== 'value') throw new Error('prop');
          pos++;
        }
        return (v) => (v ? v[name] : undefined);
      }
      throw new Error('token');
    };
    const root = or();
    if (pos !== tokens.length) throw new Error('trailing');
    return root;
  }

  function evalWeCondition(expr, values) {
    if (!expr || !String(expr).trim()) return true;
    let fn = condCache.get(expr);
    if (fn === undefined) {
      try {
        const node = parseCond(tokenizeCond(String(expr)));
        fn = (v) => Boolean(node(v));
      } catch {
        fn = null;
      }
      condCache.set(expr, fn);
    }
    if (!fn) return true;
    try { return fn(values); } catch { return true; }
  }

  function weColorToHex(val) {
    const s = String(val || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    const parts = s.split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n));
    if (parts.length >= 3) {
      const scale = parts.every((n) => n <= 1.0001) ? 255 : 1;
      const toByte = (n) => Math.max(0, Math.min(255, Math.round(n * scale))).toString(16).padStart(2, '0');
      return '#' + toByte(parts[0]) + toByte(parts[1]) + toByte(parts[2]);
    }
    return '#ffffff';
  }

  function hexToWeColor(hex, sampleValue) {
    if (typeof sampleValue === 'string' && sampleValue.trim().startsWith('#')) {
      return hex.toLowerCase();
    }
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return '1 1 1';
    const r = (parseInt(m[1].slice(0, 2), 16) / 255).toFixed(3);
    const g = (parseInt(m[1].slice(2, 4), 16) / 255).toFixed(3);
    const b = (parseInt(m[1].slice(4, 6), 16) / 255).toFixed(3);
    return r + ' ' + g + ' ' + b;
  }

  // Pure DOM creation helper (0 HTML string parsing)
  function el(tag, attrs, children) {
    const node = doc.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className') { node.className = String(v); continue; }
        if (k === 'textContent') { node.textContent = String(v); continue; }
        if (k === 'style' && typeof v === 'object' && node.style) {
          Object.assign(node.style, v);
          continue;
        }
        if (k.startsWith('on') && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
          continue;
        }
        if (k === 'value' && ('value' in node)) { node.value = String(v); continue; }
        if (k === 'checked' && ('checked' in node)) { node.checked = Boolean(v); continue; }
        if (k === 'disabled' && ('disabled' in node)) { node.disabled = Boolean(v); continue; }
        if (k === 'hidden') { node.hidden = Boolean(v); if (v) node.setAttribute('hidden', ''); continue; }
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    if (children !== undefined && children !== null) {
      const list = Array.isArray(children) ? children : [children];
      for (const child of list) {
        if (child === undefined || child === null || child === false) continue;
        if (typeof child === 'string' || typeof child === 'number') {
          node.appendChild(doc.createTextNode(String(child)));
        } else {
          node.appendChild(child);
        }
      }
    }
    return node;
  }

  function svgIcon(pathD, size = 14) {
    if (typeof doc.createElementNS !== 'function') {
      return el('span', { textContent: '◆', 'aria-hidden': 'true' });
    }
    const NS = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const p = doc.createElementNS(NS, 'path');
    p.setAttribute('d', pathD);
    svg.appendChild(p);
    return svg;
  }

  function clearChildren(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function resolveUrl(relOrAbs) {
    const s = String(relOrAbs || '').trim();
    if (!s) return '';
    if (/^(https?:|data:|blob:)/i.test(s)) return s;
    const base = String(actions.getBaseUrl?.() || '').replace(/\/+$/, '');
    if (!base) return s;
    return s.startsWith('/') ? base + s : base + '/' + s;
  }

  function getActiveWallpaper() {
    const list = Array.isArray(inventory.wallpapers) ? inventory.wallpapers : [];
    return settings.activeId ? list.find((w) => w && w.id === settings.activeId) || null : null;
  }

  function formatDimLabel(v) {
    const n = Math.round(Number(v) || 0);
    if (n < 0) return '暗化 ' + Math.abs(n) + '%';
    if (n > 0) return '柔白 +' + n + '%';
    return '原图 0%';
  }

  function makeSlider(label, min, max, step, value, unitOrFormatter, onInput, onCommit) {
    const fmt = typeof unitOrFormatter === 'function'
      ? unitOrFormatter
      : (v) => String(v) + (unitOrFormatter || '');
    const valEl = el('span', { className: 'ag-we-slider-val', textContent: fmt(value) });
    const range = el('input', {
      type: 'range',
      className: 'ag-we-range',
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(value),
      onPointerDown: () => {
        isDraggingControl = true;
      },
      onInput: (e) => {
        const v = Number(e.target.value);
        valEl.textContent = fmt(v);
        if (onInput) onInput(v);
      },
      onChange: (e) => {
        isDraggingControl = false;
        const v = Number(e.target.value);
        valEl.textContent = fmt(v);
        if (onCommit) onCommit(v);
      },
    });
    return el('div', { className: 'ag-we-slider-wrap' }, [
      el('div', { className: 'ag-we-slider-head' }, [
        el('span', { textContent: label }),
        valEl,
      ]),
      range,
    ]);
  }

  function makeSwitch(label, checked, onChange, dataAttr) {
    const input = el('input', {
      type: 'checkbox',
      checked: Boolean(checked),
      onChange: (e) => onChange(Boolean(e.target.checked)),
    });
    if (dataAttr) input.setAttribute(dataAttr, '1');
    return el('label', { className: 'ag-we-switch' }, [
      input,
      el('span', { textContent: label }),
    ]);
  }

  function setStatus(msg, tone = '') {
    statusNotice = msg;
    statusTone = tone;
    const line = modalEl && modalEl.querySelector ? modalEl.querySelector('[data-ag-we-status-line="1"]') : null;
    if (line) {
      line.textContent = msg;
      line.style.color = tone === 'error' ? '#F87171' : tone === 'ok' ? '#34D399' : '';
    }
  }

  // ── 1. Floating Quick FAB & Right-Click Quick Menu ─────────────────────────
  const onFabMenuDocPointerDown = (e) => {
    if (!fabMenuEl) return;
    const t = e && e.target;
    if (t && ((fabMenuEl.contains && fabMenuEl.contains(t)) || (fabEl && fabEl.contains && fabEl.contains(t)))) return;
    closeFabMenu();
  };

  const onFabMenuKeyDown = (e) => {
    if (e && e.key === 'Escape' && fabMenuEl) closeFabMenu();
  };

  function closeFabMenu() {
    if (fabMenuDocBound) {
      fabMenuDocBound = false;
      try { doc?.removeEventListener?.('pointerdown', onFabMenuDocPointerDown, true); } catch {}
      try { doc?.removeEventListener?.('keydown', onFabMenuKeyDown, true); } catch {}
    }
    if (fabMenuEl) {
      try { fabMenuEl.remove(); } catch {}
      fabMenuEl = null;
    }
  }

  function openFabMenu() {
    if (destroyed || !doc || !doc.body) return;
    closeFabMenu();
    const activeWp = getActiveWallpaper();
    const isFramed = settings.glassWindowMode === 'framed';
    const profiles = Array.isArray(settings.savedProfiles) ? settings.savedProfiles : [];

    const makeMenuItem = (label, kbd, onClick, disabled = false) => el('button', {
      type: 'button',
      className: 'ag-we-fab-menu-item',
      disabled,
      onClick: (e) => {
        e?.stopPropagation?.();
        closeFabMenu();
        onClick();
      },
    }, [
      el('span', { textContent: label }),
      ...(kbd ? [el('span', { className: 'ag-we-fab-menu-kbd', textContent: kbd })] : []),
    ]);

    const items = [
      makeMenuItem(settings.paused ? '▶ 继续播放壁纸' : '⏸ 暂停壁纸', 'Ctrl+Alt+P', () => actions.onPatchSettings?.({ paused: !settings.paused }), !activeWp),
      makeMenuItem('⏭ 下一张壁纸', 'Ctrl+Alt+N', () => actions.onNextWallpaper?.()),
      makeMenuItem(isFramed ? '🪟 切换为：全窗通透' : '🖼 切换为：透明对话窗', 'Ctrl+Alt+M', () => actions.onPatchSettings?.({ glassWindowMode: isFramed ? 'fullbleed' : 'framed' })),
      makeMenuItem(settings.enabled ? '👁 暂时关闭壁纸' : '✨ 开启壁纸', 'Ctrl+Alt+W', () => actions.onPatchSettings?.({ enabled: !settings.enabled })),
    ];

    if (profiles.length > 0) {
      items.push(el('div', { className: 'ag-we-fab-menu-sep' }));
      items.push(el('div', { className: 'ag-we-fab-menu-hdr', textContent: '快捷切换方案' }));
      for (const prof of profiles.slice(0, 6)) {
        items.push(makeMenuItem('✦ ' + prof.name, '', () => actions.onApplyProfile?.(prof.id)));
      }
    }

    items.push(el('div', { className: 'ag-we-fab-menu-sep' }));
    items.push(makeMenuItem('⚙ 打开壁纸工作室', '', () => openStudio('library')));

    fabMenuEl = el('div', { id: FAB_MENU_ID, role: 'menu', 'data-ag-we-fab-menu': '1' }, items);
    applyAgWeNoTrAttrs(fabMenuEl);
    doc.body.appendChild(fabMenuEl);

    if (!fabMenuDocBound) {
      fabMenuDocBound = true;
      try { doc.addEventListener?.('pointerdown', onFabMenuDocPointerDown, true); } catch {}
      try { doc.addEventListener?.('keydown', onFabMenuKeyDown, true); } catch {}
    }
  }

  function syncQuickFab() {
    if (destroyed || !doc || !doc.body) return;
    if (settings.showQuickButton === false) {
      closeFabMenu();
      if (fabEl) {
        try { fabEl.remove(); } catch {}
        fabEl = null;
      }
      return;
    }
    if (!fabEl || fabEl.parentElement !== doc.body) {
      const old = doc.getElementById ? doc.getElementById(QUICK_FAB_ID) : null;
      if (old) { try { old.remove(); } catch {} }
      fabEl = el('button', {
        id: QUICK_FAB_ID,
        type: 'button',
        title: '左键打开壁纸工作室 · 右键快捷菜单',
        onClick: (e) => {
          e?.stopPropagation?.();
          closeFabMenu();
          openStudio('library');
        },
        onContextMenu: (e) => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          if (fabMenuEl) closeFabMenu();
          else openFabMenu();
        },
      }, [
        el('span', { className: 'ag-we-fab-dot', 'aria-hidden': 'true' }),
        svgIcon('M2 4h12v8H2zM5 14h6', 14),
        el('span', { textContent: '壁纸引擎' }),
      ]);
      applyAgWeNoTrAttrs(fabEl);
      doc.body.appendChild(fabEl);
    }
    const active = Boolean(settings.enabled && settings.activeId);
    fabEl.setAttribute('data-active', active ? '1' : '0');
  }

  // ── 2. Settings -> Appearance Card (#ag-we-settings-sec) ──────────────────
  function findAppearancePanel() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const headings = doc.querySelectorAll('[role="dialog"] h2');
    const re = /^(Appearance|外观|外觀|外観|외관|모양|Apariencia|Apparence|Darstellung|Erscheinungsbild)$/i;
    for (const h2 of headings) {
      const txt = String(h2.textContent || '').trim();
      if (re.test(txt)) {
        return h2.closest?.('div.p-6') || h2.parentElement?.parentElement || h2.parentElement;
      }
    }
    return null;
  }

  function syncSettingsSection(force = false) {
    if (destroyed || !doc) return;
    const panel = findAppearancePanel();
    if (!panel) return;

    const needsMount = !secEl || secEl.parentElement !== panel;
    if (needsMount) {
      const old = doc.getElementById ? doc.getElementById(SETTINGS_SEC_ID) : null;
      if (old) { try { old.remove(); } catch {} }
      secEl = el('section', { id: SETTINGS_SEC_ID });
      applyAgWeNoTrAttrs(secEl);
      panel.appendChild(secEl);
    } else if (!force) {
      return;
    }

    clearChildren(secEl);
    const activeWp = getActiveWallpaper();
    const glassOn = Boolean(glassStatus && glassStatus.enabled);

    const openBtn = el('button', {
      type: 'button',
      className: 'ag-we-btn ag-we-btn--primary',
      'data-ag-we-open-studio': '1',
      textContent: '打开壁纸工作室',
      onClick: () => openStudio('library'),
    });

    const pauseBtn = el('button', {
      type: 'button',
      className: 'ag-we-btn ag-we-btn--sm',
      textContent: settings.paused ? '继续播放' : '暂停',
      disabled: !activeWp,
      onClick: () => actions.onPatchSettings?.({ paused: !settings.paused }),
    });

    const nextBtn = el('button', {
      type: 'button',
      className: 'ag-we-btn ag-we-btn--sm',
      textContent: '下一张',
      onClick: () => actions.onNextWallpaper?.(),
    });

    const head = el('div', { className: 'ag-we-sec-head' }, [
      el('div', { className: 'ag-we-sec-title-wrap' }, [
        svgIcon('M2 4h12v8H2zM5 14h6', 16),
        el('div', { className: 'ag-we-col' }, [
          el('h3', { className: 'ag-we-sec-title', textContent: 'Wallpaper Engine' }),
          el('span', {
            className: 'ag-we-sec-sub',
            textContent: activeWp ? activeWp.title + ' (' + activeWp.type + ')' : '未选择壁纸 · 点击右侧进入壁纸库',
          }),
        ]),
      ]),
      el('div', { className: 'ag-we-sec-actions' }, [
        makeSwitch('启用', settings.enabled, (v) => actions.onPatchSettings?.({ enabled: v })),
        pauseBtn,
        nextBtn,
        openBtn,
      ]),
    ]);

    const sliders = el('div', { className: 'ag-we-sec-sliders' }, [
      makeSlider('透明度', 0, 100, 1, settings.wallpaperOpacity ?? 88, '%',
        (v) => actions.onPatchSettings?.({ wallpaperOpacity: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ wallpaperOpacity: v }, { liveCommit: true })),
      makeSlider('明暗遮罩', -85, 85, 1, settings.wallpaperDim ?? 0, formatDimLabel,
        (v) => actions.onPatchSettings?.({ wallpaperDim: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ wallpaperDim: v }, { liveCommit: true })),
      makeSlider('壁纸模糊', 0, 30, 1, settings.wallpaperBlur ?? 0, 'px',
        (v) => actions.onPatchSettings?.({ wallpaperBlur: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ wallpaperBlur: v }, { liveCommit: true })),
    ]);

    const meta = el('div', { className: 'ag-we-sec-meta' }, [
      el('span', {
        className: 'ag-we-badge',
        'data-tone': glassOn ? 'ok' : 'off',
        textContent: glassOn ? '液态玻璃子包: 已启用' : '液态玻璃子包: 已在插件管理器停用 (原生外观)',
      }),
      el('span', {
        className: 'ag-we-badge',
        'data-tone': settings.fontsEnabled ? 'ok' : 'off',
        textContent: settings.fontsEnabled ? '独立字体: 已启用' : '独立字体: 未启用',
      }),
      el('button', {
        type: 'button',
        className: 'ag-we-btn ag-we-btn--sm',
        textContent: '外观与玻璃',
        onClick: () => openStudio('glass'),
      }),
      el('button', {
        type: 'button',
        className: 'ag-we-btn ag-we-btn--sm',
        textContent: '字体排版',
        onClick: () => openStudio('fonts'),
      }),
    ]);

    secEl.appendChild(head);
    secEl.appendChild(sliders);
    secEl.appendChild(meta);
  }

  // ── 2b. Settings Left-Nav "壁纸引擎" Item (#ag-we-settings-nav-btn) ───────
  function findSettingsNavColumn() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const dlgs = doc.querySelectorAll('[role="dialog"]');
    const navRe = /^(General|Appearance|App Settings|Shortcuts?|Notifications?|Models?|Browser|Account|通用|通用设置|常规|应用设置|外观|外觀|外観|快捷键|通知|模型|模型配置|浏览器|账号与余额)$/i;
    for (const dlg of dlgs) {
      if (!dlg || dlg.id === STUDIO_MODAL_ID || dlg.classList?.contains?.('agy-overlay') || dlg.classList?.contains?.('ag-we-modal-panel')) continue;
      const markedNav = dlg.querySelector?.('[data-ag-cs-settings-nav="1"]');
      const searchRoot = markedNav && !markedNav.closest?.('.agy-card') ? markedNav : dlg;
      const btns = searchRoot.querySelectorAll?.('button, [role="tab"]') || [];
      for (const b of btns) {
        if (!b || b.id === SETTINGS_NAV_BTN_ID) continue;
        const t = String(b.textContent || '').trim();
        if (navRe.test(t) && b.parentElement && !b.closest?.('.agy-card') && !b.closest?.('#' + SETTINGS_SEC_ID)) {
          const itemWrap = b.parentElement;
          const grand = itemWrap.parentElement;
          // Antigravity wraps each nav button in <div class="relative group/nav-item mx-2"> inside the vertical list <div class="flex flex-col gap-0.5">
          if (grand && grand !== dlg && grand !== markedNav && /nav-item|\bmx-/.test(String(itemWrap.className || ''))) {
            return { navCol: grand, sampleBtn: b, wrapClass: String(itemWrap.className || '') };
          }
          return { navCol: itemWrap, sampleBtn: b, wrapClass: '' };
        }
      }
      if (markedNav && !markedNav.closest?.('.agy-card')) {
        const sample = markedNav.querySelector?.('button:not(#' + SETTINGS_NAV_BTN_ID + '), [role="tab"]:not(#' + SETTINGS_NAV_BTN_ID + ')');
        if (sample && sample.parentElement) {
          return { navCol: sample.parentElement, sampleBtn: sample, wrapClass: '' };
        }
        return { navCol: markedNav, sampleBtn: null, wrapClass: '' };
      }
    }
    return null;
  }

  function syncSettingsNavEntry() {
    if (destroyed || !doc) return;
    const found = findSettingsNavColumn();
    if (!found || !found.navCol) return;
    const { navCol, sampleBtn, wrapClass } = found;
    if (navBtnEl && (navBtnEl.parentElement === navCol || navBtnEl.parentElement?.parentElement === navCol)) return;

    const old = doc.getElementById ? doc.getElementById(SETTINGS_NAV_BTN_ID) : null;
    if (old && old !== navBtnEl) { try { old.remove(); } catch {} }

    const activeClsRe = /^(?:(?:dark|light):)?(?:bg-secondary|bg-sidebar-secondary|bg-sidebar-accent|bg-accent|bg-muted|text-foreground)(?:\/\d+)?$/;
    const baseClasses = sampleBtn && typeof sampleBtn.className === 'string'
      ? sampleBtn.className.split(/\s+/).filter((c) => c && !activeClsRe.test(c)).join(' ')
      : '';

    navBtnEl = el('button', {
      id: SETTINGS_NAV_BTN_ID,
      type: 'button',
      className: baseClasses || undefined,
      title: 'Wallpaper Engine Studio',
      onClick: (e) => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        openStudio('library');
      },
    }, [
      svgIcon('M2 4h12v8H2zM5 14h6', 15),
      el('span', { textContent: '壁纸引擎' }),
    ]);
    applyAgWeNoTrAttrs(navBtnEl);
    if (wrapClass) {
      if (navWrapEl) { try { navWrapEl.remove(); } catch {} }
      navWrapEl = el('div', { className: wrapClass }, [navBtnEl]);
      applyAgWeNoTrAttrs(navWrapEl);
      navCol.appendChild(navWrapEl);
    } else {
      navWrapEl = null;
      navCol.appendChild(navBtnEl);
    }
  }

  // ── 3. Full Studio Modal (#ag-we-studio-modal) ────────────────────────────
  function buildUserPropsPanel(activeWp) {
    const defs = Array.isArray(activeWp?.userPropDefs) ? activeWp.userPropDefs : [];
    const wrap = el('div', { className: 'ag-we-card' });
    const curMap = Object.assign({}, (settings.userProps && settings.userProps[activeWp?.id]) || {});

    const values = {};
    for (const d of defs) {
      const ptype = d.ptype || d.type;
      if (ptype === 'text' || ptype === 'group') continue;
      values[d.name] = Object.prototype.hasOwnProperty.call(curMap, d.name) ? curMap[d.name] : d.value;
    }

    const head = el('div', { className: 'ag-we-card-title' }, [
      el('span', { textContent: '壁纸专属属性 (project.json)' }),
      el('button', {
        type: 'button',
        className: 'ag-we-btn ag-we-btn--sm',
        textContent: '恢复属性默认',
        disabled: !activeWp || Object.keys(curMap).length === 0,
        onClick: () => {
          if (!activeWp) return;
          actions.onPatchSettings?.({ userProps: { [activeWp.id]: null } });
        },
      }),
    ]);
    wrap.appendChild(head);

    if (!activeWp || defs.length === 0) {
      wrap.appendChild(el('div', { className: 'ag-we-hint', textContent: '当前壁纸没有可配置的 WE 用户属性。' }));
      return wrap;
    }

    const grid = el('div', { className: 'ag-we-props-grid' });
    let shown = 0;

    for (const def of defs) {
      if (def.hidden) continue;
      if (def.condition && !evalWeCondition(def.condition, values)) continue;
      const ptype = def.ptype || def.type || 'other';
      const labelTxt = def.text || def.label || def.name;
      const curVal = Object.prototype.hasOwnProperty.call(curMap, def.name) ? curMap[def.name] : def.value;

      if (ptype === 'text' || ptype === 'group') {
        grid.appendChild(el('div', { className: 'ag-we-prop-section', textContent: labelTxt }));
        shown++;
        continue;
      }

      const emitProp = (val, liveMode) => {
        const nextForWp = Object.assign({}, curMap, { [def.name]: val });
        curMap[def.name] = val;
        values[def.name] = val;
        const pOpts = liveMode === 'live' ? { live: true } : liveMode === 'commit' ? { liveCommit: true } : {};
        actions.onPatchSettings?.({ userProps: { [activeWp.id]: nextForWp } }, pOpts);
      };

      let ctrl = null;
      if (ptype === 'bool') {
        ctrl = el('input', {
          type: 'checkbox',
          checked: curVal === true,
          onChange: (e) => emitProp(Boolean(e.target.checked), false),
        });
      } else if (ptype === 'color') {
        ctrl = el('input', {
          type: 'color',
          className: 'ag-we-color',
          value: weColorToHex(curVal),
          onPointerDown: () => { isDraggingControl = true; },
          onInput: (e) => emitProp(hexToWeColor(e.target.value, curVal ?? def.default), 'live'),
          onChange: (e) => { isDraggingControl = false; emitProp(hexToWeColor(e.target.value, curVal ?? def.default), 'commit'); },
        });
      } else if (ptype === 'slider') {
        const min = Number.isFinite(Number(def.min)) ? Number(def.min) : 0;
        const max = Number.isFinite(Number(def.max)) ? Number(def.max) : 1;
        const step = Number.isFinite(Number(def.step)) && Number(def.step) > 0 ? Number(def.step) : (max - min) / 100;
        const numVal = Number.isFinite(Number(curVal)) ? Number(curVal) : min;
        const valSpan = el('span', { className: 'ag-we-slider-val', textContent: String(numVal) });
        const range = el('input', {
          type: 'range',
          className: 'ag-we-range',
          min: String(min),
          max: String(max),
          step: String(step),
          value: String(numVal),
          onPointerDown: () => { isDraggingControl = true; },
          onInput: (e) => {
            const v = Number(e.target.value);
            valSpan.textContent = String(v);
            emitProp(v, 'live');
          },
          onChange: (e) => {
            isDraggingControl = false;
            const v = Number(e.target.value);
            valSpan.textContent = String(v);
            emitProp(v, 'commit');
          },
        });
        ctrl = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flex: '1', minWidth: '120px' } }, [range, valSpan]);
      } else if (ptype === 'combo' && Array.isArray(def.options)) {
        const idx = Math.max(0, def.options.findIndex((o) => o && (o.value === curVal || String(o.value) === String(curVal))));
        const selEl = el('select', {
          className: 'ag-we-select',
          onChange: (e) => {
            const chosen = def.options[Number(e.target.value)];
            if (chosen) emitProp(chosen.value, false);
          },
        }, def.options.map((o, i) => {
          const opt = el('option', { value: String(i), textContent: String(o.label ?? o.value) });
          if (i === idx) opt.selected = true;
          return opt;
        }));
        ctrl = selEl;
      } else if ((ptype === 'file' || ptype === 'directory') && Array.isArray(def.files)) {
        const curStr = typeof curVal === 'string' ? curVal : '';
        const list = curStr && !def.files.includes(curStr) ? [curStr, ...def.files] : def.files;
        ctrl = el('select', {
          className: 'ag-we-select',
          onChange: (e) => emitProp(e.target.value, false),
        }, [
          el('option', { value: '', textContent: '（默认）' }),
          ...list.map((f) => {
            const opt = el('option', { value: f, textContent: f });
            if (f === curStr) opt.selected = true;
            return opt;
          }),
        ]);
      } else {
        ctrl = el('input', {
          type: 'text',
          className: 'ag-we-input',
          value: curVal === undefined || curVal === null ? '' : String(curVal),
          onBlur: (e) => emitProp(e.target.value, false),
          onKeyDown: (e) => { if (e.key === 'Enter') emitProp(e.target.value, false); },
        });
      }

      grid.appendChild(el('div', { className: 'ag-we-prop-item' }, [
        el('span', { className: 'ag-we-label', textContent: labelTxt, style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
        ctrl,
      ]));
      shown++;
    }

    if (shown === 0) {
      wrap.appendChild(el('div', { className: 'ag-we-hint', textContent: '当前条件下暂无可调属性。' }));
    } else {
      wrap.appendChild(grid);
    }
    return wrap;
  }

  function buildLibraryTab() {
    const panel = el('div', { className: 'ag-we-tabpanel', 'data-ag-we-panel': 'library' });
    const activeWp = getActiveWallpaper();

    // 1. Active wallpaper & quick playback controls
    const activeCard = el('div', { className: 'ag-we-card' });
    activeCard.appendChild(el('div', { className: 'ag-we-card-title' }, [
      el('span', { 'data-ag-we-active-title': '1', textContent: activeWp ? ('当前壁纸: ' + activeWp.title) : '当前未应用壁纸' }),
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
        el('span', {
          className: 'ag-we-badge',
          'data-ag-we-live-badge': '1',
          'data-tone': layerState.liveStatus === 'ready' ? 'ok' : 'off',
          textContent: activeWp
            ? (activeWp.type.toUpperCase() + (layerState.liveStatus && layerState.liveStatus !== 'idle' ? ' · ' + layerState.liveStatus : ''))
            : 'IDLE',
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          'data-ag-we-pause-btn': '1',
          textContent: settings.paused ? '继续' : '暂停',
          disabled: !activeWp,
          onClick: () => actions.onPatchSettings?.({ paused: !settings.paused }),
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          textContent: '下一张',
          onClick: () => actions.onNextWallpaper?.(),
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          'data-ag-we-clear-btn': '1',
          textContent: '清除壁纸',
          disabled: !settings.activeId,
          onClick: () => actions.onSelectWallpaper?.(''),
        }),
      ]),
    ]));

    const controlsGrid = el('div', { className: 'ag-we-surface-grid' }, [
      makeSlider('透明度', 0, 100, 1, settings.wallpaperOpacity ?? 88, '%',
        (v) => actions.onPatchSettings?.({ wallpaperOpacity: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ wallpaperOpacity: v }, { liveCommit: true })),
      makeSlider('壁纸模糊', 0, 30, 1, settings.wallpaperBlur ?? 0, 'px',
        (v) => actions.onPatchSettings?.({ wallpaperBlur: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ wallpaperBlur: v }, { liveCommit: true })),
      makeSlider('明暗遮罩', -85, 85, 1, settings.wallpaperDim ?? 0, formatDimLabel,
        (v) => actions.onPatchSettings?.({ wallpaperDim: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ wallpaperDim: v }, { liveCommit: true })),
      makeSlider('音量', 0, 100, 1, settings.volume ?? 30, '%',
        (v) => actions.onPatchSettings?.({ volume: v, muted: v <= 0 }, { live: true }),
        (v) => actions.onPatchSettings?.({ volume: v, muted: v <= 0 }, { liveCommit: true })),
    ]);
    activeCard.appendChild(controlsGrid);

    const curDim = Math.round(Number(settings.wallpaperDim ?? 0));
    const curDimMode = settings.wallpaperDimMode === 'overlay' ? 'overlay' : 'optical';
    activeCard.appendChild(el('div', { className: 'ag-we-row' }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
        el('span', { className: 'ag-we-hint', textContent: '压暗方式:' }),
        ...[
          ['optical', '真降亮 (不发灰)'],
          ['overlay', '纯黑遮罩'],
        ].map(([modeId, modeLabel]) => el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(curDimMode === modeId),
          'data-ag-we-dim-mode': modeId,
          textContent: modeLabel,
          onClick: () => actions.onPatchSettings?.({ wallpaperDimMode: modeId }),
        })),
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
        el('span', { className: 'ag-we-hint', textContent: '快捷:' }),
        ...[
          [-30, '压暗 -30%'],
          [0, '原图 0%'],
          [25, '柔白 +25%'],
        ].map(([presetVal, presetLabel]) => el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(curDim === presetVal),
          'data-ag-we-dim-preset': String(presetVal),
          textContent: presetLabel,
          onClick: () => actions.onPatchSettings?.({ wallpaperDim: presetVal }),
        })),
      ]),
    ]));

    const fitSel = el('select', {
      className: 'ag-we-select',
      onChange: (e) => actions.onPatchSettings?.({ wallpaperFit: e.target.value }),
    }, FIT_VALUES.map((v) => {
      const o = el('option', { value: v, textContent: '适配: ' + v });
      if (settings.wallpaperFit === v) o.selected = true;
      return o;
    }));

    const filterSel = el('select', {
      className: 'ag-we-select',
      onChange: (e) => actions.onPatchSettings?.({ wallpaperFilter: e.target.value }),
    }, FILTER_VALUES.map((v) => {
      const o = el('option', { value: v, textContent: '滤镜: ' + v });
      if (settings.wallpaperFilter === v) o.selected = true;
      return o;
    }));

    const fpsSel = el('select', {
      className: 'ag-we-select',
      onChange: (e) => actions.onPatchSettings?.({ sceneFps: Number(e.target.value) }),
    }, [15, 30, 60].map((v) => {
      const o = el('option', { value: String(v), textContent: 'Live FPS: ' + v });
      if (Number(settings.sceneFps) === v) o.selected = true;
      return o;
    }));

    activeCard.appendChild(el('div', { className: 'ag-we-row' }, [
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [fitSel, filterSel, fpsSel]),
      el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, [
        makeSwitch('Scene 实时渲染', settings.sceneLive !== false, (v) => actions.onPatchSettings?.({ sceneLive: v })),
        makeSwitch('静音', Boolean(settings.muted), (v) => actions.onPatchSettings?.({ muted: v })),
        makeSwitch('失焦暂停', settings.pauseOnBlur !== false, (v) => actions.onPatchSettings?.({ pauseOnBlur: v })),
        makeSwitch('隐藏暂停', settings.pauseOnHidden !== false, (v) => actions.onPatchSettings?.({ pauseOnHidden: v })),
      ]),
    ]));

    // Smart power saver row (Feature 7)
    const curIdleMin = Number(settings.idlePauseMin) || 0;
    const batModeSel = el('select', {
      className: 'ag-we-select',
      'data-ag-we-battery-mode': '1',
      disabled: settings.batterySaverEnabled === false,
      onChange: (e) => actions.onPatchSettings?.({ batterySaverMode: e.target.value }),
    }, [
      ['throttle', '电池供电降帧 (15fps)'],
      ['pause', '电池供电暂停动画'],
    ].map(([v, lbl]) => {
      const o = el('option', { value: v, textContent: lbl });
      if ((settings.batterySaverMode || 'throttle') === v) o.selected = true;
      return o;
    }));
    const powerMode = layerState.powerMode || 'normal';
    const powerBadgeLabel = powerMode === 'battery-paused'
      ? '电池省电已暂停'
      : powerMode === 'battery-throttle'
        ? '电池省电降帧中'
        : powerMode === 'idle-paused'
          ? '空闲已自动暂停'
          : '';

    activeCard.appendChild(el('div', {
      className: 'ag-we-row',
      style: { borderTop: '1px solid var(--ag-we-border)', paddingTop: '8px' },
    }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, [
        makeSwitch('智能电池节能', settings.batterySaverEnabled !== false, (v) => actions.onPatchSettings?.({ batterySaverEnabled: v })),
        batModeSel,
        ...(powerBadgeLabel ? [el('span', { className: 'ag-we-badge', 'data-tone': 'warn', textContent: powerBadgeLabel })] : []),
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
        el('span', { className: 'ag-we-hint', textContent: '空闲自动暂停:' }),
        ...[
          [0, '关闭'],
          [3, '3分钟'],
          [5, '5分钟'],
          [10, '10分钟'],
        ].map(([mins, lbl]) => el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(curIdleMin === mins),
          'data-ag-we-idle-min': String(mins),
          textContent: lbl,
          onClick: () => actions.onPatchSettings?.({ idlePauseMin: mins }),
        })),
      ]),
    ]));

    // Per-wallpaper visual override memory (Feature 2)
    const ovMap = settings.perWallpaperOverrides && typeof settings.perWallpaperOverrides === 'object' ? settings.perWallpaperOverrides : {};
    const hasCurOv = Boolean(activeWp && ovMap[activeWp.id]);
    const ovCount = Object.keys(ovMap).length;
    activeCard.appendChild(el('div', {
      className: 'ag-we-row',
      style: { borderTop: '1px solid var(--ag-we-border)', paddingTop: '8px' },
    }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, [
        makeSwitch('按壁纸记住专属调参', Boolean(settings.perWallpaperEnabled), (v) => actions.onPatchSettings?.({ perWallpaperEnabled: v })),
        el('span', {
          className: 'ag-we-badge',
          'data-tone': hasCurOv ? 'ok' : 'off',
          textContent: hasCurOv ? ('当前壁纸已记忆 · 共 ' + ovCount + ' 项') : ('已记忆 ' + ovCount + ' 张壁纸'),
        }),
      ]),
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          'data-ag-we-save-wp-ov': '1',
          disabled: !activeWp,
          textContent: '记住当前壁纸参数',
          onClick: () => actions.onSaveCurrentWallpaperOverride?.(),
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          disabled: !hasCurOv,
          textContent: '清除当前记忆',
          onClick: () => actions.onClearCurrentWallpaperOverride?.(),
        }),
      ]),
    ]));
    panel.appendChild(activeCard);

    // 2. Dynamic WE userPropDefs editor
    if (activeWp && (activeWp.type === 'scene' || activeWp.type === 'web')) {
      panel.appendChild(buildUserPropsPanel(activeWp));
    }

    // 3. Auto-Rotation settings
    const rotCard = el('div', { className: 'ag-we-card' });
    const intervalInput = el('input', {
      type: 'number',
      className: 'ag-we-input',
      min: '1',
      max: '1440',
      value: String(settings.rotationIntervalMin ?? 15),
      style: { width: '76px' },
      onChange: (e) => actions.onPatchSettings?.({ rotationIntervalMin: Number(e.target.value) || 15 }),
    });
    const orderSel = el('select', {
      className: 'ag-we-select',
      onChange: (e) => actions.onPatchSettings?.({ rotationOrder: e.target.value }),
    }, [
      ['shuffle', '随机轮换'],
      ['sequential', '顺序轮换'],
    ].map(([val, lbl]) => {
      const o = el('option', { value: val, textContent: lbl });
      if (settings.rotationOrder === val) o.selected = true;
      return o;
    }));
    const scopeSel = el('select', {
      className: 'ag-we-select',
      onChange: (e) => actions.onPatchSettings?.({ rotationScope: e.target.value }),
    }, [
      ['visible', '全部可见'],
      ['filtered', '当前筛选'],
      ['favorites', '仅收藏'],
    ].map(([val, lbl]) => {
      const o = el('option', { value: val, textContent: lbl });
      if (settings.rotationScope === val) o.selected = true;
      return o;
    }));

    rotCard.appendChild(el('div', { className: 'ag-we-row' }, [
      makeSwitch('自动轮换壁纸', Boolean(settings.rotationEnabled), (v) => actions.onPatchSettings?.({ rotationEnabled: v })),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, [
        el('span', { className: 'ag-we-hint', textContent: '间隔(分钟)' }),
        intervalInput,
        orderSel,
        scopeSel,
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          textContent: '立即切换',
          onClick: () => actions.onNextWallpaper?.(),
        }),
      ]),
    ]));
    panel.appendChild(rotCard);

    // 4. Library Filters & Grid
    const libCard = el('div', { className: 'ag-we-card' });
    const searchInput = el('input', {
      type: 'search',
      className: 'ag-we-input',
      placeholder: '搜索壁纸标题或 ID…',
      value: searchQuery,
      'data-ag-we-search': '1',
      style: { flex: '1 1 200px' },
      onInput: (e) => {
        searchQuery = e.target.value;
        if (searchTimer) {
          try { clearTimeout(searchTimer); } catch {}
          searchTimer = 0;
        }
        if ((inventory.wallpapers?.length || 0) <= 60) {
          updateGridOnly();
        } else {
          searchTimer = setTimeout(() => {
            searchTimer = 0;
            if (!destroyed) updateGridOnly();
          }, 100);
        }
      },
    });

    const sourceSel = el('select', {
      className: 'ag-we-select',
      'data-ag-we-filter-source': '1',
      onChange: (e) => actions.onPatchSettings?.({ filterSource: e.target.value }),
    }, SOURCE_VALUES.map((src) => {
      const labels = { all: '来源: 全部', workshop: 'Steam 创意工坊', builtin: 'WE 内置', custom: '自定义目录', upload: '本地上传' };
      const o = el('option', { value: src, textContent: labels[src] || src });
      if (settings.filterSource === src) o.selected = true;
      return o;
    }));

    const visSel = el('select', {
      className: 'ag-we-select',
      'data-ag-we-filter-vis': '1',
      onChange: (e) => actions.onPatchSettings?.({ filterVisibility: e.target.value }),
    }, [
      ['visible', '显示: 未隐藏'],
      ['hidden', '显示: 已隐藏'],
      ['all', '显示: 全部'],
    ].map(([v, lbl]) => {
      const o = el('option', { value: v, textContent: lbl });
      if (settings.filterVisibility === v) o.selected = true;
      return o;
    }));

    const restoreAllBtn = el('button', {
      type: 'button',
      className: 'ag-we-btn ag-we-btn--sm',
      'data-ag-we-restore-all': '1',
      textContent: '恢复全部隐藏',
      disabled: !Array.isArray(settings.hiddenIds) || settings.hiddenIds.length === 0,
      onClick: () => actions.onRestoreWallpaper?.('', true),
    });

    const typeChips = TYPE_VALUES.map((t) => {
      const active = Array.isArray(settings.filterTypes) ? settings.filterTypes.includes(t) : true;
      return el('button', {
        type: 'button',
        className: 'ag-we-chip',
        'aria-pressed': String(active),
        'data-ag-we-filter-type': t,
        textContent: t.toUpperCase(),
        onClick: () => {
          const cur = new Set(Array.isArray(settings.filterTypes) ? settings.filterTypes : TYPE_VALUES);
          if (cur.has(t)) {
            if (cur.size > 1) cur.delete(t);
          } else {
            cur.add(t);
          }
          actions.onPatchSettings?.({ filterTypes: TYPE_VALUES.filter((x) => cur.has(x)) });
        },
      });
    });

    const ratingChips = RATING_VALUES.map((r) => {
      const active = Array.isArray(settings.filterRatings) ? settings.filterRatings.includes(r) : true;
      const lbls = { everyone: '全年龄', pg13: 'PG-13', mature: '成人', unrated: '未分级' };
      return el('button', {
        type: 'button',
        className: 'ag-we-chip',
        'aria-pressed': String(active),
        'data-ag-we-filter-rating': r,
        textContent: lbls[r] || r,
        onClick: () => {
          const cur = new Set(Array.isArray(settings.filterRatings) ? settings.filterRatings : RATING_VALUES);
          if (cur.has(r)) {
            if (cur.size > 1) cur.delete(r);
          } else {
            cur.add(r);
          }
          actions.onPatchSettings?.({ filterRatings: RATING_VALUES.filter((x) => cur.has(x)) });
        },
      });
    });

    const gridEl = el('div', { className: 'ag-we-grid', 'data-ag-we-grid': '1' });

    function disconnectGridObserver() {
      if (gridObserver) {
        try { gridObserver.disconnect(); } catch {}
        gridObserver = null;
      }
    }

    function buildWallpaperCard(wp, hiddenSet, favSet) {
      const isCurrent = settings.activeId === wp.id;
      const isHidden = hiddenSet.has(wp.id);
      const isFav = favSet.has(wp.id);
      const previewSrc = resolveUrl(wp.previewUrl || wp.preview || (wp.type === 'image' ? wp.mediaUrl : ''));

      const thumb = el('div', { className: 'ag-we-wp-thumb' }, [
        previewSrc
          ? el('img', { src: previewSrc, alt: wp.title || wp.id, loading: 'lazy', decoding: 'async' })
          : el('div', {
              style: { width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: 'var(--ag-we-muted)' },
              textContent: wp.type.toUpperCase(),
            }),
        el('div', { className: 'ag-we-wp-badges' }, [
          el('span', { className: 'ag-we-wp-tag', textContent: wp.type }),
          el('span', { className: 'ag-we-wp-tag', textContent: wp.source || 'local' }),
        ]),
      ]);

      return el('div', {
        className: 'ag-we-wp-card',
        'data-ag-we-card': wp.id,
        'data-active': isCurrent ? '1' : '0',
        onClick: () => actions.onSelectWallpaper?.(wp.id),
      }, [
        thumb,
        el('div', { className: 'ag-we-wp-body' }, [
          el('div', { className: 'ag-we-wp-name', textContent: wp.title || wp.id, title: wp.title || wp.id }),
          el('div', { className: 'ag-we-wp-acts' }, [
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm' + (isCurrent ? ' ag-we-btn--primary' : ''),
              'data-ag-we-apply-btn': wp.id,
              textContent: isCurrent ? '使用中' : '应用',
              onClick: (e) => {
                e?.stopPropagation?.();
                actions.onSelectWallpaper?.(wp.id);
              },
            }),
            el('div', { style: { display: 'flex', gap: '4px' } }, [
              el('button', {
                type: 'button',
                className: 'ag-we-btn ag-we-btn--sm',
                'data-ag-we-fav-btn': wp.id,
                title: isFav ? '取消收藏' : '收藏',
                textContent: isFav ? '★' : '☆',
                onClick: (e) => {
                  e?.stopPropagation?.();
                  actions.onToggleFavorite?.(wp.id);
                },
              }),
              el('button', {
                type: 'button',
                className: 'ag-we-btn ag-we-btn--sm',
                'data-ag-we-hide-btn': wp.id,
                textContent: isHidden ? '恢复' : '隐藏',
                onClick: (e) => {
                  e?.stopPropagation?.();
                  if (isHidden) actions.onRestoreWallpaper?.(wp.id, false);
                  else actions.onHideWallpaper?.(wp.id);
                },
              }),
            ]),
          ]),
        ]),
      ]);
    }

    function updateGridOnly() {
      disconnectGridObserver();
      clearChildren(gridEl);
      const filtered = filterWallpapers(inventory.wallpapers, settings, searchQuery);
      if (filtered.length === 0) {
        gridEl.appendChild(el('div', {
          className: 'ag-we-hint',
          style: { gridColumn: '1 / -1', padding: '18px', textAlign: 'center' },
          textContent: '当前筛选条件下没有壁纸。',
        }));
        return;
      }

      const hiddenSet = new Set(Array.isArray(settings.hiddenIds) ? settings.hiddenIds : []);
      const favSet = new Set(Array.isArray(settings.favoriteIds) ? settings.favoriteIds : []);
      let renderedCount = 0;
      let moreFooter = null;

      const appendBatch = (count) => {
        if (renderedCount >= filtered.length) return;
        const nextEnd = Math.min(filtered.length, renderedCount + count);
        const frag = typeof doc.createDocumentFragment === 'function' ? doc.createDocumentFragment() : null;
        for (let i = renderedCount; i < nextEnd; i++) {
          const card = buildWallpaperCard(filtered[i], hiddenSet, favSet);
          if (frag) frag.appendChild(card);
          else if (moreFooter && moreFooter.parentElement === gridEl) gridEl.insertBefore(card, moreFooter);
          else gridEl.appendChild(card);
        }
        renderedCount = nextEnd;
        if (frag) {
          if (moreFooter && moreFooter.parentElement === gridEl) gridEl.insertBefore(frag, moreFooter);
          else gridEl.appendChild(frag);
        }
        syncFooter();
      };

      const syncFooter = () => {
        if (renderedCount >= filtered.length) {
          disconnectGridObserver();
          if (moreFooter) {
            try { moreFooter.remove(); } catch {}
            moreFooter = null;
          }
          return;
        }
        if (!moreFooter) {
          moreFooter = el('div', { className: 'ag-we-grid-more' }, [
            el('span', { className: 'ag-we-hint', 'data-ag-we-more-count': '1' }),
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm',
              textContent: '加载更多',
              onClick: () => appendBatch(GRID_BATCH_SIZE),
            }),
          ]);
          gridEl.appendChild(moreFooter);
          const IO = win.IntersectionObserver || (typeof IntersectionObserver === 'function' ? IntersectionObserver : null);
          const scrollRoot = modalEl && modalEl.querySelector ? modalEl.querySelector('.ag-we-modal-body') : null;
          if (IO && scrollRoot) {
            try {
              gridObserver = new IO((entries) => {
                if (entries && entries.some((en) => en.isIntersecting)) {
                  appendBatch(GRID_BATCH_SIZE);
                }
              }, { root: scrollRoot, rootMargin: '320px 0px' });
              gridObserver.observe(moreFooter);
            } catch {
              gridObserver = null;
            }
          }
        }
        const countEl = moreFooter.querySelector ? moreFooter.querySelector('[data-ag-we-more-count="1"]') : null;
        if (countEl) {
          countEl.textContent = '已显示 ' + renderedCount + ' / ' + filtered.length;
        }
      };

      appendBatch(GRID_BATCH_SIZE);
    }

    libCard.appendChild(el('div', { className: 'ag-we-row' }, [searchInput, sourceSel, visSel, restoreAllBtn]));
    libCard.appendChild(el('div', { className: 'ag-we-row' }, [
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } }, [
        el('span', { className: 'ag-we-hint', textContent: '类型:' }),
        ...typeChips,
      ]),
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } }, [
        el('span', { className: 'ag-we-hint', textContent: '分级:' }),
        ...ratingChips,
      ]),
    ]));
    updateGridOnly();
    libCard.appendChild(gridEl);
    panel.appendChild(libCard);
    return panel;
  }

  function buildGlassTab() {
    const panel = el('div', { className: 'ag-we-tabpanel', 'data-ag-we-panel': 'glass' });
    const glassOn = Boolean(glassStatus && glassStatus.enabled);

    const statusCard = el('div', { className: 'ag-we-card' }, [
      el('div', { className: 'ag-we-card-title' }, [
        el('span', { textContent: '液态玻璃子包状态 (wallpaper-engine-glass)' }),
        el('span', {
          className: 'ag-we-badge',
          'data-ag-we-glass-badge': '1',
          'data-tone': glassOn ? 'ok' : 'warn',
          textContent: glassOn
            ? ('已启用 (v' + (glassStatus.version || '1.0.0') + ')')
            : '已在插件管理器中停用',
        }),
      ]),
      el('div', {
        className: 'ag-we-hint',
        textContent: glassOn
          ? '液态玻璃子包正在运行，将对设置窗口、对话区与侧栏应用可调磨砂玻璃。'
          : '当前已停用液态玻璃子包：主程序仅保持对话/内容区壁纸透出，侧栏、弹窗与消息气泡完全保持 Antigravity 原生外观。',
      }),
    ]);
    panel.appendChild(statusCard);

    // Presets & Global Glass
    const globalCard = el('div', { className: 'ag-we-card' });
    const presetBtns = Object.values(GLASS_PRESETS || {}).map((preset) => el('button', {
      type: 'button',
      className: 'ag-we-chip',
      'aria-pressed': String(settings.glassPreset === preset.id),
      'data-ag-we-glass-preset': preset.id,
      textContent: preset.label || preset.id,
      onClick: () => {
        actions.onPatchSettings?.({
          glassPreset: preset.id,
          glassColorLight: preset.glassColorLight,
          glassColorDark: preset.glassColorDark,
          glassTransparency: preset.glassTransparency,
          glassBlur: preset.glassBlur,
          glassBorderAlpha: preset.glassBorderAlpha,
          glassFidelity: preset.glassFidelity,
        });
      },
    }));

    globalCard.appendChild(el('div', { className: 'ag-we-card-title' }, [
      el('span', { textContent: '全局液态玻璃预设与参数' }),
      el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' } }, [
        makeSwitch('快捷键 (Ctrl+Alt+P/N/W/M)', settings.shortcutsEnabled !== false, (v) => actions.onPatchSettings?.({ shortcutsEnabled: v })),
        makeSwitch('显示右下角悬浮按钮', settings.showQuickButton !== false, (v) => actions.onPatchSettings?.({ showQuickButton: v })),
      ]),
    ]));

    const curWindowMode = settings.glassWindowMode === 'framed' ? 'framed' : 'fullbleed';
    const windowModeWrap = el('div', {
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        paddingBottom: '10px',
        borderBottom: '1px solid var(--ag-we-border)',
      },
    }, [
      el('div', { className: 'ag-we-row' }, [
        el('span', { className: 'ag-we-label', textContent: '窗口通透模式' }),
        el('span', {
          className: 'ag-we-badge',
          'data-ag-we-window-mode-badge': '1',
          textContent: curWindowMode === 'framed' ? '透明对话窗 · 周围无缝毛玻璃' : '全窗通透',
        }),
      ]),
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
        el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(curWindowMode === 'fullbleed'),
          'data-ag-we-window-mode': 'fullbleed',
          textContent: '全窗通透（现有模式）',
          onClick: () => actions.onPatchSettings?.({ glassWindowMode: 'fullbleed' }),
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(curWindowMode === 'framed'),
          'data-ag-we-window-mode': 'framed',
          textContent: '透明对话窗 · 周围毛玻璃',
          onClick: () => actions.onPatchSettings?.({ glassWindowMode: 'framed' }),
        }),
      ]),
      el('div', {
        className: 'ag-we-hint',
        textContent: curWindowMode === 'framed'
          ? '仅中间圆角对话窗完全透明无模糊透出壁纸；顶栏、标题栏与左右侧栏融为一体无缝毛玻璃。'
          : '整个窗口背景通透，顶部标题栏透明，左右侧栏以独立毛玻璃悬浮卡片呈现。',
      }),
    ]);

    if (curWindowMode === 'framed') {
      const framedMode = settings.framedSurroundMode === 'custom' ? 'custom' : 'sync';
      const framedModeSel = el('select', {
        className: 'ag-we-select',
        'data-ag-we-framed-surround-mode': '1',
        onChange: (e) => actions.onPatchSettings?.({ framedSurroundMode: e.target.value }),
      }, [
        ['sync', '周围毛玻璃跟随全局 (sync)'],
        ['custom', '周围毛玻璃独立参数 (custom)'],
      ].map(([v, lbl]) => {
        const o = el('option', { value: v, textContent: lbl });
        if (framedMode === v) o.selected = true;
        return o;
      }));

      const framedPanel = el('div', {
        'data-ag-we-framed-controls': '1',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '10px 12px',
          borderRadius: '10px',
          border: '1px solid var(--ag-we-border)',
          background: 'var(--ag-we-surface)',
        },
      }, [
        el('div', { className: 'ag-we-row' }, [
          el('span', { className: 'ag-we-label', textContent: '透明对话窗专属调节' }),
          framedModeSel,
        ]),
      ]);

      if (framedMode === 'custom') {
        framedPanel.appendChild(el('div', { className: 'ag-we-surface-grid' }, [
          makeSlider('周围外框透明度', 0, 100, 1, settings.framedSurroundTransparency ?? 42, '%',
            (v) => actions.onPatchSettings?.({ framedSurroundTransparency: v }, { live: true }),
            (v) => actions.onPatchSettings?.({ framedSurroundTransparency: v }, { liveCommit: true })),
          makeSlider('周围外框模糊', 0, 40, 1, settings.framedSurroundBlur ?? 20, 'px',
            (v) => actions.onPatchSettings?.({ framedSurroundBlur: v }, { live: true }),
            (v) => actions.onPatchSettings?.({ framedSurroundBlur: v }, { liveCommit: true })),
        ]));
        framedPanel.appendChild(el('div', { className: 'ag-we-row' }, [
          el('span', { className: 'ag-we-hint', textContent: '周围外框独立色调' }),
          el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
            el('input', {
              type: 'color',
              className: 'ag-we-color',
              'data-ag-we-framed-color': '1',
              value: settings.framedSurroundColor || settings.glassColorDark || '#111827',
              onPointerDown: () => { isDraggingControl = true; },
              onInput: (e) => actions.onPatchSettings?.({ framedSurroundColor: e.target.value }, { live: true }),
              onChange: (e) => { isDraggingControl = false; actions.onPatchSettings?.({ framedSurroundColor: e.target.value }, { liveCommit: true }); },
            }),
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm',
              textContent: '跟随',
              disabled: !settings.framedSurroundColor,
              onClick: () => actions.onPatchSettings?.({ framedSurroundColor: '' }),
            }),
          ]),
        ]));
      }

      framedPanel.appendChild(el('div', { className: 'ag-we-surface-grid' }, [
        makeSlider('对话窗圆角', 0, 24, 1, settings.framedWindowRadius ?? 12, 'px',
          (v) => actions.onPatchSettings?.({ framedWindowRadius: v }, { live: true }),
          (v) => actions.onPatchSettings?.({ framedWindowRadius: v }, { liveCommit: true })),
        makeSlider('周围外框边距', 0, 20, 1, settings.framedWindowGap ?? 8, 'px',
          (v) => actions.onPatchSettings?.({ framedWindowGap: v }, { live: true }),
          (v) => actions.onPatchSettings?.({ framedWindowGap: v }, { liveCommit: true })),
      ]));

      const textShadowOn = settings.framedTextShadow !== false;
      framedPanel.appendChild(el('div', {
        style: {
          borderTop: '1px solid var(--ag-we-border)',
          paddingTop: '8px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
        },
      }, [
        el('div', { className: 'ag-we-row' }, [
          makeSwitch('对话窗纯文字可读性保护（柔和文字阴影）', textShadowOn, (v) => actions.onPatchSettings?.({ framedTextShadow: v })),
          el('span', {
            className: 'ag-we-badge',
            'data-tone': textShadowOn ? 'ok' : 'off',
            textContent: textShadowOn ? '已开启' : '已关闭',
          }),
        ]),
        ...(textShadowOn ? [
          makeSlider('文字阴影强度', 0, 100, 1, settings.framedTextShadowStrength ?? 55, '%',
            (v) => actions.onPatchSettings?.({ framedTextShadowStrength: v }, { live: true }),
            (v) => actions.onPatchSettings?.({ framedTextShadowStrength: v }, { liveCommit: true })),
        ] : []),
        el('div', {
          className: 'ag-we-hint',
          textContent: '仅对无卡片/气泡包裹的对话正文添加极轻微光晕阴影，不增加任何背景遮罩或模糊，提升复杂壁纸下的文字清晰度。',
        }),
      ]));

      windowModeWrap.appendChild(framedPanel);
    }

    globalCard.appendChild(windowModeWrap);

    globalCard.appendChild(el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, presetBtns));

    // Auto-Tint row (Feature 4)
    const autoTintOn = Boolean(settings.glassAutoTint);
    const hasExtractedTint = Boolean(autoTintOn && autoTintState && autoTintState.dominant);
    globalCard.appendChild(el('div', { className: 'ag-we-row' }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, [
        makeSwitch('壁纸自适应釉色 (Auto-Tint)', autoTintOn, (v) => actions.onPatchSettings?.({ glassAutoTint: v }), 'data-ag-we-auto-tint'),
        ...(hasExtractedTint ? [
          el('span', {
            className: 'ag-we-badge',
            'data-tone': 'ok',
            style: { gap: '6px' },
          }, [
            el('span', {
              style: {
                display: 'inline-block',
                width: '10px',
                height: '10px',
                borderRadius: '999px',
                background: autoTintState.dominant,
                border: '1px solid rgba(255,255,255,0.45)',
              },
            }),
            el('span', { textContent: '已取色 ' + autoTintState.dominant }),
          ]),
        ] : [
          el('span', {
            className: 'ag-we-hint',
            textContent: autoTintOn ? '切换壁纸时自动从封面提取和谐主色调作为深/浅釉色。' : '关闭时使用下方手动釉色。',
          }),
        ]),
      ]),
    ]));

    const colorRow = el('div', { className: 'ag-we-row' }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
        el('span', { className: 'ag-we-label', textContent: '浅色主题釉色' }),
        el('input', {
          type: 'color',
          className: 'ag-we-color',
          value: settings.glassColorLight || '#ffffff',
          onPointerDown: () => { isDraggingControl = true; },
          onInput: (e) => actions.onPatchSettings?.({ glassPreset: 'custom', glassColorLight: e.target.value }, { live: true }),
          onChange: (e) => { isDraggingControl = false; actions.onPatchSettings?.({ glassPreset: 'custom', glassColorLight: e.target.value }, { liveCommit: true }); },
        }),
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
        el('span', { className: 'ag-we-label', textContent: '深色主题釉色' }),
        el('input', {
          type: 'color',
          className: 'ag-we-color',
          value: settings.glassColorDark || '#111827',
          onPointerDown: () => { isDraggingControl = true; },
          onInput: (e) => actions.onPatchSettings?.({ glassPreset: 'custom', glassColorDark: e.target.value }, { live: true }),
          onChange: (e) => { isDraggingControl = false; actions.onPatchSettings?.({ glassPreset: 'custom', glassColorDark: e.target.value }, { liveCommit: true }); },
        }),
      ]),
    ]);
    globalCard.appendChild(colorRow);

    globalCard.appendChild(el('div', { className: 'ag-we-surface-grid' }, [
      makeSlider('透明度', 0, 100, 1, settings.glassTransparency ?? 45, '%',
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassTransparency: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassTransparency: v }, { liveCommit: true })),
      makeSlider('磨砂模糊', 0, 40, 1, settings.glassBlur ?? 18, 'px',
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassBlur: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassBlur: v }, { liveCommit: true })),
      makeSlider('高光边框强度', 0, 100, 1, settings.glassBorderAlpha ?? 32, '%',
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassBorderAlpha: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassBorderAlpha: v }, { liveCommit: true })),
      makeSlider('文字可读性保真度', 0, 100, 1, settings.glassFidelity ?? 85, '%',
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassFidelity: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ glassPreset: 'custom', glassFidelity: v }, { liveCommit: true })),
    ]));

    globalCard.appendChild(el('div', { className: 'ag-we-row' }, [
      makeSwitch('左侧栏玻璃开关', settings.leftSidebarGlass !== false, (v) => actions.onPatchSettings?.({ leftSidebarGlass: v })),
      makeSwitch('右侧栏玻璃开关', settings.rightSidebarGlass !== false, (v) => actions.onPatchSettings?.({ rightSidebarGlass: v })),
    ]));
    panel.appendChild(globalCard);

    // Saved Theme Profiles & JSON Import/Export Card (Feature 2)
    const profilesCard = el('div', { className: 'ag-we-card', 'data-ag-we-profiles-card': '1' });
    const importInput = el('input', {
      type: 'file',
      accept: '.json,application/json',
      style: { display: 'none' },
      onChange: (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const ReaderCtor = win.FileReader || (typeof FileReader === 'function' ? FileReader : null);
        if (ReaderCtor) {
          const reader = new ReaderCtor();
          reader.onload = () => {
            actions.onImportConfig?.(String(reader.result || ''));
            e.target.value = '';
          };
          reader.readAsText(file);
        }
      },
    });
    const profNameInput = el('input', {
      type: 'text',
      className: 'ag-we-input',
      'data-ag-we-profile-name': '1',
      placeholder: '输入方案名称（如：夜间咖啡馆 / 樱花通透）',
      style: { flex: '1', minWidth: '180px' },
      onKeyDown: (e) => {
        if (e.key === 'Enter' && profNameInput.value.trim()) {
          actions.onSaveProfile?.(profNameInput.value.trim());
          profNameInput.value = '';
        }
      },
    });
    profilesCard.appendChild(el('div', { className: 'ag-we-card-title' }, [
      el('span', { textContent: '主题方案保存与配置导入导出' }),
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          'data-ag-we-export-json': '1',
          textContent: '导出配置 JSON',
          onClick: () => actions.onExportConfig?.(),
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          'data-ag-we-import-json': '1',
          textContent: '导入配置 JSON',
          onClick: () => importInput.click(),
        }),
        importInput,
      ]),
    ]));
    profilesCard.appendChild(el('div', { className: 'ag-we-row' }, [
      profNameInput,
      el('button', {
        type: 'button',
        className: 'ag-we-btn ag-we-btn--primary ag-we-btn--sm',
        'data-ag-we-save-profile': '1',
        textContent: '保存当前为方案',
        onClick: () => {
          const name = profNameInput.value.trim() || ('方案 ' + ((settings.savedProfiles || []).length + 1));
          actions.onSaveProfile?.(name);
          profNameInput.value = '';
        },
      }),
    ]));

    const profList = Array.isArray(settings.savedProfiles) ? settings.savedProfiles : [];
    if (profList.length === 0) {
      profilesCard.appendChild(el('div', {
        className: 'ag-we-hint',
        textContent: '暂无已保存方案。保存后可在此处或右下角「壁纸引擎」右键菜单中一键切换整套壁纸、玻璃与字体配置。',
      }));
    } else {
      const listEl = el('div', { className: 'ag-we-list' });
      for (const prof of profList) {
        const snapMode = prof.snapshot && prof.snapshot.glassWindowMode === 'framed' ? '透明对话窗' : '全窗通透';
        listEl.appendChild(el('div', { className: 'ag-we-list-item', 'data-ag-we-profile-item': prof.id }, [
          el('span', { className: 'ag-we-list-text', textContent: prof.name + ' · ' + snapMode }),
          el('div', { style: { display: 'flex', gap: '4px' } }, [
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm ag-we-btn--primary',
              textContent: '应用',
              onClick: () => actions.onApplyProfile?.(prof.id),
            }),
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm',
              textContent: '覆盖',
              onClick: () => actions.onSaveProfile?.(prof.name, prof.id),
            }),
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm ag-we-btn--danger',
              textContent: '删除',
              onClick: () => actions.onDeleteProfile?.(prof.id),
            }),
          ]),
        ]));
      }
      profilesCard.appendChild(listEl);
    }
    panel.appendChild(profilesCard);

    // Per-surface independent overrides
    const surfaces = [
      { id: 'settingsWindow', title: '设置窗', prefix: 'settingsWindow', hasFidelity: false },
      { id: 'conversation', title: '对话框', prefix: 'conversation', hasFidelity: true },
      { id: 'leftSidebar', title: '左侧栏', prefix: 'leftSidebar', hasFidelity: false },
      { id: 'rightSidebar', title: '右侧栏', prefix: 'rightSidebar', hasFidelity: false },
    ];
    const modeMap = settings.glassMode || {};

    const buildSidebarCornerSection = (sideId) => {
      const radiusKey = sideId + 'Radius';
      const cornersKey = sideId + 'Corners';
      const defaultCorners = sideId === 'leftSidebar'
        ? { tl: 0, tr: 8, br: 8, bl: 0 }
        : { tl: 8, tr: 0, br: 0, bl: 8 };
      const clampR = (val, fb) => {
        const n = Number(val);
        return Number.isFinite(n) ? Math.max(0, Math.min(28, Math.round(n))) : fb;
      };
      const readLiveState = () => {
        const curRadius = clampR(settings[radiusKey], 8);
        const rawC = settings[cornersKey] && typeof settings[cornersKey] === 'object' ? settings[cornersKey] : defaultCorners;
        const curCorners = {
          tl: clampR(rawC.tl, defaultCorners.tl),
          tr: clampR(rawC.tr, defaultCorners.tr),
          br: clampR(rawC.br, defaultCorners.br),
          bl: clampR(rawC.bl, defaultCorners.bl),
        };
        return { curRadius, curCorners };
      };
      const { curRadius, curCorners } = readLiveState();
      const allZero = curCorners.tl === 0 && curCorners.tr === 0 && curCorners.br === 0 && curCorners.bl === 0;
      const allPosSame = !allZero && curCorners.tl > 0 && curCorners.tl === curCorners.tr && curCorners.tr === curCorners.br && curCorners.br === curCorners.bl;
      const isInnerPattern = sideId === 'leftSidebar'
        ? (curCorners.tl === 0 && curCorners.bl === 0 && curCorners.tr > 0 && curCorners.tr === curCorners.br)
        : (curCorners.tr === 0 && curCorners.br === 0 && curCorners.tl > 0 && curCorners.tl === curCorners.bl);
      const refRadius = curRadius > 0 ? curRadius : 8;

      const wrap = el('div', {
        style: {
          borderTop: '1px solid var(--ag-we-border)',
          paddingTop: '8px',
          marginTop: '4px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        },
      });

      const summaryBadge = el('span', {
        className: 'ag-we-badge',
        'data-ag-we-corner-summary': sideId,
        textContent: `${curCorners.tl} / ${curCorners.tr} / ${curCorners.br} / ${curCorners.bl} px`,
      });
      wrap.appendChild(el('div', { className: 'ag-we-row' }, [
        el('span', { className: 'ag-we-label', textContent: '圆角设置' }),
        summaryBadge,
      ]));

      const cornerToggleEls = {};
      const cornerInputEls = {};
      const syncCornerDomInPlace = (nextCorners) => {
        summaryBadge.textContent = `${nextCorners.tl} / ${nextCorners.tr} / ${nextCorners.br} / ${nextCorners.bl} px`;
        for (const ck of ['tl', 'tr', 'br', 'bl']) {
          const val = nextCorners[ck];
          if (cornerToggleEls[ck]) {
            cornerToggleEls[ck].setAttribute('aria-pressed', String(val > 0));
          }
          if (cornerInputEls[ck] && doc?.activeElement !== cornerInputEls[ck]) {
            cornerInputEls[ck].value = String(val);
          }
        }
      };

      wrap.appendChild(el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
        el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(allZero),
          'data-ag-we-corner-preset': `${sideId}:square`,
          textContent: '全部直角',
          onClick: () => actions.onPatchSettings?.({ [cornersKey]: { tl: 0, tr: 0, br: 0, bl: 0 } }),
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(isInnerPattern),
          'data-ag-we-corner-preset': `${sideId}:inner`,
          textContent: '内侧圆角',
          onClick: () => {
            const live = readLiveState();
            const r = live.curRadius > 0 ? live.curRadius : 8;
            actions.onPatchSettings?.({
              [radiusKey]: r,
              [cornersKey]: sideId === 'leftSidebar'
                ? { tl: 0, tr: r, br: r, bl: 0 }
                : { tl: r, tr: 0, br: 0, bl: r },
            });
          },
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(allPosSame),
          'data-ag-we-corner-preset': `${sideId}:all`,
          textContent: '全部圆角',
          onClick: () => {
            const live = readLiveState();
            const r = live.curRadius > 0 ? live.curRadius : 8;
            actions.onPatchSettings?.({
              [radiusKey]: r,
              [cornersKey]: { tl: r, tr: r, br: r, bl: r },
            });
          },
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-chip',
          'aria-pressed': String(!allZero && curRadius === 8 && [curCorners.tl, curCorners.tr, curCorners.br, curCorners.bl].every((v) => v === 0 || v === 8)),
          'data-ag-we-corner-preset': `${sideId}:win11`,
          textContent: '系统 8px',
          onClick: () => {
            const { curCorners: liveC } = readLiveState();
            const liveZero = liveC.tl === 0 && liveC.tr === 0 && liveC.br === 0 && liveC.bl === 0;
            const nextC = liveZero
              ? { tl: 8, tr: 8, br: 8, bl: 8 }
              : {
                  tl: liveC.tl > 0 ? 8 : 0,
                  tr: liveC.tr > 0 ? 8 : 0,
                  br: liveC.br > 0 ? 8 : 0,
                  bl: liveC.bl > 0 ? 8 : 0,
                };
            actions.onPatchSettings?.({ [radiusKey]: 8, [cornersKey]: nextC });
          },
        }),
      ]));

      let dragBaseCorners = null;
      const applyRadiusToCorners = (v, isCommit) => {
        if (!dragBaseCorners) {
          dragBaseCorners = readLiveState().curCorners;
        }
        const base = dragBaseCorners;
        const baseZero = base.tl === 0 && base.tr === 0 && base.br === 0 && base.bl === 0;
        const nextR = clampR(v, 8);
        let nextC;
        if (nextR === 0) {
          nextC = { tl: 0, tr: 0, br: 0, bl: 0 };
        } else if (baseZero) {
          nextC = sideId === 'leftSidebar'
            ? { tl: 0, tr: nextR, br: nextR, bl: 0 }
            : { tl: nextR, tr: 0, br: 0, bl: nextR };
        } else {
          nextC = {
            tl: base.tl > 0 ? nextR : 0,
            tr: base.tr > 0 ? nextR : 0,
            br: base.br > 0 ? nextR : 0,
            bl: base.bl > 0 ? nextR : 0,
          };
        }
        syncCornerDomInPlace(nextC);
        if (isCommit) {
          dragBaseCorners = null;
          actions.onPatchSettings?.({ [radiusKey]: nextR, [cornersKey]: nextC });
        } else {
          actions.onPatchSettings?.({ [radiusKey]: nextR, [cornersKey]: nextC }, { live: true });
        }
      };

      wrap.appendChild(makeSlider(
        '圆角半径 (Win11 默认 8px)',
        0,
        28,
        1,
        curRadius,
        'px',
        (v) => applyRadiusToCorners(v, false),
        (v) => applyRadiusToCorners(v, true),
      ));

      const cornerGrid = el('div', {
        style: {
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: '6px',
        },
      });
      const cornerDefs = [
        ['tl', '左上'],
        ['tr', '右上'],
        ['bl', '左下'],
        ['br', '右下'],
      ];
      for (const [ck, label] of cornerDefs) {
        const val = curCorners[ck];
        const toggleEl = el('button', {
          type: 'button',
          className: 'ag-we-chip',
          title: '点击切换圆角 / 直角',
          'aria-pressed': String(val > 0),
          'data-ag-we-corner-toggle': `${sideId}:${ck}`,
          textContent: label,
          onClick: () => {
            const live = readLiveState();
            const curVal = live.curCorners[ck];
            const nextVal = curVal > 0 ? 0 : (live.curRadius > 0 ? live.curRadius : 8);
            actions.onPatchSettings?.({ [cornersKey]: { [ck]: nextVal } });
          },
        });
        const inputEl = el('input', {
          type: 'number',
          className: 'ag-we-input',
          min: '0',
          max: '28',
          step: '1',
          value: String(val),
          'data-ag-we-corner-input': `${sideId}:${ck}`,
          style: { width: '46px', height: '24px', padding: '0 4px', textAlign: 'center' },
          onInput: (e) => {
            const raw = String(e.target.value ?? '').trim();
            if (raw === '') return;
            const n = Number(raw);
            if (!Number.isFinite(n)) return;
            const nextVal = clampR(n, 0);
            const live = readLiveState();
            const nextCorners = Object.assign({}, live.curCorners, { [ck]: nextVal });
            syncCornerDomInPlace(nextCorners);
            actions.onPatchSettings?.({ [cornersKey]: { [ck]: nextVal } }, { live: true });
          },
          onChange: (e) => {
            const live = readLiveState();
            const raw = String(e.target.value ?? '').trim();
            const n = raw === '' ? 0 : Number(raw);
            const nextVal = Number.isFinite(n) ? clampR(n, live.curCorners[ck]) : live.curCorners[ck];
            actions.onPatchSettings?.({ [cornersKey]: { [ck]: nextVal } });
          },
        });
        cornerToggleEls[ck] = toggleEl;
        cornerInputEls[ck] = inputEl;
        cornerGrid.appendChild(el('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '4px',
            minWidth: '0',
          },
        }, [toggleEl, inputEl]));
      }
      wrap.appendChild(cornerGrid);
      return wrap;
    };

    const surfGrid = el('div', { className: 'ag-we-surface-grid' });
    for (const s of surfaces) {
      const mode = modeMap[s.id] === 'custom' ? 'custom' : 'inherit';
      const transpKey = s.prefix + 'Transparency';
      const blurKey = s.prefix + 'Blur';
      const colorKey = s.prefix + 'Color';

      const card = el('div', { className: 'ag-we-card' });
      const modeSel = el('select', {
        className: 'ag-we-select',
        'data-ag-we-surface-mode': s.id,
        onChange: (e) => actions.onPatchSettings?.({ glassMode: { [s.id]: e.target.value } }),
      }, [
        ['inherit', '跟随全局 (inherit)'],
        ['custom', '独立参数 (custom)'],
      ].map(([v, lbl]) => {
        const o = el('option', { value: v, textContent: lbl });
        if (mode === v) o.selected = true;
        return o;
      }));

      card.appendChild(el('div', { className: 'ag-we-card-title' }, [
        el('span', { textContent: s.title }),
        modeSel,
      ]));

      if (mode === 'custom') {
        card.appendChild(makeSlider('透明度', 0, 100, 1, settings[transpKey] ?? 40, '%',
          (v) => actions.onPatchSettings?.({ [transpKey]: v }, { live: true }),
          (v) => actions.onPatchSettings?.({ [transpKey]: v }, { liveCommit: true })));
        card.appendChild(makeSlider('模糊', 0, 40, 1, settings[blurKey] ?? 18, 'px',
          (v) => actions.onPatchSettings?.({ [blurKey]: v }, { live: true }),
          (v) => actions.onPatchSettings?.({ [blurKey]: v }, { liveCommit: true })));
        if (s.hasFidelity) {
          card.appendChild(makeSlider('可读性保真', 0, 100, 1, settings.conversationFidelity ?? 85, '%',
            (v) => actions.onPatchSettings?.({ conversationFidelity: v }, { live: true }),
            (v) => actions.onPatchSettings?.({ conversationFidelity: v }, { liveCommit: true })));
        }
        card.appendChild(el('div', { className: 'ag-we-row' }, [
          el('span', { className: 'ag-we-hint', textContent: '独立色调' }),
          el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
            el('input', {
              type: 'color',
              className: 'ag-we-color',
              value: settings[colorKey] || settings.glassColorDark || '#111827',
              onPointerDown: () => { isDraggingControl = true; },
              onInput: (e) => actions.onPatchSettings?.({ [colorKey]: e.target.value }, { live: true }),
              onChange: (e) => { isDraggingControl = false; actions.onPatchSettings?.({ [colorKey]: e.target.value }, { liveCommit: true }); },
            }),
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm',
              textContent: '跟随',
              disabled: !settings[colorKey],
              onClick: () => actions.onPatchSettings?.({ [colorKey]: '' }),
            }),
          ]),
        ]));
      } else {
        card.appendChild(el('div', { className: 'ag-we-hint', textContent: '当前继承全局液态玻璃设置。' }));
      }
      if (s.id === 'leftSidebar' || s.id === 'rightSidebar') {
        card.appendChild(buildSidebarCornerSection(s.id));
      }
      surfGrid.appendChild(card);

      if (s.id === 'conversation') {
        const buildSyncedSubCard = (cfg) => {
          const curMode = settings[cfg.modeKey] === 'custom' ? 'custom' : 'sync';
          const subCard = el('div', { className: 'ag-we-card' });
          const subSel = el('select', {
            className: 'ag-we-select',
            'data-ag-we-surface-mode': cfg.attrVal,
            onChange: (e) => actions.onPatchSettings?.({ [cfg.modeKey]: e.target.value }),
          }, [
            ['sync', '与对话框同步 (sync)'],
            ['custom', '独立调节 (custom)'],
          ].map(([v, lbl]) => {
            const o = el('option', { value: v, textContent: lbl });
            if (curMode === v) o.selected = true;
            return o;
          }));

          subCard.appendChild(el('div', { className: 'ag-we-card-title' }, [
            el('span', { textContent: cfg.title }),
            subSel,
          ]));

          if (curMode === 'custom') {
            subCard.appendChild(makeSlider('透明度', 0, 100, 1, settings[cfg.transKey] ?? 45, '%',
              (v) => actions.onPatchSettings?.({ [cfg.transKey]: v }, { live: true }),
              (v) => actions.onPatchSettings?.({ [cfg.transKey]: v }, { liveCommit: true })));
            subCard.appendChild(makeSlider('模糊', 0, 40, 1, settings[cfg.blurKey] ?? 16, 'px',
              (v) => actions.onPatchSettings?.({ [cfg.blurKey]: v }, { live: true }),
              (v) => actions.onPatchSettings?.({ [cfg.blurKey]: v }, { liveCommit: true })));
            subCard.appendChild(el('div', { className: 'ag-we-row' }, [
              el('span', { className: 'ag-we-hint', textContent: '独立色调' }),
              el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
                el('input', {
                  type: 'color',
                  className: 'ag-we-color',
                  value: settings[cfg.colorKey] || settings.conversationColor || settings.glassColorDark || '#111827',
                  onPointerDown: () => { isDraggingControl = true; },
                  onInput: (e) => actions.onPatchSettings?.({ [cfg.colorKey]: e.target.value }, { live: true }),
                  onChange: (e) => { isDraggingControl = false; actions.onPatchSettings?.({ [cfg.colorKey]: e.target.value }, { liveCommit: true }); },
                }),
                el('button', {
                  type: 'button',
                  className: 'ag-we-btn ag-we-btn--sm',
                  textContent: '跟随',
                  disabled: !settings[cfg.colorKey],
                  onClick: () => actions.onPatchSettings?.({ [cfg.colorKey]: '' }),
                }),
              ]),
            ]));
          } else {
            subCard.appendChild(el('div', { className: 'ag-we-hint', textContent: cfg.syncHint }));
          }
          return subCard;
        };

        surfGrid.appendChild(buildSyncedSubCard({
          title: '对话气泡',
          attrVal: 'chatBubble',
          modeKey: 'chatBubbleGlassMode',
          transKey: 'chatBubbleTransparency',
          blurKey: 'chatBubbleBlur',
          colorKey: 'chatBubbleColor',
          syncHint: '当前与对话框同步透明度、模糊与色调。',
        }));

        const pluginCardEl = buildSyncedSubCard({
          title: '插件页',
          attrVal: 'pluginCard',
          modeKey: 'pluginCardGlassMode',
          transKey: 'pluginCardTransparency',
          blurKey: 'pluginCardBlur',
          colorKey: 'pluginCardColor',
          syncHint: 'Customizations 页面的 Featured 卡片与插件块与对话框保持一致。',
        });
        surfGrid.appendChild(pluginCardEl);
      }
    }
    panel.appendChild(surfGrid);
    return panel;
  }

  function buildFontDropdown(currentVal, onChange, dataAttr) {
    const sysList = Array.isArray(systemFontsState.fonts) ? systemFontsState.fonts : [];
    const sel = el('select', {
      className: 'ag-we-select',
      [dataAttr]: '1',
      onChange: (e) => onChange(e.target.value),
    });

    const builtinGroup = el('optgroup', { label: '内置字体' });
    for (const f of BUILTIN_FONTS) {
      const opt = el('option', { value: f, textContent: f === 'inherit' ? '跟随系统默认 (inherit)' : f });
      if (currentVal === f) opt.selected = true;
      builtinGroup.appendChild(opt);
    }
    sel.appendChild(builtinGroup);

    if (sysList.length > 0) {
      const sysGroup = el('optgroup', { label: '本机已安装字体 (' + sysList.length + ')' });
      for (const name of sysList) {
        const key = typeof systemFontKeyOf === 'function' ? systemFontKeyOf(name) : ('sys:' + name);
        if (!key) continue;
        const opt = el('option', { value: key, textContent: name });
        if (currentVal === key) opt.selected = true;
        sysGroup.appendChild(opt);
      }
      sel.appendChild(sysGroup);
    }
    return sel;
  }

  function buildFontsTab() {
    const panel = el('div', { className: 'ag-we-tabpanel', 'data-ag-we-panel': 'fonts' });
    const card = el('div', { className: 'ag-we-card' });

    card.appendChild(el('div', { className: 'ag-we-card-title' }, [
      makeSwitch('启用独立字体引擎', Boolean(settings.fontsEnabled), (v) => actions.onPatchSettings?.({ fontsEnabled: v }), 'data-ag-we-fonts-toggle'),
      el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          textContent: systemFontsState.loading ? '扫描中…' : '刷新本机字体',
          disabled: Boolean(systemFontsState.loading),
          onClick: () => actions.onRefreshSystemFonts?.(),
        }),
        el('button', {
          type: 'button',
          className: 'ag-we-btn ag-we-btn--sm',
          textContent: '重置字体',
          onClick: () => actions.onResetFonts?.(),
        }),
      ]),
    ]));

    card.appendChild(el('div', {
      className: 'ag-we-hint',
      textContent: '字体引擎与液态玻璃子包完全独立：停用玻璃子包后，自定义字体与排版依然正常工作（自动排除 KaTeX 数学公式与图标）。',
    }));

    if (systemFontsState.error) {
      card.appendChild(el('div', { className: 'ag-we-hint', style: { color: '#F87171' }, textContent: '字体扫描提示: ' + systemFontsState.error }));
    }

    const fontRows = el('div', { className: 'ag-we-surface-grid' }, [
      el('div', { className: 'ag-we-col' }, [
        el('span', { className: 'ag-we-label', textContent: '界面 / 对话字体 (UI Font)' }),
        buildFontDropdown(settings.uiFontFamily || 'inherit', (v) => actions.onPatchSettings?.({ uiFontFamily: v }), 'data-ag-we-ui-font'),
      ]),
      el('div', { className: 'ag-we-col' }, [
        el('span', { className: 'ag-we-label', textContent: '代码 / 终端字体 (Code Font)' }),
        buildFontDropdown(settings.codeFontFamily || 'inherit', (v) => actions.onPatchSettings?.({ codeFontFamily: v }), 'data-ag-we-code-font'),
      ]),
    ]);
    card.appendChild(fontRows);

    card.appendChild(el('div', { className: 'ag-we-surface-grid' }, [
      makeSlider('界面字号 (0=原生)', 0, 22, 1, settings.uiFontSize ?? 0, 'px',
        (v) => actions.onPatchSettings?.({ uiFontSize: v === 0 ? 0 : Math.max(11, v) }, { live: true }),
        (v) => actions.onPatchSettings?.({ uiFontSize: v === 0 ? 0 : Math.max(11, v) }, { liveCommit: true })),
      makeSlider('代码字号 (0=原生)', 0, 20, 1, settings.codeFontSize ?? 0, 'px',
        (v) => actions.onPatchSettings?.({ codeFontSize: v === 0 ? 0 : Math.max(10, v) }, { live: true }),
        (v) => actions.onPatchSettings?.({ codeFontSize: v === 0 ? 0 : Math.max(10, v) }, { liveCommit: true })),
      makeSlider('界面字重 (0=原生)', 0, 700, 100, settings.uiFontWeight ?? 0, '',
        (v) => actions.onPatchSettings?.({ uiFontWeight: v === 0 ? 0 : Math.max(300, v) }, { live: true }),
        (v) => actions.onPatchSettings?.({ uiFontWeight: v === 0 ? 0 : Math.max(300, v) }, { liveCommit: true })),
      makeSlider('行高 (0=原生)', 0, 2.0, 0.05, settings.uiLineHeight ?? 0, '',
        (v) => actions.onPatchSettings?.({ uiLineHeight: v === 0 ? 0 : Math.max(1.2, v) }, { live: true }),
        (v) => actions.onPatchSettings?.({ uiLineHeight: v === 0 ? 0 : Math.max(1.2, v) }, { liveCommit: true })),
      makeSlider('字间距', -0.5, 2.0, 0.1, settings.uiLetterSpacing ?? 0, 'px',
        (v) => actions.onPatchSettings?.({ uiLetterSpacing: v }, { live: true }),
        (v) => actions.onPatchSettings?.({ uiLetterSpacing: v }, { liveCommit: true })),
    ]));

    panel.appendChild(card);
    return panel;
  }

  function handleUploadFiles(fileList) {
    if (!fileList || !fileList.length) return;
    const file = fileList[0];
    if (!file || typeof FileReader !== 'function') return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
      actions.onUploadBase64?.({
        filename: file.name || 'wallpaper',
        mimeType: file.type || 'application/octet-stream',
        base64,
      });
    };
    reader.readAsDataURL(file);
  }

  function buildSourcesTab() {
    const panel = el('div', { className: 'ag-we-tabpanel', 'data-ag-we-panel': 'sources' });

    // 1. Upload Card
    const upCard = el('div', { className: 'ag-we-card' });
    const fileInput = el('input', {
      type: 'file',
      accept: 'image/*,video/*',
      hidden: true,
      onChange: (e) => {
        handleUploadFiles(e.target.files);
        e.target.value = '';
      },
    });
    const dropZone = el('div', {
      className: 'ag-we-dropzone',
      onClick: () => fileInput.click?.(),
      onDragOver: (e) => { e.preventDefault(); dropZone.setAttribute('data-drag', '1'); },
      onDragLeave: () => dropZone.removeAttribute('data-drag'),
      onDrop: (e) => {
        e.preventDefault();
        dropZone.removeAttribute('data-drag');
        handleUploadFiles(e.dataTransfer?.files);
      },
    }, [
      el('div', { className: 'ag-we-label', textContent: '拖拽图片 / 视频到此处上传，或点击选择文件' }),
      el('div', { className: 'ag-we-hint', textContent: '支持 JPG / PNG / WebP / GIF / AVIF / MP4 / WebM / MOV / MKV' }),
      fileInput,
    ]);

    upCard.appendChild(el('div', { className: 'ag-we-card-title' }, [
      el('span', { textContent: '本地上传壁纸' }),
      el('button', {
        type: 'button',
        className: 'ag-we-btn ag-we-btn--sm',
        textContent: '系统文件选择器',
        onClick: () => actions.onUploadPick?.(),
      }),
    ]));
    upCard.appendChild(dropZone);

    const uploads = (Array.isArray(inventory.wallpapers) ? inventory.wallpapers : []).filter((w) => w && w.source === 'upload');
    const upList = el('div', { className: 'ag-we-list' });
    if (uploads.length === 0) {
      upList.appendChild(el('div', { className: 'ag-we-hint', textContent: '暂无本地上传记录。' }));
    } else {
      for (const u of uploads) {
        upList.appendChild(el('div', { className: 'ag-we-list-item' }, [
          el('span', { className: 'ag-we-list-text', textContent: (u.title || u.id) + ' (' + u.type + ')' }),
          el('div', { style: { display: 'flex', gap: '6px' } }, [
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm',
              textContent: '应用',
              onClick: () => actions.onSelectWallpaper?.(u.id),
            }),
            el('button', {
              type: 'button',
              className: 'ag-we-btn ag-we-btn--sm ag-we-btn--danger',
              textContent: '删除',
              onClick: () => actions.onDeleteUpload?.(u.id),
            }),
          ]),
        ]));
      }
    }
    upCard.appendChild(upList);
    panel.appendChild(upCard);

    // 2. Steam & Custom WE Directories
    const dirCard = el('div', { className: 'ag-we-card' });
    const steamPath = inventory.steamDir || inventory.installDir || '未检测到 Steam Wallpaper Engine 安装目录';
    dirCard.appendChild(el('div', { className: 'ag-we-card-title' }, [
      el('span', { textContent: 'Wallpaper Engine 目录与扫描' }),
      el('button', {
        type: 'button',
        className: 'ag-we-btn ag-we-btn--sm ag-we-btn--primary',
        textContent: '重新扫描壁纸库',
        onClick: () => actions.onRescanInventory?.(),
      }),
    ]));
    dirCard.appendChild(el('div', { className: 'ag-we-list-item' }, [
      el('span', { className: 'ag-we-hint', textContent: 'Steam WE 路径:' }),
      el('span', { className: 'ag-we-list-text', textContent: steamPath, title: steamPath }),
    ]));

    const dirInput = el('input', {
      type: 'text',
      className: 'ag-we-input',
      placeholder: '输入自定义 WE 项目目录路径 (例如 D:\\Wallpapers)…',
      style: { flex: '1' },
    });
    const addDirBtn = el('button', {
      type: 'button',
      className: 'ag-we-btn ag-we-btn--sm',
      textContent: '添加目录',
      onClick: () => {
        const val = String(dirInput.value || '').trim();
        if (val) {
          actions.onAddWeDir?.(val);
          dirInput.value = '';
        }
      },
    });
    const pickDirBtn = el('button', {
      type: 'button',
      className: 'ag-we-btn ag-we-btn--sm',
      textContent: '浏览文件夹',
      onClick: () => actions.onPickWeDir?.(),
    });
    dirCard.appendChild(el('div', { className: 'ag-we-row' }, [dirInput, addDirBtn, pickDirBtn]));

    const customDirs = Array.isArray(settings.customWeDirs) ? settings.customWeDirs : [];
    const dirList = el('div', { className: 'ag-we-list' });
    if (customDirs.length === 0) {
      dirList.appendChild(el('div', { className: 'ag-we-hint', textContent: '尚未添加自定义壁纸目录。' }));
    } else {
      for (const dir of customDirs) {
        dirList.appendChild(el('div', { className: 'ag-we-list-item' }, [
          el('span', { className: 'ag-we-list-text', textContent: dir, title: dir }),
          el('button', {
            type: 'button',
            className: 'ag-we-btn ag-we-btn--sm ag-we-btn--danger',
            textContent: '移除',
            onClick: () => actions.onRemoveWeDir?.(dir),
          }),
        ]));
      }
    }
    dirCard.appendChild(dirList);

    if (Array.isArray(inventory.warnings) && inventory.warnings.length > 0) {
      const warnText = inventory.warnings
        .map((w) => (typeof w === 'string' ? w : ((w?.dir ? w.dir + ': ' : '') + (w?.error || ''))))
        .filter(Boolean)
        .join('; ');
      if (warnText) {
        dirCard.appendChild(el('div', {
          className: 'ag-we-hint',
          style: { color: '#FBBF24' },
          textContent: '扫描警告: ' + warnText,
        }));
      }
    }

    panel.appendChild(dirCard);
    return panel;
  }

  function renderModalContent() {
    if (!modalEl) return;
    const panel = modalEl.querySelector('.ag-we-modal-panel');
    if (!panel) return;

    const tabBtns = panel.querySelectorAll('.ag-we-tab-btn');
    for (const btn of tabBtns) {
      btn.setAttribute('aria-selected', String(btn.getAttribute('data-ag-we-tab') === activeTab));
    }

    const body = panel.querySelector('.ag-we-modal-body');
    if (!body) return;
    if (gridObserver) {
      try { gridObserver.disconnect(); } catch {}
      gridObserver = null;
    }
    const prevScrollTop = body.scrollTop || 0;
    clearChildren(body);

    if (activeTab === 'library') body.appendChild(buildLibraryTab());
    else if (activeTab === 'glass') body.appendChild(buildGlassTab());
    else if (activeTab === 'fonts') body.appendChild(buildFontsTab());
    else if (activeTab === 'sources') body.appendChild(buildSourcesTab());
    if (prevScrollTop > 0) body.scrollTop = prevScrollTop;
  }

  function tryPatchLibraryInPlace(changedKeys) {
    if (!modalOpen || activeTab !== 'library' || !modalEl || !Array.isArray(changedKeys) || !changedKeys.length) {
      return false;
    }
    const inPlaceAllowed = new Set(['activeId', 'enabled', 'favoriteIds', 'paused', 'muted', 'layerState']);
    for (let i = 0; i < changedKeys.length; i++) {
      if (!inPlaceAllowed.has(changedKeys[i])) return false;
    }
    const activeWp = getActiveWallpaper();
    // If active wallpaper switched to/from scene/web (userProps panel changes), allow full rebuild
    if (changedKeys.includes('activeId') && modalEl.querySelector?.('[data-ag-we-panel="library"] .ag-we-props-grid, [data-ag-we-panel="library"]')) {
      const prevWpHasProps = Boolean(modalEl.querySelector?.('.ag-we-props-grid'));
      const nextWpHasProps = Boolean(activeWp && (activeWp.type === 'scene' || activeWp.type === 'web'));
      if (prevWpHasProps || nextWpHasProps) return false;
    }

    const titleEl = modalEl.querySelector?.('[data-ag-we-active-title="1"]');
    if (titleEl) titleEl.textContent = activeWp ? ('当前壁纸: ' + activeWp.title) : '当前未应用壁纸';
    const badgeEl = modalEl.querySelector?.('[data-ag-we-live-badge="1"]');
    if (badgeEl) {
      badgeEl.setAttribute('data-tone', layerState.liveStatus === 'ready' ? 'ok' : 'off');
      badgeEl.textContent = activeWp
        ? (activeWp.type.toUpperCase() + (layerState.liveStatus && layerState.liveStatus !== 'idle' ? ' · ' + layerState.liveStatus : ''))
        : 'IDLE';
    }
    const pauseBtn = modalEl.querySelector?.('[data-ag-we-pause-btn="1"]');
    if (pauseBtn) {
      pauseBtn.disabled = !activeWp;
      pauseBtn.textContent = settings.paused ? '继续' : '暂停';
    }
    const clearBtn = modalEl.querySelector?.('[data-ag-we-clear-btn="1"]');
    if (clearBtn) clearBtn.disabled = !settings.activeId;

    const favSet = new Set(Array.isArray(settings.favoriteIds) ? settings.favoriteIds : []);
    const cards = modalEl.querySelectorAll?.('[data-ag-we-card]') || [];
    for (const card of cards) {
      const id = card.getAttribute('data-ag-we-card');
      const isCur = Boolean(id && id === settings.activeId);
      card.setAttribute('data-active', isCur ? '1' : '0');
      const applyBtn = card.querySelector?.(`[data-ag-we-apply-btn="${id}"]`);
      if (applyBtn) {
        applyBtn.className = 'ag-we-btn ag-we-btn--sm' + (isCur ? ' ag-we-btn--primary' : '');
        applyBtn.textContent = isCur ? '使用中' : '应用';
      }
      const favBtn = card.querySelector?.(`[data-ag-we-fav-btn="${id}"]`);
      if (favBtn) {
        const isFav = favSet.has(id);
        favBtn.textContent = isFav ? '★' : '☆';
        favBtn.title = isFav ? '取消收藏' : '收藏';
      }
    }
    return true;
  }

  function ensureModal() {
    if (destroyed || !doc || !doc.body) return null;
    if (modalEl && modalEl.parentElement === doc.body) return modalEl;

    const old = doc.getElementById ? doc.getElementById(STUDIO_MODAL_ID) : null;
    if (old) { try { old.remove(); } catch {} }

    const tabs = [
      { id: 'library', label: '壁纸库' },
      { id: 'glass', label: '外观与玻璃' },
      { id: 'fonts', label: '字体' },
      { id: 'sources', label: '目录与上传' },
    ];

    const head = el('div', { className: 'ag-we-modal-head' }, [
      el('div', { className: 'ag-we-modal-brand' }, [
        svgIcon('M2 4h12v8H2zM5 14h6', 18),
        el('span', { className: 'ag-we-modal-title', textContent: 'Wallpaper Engine Studio' }),
        el('span', { className: 'ag-we-status-line', 'data-ag-we-status-line': '1', textContent: statusNotice }),
      ]),
      el('button', {
        type: 'button',
        className: 'ag-we-btn ag-we-btn--sm',
        'data-ag-we-close': '1',
        textContent: '关闭',
        onClick: () => closeStudio(),
      }),
    ]);

    const tabBar = el('div', { className: 'ag-we-modal-tabs', role: 'tablist' },
      tabs.map((t) => el('button', {
        type: 'button',
        role: 'tab',
        className: 'ag-we-tab-btn',
        'data-ag-we-tab': t.id,
        'aria-selected': String(activeTab === t.id),
        textContent: t.label,
        onClick: () => switchTab(t.id),
      }))
    );

    const body = el('div', { className: 'ag-we-modal-body' });
    const panel = el('div', {
      className: 'ag-we-modal-panel',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Wallpaper Engine Studio',
    }, [head, tabBar, body]);

    modalEl = el('div', {
      id: STUDIO_MODAL_ID,
      hidden: !modalOpen,
      onClick: (e) => {
        if (e.target === modalEl) closeStudio();
      },
    }, [panel]);
    applyAgWeNoTrAttrs(modalEl);
    doc.body.appendChild(modalEl);
    return modalEl;
  }

  function openStudio(tab) {
    if (destroyed) return;
    if (tab) activeTab = tab;
    modalOpen = true;
    const modal = ensureModal();
    if (modal) {
      modal.hidden = false;
      modal.removeAttribute('hidden');
      renderModalContent();
    }
  }

  function closeStudio() {
    modalOpen = false;
    isDraggingControl = false;
    deferredRenderWhileDrag = false;
    if (gridObserver) {
      try { gridObserver.disconnect(); } catch {}
      gridObserver = null;
    }
    if (modalEl) {
      modalEl.hidden = true;
      modalEl.setAttribute('hidden', '');
    }
  }

  function switchTab(tabId) {
    if (!tabId) return;
    activeTab = tabId;
    if (modalOpen) {
      const body = modalEl?.querySelector?.('.ag-we-modal-body');
      if (body) body.scrollTop = 0;
      renderModalContent();
    }
  }

  const onKeyDown = (e) => {
    if (modalOpen && e && e.key === 'Escape') {
      closeStudio();
    }
  };

  const onPointerUpOrCancel = () => {
    if (!isDraggingControl) return;
    isDraggingControl = false;
    if (deferredRenderWhileDrag && !destroyed) {
      deferredRenderWhileDrag = false;
      syncSettingsSection(true);
      if (modalOpen) {
        const ae = doc && doc.activeElement;
        const isTypingSearch = Boolean(ae && ae.getAttribute && ae.getAttribute('data-ag-we-search') === '1');
        if (!isTypingSearch) renderModalContent();
      }
    }
  };

  let mountTimer = 0;

  function scheduleSettingsMount() {
    if (destroyed || mountScheduled) return;
    mountScheduled = true;
    const flush = () => {
      mountScheduled = false;
      mountTimer = 0;
      if (!destroyed) {
        syncSettingsSection(false);
        syncSettingsNavEntry();
      }
    };
    const hasOpenDialog = Boolean(doc && typeof doc.querySelector === 'function' && doc.querySelector('[role="dialog"]:not(#ag-we-studio-modal):not(.ag-we-modal-panel)'));
    if (hasOpenDialog && typeof win.requestAnimationFrame === 'function') {
      win.requestAnimationFrame(flush);
    } else {
      mountTimer = setTimeout(flush, 120);
    }
  }

  function startObserver() {
    if (mountObserver || destroyed || !doc || !doc.body) return;
    const MO = win.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
    if (!MO) return;
    try {
      mountObserver = new MO((records) => {
        if (destroyed) return;
        if (Array.isArray(records) && records.length > 0) {
          let hasRelevant = false;
          for (let i = 0; i < records.length; i++) {
            const t = records[i] && records[i].target;
            if (!t || t.nodeType !== 1) continue;
            // Ignore mutations inside our own UI or inside the main chat/sidebar shell (Settings opens in a dialog portal)
            if (typeof t.closest === 'function') {
              if (t.closest('#ag-we-studio-modal, #ag-we-settings-sec, #ag-we-quick-fab, #ag-we-fab-menu, #ag-we-wallpaper-root, #ag-we-framed-glass-surround')) {
                continue;
              }
              if (t.closest('[data-main-content-body], [data-testid="conversation-view"], [data-side-panel-body], aside')) {
                continue;
              }
            }
            hasRelevant = true;
            break;
          }
          if (!hasRelevant) return;
        }
        scheduleSettingsMount();
      });
      mountObserver.observe(doc.body, { childList: true, subtree: true });
    } catch {
      mountObserver = null;
    }
  }

  try { doc?.addEventListener?.('keydown', onKeyDown, true); } catch {}
  try { doc?.addEventListener?.('pointerup', onPointerUpOrCancel, true); } catch {}
  try { doc?.addEventListener?.('pointercancel', onPointerUpOrCancel, true); } catch {}
  try { win?.addEventListener?.('blur', onPointerUpOrCancel); } catch {}
  startObserver();

  function update(next = {}) {
    if (destroyed) return;
    if (next.settings) settings = next.settings;
    if (next.inventory) inventory = next.inventory;
    if (next.glassStatus) glassStatus = next.glassStatus;
    if (next.systemFontsState) systemFontsState = next.systemFontsState;
    if (next.autoTintState) autoTintState = next.autoTintState;
    if (next.layerState) layerState = next.layerState;

    syncQuickFab();
    if (next.layerState) {
      const badgeEl = modalEl && modalEl.querySelector ? modalEl.querySelector('[data-ag-we-live-badge="1"]') : null;
      if (badgeEl) {
        const activeWp = getActiveWallpaper();
        badgeEl.setAttribute('data-tone', layerState.liveStatus === 'ready' ? 'ok' : 'off');
        badgeEl.textContent = activeWp
          ? (activeWp.type.toUpperCase() + (layerState.liveStatus && layerState.liveStatus !== 'idle' ? ' · ' + layerState.liveStatus : ''))
          : 'IDLE';
      }
      if (Array.isArray(next.changedKeys) && next.changedKeys.length === 1 && next.changedKeys[0] === 'layerState') {
        const secBadge = secEl && secEl.querySelector ? secEl.querySelector('.ag-we-sec-sub') : null;
        if (secBadge) {
          const activeWp = getActiveWallpaper();
          secBadge.textContent = activeWp ? activeWp.title + ' (' + activeWp.type + ')' : '未选择壁纸 · 点击右侧进入壁纸库';
        }
        return;
      }
    }
    if (next.silent) return;
    if (isDraggingControl) {
      deferredRenderWhileDrag = true;
      return;
    }

    syncSettingsSection(true);
    syncSettingsNavEntry();
    if (modalOpen) {
      const ae = doc && doc.activeElement;
      const isTypingSearch = Boolean(
        ae && ae.getAttribute && (
          ae.getAttribute('data-ag-we-search') === '1' ||
          ae.getAttribute('data-ag-we-profile-name') === '1'
        ),
      );
      const isSelectFocused = Boolean(!next.changedKeys && ae && (ae.tagName === 'SELECT' || (ae.tagName === 'INPUT' && ae.type === 'number')) && modalEl && modalEl.contains && modalEl.contains(ae));
      if (!isTypingSearch && !isSelectFocused && !tryPatchLibraryInPlace(next.changedKeys)) {
        renderModalContent();
      }
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    closeFabMenu();
    isDraggingControl = false;
    deferredRenderWhileDrag = false;
    if (searchTimer) {
      try { clearTimeout(searchTimer); } catch {}
      searchTimer = 0;
    }
    if (mountTimer) {
      try { clearTimeout(mountTimer); } catch {}
      mountTimer = 0;
    }
    if (gridObserver) {
      try { gridObserver.disconnect(); } catch {}
      gridObserver = null;
    }
    if (mountObserver) {
      try { mountObserver.disconnect(); } catch {}
      mountObserver = null;
    }
    try { doc?.removeEventListener?.('keydown', onKeyDown, true); } catch {}
    try { doc?.removeEventListener?.('pointerup', onPointerUpOrCancel, true); } catch {}
    try { doc?.removeEventListener?.('pointercancel', onPointerUpOrCancel, true); } catch {}
    try { win?.removeEventListener?.('blur', onPointerUpOrCancel); } catch {}
    for (const node of [fabEl, secEl, navBtnEl, navWrapEl, modalEl]) {
      if (node) {
        try { node.remove(); } catch {}
      }
    }
    fabEl = null;
    secEl = null;
    navBtnEl = null;
    navWrapEl = null;
    modalEl = null;
  }

  return {
    update,
    openStudio,
    closeStudio,
    switchTab,
    setStatus,
    destroy,
    isOpen: () => modalOpen,
    getActiveTab: () => activeTab,
  };
}

export {
  SETTINGS_SEC_ID,
  SETTINGS_NAV_BTN_ID,
  QUICK_FAB_ID,
  STUDIO_MODAL_ID,
  createSettingsUi,
};
