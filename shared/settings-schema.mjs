/**
 * shared/settings-schema.mjs
 * Pure browser-safe ESM schema, defaults, presets, sanitization, and font stack resolution.
 * Shared across server, client UI, and glass subpackage. NO Node built-ins or imports.
 */

export const TYPE_VALUES = Object.freeze(['scene', 'web', 'video', 'image']);
export const RATING_VALUES = Object.freeze(['everyone', 'pg13', 'mature', 'unrated']);
export const SOURCE_VALUES = Object.freeze(['all', 'workshop', 'builtin', 'custom', 'upload']);
export const FIT_VALUES = Object.freeze(['cover', 'contain', 'center', 'fill']);
export const FILTER_VALUES = Object.freeze([
  'none', 'blur', 'grayscale', 'sepia', 'vivid', 'warm', 'cool',
  'invert', 'brighten', 'darken', 'contrast',
]);
export const DIM_MODE_VALUES = Object.freeze(['optical', 'overlay']);

export const SCENE_FPS_VALUES = Object.freeze([15, 30, 60]);
export const VIDEO_FPS_CAP_VALUES = Object.freeze([0, 30, 60]);
export const BATTERY_SAVER_MODE_VALUES = Object.freeze(['throttle', 'pause']);
export const VISIBILITY_VALUES = Object.freeze(['visible', 'hidden', 'all']);
export const ROTATION_ORDER_VALUES = Object.freeze(['shuffle', 'sequential']);
export const ROTATION_SCOPE_VALUES = Object.freeze(['visible', 'filtered', 'favorites']);
export const GLASS_SURFACE_KEYS = Object.freeze([
  'settingsWindow', 'conversation', 'leftSidebar', 'rightSidebar',
]);
export const GLASS_MODE_VALUES = Object.freeze(['inherit', 'custom']);
export const GLASS_WINDOW_MODE_VALUES = Object.freeze(['fullbleed', 'framed']);
export const FRAMED_SURROUND_MODE_VALUES = Object.freeze(['sync', 'custom']);
export const BUBBLE_GLASS_MODE_VALUES = Object.freeze(['sync', 'custom']);
export const PLUGIN_CARD_GLASS_MODE_VALUES = Object.freeze(['sync', 'custom']);
export const PLUGIN_CARD_SCROLL_MODE_VALUES = Object.freeze(['top-fade']);
export const SIDEBAR_CORNER_KEYS = Object.freeze(['tl', 'tr', 'br', 'bl']);
export const SYSTEM_WINDOW_CORNER_RADIUS = 8;

export const GLASS_PRESETS = Object.freeze({
  default: Object.freeze({
    id: 'default',
    label: '默认琉璃',
    glassColorLight: '#ffffff',
    glassColorDark: '#111827',
    glassTransparency: 58,
    glassBlur: 18,
    glassBorderAlpha: 40,
    glassFidelity: 75,
  }),
  frosted: Object.freeze({
    id: 'frosted',
    label: '重度磨砂',
    glassColorLight: '#f8fafc',
    glassColorDark: '#0f172a',
    glassTransparency: 32,
    glassBlur: 32,
    glassBorderAlpha: 40,
    glassFidelity: 92,
  }),
  crystal: Object.freeze({
    id: 'crystal',
    label: '晶莹通透',
    glassColorLight: '#ffffff',
    glassColorDark: '#1e293b',
    glassTransparency: 78,
    glassBlur: 14,
    glassBorderAlpha: 48,
    glassFidelity: 65,
  }),
  obsidian: Object.freeze({
    id: 'obsidian',
    label: '黑曜幽影',
    glassColorLight: '#1e293b',
    glassColorDark: '#05070c',
    glassTransparency: 40,
    glassBlur: 24,
    glassBorderAlpha: 24,
    glassFidelity: 90,
  }),
  sunset: Object.freeze({
    id: 'sunset',
    label: '暮光琥珀',
    glassColorLight: '#fff7ed',
    glassColorDark: '#27171c',
    glassTransparency: 48,
    glassBlur: 20,
    glassBorderAlpha: 36,
    glassFidelity: 82,
  }),
});

export const BUILTIN_FONTS = Object.freeze([
  'inherit',
  'Inter',
  'Segoe UI',
  'Microsoft YaHei',
  'PingFang SC',
  'KaiTi',
  'SimSun',
  'JetBrains Mono',
  'Cascadia Code',
  'Fira Code',
  'monospace',
]);

