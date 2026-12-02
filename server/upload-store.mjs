/**
 * server/upload-store.mjs
 * Upload management, strict magic-byte validation, path safety checks, and native OS file/folder pickers.
 */

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, open, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative } from 'node:path';
import { atomicWriteFileP, enqueueConfigWrite, resolveDataDir } from './config-store.mjs';

export const UPLOAD_BASE64_MAX_BYTES = 128 * 1024 * 1024;
export const UPLOAD_IMPORT_MAX_BYTES = 512 * 1024 * 1024;
const SAFE_UPLOAD_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SENSITIVE_SEGMENTS = new Set(['.ssh', '.aws', '.gemini', 'system32', 'syswow64']);

const MP4_BRANDS = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6',
  'mp41', 'mp42', 'avc1', 'hvc1', 'hev1', 'm4v ',
  'M4V ', 'f4v ', 'dash', 'msnv', '3gp4', '3gp5', 'mmp4',
]);

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function isUncOrDevicePath(p) {
  return /^\\\\/.test(p) || /^\/\/\?/.test(p) || /^\/\/\./.test(p) || /^\/\/[^/]/.test(p);
}

function hasSensitivePathSegment(p) {
  const norm = normalize(String(p || ''));
  const parts = norm.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
  if (parts.length === 0) return true;
  for (const seg of parts) {
    if (SENSITIVE_SEGMENTS.has(seg)) return true;
  }
  if (/^[a-z]:$/.test(parts[0]) && parts[1] === 'windows') return true;
  if (norm.startsWith('/') && (parts[0] === 'windows' || parts[0] === 'etc' || parts[0] === 'system')) return true;
  return false;
}

function looksLikeTextOrScript(buf) {
  const head = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
  return (
    head.startsWith('<svg') ||
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.startsWith('<?xml') ||
    head.startsWith('#!')
  );
}

/**
 * Strict magic-byte identification for JPG, PNG, WebP, GIF, AVIF, MP4, WebM, MOV, MKV.
 * Rejects SVG, HTML, scripts, and arbitrary text regardless of filename extension.
 */
export function detectMagicType(buf, hintName = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (looksLikeTextOrScript(buf)) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 &&
    buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A
  ) {
    return { ext: 'png', mimeType: 'image/png', type: 'image' };
  }

  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    return { ext: 'jpg', mimeType: 'image/jpeg', type: 'image' };
  }

  // GIF: GIF87a / GIF89a
  if (buf.length >= 6) {
    const hdr = buf.toString('ascii', 0, 6);
    if (hdr === 'GIF87a' || hdr === 'GIF89a') {
      return { ext: 'gif', mimeType: 'image/gif', type: 'image' };
    }
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { ext: 'webp', mimeType: 'image/webp', type: 'image' };
  }

  // ISO BMFF (AVIF / MP4 / MOV): <size:4> 'ftyp' <major:4> [<minor:4> <compat...>]
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const boxSize = buf.readUInt32BE(0);
    if (boxSize >= 12 && boxSize <= 4096) {
      const major = buf.toString('ascii', 8, 12);
      const compatEnd = Math.min(buf.length, boxSize);
      const compat = [];
      for (let off = 16; off + 4 <= compatEnd; off += 4) {
        compat.push(buf.toString('ascii', off, off + 4));
      }

      if (
        major === 'avif' ||
        major === 'avis' ||
        ((major === 'mif1' || major === 'msf1') && (compat.includes('avif') || compat.includes('avis')))
      ) {
        return { ext: 'avif', mimeType: 'image/avif', type: 'image' };
      }

      if (major === 'qt  ') {
        return { ext: 'mov', mimeType: 'video/quicktime', type: 'video' };
      }

      if (MP4_BRANDS.has(major) || compat.some((b) => MP4_BRANDS.has(b))) {
        const lowerHint = String(hintName || '').toLowerCase();
        if (lowerHint.endsWith('.mov') && compat.includes('qt  ')) {
          return { ext: 'mov', mimeType: 'video/quicktime', type: 'video' };
        }
        return { ext: 'mp4', mimeType: 'video/mp4', type: 'video' };
      }
    }
  }

  // EBML (WebM / MKV): 1A 45 DF A3
  if (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) {
    const probe = buf.subarray(0, Math.min(buf.length, 256)).toString('latin1').toLowerCase();
    if (probe.includes('webm')) {
      return { ext: 'webm', mimeType: 'video/webm', type: 'video' };
    }
    if (probe.includes('matroska')) {
      return { ext: 'mkv', mimeType: 'video/x-matroska', type: 'video' };
    }
    if (String(hintName || '').toLowerCase().endsWith('.webm')) {
      return { ext: 'webm', mimeType: 'video/webm', type: 'video' };
    }
    return { ext: 'mkv', mimeType: 'video/x-matroska', type: 'video' };
  }

  return null;
}

