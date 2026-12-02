/**
 * test/verify-e2e-browser.mjs
 * Full end-to-end verification executing `dist/client-bundle.js` inside a rich Antigravity DOM shim
 * connected to a real `server/media-server.mjs` + real `wallpaper-engine-glass` sidecar.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { updateConfig } from '../server/config-store.mjs';
import { createMediaServer } from '../server/media-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const CLIENT_BUNDLE = path.join(REPO_ROOT, 'dist', 'client-bundle.js');
const GLASS_MAIN = path.join(REPO_ROOT, 'packages', 'wallpaper-engine-glass', 'sidecars', 'glass', 'main.mjs');

const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
  '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const VALID_MP4_BYTES = Buffer.concat([
  Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x6d, 0x70, 0x34, 0x31,
  ]),
  Buffer.from('000000086d646174deadbeefcafebabe', 'hex'),
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, timeoutMs = 4000, msg = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(30);
  }
  throw new Error(`Timed out waiting for ${msg}`);
}

/**
 * Rich Antigravity DOM + Window + MutationObserver shim with innerHTML write trap.
 */
function createAntigravityDomEnv({ baseUrl }) {
  const stats = {
    innerHtmlWrites: 0,
    postMessages: [],
    videoCalls: { play: 0, pause: 0, load: 0, removedSrc: 0 },
  };
  const observers = new Set();

  function scheduleMutations(target, type, extra = {}) {
    if (!target) return;
    const record = { type, target, ...extra };
    queueMicrotask(() => {
      for (const obs of [...observers]) {
        if (!obs.active) continue;
        for (const watch of obs.targets) {
          const isTarget = watch.node === target;
          const isDescendant = watch.options.subtree && isAncestor(watch.node, target);
          if (!isTarget && !isDescendant) continue;
          if (type === 'attributes') {
            if (!watch.options.attributes) continue;
            if (Array.isArray(watch.options.attributeFilter) && !watch.options.attributeFilter.includes(extra.attributeName)) {
              continue;
            }
          } else if (type === 'childList' && !watch.options.childList) {
            continue;
          }
          try {
            obs.callback([record], obs.instance);
          } catch {
            // ignore observer callback errors in shim
          }
          break;
        }
      }
    });
  }

  function isAncestor(parent, node) {
    let cur = node ? node.parentNode : null;
    while (cur) {
      if (cur === parent) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  class ShimStyle {
    constructor() {
      this._props = new Map();
    }
    setProperty(k, v) {
      this._props.set(String(k), String(v));
    }
    getPropertyValue(k) {
      return this._props.get(String(k)) || '';
    }
    removeProperty(k) {
      const key = String(k);
      const prev = this._props.get(key) || '';
      this._props.delete(key);
      return prev;
    }
    get length() {
      return this._props.size;
    }
    item(i) {
      return Array.from(this._props.keys())[i] || '';
    }
    keys() {
      return Array.from(this._props.keys());
    }
  }

  class ShimClassList {
    constructor(el) {
      this._el = el;
    }
    _tokens() {
      const raw = this._el.getAttribute('class') || '';
      return raw.split(/\s+/).filter(Boolean);
    }
    _save(tokens) {
      if (tokens.length) this._el.setAttribute('class', tokens.join(' '));
      else this._el.removeAttribute('class');
    }
    add(...items) {
      const set = new Set(this._tokens());
      for (const it of items) set.add(String(it));
      this._save([...set]);
    }
    remove(...items) {
      const rem = new Set(items.map(String));
      this._save(this._tokens().filter((t) => !rem.has(t)));
    }
    contains(item) {
      return this._tokens().includes(String(item));
    }
  }

  function splitSelectorGroups(sel) {
    return String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
  }

  function parseCompound(part) {
    const cond = { tag: null, id: null, classes: [], attrs: [] };
    let rest = part.trim();
    const tagM = /^([a-zA-Z0-9_-]+)/.exec(rest);
    if (tagM) {
      cond.tag = tagM[1].toUpperCase();
      rest = rest.slice(tagM[0].length);
    }
    while (rest.length) {
      if (rest[0] === '#') {
        const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m) break;
        cond.id = m[1];
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '.') {
        const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m) break;
        cond.classes.push(m[1]);
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '[') {
        const end = rest.indexOf(']');
        if (end < 0) break;
        const inner = rest.slice(1, end).trim();
        const eq = inner.indexOf('=');
        if (eq >= 0) {
          const name = inner.slice(0, eq).trim();
          const val = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
          cond.attrs.push({ name, val });
        } else {
          cond.attrs.push({ name: inner, val: null });
        }
        rest = rest.slice(end + 1);
      } else {
        break;
      }
    }
    return cond;
  }

  function matchesCompound(el, cond) {
    if (!el || el.nodeType !== 1) return false;
    if (cond.tag && el.tagName !== cond.tag) return false;
    if (cond.id && el.id !== cond.id) return false;
    for (const c of cond.classes) {
      if (!el.classList.contains(c)) return false;
    }
    for (const a of cond.attrs) {
      if (!el.hasAttribute(a.name)) return false;
      if (a.val !== null && el.getAttribute(a.name) !== a.val) return false;
    }
    return true;
  }

  function tokenizeSelector(sel) {
    const tokens = [];
    let buf = '';
    let inAttr = false;
    let quote = '';
    for (let i = 0; i < sel.length; i++) {
      const ch = sel[i];
      if (quote) {
        buf += ch;
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        continue;
      }
      if (ch === '[') inAttr = true;
      else if (ch === ']') inAttr = false;
      if (!inAttr && (ch === ' ' || ch === '\t' || ch === '>')) {
        if (buf.trim()) tokens.push({ type: 'compound', value: parseCompound(buf) });
        buf = '';
        if (ch === '>') tokens.push({ type: 'child' });
        else if (tokens.length && tokens[tokens.length - 1].type === 'compound') tokens.push({ type: 'desc' });
        continue;
      }
      buf += ch;
    }
    if (buf.trim()) tokens.push({ type: 'compound', value: parseCompound(buf) });
    return tokens;
  }

  function matchesSingleSelector(el, sel) {
    const tokens = tokenizeSelector(sel);
    if (!tokens.length) return false;
    const last = tokens[tokens.length - 1];
    if (last.type !== 'compound' || !matchesCompound(el, last.value)) return false;

    let idx = tokens.length - 2;
    let cur = el;
    while (idx >= 0) {
      const comb = tokens[idx];
      const targetTok = tokens[idx - 1];
      if (!targetTok || targetTok.type !== 'compound') return false;
      if (comb.type === 'child') {
        cur = cur.parentElement;
        if (!cur || !matchesCompound(cur, targetTok.value)) return false;
      } else {
        let p = cur.parentElement;
        while (p && !matchesCompound(p, targetTok.value)) p = p.parentElement;
        if (!p) return false;
        cur = p;
      }
      idx -= 2;
    }
    return true;
  }

  function matchesSelector(el, selector) {
    return splitSelectorGroups(selector).some((g) => matchesSingleSelector(el, g));
  }

  class ShimNode {
    constructor(nodeType, ownerDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.childNodes = [];
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      scheduleMutations(this, 'childList', { addedNodes: [child] });
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.childNodes.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.childNodes.splice(idx, 0, newNode);
      scheduleMutations(this, 'childList', { addedNodes: [newNode] });
      return newNode;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        scheduleMutations(this, 'childList', { removedNodes: [child] });
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
  }

  class ShimTextNode extends ShimNode {
    constructor(text, ownerDocument) {
      super(3, ownerDocument);
      this.nodeValue = String(text ?? '');
    }
    get textContent() {
      return this.nodeValue;
    }
    set textContent(v) {
      this.nodeValue = String(v ?? '');
    }
  }

  class ShimElement extends ShimNode {
    constructor(tagName, ownerDocument, namespaceURI = null) {
      super(1, ownerDocument);
      this.tagName = String(tagName).toUpperCase();
      this.namespaceURI = namespaceURI;
      this._attrs = new Map();
      this._listeners = new Map();
      this.style = new ShimStyle();
      this.classList = new ShimClassList(this);
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.selected = false;
      this.hidden = false;
      this._src = '';
      this.loop = false;
      this.autoplay = false;
      this.playsInline = false;
      this.muted = false;
      this.volume = 1;
      this.paused = true;
      this.alt = '';
      this.draggable = false;
      this.title = '';

      if (this.tagName === 'IFRAME') {
        const self = this;
        this.contentWindow = {
          postMessage(msg, targetOrigin) {
            stats.postMessages.push({ msg, targetOrigin, src: self._src });
          },
        };
      }
    }
    get innerHTML() {
      return '';
    }
    set innerHTML(_val) {
      stats.innerHtmlWrites += 1;
      throw new Error(`Forbidden innerHTML write on <${this.tagName}>`);
    }
    get id() {
      return this._attrs.get('id') || '';
    }
    set id(v) {
      if (!v) this._attrs.delete('id');
      else this._attrs.set('id', String(v));
    }
    get className() {
      return this._attrs.get('class') || '';
    }
    set className(v) {
      if (!v) this._attrs.delete('class');
      else this._attrs.set('class', String(v));
    }
    get src() {
      return this._src;
    }
    set src(v) {
      this._src = String(v ?? '');
      if (this._src) this._attrs.set('src', this._src);
      else this._attrs.delete('src');
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      while (this.childNodes.length) {
        const c = this.childNodes.pop();
        c.parentNode = null;
      }
      if (val !== undefined && val !== null && String(val) !== '') {
        const tn = new ShimTextNode(String(val), this.ownerDocument);
        tn.parentNode = this;
        this.childNodes.push(tn);
      }
    }
    setAttribute(name, val) {
      const k = String(name);
      const old = this._attrs.has(k) ? this._attrs.get(k) : null;
      this._attrs.set(k, String(val));
      if (k === 'hidden') this.hidden = true;
      if (k === 'src') this._src = String(val);
      scheduleMutations(this, 'attributes', { attributeName: k, oldValue: old });
    }
    getAttribute(name) {
      const k = String(name);
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    hasAttribute(name) {
      return this._attrs.has(String(name));
    }
    removeAttribute(name) {
      const k = String(name);
      if (!this._attrs.has(k)) return;
      const old = this._attrs.get(k);
      this._attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k === 'src') {
        this._src = '';
        if (this.tagName === 'VIDEO') stats.videoCalls.removedSrc += 1;
      }
      scheduleMutations(this, 'attributes', { attributeName: k, oldValue: old });
    }
    getAttributeNames() {
      return Array.from(this._attrs.keys());
    }
    addEventListener(type, fn) {
      const k = String(type).toLowerCase();
      if (!this._listeners.has(k)) this._listeners.set(k, []);
      this._listeners.get(k).push(fn);
    }
    removeEventListener(type, fn) {
      const k = String(type).toLowerCase();
      const arr = this._listeners.get(k);
      if (!arr) return;
      this._listeners.set(k, arr.filter((x) => x !== fn));
    }
    dispatchEvent(ev) {
      const eventObj = Object.assign({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
      }, ev);
      const list = this._listeners.get(String(eventObj.type).toLowerCase()) || [];
      for (const fn of [...list]) fn(eventObj);
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }
    play() {
      if (this.tagName === 'VIDEO') {
        this.paused = false;
        stats.videoCalls.play += 1;
      }
      return Promise.resolve();
    }
    pause() {
      if (this.tagName === 'VIDEO') {
        this.paused = true;
        stats.videoCalls.pause += 1;
      }
    }
    load() {
      if (this.tagName === 'VIDEO') {
        stats.videoCalls.load += 1;
      }
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesSelector(c, selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    findById(id) {
      if (this.id === id) return this;
      for (const c of this.children) {
        const hit = c.findById(id);
        if (hit) return hit;
      }
      return null;
    }
  }

  const docListeners = new Map();
  const winListeners = new Map();

  const document = {
    readyState: 'complete',
    hidden: false,
    activeElement: null,
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) {
      return new ShimElement(tag, document);
    },
    createElementNS(ns, tag) {
      return new ShimElement(tag, document, ns);
    },
    createTextNode(txt) {
      return new ShimTextNode(txt, document);
    },
    getElementById(id) {
      return document.documentElement.findById(id);
    },
    querySelectorAll(sel) {
      return document.documentElement.querySelectorAll(sel);
    },
    querySelector(sel) {
      return document.documentElement.querySelector(sel);
    },
    addEventListener(type, fn) {
      const k = String(type).toLowerCase();
      if (!docListeners.has(k)) docListeners.set(k, []);
      docListeners.get(k).push(fn);
    },
    removeEventListener(type, fn) {
      const k = String(type).toLowerCase();
      const arr = docListeners.get(k);
      if (arr) docListeners.set(k, arr.filter((x) => x !== fn));
    },
    dispatchEvent(ev) {
      const list = docListeners.get(String(ev.type).toLowerCase()) || [];
      for (const fn of [...list]) fn(ev);
    },
  };

  document.documentElement = new ShimElement('html', document);
  document.head = new ShimElement('head', document);
  document.body = new ShimElement('body', document);
  document.documentElement.appendChild(document.head);
  document.documentElement.appendChild(document.body);

  // Build simulated Antigravity 2.0 shell DOM
  const shell = document.createElement('div');
  shell.className = 'agy-shell';

  const sidebarSplit = document.createElement('div');
  sidebarSplit.setAttribute('data-testid', 'sidebar-split');
  const aside = document.createElement('aside');
  sidebarSplit.appendChild(aside);
  shell.appendChild(sidebarSplit);

  const mainContent = document.createElement('div');
  mainContent.setAttribute('data-main-content-body', '');
  const convView = document.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  mainContent.appendChild(convView);
  shell.appendChild(mainContent);

  const auxSplit = document.createElement('div');
  auxSplit.setAttribute('data-testid', 'aux-pane-split');
  const auxSpacer = document.createElement('div');
  const sidePanelBody = document.createElement('div');
  sidePanelBody.setAttribute('data-side-panel-body', '');
  auxSplit.appendChild(auxSpacer);
  auxSplit.appendChild(sidePanelBody);
  shell.appendChild(auxSplit);

  // Settings dialog -> Appearance panel
  const settingsDialog = document.createElement('div');
  settingsDialog.setAttribute('role', 'dialog');
  const appearanceContainer = document.createElement('div');
  appearanceContainer.className = 'p-6';
  const appearanceHeading = document.createElement('h2');
  appearanceHeading.textContent = 'Appearance';
  appearanceContainer.appendChild(appearanceHeading);
  settingsDialog.appendChild(appearanceContainer);
  shell.appendChild(settingsDialog);

  document.body.appendChild(shell);

  class ShimMutationObserver {
    constructor(callback) {
      this._record = {
        instance: this,
        callback,
        targets: [],
        active: false,
      };
    }
    observe(node, options = {}) {
      this._record.targets.push({ node, options });
      this._record.active = true;
      observers.add(this._record);
    }
    disconnect() {
      this._record.active = false;
      this._record.targets = [];
      observers.delete(this._record);
    }
  }

  const windowObj = {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    MutationObserver: ShimMutationObserver,
    fetch: (url, init) => globalThis.fetch(url, init),
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    addEventListener(type, fn) {
      const k = String(type).toLowerCase();
      if (!winListeners.has(k)) winListeners.set(k, []);
      winListeners.get(k).push(fn);
    },
    removeEventListener(type, fn) {
      const k = String(type).toLowerCase();
      const arr = winListeners.get(k);
      if (arr) winListeners.set(k, arr.filter((x) => x !== fn));
    },
    dispatchEvent(ev) {
      const list = winListeners.get(String(ev.type).toLowerCase()) || [];
      for (const fn of [...list]) fn(ev);
    },
  };

  return {
    document,
    windowObj,
    appearanceContainer,
    MutationObserver: ShimMutationObserver,
    stats,
    baseUrl,
  };
}

async function runTests() {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ag-we-verify-e2e-'));
  const prevSteamRoot = process.env.AGY_WE_STEAM_ROOT;
  let glassChild = null;
  let mediaServer = null;

  try {
    assert.ok(existsSync(CLIENT_BUNDLE), `Missing ${CLIENT_BUNDLE} (run npm run build first)`);
    const bundleCode = await readFile(CLIENT_BUNDLE, 'utf8');
    assert.ok(!/\.innerHTML\b/.test(bundleCode), 'client-bundle.js must not reference .innerHTML');

    const dataDir = path.join(tmpRoot, 'data');
    const customDir = path.join(tmpRoot, 'custom-we');
    const emptySteam = path.join(tmpRoot, 'empty-steam');
    await mkdir(dataDir, { recursive: true });
    await mkdir(customDir, { recursive: true });
    await mkdir(emptySteam, { recursive: true });
    process.env.AGY_WE_STEAM_ROOT = emptySteam;

    // Synthetic Scene, Web, Video, and Image Slideshow wallpapers
    const sceneDir = path.join(customDir, 'wp-scene');
    await mkdir(sceneDir, { recursive: true });
    await writeFile(path.join(sceneDir, 'scene.pkg'), Buffer.from('PKG_E2E'));
    await writeFile(path.join(sceneDir, 'preview.png'), VALID_PNG_BYTES);
    await writeFile(
      path.join(sceneDir, 'project.json'),
      JSON.stringify({
        title: 'E2E Scene',
        type: 'scene',
        file: 'scene.pkg',
        contentrating: 'everyone',
        general: {
          properties: {
            speed: { type: 'slider', text: 'Speed', value: 1.5, min: 0, max: 5, step: 0.1 },
          },
        },
      }),
      'utf8',
    );

    const webDir = path.join(customDir, 'wp-web');
    await mkdir(webDir, { recursive: true });
    await writeFile(path.join(webDir, 'index.html'), '<!doctype html><html><head></head><body>web</body></html>', 'utf8');
    await writeFile(
      path.join(webDir, 'project.json'),
      JSON.stringify({ title: 'E2E Web', type: 'web', file: 'index.html', contentrating: 'everyone' }),
      'utf8',
    );

    const videoDir = path.join(customDir, 'wp-video');
    await mkdir(videoDir, { recursive: true });
    await writeFile(path.join(videoDir, 'loop.mp4'), VALID_MP4_BYTES);
    await writeFile(
      path.join(videoDir, 'project.json'),
      JSON.stringify({ title: 'E2E Video', type: 'video', file: 'loop.mp4', contentrating: 'everyone' }),
      'utf8',
    );

    const slideDir = path.join(customDir, 'wp-slides');
    await mkdir(path.join(slideDir, 'imgs'), { recursive: true });
    await writeFile(path.join(slideDir, 'imgs', 'a.png'), VALID_PNG_BYTES);
    await writeFile(path.join(slideDir, 'imgs', 'b.png'), VALID_PNG_BYTES);
    await writeFile(
      path.join(slideDir, 'project.json'),
      JSON.stringify({
        title: 'E2E Slideshow',
        type: 'preset',
        preset: { wallpapermode: 1, customdirectory: 'imgs', imageswitchtimes: 1 },
      }),
      'utf8',
    );

    await updateConfig({ customWeDirs: [customDir], enabled: true, showQuickButton: true }, dataDir);

    mediaServer = createMediaServer({ dataDir, appRoot: REPO_ROOT });
    const { baseUrl } = await mediaServer.start();
    const invRes = await fetch(`${baseUrl}/api/inventory?refresh=1`);
    const invJson = await invRes.json();
    const items = invJson.items;
    const sceneWp = items.find((x) => x.title === 'E2E Scene');
    const webWp = items.find((x) => x.title === 'E2E Web');
    const videoWp = items.find((x) => x.title === 'E2E Video');
    const slideWp = items.find((x) => x.title === 'E2E Slideshow');
    assert.ok(sceneWp && webWp && videoWp && slideWp);

    await updateConfig({ activeId: sceneWp.id }, dataDir);

    // Build VM DOM environment & execute dist/client-bundle.js
    const env = createAntigravityDomEnv({ baseUrl });
    const vmContext = {
      window: env.windowObj,
      globalThis: null,
      document: env.document,
      MutationObserver: env.MutationObserver,
      fetch: (...args) => globalThis.fetch(...args),
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      queueMicrotask,
      console,
      URL,
      URLSearchParams,
    };
    vmContext.globalThis = vmContext;
    vm.createContext(vmContext);
    vm.runInContext(bundleCode, vmContext, { filename: 'dist/client-bundle.js' });

    const bundleApi = vmContext.__agWeClientBundle;
    assert.ok(bundleApi && typeof bundleApi.mount === 'function');
    const runtime = bundleApi.mount({ baseUrl, version: '1.0.0' });
    await runtime.readyPromise;

    // ------------------------------------------------------------------
    // 1. Settings UI mounts in Appearance panel & 4-tab Studio modal works
    // ------------------------------------------------------------------
    console.log('[verify-e2e] 1. Checking Settings UI & 4-tab Studio modal...');
    const sec = env.document.getElementById('ag-we-settings-sec');
    assert.ok(sec && sec.parentElement === env.appearanceContainer, '#ag-we-settings-sec must mount inside Appearance panel');
    assert.ok(env.document.getElementById('ag-we-quick-fab'), '#ag-we-quick-fab should be mounted');
    assert.ok(env.document.getElementById('ag-we-core-css'), '#ag-we-core-css should be mounted');

    // Verify core-css without glass does NOT style sidebars/bubbles/dialogs
    const coreCss = env.document.getElementById('ag-we-core-css').textContent;
    assert.ok(coreCss.includes('[data-testid="conversation-view"]'));
    assert.ok(!coreCss.includes('.surface-composer-card'));
    assert.ok(!coreCss.includes('[data-testid="user-message-bubble"]'));

    const openBtn = sec.querySelector('[data-ag-we-open-studio="1"]');
    assert.ok(openBtn);
    openBtn.click();

    const modal = env.document.getElementById('ag-we-studio-modal');
    assert.ok(modal && !modal.hidden, 'Studio modal should open');

    for (const tabId of ['library', 'glass', 'fonts', 'sources']) {
      const tabBtn = modal.querySelector(`.ag-we-tab-btn[data-ag-we-tab="${tabId}"]`);
      assert.ok(tabBtn, `Missing tab button ${tabId}`);
      tabBtn.click();
      assert.equal(tabBtn.getAttribute('aria-selected'), 'true');
      const panel = modal.querySelector(`[data-ag-we-panel="${tabId}"]`);
      assert.ok(panel, `Expected rendered panel for tab ${tabId}`);
    }
    modal.querySelector('.ag-we-tab-btn[data-ag-we-tab="library"]').click();
    assert.equal(env.stats.innerHtmlWrites, 0, 'ZERO innerHTML writes allowed');

    // Verify slider continuous drag does NOT destroy/recreate the <input type="range"> DOM node
    const dragSlider = modal.querySelector('.ag-we-range');
    assert.ok(dragSlider, 'Expected range slider in Library tab');
    dragSlider.dispatchEvent({ type: 'pointerdown', target: dragSlider });
    for (const v of ['62', '68', '74', '81', '88']) {
      dragSlider.value = v;
      dragSlider.dispatchEvent({ type: 'input', target: dragSlider });
      assert.ok(modal.querySelectorAll('.ag-we-range').includes(dragSlider), 'Slider node must stay connected during drag');
    }
    dragSlider.dispatchEvent({ type: 'change', target: dragSlider });
    dragSlider.dispatchEvent({ type: 'pointerup', target: dragSlider });
    assert.ok(modal.querySelectorAll('.ag-we-range').includes(dragSlider), 'Slider node must stay connected after commit');
    assert.equal(runtime.getSettings().wallpaperOpacity, 88);

    // ------------------------------------------------------------------
    // 2. Scene, Web, Video (blur pause + decoder release), and Slideshow
    // ------------------------------------------------------------------
    console.log('[verify-e2e] 2. Checking Scene, Web, Video, and Image Slideshow...');
    let wpRoot = env.document.getElementById('ag-we-wallpaper-root');
    assert.ok(wpRoot);
    assert.equal(env.document.documentElement.getAttribute('data-we-wallpaper'), 'on');

    // Scene iframe + we:event ready + pointer forwarding
    let iframe = wpRoot.querySelector('iframe.ag-we-live-frame');
    assert.ok(iframe, 'Expected Scene iframe');
    assert.ok(iframe.src.startsWith(`${baseUrl}/scene-live/index.html?`), `Unexpected Scene iframe src: ${iframe.src}`);
    assert.ok(iframe.src.includes('type=scene'));
    const poster = wpRoot.querySelector('.ag-we-wp-poster');
    assert.ok(poster);

    env.windowObj.dispatchEvent({
      type: 'message',
      source: iframe.contentWindow,
      data: { type: 'we:event', event: 'ready', stats: { fps: 30 } },
    });
    assert.equal(poster.classList.contains('is-hidden'), true, 'Poster should fade out on ready event');

    env.stats.postMessages.length = 0;
    env.windowObj.dispatchEvent({ type: 'mousemove', clientX: 640, clientY: 400, buttons: 0 });
    await sleep(40);
    assert.ok(
      env.stats.postMessages.some((m) => m.msg?.type === 'we:cmd' && m.msg?.action === 'pointer'),
      'Expected pointer coordinates forwarded to live iframe',
    );

    // Switch to Web wallpaper
    runtime.selectWallpaper(webWp.id);
    iframe = wpRoot.querySelector('iframe.ag-we-live-frame');
    assert.ok(iframe && iframe.src.includes('type=web'), 'Expected Web live iframe');

    // Switch to Video wallpaper + blur pause + focus resume + decoder release on switch
    runtime.selectWallpaper(videoWp.id);
    const videoEl = wpRoot.querySelector('video');
    assert.ok(videoEl, 'Expected <video> element for video wallpaper');
    assert.ok(videoEl.src.includes(`/media/${encodeURIComponent(videoWp.id)}`));
    const pausesBeforeBlur = env.stats.videoCalls.pause;
    env.windowObj.dispatchEvent({ type: 'blur' });
    assert.ok(env.stats.videoCalls.pause > pausesBeforeBlur, 'Video should pause on window blur');
    const playsBeforeFocus = env.stats.videoCalls.play;
    env.windowObj.dispatchEvent({ type: 'focus' });
    assert.ok(env.stats.videoCalls.play > playsBeforeFocus, 'Video should resume on window focus');

    // Verify bidirectional wallpaperDim + optical vs overlay darkening modes
    runtime.applySettingsPatch({ wallpaperDim: -40, wallpaperDimMode: 'optical' });
    const wpFilterOpt = env.document.documentElement.style.getPropertyValue('--we-wp-filter');
    const wpDimBgOpt = env.document.documentElement.style.getPropertyValue('--we-wp-dim-bg');
    assert.ok(wpFilterOpt.includes('brightness(') && wpFilterOpt.includes('contrast(') && wpFilterOpt.includes('saturate('), 'Optical dim must lower brightness with contrast/saturate');
    assert.ok(wpDimBgOpt.startsWith('rgba(4, 6, 10,'), `Expected dark optical scrim, got ${wpDimBgOpt}`);

    runtime.applySettingsPatch({ wallpaperDim: -40, wallpaperDimMode: 'overlay' });
    const wpFilterOv = env.document.documentElement.style.getPropertyValue('--we-wp-filter');
    const wpDimBgOv = env.document.documentElement.style.getPropertyValue('--we-wp-dim-bg');
    assert.equal(wpFilterOv.includes('brightness('), false, 'Overlay dim must not inject optical brightness filter');
    assert.equal(wpDimBgOv, 'rgba(8, 10, 14, 0.4000)');

    runtime.applySettingsPatch({ wallpaperDim: 25 });
    assert.equal(env.document.documentElement.style.getPropertyValue('--we-wp-dim-bg'), 'rgba(246, 248, 252, 0.2500)');
    runtime.applySettingsPatch({ wallpaperDim: 0 });
    assert.equal(env.document.documentElement.style.getPropertyValue('--we-wp-dim-bg'), 'transparent');

    // Switch to Image Slideshow & assert video decoder cleanup
    const loadsBeforeSwitch = env.stats.videoCalls.load;
    const removedSrcBeforeSwitch = env.stats.videoCalls.removedSrc;
    runtime.selectWallpaper(slideWp.id);
    assert.ok(env.stats.videoCalls.load > loadsBeforeSwitch, 'Video load() decoder release expected on switch');
    assert.ok(env.stats.videoCalls.removedSrc > removedSrcBeforeSwitch, 'Video removeAttribute(src) expected on switch');
    const slides = wpRoot.querySelectorAll('.ag-we-wp-slide');
    assert.equal(slides.length, 2, 'Expected 2 crossfade slide <img> nodes for preset slideshow');
    assert.equal(slides[0].classList.contains('is-active'), true);

    // ------------------------------------------------------------------
    // 3. Library Filters, Hide/Restore, and Auto-Rotation
    // ------------------------------------------------------------------
    console.log('[verify-e2e] 3. Checking Library filters, hide/restore, and auto-rotation...');
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, Math.min(48, items.length));
    if (items.length > 48) {
      const moreWrap = modal.querySelector('.ag-we-grid-more');
      assert.ok(moreWrap, 'Expected .ag-we-grid-more footer when items > 48');
      const moreBtn = moreWrap.querySelector('button');
      assert.ok(moreBtn, 'Expected load-more button');
      moreBtn.click();
      assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, Math.min(96, items.length));
    }

    // Filter by source = 'custom' -> isolates the 4 synthetic test wallpapers
    const sourceSel = modal.querySelector('[data-ag-we-filter-source="1"]');
    assert.ok(sourceSel, 'Expected source filter select');
    sourceSel.value = 'custom';
    sourceSel.dispatchEvent({ type: 'change', target: sourceSel });
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, 4);

    // Filter by search input
    const searchInput = modal.querySelector('[data-ag-we-search="1"]');
    searchInput.value = 'E2E Video';
    searchInput.dispatchEvent({ type: 'input', target: searchInput });
    await waitFor(() => modal.querySelectorAll('[data-ag-we-card]').length === 1, 2000, 'search filter E2E Video');
    assert.ok(modal.querySelector(`[data-ag-we-card="${videoWp.id}"]`));

    // Clear search & filter by type chips (keep only 'scene')
    searchInput.value = '';
    searchInput.dispatchEvent({ type: 'input', target: searchInput });
    await waitFor(() => modal.querySelectorAll('[data-ag-we-card]').length === 4, 2000, 'clear search restore 4 custom');
    for (const t of ['web', 'video', 'image']) {
      modal.querySelector(`[data-ag-we-filter-type="${t}"]`).click();
    }
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, 1);
    assert.ok(modal.querySelector(`[data-ag-we-card="${sceneWp.id}"]`));
    // Restore type chips
    for (const t of ['web', 'video', 'image']) {
      modal.querySelector(`[data-ag-we-filter-type="${t}"]`).click();
    }
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, 4);

    // Hide a wallpaper via UI button, check hidden filter, then restore all
    modal.querySelector(`[data-ag-we-hide-btn="${webWp.id}"]`).click();
    await waitFor(() => (runtime.getSettings().hiddenIds || []).includes(webWp.id), 3000, 'hiddenIds update');
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, 3);

    const visSel = modal.querySelector('[data-ag-we-filter-vis="1"]');
    visSel.value = 'hidden';
    visSel.dispatchEvent({ type: 'change', target: visSel });
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, 1);
    assert.ok(modal.querySelector(`[data-ag-we-card="${webWp.id}"]`));

    modal.querySelector('[data-ag-we-restore-all="1"]').click();
    await waitFor(() => (runtime.getSettings().hiddenIds || []).length === 0, 3000, 'restore all hidden');
    visSel.value = 'visible';
    visSel.dispatchEvent({ type: 'change', target: visSel });
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, 4);

    // Restore source filter back to 'all'
    sourceSel.value = 'all';
    sourceSel.dispatchEvent({ type: 'change', target: sourceSel });
    assert.equal(modal.querySelectorAll('[data-ag-we-card]').length, Math.min(48, items.length));

    // Auto-rotation nextNow()
    const beforeRotId = runtime.getSettings().activeId;
    const rotRes = runtime.rotationController.nextNow();
    assert.equal(rotRes.ok, true);
    assert.notEqual(rotRes.id, beforeRotId);
    assert.equal(runtime.getSettings().activeId, rotRes.id);

    // ------------------------------------------------------------------
    // 4. Independent Font Engine
    // ------------------------------------------------------------------
    console.log('[verify-e2e] 4. Checking independent Font engine...');
    runtime.applySettingsPatch({
      fontsEnabled: true,
      uiFontFamily: 'Inter',
      codeFontFamily: 'JetBrains Mono',
      uiFontSize: 15,
      codeFontSize: 13,
    });
    const fontStyleEl = env.document.getElementById('ag-we-fonts-css');
    assert.ok(fontStyleEl, '#ag-we-fonts-css must be created');
    assert.equal(env.document.documentElement.getAttribute('data-we-fonts'), 'on');
    assert.ok(fontStyleEl.textContent.includes('"Inter"'));
    assert.ok(fontStyleEl.textContent.includes('"JetBrains Mono"'));
    assert.ok(fontStyleEl.textContent.includes('15px'));
    assert.ok(fontStyleEl.textContent.includes('13px'));
    assert.ok(fontStyleEl.textContent.includes(':not(.katex)'));

    // ------------------------------------------------------------------
    // 5. Browser Hole Protection
    // ------------------------------------------------------------------
    console.log('[verify-e2e] 5. Checking Browser Hole protection...');
    env.document.body.setAttribute('data-has-browser-hole', 'true');
    await waitFor(
      () => env.document.documentElement.getAttribute('data-we-wallpaper-hole') === '1',
      2000,
      'data-we-wallpaper-hole=1',
    );
    assert.equal(wpRoot.hidden, true);
    assert.equal(wpRoot.style.display, 'none');

    env.document.body.removeAttribute('data-has-browser-hole');
    await waitFor(
      () => env.document.documentElement.getAttribute('data-we-wallpaper-hole') === null,
      2000,
      'data-we-wallpaper-hole cleared',
    );
    assert.equal(wpRoot.hidden, false);

    // ------------------------------------------------------------------
    // 6. Glass ON -> OFF Lifecycle + runtime.destroy()
    // ------------------------------------------------------------------
    console.log('[verify-e2e] 6. Checking Glass ON -> OFF lifecycle...');
    glassChild = spawn(process.execPath, [GLASS_MAIN], {
      env: { ...process.env, AGY_WE_DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const beaconPath = path.join(dataDir, 'glass-subpackage.json');
    await waitFor(() => existsSync(beaconPath), 5000, 'glass beacon');

    const glassOnStatus = await runtime.checkGlassStatus();
    assert.equal(glassOnStatus.enabled, true, 'Glass subpackage should be detected as enabled');
    await waitFor(() => Boolean(env.document.getElementById('ag-we-glass-css')), 3000, '#ag-we-glass-css mounted');
    assert.equal(env.document.documentElement.getAttribute('data-we-glass-active'), 'on');
    assert.ok(env.document.documentElement.style.getPropertyValue('--we-glass-blur'));

    // Repeated onGlassStateChanged heartbeats with partial server settings must NOT overwrite custom bubble mode or destroy Studio selects
    runtime.openStudio('glass');
    const bubbleSel = modal.querySelector('[data-ag-we-surface-mode="chatBubble"]');
    assert.ok(bubbleSel, 'Expected chatBubble select in Studio glass tab');
    runtime.applySettingsPatch({ chatBubbleGlassMode: 'custom', chatBubbleBlur: 24, chatBubbleTransparency: 100 });
    const bubbleSelAfterCustom = modal.querySelector('[data-ag-we-surface-mode="chatBubble"]');
    const partialServerSettings = { ...runtime.getSettings() };
    delete partialServerSettings.chatBubbleGlassMode;
    delete partialServerSettings.chatBubbleBlur;
    delete partialServerSettings.chatBubbleTransparency;
    await runtime.onGlassStateChanged(true, partialServerSettings);
    assert.equal(runtime.getSettings().chatBubbleGlassMode, 'custom', 'onGlassStateChanged must preserve custom bubble mode');
    assert.equal(modal.querySelector('[data-ag-we-surface-mode="chatBubble"]'), bubbleSelAfterCustom, 'Unchanged glass heartbeat must not rebuild Studio select nodes');

    // Left/right sidebar corner presets, corner toggles, and live numeric inputs update CSS vars cleanly
    modal.querySelector('[data-ag-we-corner-preset="leftSidebar:square"]').click();
    assert.equal(env.document.documentElement.style.getPropertyValue('--we-glass-left-radius'), '0px 0px 0px 0px');
    assert.equal(modal.querySelector('[data-ag-we-corner-summary="leftSidebar"]').textContent, '0 / 0 / 0 / 0 px');
    modal.querySelector('[data-ag-we-corner-toggle="leftSidebar:tl"]').click();
    assert.equal(env.document.documentElement.style.getPropertyValue('--we-glass-left-radius'), '8px 0px 0px 0px');
    const trInput = modal.querySelector('[data-ag-we-corner-input="leftSidebar:tr"]');
    trInput.value = '14';
    trInput.dispatchEvent({ type: 'input', target: trInput });
    await waitFor(
      () => env.document.documentElement.style.getPropertyValue('--we-glass-left-radius') === '8px 14px 0px 0px',
      2000,
      'live input leftSidebar tr=14',
    );
    trInput.dispatchEvent({ type: 'change', target: trInput });
    assert.equal(env.document.documentElement.style.getPropertyValue('--we-glass-left-radius'), '8px 14px 0px 0px');
    modal.querySelector('[data-ag-we-corner-preset="leftSidebar:win11"]').click();
    assert.equal(env.document.documentElement.style.getPropertyValue('--we-glass-left-radius'), '8px 8px 0px 0px');
    modal.querySelector('[data-ag-we-corner-preset="leftSidebar:inner"]').click();
    assert.equal(env.document.documentElement.style.getPropertyValue('--we-glass-left-radius'), '0px 8px 8px 0px');
    runtime.closeStudio();

    // Kill glass sidecar -> checkGlassStatus turns glass OFF without touching wallpaper or fonts
    const glassExit = new Promise((resolve) => glassChild.once('exit', resolve));
    glassChild.kill('SIGTERM');
    await glassExit;
    glassChild = null;

    const glassOffStatus = await runtime.checkGlassStatus();
    assert.equal(glassOffStatus.enabled, false);
    assert.equal(env.document.getElementById('ag-we-glass-css'), null, '#ag-we-glass-css must be removed');
    for (const attr of env.document.documentElement.getAttributeNames()) {
      assert.ok(!attr.startsWith('data-we-glass-'), `Stray glass attr after disable: ${attr}`);
    }
    for (const prop of env.document.documentElement.style.keys()) {
      assert.ok(!prop.startsWith('--we-glass-') && !prop.startsWith('--we-readability-'), `Stray glass var: ${prop}`);
    }

    // Wallpaper and Fonts must remain 100% active and intact!
    assert.ok(env.document.getElementById('ag-we-wallpaper-root'));
    assert.equal(env.document.documentElement.getAttribute('data-we-wallpaper'), 'on');
    assert.ok(env.document.getElementById('ag-we-fonts-css'));
    assert.equal(env.document.documentElement.getAttribute('data-we-fonts'), 'on');

    // runtime.destroy() removes everything cleanly
    console.log('[verify-e2e] 7. Checking runtime.destroy() cleanup...');
    runtime.destroy();
    assert.equal(env.document.getElementById('ag-we-core-css'), null);
    assert.equal(env.document.getElementById('ag-we-wallpaper-root'), null);
    assert.equal(env.document.getElementById('ag-we-fonts-css'), null);
    assert.equal(env.document.getElementById('ag-we-settings-sec'), null);
    assert.equal(env.document.getElementById('ag-we-quick-fab'), null);
    assert.equal(env.document.getElementById('ag-we-studio-modal'), null);
    assert.equal(env.document.documentElement.getAttribute('data-we-wallpaper'), null);
    assert.equal(env.document.documentElement.getAttribute('data-we-fonts'), null);
    assert.equal(env.document.documentElement.getAttribute('data-we-theme'), null);
    assert.equal(vmContext.__agWeRuntime, undefined);
    assert.equal(env.stats.innerHtmlWrites, 0);

    console.log('[verify-e2e] ALL CHECKS PASSED');
  } finally {
    if (glassChild && !glassChild.killed) {
      try { glassChild.kill('SIGKILL'); } catch {}
    }
    if (mediaServer) {
      await mediaServer.stop().catch(() => {});
    }
    if (prevSteamRoot === undefined) delete process.env.AGY_WE_STEAM_ROOT;
    else process.env.AGY_WE_STEAM_ROOT = prevSteamRoot;
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

await runTests();