const BUILTIN_FONT_STACKS = Object.freeze({
  inherit: 'inherit',
  Inter: '"Inter", "Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
  'Segoe UI': '"Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
  'Microsoft YaHei': '"Microsoft YaHei", "PingFang SC", "Segoe UI", system-ui, sans-serif',
  'PingFang SC': '"PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", system-ui, sans-serif',
  KaiTi: '"KaiTi", "STKaiti", "Kaiti SC", serif',
  SimSun: '"SimSun", "Songti SC", "NSimSun", serif',
  'JetBrains Mono': '"JetBrains Mono", "Cascadia Code", "Fira Code", ui-monospace, Consolas, monospace',
  'Cascadia Code': '"Cascadia Code", "JetBrains Mono", "Fira Code", ui-monospace, Consolas, monospace',
  'Fira Code': '"Fira Code", "JetBrains Mono", "Cascadia Code", ui-monospace, Consolas, monospace',
  monospace: 'ui-monospace, Consolas, "Courier New", monospace',
});

const SYSTEM_FONT_KEY_PREFIX = 'sys:';
const SYSTEM_FONT_NAME_MAX = 64;
const SYSTEM_FONT_NAME_RE = new RegExp('^[^;{}<>"\'\\\\\\u0000-\\u001f\\u007f]{1,' + SYSTEM_FONT_NAME_MAX + '}$');
const SYSTEM_FONT_FALLBACK_TAIL = 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif';
const HEX_RE = /^#[0-9a-f]{6}$/i;

export function isSystemFontKey(v) {
  return (
    typeof v === 'string' &&
    v.startsWith(SYSTEM_FONT_KEY_PREFIX) &&
    SYSTEM_FONT_NAME_RE.test(v.slice(SYSTEM_FONT_KEY_PREFIX.length))
  );
}

export function systemFontKeyOf(name) {
  const s = typeof name === 'string' ? name.trim() : '';
  if (!s) return '';
  if (s.startsWith(SYSTEM_FONT_KEY_PREFIX)) {
    return isSystemFontKey(s) ? s : '';
  }
  return SYSTEM_FONT_NAME_RE.test(s) ? SYSTEM_FONT_KEY_PREFIX + s : '';
}

export function systemFontNameOf(key) {
  return isSystemFontKey(key) ? key.slice(SYSTEM_FONT_KEY_PREFIX.length) : '';
}

export function resolveFontStack(key) {
  const k = typeof key === 'string' ? key.trim() : '';
  if (!k || k === 'inherit') return 'inherit';
  if (Object.prototype.hasOwnProperty.call(BUILTIN_FONT_STACKS, k)) {
    return BUILTIN_FONT_STACKS[k];
  }
  if (isSystemFontKey(k)) {
    const name = systemFontNameOf(k);
    return `"${name}", ${SYSTEM_FONT_FALLBACK_TAIL}`;
  }
  return 'inherit';
}