function encodePowerShellScript(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function runPowerShellPicker(psScript) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ canceled: true, path: null, unsupported: true });
      return;
    }
    const encoded = encodePowerShellScript(psScript);
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout: 120_000 },
      (err, stdout) => {
        if (err) {
          resolve({ canceled: true, path: null, error: String(err.message || err) });
          return;
        }
        const selected = String(stdout || '').replace(/^\uFEFF/, '').trim();
        if (!selected) {
          resolve({ canceled: true, path: null });
          return;
        }
        resolve({ canceled: false, path: selected });
      },
    );
  });
}

export function pickMediaNative() {
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
    '$dlg.Title = "Select Wallpaper Media"',
    '$dlg.Filter = "Wallpapers (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.avif;*.mp4;*.webm;*.mov;*.mkv)|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.avif;*.mp4;*.webm;*.mov;*.mkv|All Files (*.*)|*.*"',
    '$dlg.Multiselect = $false',
    'if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }',
    '$owner.Dispose()',
  ].join('; ');
  return runPowerShellPicker(script);
}

export function pickFolderNative() {
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dlg.Description = "Select Wallpaper Engine Directory"',
    '$dlg.ShowNewFolderButton = $false',
    'if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
    '$owner.Dispose()',
  ].join('; ');
  return runPowerShellPicker(script);
}

function decodeBase64Strict(raw) {
  if (typeof raw !== 'string') throw httpError(400, 'base64 payload must be a string');
  let body = raw.trim();
  const dataUri = /^data:([^;,]+)?(?:;[^;,=]+=[^;,]+)*;base64,(.*)$/i.exec(body);
  if (dataUri) {
    const mime = (dataUri[1] || '').trim().toLowerCase();
    if (mime && (mime.includes('svg') || mime.includes('html') || mime.includes('xml') || mime.includes('javascript'))) {
      throw httpError(400, '不支持脚本或 SVG/HTML 格式');
    }
    body = dataUri[2];
  }
  const compact = body.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    throw httpError(400, '无效的 base64 数据');
  }
  const approxBytes = Math.floor((compact.length * 3) / 4);
  if (approxBytes > UPLOAD_BASE64_MAX_BYTES) {
    throw httpError(413, '文件过大（base64 上限 128MB）');
  }
  const buf = Buffer.from(compact, 'base64');
  if (!buf.length) throw httpError(400, '上传内容为空');
  if (buf.length > UPLOAD_BASE64_MAX_BYTES) {
    throw httpError(413, '文件过大（base64 上限 128MB）');
  }
  return buf;
}

