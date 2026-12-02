import { createReadStream, existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS } from '../shared/settings-schema.mjs';
import { readConfig, resolveDataDir, updateConfig } from './config-store.mjs';
import { createGlassBridge } from './glass-bridge.mjs';
import { createSystemFonts } from './system-fonts.mjs';
import { createUploadStore, UPLOAD_BASE64_MAX_BYTES } from './upload-store.mjs';
import {
  entryDirPrefix,
  parseProjectJsonTolerant,
  parseUserPropDefs,
  scanInventory,
  validateCustomWeDir,
} from './wallpaper-scan.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const APP_ROOT = resolve(__dirname, '..');

const CONTROL_JSON_MAX_BYTES = 512 * 1024;
const UPLOAD_JSON_MAX_BYTES = Math.ceil(UPLOAD_BASE64_MAX_BYTES * 1.45) + 512 * 1024;
const INVENTORY_TTL_MS = 5000;

const ALLOWED_ORIGIN_RE =
  /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?|vscode-file:\/\/[a-z0-9._-]*|app:\/\/[a-z0-9._-]*)$/i;

const MIME_MAP = Object.freeze({
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mov: 'video/quicktime',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  apng: 'image/apng',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  xml: 'application/xml',
  wasm: 'application/wasm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
});

function mimeFor(absPath) {
  const base = String(absPath || '');
  const dot = base.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  const ext = base.slice(dot + 1).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

function realpathNative(p) {
  const fn = typeof realpathSync.native === 'function' ? realpathSync.native : realpathSync;
  return fn(p);
}

function stripExtendedWinPrefix(p) {
  const s = String(p || '');
  return /^\\\\\?\\[a-zA-Z]:\\/.test(s) ? s.slice(4) : s;
}

function pathStartsWithin(root, candidate) {
  const r = stripExtendedWinPrefix(root);
  const c = stripExtendedWinPrefix(candidate);
  if (process.platform === 'win32') {
    const rl = r.toLowerCase();
    const cl = c.toLowerCase();
    return cl !== rl && cl.startsWith(rl.endsWith(sep) ? rl : rl + sep);
  }
  return c !== r && c.startsWith(r.endsWith(sep) ? r : r + sep);
}

/**
 * Fail-closed realpath directory fence.
 * Lexical traversal outside rootDir returns 403 even if target does not exist.
 */
function resolveFencedPath(rootDir, rawSubpath) {
  if (!rootDir || typeof rawSubpath !== 'string') {
    return { ok: false, status: 403, reason: 'invalid-path' };
  }
  if (rawSubpath.includes('\0') || /^\\\\/.test(rawSubpath) || /^[a-zA-Z]:/.test(rawSubpath)) {
    return { ok: false, status: 403, reason: 'unsafe-subpath' };
  }
  const cleanSub = rawSubpath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanSub) {
    return { ok: false, status: 404, reason: 'missing-subpath' };
  }
  const absRoot = resolve(rootDir);
  const target = resolve(absRoot, cleanSub);
  if (!pathStartsWithin(absRoot, target)) {
    return { ok: false, status: 403, reason: 'lexical-traversal' };
  }

  let lst;
  try {
    lst = lstatSync(target);
  } catch (err) {
    const code = err && err.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, status: 404, reason: 'not-found' };
    }
    return { ok: false, status: 403, reason: 'lstat-failed' };
  }
  if (lst.isSymbolicLink()) {
    return { ok: false, status: 403, reason: 'symlink' };
  }
  if (!lst.isFile()) {
    return { ok: false, status: 404, reason: 'not-a-file' };
  }

  try {
    const realRoot = realpathNative(absRoot);
    const realTarget = realpathNative(target);
    if (!pathStartsWithin(realRoot, realTarget)) {
      return { ok: false, status: 403, reason: 'realpath-escape' };
    }
    return { ok: true, absPath: realTarget };
  } catch {
    return { ok: false, status: 403, reason: 'realpath-failed' };
  }
}

function cookTemplateLiteral(raw) {
  const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (_, e) => {
    if (e[0] === 'u' && e.length > 1) {
      return String.fromCodePoint(parseInt(e[1] === '{' ? e.slice(2, -1) : e.slice(1), 16));
    }
    if (e[0] === 'x' && e.length === 3) {
      return String.fromCharCode(parseInt(e.slice(1), 16));
    }
    if (e === '\n' || e === '\r\n' || e === '\r') return '';
    return e in simple ? simple[e] : e;
  });
}