export const DEFAULTS = Object.freeze({
  // Wallpaper
  enabled: true,
  activeId: '',
  paused: false,
  wallpaperOpacity: 88,
  wallpaperBlur: 0,
  wallpaperDim: 0,
  wallpaperDimMode: 'optical',
  wallpaperFit: 'cover',
  wallpaperFilter: 'none',
  sceneLive: true,
  sceneFps: 30,
  videoFpsCap: 0,
  muted: true,
  volume: 30,
  pauseOnBlur: true,
  pauseOnHidden: true,
  batterySaverEnabled: true,
  batterySaverMode: 'throttle',
  idlePauseMin: 0,
  userProps: Object.freeze({}),

  // Library & Rotation
  customWeDirs: Object.freeze([]),
  hiddenIds: Object.freeze([]),
  favoriteIds: Object.freeze([]),
  filterTypes: Object.freeze(['scene', 'web', 'video', 'image']),
  filterSource: 'all',
  filterRatings: Object.freeze(['everyone', 'pg13', 'mature', 'unrated']),
  filterVisibility: 'visible',
  rotationEnabled: false,
  rotationIntervalMin: 15,
  rotationOrder: 'shuffle',
  rotationScope: 'visible',
  showQuickButton: true,
  shortcutsEnabled: true,
  perWallpaperEnabled: false,
  perWallpaperOverrides: Object.freeze({}),
  savedProfiles: Object.freeze([]),

  // Liquid Glass
  glassWindowMode: 'fullbleed',
  glassAutoTint: false,
  framedSurroundMode: 'sync',
  framedSurroundBlur: 20,
  framedSurroundTransparency: 42,
  framedSurroundColor: '',
  framedWindowRadius: 12,
  framedWindowGap: 8,
  framedTextShadow: true,
  framedTextShadowStrength: 55,
  glassPreset: 'default',
  glassColorLight: '#ffffff',
  glassColorDark: '#111827',
  glassTransparency: 45,
  glassBlur: 18,
  glassBorderAlpha: 32,
  glassFidelity: 85,
  leftSidebarGlass: true,
  rightSidebarGlass: true,
  glassMode: Object.freeze({
    settingsWindow: 'inherit',
    conversation: 'inherit',
    leftSidebar: 'inherit',
    rightSidebar: 'inherit',
  }),
  settingsWindowBlur: 22,
  settingsWindowTransparency: 35,
  settingsWindowColor: '',
  conversationBlur: 16,
  conversationTransparency: 45,
  conversationColor: '',
  conversationFidelity: 85,
  chatBubbleGlassMode: 'sync',
  chatBubbleBlur: 16,
  chatBubbleTransparency: 45,
  chatBubbleColor: '',
  pluginCardGlassMode: 'sync',
  pluginCardScrollMode: 'top-fade',
  pluginCardBlur: 16,
  pluginCardTransparency: 45,
  pluginCardColor: '',
  leftSidebarBlur: 20,
  leftSidebarTransparency: 42,
  leftSidebarColor: '',
  leftSidebarRadius: SYSTEM_WINDOW_CORNER_RADIUS,
  leftSidebarCorners: Object.freeze({ tl: 0, tr: SYSTEM_WINDOW_CORNER_RADIUS, br: SYSTEM_WINDOW_CORNER_RADIUS, bl: 0 }),
  rightSidebarBlur: 20,
  rightSidebarTransparency: 42,
  rightSidebarColor: '',
  rightSidebarRadius: SYSTEM_WINDOW_CORNER_RADIUS,
  rightSidebarCorners: Object.freeze({ tl: SYSTEM_WINDOW_CORNER_RADIUS, tr: 0, br: 0, bl: SYSTEM_WINDOW_CORNER_RADIUS }),

  // Fonts
  fontsEnabled: false,
  uiFontFamily: 'inherit',
  codeFontFamily: 'inherit',
  uiFontSize: 0,
  codeFontSize: 0,
  uiFontWeight: 0,
  uiLineHeight: 0,
  uiLetterSpacing: 0,
});

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function clampNumber(v, min, max, fallback, { round = false, precision = null } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  let n = Math.min(max, Math.max(min, v));
  if (round) n = Math.round(n);
  else if (typeof precision === 'number') {
    const f = 10 ** precision;
    n = Math.round(n * f) / f;
  }
  return n;
}

function clampZeroOrRange(v, min, max, fallback, opts = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  if (v <= 0) return 0;
  return clampNumber(v, min, max, fallback, opts);
}

function pickEnum(v, allowed, fallback) {
  return allowed.includes(v) ? v : fallback;
}

function pickBool(v, fallback) {
  return typeof v === 'boolean' ? v : fallback;
}

function pickHex(v, fallback) {
  if (typeof v !== 'string') return fallback;
  const s = v.trim();
  return HEX_RE.test(s) ? s.toLowerCase() : fallback;
}

function pickOptionalHex(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s) return '';
  return HEX_RE.test(s) ? s.toLowerCase() : '';
}

