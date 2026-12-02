/**
 * server/config-store.mjs
 * Persistent configuration store with serialized write queue and atomic file publication.
 */

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeSettings, sanitizeSettingsPatch } from '../shared/settings-schema.mjs';

let atomicTmpSeq = 0;
let writeQueue = Promise.resolve();

export function resolveDataDir() {
  const override = process.env.AGY_WE_DATA_DIR;
  if (typeof override === 'string' && override.trim()) {
    return path.resolve(override.trim());
  }
  return path.join(os.homedir(), '.gemini', 'config', 'wallpaper-engine-data');
}

export function configFilePath(dataDir = resolveDataDir()) {
  return path.join(dataDir, 'config.json');
}

export function enqueueConfigWrite(fn) {
  const p = writeQueue.then(fn, fn);
  writeQueue = p.then(() => {}, () => {});
  return p;
}

export async function atomicWriteFileP(targetPath, content) {
  const dir = path.dirname(targetPath);
  await mkdir(dir, { recursive: true });
  atomicTmpSeq = (atomicTmpSeq + 1) % 1_000_000;
  const tmpPath = `${targetPath}.tmp.${process.pid}.${String(atomicTmpSeq).padStart(6, '0')}`;
  await writeFile(tmpPath, content, 'utf8');

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await rename(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES')) {
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        continue;
      }
      break;
    }
  }

  // Fallback direct write if rename is blocked on cross-device or transient lock
  try {
    await writeFile(targetPath, content, 'utf8');
  } catch (writeErr) {
    throw lastErr || writeErr;
  } finally {
    try { await unlink(tmpPath); } catch { /* ignore */ }
  }
}

function readRawConfigSync(dataDir = resolveDataDir()) {
  const file = configFilePath(dataDir);
  if (!existsSync(file)) return {};
  try {
    let text = readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function readConfig(dataDir = resolveDataDir()) {
  return sanitizeSettings(readRawConfigSync(dataDir));
}

export function updateConfig(patch, dataDir = resolveDataDir()) {
  return enqueueConfigWrite(async () => {
    const dir = dataDir || resolveDataDir();
    mkdirSync(dir, { recursive: true });
    const current = readConfig(dir);
    const next = sanitizeSettingsPatch(patch, current);
    await atomicWriteFileP(configFilePath(dir), JSON.stringify(next, null, 2) + '\n');
    return next;
  });
}

export async function readJsonFileTolerant(filePath) {
  try {
    let text = await readFile(filePath, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