function extractWebShim(bundle) {
  const m = /const shimSource = `((?:\\[\s\S]|[^`\\])*)`;/.exec(bundle);
  return m && !/(^|[^\\])\$\{/.test(m[1]) ? cookTemplateLiteral(m[1]) : '';
}

function weFocusGuardInstall() {
  var w = window;
  if (w.__weFocusGuard) return;
  var guard = {
    calls: 0,
    blocked: 0,
    allowed: 0,
    installed: false,
    allow: false,
    elCalls: 0,
    elAllowed: 0,
    elBlocked: 0,
    elInstalled: false,
    svgInstalled: false,
    gestureAt: 0,
    gestureWindowMs: 1000,
    gestureIgnored: 0,
    injectDepth: 0,
  };
  w.__weFocusGuard = guard;

  var raw = null;
  try { raw = w.focus; } catch { raw = null; }
  if (typeof raw === 'function') {
    var patched = function () {
      guard.calls += 1;
      if (guard.allow) { guard.allowed += 1; return raw.apply(w, arguments); }
      guard.blocked += 1;
      return undefined;
    };
    try { w.focus = patched; } catch {}
    if (w.focus !== patched) {
      try { Object.defineProperty(w, 'focus', { configurable: true, writable: true, value: patched }); } catch {}
    }
    guard.installed = w.focus === patched;
  }

  try {
    var doc = w.document;
    var mark = function (ev) {
      if (guard.injectDepth > 0 || (ev && ev.isTrusted === true)) {
        guard.gestureAt = Date.now();
        return;
      }
      guard.gestureIgnored += 1;
    };
    try {
      var rawPush = w.__wePushPointer;
      if (typeof rawPush === 'function' && rawPush.__weFocusGuardWrapped !== true) {
        var wrappedPush = function () {
          guard.injectDepth += 1;
          try { return rawPush.apply(this, arguments); } finally { guard.injectDepth -= 1; }
        };
        wrappedPush.__weFocusGuardWrapped = true;
        w.__wePushPointer = wrappedPush;
      }
    } catch {}
    var names = ['pointerdown', 'mousedown', 'touchstart', 'keydown'];
    for (var i = 0; i < names.length; i++) {
      try { w.addEventListener(names[i], mark, true); } catch {}
    }
    var fenceProto = function (proto, key) {
      if (!doc || !proto || typeof proto.focus !== 'function') return false;
      var rawEl = proto.focus;
      var elPatched = function () {
        guard.elCalls += 1;
        var winMs = guard.gestureWindowMs > 0 ? guard.gestureWindowMs : 1000;
        var fresh = guard.gestureAt > 0 && (Date.now() - guard.gestureAt) <= winMs;
        if (guard.allow || fresh) { guard.elAllowed += 1; return rawEl.apply(this, arguments); }
        guard.elBlocked += 1;
        return undefined;
      };
      try { proto.focus = elPatched; } catch {}
      if (proto.focus !== elPatched) {
        try { Object.defineProperty(proto, 'focus', { configurable: true, writable: true, value: elPatched }); } catch {}
      }
      guard[key] = proto.focus === elPatched;
      return guard[key];
    };
    if (w.HTMLElement && w.HTMLElement.prototype) fenceProto(w.HTMLElement.prototype, 'elInstalled');
    if (w.SVGElement && w.SVGElement.prototype) fenceProto(w.SVGElement.prototype, 'svgInstalled');
  } catch {}
}

function weFocusGuardSource() {
  return '(' + weFocusGuardInstall.toString() + ')();';
}

function notModifiedSince(req, etag, mtimeMs) {
  const headers = (req && req.headers) || {};
  const inm = headers['if-none-match'];
  if (typeof inm === 'string' && inm.trim()) {
    const want = inm.split(',').map((s) => s.trim().replace(/^W\//, ''));
    return want.includes('*') || want.includes(String(etag).replace(/^W\//, ''));
  }
  const ims = headers['if-modified-since'];
  if (typeof ims === 'string' && ims.trim()) {
    const t = Date.parse(ims);
    if (Number.isFinite(t)) return Math.floor(Number(mtimeMs) / 1000) * 1000 <= t;
  }
  return false;
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (origin === 'null') return true;
  return ALLOWED_ORIGIN_RE.test(origin);
}

function applyCorsHeaders(req, res, { allowStarForPublicMedia = false } = {}) {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (origin && !isOriginAllowed(origin)) {
    return false;
  }
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin === 'null' && allowStarForPublicMedia ? '*' : origin);
    res.setHeader('Vary', 'Origin');
  } else if (allowStarForPublicMedia) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, X-Glass-Token');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, ETag');
  return true;
}

function sendJson(res, statusCode, payload, { cacheControl = 'no-store' } = {}) {
  const text = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Content-Length', Buffer.byteLength(text));
  res.end(text);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const fail = (statusCode, message) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.statusCode = statusCode;
      rejectPromise(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail(413, 'Request payload too large');
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', (err) => fail(400, String(err?.message || err)));
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolvePromise({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON body must be an object');
          err.statusCode = 400;
          rejectPromise(err);
          return;
        }
        resolvePromise(parsed);
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        rejectPromise(err);
      }
    });
  });
}

function serializeInventoryItem(item) {
  return {
    id: item.id,
    title: item.title,
    type: item.type,
    source: item.source,
    contentrating: item.contentrating,
    fileRel: item.fileRel,
    slides: item.slides,
    slideIntervalMs: item.slideIntervalMs,
    schemeColor: item.schemeColor,
    sizeBytes: item.sizeBytes,
    userPropDefs: item.userPropDefs,
    tags: item.tags,
    description: item.description,
    workshopId: item.workshopId,
    playable: item.playable,
    mediaUrl: item.mediaUrl,
    previewUrl: item.previewUrl,
    sceneFilesBase: item.sceneFilesBase,
    sceneLiveSrc: item.sceneLiveSrc ?? (item.type === 'scene' ? item.fileRel : null),
    webEntryUrl: item.webEntryUrl,
    webLiveSrc: item.webLiveSrc ?? item.webEntryUrl ?? null,
    slideUrls: item.slideUrls,
  };
}

function resolveWebwallglPkgDir(appRoot) {
  const localDir = join(appRoot, 'node_modules', 'webwallgl');
  if (existsSync(join(localDir, 'webwallgl.global.min.js'))) {
    return localDir;
  }
  try {
    const req = createRequire(import.meta.url);
    return dirname(req.resolve('webwallgl/package.json'));
  } catch {
    return localDir;
  }
}

function normalizePathKey(p) {
  const n = normalize(String(p || ''));
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

/**
 * Create the local loopback HTTP media & API server for Antigravity Wallpaper Engine.
 */
export function createMediaServer({
  dataDir = resolveDataDir(),
  appRoot = APP_ROOT,
  glassBridge: injectedGlassBridge = null,
  onSettingsChanged = null,
} = {}) {
  const resolvedDataDir = resolve(dataDir);
  const webwallglDir = join(appRoot, 'server', 'webwallgl');
  const webwallglPkgDir = resolveWebwallglPkgDir(appRoot);
  const clientBundlePath = join(appRoot, 'dist', 'client-bundle.js');

  const glassBridge = injectedGlassBridge || createGlassBridge({ dataDir: resolvedDataDir });
  const uploadStore = createUploadStore({ dataDir: resolvedDataDir });
  const systemFonts = createSystemFonts({ dataDir: resolvedDataDir });

  const startedAt = Date.now();
  const activeStreams = new Set();
  const previewMemCache = new Map(); // cacheKey -> Buffer (max 128 small preview images <= 512KB)
  const PREVIEW_MEM_MAX_ITEMS = 128;
  const PREVIEW_MEM_MAX_BYTES = 512 * 1024;
  let server = null;
  let port = 0;
  let baseUrl = '';
  let cachedInventory = null;
  let inventoryInflight = null;
  const itemById = new Map();
  let webShimCache = '';

  function readWebShim() {
    if (webShimCache) return webShimCache;
    try {
      const mjsPath = join(webwallglPkgDir, 'webwallgl.mjs');
      if (existsSync(mjsPath)) {
        webShimCache = extractWebShim(readFileSync(mjsPath, 'utf8'));
      }
    } catch {
      webShimCache = '';
    }
    return webShimCache;
  }

  function buildSeedScript(htmlPath, wallpaperId) {
    try {
      const pjPath = join(dirname(htmlPath), 'project.json');
      if (!existsSync(pjPath)) return '';
      const pj = parseProjectJsonTolerant(readFileSync(pjPath, 'utf8'));
      if (!pj) return '';
      const cfg = readConfig(resolvedDataDir);
      const overrides = (cfg.userProps && typeof cfg.userProps === 'object' && cfg.userProps[wallpaperId]) || {};
      const defs = parseUserPropDefs(pj, overrides, {
        filePrefix: entryDirPrefix(String(pj.file || '')),
      });
      const wire = {};
      for (const d of defs) {
        if (d.value === null) continue;
        wire[d.name] = { value: d.value };
      }
      if (!Object.keys(wire).length) return '';
      return `window.__weSeedProps(${JSON.stringify(wire)});`;
    } catch {
      return '';
    }
  }

  function injectEntryHtml(html, { wallpaperId, htmlPath }) {
    const shim = readWebShim();
    if (!shim || html.includes('data-we-shim')) return html;
    const esc = (x) => x.replace(/<\/script/gi, '<\\/script');
    const seed = buildSeedScript(htmlPath, wallpaperId);
    const siteRoot = `${baseUrl}/scene-files/${encodeURIComponent(wallpaperId)}/`;
    const tag =
      `<script data-we-site-root="host">window.__weSiteRoot=${JSON.stringify(siteRoot)};</script>` +
      `<script data-we-shim="host">${esc(shim)}</script>` +
      `<script data-we-focus-guard="host">${esc(weFocusGuardSource())}</script>` +
      (seed ? `<script data-we-seed="host">${esc(seed)}</script>` : '');
    const m = /<head[^>]*>/i.exec(html);
    return m ? html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length) : tag + html;
  }

  function trackStream(stream, res) {
    activeStreams.add(stream);
    const cleanup = () => {
      activeStreams.delete(stream);
      if (!stream.destroyed) {
        try { stream.destroy(); } catch {}
      }
    };
    stream.once('end', cleanup);
    stream.once('error', (err) => {
      cleanup();
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      } else {
        try { res.destroy(); } catch {}
      }
    });
    res.once('close', cleanup);
    stream.pipe(res);
  }

  function serveFile(absPath, req, res, headOnly, opts = {}) {
    if (!absPath || !existsSync(absPath)) {
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    let st;
    try {
      st = statSync(absPath);
    } catch {
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    if (!st.isFile()) {
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    const size = st.size;
    res.setHeader('Content-Type', mimeFor(absPath));
    res.setHeader('Accept-Ranges', 'bytes');

    if (opts.strongCache) {
      const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Last-Modified', new Date(st.mtimeMs).toUTCString());
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
      if (!headOnly && !req.headers.range && notModifiedSince(req, etag, st.mtimeMs)) {
        res.statusCode = 304;
        res.end();
        return;
      }
      if (!req.headers.range && size > 0 && size <= PREVIEW_MEM_MAX_BYTES) {
        const memKey = `${absPath}:${Math.floor(st.mtimeMs)}`;
        let buf = previewMemCache.get(memKey);
        if (buf) {
          // LRU refresh
          previewMemCache.delete(memKey);
          previewMemCache.set(memKey, buf);
        } else {
          try {
            buf = readFileSync(absPath);
            if (previewMemCache.size >= PREVIEW_MEM_MAX_ITEMS) {
              const oldest = previewMemCache.keys().next().value;
              if (oldest !== undefined) previewMemCache.delete(oldest);
            }
            previewMemCache.set(memKey, buf);
          } catch {
            buf = null;
          }
        }
        if (buf) {
          res.statusCode = 200;
          res.setHeader('Content-Length', buf.length);
          res.end(headOnly ? undefined : buf);
          return;
        }
      }
    } else if (opts.revalidate) {
      const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Last-Modified', new Date(st.mtimeMs).toUTCString());
      res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
      if (!headOnly && !req.headers.range && notModifiedSince(req, etag, st.mtimeMs)) {
        res.statusCode = 304;
        res.end();
        return;
      }
    } else if (opts.noStore) {
      res.setHeader('Cache-Control', 'no-store');
    }

    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (!m || (!m[1] && !m[2]) || size === 0) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${size}`);
        res.end();
        return;
      }
      let start;
      let end;
      if (m[1] && m[2]) {
        start = parseInt(m[1], 10);
        end = Math.min(parseInt(m[2], 10), size - 1);
      } else if (m[1]) {
        start = parseInt(m[1], 10);
        end = size - 1;
      } else {
        start = Math.max(0, size - parseInt(m[2], 10));
        end = size - 1;
      }
      if (start < 0 || start > end || start >= size) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${size}`);
        res.end();
        return;
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      if (headOnly) {
        res.end();
        return;
      }
      trackStream(createReadStream(absPath, { start, end }), res);
      return;
    }

    res.setHeader('Content-Length', String(size));
    if (headOnly || size === 0) {
      res.end();
      return;
    }
    trackStream(createReadStream(absPath, { start: 0, end: size - 1 }), res);
  }

  function invalidateInventory() {
    cachedInventory = null;
  }

  async function refreshInventory({ force = false } = {}) {
    if (!force && cachedInventory && Date.now() - cachedInventory.scannedAt < INVENTORY_TTL_MS) {
      return cachedInventory;
    }
    if (!force && inventoryInflight) return inventoryInflight;

    const task = (async () => {
      const cfg = readConfig(resolvedDataDir);
      const uploads = uploadStore.listUploads();
      const raw = await scanInventory({
        customWeDirs: cfg.customWeDirs,
        uploads,
        baseUrl,
      });

      itemById.clear();
      const publicItems = [];
      for (const item of raw.items) {
        itemById.set(item.id, item);
        publicItems.push(serializeInventoryItem(item));
      }

      const payload = {
        ok: true,
        installDir: raw.installDir || '',
        steamDir: raw.installDir || '',
        libraryDirs: raw.libraryDirs || [],
        customWeDirs: cfg.customWeDirs,
        items: publicItems,
        warnings: raw.warnings || [],
        scannedAt: raw.scannedAt,
      };
      cachedInventory = payload;
      return payload;
    })();

    inventoryInflight = task;
    try {
      return await task;
    } finally {
      if (inventoryInflight === task) inventoryInflight = null;
    }
  }

  async function getItemById(id) {
    if (!id) return null;
    if (!cachedInventory && itemById.size === 0) {
      await refreshInventory({ force: false });
    }
    return itemById.get(id) || null;
  }

  async function handleRequest(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = String(req.url || '/');
    const qIdx = rawUrl.indexOf('?');
    const rawPathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const rawSearch = qIdx >= 0 ? rawUrl.slice(qIdx) : '';
    const isPublicMedia =
      rawPathname.startsWith('/media/') ||
      rawPathname.startsWith('/preview/') ||
      rawPathname.startsWith('/scene-live/') ||
      rawPathname.startsWith('/scene-files/');

    if (!applyCorsHeaders(req, res, { allowStarForPublicMedia: isPublicMedia })) {
      sendJson(res, 403, { ok: false, error: 'origin-not-allowed' });
      return;
    }

    if (method === 'OPTIONS') {
      res.setHeader('Access-Control-Max-Age', '600');
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 204;
      res.end();
      return;
    }

    let searchParams;
    try {
      searchParams = new URLSearchParams(rawSearch);
    } catch {
      searchParams = new URLSearchParams();
    }

    // 1. Health
    if (rawPathname === '/api/health') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        status: 'ok',
        version: '1.0.0',
        pid: process.pid,
        port,
        baseUrl,
        uptimeMs: Date.now() - startedAt,
      });
      return;
    }

    // 2. Settings
    if (rawPathname === '/api/settings') {
      if (method === 'GET') {
        const settings = readConfig(resolvedDataDir);
        sendJson(res, 200, { ok: true, settings });
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req, CONTROL_JSON_MAX_BYTES);
        const hasTopDefaultKey = Object.keys(DEFAULTS).some((k) => Object.prototype.hasOwnProperty.call(body, k));
        const patch = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) && !hasTopDefaultKey
          ? body.settings
          : body;
        const prev = readConfig(resolvedDataDir);
        const settings = await updateConfig(patch, resolvedDataDir);
        if (JSON.stringify(prev.customWeDirs) !== JSON.stringify(settings.customWeDirs)) {
          invalidateInventory();
        }
        if (typeof onSettingsChanged === 'function') {
          try { await onSettingsChanged(settings); } catch {}
        }
        sendJson(res, 200, { ok: true, settings });
        return;
      }
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }

    // 3. Inventory
    if (rawPathname === '/api/inventory') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const force = searchParams.get('refresh') === '1';
      const payload = await refreshInventory({ force });
      sendJson(res, 200, payload);
      return;
    }

    // 4. Custom WE Directories
    if (rawPathname === '/api/we-dirs') {
      if (method === 'POST') {
        const body = await readJsonBody(req, CONTROL_JSON_MAX_BYTES);
        let dirPath = body.path;
        if (body.action === 'pick') {
          const picked = await uploadStore.pickFolderNative();
          if (picked.canceled || !picked.path) {
            const settings = readConfig(resolvedDataDir);
            sendJson(res, 200, {
              ok: true,
              canceled: true,
              cancelled: true,
              customWeDirs: settings.customWeDirs,
              settings,
            });
            return;
          }
          dirPath = picked.path;
        }
        const v = validateCustomWeDir(dirPath);
        if (!v.ok) {
          sendJson(res, 400, { ok: false, error: v.error });
          return;
        }
        const cur = readConfig(resolvedDataDir);
        const exists = (cur.customWeDirs || []).some((d) => normalizePathKey(d) === normalizePathKey(v.path));
        const nextDirs = exists ? cur.customWeDirs : [...(cur.customWeDirs || []), v.path];
        const settings = await updateConfig({ customWeDirs: nextDirs }, resolvedDataDir);
        invalidateInventory();
        if (typeof onSettingsChanged === 'function') {
          try { await onSettingsChanged(settings); } catch {}
        }
        sendJson(res, 200, { ok: true, path: v.path, customWeDirs: settings.customWeDirs, settings });
        return;
      }
      if (method === 'DELETE') {
        const body = await readJsonBody(req, CONTROL_JSON_MAX_BYTES);
        const target = typeof body.path === 'string' && body.path.trim()
          ? body.path.trim()
          : (searchParams.get('path') || '').trim();
        if (!target) {
          sendJson(res, 400, { ok: false, error: '缺少目录路径' });
          return;
        }
        const cur = readConfig(resolvedDataDir);
        const targetKey = normalizePathKey(target);
        const nextDirs = (cur.customWeDirs || []).filter((d) => normalizePathKey(d) !== targetKey);
        const settings = await updateConfig({ customWeDirs: nextDirs }, resolvedDataDir);
        invalidateInventory();
        if (typeof onSettingsChanged === 'function') {
          try { await onSettingsChanged(settings); } catch {}
        }
        sendJson(res, 200, { ok: true, customWeDirs: settings.customWeDirs, settings });
        return;
      }
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }

    // 5. Uploads
    if (rawPathname === '/api/uploads') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const body = await readJsonBody(req, UPLOAD_JSON_MAX_BYTES);
      let record;
      if (body.action === 'pick') {
        const picked = await uploadStore.pickMediaNative();
        if (picked.canceled || !picked.path) {
          sendJson(res, 200, { ok: true, canceled: true, cancelled: true });
          return;
        }
        record = await uploadStore.importUploadPath(picked.path, { title: body.title });
      } else if (body.action === 'importPath') {
        record = await uploadStore.importUploadPath(body.path, { title: body.title });
      } else {
        record = await uploadStore.saveUploadBase64({
          filename: body.filename,
          mimeType: body.mimeType,
          base64: body.base64,
          title: body.title,
        });
      }
      invalidateInventory();
      const inv = await refreshInventory({ force: true });
      const item = inv.items.find((x) => x.id === record.id) || null;
      sendJson(res, 200, { ok: true, upload: record, item });
      return;
    }

    if (rawPathname.startsWith('/api/uploads/')) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      let id;
      try {
        id = decodeURIComponent(rawPathname.slice('/api/uploads/'.length));
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad-upload-id' });
        return;
      }
      const result = await uploadStore.deleteUpload(id);
      invalidateInventory();
      const cur = readConfig(resolvedDataDir);
      if (cur.activeId === id || (cur.hiddenIds || []).includes(id) || (cur.favoriteIds || []).includes(id)) {
        const patch = {
          ...(cur.activeId === id ? { activeId: '' } : {}),
          hiddenIds: (cur.hiddenIds || []).filter((x) => x !== id),
          favoriteIds: (cur.favoriteIds || []).filter((x) => x !== id),
        };
        const settings = await updateConfig(patch, resolvedDataDir);
        if (typeof onSettingsChanged === 'function') {
          try { await onSettingsChanged(settings); } catch {}
        }
      }
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    // 6. Library Hide / Restore
    if (rawPathname === '/api/library/hide') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const body = await readJsonBody(req, CONTROL_JSON_MAX_BYTES);
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) {
        sendJson(res, 400, { ok: false, error: '缺少壁纸 ID' });
        return;
      }
      const cur = readConfig(resolvedDataDir);
      const nextHidden = Array.from(new Set([...(cur.hiddenIds || []), id]));
      const patch = { hiddenIds: nextHidden };
      if (cur.activeId === id) patch.activeId = '';
      const settings = await updateConfig(patch, resolvedDataDir);
      if (typeof onSettingsChanged === 'function') {
        try { await onSettingsChanged(settings); } catch {}
      }
      sendJson(res, 200, { ok: true, hiddenIds: settings.hiddenIds, settings });
      return;
    }

    if (rawPathname === '/api/library/restore') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const body = await readJsonBody(req, CONTROL_JSON_MAX_BYTES);
      const cur = readConfig(resolvedDataDir);
      let nextHidden;
      if (body.all === true) {
        nextHidden = [];
      } else {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) {
          sendJson(res, 400, { ok: false, error: '缺少壁纸 ID 或 all: true' });
          return;
        }
        nextHidden = (cur.hiddenIds || []).filter((x) => x !== id);
      }
      const settings = await updateConfig({ hiddenIds: nextHidden }, resolvedDataDir);
      if (typeof onSettingsChanged === 'function') {
        try { await onSettingsChanged(settings); } catch {}
      }
      sendJson(res, 200, { ok: true, hiddenIds: settings.hiddenIds, settings });
      return;
    }

    // 7. System Fonts
    if (rawPathname === '/api/system-fonts') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const refresh = searchParams.get('refresh') === '1';
      const fontsRes = await systemFonts.getSystemFonts({ refresh });
      sendJson(res, 200, fontsRes);
      return;
    }

    // 8. Glass Subpackage Bridge
    if (rawPathname === '/api/glass-status') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const status = await glassBridge.getGlassStatus();
      sendJson(res, 200, status);
      return;
    }

    if (rawPathname === '/api/glass-bundle.js') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      const bundle = await glassBridge.fetchGlassBundle();
      if (!bundle) {
        sendJson(res, 404, { ok: false, error: 'glass-subpackage-disabled' });
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', Buffer.byteLength(bundle));
      res.end(method === 'HEAD' ? undefined : bundle);
      return;
    }

    // 9. Client Bundle
    if (rawPathname === '/client-bundle.js') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        return;
      }
      serveFile(clientBundlePath, req, res, method === 'HEAD', { noStore: true });
      return;
    }

    // 10. Media Stream & Slideshow (/media/:id)
    if (rawPathname.startsWith('/media/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end('method not allowed');
        return;
      }
      let id;
      try {
        id = decodeURIComponent(rawPathname.slice('/media/'.length)).replace(/\/+$/, '');
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad-media-id' });
        return;
      }
      const item = await getItemById(id);
      if (!item || !item.fileAbs) {
        sendJson(res, 404, { ok: false, error: 'unknown-wallpaper' });
        return;
      }

      const slideParam = searchParams.get('slide');
      if (slideParam !== null) {
        const fenced = resolveFencedPath(item.dirAbs, slideParam);
        if (!fenced.ok) {
          res.setHeader('Cache-Control', 'no-store');
          res.statusCode = fenced.status;
          res.end(fenced.status === 403 ? `forbidden-slide[${fenced.reason}]` : 'not found');
          return;
        }
        if (!/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(fenced.absPath)) {
          res.setHeader('Cache-Control', 'no-store');
          res.statusCode = 403;
          res.end('forbidden-slide[non-image]');
          return;
        }
        serveFile(fenced.absPath, req, res, method === 'HEAD', { revalidate: true });
        return;
      }

      serveFile(item.fileAbs, req, res, method === 'HEAD', { revalidate: true });
      return;
    }

    // 11. Preview Image (/preview/:id)
    if (rawPathname.startsWith('/preview/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end('method not allowed');
        return;
      }
      let id;
      try {
        id = decodeURIComponent(rawPathname.slice('/preview/'.length)).replace(/\/+$/, '');
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad-preview-id' });
        return;
      }
      const item = await getItemById(id);
      if (!item || !item.previewAbs) {
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = 404;
        res.end('preview not found');
        return;
      }
      serveFile(item.previewAbs, req, res, method === 'HEAD', { strongCache: true });
      return;
    }

    // 12. WebWallGL Live Renderer (/scene-live/*)
    if (rawPathname === '/scene-live' || rawPathname.startsWith('/scene-live/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.end('method not allowed');
        return;
      }
      let rest;
      try {
        rest = decodeURIComponent(rawPathname.slice('/scene-live'.length));
      } catch {
        res.statusCode = 400;
        res.end('bad request');
        return;
      }
      rest = rest.replace(/^\/+/, '');
      if (!rest || rest.endsWith('/')) rest += 'index.html';

      const isEngine = rest.startsWith('engine/');
      const rootDir = isEngine ? webwallglPkgDir : webwallglDir;
      const subpath = isEngine ? rest.slice('engine/'.length) : rest;

      if (isEngine && !existsSync(rootDir)) {
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = 404;
        res.end('webwallgl-not-installed');
        return;
      }

      const fenced = resolveFencedPath(rootDir, subpath);
      if (!fenced.ok) {
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = fenced.status;
        res.end(fenced.status === 403 ? `forbidden-scene-live[${rest}]` : 'not found');
        return;
      }

      const isHtmlDoc = rest === 'index.html' || rest === 'default-wallpaper/index.html';
      serveFile(fenced.absPath, req, res, method === 'HEAD', isHtmlDoc ? { noStore: true } : { revalidate: true });
      return;
    }

    // 13. Wallpaper Files + WE API Shim Injection (/scene-files/:id/*)
    if (rawPathname.startsWith('/scene-files/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.end('method not allowed');
        return;
      }
      let rest;
      try {
        rest = decodeURIComponent(rawPathname.slice('/scene-files/'.length));
      } catch {
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = 400;
        res.end('bad request');
        return;
      }
      const slash = rest.indexOf('/');
      const id = slash >= 0 ? rest.slice(0, slash) : rest;
      const subpath = slash >= 0 ? rest.slice(slash + 1) : '';
      const item = await getItemById(id);
      if (!item || !item.dirAbs) {
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = 404;
        res.end('unknown-wallpaper');
        return;
      }

      const fenced = resolveFencedPath(item.dirAbs, subpath);
      if (!fenced.ok) {
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = fenced.status;
        res.end(fenced.status === 403 ? `forbidden-scene-files[${subpath}]` : 'not found');
        return;
      }

      if (method === 'GET' && /\.html?$/i.test(fenced.absPath)) {
        res.setHeader('Cache-Control', 'no-store');
        let html;
        try {
          html = readFileSync(fenced.absPath, 'utf8');
        } catch {
          res.statusCode = 500;
          res.end('read failed');
          return;
        }
        html = injectEntryHtml(html, { wallpaperId: item.id, htmlPath: fenced.absPath });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Length', Buffer.byteLength(html));
        res.end(html);
        return;
      }

      if (method === 'GET' && /[/\\]project\.json$/i.test(fenced.absPath)) {
        try {
          const rawPj = readFileSync(fenced.absPath, 'utf8');
          JSON.parse(rawPj);
        } catch {
          try {
            const parsedPj = parseProjectJsonTolerant(readFileSync(fenced.absPath, 'utf8'));
            if (parsedPj) {
              const normalizedJson = JSON.stringify(parsedPj);
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.setHeader('Cache-Control', 'no-store');
              res.setHeader('Content-Length', Buffer.byteLength(normalizedJson));
              res.end(normalizedJson);
              return;
            }
          } catch {
            /* fall through to serveFile */
          }
        }
      }

      serveFile(fenced.absPath, req, res, method === 'HEAD', { revalidate: true });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'not-found' });
  }

  async function start() {
    if (server) return { port, baseUrl };
    server = createServer((req, res) => {
      Promise.resolve(handleRequest(req, res)).catch((err) => {
        const status = Number(err?.statusCode) || 500;
        if (!res.headersSent) {
          sendJson(res, status, { ok: false, error: String(err?.message || err) });
        } else {
          try { res.destroy(); } catch {}
        }
      });
    });
    server.on('clientError', (_err, socket) => {
      try { socket.destroy(); } catch {}
    });

    await new Promise((resolvePromise, rejectPromise) => {
      server.once('error', rejectPromise);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', rejectPromise);
        const addr = server.address();
        port = addr && typeof addr === 'object' ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolvePromise();
      });
    });

    return { port, baseUrl };
  }

  async function stop() {
    for (const s of [...activeStreams]) {
      try { s.destroy(); } catch {}
    }
    activeStreams.clear();
    if (!server) return;
    const srv = server;
    server = null;
    try { srv.closeAllConnections?.(); } catch {}
    await new Promise((resolvePromise) => {
      srv.close(() => resolvePromise());
    });
  }

  return {
    start,
    stop,
    close: stop,
    getPort: () => port,
    getBaseUrl: () => baseUrl,
    refreshInventory,
    getSettings: () => readConfig(resolvedDataDir),
  };
}
