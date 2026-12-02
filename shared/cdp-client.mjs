import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

/**
 * Resolve the path to Antigravity's DevToolsActivePort file.
 */
export function resolveActivePortFile(customFile = null) {
  if (typeof customFile === 'string' && customFile.trim()) {
    return path.resolve(customFile.trim());
  }
  const envFile = process.env.AGY_BROWSER_ACTIVE_PORT_FILE;
  if (typeof envFile === 'string' && envFile.trim()) {
    return path.resolve(envFile.trim());
  }
  if (IS_WIN) {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'DevToolsActivePort');
  }
  if (IS_MAC) {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdgConfig, 'Antigravity', 'DevToolsActivePort');
}

/**
 * Read the active CDP debugging port from env override or DevToolsActivePort.
 * Returns a valid port number (1..65535) or null.
 */
export function readDevToolsPort(customFile = null) {
  const envPort = process.env.AGY_CDP_PORT || process.env.AG_CDP_PORT;
  if (!customFile && typeof envPort === 'string' && envPort.trim()) {
    const p = Number.parseInt(envPort.trim(), 10);
    if (Number.isInteger(p) && p > 0 && p <= 65535) return p;
  }
  const portFile = resolveActivePortFile(customFile);
  try {
    const st = fs.statSync(portFile);
    if (!st.isFile() || st.size > 4096) return null;
    const raw = fs.readFileSync(portFile, 'utf8');
    const firstLine = String(raw || '').split(/\r?\n/)[0]?.trim() || '';
    const port = Number.parseInt(firstLine, 10);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

/**
 * Check whether a CDP target describes an eligible Antigravity Electron window.
 */
export function isEligibleTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  const title = String(target.title || '').trim();
  if (!url) return false;
  const lowUrl = url.toLowerCase();

  if (
    lowUrl.startsWith('devtools://') ||
    lowUrl.startsWith('data:') ||
    lowUrl.startsWith('about:') ||
    lowUrl.startsWith('chrome:') ||
    lowUrl.startsWith('chrome-extension:') ||
    lowUrl.startsWith('edge:') ||
    lowUrl.startsWith('blob:') ||
    lowUrl.startsWith('plugin:')
  ) {
    return false;
  }

  if (/^(?:untitled|launchpad)$/i.test(title) || /\/launchpad(?:\.html)?(?:[?#]|$)/i.test(lowUrl)) {
    return false;
  }

  if (lowUrl.startsWith('vscode-file://') || lowUrl.startsWith('app://')) {
    return true;
  }

  if (lowUrl.startsWith('file://')) {
    return /workbench|antigravity/i.test(lowUrl) || /\bantigravity\b/i.test(title);
  }

  const m = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/[^?#]*)?(?:[?#]|$)/i.exec(url);
  if (!m) return false;

  const pathname = (m[3] || '/').toLowerCase();
  if (/^\/(?:viewer(?:\/|$)|sandbox(?:\/|$)|stream(?:\/|$)|api(?:\/|$)|scene-live(?:\/|$)|scene-files(?:\/|$))/.test(pathname)) {
    return false;
  }
  if (/\bantigravity\b/i.test(title)) return true;
  if (m[1].toLowerCase() === 'https' && (!title || /^127\.0\.0\.1(?::\d+)?/.test(title))) {
    return true;
  }
  return false;
}

/**
 * List eligible Antigravity page targets on the given CDP port.
 */
export async function listPages(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n <= 0 || n > 65535) return [];
  const res = await fetch(`http://127.0.0.1:${n}/json/list`, {
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) return [];
  const targets = await res.json();
  if (!Array.isArray(targets)) return [];
  return targets.filter(isEligibleTarget);
}

/**
 * Fetch the browser-level WebSocket debugger URL for Target discovery.
 */
export async function getBrowserWsUrl(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n <= 0 || n > 65535) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${n}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const info = await res.json();
    return typeof info?.webSocketDebuggerUrl === 'string' ? info.webSocketDebuggerUrl : null;
  } catch {
    return null;
  }
}

/**
 * Lightweight Chrome DevTools Protocol WebSocket client using built-in Node WebSocket.
 */
export class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.onClose = null;

    const handleMessage = (evt) => {
      let msg;
      try {
        const raw = typeof evt.data === 'string' ? evt.data : String(evt.data ?? '');
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg && msg.method) {
        const cbs = this.listeners.get(msg.method);
        if (cbs && cbs.length) {
          for (const cb of [...cbs]) {
            try {
              cb(msg.params, msg.sessionId || null);
            } catch {
              /* listener errors do not break CDP dispatch */
            }
          }
        }
        return;
      }
      const p = msg && msg.id != null ? this.pending.get(msg.id) : null;
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        p.resolve(msg.result);
      }
    };

    const markClosed = (reason) => {
      if (this.closed) return;
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(reason || 'CDP connection closed'));
      }
      this.pending.clear();
      if (typeof this.onClose === 'function') {
        try {
          this.onClose();
        } catch {
          /* ignore */
        }
      }
    };

    ws.addEventListener('message', handleMessage);
    ws.addEventListener('close', () => markClosed('CDP connection closed'));
    ws.addEventListener('error', () => markClosed('CDP socket error'));
  }

  static connect(wsUrl, timeoutMs = 3000) {
    if (typeof globalThis.WebSocket !== 'function') {
      return Promise.reject(new Error('Built-in WebSocket is not available in this Node runtime'));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new globalThis.WebSocket(wsUrl);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error('CDP connect timeout'));
      }, timeoutMs);
      timer.unref?.();

      ws.addEventListener(
        'open',
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(new CdpSession(ws));
        },
        { once: true }
      );
      ws.addEventListener(
        'error',
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error('CDP connect failed'));
        },
        { once: true }
      );
    });
  }

  send(method, params = {}, timeoutMs = 5000, sessionId = null) {
    if (this.closed) return Promise.reject(new Error('CDP connection closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timeout`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  on(event, cb) {
    if (typeof cb !== 'function') return () => {};
    let list = this.listeners.get(event);
    if (!list) {
      list = [];
      this.listeners.set(event, list);
    }
    list.push(cb);
    return () => this.off(event, cb);
  }

  off(event, cb) {
    const list = this.listeners.get(event);
    if (!list) return;
    const next = list.filter((fn) => fn !== cb);
    if (next.length) this.listeners.set(event, next);
    else this.listeners.delete(event);
  }

  async evaluate(expression, awaitPromise = false, timeoutMs = 5000) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise,
      },
      timeoutMs
    );
    if (res && res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP evaluate error');
    }
    return res && res.result ? res.result.value : undefined;
  }

  close() {
    if (this.closed) return;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}
