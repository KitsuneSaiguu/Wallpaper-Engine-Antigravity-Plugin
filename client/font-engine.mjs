import { resolveFontStack } from '../shared/settings-schema.mjs';
import { applyAgWeNoTrAttrs } from './core-css.mjs';

const FONTS_STYLE_ID = 'ag-we-fonts-css';

function createFontEngine(opts = {}) {
  const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
  let destroyed = false;

  const UI_TARGET_SELECTOR = [
    'body',
    '.agy-shell',
    'aside',
    '[data-testid="sidebar-split"]',
    '[data-side-panel-body]',
    '[data-testid="conversation-view"]',
    '[data-testid="planner-response-text"]',
    '[data-testid="agent-response"]',
    '[data-testid="user-message-bubble"]',
    '.agy-user-bubble',
    '[role="dialog"]',
  ].join(',');

  const TEXT_EXCLUDES = ':not(.katex):not(.katex *):not([class*="codicon"]):not([class*="lucide"]):not(pre):not(code):not(kbd):not(svg):not(svg *)';
  const CODE_TARGET_SELECTOR = [
    'pre:not(.katex):not(.katex *)',
    'code:not(.katex):not(.katex *)',
    '.code-block:not(.katex):not(.katex *)',
    '.code-line:not(.katex):not(.katex *)',
    'kbd:not(.katex):not(.katex *)',
    '.monaco-editor .view-lines',
    '.xterm',
    '.xterm-rows',
    '[data-testid="background-task-command"]',
  ].join(',');

  function buildFontCss(s) {
    if (!s || s.fontsEnabled !== true) return '';

    const uiStack = typeof resolveFontStack === 'function' ? resolveFontStack(s.uiFontFamily) : '';
    const codeStack = typeof resolveFontStack === 'function' ? resolveFontStack(s.codeFontFamily) : '';
    const uiSize = Number(s.uiFontSize) || 0;
    const codeSize = Number(s.codeFontSize) || 0;
    const uiWeight = Number(s.uiFontWeight) || 0;
    const uiLineHeight = Number(s.uiLineHeight) || 0;
    const uiLetterSpacing = Number(s.uiLetterSpacing) || 0;

    const rootVars = [];
    if (uiStack && uiStack !== 'inherit') {
      rootVars.push('--font-sans:' + uiStack + ' !important;');
    }
    if (codeStack && codeStack !== 'inherit') {
      rootVars.push('--font-mono:' + codeStack + ' !important;');
      rootVars.push('--editor-font-family:' + codeStack + ' !important;');
    }

    const uiDecls = [];
    if (uiStack && uiStack !== 'inherit') uiDecls.push('font-family:' + uiStack + ' !important;');
    if (uiSize >= 11 && uiSize <= 22) uiDecls.push('font-size:' + uiSize + 'px !important;');
    if (uiWeight >= 300 && uiWeight <= 700) uiDecls.push('font-weight:' + uiWeight + ' !important;');
    if (uiLineHeight >= 1.2 && uiLineHeight <= 2.0) uiDecls.push('line-height:' + uiLineHeight + ' !important;');
    if (uiLetterSpacing >= -0.5 && uiLetterSpacing <= 2.0 && uiLetterSpacing !== 0) {
      uiDecls.push('letter-spacing:' + uiLetterSpacing + 'px !important;');
    }

    const codeDecls = [];
    if (codeStack && codeStack !== 'inherit') codeDecls.push('font-family:' + codeStack + ' !important;');
    if (codeSize >= 10 && codeSize <= 20) codeDecls.push('font-size:' + codeSize + 'px !important;');

    const rules = [];
    if (rootVars.length) {
      rules.push('html[data-we-fonts="on"]{' + rootVars.join('') + '}');
    }
    if (uiDecls.length) {
      const uiRules = UI_TARGET_SELECTOR
        .split(',')
        .map((sel) => 'html[data-we-fonts="on"] ' + sel + TEXT_EXCLUDES)
        .join(',');
      rules.push(uiRules + '{' + uiDecls.join('') + '}');
      if (uiLineHeight >= 1.2 && uiLineHeight <= 2.0) {
        rules.push(
          'html[data-we-fonts="on"] :is([data-testid="planner-response-text"],[data-testid="agent-response"],[data-testid="user-message-bubble"]) :is(p,li,blockquote)' +
          TEXT_EXCLUDES + '{line-height:' + uiLineHeight + ' !important;}'
        );
      }
      if (uiSize >= 11 && uiSize <= 22) {
        rules.push(
          'html[data-we-fonts="on"] :is([data-testid="planner-response-text"],[data-testid="agent-response"],[data-testid="user-message-bubble"]) :is(p,li,span)' +
          TEXT_EXCLUDES + '{font-size:' + uiSize + 'px !important;}'
        );
      }
    }
    if (codeDecls.length) {
      const codeRules = CODE_TARGET_SELECTOR
        .split(',')
        .map((sel) => 'html[data-we-fonts="on"] ' + sel)
        .join(',');
      rules.push(codeRules + '{' + codeDecls.join('') + '}');
    }

    return rules.join('\n');
  }

  function apply(settings) {
    if (destroyed || !doc) return;
    const html = doc.documentElement;
    if (!settings || settings.fontsEnabled !== true) {
      if (html) html.removeAttribute('data-we-fonts');
      const old = doc.getElementById ? doc.getElementById(FONTS_STYLE_ID) : null;
      if (old && typeof old.remove === 'function') old.remove();
      return;
    }

    if (html) html.setAttribute('data-we-fonts', 'on');
    const css = buildFontCss(settings);
    let styleEl = doc.getElementById ? doc.getElementById(FONTS_STYLE_ID) : null;
    if (!styleEl && doc.head) {
      styleEl = doc.createElement('style');
      styleEl.id = FONTS_STYLE_ID;
      applyAgWeNoTrAttrs(styleEl);
      styleEl.textContent = css;
      doc.head.appendChild(styleEl);
    } else if (styleEl && styleEl.textContent !== css) {
      styleEl.textContent = css;
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (!doc) return;
    if (doc.documentElement) doc.documentElement.removeAttribute('data-we-fonts');
    const old = doc.getElementById ? doc.getElementById(FONTS_STYLE_ID) : null;
    if (old && typeof old.remove === 'function') old.remove();
  }

  return {
    apply,
    destroy,
    buildFontCss,
  };
}

export {
  FONTS_STYLE_ID,
  createFontEngine,
};