function uniqueStringArray(v, maxItems = 2000) {
  if (!Array.isArray(v)) return [];
  const seen = new Set();
  const out = [];
  for (const item of v) {
    if (typeof item !== 'string') continue;
    const s = item.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function pickOrderedSubset(v, allowed, fallback) {
  if (!Array.isArray(v)) return fallback.slice();
  const set = new Set(v);
  const picked = allowed.filter((item) => set.has(item));
  return picked.length ? picked : fallback.slice();
}

function sanitizeFontFamily(v, fallback) {
  if (typeof v !== 'string') return fallback;
  const s = v.trim();
  if (!s) return fallback;
  if (BUILTIN_FONTS.includes(s)) return s;
  if (isSystemFontKey(s)) return s;
  return fallback;
}

function sanitizeUserProps(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [wpId, props] of Object.entries(raw)) {
    if (typeof wpId !== 'string' || !wpId || !isPlainObject(props)) continue;
    const clean = {};
    for (const [k, val] of Object.entries(props)) {
      if (typeof k !== 'string' || !k) continue;
      if (typeof val === 'string') clean[k] = val.slice(0, 2000);
      else if (typeof val === 'number' && Number.isFinite(val)) clean[k] = val;
      else if (typeof val === 'boolean') clean[k] = val;
    }
    out[wpId] = clean;
  }
  return out;
}

function sanitizeGlassMode(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const out = {};
  for (const key of GLASS_SURFACE_KEYS) {
    out[key] = GLASS_MODE_VALUES.includes(src[key]) ? src[key] : 'inherit';
  }
  return out;
}

function sanitizePerWallpaperOverrides(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  let count = 0;
  for (const [wpId, entry] of Object.entries(raw)) {
    if (count >= 500) break;
    if (typeof wpId !== 'string' || !wpId.trim() || !isPlainObject(entry)) continue;
    const clean = {};
    if (typeof entry.wallpaperOpacity === 'number' && Number.isFinite(entry.wallpaperOpacity)) {
      clean.wallpaperOpacity = clampNumber(entry.wallpaperOpacity, 0, 100, DEFAULTS.wallpaperOpacity, { round: true });
    }
    if (typeof entry.wallpaperBlur === 'number' && Number.isFinite(entry.wallpaperBlur)) {
      clean.wallpaperBlur = clampNumber(entry.wallpaperBlur, 0, 30, DEFAULTS.wallpaperBlur, { round: true });
    }
    if (typeof entry.wallpaperDim === 'number' && Number.isFinite(entry.wallpaperDim)) {
      clean.wallpaperDim = clampNumber(entry.wallpaperDim, -85, 85, DEFAULTS.wallpaperDim, { round: true });
    }
    if (DIM_MODE_VALUES.includes(entry.wallpaperDimMode)) {
      clean.wallpaperDimMode = entry.wallpaperDimMode;
    }
    if (FILTER_VALUES.includes(entry.wallpaperFilter)) {
      clean.wallpaperFilter = entry.wallpaperFilter;
    }
    if (typeof entry.framedTextShadowStrength === 'number' && Number.isFinite(entry.framedTextShadowStrength)) {
      clean.framedTextShadowStrength = clampNumber(entry.framedTextShadowStrength, 0, 100, DEFAULTS.framedTextShadowStrength, { round: true });
    }
    if (Object.keys(clean).length > 0) {
      out[wpId.trim().slice(0, 256)] = clean;
      count += 1;
    }
  }
  return out;
}

const PROFILE_SNAPSHOT_SKIP_KEYS = new Set([
  'savedProfiles',
  'perWallpaperOverrides',
  'customWeDirs',
  'hiddenIds',
  'favoriteIds',
  'userProps',
]);

function sanitizeSavedProfiles(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= 24) break;
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' && item.id.trim()
      ? item.id.trim().slice(0, 64)
      : ('prof_' + out.length);
    if (seen.has(id)) continue;
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 48) : '';
    if (!name) continue;
    const rawSnap = isPlainObject(item.snapshot) ? item.snapshot : {};
    const snapshot = {};
    for (const [k, v] of Object.entries(rawSnap)) {
      if (PROFILE_SNAPSHOT_SKIP_KEYS.has(k) || !Object.prototype.hasOwnProperty.call(DEFAULTS, k)) continue;
      if (isPlainObject(v)) snapshot[k] = Object.assign({}, v);
      else if (Array.isArray(v)) snapshot[k] = v.slice(0, 32);
      else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') snapshot[k] = v;
    }
    seen.add(id);
    out.push({
      id,
      name,
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? Math.round(item.updatedAt) : 0,
      snapshot,
    });
  }
  return out;
}

function sanitizeSidebarCorners(raw, fallback) {
  const src = isPlainObject(raw) ? raw : {};
  const fb = fallback || { tl: 0, tr: 0, br: 0, bl: 0 };
  const out = {};
  for (const key of SIDEBAR_CORNER_KEYS) {
    out[key] = clampNumber(src[key], 0, 28, fb[key], { round: true });
  }
  return out;
}

