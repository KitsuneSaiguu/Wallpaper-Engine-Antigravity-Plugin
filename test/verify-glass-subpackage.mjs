/**
 * test/verify-glass-subpackage.mjs
 * Verifies the independent `wallpaper-engine-glass` subpackage sidecar,
 * `server/glass-bridge.mjs` liveness/HTTP detection, and `dist/glass-bundle.js`
 * apply/dispose isolation inside a Node `vm` DOM shim.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createGlassBridge } from '../server/glass-bridge.mjs';
import { DEFAULTS } from '../shared/settings-schema.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const GLASS_MAIN = path.join(REPO_ROOT, 'packages', 'wallpaper-engine-glass', 'sidecars', 'glass', 'main.mjs');
const GLASS_BUNDLE = path.join(REPO_ROOT, 'dist', 'glass-bundle.js');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForBeacon(beaconPath, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(beaconPath)) {
      try {
        const raw = await readFile(beaconPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.port > 0 && parsed.pid > 0) return parsed;
      } catch {
        // retry while atomic write completes
      }
    }
    await sleep(60);
  }
  throw new Error(`Timed out waiting for beacon at ${beaconPath}`);
}

function createLightweightDomShim() {
  class MiniStyle {
    constructor() {
      this._map = new Map();
    }
    setProperty(name, value) {
      this._map.set(String(name), String(value));
    }
    getPropertyValue(name) {
      return this._map.get(String(name)) || '';
    }
    removeProperty(name) {
      const k = String(name);
      const old = this._map.get(k) || '';
      this._map.delete(k);
      return old;
    }
    get length() {
      return this._map.size;
    }
    item(idx) {
      return Array.from(this._map.keys())[idx] || '';
    }
    keys() {
      return Array.from(this._map.keys());
    }
  }

  class MiniClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    add(...tokens) {
      for (const t of tokens) this._set.add(String(t));
    }
    remove(...tokens) {
      for (const t of tokens) this._set.delete(String(t));
    }
    contains(token) {
      return this._set.has(String(token));
    }
  }

  class MiniElement {
    constructor(tagName, ownerDoc) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDoc;
      this.parentNode = null;
      this.children = [];
      this._attrs = new Map();
      this.style = new MiniStyle();
      this.classList = new MiniClassList(this);
      this._textContent = '';
    }
    get id() {
      return this._attrs.get('id') || '';
    }
    set id(val) {
      if (val === null || val === undefined || val === '') this._attrs.delete('id');
      else this._attrs.set('id', String(val));
    }
    get textContent() {
      return this._textContent;
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
    }
    setAttribute(name, val) {
      this._attrs.set(String(name), String(val));
    }
    getAttribute(name) {
      const k = String(name);
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    hasAttribute(name) {
      return this._attrs.has(String(name));
    }
    removeAttribute(name) {
      this._attrs.delete(String(name));
    }
    getAttributeNames() {
      return Array.from(this._attrs.keys());
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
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

  class MiniMutationObserver {
    constructor() {}
    observe() {}
    disconnect() {}
  }

  const document = {
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) {
      return new MiniElement(tag, document);
    },
    getElementById(id) {
      return document.documentElement.findById(id);
    },
  };
  document.documentElement = new MiniElement('html', document);
  document.head = new MiniElement('head', document);
  document.body = new MiniElement('body', document);
  document.documentElement.appendChild(document.head);
  document.documentElement.appendChild(document.body);

  return { document, MutationObserver: MiniMutationObserver };
}

async function runTests() {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ag-we-verify-glass-'));
  const dataDir = path.join(tmpRoot, 'data');
  const beaconPath = path.join(dataDir, 'glass-subpackage.json');

  let child = null;
  try {
    // ------------------------------------------------------------------
    // 1. Spawn glass sidecar & verify beacon + HTTP endpoints + bridge
    // ------------------------------------------------------------------
    console.log('[verify-glass] 1. Spawning glass sidecar...');
    child = spawn(process.execPath, [GLASS_MAIN], {
      env: { ...process.env, AGY_WE_DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrText = '';
    child.stderr?.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

    const exitPromise = new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });

    const beacon = await waitForBeacon(beaconPath);
    assert.equal(beacon.pid, child.pid);
    assert.equal(beacon.version, '1.0.0');
    assert.ok(beacon.port > 0 && beacon.port <= 65535);

    const rowRes = await fetch(`http://127.0.0.1:${beacon.port}/glass-row-state`);
    assert.equal(rowRes.status, 200);
    const rowJson = await rowRes.json();
    assert.equal(rowJson.ok, true);
    assert.equal(rowJson.enabled, true);
    assert.equal(rowJson.version, '1.0.0');

    const bundleRes = await fetch(`http://127.0.0.1:${beacon.port}/glass-bundle.js`);
    assert.equal(bundleRes.status, 200);
    assert.ok((bundleRes.headers.get('content-type') || '').includes('javascript'));
    const sidecarBundleCode = await bundleRes.text();
    assert.ok(sidecarBundleCode.includes('__agWeGlassSubpackage'));

    const bridge = createGlassBridge({ dataDir });
    const statusOn = await bridge.getGlassStatus();
    assert.equal(statusOn.ok, true);
    assert.equal(statusOn.enabled, true);
    assert.equal(statusOn.port, beacon.port);
    assert.equal(statusOn.version, '1.0.0');

    const bridgedBundle = await bridge.fetchGlassBundle();
    assert.ok(typeof bridgedBundle === 'string' && bridgedBundle.includes('__agWeGlassSubpackage'));

    // Track watchGlassState transitions
    const transitions = [];
    const stopWatch = bridge.watchGlassState((st) => transitions.push(st), 300);
    await sleep(120);

    // ------------------------------------------------------------------
    // 2. Kill glass sidecar (SIGTERM) & verify dead PID / unreachable detection
    // ------------------------------------------------------------------
    console.log('[verify-glass] 2. Killing glass sidecar & verifying dead-PID detection...');
    child.kill('SIGTERM');
    await exitPromise;
    child = null;

    // On Windows child.kill('SIGTERM') terminates immediately without running SIGTERM handlers,
    // leaving glass-subpackage.json on disk. glass-bridge MUST detect dead PID / HTTP failure immediately!
    const statusOff = await bridge.getGlassStatus();
    assert.equal(statusOff.ok, true);
    assert.equal(statusOff.enabled, false, `Expected enabled:false after kill, got ${JSON.stringify(statusOff)} (stderr=${stderrText})`);
    assert.equal(await bridge.fetchGlassBundle(), null);

    // Wait for watcher to detect disabled state
    const watchDeadline = Date.now() + 2500;
    while (Date.now() < watchDeadline && !transitions.some((t) => t.enabled === false)) {
      await sleep(80);
    }
    stopWatch();
    assert.ok(transitions.some((t) => t.enabled === true), 'Expected watchGlassState initial enabled=true');
    assert.ok(transitions.some((t) => t.enabled === false), 'Expected watchGlassState enabled=false after kill');

    // Explicit stale-beacon check: live PID (current process) pointing to closed port -> unreachable -> enabled:false
    await writeFile(
      beaconPath,
      JSON.stringify({ pid: process.pid, port: beacon.port, token: 'stale', version: '1.0.0', startedAt: Date.now() }),
      'utf8',
    );
    const staleStatus = await bridge.getGlassStatus();
    assert.equal(staleStatus.enabled, false, 'Stale beacon with live PID but closed port must report enabled:false');

    // ------------------------------------------------------------------
    // 3. Execute dist/glass-bundle.js in Node vm DOM shim & verify isolation
    // ------------------------------------------------------------------
    console.log('[verify-glass] 3. Executing dist/glass-bundle.js in Node vm DOM shim...');
    assert.ok(existsSync(GLASS_BUNDLE), `Expected built bundle at ${GLASS_BUNDLE}`);
    const distBundleCode = await readFile(GLASS_BUNDLE, 'utf8');

    const overlayCalls = [];
    const { document, MutationObserver } = createLightweightDomShim();
    const windowObj = {
      document,
      MutationObserver,
      electronNative: {
        setTitleBarOverlay(opts) {
          overlayCalls.push(opts);
        },
      },
    };
    const context = {
      window: windowObj,
      globalThis: null,
      document,
      MutationObserver,
      navigator: {
        windowControlsOverlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ height: 30 }),
        },
      },
      setTimeout,
      clearTimeout,
      console,
    };
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(distBundleCode, context, { filename: 'dist/glass-bundle.js' });

    const sub = windowObj.__agWeGlassSubpackage;
    assert.ok(sub && typeof sub.applyGlass === 'function' && typeof sub.disposeGlassLayer === 'function');

    // Pre-populate wallpaper + font elements and attributes before applying & disposing glass
    const wpRoot = document.createElement('div');
    wpRoot.id = 'ag-we-wallpaper-root';
    document.body.appendChild(wpRoot);
    document.documentElement.setAttribute('data-we-wallpaper', 'on');
    document.documentElement.style.setProperty('--we-wp-opacity', '0.88');

    const fontsStyle = document.createElement('style');
    fontsStyle.id = 'ag-we-fonts-css';
    fontsStyle.textContent = 'body { font-family: Inter; }';
    document.head.appendChild(fontsStyle);
    document.documentElement.setAttribute('data-we-fonts', 'on');
    document.documentElement.style.setProperty('--we-ui-font', 'Inter');

    // Apply glass with custom per-surface settings
    const applied = sub.applyGlass({
      ...DEFAULTS,
      glassBlur: 24,
      glassTransparency: 40,
      glassMode: {
        settingsWindow: 'custom',
        conversation: 'inherit',
        leftSidebar: 'custom',
        rightSidebar: 'inherit',
      },
      settingsWindowBlur: 30,
      leftSidebarBlur: 14,
      rightSidebarGlass: false,
    });
    assert.equal(applied, true);
    assert.equal(sub.isMounted(), true);

    const glassStyleEl = document.getElementById('ag-we-glass-css');
    assert.ok(glassStyleEl, 'Expected #ag-we-glass-css style tag');
    assert.ok(glassStyleEl.textContent.includes('backdrop-filter'), 'Expected glass CSS rules');
    assert.ok(
      glassStyleEl.textContent.includes('[data-testid="autoscroll-viewport"]') &&
      glassStyleEl.textContent.includes('mask-image: none !important;') &&
      glassStyleEl.textContent.includes('isolation: auto !important;'),
      'Expected autoscroll-viewport Backdrop Root lift rules',
    );
    assert.ok(
      glassStyleEl.textContent.includes('[data-main-content-body]') &&
      glassStyleEl.textContent.includes('margin: 0 !important;') &&
      glassStyleEl.textContent.includes('border-radius: 0 !important;') &&
      glassStyleEl.textContent.includes('::before') &&
      glassStyleEl.textContent.includes('::after'),
      'Expected [data-main-content-body] inset margin/radius & hairline frame removal rules',
    );
    assert.ok(
      glassStyleEl.textContent.includes('--we-glass-sb-item-primary') &&
      glassStyleEl.textContent.includes('--we-glass-sb-item-primary-hover') &&
      glassStyleEl.textContent.includes('[data-testid="new-conversation-button"]'),
      'Expected New Conversation button glass rules',
    );
    assert.ok(
      !glassStyleEl.textContent.includes('[data-testid="sidebar-navigation-items"]') &&
      !glassStyleEl.textContent.includes('[data-testid="project-header"]') &&
      !glassStyleEl.textContent.includes('[data-testid="settings-button"]'),
      'Other left-sidebar buttons must retain native styling',
    );
    assert.ok(
      glassStyleEl.textContent.includes('[data-testid="aux-pane-split"] > div:last-child:not([style*="visibility: hidden"]):not([style*="width: 0px"])') &&
      glassStyleEl.textContent.includes('[data-testid="aux-pane-split"] > div:last-child:is([style*="visibility: hidden"], [style*="width: 0px"])') &&
      glassStyleEl.textContent.includes('[data-side-panel-body]') &&
      glassStyleEl.textContent.includes('[data-side-panel-body]):not([data-has-browser-hole="true"])') === false,
      'Expected single-layer right sidebar, collapsed reset, and flush/transparent [data-side-panel-body] rules',
    );
    assert.ok(
      !glassStyleEl.textContent.includes(':is([data-testid="aux-pane-split"] > div:last-child, [data-side-panel-body])'),
      'Duplicate glass selector combining aux-pane-split and [data-side-panel-body] must be removed',
    );
    assert.ok(
      glassStyleEl.textContent.includes('var(--we-glass-left-radius') &&
      glassStyleEl.textContent.includes('var(--we-glass-right-radius'),
      'Expected left/right sidebar border-radius CSS variables',
    );
    assert.ok(
      glassStyleEl.textContent.includes('pre:has(> :is(.md-code-surface, div.border, div.bg-muted))') &&
      glassStyleEl.textContent.includes('[data-side-panel-body] [data-testid="commentable-content"]'),
      'Expected code block wrapper dedup and right-sidebar symmetrical padding rules',
    );
    assert.ok(overlayCalls.length >= 1, 'Expected applyGlass to call setTitleBarOverlay');
    assert.equal(overlayCalls.at(-1).color, '#00000000');
    assert.equal(overlayCalls.at(-1).height, 30);
    assert.equal(document.documentElement.getAttribute('data-we-glass-active'), 'on');
    assert.equal(document.documentElement.getAttribute('data-we-glass-settings'), 'on');
    assert.equal(document.documentElement.getAttribute('data-we-glass-right-sidebar'), 'off');
    assert.equal(document.documentElement.getAttribute('data-we-glass-bubble'), 'sync');
    assert.equal(document.documentElement.getAttribute('data-we-glass-plugin-card'), 'sync');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-blur'), '24px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-settings-blur'), '30px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-left-blur'), '14px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-bubble-blur'), '24px');
    assert.equal(
      document.documentElement.style.getPropertyValue('--we-glass-bubble-alpha'),
      document.documentElement.style.getPropertyValue('--we-glass-chat-alpha'),
    );
    assert.ok(document.documentElement.style.getPropertyValue('--we-readability-floor'));

    // Verify independent chat bubble glass mode overrides bubble CSS vars without altering conversation vars
    assert.equal(sub.applyGlass({
      ...DEFAULTS,
      conversationBlur: 14,
      conversationTransparency: 50,
      glassMode: { settingsWindow: 'inherit', conversation: 'custom', leftSidebar: 'inherit', rightSidebar: 'inherit' },
      chatBubbleGlassMode: 'custom',
      chatBubbleBlur: 28,
      chatBubbleTransparency: 15,
    }), true);
    assert.equal(document.documentElement.getAttribute('data-we-glass-bubble'), 'custom');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-chat-blur'), '14px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-bubble-blur'), '28px');
    assert.notEqual(
      document.documentElement.style.getPropertyValue('--we-glass-bubble-alpha'),
      document.documentElement.style.getPropertyValue('--we-glass-chat-alpha'),
    );

    // Full-range custom bubble: 0px blur + 100% transparency disables backdrop & sheen cleanly
    assert.equal(sub.applyGlass({
      ...DEFAULTS,
      chatBubbleGlassMode: 'custom',
      chatBubbleBlur: 0,
      chatBubbleTransparency: 100,
    }), true);
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-bubble-alpha'), '0.0000');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-bubble-backdrop'), 'none');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-bubble-bg-image'), 'none');

    // Verify independent pluginCard glass mode & full-range zero-blur/100%-transp controls
    assert.equal(sub.applyGlass({
      ...DEFAULTS,
      glassMode: { settingsWindow: 'inherit', conversation: 'custom', leftSidebar: 'inherit', rightSidebar: 'inherit' },
      conversationBlur: 12,
      pluginCardGlassMode: 'custom',
      pluginCardBlur: 32,
      pluginCardTransparency: 20,
    }), true);
    assert.equal(document.documentElement.getAttribute('data-we-glass-plugin-card'), 'custom');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-chat-blur'), '12px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-plugin-card-blur'), '32px');
    assert.equal(sub.applyGlass({
      ...DEFAULTS,
      pluginCardGlassMode: 'custom',
      pluginCardBlur: 0,
      pluginCardTransparency: 100,
    }), true);
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-plugin-card-alpha'), '0.0000');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-plugin-card-backdrop'), 'none');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-plugin-card-bg-image'), 'none');

    // Verify independent left/right sidebar 4-corner radii CSS variables & cleanup
    assert.equal(sub.applyGlass({
      ...DEFAULTS,
      leftSidebarCorners: { tl: 0, tr: 0, br: 0, bl: 0 },
      rightSidebarCorners: { tl: 8, tr: 12, br: 4, bl: 0 },
    }), true);
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-left-radius'), '0px 0px 0px 0px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-right-radius'), '8px 12px 4px 0px');

    assert.ok(
      glassStyleEl.textContent.includes('[data-testid="overview-panel-host-sibling"]') &&
      glassStyleEl.textContent.includes(':has([data-nested], [role="menu"], .agy-overlay)'),
      'Expected Overview panel and nested submenu Backdrop Root lift glass rules',
    );
    assert.ok(
      glassStyleEl.textContent.includes('[data-main-content-body] div:has(> .sticky.bg-background + div) > .sticky.bg-background + div') &&
      !glassStyleEl.textContent.includes('--we-glass-fill-sticky-header') &&
      !glassStyleEl.textContent.includes('--we-scroll-progress') &&
      !glassStyleEl.textContent.includes('mask-composite: intersect'),
      'Expected clean transparent subpage header without dynamic frosted top bar',
    );

    // Verify glassWindowMode toggles between fullbleed (default) and framed (transparent chat window + surrounding glass) cleanly
    assert.ok(
      glassStyleEl.textContent.includes('[data-we-glass-window-mode="framed"]') &&
      glassStyleEl.textContent.includes('#ag-we-framed-glass-surround'),
      'Expected framed glass window mode CSS rules',
    );
    assert.equal(sub.applyGlass({ ...DEFAULTS }), true);
    assert.equal(document.documentElement.getAttribute('data-we-glass-window-mode'), 'fullbleed');
    assert.equal(document.getElementById('ag-we-framed-glass-surround'), null);
    assert.equal(sub.applyGlass({
      ...DEFAULTS,
      glassWindowMode: 'framed',
      framedSurroundMode: 'custom',
      framedSurroundBlur: 28,
      framedSurroundTransparency: 25,
      framedWindowRadius: 18,
      framedWindowGap: 14,
      framedTextShadow: true,
      framedTextShadowStrength: 70,
    }), true);
    assert.equal(document.documentElement.getAttribute('data-we-glass-window-mode'), 'framed');
    assert.equal(document.documentElement.getAttribute('data-we-glass-framed-surround'), 'custom');
    assert.equal(document.documentElement.getAttribute('data-we-glass-framed-text-shadow'), 'on');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-framed-blur'), '28px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-framed-radius'), '18px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-framed-gap'), '14px');
    assert.equal(document.documentElement.style.getPropertyValue('--we-glass-framed-text-shadow'), '0.700');
    assert.ok(document.getElementById('ag-we-framed-glass-surround'), 'Expected #ag-we-framed-glass-surround in framed mode');
    assert.equal(sub.applyGlass({ ...DEFAULTS, glassWindowMode: 'fullbleed' }), true);
    assert.equal(document.getElementById('ag-we-framed-glass-surround'), null, 'Switching back to fullbleed must remove surround');
    assert.equal(sub.applyGlass({ ...DEFAULTS, glassWindowMode: 'framed', framedTextShadow: false }), true);
    assert.equal(document.documentElement.getAttribute('data-we-glass-framed-text-shadow'), 'off');

    // Dispose glass & verify complete glass removal + 100% wallpaper/font preservation
    const callsBeforeDispose = overlayCalls.length;
    const disposed = sub.disposeGlassLayer();
    assert.equal(disposed, true);
    assert.equal(sub.isMounted(), false);
    assert.equal(document.getElementById('ag-we-glass-css'), null, '#ag-we-glass-css must be removed');
    assert.equal(document.getElementById('ag-we-framed-glass-surround'), null, '#ag-we-framed-glass-surround must be removed on dispose');
    assert.ok(overlayCalls.length > callsBeforeDispose, 'Expected disposeGlassLayer to restore titleBarOverlay');
    assert.notEqual(overlayCalls.at(-1).color, '#00000000', 'Expected restored non-transparent titleBarOverlay color');

    for (const attr of document.documentElement.getAttributeNames()) {
      assert.ok(!attr.startsWith('data-we-glass-'), `Stray glass attr on html: ${attr}`);
    }
    for (const attr of document.body.getAttributeNames()) {
      assert.ok(!attr.startsWith('data-we-glass-'), `Stray glass attr on body: ${attr}`);
    }
    for (const prop of document.documentElement.style.keys()) {
      assert.ok(
        !prop.startsWith('--we-glass-') && !prop.startsWith('--we-readability-'),
        `Stray glass CSS var on html: ${prop}`,
      );
    }

    // Wallpaper and font elements, attrs, and CSS vars remain 100% intact
    assert.ok(document.getElementById('ag-we-wallpaper-root'), 'Wallpaper root must remain intact');
    assert.equal(document.documentElement.getAttribute('data-we-wallpaper'), 'on');
    assert.equal(document.documentElement.style.getPropertyValue('--we-wp-opacity'), '0.88');
    assert.ok(document.getElementById('ag-we-fonts-css'), 'Font style tag must remain intact');
    assert.equal(document.documentElement.getAttribute('data-we-fonts'), 'on');
    assert.equal(document.documentElement.style.getPropertyValue('--we-ui-font'), 'Inter');

    console.log('[verify-glass] ALL CHECKS PASSED');
  } finally {
    if (child && !child.killed) {
      try { child.kill('SIGKILL'); } catch {}
    }
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

await runTests();
