/**
 * client/auto-tint.mjs
 * Pure zero-dependency Canvas 2D dominant color extractor for Wallpaper Auto-Tint.
 * Derives harmonious dark-theme and light-theme Liquid Glass glaze colors from wallpaper previews.
 */

const TINT_CACHE_MAX = 128;
const tintCache = new Map();

function tintClamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function tintRgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6; break;
      case gn: h = ((bn - rn) / d + 2) / 6; break;
      default: h = ((rn - gn) / d + 4) / 6; break;
    }
  }
  return [h * 360, s, l];
}

function tintHslToHex(h, s, l) {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const toHex = (u) => tintClamp(Math.round((u + m) * 255), 0, 255).toString(16).padStart(2, '0');
  return '#' + toHex(r1) + toHex(g1) + toHex(b1);
}

function deriveGlassTintsFromRgb(r, g, b) {
  const [h, s, l] = tintRgbToHsl(r, g, b);
  const darkSat = s < 0.08 ? 0.12 : tintClamp(s * 0.68, 0.18, 0.52);
  const lightSat = s < 0.08 ? 0.08 : tintClamp(s * 0.56, 0.14, 0.42);
  const swatchSat = s < 0.08 ? 0.14 : tintClamp(s * 0.92, 0.34, 0.82);
  return {
    dominant: tintHslToHex(h, swatchSat, tintClamp(l, 0.42, 0.64)),
    darkTint: tintHslToHex(h, darkSat, 0.14),
    lightTint: tintHslToHex(h, lightSat, 0.94),
  };
}

function computeTintFromPixels(data) {
  if (!data || !data.length) return null;
  // 12 hue buckets (30 deg each) weighted by chroma & mid-tone preference
  const buckets = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let allW = 0;
  let allR = 0;
  let allG = 0;
  let allB = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const [h, s, l] = tintRgbToHsl(r, g, b);

    allR += r;
    allG += g;
    allB += b;
    allW += 1;

    // Prefer visually expressive mid-tone chromatic pixels for wallpaper glaze
    if (l < 0.08 || l > 0.93 || s < 0.10) continue;
    const midScore = 1 - Math.abs(l - 0.52) * 1.4;
    const weight = Math.max(0.05, s * s * Math.max(0.2, midScore));
    const idx = Math.floor(((h % 360) + 360) % 360 / 30) % 12;
    buckets[idx].w += weight;
    buckets[idx].r += r * weight;
    buckets[idx].g += g * weight;
    buckets[idx].b += b * weight;
  }

  let best = null;
  for (let i = 0; i < buckets.length; i++) {
    if (buckets[i].w > 0 && (!best || buckets[i].w > best.w)) {
      best = buckets[i];
    }
  }

  if (best && best.w > 0.25) {
    return deriveGlassTintsFromRgb(best.r / best.w, best.g / best.w, best.b / best.w);
  }
  if (allW > 0) {
    return deriveGlassTintsFromRgb(allR / allW, allG / allW, allB / allW);
  }
  return null;
}

function extractWallpaperTint(imageUrl, opts = {}) {
  const url = String(imageUrl || '').trim();
  if (!url) return Promise.resolve(null);
  if (tintCache.has(url)) {
    return Promise.resolve(tintCache.get(url));
  }
  const win = opts.win || (typeof window !== 'undefined' ? window : globalThis);
  const doc = opts.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
  const ImgCtor = (win && win.Image) || (typeof Image === 'function' ? Image : null);
  if (!doc || typeof doc.createElement !== 'function' || !ImgCtor) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (val) {
        if (tintCache.size >= TINT_CACHE_MAX) {
          const oldest = tintCache.keys().next().value;
          if (oldest !== undefined) tintCache.delete(oldest);
        }
        tintCache.set(url, val);
      }
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), 2500);
    const img = new ImgCtor();
    try { img.crossOrigin = 'anonymous'; } catch {}
    img.onload = () => {
      clearTimeout(timer);
      try {
        const canvas = doc.createElement('canvas');
        canvas.width = 32;
        canvas.height = 18;
        const ctx = canvas.getContext && canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(img, 0, 0, 32, 18);
        const imgData = ctx.getImageData(0, 0, 32, 18);
        finish(computeTintFromPixels(imgData && imgData.data));
      } catch {
        finish(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = url;
  });
}

function parseHexTintFallback(colorStr) {
  if (typeof colorStr !== 'string') return null;
  const s = colorStr.trim();
  const hexM = /^#?([0-9a-f]{6})$/i.exec(s);
  if (hexM) {
    const h = hexM[1];
    return deriveGlassTintsFromRgb(
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    );
  }
  const rgbM = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(s);
  if (rgbM) {
    return deriveGlassTintsFromRgb(
      tintClamp(parseInt(rgbM[1], 10), 0, 255),
      tintClamp(parseInt(rgbM[2], 10), 0, 255),
      tintClamp(parseInt(rgbM[3], 10), 0, 255),
    );
  }
  return null;
}

export {
  computeTintFromPixels,
  deriveGlassTintsFromRgb,
  extractWallpaperTint,
  parseHexTintFallback,
};