function validateSafeSourceFile(filePath) {
  if (typeof filePath !== 'string') throw httpError(400, '文件路径无效');
  const cleaned = filePath.trim().replace(/^["']|["']$/g, '');
  if (!cleaned || /[\u0000-\u001f]/.test(cleaned)) {
    throw httpError(400, '文件路径包含非法字符');
  }
  if (isUncOrDevicePath(cleaned)) {
    throw httpError(400, '出于安全原因拒绝 UNC 或设备路径');
  }
  if (!isAbsolute(cleaned)) {
    throw httpError(400, '请输入绝对文件路径');
  }
  const norm = normalize(cleaned);
  if (hasSensitivePathSegment(norm)) {
    throw httpError(400, '出于安全原因拒绝访问受保护目录');
  }

  let lst;
  try {
    lst = lstatSync(norm);
  } catch {
    throw httpError(400, '源文件不存在或无法读取');
  }
  if (lst.isSymbolicLink()) {
    throw httpError(400, '出于安全原因拒绝符号链接文件');
  }
  if (!lst.isFile()) {
    throw httpError(400, '目标路径不是文件');
  }

  let real;
  try {
    real = realpathSync(norm);
  } catch {
    throw httpError(400, '无法解析源文件真实路径');
  }
  if (isUncOrDevicePath(real) || hasSensitivePathSegment(real)) {
    throw httpError(400, '源文件指向受保护目录');
  }

  return real;
}

export function createUploadStore({ dataDir } = {}) {
  const getDir = () => dataDir || resolveDataDir();
  const getUploadsDir = () => join(getDir(), 'uploads');
  const getMetaPath = () => join(getDir(), 'uploads-meta.json');

  function ensureUploadsDirSync() {
    const dir = getUploadsDir();
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  function readMetaSync() {
    const p = getMetaPath();
    if (!existsSync(p)) return {};
    try {
      let text = readFileSync(p, 'utf8');
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  async function writeMeta(meta) {
    await atomicWriteFileP(getMetaPath(), JSON.stringify(meta, null, 2) + '\n');
  }

  function resolveUploadFile(id) {
    if (typeof id !== 'string' || !SAFE_UPLOAD_ID_RE.test(id)) return null;
    const uploadsDir = getUploadsDir();
    const meta = readMetaSync();
    const entry = meta[id];
    if (entry && typeof entry.filename === 'string') {
      const candidate = normalize(join(uploadsDir, basename(entry.filename)));
      const rel = relative(normalize(uploadsDir), candidate);
      if (rel && !rel.startsWith('..') && !isAbsolute(rel) && existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  function listUploads() {
    const uploadsDir = getUploadsDir();
    const meta = readMetaSync();
    const out = [];
    for (const [id, entry] of Object.entries(meta)) {
      if (!SAFE_UPLOAD_ID_RE.test(id) || !entry || typeof entry !== 'object') continue;
      const fname = typeof entry.filename === 'string' ? basename(entry.filename) : '';
      if (!fname) continue;
      const abs = normalize(join(uploadsDir, fname));
      const rel = relative(normalize(uploadsDir), abs);
      if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(abs)) continue;
      out.push({
        id,
        title: typeof entry.title === 'string' && entry.title.trim() ? entry.title : id,
        filename: fname,
        ext: entry.ext || '',
        mimeType: entry.mimeType || '',
        type: entry.type === 'video' ? 'video' : 'image',
        fileAbs: abs,
        sizeBytes: Number(entry.sizeBytes) || 0,
        sha256: entry.sha256 || null,
        contentrating: entry.contentrating || 'everyone',
        createdAt: Number(entry.createdAt) || 0,
      });
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  }

  function deriveTitle(filename, explicitTitle) {
    if (typeof explicitTitle === 'string' && explicitTitle.trim()) {
      return explicitTitle.trim().slice(0, 80);
    }
    const base = basename(String(filename || 'upload')).replace(/\.[^.]+$/, '').trim();
    return (base || 'Uploaded Wallpaper').slice(0, 80);
  }

  async function saveUploadBase64({ filename = '', mimeType = '', base64, title } = {}) {
    const lowerMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
    if (lowerMime && (lowerMime.includes('svg') || lowerMime.includes('html') || lowerMime.includes('xml') || lowerMime.includes('javascript'))) {
      throw httpError(400, '不支持 SVG / HTML / 脚本文件');
    }

    const buf = decodeBase64Strict(base64);
    const detected = detectMagicType(buf, filename);
    if (!detected) {
      throw httpError(400, '文件魔数校验失败：仅支持 JPG/PNG/WebP/GIF/AVIF/MP4/WebM/MOV/MKV');
    }

    const sha256 = createHash('sha256').update(buf).digest('hex');

    return enqueueConfigWrite(async () => {
      const uploadsDir = ensureUploadsDirSync();
      const meta = readMetaSync();

      for (const [existingId, entry] of Object.entries(meta)) {
        if (entry && entry.sha256 === sha256) {
          const existingAbs = resolveUploadFile(existingId);
          if (existingAbs) {
            return { ...entry, id: existingId, fileAbs: existingAbs, duplicate: true };
          }
        }
      }

      const id = `upload_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
      const storedFilename = `${id}.${detected.ext}`;
      const targetAbs = join(uploadsDir, storedFilename);
      const tmpAbs = `${targetAbs}.tmp`;

      await mkdir(uploadsDir, { recursive: true });
      await writeFile(tmpAbs, buf);
      await rename(tmpAbs, targetAbs);

      const record = {
        id,
        title: deriveTitle(filename, title),
        filename: storedFilename,
        ext: detected.ext,
        mimeType: detected.mimeType,
        type: detected.type,
        sizeBytes: buf.length,
        sha256,
        contentrating: 'everyone',
        createdAt: Date.now(),
      };
      meta[id] = record;
      await writeMeta(meta);
      return { ...record, fileAbs: targetAbs, duplicate: false };
    });
  }

  async function importUploadPath(filePath, { title } = {}) {
    const safeSrc = validateSafeSourceFile(filePath);
    const st = await stat(safeSrc);
    if (st.size <= 0) throw httpError(400, '源文件为空');
    if (st.size > UPLOAD_IMPORT_MAX_BYTES) {
      throw httpError(413, '文件过大（上限 512MB）');
    }

    const headBuf = Buffer.alloc(Math.min(st.size, 512));
    const handle = await open(safeSrc, 'r');
    try {
      await handle.read(headBuf, 0, headBuf.length, 0);
    } finally {
      await handle.close();
    }

    const detected = detectMagicType(headBuf, safeSrc);
    if (!detected) {
      throw httpError(400, '文件魔数校验失败：仅支持 JPG/PNG/WebP/GIF/AVIF/MP4/WebM/MOV/MKV');
    }

    // Compute sha256 streaming/buffered
    const hash = createHash('sha256');
    const fh = await open(safeSrc, 'r');
    try {
      const chunk = Buffer.alloc(1024 * 1024);
      let pos = 0;
      while (pos < st.size) {
        const { bytesRead } = await fh.read(chunk, 0, chunk.length, pos);
        if (!bytesRead) break;
        hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
        pos += bytesRead;
      }
    } finally {
      await fh.close();
    }
    const sha256 = hash.digest('hex');

    return enqueueConfigWrite(async () => {
      const uploadsDir = ensureUploadsDirSync();
      const meta = readMetaSync();

      for (const [existingId, entry] of Object.entries(meta)) {
        if (entry && entry.sha256 === sha256) {
          const existingAbs = resolveUploadFile(existingId);
          if (existingAbs) {
            return { ...entry, id: existingId, fileAbs: existingAbs, duplicate: true };
          }
        }
      }

      const id = `upload_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
      const storedFilename = `${id}.${detected.ext}`;
      const targetAbs = join(uploadsDir, storedFilename);
      const tmpAbs = `${targetAbs}.tmp`;

      await mkdir(uploadsDir, { recursive: true });
      await copyFile(safeSrc, tmpAbs);
      await rename(tmpAbs, targetAbs);

      const record = {
        id,
        title: deriveTitle(basename(safeSrc), title),
        filename: storedFilename,
        ext: detected.ext,
        mimeType: detected.mimeType,
        type: detected.type,
        sizeBytes: st.size,
        sha256,
        contentrating: 'everyone',
        createdAt: Date.now(),
      };
      meta[id] = record;
      await writeMeta(meta);
      return { ...record, fileAbs: targetAbs, duplicate: false };
    });
  }

  async function deleteUpload(id) {
    if (typeof id !== 'string' || !SAFE_UPLOAD_ID_RE.test(id)) {
      throw httpError(400, '无效的上传 ID');
    }
    return enqueueConfigWrite(async () => {
      const uploadsDir = getUploadsDir();
      const meta = readMetaSync();
      const entry = meta[id];
      let deletedFile = false;

      if (entry && typeof entry.filename === 'string') {
        const targetAbs = normalize(join(uploadsDir, basename(entry.filename)));
        const rel = relative(normalize(uploadsDir), targetAbs);
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
          try {
            await unlink(targetAbs);
            deletedFile = true;
          } catch {
            // file already absent
          }
        }
      }

      const hadMeta = Object.prototype.hasOwnProperty.call(meta, id);
      if (hadMeta) {
        delete meta[id];
        await writeMeta(meta);
      }

      return { deleted: hadMeta || deletedFile, id };
    });
  }

  return {
    listUploads,
    saveUploadBase64,
    importUploadPath,
    deleteUpload,
    resolveUploadFile,
    pickMediaNative,
    pickFolderNative,
  };
}
