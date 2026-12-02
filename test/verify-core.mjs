/**
 * test/verify-core.mjs
 * Comprehensive Node 24 zero-dependency verification for schema, discovery, scan,
 * uploads, system fonts, and media-server HTTP/Range/security/shim endpoints.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BATTERY_SAVER_MODE_VALUES,
  BUBBLE_GLASS_MODE_VALUES,
  BUILTIN_FONTS,
  DEFAULTS,
  DIM_MODE_VALUES,
  FILTER_VALUES,
  FIT_VALUES,
  GLASS_PRESETS,
  PLUGIN_CARD_GLASS_MODE_VALUES,
  RATING_VALUES,
  SOURCE_VALUES,
  TYPE_VALUES,
  isSystemFontKey,
  resolveFontStack,
  sanitizeSettings,
  sanitizeSettingsPatch,
  systemFontKeyOf,
  systemFontNameOf,
} from '../shared/settings-schema.mjs';
import {
  computeTintFromPixels,
  deriveGlassTintsFromRgb,
  parseHexTintFallback,
} from '../client/auto-tint.mjs';
import { readConfig, resolveDataDir, updateConfig } from '../server/config-store.mjs';
import { createMediaServer } from '../server/media-server.mjs';
import { createSteamDiscovery } from '../server/steam-discovery.mjs';
import { createSystemFonts } from '../server/system-fonts.mjs';
import { createUploadStore, detectMagicType } from '../server/upload-store.mjs';
import {
  parseProjectJsonTolerant,
  parseUserPropDefs,
  scanInventory,
  schemeToCss,
  validateCustomWeDir,
} from '../server/wallpaper-scan.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

// Minimal valid 1x1 transparent PNG
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
  '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

// Minimal valid ISO BMFF MP4 header (`ftyp` `isom`) + padding (>16 bytes for range tests)
const VALID_MP4_BYTES = Buffer.concat([
  Buffer.from([
    0x00, 0x00, 0x00, 0x18, // box size 24
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00, // minor version
    0x69, 0x73, 0x6f, 0x6d, // compat 'isom'
    0x6d, 0x70, 0x34, 0x31, // compat 'mp41'
  ]),
  Buffer.from('000000086d646174deadbeefcafebabe1122334455667788', 'hex'),
]);

function rawHttpGet(port, rawPath, headers = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: 'GET',
        path: rawPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', rejectPromise);
    req.end();
  });
}

async function runTests() {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ag-we-verify-core-'));
  const prevDataDir = process.env.AGY_WE_DATA_DIR;
  const prevSteamRoot = process.env.AGY_WE_STEAM_ROOT;

  try {
    const dataDir = path.join(tmpRoot, 'data');
    process.env.AGY_WE_DATA_DIR = dataDir;
    assert.equal(resolveDataDir(), path.resolve(dataDir));

    // ------------------------------------------------------------------
    // 1. shared/settings-schema.mjs
    // ------------------------------------------------------------------
    console.log('[verify-core] 1. Checking shared/settings-schema.mjs...');
    assert.deepEqual(TYPE_VALUES, ['scene', 'web', 'video', 'image']);
    assert.deepEqual(RATING_VALUES, ['everyone', 'pg13', 'mature', 'unrated']);
    assert.deepEqual(SOURCE_VALUES, ['all', 'workshop', 'builtin', 'custom', 'upload']);
    assert.deepEqual(FIT_VALUES, ['cover', 'contain', 'center', 'fill']);
    assert.ok(FILTER_VALUES.includes('vivid') && FILTER_VALUES.includes('none'));

    for (const presetId of ['default', 'frosted', 'crystal', 'obsidian', 'sunset']) {
      assert.ok(GLASS_PRESETS[presetId], `Missing preset ${presetId}`);
    }
    for (const fontName of ['inherit', 'Inter', 'Segoe UI', 'Microsoft YaHei', 'JetBrains Mono', 'monospace']) {
      assert.ok(BUILTIN_FONTS.includes(fontName), `Missing builtin font ${fontName}`);
    }

    const sanitizedDefaults = sanitizeSettings(null);
    assert.equal(sanitizedDefaults.enabled, DEFAULTS.enabled);
    assert.equal(sanitizedDefaults.wallpaperOpacity, 88);
    assert.equal(sanitizedDefaults.wallpaperDim, 0);
    assert.equal(sanitizedDefaults.wallpaperDimMode, 'optical');
    assert.deepEqual(DIM_MODE_VALUES, ['optical', 'overlay']);
    assert.equal(sanitizedDefaults.sceneFps, 30);
    assert.equal(sanitizedDefaults.glassPreset, 'default');
    assert.equal(sanitizedDefaults.chatBubbleGlassMode, 'sync');
    assert.equal(sanitizedDefaults.chatBubbleBlur, 16);
    assert.equal(sanitizedDefaults.chatBubbleTransparency, 45);
    assert.equal(sanitizedDefaults.chatBubbleColor, '');
    assert.deepEqual(BUBBLE_GLASS_MODE_VALUES, ['sync', 'custom']);
    assert.equal(sanitizedDefaults.pluginCardGlassMode, 'sync');
    assert.equal(sanitizedDefaults.pluginCardBlur, 16);
    assert.equal(sanitizedDefaults.pluginCardTransparency, 45);
    assert.equal(sanitizedDefaults.pluginCardColor, '');
    assert.deepEqual(PLUGIN_CARD_GLASS_MODE_VALUES, ['sync', 'custom']);
    assert.equal(DEFAULTS.leftSidebarRadius, 8);
    assert.equal(DEFAULTS.rightSidebarRadius, 8);
    assert.deepEqual(DEFAULTS.leftSidebarCorners, { tl: 0, tr: 8, br: 8, bl: 0 });
    assert.deepEqual(DEFAULTS.rightSidebarCorners, { tl: 8, tr: 0, br: 0, bl: 8 });
    assert.equal(sanitizedDefaults.fontsEnabled, false);
    assert.deepEqual(BATTERY_SAVER_MODE_VALUES, ['throttle', 'pause']);
    assert.equal(sanitizedDefaults.batterySaverEnabled, true);
    assert.equal(sanitizedDefaults.batterySaverMode, 'throttle');
    assert.equal(sanitizedDefaults.idlePauseMin, 0);
    assert.equal(sanitizedDefaults.shortcutsEnabled, true);
    assert.equal(sanitizedDefaults.perWallpaperEnabled, false);
    assert.deepEqual(sanitizedDefaults.perWallpaperOverrides, {});
    assert.deepEqual(sanitizedDefaults.savedProfiles, []);
    assert.equal(sanitizedDefaults.glassAutoTint, false);

    // Per-wallpaper overrides merge & null-delete + savedProfiles sanitization
    const patchedAdv = sanitizeSettingsPatch({
      batterySaverMode: 'pause',
      idlePauseMin: 120,
      glassAutoTint: true,
      perWallpaperEnabled: true,
      perWallpaperOverrides: {
        wp_a: { wallpaperOpacity: 65, wallpaperDim: 25, wallpaperFilter: 'vivid', framedTextShadowStrength: 999 },
        wp_b: { wallpaperBlur: 8 },
      },
      savedProfiles: [
        { id: 'p1', name: 'Night Cinema', updatedAt: 1000, snapshot: { glassWindowMode: 'framed', glassBlur: 20, bogusKey: 123 } },
        { id: '', name: '' }, // dropped
      ],
    }, DEFAULTS);
    assert.equal(patchedAdv.batterySaverMode, 'pause');
    assert.equal(patchedAdv.idlePauseMin, 60);
    assert.equal(patchedAdv.glassAutoTint, true);
    assert.equal(patchedAdv.perWallpaperOverrides.wp_a.wallpaperOpacity, 65);
    assert.equal(patchedAdv.perWallpaperOverrides.wp_a.framedTextShadowStrength, 100);
    assert.equal(patchedAdv.savedProfiles.length, 1);
    assert.equal(patchedAdv.savedProfiles[0].snapshot.glassWindowMode, 'framed');
    assert.equal('bogusKey' in patchedAdv.savedProfiles[0].snapshot, false);
    const patchedDelOverride = sanitizeSettingsPatch({
      perWallpaperOverrides: { wp_a: null },
    }, patchedAdv);
    assert.equal('wp_a' in patchedDelOverride.perWallpaperOverrides, false);
    assert.equal(patchedDelOverride.perWallpaperOverrides.wp_b.wallpaperBlur, 8);

    // client/auto-tint.mjs pure pixel & fallback helpers
    const bluePixels = new Uint8ClampedArray(16 * 4);
    for (let i = 0; i < 16; i += 1) {
      bluePixels[i * 4] = 36;
      bluePixels[i * 4 + 1] = 120;
      bluePixels[i * 4 + 2] = 220;
      bluePixels[i * 4 + 3] = 255;
    }
    const tintRes = computeTintFromPixels(bluePixels);
    assert.ok(tintRes && /^#[0-9a-f]{6}$/.test(tintRes.dominant) && /^#[0-9a-f]{6}$/.test(tintRes.darkTint) && /^#[0-9a-f]{6}$/.test(tintRes.lightTint));
    const derived = deriveGlassTintsFromRgb(220, 90, 60);
    assert.ok(/^#[0-9a-f]{6}$/.test(derived.dominant) && /^#[0-9a-f]{6}$/.test(derived.darkTint) && /^#[0-9a-f]{6}$/.test(derived.lightTint));
    const parsedRgb = parseHexTintFallback('rgb(51, 102, 153)');
    assert.ok(parsedRgb && /^#[0-9a-f]{6}$/.test(parsedRgb.darkTint) && /^#[0-9a-f]{6}$/.test(parsedRgb.lightTint));
    const parsedHex = parseHexTintFallback('#336699');
    assert.deepEqual(parsedHex, parsedRgb);

    const patchedCorners = sanitizeSettingsPatch({ leftSidebarCorners: { tl: 12, bl: 99, tr: -5 } }, DEFAULTS);
    assert.deepEqual(patchedCorners.leftSidebarCorners, { tl: 12, tr: 0, br: 8, bl: 28 });
    const partialCorners = sanitizeSettingsPatch({ leftSidebarCorners: { tl: 12, bl: 99 } }, DEFAULTS);
    assert.deepEqual(partialCorners.leftSidebarCorners, { tl: 12, tr: 8, br: 8, bl: 28 });

    const clamped = sanitizeSettings({
      enabled: 'yes',
      wallpaperOpacity: 999,
      wallpaperBlur: -5,
      wallpaperDim: 120,
      wallpaperDimMode: 'bogus',
      wallpaperFit: 'invalid-fit',
      wallpaperFilter: 'invalid-filter',
      sceneFps: 45,
      videoFpsCap: 120,
      volume: -10,
      rotationIntervalMin: 99999,
      glassPreset: 'nonexistent',
      glassColorLight: 'not-a-hex',
      glassColorDark: '#AABBCC',
      glassTransparency: 150,
      glassBlur: 99,
      glassBorderAlpha: -4,
      glassFidelity: 200,
      uiFontSize: 8, // below 11 -> clamped to 11
      codeFontSize: 0, // <=0 -> 0
      uiFontWeight: 900, // clamped to 700
      uiLineHeight: 1.567, // rounded to precision 2 -> 1.57
      uiLetterSpacing: -5, // clamped to -0.5
      filterTypes: ['video', 'invalid', 'scene'],
      glassMode: { settingsWindow: 'custom', conversation: 'bogus' },
      userProps: { wp1: { speed: 2.5, flag: true, bad: { nested: 1 } } },
    });
    assert.equal(clamped.enabled, true);
    assert.equal(clamped.wallpaperOpacity, 100);
    assert.equal(clamped.wallpaperBlur, 0);
    assert.equal(clamped.wallpaperDim, 85);
    assert.equal(clamped.wallpaperDimMode, 'optical');
    assert.equal(sanitizeSettings({ wallpaperDim: -120, wallpaperDimMode: 'overlay' }).wallpaperDim, -85);
    assert.equal(sanitizeSettings({ wallpaperDim: -30, wallpaperDimMode: 'overlay' }).wallpaperDimMode, 'overlay');
    assert.equal(clamped.wallpaperFit, 'cover');
    assert.equal(clamped.wallpaperFilter, 'none');
    assert.equal(clamped.sceneFps, 30);
    assert.equal(clamped.videoFpsCap, 0);
    assert.equal(clamped.volume, 0);
    assert.equal(clamped.rotationIntervalMin, 1440);
    assert.equal(clamped.glassPreset, 'default');
    assert.equal(clamped.glassColorLight, '#ffffff');
    assert.equal(clamped.glassColorDark, '#aabbcc');
    assert.equal(clamped.glassTransparency, 100);
    assert.equal(clamped.glassBlur, 40);
    assert.equal(clamped.glassBorderAlpha, 0);
    assert.equal(clamped.glassFidelity, 100);
    assert.equal(clamped.uiFontSize, 11);
    assert.equal(clamped.codeFontSize, 0);
    assert.equal(clamped.uiFontWeight, 700);
    assert.equal(clamped.uiLineHeight, 1.57);
    assert.equal(clamped.uiLetterSpacing, -0.5);
    assert.deepEqual(clamped.filterTypes, ['scene', 'video']);
    assert.equal(clamped.glassMode.settingsWindow, 'custom');
    assert.equal(clamped.glassMode.conversation, 'inherit');
    assert.equal(sanitizeSettings({ chatBubbleGlassMode: 'bogus', chatBubbleBlur: 99, chatBubbleTransparency: -5 }).chatBubbleGlassMode, 'sync');
    assert.equal(sanitizeSettings({ chatBubbleGlassMode: 'custom', chatBubbleBlur: 99, chatBubbleTransparency: -5 }).chatBubbleGlassMode, 'custom');
    assert.equal(sanitizeSettings({ chatBubbleBlur: 99 }).chatBubbleBlur, 40);
    assert.equal(sanitizeSettings({ chatBubbleTransparency: -5 }).chatBubbleTransparency, 0);
    assert.equal(sanitizeSettings({ pluginCardGlassMode: 'bogus', pluginCardBlur: 99, pluginCardTransparency: -5 }).pluginCardGlassMode, 'sync');
    assert.equal(sanitizeSettings({ pluginCardGlassMode: 'custom', pluginCardBlur: 99, pluginCardTransparency: -5 }).pluginCardGlassMode, 'custom');
    assert.equal(sanitizeSettings({ pluginCardBlur: 99 }).pluginCardBlur, 40);
    assert.equal(sanitizeSettings({ pluginCardTransparency: -5 }).pluginCardTransparency, 0);
    assert.deepEqual(clamped.userProps, { wp1: { speed: 2.5, flag: true } });

    const patched = sanitizeSettingsPatch(
      {
        wallpaperOpacity: 72,
        glassMode: { leftSidebar: 'custom' },
        userProps: { wp1: { speed: 1.0 } },
      },
      clamped,
    );
    assert.equal(patched.wallpaperOpacity, 72);
    assert.equal(patched.glassMode.settingsWindow, 'custom');
    assert.equal(patched.glassMode.leftSidebar, 'custom');
    assert.deepEqual(patched.userProps, { wp1: { speed: 1.0 } });

    // Font stack & system font key helpers
    const sysKey = systemFontKeyOf('Cascadia Mono');
    assert.equal(sysKey, 'sys:Cascadia Mono');
    assert.equal(isSystemFontKey(sysKey), true);
    assert.equal(systemFontNameOf(sysKey), 'Cascadia Mono');
    assert.ok(resolveFontStack(sysKey).startsWith('"Cascadia Mono",'));
    assert.equal(systemFontKeyOf('Bad;Font{}'), '');
    assert.equal(resolveFontStack('Inter').includes('"Inter"'), true);
    assert.equal(resolveFontStack('unknown-font'), 'inherit');

    // Config store isolated roundtrip
    const initialCfg = readConfig(dataDir);
    assert.equal(initialCfg.wallpaperOpacity, 88);
    const updatedCfg = await updateConfig({ activeId: 'test_wp', wallpaperBlur: 12 }, dataDir);
    assert.equal(updatedCfg.activeId, 'test_wp');
    assert.equal(readConfig(dataDir).wallpaperBlur, 12);

    // ------------------------------------------------------------------
    // 2. server/steam-discovery.mjs & server/wallpaper-scan.mjs
    // ------------------------------------------------------------------
    console.log('[verify-core] 2. Checking Steam discovery & wallpaper-scan...');
    if (existsSync('D:\\steam')) {
      delete process.env.AGY_WE_STEAM_ROOT;
      const discovery = createSteamDiscovery({ WE_APPID: '431960' });
      const [installDir, libs] = await Promise.all([
        discovery.locateWallpaperEngineP(),
        discovery.owningLibrariesP(),
      ]);
      assert.ok(installDir, 'Expected Wallpaper Engine installDir to be detected on D:\\steam');
      assert.ok(libs.length >= 1, 'Expected at least 1 Steam library with WE workshop/content');

      const realInv = await scanInventory({ baseUrl: 'http://127.0.0.1:1' });
      const typesFound = new Set(realInv.items.map((x) => x.type));
      console.log(`[verify-core]    Real Steam WE items=${realInv.items.length}, types=${[...typesFound].join(',')}`);
      assert.ok(typesFound.has('scene'), 'Expected real Steam WE scan to include scene wallpapers');
      assert.ok(typesFound.has('web'), 'Expected real Steam WE scan to include web wallpapers');
      assert.ok(typesFound.has('video'), 'Expected real Steam WE scan to include video wallpapers');
    } else {
      console.log('[verify-core]    D:\\steam not present; skipping real Steam assertion.');
    }

    // Synthetic multi-project + single-project custom WE directories
    const isolatedEmptySteam = path.join(tmpRoot, 'no-steam-here');
    await mkdir(isolatedEmptySteam, { recursive: true });
    process.env.AGY_WE_STEAM_ROOT = isolatedEmptySteam;

    const multiDir = path.join(tmpRoot, 'custom-multi');
    const singleDir = path.join(tmpRoot, 'custom-single');
    await mkdir(multiDir, { recursive: true });
    await mkdir(singleDir, { recursive: true });

    // (a) Tolerant project.json (BOM, comment, trailing comma, unescaped newline) + scene
    const sceneProjDir = path.join(multiDir, 'tolerant-scene');
    await mkdir(sceneProjDir, { recursive: true });
    await writeFile(path.join(sceneProjDir, 'scene.pkg'), Buffer.from('PKGTESTDATA'));
    await writeFile(path.join(sceneProjDir, 'preview.png'), VALID_PNG_BYTES);
    await writeFile(
      path.join(sceneProjDir, 'project.json'),
      '\uFEFF{\n' +
        '  // comment in project.json\n' +
        '  "title": "Tolerant Scene",\n' +
        '  "description": "line one\nline two",\n' +
        '  "type": "scene",\n' +
        '  "file": "scene.pkg",\n' +
        '  "contentrating": "Everyone",\n' +
        '  "general": {\n' +
        '    "properties": {\n' +
        '      "schemecolor": { "type": "color", "value": "0.2 0.4 0.6" },\n' +
        '      "speed": { "type": "slider", "text": "Speed", "value": 1.5, "min": 0, "max": 5, "step": 0.1 },\n' +
        '      "glow": { "type": "bool", "text": "Glow", "value": true },\n' +
        '      "mode": { "type": "combo", "text": "Mode", "value": "a", "options": [{"label":"A","value":"a"}] },\n' +
        '    },\n' +
        '  },\n' +
        '}\n',
      'utf8',
    );

    // (b) Web project with userProps
    const webProjDir = path.join(multiDir, 'web-clock');
    await mkdir(webProjDir, { recursive: true });
    await writeFile(
      path.join(webProjDir, 'project.json'),
      JSON.stringify({
        title: 'Web Clock',
        type: 'web',
        file: 'index.html',
        contentrating: 'everyone',
        general: {
          properties: {
            accent: { type: 'color', text: 'Accent', value: '1 0.5 0' },
            bannerText: { type: 'text', text: 'Banner', value: 'HelloWE' },
          },
        },
      }),
      'utf8',
    );
    await writeFile(
      path.join(webProjDir, 'index.html'),
      '<!doctype html><html><head><title>Web</title></head><body><h1>Web</h1></body></html>',
      'utf8',
    );

    // (c) Video project
    const videoProjDir = path.join(multiDir, 'loop-video');
    await mkdir(videoProjDir, { recursive: true });
    await writeFile(path.join(videoProjDir, 'clip.mp4'), VALID_MP4_BYTES);
    await writeFile(
      path.join(videoProjDir, 'project.json'),
      JSON.stringify({ title: 'Loop Video', type: 'video', file: 'clip.mp4', contentrating: 'pg13' }),
      'utf8',
    );

    // (d) Preset slideshow project
    const presetProjDir = path.join(multiDir, 'preset-slides');
    await mkdir(path.join(presetProjDir, 'slides'), { recursive: true });
    await writeFile(path.join(presetProjDir, 'slides', '01.png'), VALID_PNG_BYTES);
    await writeFile(path.join(presetProjDir, 'slides', '02.png'), VALID_PNG_BYTES);
    await writeFile(
      path.join(presetProjDir, 'project.json'),
      JSON.stringify({
        title: 'Preset Slideshow',
        type: 'preset',
        preset: {
          wallpapermode: 1,
          customdirectory: 'slides',
          imageswitchtimes: 2,
        },
      }),
      'utf8',
    );

    // (e) Application project (MUST be skipped)
    const appProjDir = path.join(multiDir, 'ignored-app');
    await mkdir(appProjDir, { recursive: true });
    await writeFile(path.join(appProjDir, 'app.exe'), Buffer.from('MZ'));
    await writeFile(
      path.join(appProjDir, 'project.json'),
      JSON.stringify({ title: 'Ignored App', type: 'application', file: 'app.exe' }),
      'utf8',
    );

    // (f) Single-project custom dir (project.json directly in root)
    await writeFile(path.join(singleDir, 'single.png'), VALID_PNG_BYTES);
    await writeFile(
      path.join(singleDir, 'project.json'),
      JSON.stringify({ title: 'Single Custom Image', type: 'image', file: 'single.png', preview: 'single.png' }),
      'utf8',
    );

    // Verify helper functions directly
    assert.equal(schemeToCss('0.2 0.4 0.6'), 'rgb(51, 102, 153)');
    assert.equal(schemeToCss('#AABBCC'), '#aabbcc');
    const parsedBom = parseProjectJsonTolerant('\uFEFF{"a": 1, "b": "x\ny",}');
    assert.deepEqual(parsedBom, { a: 1, b: 'x\ny' });
    const propDefs = parseUserPropDefs({
      general: {
        properties: {
          speed: { type: 'slider', text: 'Speed', value: 2, min: 1, max: 4 },
          enabled: { type: 'bool', text: 'Enabled', value: false },
          img: { type: 'file', text: 'File', fileType: 'image', value: 'bg.png' },
        },
      },
    }, { speed: 3 }, { filePrefix: 'sub/', listFiles: ['bg.png', 'other.txt'] });
    assert.equal(propDefs.find((p) => p.name === 'speed')?.value, 3);
    assert.equal(propDefs.find((p) => p.name === 'img')?.value, 'sub/bg.png');
    assert.deepEqual(propDefs.find((p) => p.name === 'img')?.files, ['bg.png']);

    // Custom dir security rejections
    assert.equal(validateCustomWeDir('\\\\server\\share\\folder').ok, false);
    assert.equal(validateCustomWeDir('\\\\?\\C:\\Windows').ok, false);
    assert.equal(validateCustomWeDir(path.join(os.homedir(), '.ssh')).ok, false);
    assert.equal(validateCustomWeDir(path.join(os.homedir(), '.gemini')).ok, false);
    assert.equal(validateCustomWeDir('C:\\Windows\\System32').ok, false);

    // Scan synthetic custom dirs + upload
    const synInv = await scanInventory({
      customWeDirs: [multiDir, singleDir, '\\\\evil\\share'],
      baseUrl: 'http://127.0.0.1:9999',
    });
    const synTitles = new Set(synInv.items.map((x) => x.title));
    assert.ok(synTitles.has('Tolerant Scene'));
    assert.ok(synTitles.has('Web Clock'));
    assert.ok(synTitles.has('Loop Video'));
    assert.ok(synTitles.has('Preset Slideshow'));
    assert.ok(synTitles.has('Single Custom Image'));
    assert.ok(!synTitles.has('Ignored App'), 'application wallpaper must be skipped');
    assert.ok(synInv.warnings.length >= 1, 'Expected warning for invalid UNC custom dir');

    const presetItem = synInv.items.find((x) => x.title === 'Preset Slideshow');
    assert.equal(presetItem.type, 'image');
    assert.equal(presetItem.slides.length, 2);
    assert.equal(presetItem.slideIntervalMs, 300_000);
    assert.equal(presetItem.slideUrls.length, 2);

    const sceneItem = synInv.items.find((x) => x.title === 'Tolerant Scene');
    assert.equal(sceneItem.schemeColor, 'rgb(51, 102, 153)');
    assert.ok(sceneItem.userPropDefs.some((d) => d.name === 'speed' && d.ptype === 'slider'));
    assert.ok(sceneItem.userPropDefs.some((d) => d.name === 'glow' && d.ptype === 'bool'));
    assert.ok(sceneItem.userPropDefs.some((d) => d.name === 'mode' && d.ptype === 'combo'));

    // ------------------------------------------------------------------
    // 3. server/upload-store.mjs
    // ------------------------------------------------------------------
    console.log('[verify-core] 3. Checking server/upload-store.mjs...');
    const uploadStore = createUploadStore({ dataDir });

    const pngRec = await uploadStore.saveUploadBase64({
      filename: 'valid.png',
      mimeType: 'image/png',
      base64: VALID_PNG_BYTES.toString('base64'),
    });
    assert.equal(pngRec.type, 'image');
    assert.equal(pngRec.ext, 'png');
    assert.ok(existsSync(pngRec.fileAbs));

    const mp4Rec = await uploadStore.saveUploadBase64({
      filename: 'valid.mp4',
      mimeType: 'video/mp4',
      base64: VALID_MP4_BYTES.toString('base64'),
    });
    assert.equal(mp4Rec.type, 'video');
    assert.equal(mp4Rec.ext, 'mp4');
    assert.ok(existsSync(mp4Rec.fileAbs));

    // Magic-byte forged checks
    assert.equal(detectMagicType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'evil.png'), null);
    for (const forged of [
      { filename: 'forged-svg.png', mimeType: 'image/png', content: '<svg><script>alert(1)</script></svg>' },
      { filename: 'forged-html.png', mimeType: 'image/png', content: '<!DOCTYPE html><html><body>hi</body></html>' },
      { filename: 'forged-txt.png', mimeType: 'image/png', content: 'plain text pretending to be png' },
    ]) {
      await assert.rejects(
        () => uploadStore.saveUploadBase64({
          filename: forged.filename,
          mimeType: forged.mimeType,
          base64: Buffer.from(forged.content, 'utf8').toString('base64'),
        }),
        (err) => err && err.statusCode === 400,
        `Expected 400 magic-byte rejection for ${forged.filename}`,
      );
    }

    // Sensitive & UNC path rejections for importUploadPath
    await assert.rejects(
      () => uploadStore.importUploadPath('\\\\evil-host\\share\\test.png'),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => uploadStore.importUploadPath(path.join(os.homedir(), '.gemini', 'config', 'config.json')),
      (err) => err && err.statusCode === 400,
    );
    await assert.rejects(
      () => uploadStore.importUploadPath(path.join(os.homedir(), '.ssh', 'id_rsa')),
      (err) => err && err.statusCode === 400,
    );

    assert.equal(uploadStore.listUploads().length, 2);
    const delRes = await uploadStore.deleteUpload(pngRec.id);
    assert.equal(delRes.deleted, true);
    assert.equal(existsSync(pngRec.fileAbs), false);
    assert.equal(uploadStore.listUploads().length, 1);

    // ------------------------------------------------------------------
    // 4. server/system-fonts.mjs
    // ------------------------------------------------------------------
    console.log('[verify-core] 4. Checking server/system-fonts.mjs...');
    const fontsSvc = createSystemFonts({ dataDir });
    const fontsRes = await fontsSvc.getSystemFonts({ refresh: true });
    assert.equal(fontsRes.ok, true);
    assert.ok(Array.isArray(fontsRes.fonts) && fontsRes.fonts.length > 0, 'Expected installed OS fonts');
    for (const f of fontsRes.fonts) {
      assert.equal(typeof f, 'string');
      assert.ok(f.length > 0);
      assert.ok(!f.includes('\uFFFD'), `Font name contains replacement char U+FFFD: ${f}`);
    }
    assert.ok(existsSync(path.join(dataDir, 'system-fonts.json')));

    // ------------------------------------------------------------------
    // 5. server/media-server.mjs
    // ------------------------------------------------------------------
    console.log('[verify-core] 5. Checking server/media-server.mjs...');
    // Set customWeDirs and seed userProps for Web Clock
    await updateConfig({ customWeDirs: [multiDir, singleDir] }, dataDir);
    const preScan = await scanInventory({ customWeDirs: [multiDir, singleDir], baseUrl: 'http://127.0.0.1:1' });
    const webClockPre = preScan.items.find((x) => x.title === 'Web Clock');
    assert.ok(webClockPre);
    await updateConfig({ userProps: { [webClockPre.id]: { bannerText: 'SeededBanner' } } }, dataDir);

    // Secret file outside wallpaper dir to verify traversal fence
    const secretFile = path.join(tmpRoot, 'secret.txt');
    await writeFile(secretFile, 'TOP_SECRET', 'utf8');

    const mediaServer = createMediaServer({ dataDir, appRoot: REPO_ROOT });
    const { port, baseUrl } = await mediaServer.start();
    try {
      assert.ok(port > 0);

      // GET /api/health
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.port, port);

      // PUT /api/settings & GET /api/settings roundtrip
      const putRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallpaperOpacity: 77, wallpaperBlur: 6, fontsEnabled: true }),
      });
      assert.equal(putRes.status, 200);
      const putJson = await putRes.json();
      assert.equal(putJson.settings.wallpaperOpacity, 77);
      assert.equal(putJson.settings.wallpaperBlur, 6);
      assert.equal(putJson.settings.fontsEnabled, true);

      const getSettingsRes = await fetch(`${baseUrl}/api/settings`);
      assert.equal(getSettingsRes.status, 200);
      const getSettingsJson = await getSettingsRes.json();
      assert.equal(getSettingsJson.settings.wallpaperOpacity, 77);
      assert.equal(getSettingsJson.settings.fontsEnabled, true);

      // GET /api/inventory
      const invRes = await fetch(`${baseUrl}/api/inventory?refresh=1`);
      assert.equal(invRes.status, 200);
      const invJson = await invRes.json();
      assert.equal(invJson.ok, true);
      assert.ok(invJson.items.length >= 5);

      const srvVideoItem = invJson.items.find((x) => x.title === 'Loop Video');
      const srvWebItem = invJson.items.find((x) => x.title === 'Web Clock');
      const srvPresetItem = invJson.items.find((x) => x.title === 'Preset Slideshow');
      const srvSingleItem = invJson.items.find((x) => x.title === 'Single Custom Image');
      assert.ok(srvVideoItem && srvWebItem && srvPresetItem && srvSingleItem);

      // GET /preview/:id -> strong cache + ETag + 304 Not Modified + RAM cache hit
      const prevRes1 = await fetch(`${baseUrl}/preview/${encodeURIComponent(srvSingleItem.id)}`);
      assert.equal(prevRes1.status, 200);
      const prevCc = prevRes1.headers.get('cache-control') || '';
      const prevEtag = prevRes1.headers.get('etag') || '';
      assert.ok(prevCc.includes('max-age=86400'), `Expected strong Cache-Control on /preview/, got: ${prevCc}`);
      assert.ok(prevEtag.length > 0, 'Expected ETag on /preview/');
      const prevBuf1 = Buffer.from(await prevRes1.arrayBuffer());
      assert.deepEqual(prevBuf1, VALID_PNG_BYTES);

      const prevRes304 = await fetch(`${baseUrl}/preview/${encodeURIComponent(srvSingleItem.id)}`, {
        headers: { 'If-None-Match': prevEtag },
      });
      assert.equal(prevRes304.status, 304, `Expected 304 Not Modified on /preview/, got ${prevRes304.status}`);

      const prevRes2 = await fetch(`${baseUrl}/preview/${encodeURIComponent(srvSingleItem.id)}`);
      assert.equal(prevRes2.status, 200);
      assert.deepEqual(Buffer.from(await prevRes2.arrayBuffer()), VALID_PNG_BYTES);

      // GET /media/:id with Range: bytes=0-15 -> 206 Partial Content
      const rangeRes = await fetch(`${baseUrl}/media/${encodeURIComponent(srvVideoItem.id)}`, {
        headers: { Range: 'bytes=0-15' },
      });
      assert.equal(rangeRes.status, 206);
      const contentRange = rangeRes.headers.get('content-range') || '';
      assert.ok(contentRange.startsWith(`bytes 0-15/${VALID_MP4_BYTES.length}`), `Unexpected Content-Range: ${contentRange}`);
      const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
      assert.equal(rangeBuf.length, 16);
      assert.deepEqual(rangeBuf, VALID_MP4_BYTES.subarray(0, 16));

      // Slide image + slide traversal fence
      const slideOk = await fetch(`${baseUrl}/media/${encodeURIComponent(srvPresetItem.id)}?slide=slides/01.png`);
      assert.equal(slideOk.status, 200);
      const slideBad = await fetch(`${baseUrl}/media/${encodeURIComponent(srvPresetItem.id)}?slide=../../secret.txt`);
      assert.equal(slideBad.status, 403);

      // GET /scene-live/engine/webwallgl.global.min.js -> 200
      const engineRes = await fetch(`${baseUrl}/scene-live/engine/webwallgl.global.min.js`);
      assert.equal(engineRes.status, 200);
      const engineText = await engineRes.text();
      assert.ok(engineText.length > 10000);

      // GET /scene-files/:id/../../secret -> 403 directory fence (raw HTTP path + encoded)
      const travRaw = await rawHttpGet(port, `/scene-files/${encodeURIComponent(srvWebItem.id)}/../../secret.txt`);
      assert.equal(travRaw.status, 403, `Expected 403 for raw traversal, got ${travRaw.status}`);
      const travEnc = await rawHttpGet(port, `/scene-files/${encodeURIComponent(srvWebItem.id)}/%2e%2e/%2e%2e/secret.txt`);
      assert.equal(travEnc.status, 403, `Expected 403 for encoded traversal, got ${travEnc.status}`);
      const travLive = await rawHttpGet(port, '/scene-live/../../secret.txt');
      assert.equal(travLive.status, 403, `Expected 403 for /scene-live traversal, got ${travLive.status}`);

      // Also test symlink escape fence inside scene-files if OS allows creating symlink
      const symPath = path.join(webProjDir, 'sym-secret.txt');
      let symlinkCreated = false;
      try {
        await symlink(secretFile, symPath);
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow symlinks
      }
      if (symlinkCreated) {
        const symRes = await fetch(`${baseUrl}/scene-files/${encodeURIComponent(srvWebItem.id)}/sym-secret.txt`);
        assert.equal(symRes.status, 403, 'Expected 403 for symlink escape');
      }

      // Web wallpaper entry HTML injects WE API shim + seeded props
      const webHtmlRes = await fetch(`${baseUrl}/scene-files/${encodeURIComponent(srvWebItem.id)}/index.html`);
      assert.equal(webHtmlRes.status, 200);
      const webHtml = await webHtmlRes.text();
      assert.ok(webHtml.includes('wallpaperRegisterAudioListener'), 'Expected WE API shim in web wallpaper HTML');
      assert.ok(webHtml.includes('__weSeedProps'), 'Expected __weSeedProps in web wallpaper HTML');
      assert.ok(webHtml.includes('SeededBanner'), 'Expected seeded property override in web wallpaper HTML');
    } finally {
      await mediaServer.stop();
    }

    console.log('[verify-core] ALL CHECKS PASSED');
  } finally {
    if (prevDataDir === undefined) delete process.env.AGY_WE_DATA_DIR;
    else process.env.AGY_WE_DATA_DIR = prevDataDir;
    if (prevSteamRoot === undefined) delete process.env.AGY_WE_STEAM_ROOT;
    else process.env.AGY_WE_STEAM_ROOT = prevSteamRoot;
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

await runTests();