export function sanitizeSettings(raw) {
  const s = isPlainObject(raw) ? raw : {};
  const glassPresetValid = Object.prototype.hasOwnProperty.call(GLASS_PRESETS, s.glassPreset) || s.glassPreset === 'custom';

  return {
    // Wallpaper
    enabled: pickBool(s.enabled, DEFAULTS.enabled),
    activeId: typeof s.activeId === 'string' ? s.activeId.trim().slice(0, 256) : DEFAULTS.activeId,
    paused: pickBool(s.paused, DEFAULTS.paused),
    wallpaperOpacity: clampNumber(s.wallpaperOpacity, 0, 100, DEFAULTS.wallpaperOpacity, { round: true }),
    wallpaperBlur: clampNumber(s.wallpaperBlur, 0, 30, DEFAULTS.wallpaperBlur, { round: true }),
    wallpaperDim: clampNumber(s.wallpaperDim, -85, 85, DEFAULTS.wallpaperDim, { round: true }),
    wallpaperDimMode: pickEnum(s.wallpaperDimMode, DIM_MODE_VALUES, DEFAULTS.wallpaperDimMode),
    wallpaperFit: pickEnum(s.wallpaperFit, FIT_VALUES, DEFAULTS.wallpaperFit),
    wallpaperFilter: pickEnum(s.wallpaperFilter, FILTER_VALUES, DEFAULTS.wallpaperFilter),
    sceneLive: pickBool(s.sceneLive, DEFAULTS.sceneLive),
    sceneFps: pickEnum(s.sceneFps, SCENE_FPS_VALUES, DEFAULTS.sceneFps),
    videoFpsCap: pickEnum(s.videoFpsCap, VIDEO_FPS_CAP_VALUES, DEFAULTS.videoFpsCap),
    muted: pickBool(s.muted, DEFAULTS.muted),
    volume: clampNumber(s.volume, 0, 100, DEFAULTS.volume, { round: true }),
    pauseOnBlur: pickBool(s.pauseOnBlur, DEFAULTS.pauseOnBlur),
    pauseOnHidden: pickBool(s.pauseOnHidden, DEFAULTS.pauseOnHidden),
    batterySaverEnabled: pickBool(s.batterySaverEnabled, DEFAULTS.batterySaverEnabled),
    batterySaverMode: pickEnum(s.batterySaverMode, BATTERY_SAVER_MODE_VALUES, DEFAULTS.batterySaverMode),
    idlePauseMin: clampNumber(s.idlePauseMin, 0, 60, DEFAULTS.idlePauseMin, { round: true }),
    userProps: sanitizeUserProps(s.userProps),

    // Library & Rotation
    customWeDirs: uniqueStringArray(s.customWeDirs, 64),
    hiddenIds: uniqueStringArray(s.hiddenIds, 5000),
    favoriteIds: uniqueStringArray(s.favoriteIds, 5000),
    filterTypes: pickOrderedSubset(s.filterTypes, TYPE_VALUES, DEFAULTS.filterTypes),
    filterSource: pickEnum(s.filterSource, SOURCE_VALUES, DEFAULTS.filterSource),
    filterRatings: pickOrderedSubset(s.filterRatings, RATING_VALUES, DEFAULTS.filterRatings),
    filterVisibility: pickEnum(s.filterVisibility, VISIBILITY_VALUES, DEFAULTS.filterVisibility),
    rotationEnabled: pickBool(s.rotationEnabled, DEFAULTS.rotationEnabled),
    rotationIntervalMin: clampNumber(s.rotationIntervalMin, 1, 1440, DEFAULTS.rotationIntervalMin, { round: true }),
    rotationOrder: pickEnum(s.rotationOrder, ROTATION_ORDER_VALUES, DEFAULTS.rotationOrder),
    rotationScope: pickEnum(s.rotationScope, ROTATION_SCOPE_VALUES, DEFAULTS.rotationScope),
    showQuickButton: pickBool(s.showQuickButton, DEFAULTS.showQuickButton),
    shortcutsEnabled: pickBool(s.shortcutsEnabled, DEFAULTS.shortcutsEnabled),
    perWallpaperEnabled: pickBool(s.perWallpaperEnabled, DEFAULTS.perWallpaperEnabled),
    perWallpaperOverrides: sanitizePerWallpaperOverrides(s.perWallpaperOverrides),
    savedProfiles: sanitizeSavedProfiles(s.savedProfiles),

    // Liquid Glass
    glassWindowMode: pickEnum(s.glassWindowMode, GLASS_WINDOW_MODE_VALUES, DEFAULTS.glassWindowMode),
    glassAutoTint: pickBool(s.glassAutoTint, DEFAULTS.glassAutoTint),
    framedSurroundMode: pickEnum(s.framedSurroundMode, FRAMED_SURROUND_MODE_VALUES, DEFAULTS.framedSurroundMode),
    framedSurroundBlur: clampNumber(s.framedSurroundBlur, 0, 40, DEFAULTS.framedSurroundBlur, { round: true }),
    framedSurroundTransparency: clampNumber(s.framedSurroundTransparency, 0, 100, DEFAULTS.framedSurroundTransparency, { round: true }),
    framedSurroundColor: pickOptionalHex(s.framedSurroundColor),
    framedWindowRadius: clampNumber(s.framedWindowRadius, 0, 24, DEFAULTS.framedWindowRadius, { round: true }),
    framedWindowGap: clampNumber(s.framedWindowGap, 0, 20, DEFAULTS.framedWindowGap, { round: true }),
    framedTextShadow: pickBool(s.framedTextShadow, DEFAULTS.framedTextShadow),
    framedTextShadowStrength: clampNumber(s.framedTextShadowStrength, 0, 100, DEFAULTS.framedTextShadowStrength, { round: true }),
    glassPreset: glassPresetValid ? s.glassPreset : DEFAULTS.glassPreset,
    glassColorLight: pickHex(s.glassColorLight, DEFAULTS.glassColorLight),
    glassColorDark: pickHex(s.glassColorDark, DEFAULTS.glassColorDark),
    glassTransparency: clampNumber(s.glassTransparency, 0, 100, DEFAULTS.glassTransparency, { round: true }),
    glassBlur: clampNumber(s.glassBlur, 0, 40, DEFAULTS.glassBlur, { round: true }),
    glassBorderAlpha: clampNumber(s.glassBorderAlpha, 0, 100, DEFAULTS.glassBorderAlpha, { round: true }),
    glassFidelity: clampNumber(s.glassFidelity, 0, 100, DEFAULTS.glassFidelity, { round: true }),
    leftSidebarGlass: pickBool(s.leftSidebarGlass, DEFAULTS.leftSidebarGlass),
    rightSidebarGlass: pickBool(s.rightSidebarGlass, DEFAULTS.rightSidebarGlass),
    glassMode: sanitizeGlassMode(s.glassMode),
    settingsWindowBlur: clampNumber(s.settingsWindowBlur, 0, 40, DEFAULTS.settingsWindowBlur, { round: true }),
    settingsWindowTransparency: clampNumber(s.settingsWindowTransparency, 0, 100, DEFAULTS.settingsWindowTransparency, { round: true }),
    settingsWindowColor: pickOptionalHex(s.settingsWindowColor),
    conversationBlur: clampNumber(s.conversationBlur, 0, 40, DEFAULTS.conversationBlur, { round: true }),
    conversationTransparency: clampNumber(s.conversationTransparency, 0, 100, DEFAULTS.conversationTransparency, { round: true }),
    conversationColor: pickOptionalHex(s.conversationColor),
    conversationFidelity: clampNumber(s.conversationFidelity, 0, 100, DEFAULTS.conversationFidelity, { round: true }),
    chatBubbleGlassMode: pickEnum(s.chatBubbleGlassMode, BUBBLE_GLASS_MODE_VALUES, DEFAULTS.chatBubbleGlassMode),
    chatBubbleBlur: clampNumber(s.chatBubbleBlur, 0, 40, DEFAULTS.chatBubbleBlur, { round: true }),
    chatBubbleTransparency: clampNumber(s.chatBubbleTransparency, 0, 100, DEFAULTS.chatBubbleTransparency, { round: true }),
    chatBubbleColor: pickOptionalHex(s.chatBubbleColor),
    pluginCardGlassMode: pickEnum(s.pluginCardGlassMode, PLUGIN_CARD_GLASS_MODE_VALUES, DEFAULTS.pluginCardGlassMode),
    pluginCardScrollMode: pickEnum(s.pluginCardScrollMode, PLUGIN_CARD_SCROLL_MODE_VALUES, DEFAULTS.pluginCardScrollMode),
    pluginCardBlur: clampNumber(s.pluginCardBlur, 0, 40, DEFAULTS.pluginCardBlur, { round: true }),
    pluginCardTransparency: clampNumber(s.pluginCardTransparency, 0, 100, DEFAULTS.pluginCardTransparency, { round: true }),
    pluginCardColor: pickOptionalHex(s.pluginCardColor),
    leftSidebarBlur: clampNumber(s.leftSidebarBlur, 0, 40, DEFAULTS.leftSidebarBlur, { round: true }),
    leftSidebarTransparency: clampNumber(s.leftSidebarTransparency, 0, 100, DEFAULTS.leftSidebarTransparency, { round: true }),
    leftSidebarColor: pickOptionalHex(s.leftSidebarColor),
    leftSidebarRadius: clampNumber(s.leftSidebarRadius, 0, 28, DEFAULTS.leftSidebarRadius, { round: true }),
    leftSidebarCorners: sanitizeSidebarCorners(s.leftSidebarCorners, DEFAULTS.leftSidebarCorners),
    rightSidebarBlur: clampNumber(s.rightSidebarBlur, 0, 40, DEFAULTS.rightSidebarBlur, { round: true }),
    rightSidebarTransparency: clampNumber(s.rightSidebarTransparency, 0, 100, DEFAULTS.rightSidebarTransparency, { round: true }),
    rightSidebarColor: pickOptionalHex(s.rightSidebarColor),
    rightSidebarRadius: clampNumber(s.rightSidebarRadius, 0, 28, DEFAULTS.rightSidebarRadius, { round: true }),
    rightSidebarCorners: sanitizeSidebarCorners(s.rightSidebarCorners, DEFAULTS.rightSidebarCorners),

    // Fonts
    fontsEnabled: pickBool(s.fontsEnabled, DEFAULTS.fontsEnabled),
    uiFontFamily: sanitizeFontFamily(s.uiFontFamily, DEFAULTS.uiFontFamily),
    codeFontFamily: sanitizeFontFamily(s.codeFontFamily, DEFAULTS.codeFontFamily),
    uiFontSize: clampZeroOrRange(s.uiFontSize, 11, 22, DEFAULTS.uiFontSize, { round: true }),
    codeFontSize: clampZeroOrRange(s.codeFontSize, 10, 20, DEFAULTS.codeFontSize, { round: true }),
    uiFontWeight: clampZeroOrRange(s.uiFontWeight, 300, 700, DEFAULTS.uiFontWeight, { round: true }),
    uiLineHeight: clampZeroOrRange(s.uiLineHeight, 1.2, 2.0, DEFAULTS.uiLineHeight, { precision: 2 }),
    uiLetterSpacing: clampNumber(s.uiLetterSpacing, -0.5, 2.0, DEFAULTS.uiLetterSpacing, { precision: 2 }),
  };
}

