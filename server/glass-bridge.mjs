import fs from 'node:fs';
import path from 'node:path';

const BEACON_FILENAME = 'glass-subpackage.json';
const PROBE_TIMEOUT_MS = 1500;
const BUNDLE_TIMEOUT_MS = 2500;
const STATUS_CACHE_TTL_MS = 900;

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function statBeaconSig(beaconPath) {
  try {
    const st = fs.lstatSync(beaconPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 16384) return null;
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

function readBeacon(beaconPath) {
  try {
    const st = fs.lstatSync(beaconPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 16384) return null;
    const raw = fs.readFileSync(beaconPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const pid = Number(parsed.pid);
    const port = Number(parsed.port);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return {
      pid,
      port,
      token: typeof parsed.token === 'string' ? parsed.token : '',
      version: typeof parsed.version === 'string' ? parsed.version : '1.0.0',
      startedAt: Number(parsed.startedAt) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Bridge to the optional `wallpaper-engine-glass` subpackage sidecar.
 * Verifies both OS process liveness and HTTP `/glass-row-state` reachability.
 */
export function createGlassBridge({ dataDir }) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('createGlassBridge requires a valid dataDir');
  }
  const beaconPath = path.join(path.resolve(dataDir), BEACON_FILENAME);
  let probeCache = null; // { sig, at, result }
  let probeInflight = null;

  async function probeBeaconAndState({ bypassCache = false } = {}) {
    const fileSig = statBeaconSig(beaconPath);
    if (!fileSig) {
      probeCache = null;
      return {
        status: { ok: true, enabled: false, version: null, port: null, reason: 'not-running' },
        beacon: null,
      };
    }
    const now = Date.now();
    if (!bypassCache && probeCache && probeCache.sig === fileSig && now - probeCache.at < STATUS_CACHE_TTL_MS) {
      // Fast OS PID check still catches immediate process kills within cache window
      const cached = probeCache.result;
      if (!cached.beacon || isPidAlive(cached.beacon.pid)) {
        return cached;
      }
      probeCache = null;
    }
    if (probeInflight) return probeInflight;

    const run = (async () => {
      const beacon = readBeacon(beaconPath);
      if (!beacon) {
        return {
          status: { ok: true, enabled: false, version: null, port: null, reason: 'not-running' },
          beacon: null,
        };
      }
      if (!isPidAlive(beacon.pid)) {
        return {
          status: { ok: true, enabled: false, version: null, port: null, reason: 'pid-dead' },
          beacon: null,
        };
      }
      try {
        const headers = beacon.token ? { 'x-glass-token': beacon.token } : undefined;
        const res = await fetch(`http://127.0.0.1:${beacon.port}/glass-row-state`, {
          headers,
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        if (!res.ok) {
          return {
            status: { ok: true, enabled: false, version: null, port: null, reason: `http-${res.status}` },
            beacon: null,
          };
        }
        const data = await res.json().catch(() => null);
        if (!data || data.ok !== true || data.enabled === false) {
          return {
            status: { ok: true, enabled: false, version: null, port: null, reason: 'disabled-state' },
            beacon: null,
          };
        }
        if (data.pid != null && Number(data.pid) !== beacon.pid) {
          return {
            status: { ok: true, enabled: false, version: null, port: null, reason: 'pid-mismatch' },
            beacon: null,
          };
        }
        const version = typeof data.version === 'string' && data.version ? data.version : beacon.version;
        return {
          status: { ok: true, enabled: true, version, port: beacon.port, reason: 'ok' },
          beacon,
        };
      } catch {
        return {
          status: { ok: true, enabled: false, version: null, port: null, reason: 'unreachable' },
          beacon: null,
        };
      }
    })();

    probeInflight = run;
    try {
      const result = await run;
      probeCache = { sig: fileSig, at: Date.now(), result };
      return result;
    } finally {
      if (probeInflight === run) probeInflight = null;
    }
  }

  async function getGlassStatus() {
    const { status } = await probeBeaconAndState();
    return status;
  }

  async function fetchGlassBundle() {
    const { status, beacon } = await probeBeaconAndState();
    if (!status.enabled || !beacon) return null;
    try {
      const headers = beacon.token ? { 'x-glass-token': beacon.token } : undefined;
      const res = await fetch(`http://127.0.0.1:${beacon.port}/glass-bundle.js`, {
        headers,
        signal: AbortSignal.timeout(BUNDLE_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const code = await res.text();
      return code && code.trim() ? code : null;
    } catch {
      return null;
    }
  }

  function watchGlassState(onChange, intervalMs = 1500) {
    if (typeof onChange !== 'function') return () => {};
    const stepMs = Math.max(250, Number(intervalMs) || 1500);
    let stopped = false;
    let inFlight = false;
    let prevSig = null;

    const check = async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const status = await getGlassStatus();
        if (stopped) return;
        const sig = `${status.enabled ? 1 : 0}:${status.port ?? ''}:${status.version ?? ''}`;
        if (sig !== prevSig) {
          const isInitial = prevSig === null;
          prevSig = sig;
          if (!isInitial || status.enabled) {
            onChange(status);
          }
        }
      } catch {
        /* ignore probe errors */
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => {
      void check();
    }, stepMs);
    timer.unref?.();
    void check();

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  return {
    getGlassStatus,
    fetchGlassBundle,
    watchGlassState,
  };
}
