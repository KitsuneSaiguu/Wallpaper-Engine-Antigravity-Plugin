/**
 * server/wallpaper-scan.mjs
 * Scans Steam Wallpaper Engine (builtin + workshop), custom WE directories, and uploads.
 * Includes tolerant project.json parsing, WE user property definitions, and path safety guards.
 */

import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { access, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { createSteamDiscovery } from './steam-discovery.mjs';

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mkv|avi|mov)$/i;
const WEB_EXT_RE = /\.(html?|js)$/i;

const KINDS = new Set(['scene', 'video', 'web', 'image', 'application', 'preset']);
const SLIDE_SWITCH_MS = { 1: 60_000, 2: 300_000, 3: 600_000, 4: 1_800_000, 5: 3_600_000 };
const SLIDE_MAX = 2000;
const SLIDE_MAX_DEPTH = 3;
const SCAN_CHUNK = 48;
const PROJECT_CACHE_MAX = 2048;
const projectEntryCache = new Map();
const CUSTOM_SUBDIR_LIMIT = 500;
const PREVIEW_CANDIDATES = ['preview.jpg', 'preview.png', 'preview.gif', 'preview.webp'];

const LANG_ORDER = ['zh-chs', 'zh-cht', 'en-us'];
const KNOWN_PROP_TYPES = new Set([
  'color', 'bool', 'slider', 'combo', 'text', 'textinput',
  'file', 'directory', 'group', 'other',
]);
const FILE_EXT = {
  image: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.apng', '.svg'],
  video: ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v'],
  audio: ['.mp3', '.ogg', '.oga', '.wav', '.m4a', '.flac', '.aac'],
};

const SENSITIVE_SEGMENTS = new Set(['.ssh', '.aws', '.gemini', 'system32', 'syswow64']);

function sha1Hex(text, len = 12) {
  return createHash('sha1').update(String(text)).digest('hex').slice(0, len);
}

function safeSlug(name) {
  const s = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return s || 'item';
}

function pathKey(p) {
  const n = normalize(String(p || ''));
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

function isUncOrDevicePath(p) {
  return /^\\\\/.test(p) || /^\/\/\?/.test(p) || /^\/\/\./.test(p) || /^\/\/[^/]/.test(p);
}

function hasSensitivePathSegment(p) {
  const norm = normalize(String(p || ''));
  const parts = norm.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
  if (parts.length === 0) return true;
  // Reject bare drive roots (e.g. C:\) or POSIX root /
  if (parts.length === 1 && /^[a-z]:$/.test(parts[0])) return true;
  for (const seg of parts) {
    if (SENSITIVE_SEGMENTS.has(seg)) return true;
  }
  // Reject <drive>:\Windows or /Windows or /etc or /System
  if (/^[a-z]:$/.test(parts[0]) && parts[1] === 'windows') return true;
  if (norm.startsWith('/') && (parts[0] === 'windows' || parts[0] === 'etc' || parts[0] === 'system')) return true;
  return false;
}

/**
 * Validate a user-supplied custom Wallpaper Engine directory synchronously.
 * Rejects UNC/device paths, symlinks, and sensitive OS/credential directories.
 */
export function validateCustomWeDir(rawPath) {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: '目录路径必须是字符串' };
  }
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!cleaned || /[\u0000-\u001f]/.test(cleaned)) {
    return { ok: false, error: '目录路径为空或包含非法字符' };
  }
  if (isUncOrDevicePath(cleaned)) {
    return { ok: false, error: '出于安全原因拒绝 UNC 或设备路径' };
  }
  if (!isAbsolute(cleaned)) {
    return { ok: false, error: '请输入绝对路径' };
  }

  const norm = normalize(cleaned);
  if (hasSensitivePathSegment(norm)) {
    return { ok: false, error: '拒绝访问受保护的系统或敏感目录' };
  }

  let lst;
  try {
    lst = lstatSync(norm);
  } catch {
    return { ok: false, error: '目录不存在或无法访问' };
  }
  if (lst.isSymbolicLink()) {
    return { ok: false, error: '出于安全原因拒绝符号链接目录' };
  }
  if (!lst.isDirectory()) {
    return { ok: false, error: '目标路径不是文件夹' };
  }

  let realPath = norm;
  try {
    realPath = realpathSync(norm);
  } catch {
    return { ok: false, error: '无法解析目录真实路径' };
  }
  if (isUncOrDevicePath(realPath) || hasSensitivePathSegment(realPath)) {
    return { ok: false, error: '目标目录指向受保护的系统或敏感位置' };
  }

  return { ok: true, path: norm, realPath };
}