export function sanitizeSettingsPatch(patch, base) {
  const cleanBase = sanitizeSettings(base);
  if (!isPlainObject(patch)) return cleanBase;
  const merged = Object.assign({}, cleanBase);
  for (const key of Object.keys(DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (key === 'glassMode' && isPlainObject(patch.glassMode)) {
      merged.glassMode = Object.assign({}, cleanBase.glassMode, patch.glassMode);
    } else if ((key === 'leftSidebarCorners' || key === 'rightSidebarCorners') && isPlainObject(patch[key])) {
      merged[key] = Object.assign({}, cleanBase[key], patch[key]);
    } else if (key === 'perWallpaperOverrides' && isPlainObject(patch.perWallpaperOverrides)) {
      const nextMap = Object.assign({}, cleanBase.perWallpaperOverrides);
      const entries = Object.entries(patch.perWallpaperOverrides);
      if (entries.length === 0) {
        merged.perWallpaperOverrides = {};
      } else {
        for (const [wpId, ov] of entries) {
          if (ov === null) delete nextMap[wpId];
          else if (isPlainObject(ov)) nextMap[wpId] = Object.assign({}, nextMap[wpId] || {}, ov);
        }
        merged.perWallpaperOverrides = nextMap;
      }
    } else if (key === 'userProps' && isPlainObject(patch.userProps)) {
      const nextProps = Object.assign({}, cleanBase.userProps);
      const entries = Object.entries(patch.userProps);
      if (entries.length === 0) {
        merged.userProps = {};
      } else {
        for (const [wpId, props] of entries) {
          if (props === null) delete nextProps[wpId];
          else if (isPlainObject(props)) nextProps[wpId] = props;
        }
        merged.userProps = nextProps;
      }
    } else {
      merged[key] = patch[key];
    }
  }
  return sanitizeSettings(merged);
}
