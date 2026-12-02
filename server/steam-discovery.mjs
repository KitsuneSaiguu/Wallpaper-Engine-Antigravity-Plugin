/**
 * server/steam-discovery.mjs
 * Steam & Wallpaper Engine installation discovery (env -> registry -> common dirs -> libraryfolders.vdf).
 */

import { execFile } from 'node:child_process';
import { access, readdir, readFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';

const STEAM_PROBE_DIRS = [
  'C:\\Program Files (x86)\\Steam',
  'C:\\Program Files\\Steam',
  'D:\\Steam',
  'D:\\SteamLibrary',
  'E:\\SteamLibrary',
];

const STEAM_PROBE_TTL_MS = 60 * 1000;

export function createSteamDiscovery({ WE_APPID = '431960', pathExistsP: customPathExistsP } = {}) {
  const pathExistsP = typeof customPathExistsP === 'function'
    ? customPathExistsP
    : async (p) => {
        try {
          await access(p);
          return true;
        } catch {
          return false;
        }
      };

  function wslPath(p) {
    if (process.platform !== 'linux' || typeof p !== 'string') return p;
    const m = /^([a-zA-Z]):[\\/](.*)$/.exec(p);
    if (!m) return p;
    return join('/mnt', m[1].toLowerCase(), m[2].replace(/\\/g, '/'));
  }

  async function resolveRegExeP() {
    if (process.platform === 'win32') {
      return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    }
    if (process.platform !== 'linux') return null;
    let letters;
    try {
      letters = (await readdir('/mnt')).filter((n) => /^[a-zA-Z]$/.test(n));
    } catch {
      return null;
    }
    for (const letter of letters) {
      const p = join('/mnt', letter, 'Windows', 'System32', 'reg.exe');
      if (await pathExistsP(p)) return p;
    }
    return null;
  }

  function steamPathFromRegistryP() {
    return resolveRegExeP().then((reg) => {
      if (!reg) return null;
      return new Promise((resolvePromise) => {
        try {
          execFile(
            reg,
            ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
            { encoding: 'utf8', windowsHide: true, timeout: 5000 },
            (err, stdout) => {
              if (err) {
                resolvePromise(null);
                return;
              }
              const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(stdout || '');
              const p = m ? normalize(m[1].trim()) : null;
              resolvePromise(p ? wslPath(p) : null);
            },
          );
        } catch {
          resolvePromise(null);
        }
      });
    });
  }

  function steamRootsFromEnv() {
    const raw = process.env.AGY_WE_STEAM_ROOT && process.env.AGY_WE_STEAM_ROOT.trim();
    if (!raw) return [];
    return raw
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map(wslPath);
  }

  async function wslSteamRootsP() {
    if (process.platform !== 'linux') return [];
    let letters;
    try {
      letters = (await readdir('/mnt')).filter((n) => /^[a-zA-Z]$/.test(n));
    } catch {
      return [];
    }
    const roots = [];
    for (const letter of letters) {
      const base = join('/mnt', letter);
      for (const c of [
        join(base, 'Program Files (x86)', 'Steam'),
        join(base, 'Program Files', 'Steam'),
        join(base, 'Steam'),
        join(base, 'SteamLibrary'),
      ]) {
        if (await pathExistsP(join(c, 'steamapps', 'libraryfolders.vdf'))) {
          roots.push(c);
        }
      }
    }
    return roots;
  }

  let steamProbeCache = null;
  let steamProbeInflight = null;

  async function steamProbeDirsP() {
    const envKey = process.env.AGY_WE_STEAM_ROOT || '';
    if (
      steamProbeCache &&
      steamProbeCache.key === envKey &&
      Date.now() - steamProbeCache.t < STEAM_PROBE_TTL_MS
    ) {
      return steamProbeCache.dirs;
    }
    if (steamProbeInflight) return steamProbeInflight;

    steamProbeInflight = (async () => {
      const env = steamRootsFromEnv();
      const reg = await steamPathFromRegistryP();
      const wsl = await wslSteamRootsP();
      const combined = [...env, ...(reg ? [reg] : []), ...STEAM_PROBE_DIRS, ...wsl];
      const seen = new Set();
      const deduped = [];
      for (const item of combined) {
        const norm = normalize(item);
        const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
        if (!seen.has(key)) {
          seen.add(key);
          deduped.push(norm);
        }
      }
      return deduped;
    })();

    try {
      const dirs = await steamProbeInflight;
      steamProbeCache = { t: Date.now(), key: envKey, dirs };
      return dirs;
    } finally {
      steamProbeInflight = null;
    }
  }

  async function librariesFromVdfP(vdfPath) {
    let text;
    try {
      text = await readFile(vdfPath, 'utf8');
    } catch {
      return [];
    }
    const libs = [];
    let current = null;
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*"path"\s+"([^"]+)"\s*$/.exec(line);
      if (m) {
        current = m[1].replace(/\\\\/g, '\\');
        continue;
      }
      if (current && (line.includes(`"${WE_APPID}"`) || new RegExp(`\\b${WE_APPID}\\b`).test(line))) {
        const t = normalize(wslPath(current));
        if (t && !libs.some((x) => (process.platform === 'win32' ? x.toLowerCase() === t.toLowerCase() : x === t))) {
          libs.push(t);
        }
      }
    }
    return libs;
  }

  const WE_INSTALL_MARKERS = [
    'wallpaper32.exe',
    'wallpaper64.exe',
    join('distribution', 'wallpaper32.exe'),
    join('distribution', 'wallpaper64.exe'),
    join('distribution', 'version.json'),
  ];

  async function isWallpaperEngineRootP(dir) {
    for (const marker of WE_INSTALL_MARKERS) {
      if (await pathExistsP(join(dir, marker))) return true;
    }
    return false;
  }

  async function locateWallpaperEngineP() {
    const candidates = [];
    const libraries = [];
    const probes = await steamProbeDirsP();
    const envRoots = steamRootsFromEnv();

    for (const probe of probes) {
      const vdf = join(probe, 'steamapps', 'libraryfolders.vdf');
      if (await pathExistsP(vdf)) {
        try {
          libraries.push(...(await librariesFromVdfP(vdf)));
        } catch {
          // skip
        }
      }
    }

    const roots = [...probes, ...libraries];
    for (const root of roots) {
      candidates.push(join(root, 'steamapps', 'common', 'wallpaper_engine'));
    }
    for (const envDir of envRoots) {
      candidates.push(envDir);
    }
    candidates.push(wslPath('C:\\Program Files (x86)\\Wallpaper Engine'));

    const seen = new Set();
    for (const raw of candidates) {
      const dir = normalize(raw);
      const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
      if (seen.has(key)) continue;
      seen.add(key);
      if (await isWallpaperEngineRootP(dir)) return dir;
    }
    return null;
  }

  async function owningLibrariesP() {
    const libs = [];
    const seen = new Set();
    const pushLib = (p) => {
      const norm = normalize(p);
      const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
      if (!seen.has(key)) {
        seen.add(key);
        libs.push(norm);
      }
    };

    for (const probe of await steamProbeDirsP()) {
      const vdf = join(probe, 'steamapps', 'libraryfolders.vdf');
      if (await pathExistsP(vdf)) {
        try {
          for (const lib of await librariesFromVdfP(vdf)) {
            if (await pathExistsP(join(lib, 'steamapps', 'workshop', 'content', WE_APPID))) {
              pushLib(lib);
            }
          }
        } catch {
          // skip
        }
      }
      if (await pathExistsP(join(probe, 'steamapps', 'workshop', 'content', WE_APPID))) {
        pushLib(probe);
      }
    }
    return libs;
  }

  return {
    locateWallpaperEngineP,
    owningLibrariesP,
    wslPath,
    librariesFromVdfP,
  };
}
