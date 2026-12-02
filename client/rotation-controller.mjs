import { RATING_VALUES, TYPE_VALUES } from '../shared/settings-schema.mjs';

function normalizeWallpaperRating(item) {
  const raw = String((item && (item.rating || item.contentrating || item.contentRating)) || '').trim().toLowerCase();
  if (!raw) return item && item.source === 'upload' ? 'everyone' : 'unrated';
  if (/^(everyone|general|g)$/.test(raw)) return 'everyone';
  if (/^(pg13|pg-13|pg\s*13|questionable)$/.test(raw)) return 'pg13';
  if (/^(mature|adult|adultonly|18\+|r18)$/.test(raw)) return 'mature';
  return 'unrated';
}

function filterWallpapers(wallpapers, settings, searchQuery = '', options = {}) {
  const list = Array.isArray(wallpapers) ? wallpapers : [];
  const s = settings || {};
  const hiddenSet = new Set(Array.isArray(s.hiddenIds) ? s.hiddenIds : []);
  const typeSet = new Set(Array.isArray(s.filterTypes) && s.filterTypes.length ? s.filterTypes : TYPE_VALUES);
  const ratingSet = new Set(Array.isArray(s.filterRatings) && s.filterRatings.length ? s.filterRatings : RATING_VALUES);
  const sourceFilter = s.filterSource || 'all';
  const visibility = options.visibilityOverride || s.filterVisibility || 'visible';
  const query = String(searchQuery || '').trim().toLowerCase();

  return list.filter((w) => {
    if (!w || !w.id) return false;
    const isHidden = hiddenSet.has(w.id);
    if (visibility === 'visible' && isHidden) return false;
    if (visibility === 'hidden' && !isHidden) return false;
    if (!typeSet.has(w.type)) return false;
    if (sourceFilter !== 'all' && w.source !== sourceFilter) return false;
    if (!ratingSet.has(normalizeWallpaperRating(w))) return false;
    if (query) {
      const title = String(w.title || w.id || '').toLowerCase();
      if (title.indexOf(query) === -1) return false;
    }
    return true;
  });
}

function getRotationPool(wallpapers, settings) {
  const list = Array.isArray(wallpapers) ? wallpapers : [];
  const s = settings || {};
  const hiddenSet = new Set(Array.isArray(s.hiddenIds) ? s.hiddenIds : []);
  const favSet = new Set(Array.isArray(s.favoriteIds) ? s.favoriteIds : []);
  const scope = s.rotationScope || 'visible';

  if (scope === 'filtered') {
    return filterWallpapers(list, s, '', { visibilityOverride: 'visible' });
  }
  if (scope === 'favorites') {
    return list.filter((w) => w && w.id && !hiddenSet.has(w.id) && favSet.has(w.id));
  }
  return list.filter((w) => w && w.id && !hiddenSet.has(w.id));
}

function createRotationController(opts = {}) {
  const win = opts.win || (typeof window !== 'undefined' ? window : globalThis);
  const doc = opts.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
  const onSelect = typeof opts.onSelect === 'function' ? opts.onSelect : null;

  let settings = opts.settings || {};
  let wallpapers = Array.isArray(opts.wallpapers) ? opts.wallpapers : [];
  let timer = 0;
  let remainingMs = 0;
  let lastArmedAt = 0;
  let lastArmSig = '';
  let destroyed = false;

  function clearTimer() {
    if (timer) {
      try { clearTimeout(timer); } catch {}
      timer = 0;
    }
  }

  function intervalMs() {
    const mins = Number(settings.rotationIntervalMin);
    const clamped = Number.isFinite(mins) ? Math.min(1440, Math.max(1, mins)) : 15;
    return clamped * 60 * 1000;
  }

  function pickNext() {
    const pool = getRotationPool(wallpapers, settings);
    if (!pool.length) return null;
    const curId = settings.activeId || '';
    const candidates = pool.length > 1 ? pool.filter((w) => w.id !== curId) : pool.filter((w) => w.id !== curId);
    if (!candidates.length) return null;

    if (settings.rotationOrder === 'sequential') {
      const idx = pool.findIndex((w) => w.id === curId);
      if (idx >= 0) {
        return pool[(idx + 1) % pool.length];
      }
      return candidates[0];
    }

    const r = Math.floor(Math.random() * candidates.length);
    return candidates[r] || candidates[0];
  }

  function arm(customDelayMs) {
    clearTimer();
    if (destroyed || !settings.rotationEnabled || !settings.enabled) {
      remainingMs = 0;
      return;
    }
    const pool = getRotationPool(wallpapers, settings);
    if (pool.length < 2 && (!pool.length || pool[0].id === settings.activeId)) {
      remainingMs = 0;
      return;
    }
    if (doc && doc.hidden) {
      remainingMs = customDelayMs > 0 ? customDelayMs : intervalMs();
      return;
    }

    const delay = customDelayMs > 0 ? customDelayMs : intervalMs();
    remainingMs = delay;
    lastArmedAt = Date.now();
    timer = setTimeout(() => {
      timer = 0;
      remainingMs = 0;
      if (destroyed || !settings.rotationEnabled || !settings.enabled) return;
      if (doc && doc.hidden) {
        remainingMs = 1000;
        return;
      }
      nextNow();
    }, delay);
  }

  function nextNow() {
    if (destroyed) return { ok: false, reason: 'destroyed' };
    const next = pickNext();
    if (!next) {
      arm();
      return { ok: false, reason: 'empty' };
    }
    if (onSelect) onSelect(next.id);
    if (settings.rotationEnabled && settings.enabled) arm();
    return { ok: true, id: next.id };
  }

  function update(nextSettings, nextWallpapers) {
    if (destroyed) return;
    if (nextSettings) settings = nextSettings;
    if (Array.isArray(nextWallpapers)) wallpapers = nextWallpapers;

    const sig = [
      Boolean(settings.enabled),
      Boolean(settings.rotationEnabled),
      Number(settings.rotationIntervalMin) || 15,
      settings.rotationOrder || 'shuffle',
      settings.rotationScope || 'visible',
      settings.activeId || '',
      Array.isArray(settings.hiddenIds) ? settings.hiddenIds.join(',') : '',
      Array.isArray(settings.favoriteIds) ? settings.favoriteIds.join(',') : '',
      wallpapers.length,
    ].join('|');

    if (sig !== lastArmSig || (!timer && settings.rotationEnabled && settings.enabled && !(doc && doc.hidden))) {
      lastArmSig = sig;
      arm();
    }
  }

  const onVisibilityChange = () => {
    if (destroyed || !settings.rotationEnabled || !settings.enabled) return;
    if (doc && doc.hidden) {
      if (timer) {
        const elapsed = Math.max(0, Date.now() - lastArmedAt);
        remainingMs = Math.max(500, remainingMs - elapsed);
        clearTimer();
      }
    } else if (!timer) {
      if (remainingMs > 0 && remainingMs <= 1500) {
        nextNow();
      } else {
        arm(remainingMs > 0 ? remainingMs : intervalMs());
      }
    }
  };

  try { doc?.addEventListener?.('visibilitychange', onVisibilityChange); } catch {}

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimer();
    try { doc?.removeEventListener?.('visibilitychange', onVisibilityChange); } catch {}
  }

  return {
    update,
    nextNow,
    getPool: () => getRotationPool(wallpapers, settings),
    destroy,
  };
}

export {
  normalizeWallpaperRating,
  filterWallpapers,
  getRotationPool,
  createRotationController,
};
