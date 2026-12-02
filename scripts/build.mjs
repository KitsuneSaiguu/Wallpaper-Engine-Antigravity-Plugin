import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = resolve(ROOT, 'dist');

const CLIENT_SOURCES = [
  'shared/settings-schema.mjs',
  'client/auto-tint.mjs',
  'client/core-css.mjs',
  'client/wallpaper-layer.mjs',
  'client/font-engine.mjs',
  'client/rotation-controller.mjs',
  'client/settings-ui.mjs',
  'client/runtime-entry.mjs',
];

const GLASS_SOURCES = [
  'packages/wallpaper-engine-glass/src/glass-css.mjs',
  'packages/wallpaper-engine-glass/src/glass-runtime.mjs',
];

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

/**
 * Walk JS source skipping comments, strings, template literals, and regex literals,
 * calling `onTopLevelWord(word, startIdx, src, cursorObj)` or collecting masked ranges.
 */
function scanJs(src, onToken) {
  const len = src.length;
  let i = 0;
  let braceDepth = 0;
  const templateBraceStack = [];
  let prevSignificant = '';

  const canStartRegex = () => {
    if (!prevSignificant) return true;
    return '([{:;,=!?&|+-*%^~<>'.includes(prevSignificant) ||
      prevSignificant === 'return' ||
      prevSignificant === 'throw' ||
      prevSignificant === 'case' ||
      prevSignificant === 'typeof' ||
      prevSignificant === 'void' ||
      prevSignificant === 'delete' ||
      prevSignificant === 'await' ||
      prevSignificant === 'yield' ||
      prevSignificant === 'in' ||
      prevSignificant === 'of' ||
      prevSignificant === 'else';
  };

  function skipTemplatePart() {
    while (i < len) {
      const c = src[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        i++;
        prevSignificant = '`';
        return;
      }
      if (c === '$' && src[i + 1] === '{') {
        i += 2;
        templateBraceStack.push(braceDepth);
        braceDepth++;
        prevSignificant = '{';
        return;
      }
      i++;
    }
  }

  while (i < len) {
    const ch = src[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i++;
      continue;
    }

    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // String literals
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < len) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      prevSignificant = q;
      continue;
    }

    // Template literal
    if (ch === '`') {
      i++;
      skipTemplatePart();
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex()) {
      i++;
      let inClass = false;
      while (i < len) {
        const rc = src[i];
        if (rc === '\\') { i += 2; continue; }
        if (rc === '[') inClass = true;
        else if (rc === ']') inClass = false;
        else if (rc === '/' && !inClass) { i++; break; }
        else if (rc === '\n') break;
        i++;
      }
      while (i < len && isIdentPart(src[i])) i++;
      prevSignificant = '/';
      continue;
    }

    // Braces
    if (ch === '{') {
      braceDepth++;
      i++;
      prevSignificant = '{';
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      if (templateBraceStack.length && templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        templateBraceStack.pop();
        skipTemplatePart();
        continue;
      }
      prevSignificant = '}';
      continue;
    }

    // Identifiers
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentPart(src[i])) i++;
      const word = src.slice(start, i);
      const jumpTo = onToken ? onToken({ word, start, end: i, braceDepth, prevSignificant }) : null;
      if (typeof jumpTo === 'number' && jumpTo > i) {
        i = jumpTo;
        prevSignificant = ';';
      } else {
        prevSignificant = word;
      }
      continue;
    }

    prevSignificant = ch;
    i++;
  }
}

function findStatementEnd(src, fromIdx) {
  const len = src.length;
  let i = fromIdx;
  let depth = 0;
  let seenFromOrBrace = false;

  while (i < len) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < len) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      seenFromOrBrace = true;
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') { depth++; i++; continue; }
    if (ch === '}' || ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1);
      i++;
      if (ch === '}' && depth === 0) seenFromOrBrace = true;
      continue;
    }
    if (ch === ';' && depth === 0) {
      return i + 1;
    }
    if (ch === '\n' && depth === 0 && seenFromOrBrace) {
      // Handle ASI if next non-space token isn't `from`
      let k = i + 1;
      while (k < len && (src[k] === ' ' || src[k] === '\t')) k++;
      if (!src.startsWith('from', k)) {
        return i + 1;
      }
    }
    i++;
  }
  return len;
}

function stripEsmModuleSyntax(sourceText) {
  const removals = [];
  scanJs(sourceText, ({ word, start, end, braceDepth, prevSignificant }) => {
    if (braceDepth !== 0) return null;
    if (prevSignificant === '.') return null;

    if (word === 'import') {
      let k = end;
      while (k < sourceText.length && (sourceText[k] === ' ' || sourceText[k] === '\t' || sourceText[k] === '\r' || sourceText[k] === '\n')) k++;
      const next = sourceText[k];
      if (next === '(' || next === '.') return null; // dynamic import or import.meta
      const stmtEnd = findStatementEnd(sourceText, end);
      removals.push([start, stmtEnd]);
      return stmtEnd;
    }

    if (word === 'export') {
      let k = end;
      while (k < sourceText.length && (sourceText[k] === ' ' || sourceText[k] === '\t' || sourceText[k] === '\r' || sourceText[k] === '\n')) k++;
      const rest = sourceText.slice(k);
      if (rest.startsWith('{') || rest.startsWith('*')) {
        const stmtEnd = findStatementEnd(sourceText, k);
        removals.push([start, stmtEnd]);
        return stmtEnd;
      }
      if (/^default\b/.test(rest)) {
        const afterDefault = k + 'default'.length;
        let m = afterDefault;
        while (m < sourceText.length && (sourceText[m] === ' ' || sourceText[m] === '\t')) m++;
        if (/^(?:async\s+)?(?:function|class)\b/.test(sourceText.slice(m))) {
          removals.push([start, m]);
          return m;
        }
        const stmtEnd = findStatementEnd(sourceText, afterDefault);
        removals.push([start, stmtEnd]);
        return stmtEnd;
      }
      // export const / let / var / function / async / class -> strip `export `
      removals.push([start, k]);
      return k;
    }
    return null;
  });

  if (!removals.length) return sourceText;
  let out = '';
  let cursor = 0;
  for (const [s, e] of removals) {
    if (s < cursor) continue;
    out += sourceText.slice(cursor, s);
    // Preserve newline count for clean debugging
    const slice = sourceText.slice(s, e);
    const nlCount = (slice.match(/\n/g) || []).length;
    out += '\n'.repeat(nlCount);
    cursor = e;
  }
  out += sourceText.slice(cursor);
  return out;
}

