import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const VERSION = '1.0.0';

function resolveDataDir() {
  const envDir = process.env.AGY_WE_DATA_DIR;
  if (typeof envDir === 'string' && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  return path.join(os.homedir(), '.gemini', 'config', 'wallpaper-engine-data');
}

function stripModuleSyntax(src) {
  let out = String(src || '');
  // Remove leading/single-line ESM import declarations
  out = out.replace(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"][^'"]+['"];?\s*$/gm, '');
  // Remove trailing export { ... }; statements
  out = out.replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, '');
  // Remove export default
  out = out.replace(/^\s*export\s+default\s+/gm, '');
  // Convert `export const/let/var/function/class` -> plain declaration
  out = out.replace(/^\s*export\s+(?=(?:const|let|var|async\s+function|function|class)\b)/gm, '');
  return out.trim();
}

function buildFallbackBundleFromSource() {
  const cssSrcPath = path.join(PLUGIN_ROOT, 'src', 'glass-css.mjs');
  const runtimeSrcPath = path.join(PLUGIN_ROOT, 'src', 'glass-runtime.mjs');
  if (!fs.existsSync(cssSrcPath) || !fs.existsSync(runtimeSrcPath)) {
    return null;
  }
  const cssCode = stripModuleSyntax(fs.readFileSync(cssSrcPath, 'utf8'));
  const runtimeCode = stripModuleSyntax(fs.readFileSync(runtimeSrcPath, 'utf8'));
  return [
    '(function () {',
    "  'use strict';",
    cssCode,
    runtimeCode,
    '})();',
    '',
  ].join('\n');
}

function loadGlassBundle() {
  const installedBundlePath = path.join(PLUGIN_ROOT, 'dist', 'glass-bundle.js');
  if (fs.existsSync(installedBundlePath)) {
    return fs.readFileSync(installedBundlePath, 'utf8');
  }
  const builtFromSrc = buildFallbackBundleFromSource();
  if (builtFromSrc) {
    return builtFromSrc;
  }
  const repoBundlePath = path.join(REPO_ROOT, 'dist', 'glass-bundle.js');
  if (fs.existsSync(repoBundlePath)) {
    return fs.readFileSync(repoBundlePath, 'utf8');
  }
  return null;
}

const dataDir = resolveDataDir();
const beaconPath = path.join(dataDir, 'glass-subpackage.json');
const token = crypto.randomBytes(16).toString('hex');

function writeBeaconAtomic(port) {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmpPath = path.join(
    dataDir,
    `.glass-subpackage.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  const payload = {
    pid: process.pid,
    port,
    token,
    version: VERSION,
    startedAt: Date.now(),
  };
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, beaconPath);
}

function removeOwnBeacon() {
  try {
    if (!fs.existsSync(beaconPath)) return;
    const raw = fs.readFileSync(beaconPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.pid === process.pid) {
      fs.unlinkSync(beaconPath);
    }
  } catch {
    // Ignore errors during cleanup if file is missing or owned by another instance
  }
}

function sendJson(res, statusCode, body) {
  const text = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

const server = http.createServer((req, res) => {
  const method = (req.method || 'GET').toUpperCase();
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  } catch {
    pathname = '/';
  }

  if (pathname === '/glass-row-state') {
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }
    const payload = { ok: true, enabled: true, version: VERSION, pid: process.pid };
    if (method === 'HEAD') {
      const text = JSON.stringify(payload);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(text),
      });
      res.end();
      return;
    }
    sendJson(res, 200, payload);
    return;
  }

  if (pathname === '/glass-bundle.js') {
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }
    try {
      const bundle = loadGlassBundle();
      if (!bundle) {
        sendJson(res, 500, { ok: false, error: 'glass-bundle-not-found' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(bundle),
      });
      res.end(method === 'HEAD' ? undefined : bundle);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'not-found' });
});

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  removeOwnBeacon();
  try {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
  } catch {}
  try {
    server.close(() => process.exit(exitCode));
  } catch {
    process.exit(exitCode);
  }
  const timer = setTimeout(() => process.exit(exitCode), 250);
  if (typeof timer.unref === 'function') timer.unref();
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGHUP', () => shutdown(0));
process.on('beforeExit', () => removeOwnBeacon());
process.on('exit', () => removeOwnBeacon());

server.on('error', (err) => {
  console.error('[wallpaper-engine-glass] HTTP server error:', err?.message || err);
  removeOwnBeacon();
  process.exit(1);
});

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  try {
    writeBeaconAtomic(port);
  } catch (err) {
    console.error('[wallpaper-engine-glass] Failed to write beacon:', err?.message || err);
    shutdown(1);
    return;
  }
  if (process.env.AGY_WE_GLASS_VERBOSE === '1') {
    console.log(`[wallpaper-engine-glass] listening on http://127.0.0.1:${port} (pid=${process.pid})`);
  }
});
