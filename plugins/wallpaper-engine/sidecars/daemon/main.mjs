import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const DEFAULT_APP_ROOT = fs.existsSync(path.join(PLUGIN_ROOT, 'server', 'media-server.mjs'))
  ? PLUGIN_ROOT
  : REPO_ROOT;

const loadAppModule = (relPath) => import(pathToFileURL(path.join(DEFAULT_APP_ROOT, relPath)).href);

const [
  { CdpSession, getBrowserWsUrl, isEligibleTarget, listPages, readDevToolsPort },
  { atomicWriteFileP, readConfig, resolveDataDir },
  { createGlassBridge },
  { createMediaServer },
] = await Promise.all([
  loadAppModule('shared/cdp-client.mjs'),
  loadAppModule('server/config-store.mjs'),
  loadAppModule('server/glass-bridge.mjs'),
  loadAppModule('server/media-server.mjs'),
]);
const VERSION = '1.0.0';

function serializeForEval(val) {
  return JSON.stringify(val === undefined ? null : val).replace(/[<>/\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

export function createWallpaperDaemon({
  dataDir = resolveDataDir(),
  pluginRoot = DEFAULT_APP_ROOT,
  pollIntervalMs = 2500,
  glassPollMs = 1500,
  portFile = null,
  silent = false,
} = {}) {
  const resolvedDataDir = path.resolve(dataDir);
  const resolvedPluginRoot = path.resolve(pluginRoot);
  const daemonStatePath = path.join(resolvedDataDir, 'daemon-state.json');
  const clientBundlePath = path.join(resolvedPluginRoot, 'dist', 'client-bundle.js');

  const log = (...args) => {
    if (!silent) console.error('[wallpaper-engine]', ...args);
  };

  let running = false;
  let shuttingDown = false;
  let tickTimer = null;
  let tickInFlight = false;
  let stopGlassWatch = null;
  let browserSession = null;
  let browserPort = null;

  const sessions = new Map(); // wsUrl -> entry
  let clientBundleCache = { sig: '', code: '', hash: '' };
  let glassState = { enabled: false, version: null, port: null, reason: 'init' };
  let glassBundleCode = '';
  let glassBundleSig = '';

  const glassBridge = createGlassBridge({ dataDir: resolvedDataDir });
  const mediaServer = createMediaServer({
    dataDir: resolvedDataDir,
    appRoot: resolvedPluginRoot,
    glassBridge,
    onSettingsChanged: (settings) => {
      void broadcastSettingsToPages(settings).catch(() => {});
    },
  });

  function loadClientBundle() {
    try {
      const st = fs.statSync(clientBundlePath);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (clientBundleCache.sig === sig && clientBundleCache.code) {
        return clientBundleCache;
      }
      const code = fs.readFileSync(clientBundlePath, 'utf8');
      const hash = crypto.createHash('sha256').update(code).digest('hex').slice(0, 12);
      clientBundleCache = { sig, code, hash };
      return clientBundleCache;
    } catch {
      return { sig: '', code: '', hash: '' };
    }
  }

  function buildClientBootstrapExpr(baseUrl) {
    const { code, hash } = loadClientBundle();
    if (!code) return '';
    return `(() => {
      try {
        if (typeof window === 'undefined' || typeof document === 'undefined') return { ok: false, status: 'no-dom' };
        const mountNow = () => {
          try {
            const cur = window.__agWeRuntime;
            if (cur && cur.baseUrl === ${serializeForEval(baseUrl)} && cur.__codeHash === ${serializeForEval(hash)}) {
              return { ok: true, status: 'reused' };
            }
            ${code}
            const api = globalThis.__agWeClientBundle || window.__agWeClientBundle;
            if (!api || typeof api.mount !== 'function') return { ok: false, status: 'no-mount' };
            const rt = api.mount({ baseUrl: ${serializeForEval(baseUrl)}, version: ${serializeForEval(VERSION)} });
            if (rt) rt.__codeHash = ${serializeForEval(hash)};
            return { ok: true, status: 'mounted' };
          } catch (err) {
            return { ok: false, error: String(err && err.message ? err.message : err) };
          }
        };
        if (document.readyState === 'loading') {
          if (!window.__agWeDomReadyQueued) {
            window.__agWeDomReadyQueued = true;
            document.addEventListener('DOMContentLoaded', () => {
              window.__agWeDomReadyQueued = false;
              mountNow();
            }, { once: true });
          }
          return { ok: true, status: 'deferred-dom-loading' };
        }
        return mountNow();
      } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      }
    })()`;
  }

  function buildGlassEnableExpr(bundleCode, settings, bundleSig = '', onlyIfUnmounted = false) {
    return `(() => {
      try {
        if (typeof window === 'undefined' || typeof document === 'undefined') return false;
        const applyNow = () => {
          try {
            if (${JSON.stringify(Boolean(onlyIfUnmounted))} && window.__agWeGlassSubpackage && window.__agWeGlassBundleSig === ${serializeForEval(bundleSig)} && typeof window.__agWeGlassSubpackage.isMounted === 'function' && window.__agWeGlassSubpackage.isMounted()) {
              return;
            }
            if (${JSON.stringify(Boolean(bundleCode))} && (!window.__agWeGlassSubpackage || window.__agWeGlassBundleSig !== ${serializeForEval(bundleSig)})) {
              ${bundleCode}
              window.__agWeGlassBundleSig = ${serializeForEval(bundleSig)};
            }
            if (window.__agWeRuntime && typeof window.__agWeRuntime.onGlassStateChanged === 'function') {
              void window.__agWeRuntime.onGlassStateChanged(true, ${serializeForEval(settings)});
            } else if (window.__agWeGlassSubpackage && typeof window.__agWeGlassSubpackage.applyGlass === 'function') {
              window.__agWeGlassSubpackage.applyGlass(${serializeForEval(settings)});
            }
          } catch {}
        };
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', applyNow, { once: true });
        } else {
          applyNow();
        }
        return true;
      } catch {
        return false;
      }
    })()`;
  }

  function buildGlassDisableExpr() {
    return `(() => {
      try {
        if (window.__agWeRuntime && typeof window.__agWeRuntime.onGlassStateChanged === 'function') {
          void window.__agWeRuntime.onGlassStateChanged(false);
        } else if (window.__agWeGlassSubpackage && typeof window.__agWeGlassSubpackage.disposeGlassLayer === 'function') {
          window.__agWeGlassSubpackage.disposeGlassLayer();
        }
      } catch {}
      return true;
    })()`;
  }

  async function writeDaemonState(port, baseUrl) {
    const payload = {
      pid: process.pid,
      port,
      baseUrl,
      version: VERSION,
      startedAt: new Date().toISOString(),
    };
    await atomicWriteFileP(daemonStatePath, JSON.stringify(payload, null, 2) + '\n');
  }

  function removeOwnDaemonState() {
    try {
      if (!fs.existsSync(daemonStatePath)) return;
      const raw = fs.readFileSync(daemonStatePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Number(parsed.pid) === process.pid) {
        fs.unlinkSync(daemonStatePath);
      }
    } catch {
      /* ignore */
    }
  }

  async function broadcastSettingsToPages(settings) {
    const expr = `(() => {
      try {
        if (window.__agWeRuntime && typeof window.__agWeRuntime.applySettingsPatch === 'function') {
          window.__agWeRuntime.applySettingsPatch(${serializeForEval(settings)}, { skipPersist: true });
          return true;
        }
      } catch {}
      return false;
    })()`;
    await Promise.allSettled(
      [...sessions.values()]
        .filter((e) => !e.session.closed)
        .map((e) => e.session.evaluate(expr, false, 3000).catch(() => {}))
    );
  }

  async function pushGlassToEntry(entry, force = false) {
    if (!entry || entry.session.closed) return;
    if (glassState.enabled && glassBundleCode) {
      const onlyIfUnmounted = !force && entry.glassPushedEnabled && entry.lastGlassSig === glassBundleSig && Boolean(entry.glassScriptId);
      const settings = readConfig(resolvedDataDir);
      const expr = buildGlassEnableExpr(glassBundleCode, settings, glassBundleSig, onlyIfUnmounted);
      if (entry.glassScriptId && entry.lastGlassSig !== glassBundleSig) {
        await entry.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.glassScriptId }).catch(() => {});
        entry.glassScriptId = null;
      }
      if (!entry.glassScriptId) {
        const addRes = await entry.session.send('Page.addScriptToEvaluateOnNewDocument', { source: expr }).catch(() => null);
        if (addRes && addRes.identifier) {
          entry.glassScriptId = addRes.identifier;
          entry.lastGlassSig = glassBundleSig;
        }
      }
      await entry.session.evaluate(expr, false, 3500).catch(() => {});
      entry.glassPushedEnabled = true;
    } else if (entry.glassPushedEnabled || entry.glassScriptId) {
      if (entry.glassScriptId) {
        await entry.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.glassScriptId }).catch(() => {});
        entry.glassScriptId = null;
      }
      entry.lastGlassSig = '';
      entry.glassPushedEnabled = false;
      await entry.session.evaluate(buildGlassDisableExpr(), false, 3000).catch(() => {});
    }
  }

  async function refreshGlassBundleFromBridge() {
    if (!glassState.enabled) return false;
    const fetched = await glassBridge.fetchGlassBundle().catch(() => null);
    if (!fetched) return false;
    const contentHash = crypto.createHash('sha256').update(fetched).digest('hex').slice(0, 12);
    const sig = `${glassState.port || ''}:${glassState.version || ''}:${contentHash}`;
    if (glassBundleCode !== fetched || glassBundleSig !== sig) {
      glassBundleCode = fetched;
      glassBundleSig = sig;
      return true;
    }
    return false;
  }

  async function handleGlassStateChange(status) {
    glassState = status || { enabled: false, version: null, port: null, reason: 'unknown' };
    if (glassState.enabled) {
      await refreshGlassBundleFromBridge();
    } else {
      glassBundleCode = '';
      glassBundleSig = '';
    }
    await Promise.allSettled([...sessions.values()].map((entry) => pushGlassToEntry(entry, true)));
  }

  async function probeAttachedEntry(entry, baseUrl, codeHash) {
    if (!entry || entry.session.closed) return { needClient: false, needGlass: false };
    const wantGlass = Boolean(glassState.enabled && glassBundleCode);
    const expr = `(() => {
      try {
        if (typeof window === 'undefined' || typeof document === 'undefined') return { needClient: false, needGlass: false };
        if (document.readyState === 'loading') return { needClient: false, needGlass: false };
        const rt = window.__agWeRuntime;
        const clientOk = Boolean(rt && rt.baseUrl === ${serializeForEval(baseUrl)} && rt.__codeHash === ${serializeForEval(codeHash)});
        const sub = window.__agWeGlassSubpackage;
        const mounted = Boolean(sub && typeof sub.isMounted === 'function' && sub.isMounted());
        const glassOk = ${wantGlass ? `Boolean(mounted && window.__agWeGlassBundleSig === ${serializeForEval(glassBundleSig)})` : `!mounted`};
        return { needClient: !clientOk, needGlass: !glassOk };
      } catch {
        return { needClient: true, needGlass: true };
      }
    })()`;
    const res = await entry.session.evaluate(expr, true, 2500).catch(() => null);
    if (!res || typeof res !== 'object') {
      return { needClient: true, needGlass: wantGlass || entry.glassPushedEnabled };
    }
    return {
      needClient: Boolean(res.needClient),
      needGlass: Boolean(res.needGlass),
    };
  }

  async function healAttachedEntry(entry) {
    if (!entry || entry.session.closed) return;
    const baseUrl = mediaServer.getBaseUrl();
    const { hash } = loadClientBundle();
    if (!hash) return;
    const wantGlass = Boolean(glassState.enabled && glassBundleCode);
    const scriptOutdated =
      !entry.clientScriptId ||
      entry.codeHash !== hash ||
      (wantGlass && (!entry.glassScriptId || entry.lastGlassSig !== glassBundleSig)) ||
      (!wantGlass && (entry.glassPushedEnabled || entry.glassScriptId));
    if (scriptOutdated) {
      await injectEntry(entry);
      return;
    }
    const probe = await probeAttachedEntry(entry, baseUrl, hash);
    if (probe.needClient) {
      await injectEntry(entry);
    } else if (probe.needGlass) {
      await pushGlassToEntry(entry, true);
    }
  }

  async function injectEntry(entry) {
    if (!entry || entry.session.closed) return;
    const baseUrl = mediaServer.getBaseUrl();
    const { hash } = loadClientBundle();
    const expr = buildClientBootstrapExpr(baseUrl);
    if (!expr) return;

    if (entry.clientScriptId && entry.codeHash !== hash) {
      await entry.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.clientScriptId }).catch(() => {});
      entry.clientScriptId = null;
    }
    if (!entry.clientScriptId) {
      const addRes = await entry.session.send('Page.addScriptToEvaluateOnNewDocument', { source: expr }).catch(() => null);
      if (addRes && addRes.identifier) {
        entry.clientScriptId = addRes.identifier;
        entry.codeHash = hash;
      }
    }
    await entry.session.evaluate(expr, false, 5000).catch(() => {});
    await pushGlassToEntry(entry);
  }

  async function attachTarget(target) {
    const wsUrl = target.webSocketDebuggerUrl;
    if (!wsUrl || sessions.has(wsUrl)) return;
    let session;
    try {
      session = await CdpSession.connect(wsUrl, 3500);
    } catch {
      return;
    }
    if (!running || shuttingDown) {
      session.close();
      return;
    }
    const entry = {
      wsUrl,
      targetId: target.id || '',
      url: String(target.url || ''),
      title: String(target.title || ''),
      session,
      clientScriptId: null,
      codeHash: '',
      glassScriptId: null,
      lastGlassSig: '',
      glassPushedEnabled: false,
      healTimer: null,
    };
    sessions.set(wsUrl, entry);

    session.onClose = () => {
      if (entry.healTimer) {
        clearTimeout(entry.healTimer);
        entry.healTimer = null;
      }
      if (sessions.get(wsUrl) === entry) {
        sessions.delete(wsUrl);
      }
    };

    try {
      await session.send('Page.enable', {}, 3000).catch(() => {});
      await session.send('Runtime.enable', {}, 3000).catch(() => {});

      const onDomLoad = () => {
        if (!running || entry.session.closed) return;
        if (entry.healTimer) clearTimeout(entry.healTimer);
        entry.healTimer = setTimeout(() => {
          entry.healTimer = null;
          if (!running || entry.session.closed) return;
          void injectEntry(entry).catch(() => {});
        }, 60);
        entry.healTimer.unref?.();
      };
      session.on('Page.domContentLoadedEventFired', onDomLoad);
      session.on('Page.loadEventFired', onDomLoad);

      await injectEntry(entry);
    } catch {
      session.close();
      sessions.delete(wsUrl);
    }
  }

  function closeBrowserSession() {
    if (browserSession) {
      const bs = browserSession;
      browserSession = null;
      browserPort = null;
      try { bs.close(); } catch {}
    }
  }

  async function ensureBrowserDiscovery(port) {
    if (!running || shuttingDown || !port) return;
    if (browserSession && !browserSession.closed && browserPort === port) return;
    closeBrowserSession();
    try {
      const browserWs = await getBrowserWsUrl(port);
      if (!browserWs || !running || shuttingDown) return;
      const bs = await CdpSession.connect(browserWs, 2000);
      if (!running || shuttingDown) {
        bs.close();
        return;
      }
      browserSession = bs;
      browserPort = port;
      bs.onClose = () => {
        if (browserSession === bs) {
          browserSession = null;
          browserPort = null;
        }
      };
      let discoveryScanTimer = null;
      const scheduleDiscoveryTick = () => {
        if (!running || shuttingDown || discoveryScanTimer) return;
        discoveryScanTimer = setTimeout(() => {
          discoveryScanTimer = null;
          if (running && !shuttingDown) void tick();
        }, 150);
        discoveryScanTimer.unref?.();
      };
      const triggerScan = (params) => {
        const info = params?.targetInfo;
        if (info && info.type === 'page' && isEligibleTarget({ ...info, webSocketDebuggerUrl: 'ws://check' })) {
          scheduleDiscoveryTick();
        }
      };
      bs.on('Target.targetCreated', triggerScan);
      bs.on('Target.targetInfoChanged', triggerScan);
      bs.on('Target.targetDestroyed', scheduleDiscoveryTick);
      await bs.send('Target.setDiscoverTargets', { discover: true }, 2000).catch(() => {});
    } catch {
      closeBrowserSession();
    }
  }

  async function tick() {
    if (!running || shuttingDown || tickInFlight) return;
    tickInFlight = true;
    try {
      const cdpPort = readDevToolsPort(portFile);
      if (!cdpPort) {
        closeBrowserSession();
        return;
      }
      let pages = [];
      try {
        pages = await listPages(cdpPort);
      } catch {
        closeBrowserSession();
        return;
      }
      void ensureBrowserDiscovery(cdpPort);

      const activeUrls = new Set(pages.map((p) => p.webSocketDebuggerUrl));
      if (glassState.enabled && !glassBundleCode) {
        const bundleUpdated = await refreshGlassBundleFromBridge();
        if (bundleUpdated) {
          await Promise.allSettled([...sessions.values()].map((entry) => pushGlassToEntry(entry, true)));
        }
      }
      for (const [wsUrl, entry] of [...sessions.entries()]) {
        if (entry.session.closed || !activeUrls.has(wsUrl)) {
          if (entry.healTimer) {
            clearTimeout(entry.healTimer);
            entry.healTimer = null;
          }
          entry.session.close();
          sessions.delete(wsUrl);
        }
      }

      await Promise.allSettled(pages.map((t) => {
        const existing = sessions.get(t.webSocketDebuggerUrl);
        if (existing && !existing.session.closed) {
          return healAttachedEntry(existing);
        }
        return attachTarget(t);
      }));
    } finally {
      tickInFlight = false;
    }
  }

  async function start() {
    if (running) return;
    running = true;
    const { port, baseUrl } = await mediaServer.start();
    await writeDaemonState(port, baseUrl);
    log(`media-server listening on ${baseUrl} (pid=${process.pid})`);

    const initialGlass = await glassBridge.getGlassStatus().catch(() => null);
    if (initialGlass) {
      await handleGlassStateChange(initialGlass);
    }

    stopGlassWatch = glassBridge.watchGlassState((status) => {
      void handleGlassStateChange(status).catch(() => {});
    }, glassPollMs);

    tickTimer = setInterval(() => {
      void tick();
    }, pollIntervalMs);
    tickTimer.unref?.();
    void tick();

    return { port, baseUrl };
  }

  async function stop() {
    if (shuttingDown) return;
    shuttingDown = true;
    running = false;

    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (stopGlassWatch) {
      try { stopGlassWatch(); } catch {}
      stopGlassWatch = null;
    }
    closeBrowserSession();

    const cleanupExpr = `(() => {
      try { window.__agWeRuntime?.destroy?.(); } catch {}
      try { window.__agWeGlassSubpackage?.disposeGlassLayer?.(); } catch {}
      return true;
    })()`;

    await Promise.allSettled(
      [...sessions.values()].map(async (entry) => {
        if (entry.healTimer) {
          clearTimeout(entry.healTimer);
          entry.healTimer = null;
        }
        if (!entry.session.closed) {
          if (entry.clientScriptId) {
            await entry.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.clientScriptId }).catch(() => {});
          }
          if (entry.glassScriptId) {
            await entry.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.glassScriptId }).catch(() => {});
          }
          await entry.session.evaluate(cleanupExpr, false, 2000).catch(() => {});
          entry.session.close();
        }
      })
    );
    sessions.clear();

    await mediaServer.stop().catch(() => {});
    removeOwnDaemonState();
  }

  return {
    start,
    stop,
    tick,
    mediaServer,
    glassBridge,
  };
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(__filename);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
}

if (isMainEntry()) {
  const daemon = createWallpaperDaemon();

  let exiting = false;
  const handleShutdown = () => {
    if (exiting) return;
    exiting = true;
    const forceTimer = setTimeout(() => process.exit(0), 2500);
    forceTimer.unref?.();
    void daemon.stop().finally(() => process.exit(0));
  };

  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, handleShutdown); } catch {}
  }

  daemon.start().catch((err) => {
    console.error('[wallpaper-engine] fatal startup error:', err?.message || err);
    void daemon.stop().finally(() => process.exit(1));
  });
}
