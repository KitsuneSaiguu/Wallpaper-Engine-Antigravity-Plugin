const CORE_STYLE_ID = 'ag-we-core-css';

const AG_WE_NO_TR_ATTRS = [
  ['translate', 'no'],
  ['data-no-translate', 'true'],
  ['data-ag-localization-skip', 'true'],
  ['data-agy-no-translate', 'true'],
  ['data-antigravity-zh-skip', '1'],
  ['data-ag-no-i18n', ''],
];

function applyAgWeNoTrAttrs(node) {
  if (!node || typeof node.setAttribute !== 'function') return node;
  for (let i = 0; i < AG_WE_NO_TR_ATTRS.length; i++) {
    node.setAttribute(AG_WE_NO_TR_ATTRS[i][0], AG_WE_NO_TR_ATTRS[i][1]);
  }
  node.setAttribute('data-ag-we-owned', '1');
  return node;
}

function buildCoreCss() {
  return [
    '/* Wallpaper Engine Core Layer & Studio Styles */',
    '#ag-we-wallpaper-root{position:fixed;inset:0;z-index:-1;pointer-events:none;overflow:hidden;contain:strict;opacity:0;visibility:hidden;transition:opacity 200ms ease;}',
    'html[data-we-wallpaper="on"] #ag-we-wallpaper-root{opacity:1;visibility:visible;}',
    '#ag-we-wallpaper-root .ag-we-wp-media,#ag-we-wallpaper-root>img,#ag-we-wallpaper-root>video,#ag-we-wallpaper-root>iframe.ag-we-live-frame{position:absolute;inset:calc(-1 * var(--we-wp-blur-pad,0px));width:calc(100% + 2 * var(--we-wp-blur-pad,0px));height:calc(100% + 2 * var(--we-wp-blur-pad,0px));object-fit:var(--we-wp-fit,cover);object-position:center;opacity:var(--we-wp-opacity,0.88);filter:var(--we-wp-filter,none);transform:translateZ(0);border:0;display:block;pointer-events:none;user-select:none;background:transparent;}',
    '#ag-we-wallpaper-root .ag-we-wp-poster{z-index:0;transition:opacity 360ms ease;}',
    '#ag-we-wallpaper-root .ag-we-wp-poster.is-hidden{opacity:0 !important;}',
    '#ag-we-wallpaper-root .ag-we-wp-outgoing{z-index:0 !important;}',
    '#ag-we-wallpaper-root .ag-we-wp-incoming{z-index:2 !important;opacity:0 !important;transition:opacity 280ms ease !important;}',
    '#ag-we-wallpaper-root .ag-we-wp-incoming.is-revealed{opacity:var(--we-wp-opacity,0.88) !important;}',
    '#ag-we-wallpaper-root iframe.ag-we-live-frame{z-index:1;transition:opacity 280ms ease;}',
    '#ag-we-wallpaper-root .ag-we-wp-slide{z-index:1;opacity:0;transition:opacity 650ms ease;}',
    '#ag-we-wallpaper-root .ag-we-wp-slide.is-active{opacity:var(--we-wp-opacity,0.88);}',
    '#ag-we-wallpaper-root .ag-we-wp-dim{position:absolute;inset:0;z-index:2;pointer-events:none;background:var(--we-wp-dim-bg,transparent);}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-wallpaper-hole="1"])>body:not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]){background:transparent !important;background-color:transparent !important;}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-wallpaper-hole="1"]) :is(.agy-shell,.agy-inset-shell,.agy-sheet,[data-main-content-body],[data-ag-cs-home-sheet="1"]):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]){--shell-canvas:transparent !important;--_cv:transparent !important;background:transparent !important;background-color:transparent !important;}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-glass-active="on"]):not([data-we-wallpaper-hole="1"]) :is([data-testid="sidebar-split"]>div:first-child,aside,[data-testid="aux-pane-split"]>div:last-child,[data-side-panel-body]):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]){background-color:var(--sidebar,var(--background,#0B0B0E)) !important;}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-glass-active="on"]):not([data-we-wallpaper-hole="1"]):is([data-we-theme="light"],[data-we-cs-theme="light"],[data-ag-cs-theme="light"],.light) :is([data-testid="sidebar-split"]>div:first-child,aside,[data-testid="aux-pane-split"]>div:last-child,[data-side-panel-body]):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]),html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-glass-active="on"]):not([data-we-wallpaper-hole="1"])>body:is(.theme-light,.light-theme,.light) :is([data-testid="sidebar-split"]>div:first-child,aside,[data-testid="aux-pane-split"]>div:last-child,[data-side-panel-body]):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]){background-color:var(--sidebar,var(--background,#FAFAFA)) !important;}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-glass-active="on"]):not([data-we-wallpaper-hole="1"]) :is([data-testid="conversation-view"],[data-ag-cs-conv-seat="1"],.agy-home,[data-main-content-body] :is(.bg-background,.bg-content,[data-testid="sidecars-view"]):not(button):not(input)):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]){background:color-mix(in srgb,var(--background,#0B0B0E) 48%,transparent) !important;background-color:color-mix(in srgb,var(--background,#0B0B0E) 48%,transparent) !important;}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-glass-active="on"]):not([data-we-wallpaper-hole="1"]):is([data-we-theme="light"],[data-we-cs-theme="light"],[data-ag-cs-theme="light"],.light) :is([data-testid="conversation-view"],[data-ag-cs-conv-seat="1"],.agy-home,[data-main-content-body] :is(.bg-background,.bg-content,[data-testid="sidecars-view"]):not(button):not(input)):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]),html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-glass-active="on"]):not([data-we-wallpaper-hole="1"])>body:is(.theme-light,.light-theme,.light) :is([data-testid="conversation-view"],[data-ag-cs-conv-seat="1"],.agy-home,[data-main-content-body] :is(.bg-background,.bg-content,[data-testid="sidecars-view"]):not(button):not(input)):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]){background:color-mix(in srgb,var(--background,#F4F7FB) 52%,transparent) !important;background-color:color-mix(in srgb,var(--background,#F4F7FB) 52%,transparent) !important;}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-glass-active="on"]):not([data-we-wallpaper-hole="1"]) [data-testid="conversation-view"]::before{display:none !important;background:none !important;}',
    'html[data-we-wallpaper="on"]:not(#_we_c1):not([data-we-wallpaper-hole="1"]) :is([data-testid="conversation-view"] div.pointer-events-none[class*="bottom-0"],[data-testid="conversation-view"] [data-testid="autoscroll-viewport"] ~ div.pointer-events-none):not([data-has-browser-hole="true"]):not([data-has-drawer-browser-hole="true"]){background:transparent !important;background-color:transparent !important;background-image:none !important;opacity:0 !important;}',
    'html[data-we-wallpaper="on"]:not([data-we-wallpaper-hole="1"]) [data-testid="plugin-theme-home-wallpaper"]{display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;}',
    'body[data-has-browser-hole="true"] #ag-we-wallpaper-root,body[data-has-drawer-browser-hole="true"] #ag-we-wallpaper-root,html[data-we-wallpaper-hole="1"] #ag-we-wallpaper-root{display:none !important;visibility:hidden !important;opacity:0 !important;}',

    /* Quick floating button */
    '#ag-we-quick-fab{position:fixed;right:18px;bottom:18px;z-index:9990;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 13px;border-radius:999px;border:1px solid rgba(148,163,184,0.28);background:rgba(18,22,32,0.78);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);color:#F1F5F9;font-size:12px;font-weight:600;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,0.28);transition:transform 150ms ease,border-color 150ms ease,background-color 150ms ease,box-shadow 150ms ease;}',
    '#ag-we-quick-fab:hover{transform:translateY(-1px);border-color:rgba(96,165,250,0.65);box-shadow:0 10px 28px rgba(0,0,0,0.34);}',
    '#ag-we-quick-fab:active{transform:scale(0.97);}',
    '#ag-we-quick-fab .ag-we-fab-dot{width:7px;height:7px;border-radius:999px;background:#64748B;flex-shrink:0;}',
    '#ag-we-quick-fab[data-active="1"] .ag-we-fab-dot{background:#34D399;box-shadow:0 0 8px rgba(52,211,153,0.7);}',
    'html[data-we-theme="light"] #ag-we-quick-fab,html[data-we-cs-theme="light"] #ag-we-quick-fab,html[data-ag-cs-theme="light"] #ag-we-quick-fab,html>body:is(.theme-light,.light-theme,.light) #ag-we-quick-fab{background:rgba(255,255,255,0.86);color:#0F172A;border-color:rgba(15,23,42,0.14);box-shadow:0 8px 22px rgba(15,23,42,0.12);}',

    /* Quick FAB right-click context menu */
    '#ag-we-fab-menu{position:fixed;right:18px;bottom:58px;z-index:10010;min-width:210px;max-width:280px;padding:5px;border-radius:12px;border:1px solid var(--we-glass-border-line,rgba(148,163,184,0.28));background:var(--we-glass-fill-card,rgba(18,22,32,0.86));background-image:linear-gradient(180deg,var(--we-glass-sheen-top,rgba(255,255,255,0.12)) 0%,var(--we-glass-sheen-mid,rgba(255,255,255,0.03)) 45%,var(--we-glass-sheen-bot,rgba(255,255,255,0.05)) 100%);backdrop-filter:blur(var(--we-glass-chat-blur,var(--we-glass-blur,18px))) var(--we-glass-backdrop-fx,saturate(1.5));-webkit-backdrop-filter:blur(var(--we-glass-chat-blur,var(--we-glass-blur,18px))) var(--we-glass-backdrop-fx,saturate(1.5));box-shadow:inset 0 1px 0 var(--we-glass-specular,rgba(255,255,255,0.18)),0 14px 36px -8px rgba(0,0,0,0.42);color:#F1F5F9;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;gap:2px;}',
    'html[data-we-theme="light"] #ag-we-fab-menu,html[data-we-cs-theme="light"] #ag-we-fab-menu,html[data-ag-cs-theme="light"] #ag-we-fab-menu,html>body:is(.theme-light,.light-theme,.light) #ag-we-fab-menu{color:#0F172A;background:var(--we-glass-fill-card,rgba(255,255,255,0.88));}',
    '#ag-we-fab-menu .ag-we-fab-menu-item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:7px 10px;border:0;border-radius:8px;background:transparent;color:inherit;font-size:12px;font-weight:500;cursor:pointer;text-align:left;transition:background-color 120ms ease;}',
    '#ag-we-fab-menu .ag-we-fab-menu-item:hover:not(:disabled){background:rgba(255,255,255,0.12);}',
    'html[data-we-theme="light"] #ag-we-fab-menu .ag-we-fab-menu-item:hover:not(:disabled),html[data-we-cs-theme="light"] #ag-we-fab-menu .ag-we-fab-menu-item:hover:not(:disabled){background:rgba(15,23,42,0.08);}',
    '#ag-we-fab-menu .ag-we-fab-menu-item:disabled{opacity:0.45;cursor:not-allowed;}',
    '#ag-we-fab-menu .ag-we-fab-menu-kbd{font-size:10.5px;opacity:0.58;font-family:ui-monospace,Consolas,monospace;}',
    '#ag-we-fab-menu .ag-we-fab-menu-sep{height:1px;margin:3px 6px;background:var(--we-glass-border-line,rgba(148,163,184,0.22));}',
    '#ag-we-fab-menu .ag-we-fab-menu-hdr{padding:4px 10px 2px;font-size:10.5px;font-weight:700;opacity:0.58;letter-spacing:0.02em;}',

    /* Settings left-nav Wallpaper Engine button */
    '#ag-we-settings-nav-btn{width:100%;display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--secondary-foreground,inherit);font-size:13px;font-weight:500;cursor:pointer;text-align:left;transition:background-color 140ms ease,color 140ms ease;}',
    '#ag-we-settings-nav-btn:hover{background:rgba(148,163,184,0.14);color:var(--foreground,inherit);}',
    '#ag-we-settings-nav-btn svg{flex-shrink:0;opacity:0.86;}',

    /* Settings -> Appearance inline card */
    '#ag-we-settings-sec{--ag-we-bg:rgba(20,24,33,0.78);--ag-we-surface:rgba(255,255,255,0.05);--ag-we-border:rgba(148,163,184,0.22);--ag-we-fg:var(--foreground,#F1F5F9);--ag-we-muted:var(--muted-foreground,#94A3B8);--ag-we-accent:var(--primary,#60A5FA);margin-top:14px;padding:14px;border-radius:12px;border:1px solid var(--ag-we-border);background:var(--ag-we-bg);color:var(--ag-we-fg);display:flex;flex-direction:column;gap:11px;font-family:inherit;}',
    'html[data-we-theme="light"] #ag-we-settings-sec,html[data-we-cs-theme="light"] #ag-we-settings-sec,html[data-ag-cs-theme="light"] #ag-we-settings-sec,html>body:is(.theme-light,.light-theme,.light) #ag-we-settings-sec{--ag-we-bg:rgba(255,255,255,0.92);--ag-we-surface:rgba(15,23,42,0.04);--ag-we-border:rgba(15,23,42,0.12);--ag-we-fg:var(--foreground,#0F172A);--ag-we-muted:var(--muted-foreground,#64748B);--ag-we-accent:var(--primary,#2563EB);}',
    '#ag-we-settings-sec .ag-we-sec-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;}',
    '#ag-we-settings-sec .ag-we-sec-title-wrap{display:flex;align-items:center;gap:8px;min-width:0;}',
    '#ag-we-settings-sec .ag-we-sec-title{font-size:14px;font-weight:700;margin:0;}',
    '#ag-we-settings-sec .ag-we-sec-sub{font-size:12px;color:var(--ag-we-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:260px;}',
    '#ag-we-settings-sec .ag-we-sec-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
    '#ag-we-settings-sec .ag-we-sec-sliders{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;}',
    '#ag-we-settings-sec .ag-we-sec-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--ag-we-muted);}',

    /* Shared UI primitives inside #ag-we-settings-sec & #ag-we-studio-modal */
    'html:not(#_we_m1):not(#_we_m2) #ag-we-studio-modal{--ag-we-bg:#111622;--ag-we-surface:rgba(255,255,255,0.055);--ag-we-surface-2:rgba(255,255,255,0.09);--ag-we-border:rgba(148,163,184,0.22);--ag-we-fg:#F1F5F9;--ag-we-muted:#94A3B8;--ag-we-accent:#60A5FA;--ag-we-accent-ink:#08101E;position:fixed !important;inset:0 !important;z-index:10020 !important;display:flex !important;align-items:center !important;justify-content:center !important;padding:20px !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;background:rgba(4,7,14,0.36) !important;background-color:rgba(4,7,14,0.36) !important;background-image:none !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;color:var(--ag-we-fg);font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;}',
    'html:not(#_we_m1):not(#_we_m2):is([data-we-theme="light"],[data-we-cs-theme="light"],[data-ag-cs-theme="light"],.light,.light-theme,.theme-light) #ag-we-studio-modal,html:not(#_we_m1):not(#_we_m2)>body:is(.theme-light,.light-theme,.light) #ag-we-studio-modal{--ag-we-bg:#F8FAFC;--ag-we-surface:rgba(15,23,42,0.045);--ag-we-surface-2:rgba(15,23,42,0.08);--ag-we-border:rgba(15,23,42,0.14);--ag-we-fg:#0F172A;--ag-we-muted:#475569;--ag-we-accent:#2563EB;--ag-we-accent-ink:#FFFFFF;background:rgba(15,23,42,0.22) !important;background-color:rgba(15,23,42,0.22) !important;background-image:none !important;}',
    'html:not(#_we_m1):not(#_we_m2) #ag-we-studio-modal[hidden]{display:none !important;}',
    'html:not(#_we_m1):not(#_we_m2) #ag-we-studio-modal .ag-we-modal-panel{width:min(1040px,94vw);height:min(84vh,780px);display:flex;flex-direction:column;border-radius:16px;border:1px solid var(--ag-we-border);background:var(--ag-we-bg);box-shadow:0 24px 64px rgba(0,0,0,0.48);overflow:hidden;}',
    '.ag-we-modal-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--ag-we-border);flex-shrink:0;}',
    '.ag-we-modal-brand{display:flex;align-items:center;gap:10px;min-width:0;}',
    '.ag-we-modal-title{font-size:15px;font-weight:700;letter-spacing:0.01em;}',
    '.ag-we-modal-tabs{display:flex;align-items:center;gap:6px;padding:10px 18px;border-bottom:1px solid var(--ag-we-border);background:var(--ag-we-surface);flex-shrink:0;overflow-x:auto;}',
    '.ag-we-tab-btn{height:30px;padding:0 14px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--ag-we-muted);font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;transition:all 140ms ease;}',
    '.ag-we-tab-btn:hover{color:var(--ag-we-fg);background:var(--ag-we-surface-2);}',
    '.ag-we-tab-btn[aria-selected="true"]{color:var(--ag-we-accent-ink);background:var(--ag-we-accent);}',
    '.ag-we-modal-body{flex:1;min-height:0;overflow-y:auto;padding:16px 18px;display:flex;flex-direction:column;gap:14px;contain:layout style;}',
    '.ag-we-tabpanel{display:flex;flex-direction:column;gap:14px;}',
    '.ag-we-tabpanel[hidden]{display:none !important;}',

    '.ag-we-card{padding:12px 14px;border-radius:11px;border:1px solid var(--ag-we-border);background:var(--ag-we-surface);display:flex;flex-direction:column;gap:10px;}',
    '.ag-we-card-title{font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}',
    '.ag-we-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;}',
    '.ag-we-col{display:flex;flex-direction:column;gap:4px;min-width:0;}',
    '.ag-we-label{font-size:12.5px;font-weight:600;color:var(--ag-we-fg);}',
    '.ag-we-hint{font-size:11.5px;color:var(--ag-we-muted);line-height:1.4;}',

    '.ag-we-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:30px;padding:0 11px;border-radius:8px;border:1px solid var(--ag-we-border);background:var(--ag-we-surface);color:var(--ag-we-fg);font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;transition:background-color 140ms ease,border-color 140ms ease,opacity 140ms ease;}',
    '.ag-we-btn:hover:not(:disabled){background:var(--ag-we-surface-2);border-color:var(--ag-we-accent);}',
    '.ag-we-btn:disabled{opacity:0.45;cursor:not-allowed;}',
    '.ag-we-btn--primary{background:var(--ag-we-accent);border-color:transparent;color:var(--ag-we-accent-ink);}',
    '.ag-we-btn--primary:hover:not(:disabled){filter:brightness(1.06);background:var(--ag-we-accent);}',
    '.ag-we-btn--danger{border-color:rgba(239,68,68,0.45);color:#F87171;}',
    '.ag-we-btn--sm{height:25px;padding:0 8px;font-size:11px;border-radius:6px;}',

    '.ag-we-chip{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;border:1px solid var(--ag-we-border);background:var(--ag-we-surface);color:var(--ag-we-muted);font-size:11px;font-weight:600;cursor:pointer;user-select:none;white-space:nowrap;}',
    '.ag-we-chip[aria-pressed="true"],.ag-we-chip[data-active="1"]{border-color:var(--ag-we-accent);background:color-mix(in srgb,var(--ag-we-accent) 20%,transparent);color:var(--ag-we-fg);}',
    '.ag-we-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid var(--ag-we-border);background:var(--ag-we-surface);color:var(--ag-we-muted);}',
    '.ag-we-badge[data-tone="ok"]{color:#34D399;border-color:rgba(52,211,153,0.4);background:rgba(52,211,153,0.12);}',
    '.ag-we-badge[data-tone="warn"]{color:#FBBF24;border-color:rgba(251,191,36,0.4);background:rgba(251,191,36,0.12);}',
    '.ag-we-badge[data-tone="off"]{color:#94A3B8;border-color:var(--ag-we-border);}',

    '.ag-we-input,.ag-we-select{height:30px;padding:0 9px;border-radius:8px;border:1px solid var(--ag-we-border);background:var(--ag-we-bg);color:var(--ag-we-fg);font-size:12px;outline:none;min-width:0;}',
    '.ag-we-input:focus,.ag-we-select:focus{border-color:var(--ag-we-accent);}',
    '.ag-we-color{width:34px;height:28px;padding:2px;border-radius:6px;border:1px solid var(--ag-we-border);background:transparent;cursor:pointer;}',

    '.ag-we-slider-wrap{display:flex;flex-direction:column;gap:4px;}',
    '.ag-we-slider-head{display:flex;align-items:center;justify-content:space-between;font-size:11.5px;color:var(--ag-we-muted);}',
    '.ag-we-slider-val{font-variant-numeric:tabular-nums;color:var(--ag-we-fg);font-weight:600;}',
    '.ag-we-range{width:100%;height:18px;accent-color:var(--ag-we-accent);cursor:pointer;margin:0;touch-action:none;}',

    '.ag-we-switch{display:inline-flex;align-items:center;gap:7px;cursor:pointer;user-select:none;font-size:12px;font-weight:600;}',
    '.ag-we-switch input{accent-color:var(--ag-we-accent);width:15px;height:15px;cursor:pointer;}',

    '.ag-we-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(178px,1fr));gap:10px;}',
    '.ag-we-grid-more{grid-column:1 / -1;display:flex;align-items:center;justify-content:center;gap:10px;padding:10px 0 4px;}',
    '.ag-we-wp-card{position:relative;display:flex;flex-direction:column;border-radius:10px;border:1px solid var(--ag-we-border);background:var(--ag-we-bg);overflow:hidden;cursor:pointer;content-visibility:auto;contain-intrinsic-size:180px 168px;contain:layout style paint;transition:transform 140ms ease,border-color 140ms ease,box-shadow 140ms ease;}',
    '.ag-we-wp-card:hover{transform:translateY(-1px);border-color:var(--ag-we-accent);}',
    '.ag-we-wp-card[data-active="1"]{border-color:var(--ag-we-accent);box-shadow:0 0 0 1px var(--ag-we-accent),0 6px 18px rgba(96,165,250,0.22);}',
    '.ag-we-wp-thumb{position:relative;width:100%;aspect-ratio:16/9;background:rgba(100,116,139,0.18);overflow:hidden;}',
    '.ag-we-wp-thumb img{width:100%;height:100%;object-fit:cover;display:block;}',
    '.ag-we-wp-badges{position:absolute;top:6px;left:6px;right:6px;display:flex;align-items:center;justify-content:space-between;gap:4px;pointer-events:none;}',
    '.ag-we-wp-tag{padding:2px 6px;border-radius:5px;background:rgba(8,12,20,0.76);color:#F8FAFC;font-size:10px;font-weight:700;text-transform:uppercase;}',
    '.ag-we-wp-body{padding:8px 9px;display:flex;flex-direction:column;gap:6px;}',
    '.ag-we-wp-name{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.ag-we-wp-acts{display:flex;align-items:center;justify-content:space-between;gap:4px;}',

    '.ag-we-props-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;}',
    '.ag-we-prop-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border-radius:8px;border:1px solid var(--ag-we-border);background:var(--ag-we-bg);}',
    '.ag-we-prop-section{grid-column:1 / -1;font-size:11.5px;font-weight:700;color:var(--ag-we-muted);padding-top:4px;border-bottom:1px solid var(--ag-we-border);}',

    '.ag-we-surface-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;}',
    '.ag-we-dropzone{padding:18px;border-radius:10px;border:1.5px dashed var(--ag-we-border);text-align:center;cursor:pointer;transition:border-color 140ms ease,background-color 140ms ease;}',
    '.ag-we-dropzone[data-drag="1"]{border-color:var(--ag-we-accent);background:color-mix(in srgb,var(--ag-we-accent) 10%,transparent);}',
    '.ag-we-list{display:flex;flex-direction:column;gap:6px;max-height:200px;overflow-y:auto;}',
    '.ag-we-list-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:8px;border:1px solid var(--ag-we-border);background:var(--ag-we-bg);font-size:12px;}',
    '.ag-we-list-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ag-we-status-line{font-size:11.5px;color:var(--ag-we-muted);}',
  ].join('\n');
}

let cachedCoreCss = '';

function ensureCoreCss(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d || !d.head) return null;
  if (!cachedCoreCss) cachedCoreCss = buildCoreCss();
  const css = cachedCoreCss;
  let styleEl = d.getElementById ? d.getElementById(CORE_STYLE_ID) : null;
  if (!styleEl) {
    styleEl = d.createElement('style');
    styleEl.id = CORE_STYLE_ID;
    applyAgWeNoTrAttrs(styleEl);
    styleEl.textContent = css;
    d.head.appendChild(styleEl);
  } else if (styleEl.textContent !== css) {
    styleEl.textContent = css;
  }
  return styleEl;
}

function removeCoreCss(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d || !d.getElementById) return;
  const styleEl = d.getElementById(CORE_STYLE_ID);
  if (styleEl && typeof styleEl.remove === 'function') styleEl.remove();
}

export {
  CORE_STYLE_ID,
  AG_WE_NO_TR_ATTRS,
  applyAgWeNoTrAttrs,
  buildCoreCss,
  ensureCoreCss,
  removeCoreCss,
};