function assertValidBundle(code, filename) {
  new vm.Script(code, { filename });

  const stray = [];
  scanJs(code, ({ word, start, end, prevSignificant }) => {
    if (prevSignificant === '.') return null;
    if (word === 'import') {
      let k = end;
      while (k < code.length && (code[k] === ' ' || code[k] === '\t')) k++;
      if (code[k] !== '(') stray.push(`stray import at ${start}`);
    } else if (word === 'export') {
      stray.push(`stray export at ${start}`);
    } else if (word === 'require') {
      let k = end;
      while (k < code.length && (code[k] === ' ' || code[k] === '\t')) k++;
      if (code[k] === '(') stray.push(`stray require( at ${start}`);
    } else if (word === 'node') {
      if (code[end] === ':') stray.push(`stray node: at ${start}`);
    }
    return null;
  });

  if (stray.length > 0) {
    throw new Error(`Bundle validation failed for ${filename}: ${stray.join(', ')}`);
  }
}

function buildClientBundle() {
  const chunks = [];
  for (const rel of CLIENT_SOURCES) {
    const abs = resolve(ROOT, rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing client source file: ${rel}`);
    }
    const raw = readFileSync(abs, 'utf8');
    chunks.push(`// === ${rel} ===\n${stripEsmModuleSyntax(raw)}`);
  }

  const bundle = [
    '// Auto-generated by scripts/build.mjs. Do not edit directly.',
    '(function (root) {',
    "  'use strict';",
    chunks.join('\n\n'),
    '  const api = { mount };',
    '  if (root) root.__agWeClientBundle = api;',
    '  if (typeof globalThis !== "undefined") globalThis.__agWeClientBundle = api;',
    '  if (typeof window !== "undefined") window.__agWeClientBundle = api;',
    '})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this);',
    '',
  ].join('\n');

  assertValidBundle(bundle, 'dist/client-bundle.js');
  mkdirSync(DIST_DIR, { recursive: true });
  const outPath = resolve(DIST_DIR, 'client-bundle.js');
  writeFileSync(outPath, bundle, 'utf8');
  return outPath;
}

function buildGlassBundleIfPresent() {
  const missing = GLASS_SOURCES.filter((rel) => !existsSync(resolve(ROOT, rel)));
  if (missing.length > 0) {
    return { built: false, missing };
  }

  const rawFiles = GLASS_SOURCES.map((rel) => ({
    rel,
    raw: readFileSync(resolve(ROOT, rel), 'utf8'),
  }));

  // If glass sources reference settings-schema symbols, include shared/settings-schema.mjs
  const needsSchema = rawFiles.some((f) => /settings-schema\.mjs/.test(f.raw));
  const ordered = needsSchema
    ? [{ rel: 'shared/settings-schema.mjs', raw: readFileSync(resolve(ROOT, 'shared/settings-schema.mjs'), 'utf8') }, ...rawFiles]
    : rawFiles;

  const chunks = ordered.map(({ rel, raw }) => `// === ${rel} ===\n${stripEsmModuleSyntax(raw)}`);
  const bundle = [
    '// Auto-generated by scripts/build.mjs. Do not edit directly.',
    '(function (root) {',
    "  'use strict';",
    chunks.join('\n\n'),
    '  const sub = (typeof window !== "undefined" && window.__agWeGlassSubpackage) || (root && root.__agWeGlassSubpackage) || (typeof globalThis !== "undefined" && globalThis.__agWeGlassSubpackage) || null;',
    '  if (sub) {',
    '    if (typeof window !== "undefined") window.__agWeGlassSubpackage = sub;',
    '    if (typeof globalThis !== "undefined") globalThis.__agWeGlassSubpackage = sub;',
    '  }',
    '})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this);',
    '',
  ].join('\n');

  assertValidBundle(bundle, 'dist/glass-bundle.js');
  mkdirSync(DIST_DIR, { recursive: true });
  const outPath = resolve(DIST_DIR, 'glass-bundle.js');
  writeFileSync(outPath, bundle, 'utf8');
  return { built: true, outPath };
}

export function buildAll() {
  const clientPath = buildClientBundle();
  const glassRes = buildGlassBundleIfPresent();
  return { clientPath, glassRes };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { clientPath, glassRes } = buildAll();
  console.log('[build] client bundle:', clientPath);
  if (glassRes.built) {
    console.log('[build] glass bundle:', glassRes.outPath);
  } else {
    console.log('[build] glass sources not yet present, skipped:', glassRes.missing.join(', '));
  }
}