/**
 * Tolerant JSON parser for Wallpaper Engine project.json files:
 * - Strips UTF-8 BOM
 * - Escapes literal newlines/tabs/control chars inside string literals
 * - Strips line/block comments and trailing commas outside strings
 */
export function parseProjectJsonTolerant(rawText) {
  let text = Buffer.isBuffer(rawText) ? rawText.toString('utf8') : String(rawText ?? '');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  text = text.trim();
  if (!text) return null;

  try {
    const fast = JSON.parse(text);
    return fast && typeof fast === 'object' && !Array.isArray(fast) ? fast : null;
  } catch {
    // Fall through to tolerant repair pass
  }

  let out = '';
  let inString = false;
  let escaped = false;
  const n = text.length;

  const nextNonWsChar = (startIdx) => {
    let j = startIdx;
    while (j < n) {
      const ch = text[j];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        j++;
        continue;
      }
      if (ch === '/' && text[j + 1] === '/') {
        j += 2;
        while (j < n && text[j] !== '\n') j++;
        continue;
      }
      if (ch === '/' && text[j + 1] === '*') {
        j += 2;
        while (j + 1 < n && !(text[j] === '*' && text[j + 1] === '/')) j++;
        j += 2;
        continue;
      }
      return ch;
    }
    return '';
  };

  for (let i = 0; i < n; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (ch === '\r') {
        if (text[i + 1] === '\n') i++;
        out += '\\n';
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\t') {
        out += '\\t';
      } else if (code < 0x20) {
        out += '\\u' + code.toString(16).padStart(4, '0');
      } else {
        out += ch;
      }
      continue;
    }

    if (ch === '"') {
      out += ch;
      inString = true;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < n && text[i] !== '\n') i++;
      if (i < n && text[i] === '\n') out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i + 1 < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    if (ch === ',') {
      const next = nextNonWsChar(i + 1);
      if (next === '}' || next === ']') continue;
    }
    out += ch;
  }

  try {
    const parsed = JSON.parse(out);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function schemeToCss(v) {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  const parts = trimmed.split(/\s+/).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((x) => !Number.isFinite(x))) return null;
  const c = parts.slice(0, 3).map((x) => Math.max(0, Math.min(255, Math.round(x * 255))));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

function orderOf(def) {
  const n = Number(def && def.order);
  return Number.isFinite(n) ? n : 0;
}

function strField(v, key) {
  const s = v && v[key];
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  return t === '' ? undefined : t;
}

function stripHtml(raw) {
  if (typeof raw !== 'string' || raw === '') return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function lookupLocalization(project, key) {
  const table = project && project.general && project.general.localization;
  if (!table || typeof table !== 'object') return undefined;
  const byLang = {};
  for (const k of Object.keys(table)) byLang[k.toLowerCase()] = table[k];
  for (const lang of LANG_ORDER) {
    const entry = byLang[lang];
    if (entry && typeof entry === 'object' && typeof entry[key] === 'string') return entry[key];
  }
  return undefined;
}

function resolvePropText(project, raw, key, fallback) {
  const loc = lookupLocalization(project, key);
  const src = typeof loc === 'string' && loc.trim() !== '' ? loc : raw;
  const clean = stripHtml(src);
  return clean !== '' ? clean : fallback;
}

function wireValue(ptype, def) {
  if (!def || !('value' in def)) return undefined;
  const raw = def.value;
  if (raw === null || raw === undefined) return undefined;
  switch (ptype) {
    case 'color':
      return typeof raw === 'string' ? raw : undefined;
    case 'bool':
      return typeof raw === 'boolean' ? raw : undefined;
    case 'slider': {
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    case 'combo':
      return raw;
    default:
      return typeof raw === 'string' ? raw : JSON.stringify(raw);
  }
}

function rawProps(project) {
  const props = project && project.general && project.general.properties;
  if (!props || typeof props !== 'object') return [];
  const out = Object.entries(props).filter(([, v]) => v && typeof v === 'object' && typeof v.type === 'string');
  out.sort((a, b) => orderOf(a[1]) - orderOf(b[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return out;
}

export function parseUserPropDefs(project, overrides, opts = {}) {
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const filePrefix = typeof opts.filePrefix === 'string' ? opts.filePrefix : '';
  const out = [];
  for (const [name, def] of rawProps(project)) {
    const hidden = def.editable === false;
    const ptype = String(def.type || 'other').toLowerCase();
    const kind = KNOWN_PROP_TYPES.has(ptype) ? ptype : 'other';
    const dflt = wireValue(kind, def);
    const overridden = Object.prototype.hasOwnProperty.call(ov, name);
    let value = overridden ? ov[name] : dflt;
    if (kind === 'file' && typeof value === 'string' && value !== '' && filePrefix) {
      value = `${filePrefix}${value}`;
    }
    const entry = {
      name,
      ptype: kind,
      text: resolvePropText(project, typeof def.text === 'string' ? def.text : '', name, name),
      order: orderOf(def),
      value: value === undefined ? null : value,
      default: dflt === undefined ? null : dflt,
      overridden,
    };
    const cond = strField(def, 'condition');
    if (cond) entry.condition = cond;
    if (hidden) entry.hidden = true;
    if (Array.isArray(def.options)) {
      const options = def.options
        .filter((o) => o && 'label' in o && 'value' in o)
        .map((o) => {
          const rawLabel = typeof o.label === 'string' ? o.label : String(o.label ?? o.value);
          const opt = {
            label: resolvePropText(project, rawLabel, rawLabel, typeof o.value === 'string' ? o.value : JSON.stringify(o.value)),
            value: o.value,
          };
          const oc = strField(o, 'condition');
          if (oc) opt.condition = oc;
          return opt;
        });
      if (options.length) entry.options = options;
    }
    if (def.min !== undefined && Number.isFinite(Number(def.min))) entry.min = Number(def.min);
    if (def.max !== undefined && Number.isFinite(Number(def.max))) entry.max = Number(def.max);
    if (def.step !== undefined && Number.isFinite(Number(def.step))) entry.step = Number(def.step);
    if (def.precision !== undefined && Number.isFinite(Number(def.precision))) entry.precision = Number(def.precision);
    const ft = strField(def, 'fileType');
    if (ft) entry.fileType = ft;
    if ((kind === 'file' || kind === 'directory') && Array.isArray(opts.listFiles)) {
      const exts = FILE_EXT[ft] || null;
      const files = opts.listFiles.filter((f) => {
        if (exts === null) return true;
        const lower = f.toLowerCase();
        return exts.some((e) => lower.endsWith(e));
      });
      if (files.length) entry.files = files.slice(0, 200);
    }
    out.push(entry);
  }
  return out;
}

export function entryDirPrefix(entryRel) {
  if (typeof entryRel !== 'string') return '';
  const rel = entryRel.trim().replace(/\\/g, '/');
  if (rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) return '';
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i + 1);
}

async function pathExistsP(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function statFileP(p) {
  try {
    const st = await stat(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

async function isFileP(p) {
  return Boolean(await statFileP(p));
}

async function isNonSymlinkDirP(p) {
  try {
    const lst = await lstat(p);
    if (lst.isSymbolicLink()) return false;
    return lst.isDirectory();
  } catch {
    return false;
  }
}

function hasFileOrDirProp(project) {
  const props = project && project.general && project.general.properties;
  if (!props || typeof props !== 'object') return false;
  for (const v of Object.values(props)) {
    if (!v || typeof v !== 'object' || typeof v.type !== 'string') continue;
    const t = v.type.toLowerCase();
    if (t === 'file' || t === 'directory') return true;
  }
  return false;
}

function containedInDir(dir, abs) {
  const rel = relative(dir, abs);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function normalizeContentRating(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'everyone' || s === 'general' || s === 'g') return 'everyone';
  if (s === 'pg13' || s === 'pg-13' || s === 'pg 13' || s === 'questionable') return 'pg13';
  if (s === 'mature' || s === 'adult' || s === 'adultonly' || s === '18+' || s === 'r18' || s === 'r') return 'mature';
  return 'unrated';
}

function inferType(file) {
  if (VIDEO_EXT_RE.test(file)) return 'video';
  if (WEB_EXT_RE.test(file)) return 'web';
  if (IMAGE_EXT_RE.test(file)) return 'image';
  return 'scene';
}

async function listImages(dir) {
  const out = [];
  async function walk(current, prefix, depth) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= SLIDE_MAX) return;
      const name = entry.name;
      if (!name || name.startsWith('.') || entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (entry.isDirectory()) {
        if (depth >= SLIDE_MAX_DEPTH) continue;
        await walk(join(current, name), rel, depth + 1);
      } else if (IMAGE_EXT_RE.test(name)) {
        out.push(rel);
      }
    }
  }
  await walk(dir, '', 0);
  out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return out;
}

async function readPictureProjectP(dir, o) {
  const preset = o && o.preset && typeof o.preset === 'object' ? o.preset : null;
  if (!preset) return null;
  const mode = Number(preset.wallpapermode);
  const custom = typeof preset.customdirectory === 'string' ? preset.customdirectory.trim() : '';
  const single = typeof preset.image === 'string' ? preset.image.trim() : '';
  const slides = [];

  if (custom && (!Number.isFinite(mode) || mode === 1 || mode === 2)) {
    const customAbs = resolve(dir, custom);
    if (containedInDir(dir, customAbs)) {
      const prefix = custom.replace(/\\/g, '/').replace(/\/+$/, '');
      for (const name of await listImages(customAbs)) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (containedInDir(dir, resolve(dir, rel))) slides.push(rel);
      }
    }
  } else if (single && IMAGE_EXT_RE.test(single)) {
    const singleAbs = resolve(dir, single);
    if (containedInDir(dir, singleAbs) && await isFileP(singleAbs)) {
      slides.push(single.replace(/\\/g, '/'));
    }
  }

  if (!slides.length) return null;
  const switchTimes = preset.imageswitchtimes;
  const interval = typeof switchTimes === 'number' ? switchTimes : Number(switchTimes);
  return {
    file: slides[0],
    slides,
    slideIntervalMs: SLIDE_SWITCH_MS[interval] || null,
  };
}

async function resolveSceneMainFileP(dir, declared) {
  for (const candidate of [declared, 'scene.pkg', 'scene.json']) {
    if (!candidate) continue;
    const abs = resolve(dir, candidate);
    if (containedInDir(dir, abs) && await isFileP(abs)) return candidate;
  }
  let pkgs;
  try {
    pkgs = (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.pkg'));
  } catch {
    return null;
  }
  return pkgs.length === 1 ? pkgs[0] : null;
}

async function computeShallowSizeBytes(dir, fileAbs) {
  let total = 0;
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      try {
        const st = await stat(join(dir, entry.name));
        total += st.size;
      } catch { /* skip */ }
    }
  } catch { /* ignore */ }
  if (total === 0 && fileAbs) {
    try {
      total = (await stat(fileAbs)).size || 0;
    } catch { /* ignore */ }
  }
  return total;
}

async function listCandidateFiles(dir) {
  const out = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (out.length >= 200) break;
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue;
      if (e.isFile()) out.push(e.name);
      else if (e.isDirectory()) {
        try {
          const sub = await readdir(join(dir, e.name), { withFileTypes: true });
          for (const se of sub) {
            if (out.length >= 200) break;
            if (!se.isSymbolicLink() && se.isFile() && !se.name.startsWith('.')) {
              out.push(`${e.name}/${se.name}`);
            }
          }
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  return out;
}

function makeDeterministicId(source, dir, folderName) {
  if (source === 'workshop') {
    return /^[A-Za-z0-9_-]{1,32}$/.test(folderName)
      ? `ws_${folderName}`
      : `ws_${sha1Hex(dir)}`;
  }
  if (source === 'builtin') {
    return `builtin_${safeSlug(folderName)}_${sha1Hex(dir, 8)}`;
  }
  return `custom_${safeSlug(folderName)}_${sha1Hex(dir, 8)}`;
}

async function readProjectEntry(dir, source, baseUrl, preResolvedRealDir = null) {
  const pj = join(dir, 'project.json');
  const pjStat = await statFileP(pj);
  if (!pjStat) return null;

  const cacheKey = `${source}\0${dir}\0${baseUrl}`;
  const cached = projectEntryCache.get(cacheKey);
  if (cached && cached.mtimeMs === pjStat.mtimeMs && cached.size === pjStat.size) {
    return cached.item;
  }

  let rawText;
  try {
    rawText = await readFile(pj, 'utf8');
  } catch {
    return null;
  }
  const o = parseProjectJsonTolerant(rawText);
  if (!o) return null;

  const declared = typeof o.type === 'string' ? o.type.trim().toLowerCase() : '';
  if (declared === 'application') return null;

  let file = typeof o.file === 'string' && o.file.trim() !== '' ? o.file.trim() : null;
  let type;
  let slides = [];
  let slideIntervalMs = null;

  if (declared === 'preset' || (!file && o.preset)) {
    const picture = await readPictureProjectP(dir, o);
    if (!picture) return null;
    file = picture.file;
    slides = picture.slides;
    slideIntervalMs = picture.slideIntervalMs;
    type = 'image';
  } else if (file) {
    type = declared && KINDS.has(declared) ? (declared === 'preset' ? 'image' : declared) : inferType(file);
    if (type === 'application') return null;
    if (type === 'image') slides = [file.replace(/\\/g, '/')];
  } else if (declared === 'web') {
    if (await isFileP(join(dir, 'index.html'))) {
      file = 'index.html';
      type = 'web';
    } else {
      return null;
    }
  } else if (declared === 'scene') {
    const mainScene = await resolveSceneMainFileP(dir, null);
    if (!mainScene) return null;
    file = mainScene;
    type = 'scene';
  } else {
    return null;
  }

  let realDir = preResolvedRealDir;
  if (!realDir) {
    try {
      realDir = await realpath(dir);
    } catch {
      realDir = dir;
    }
  }

  const declaredSafe = typeof file === 'string' && containedInDir(dir, resolve(dir, file));
  const fileRel = type === 'scene'
    ? await resolveSceneMainFileP(dir, declaredSafe ? file : null)
    : (declaredSafe ? file : null);

  if (!fileRel) return null;
  const fileAbs = resolve(dir, fileRel);
  const fileStat = containedInDir(dir, fileAbs) ? await statFileP(fileAbs) : null;
  if (!fileStat) return null;

  try {
    const realFile = await realpath(fileAbs);
    if (!containedInDir(realDir, realFile)) return null;
  } catch {
    return null;
  }

  if (slides.length) {
    slides = slides.filter((s) => typeof s === 'string' && containedInDir(dir, resolve(dir, s)));
  }

  let previewAbs = null;
  if (typeof o.preview === 'string' && o.preview.trim()) {
    const pAbs = resolve(dir, o.preview.trim());
    if (containedInDir(dir, pAbs) && await isFileP(pAbs)) {
      try {
        if (containedInDir(realDir, await realpath(pAbs))) previewAbs = pAbs;
      } catch { /* ignore */ }
    }
  }
  if (!previewAbs) {
    for (const cand of PREVIEW_CANDIDATES) {
      const pAbs = join(dir, cand);
      if (await isFileP(pAbs)) {
        previewAbs = pAbs;
        break;
      }
    }
  }
  if (!previewAbs && type === 'image') {
    previewAbs = fileAbs;
  }

  const folderName = basename(dir);
  const id = makeDeterministicId(source, realDir, folderName);
  const relPosix = fileRel.replace(/\\/g, '/');
  const needsFileList = (type === 'scene' || type === 'web') && hasFileOrDirProp(o);
  const userPropDefs = (type === 'scene' || type === 'web')
    ? parseUserPropDefs(o, null, {
        filePrefix: type === 'web' ? entryDirPrefix(relPosix) : '',
        listFiles: needsFileList ? await listCandidateFiles(dir) : undefined,
      })
    : [];

  const sizeBytes = fileStat.size || 0;
  const encodedId = encodeURIComponent(id);
  const base = typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : '';
  const encodedEntryRel = relPosix.split('/').map(encodeURIComponent).join('/');

  const item = {
    id,
    title: typeof o.title === 'string' && o.title.trim() ? o.title.trim() : folderName,
    type,
    source,
    contentrating: normalizeContentRating(o.contentrating),
    dirAbs: dir,
    fileRel: relPosix,
    fileAbs,
    previewAbs,
    slides,
    slideIntervalMs,
    schemeColor: schemeToCss(
      o.general && o.general.properties && o.general.properties.schemecolor && o.general.properties.schemecolor.value,
    ),
    sizeBytes,
    userPropDefs,
    tags: Array.isArray(o.tags) ? o.tags.filter((t) => typeof t === 'string' && t.trim()) : [],
    description: typeof o.description === 'string' ? o.description.slice(0, 600) : '',
    workshopId: source === 'workshop' ? folderName : null,
    playable: true,
    mediaUrl: `${base}/media/${encodedId}`,
    previewUrl: previewAbs ? `${base}/preview/${encodedId}` : null,
    sceneFilesBase: (type === 'scene' || type === 'web') ? `${base}/scene-files/${encodedId}` : null,
    sceneLiveSrc: type === 'scene' ? relPosix : null,
    webEntryUrl: type === 'web' ? `${base}/scene-files/${encodedId}/${encodedEntryRel}` : null,
    webLiveSrc: type === 'web' ? `${base}/scene-files/${encodedId}/${encodedEntryRel}` : null,
    slideUrls: type === 'image' && slides.length > 1
      ? slides.map((s) => `${base}/media/${encodedId}?slide=${encodeURIComponent(s)}`)
      : [],
  };

  if (projectEntryCache.size >= PROJECT_CACHE_MAX) {
    const oldest = projectEntryCache.keys().next().value;
    if (oldest !== undefined) projectEntryCache.delete(oldest);
  }
  projectEntryCache.set(cacheKey, { mtimeMs: pjStat.mtimeMs, size: pjStat.size, item });
  return item;
}

async function hiddenEntryNamesP(root) {
  let text;
  try {
    text = await readFile(join(root, 'visibility.json'), 'utf8');
  } catch {
    return new Set();
  }
  const obj = parseProjectJsonTolerant(text);
  if (!obj) return new Set();
  const out = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (value === false) {
        out.add(String(key));
        out.add(String(key).replace(/\\/g, '/'));
        out.add(String(key).split(/[\\/]/).pop());
      } else if (value && typeof value === 'object') {
        walk(value);
      }
    }
  };
  walk(obj);
  return out;
}

async function collectProjectsFromRoot(root, source, { respectVisibility = false } = {}) {
  if (!(await pathExistsP(root))) return [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const hidden = respectVisibility ? await hiddenEntryNamesP(root) : new Set();
  const dirs = [];
  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    if (!entry.isDirectory()) continue;
    if (hidden.has(entry.name)) continue;
    dirs.push({ dir: join(root, entry.name), source });
  }
  return dirs;
}

async function collectProjectsFromCustomDir(dir) {
  if (await isFileP(join(dir, 'project.json'))) {
    return [{ dir, source: 'custom' }];
  }
  const projects = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return projects;
  }
  let count = 0;
  for (const entry of entries) {
    if (count >= CUSTOM_SUBDIR_LIMIT) break;
    if (!entry.name || entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    count++;
    const sub = join(dir, entry.name);
    if (await isFileP(join(sub, 'project.json'))) {
      projects.push({ dir: sub, source: 'custom' });
      continue;
    }
    // Check 1 level deeper (bounded) if immediate subdir is a category folder
    let nested;
    try {
      nested = await readdir(sub, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const subEntry of nested) {
      if (count >= CUSTOM_SUBDIR_LIMIT) break;
      if (!subEntry.name || subEntry.name.startsWith('.') || subEntry.isSymbolicLink() || !subEntry.isDirectory()) continue;
      count++;
      const subChild = join(sub, subEntry.name);
      if (await isFileP(join(subChild, 'project.json'))) {
        projects.push({ dir: subChild, source: 'custom' });
      }
    }
  }
  return projects;
}

function normalizeUploadToInventoryItem(u, baseUrl) {
  const base = typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : '';
  const id = String(u.id || '').startsWith('upload_') ? u.id : `upload_${u.id}`;
  const encodedId = encodeURIComponent(id);
  const type = u.type === 'video' ? 'video' : 'image';
  return {
    id,
    title: u.title || u.filename || id,
    type,
    source: 'upload',
    contentrating: normalizeContentRating(u.contentrating || 'everyone'),
    dirAbs: u.fileAbs ? normalize(join(u.fileAbs, '..')) : null,
    fileRel: u.filename || basename(u.fileAbs || ''),
    fileAbs: u.fileAbs,
    previewAbs: type === 'image' ? u.fileAbs : null,
    slides: type === 'image' && u.filename ? [u.filename] : [],
    slideIntervalMs: null,
    schemeColor: null,
    sizeBytes: Number(u.sizeBytes) || 0,
    userPropDefs: [],
    tags: [],
    description: '',
    workshopId: null,
    playable: true,
    mediaUrl: `${base}/media/${encodedId}`,
    previewUrl: type === 'image' ? `${base}/preview/${encodedId}` : null,
    sceneFilesBase: null,
    sceneLiveSrc: null,
    webEntryUrl: null,
    webLiveSrc: null,
    slideUrls: [],
  };
}

export async function scanInventory({ customWeDirs = [], uploads = [], baseUrl = '' } = {}) {
  const discovery = createSteamDiscovery({ WE_APPID: '431960' });
  const [installDir, libraryDirs] = await Promise.all([
    discovery.locateWallpaperEngineP(),
    discovery.owningLibrariesP(),
  ]);

  const candidates = [];
  const warnings = [];

  if (installDir) {
    for (const sub of ['defaultprojects', 'myprojects']) {
      const root = join(installDir, 'projects', sub);
      candidates.push(...(await collectProjectsFromRoot(root, 'builtin', { respectVisibility: true })));
    }
  }

  for (const lib of libraryDirs) {
    const wsRoot = join(lib, 'steamapps', 'workshop', 'content', '431960');
    candidates.push(...(await collectProjectsFromRoot(wsRoot, 'workshop')));
  }

  for (const rawDir of Array.isArray(customWeDirs) ? customWeDirs : []) {
    const v = validateCustomWeDir(rawDir);
    if (!v.ok) {
      warnings.push(`${String(rawDir || '')}: ${v.error}`);
      continue;
    }
    candidates.push(...(await collectProjectsFromCustomDir(v.path)));
  }

  const seenDirs = new Set();
  const dedupedCandidates = [];
  for (let i = 0; i < candidates.length; i += SCAN_CHUNK) {
    const chunk = candidates.slice(i, i + SCAN_CHUNK);
    const resolved = await Promise.all(
      chunk.map(async (c) => {
        if (!(await isNonSymlinkDirP(c.dir))) return null;
        let real = c.dir;
        try { real = await realpath(c.dir); } catch { /* ignore */ }
        return { ...c, realDir: real };
      }),
    );
    for (const c of resolved) {
      if (!c) continue;
      const k = pathKey(c.realDir);
      if (seenDirs.has(k)) continue;
      seenDirs.add(k);
      dedupedCandidates.push(c);
    }
  }

  const items = [];
  const seenIds = new Set();
  for (let i = 0; i < dedupedCandidates.length; i += SCAN_CHUNK) {
    const chunk = dedupedCandidates.slice(i, i + SCAN_CHUNK);
    const parsed = await Promise.all(
      chunk.map((c) => readProjectEntry(c.dir, c.source, baseUrl, c.realDir).catch(() => null)),
    );
    for (const item of parsed) {
      if (!item || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      items.push(item);
    }
  }

  for (const u of Array.isArray(uploads) ? uploads : []) {
    if (!u || !u.fileAbs) continue;
    const item = normalizeUploadToInventoryItem(u, baseUrl);
    if (!seenIds.has(item.id)) {
      seenIds.add(item.id);
      items.push(item);
    }
  }

  items.sort((a, b) => (a.title || '').localeCompare(b.title || ''));

  return {
    installDir,
    libraryDirs,
    items,
    warnings,
    scannedAt: Date.now(),
  };
}
