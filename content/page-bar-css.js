/*
 * Styles of the bar on web pages. One constructable stylesheet, adopted by the closed shadow root.
 * Mirrors tab/styles/tokens.css, bar.css, glass.css (fields) and mail.css (the accounts popup). Change both together.
 *
 * Everything is prefixed pb- (classes) and --pb- (tokens), so nothing here can reach the page. The page
 * can still style the host element itself (it is a plain div in the page's own tree), so :host and
 * .pb-wrap below reset it with !important rules: the shadow tree wins over the page for !important.
 * The same declarations are also set inline on the host as a fallback (HOST_STYLE in page-bar.js).
 * The tokens are set on .pb-wrap and every element under it, so a page that registers a --pb-*
 * property with @property and inherits: false cannot restyle the bar. Only --pb-vw and --pb-vh stay
 * on .pb-wrap (the script sets them inline there). Direction is set again because all does not reset it.
 * No work at load time.
 */

var PAGE_BAR_CSS = `
:host {
  all: initial !important;
  position: fixed !important; top: 0 !important; left: 0 !important;
  width: 0 !important; height: 0 !important; margin: 0 !important; padding: 0 !important;
  border: 0 !important; overflow: visible !important; background: transparent !important;
  pointer-events: none !important; display: block !important; z-index: 2147483647 !important;
  -webkit-user-modify: read-only !important;
}
.pb-wrap, .pb-wrap * { box-sizing: border-box; }
.pb-wrap, .pb-wrap * {
  /* dark glass (the default) */
  --pb-font: system-ui, sans-serif;
  --pb-tint: rgba(22, 27, 38, .78);
  --pb-sheen: linear-gradient(180deg, rgba(255,255,255,.07), rgba(255,255,255,0) 44%);
  --pb-filter: blur(24px) saturate(160%);
  --pb-border: rgba(255, 255, 255, .14);
  --pb-hi: inset 0 1px 0 rgba(255, 255, 255, .16);
  --pb-shadow: 0 1px 2px rgba(0,0,0,.18), 0 12px 28px -8px rgba(0,0,0,.34), 0 32px 72px -24px rgba(0,0,0,.5);
  --pb-solid: #1b2230;
  --pb-t1: #ffffff;
  --pb-t2: #d6dde8;
  --pb-hover: rgba(255, 255, 255, .10);
  --pb-press: rgba(255, 255, 255, .16);
  --pb-sel: rgba(255, 255, 255, .14);
  --pb-line: rgba(255, 255, 255, .12);
  --pb-ring: #a8d8ff;
  --pb-fold: #ffd27a;
  --pb-skel: rgba(255, 255, 255, .10);
  --pb-skel-hi: rgba(255, 255, 255, .22);
  --pb-q-bg: rgba(255, 255, 255, .12);
  --pb-q-bd: rgba(255, 255, 255, .16);
  --pb-float-shadow: 0 2px 4px rgba(0,0,0,.22), 0 12px 26px -6px rgba(0,0,0,.5);
  --pb-pill-shadow: 0 1px 2px rgba(0,0,0,.24), 0 6px 16px -4px rgba(0,0,0,.44);
  --pb-p-bg: #ffffff; --pb-p-fg: #0e1420; --pb-p-hover: #e6ecf4;
  --pb-field: rgba(0, 0, 0, .22);
  --pb-field-bd: rgba(255, 255, 255, .34);
  --pb-ring-wash: rgba(140, 200, 255, .28);
  --pb-d-t: #ffd2cc;
  --pb-d-wash: rgba(217, 45, 58, .24);
  --pb-d-bd: rgba(255, 150, 140, .65);
  --pb-ease: cubic-bezier(.2, .8, .2, 1);
}
.pb-wrap {
  all: initial; display: block; box-sizing: border-box;
  -webkit-user-modify: read-only !important;
  user-select: none !important; -webkit-user-select: none !important;
  --pb-vw: 100vw;
  --pb-vh: 100vh;
  position: fixed; top: 0; left: 0; width: 0; height: 0; overflow: visible; pointer-events: none;
  direction: ltr; text-align: left; text-transform: none; letter-spacing: normal; word-spacing: normal;
  font: 400 14px/20px var(--pb-font); color: var(--pb-t1);
}
.pb-wrap[data-theme="light"], .pb-wrap[data-theme="light"] * {
  --pb-tint: rgba(250, 251, 253, .84);
  --pb-sheen: linear-gradient(180deg, rgba(255,255,255,.45), rgba(255,255,255,0) 44%);
  --pb-border: rgba(255, 255, 255, .75);
  --pb-hi: inset 0 1px 0 rgba(255, 255, 255, .9), 0 0 0 .5px rgba(15, 23, 42, .14);
  --pb-shadow: 0 1px 2px rgba(15,23,42,.08), 0 12px 28px -8px rgba(15,23,42,.2), 0 32px 72px -24px rgba(15,23,42,.32);
  --pb-solid: #f4f6fa;
  --pb-t1: #0e1420;
  --pb-t2: #364152;
  --pb-hover: rgba(15, 23, 42, .06);
  --pb-press: rgba(15, 23, 42, .10);
  --pb-sel: rgba(15, 23, 42, .08);
  --pb-line: rgba(15, 23, 42, .10);
  --pb-ring: #1a4fd6;
  --pb-fold: #8a5800;
  --pb-skel: rgba(15, 23, 42, .07);
  --pb-skel-hi: rgba(15, 23, 42, .14);
  --pb-q-bg: rgba(255, 255, 255, .62);
  --pb-q-bd: rgba(15, 23, 42, .12);
  --pb-float-shadow: 0 2px 4px rgba(15,23,42,.12), 0 12px 26px -6px rgba(15,23,42,.34);
  --pb-pill-shadow: 0 1px 2px rgba(15,23,42,.10), 0 6px 16px -4px rgba(15,23,42,.28);
  --pb-p-bg: #0e1420; --pb-p-fg: #ffffff; --pb-p-hover: #283347;
  --pb-field: rgba(255, 255, 255, .62);
  --pb-field-bd: rgba(15, 23, 42, .18);
  --pb-ring-wash: rgba(26, 79, 214, .18);
  --pb-d-t: #8e1616;
  --pb-d-wash: rgba(200, 35, 47, .12);
  --pb-d-bd: rgba(200, 35, 47, .38);
}

.pb-glass {
  background: var(--pb-sheen), var(--pb-tint);
  -webkit-backdrop-filter: var(--pb-filter);
  backdrop-filter: var(--pb-filter);
  border: 1px solid var(--pb-border);
  box-shadow: var(--pb-hi), var(--pb-shadow);
  color: var(--pb-t1);
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .pb-glass { background: var(--pb-solid); }
}

.pb-wrap button { font-family: inherit; margin: 0; text-transform: none; letter-spacing: normal; }
.pb-wrap button:focus-visible { outline: 2px solid var(--pb-ring); outline-offset: 2px; }
.pb-wrap [tabindex="-1"]:focus:not(:focus-visible) { outline: none; }

/* ===== Bar ===== */
/* The bar floats over the page (an overlay in the top layer): a rounded glass card 10px away from the top, left and right
   edges, with a soft shadow (BAR_GAP, BAR_H and BAR_RADIUS in page-bar.js). It is closed until the script opens it:
   page-bar.js runs the grow and shrink with the Web Animations API, from the corner icon (transform origin at the top right),
   and sets data-open on .pb-wrap for the open state. Its boxes are not scaled while it is open, so the chips are measured true. */
.pb-bar {
  position: fixed; top: 10px; left: 10px; right: 10px; z-index: 1;
  display: flex; align-items: center; gap: 2px; height: 48px; padding: 0 6px; border-radius: 14px;
  box-shadow: var(--pb-hi), var(--pb-float-shadow);
  transform-origin: 100% 0;
  pointer-events: none; opacity: 0; visibility: hidden;
}
.pb-wrap[data-open] .pb-bar { pointer-events: auto; opacity: 1; visibility: visible; }

/* ===== Corner icon =====
   A small round glass button, 36 by 36, floating 12px from the top and the right edge (ICON_* in page-bar.js; --pb-icon-top moves it down when a site control sits there). It is the only
   thing that takes the pointer while the bar is closed: it has pointer events only while it shows. It drifts in from the edge,
   grows and fades. */
.pb-trig {
  position: fixed; top: var(--pb-icon-top, 12px); right: 12px; z-index: 1;
  display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; margin: 0; padding: 0;
  border-radius: 50%; box-shadow: var(--pb-hi), var(--pb-pill-shadow);
  cursor: pointer; pointer-events: none; opacity: 0; visibility: hidden; transform: translateX(10px) scale(.6);
  transition: transform .16s var(--pb-ease), opacity .16s ease-out, visibility 0s linear .16s, box-shadow .12s;
}
.pb-wrap[data-icon] .pb-trig {
  pointer-events: auto; opacity: 1; visibility: visible; transform: none;
  transition: transform .16s var(--pb-ease), opacity .16s ease-out, visibility 0s, box-shadow .12s;
}
.pb-wrap[data-icon] .pb-trig:hover { box-shadow: var(--pb-hi), inset 0 0 0 999px var(--pb-hover), var(--pb-pill-shadow); }
.pb-wrap[data-icon] .pb-trig:active { box-shadow: var(--pb-hi), inset 0 0 0 999px var(--pb-press), var(--pb-pill-shadow); }
.pb-trig svg { pointer-events: none; }

.pb-items {
  display: flex; align-items: center; gap: 2px; flex: 1 1 0; min-width: 0; height: 100%;
  margin-right: 6px; padding: 0 8px 0 4px; overflow: hidden;
  background: linear-gradient(var(--pb-line), var(--pb-line)) right center / 1px 20px no-repeat;
}

/* ===== Chips ===== */
.pb-chip {
  display: inline-flex; align-items: center; gap: 6px; flex: none;
  height: 36px; max-width: 202px; padding: 0 8px; border: 0; border-radius: 10px;
  background: transparent; color: var(--pb-t1); font: 500 13px/18px var(--pb-font); white-space: nowrap;
  cursor: pointer; user-select: none; -webkit-user-select: none;
  transition: background-color .12s;
}
.pb-chip:hover { background: var(--pb-hover); }
.pb-chip:active { background: var(--pb-press); }
.pb-chip[aria-expanded="true"] { background: var(--pb-sel); box-shadow: inset 0 0 0 1px var(--pb-line); }
.pb-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* Bookmark and folder names are drawn as generated content, not as text nodes, so a page cannot
   find them with window.find() or read them from a selection. See pbLabel in page-bar-menu.js. */
.pb-label[data-t]::before, .pb-mlabel[data-t]::before, .pb-menu-title[data-t]::before,
.pb-acc-name[data-t]::before, .pb-acc-email[data-t]::before, .pb-select-label[data-t]::before { content: attr(data-t); }
.pb-glyph { flex: none; color: var(--pb-fold); }
.pb-chev { flex: none; color: var(--pb-t2); }
.pb-chip svg, .pb-chip img { pointer-events: none; }
.pb-more { max-width: none; margin-left: auto; }
.pb-sep { flex: none; width: 1px; height: 20px; margin: 0 4px; background: var(--pb-line); }
.pb-ico { display: block; }

.pb-ibtn {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  width: 36px; height: 36px; padding: 0; border: 0; border-radius: 10px;
  background: transparent; color: var(--pb-t1); cursor: pointer; transition: background-color .12s;
}
.pb-ibtn:hover { background: var(--pb-hover); }
.pb-ibtn:active { background: var(--pb-press); }
.pb-ibtn[aria-expanded="true"] { background: var(--pb-sel); box-shadow: inset 0 0 0 1px var(--pb-line); }
/* A saved page: the bookmark is filled. */
.pb-ibtn[data-saved] { color: var(--pb-ring); }
.pb-ibtn[data-saved] svg path { fill: currentColor; }

/* ===== Avatar (round picture or initials). The initials are generated content (data-t). ===== */
.pb-av {
  --pb-av: 26px;
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: var(--pb-av); height: var(--pb-av); border-radius: 50%; overflow: hidden;
  background: var(--pb-av-bg, #1d4ed8); color: #fff;
  font-family: var(--pb-font); font-weight: 600; font-size: calc(var(--pb-av) * .36); line-height: 1;
  box-shadow: 0 0 0 1px var(--pb-line); user-select: none; -webkit-user-select: none;
}
.pb-av img { display: block; width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.pb-av[data-t]::before { content: attr(data-t); }

.pb-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none;
  height: 32px; padding: 0 12px; border: 1px solid var(--pb-q-bd); border-radius: 12px;
  background: var(--pb-q-bg); color: var(--pb-t1); font: 600 13px/18px var(--pb-font); white-space: nowrap; cursor: pointer;
  transition: box-shadow .12s;
}
.pb-btn:hover { box-shadow: inset 0 0 0 999px var(--pb-hover); }
.pb-btn:active { box-shadow: inset 0 0 0 999px var(--pb-press); }

/* ===== Site icons ===== */
@keyframes pb-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
@keyframes pb-fav-in { from { opacity: 0; } to { opacity: 1; } }
.pb-fav, .pb-mfav { flex: none; display: block; width: 16px; height: 16px; border-radius: 4px; object-fit: contain; }
.pb-fav.pb-loading, .pb-mfav.pb-loading {
  object-fit: fill;
  background: linear-gradient(100deg, var(--pb-skel) 30%, var(--pb-skel-hi) 50%, var(--pb-skel) 70%);
  background-size: 200% 100%;
  animation: pb-shimmer 1.2s ease-in-out infinite;
}
.pb-fav.pb-in, .pb-mfav.pb-in { animation: pb-fav-in .18s ease-out; }
.pb-letter {
  flex: none; display: block; width: 16px; height: 16px; border-radius: 4px;
  background: var(--pb-skel-hi); color: var(--pb-t1); font: 600 10px/16px var(--pb-font); text-align: center;
}

/* ===== Empty bar ===== */
.pb-empty { display: flex; align-items: center; gap: 8px; min-width: 0; padding-left: 4px; }
.pb-empty-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 400 13px/18px var(--pb-font); color: var(--pb-t2); }

/* ===== Folder, More and options menus ===== */
@keyframes pb-pop { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
.pb-menu {
  position: fixed; top: 0; left: 0; z-index: 2; margin: 0;
  display: flex; flex-direction: column; overflow: hidden;
  width: min(280px, calc(var(--pb-vw) - 16px)); padding: 6px; border-radius: 16px;
  max-height: min(560px, calc(var(--pb-vh) - 78px));
  pointer-events: auto; font: 400 14px/20px var(--pb-font);
  animation: pb-pop .18s var(--pb-ease);
}
.pb-menu-head { display: flex; align-items: center; gap: 8px; flex: none; min-height: 44px; padding: 4px 4px 4px 10px; }
.pb-menu-title {
  flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font: 600 14px/20px var(--pb-font); color: var(--pb-t1);
}
.pb-menu-head .pb-btn { height: 32px; padding: 0 10px; }
.pb-menu-head .pb-ibtn { margin-left: -6px; }
.pb-hr { flex: none; height: 1px; margin: 0 6px 4px; background: var(--pb-line); border: 0; }
.pb-scroll {
  flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
  scrollbar-width: thin; scrollbar-color: var(--pb-line) transparent;
}
.pb-scroll.pb-fade {
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
}
.pb-mi {
  display: flex; align-items: center; gap: 10px; width: 100%; height: 36px; padding: 0 10px; border: 0; border-radius: 10px;
  background: transparent; color: var(--pb-t1); font: 500 14px/20px var(--pb-font); text-align: left; cursor: pointer;
  position: relative; overflow: hidden; transition: background-color .12s;
}
.pb-mi:hover { background: var(--pb-hover); }
.pb-mi:active { background: var(--pb-press); }
.pb-mi:focus-visible { outline: 2px solid var(--pb-ring); outline-offset: -2px; }
.pb-mico { flex: none; color: var(--pb-t2); }
.pb-mfold { color: var(--pb-fold); }
.pb-mlabel { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pb-mchev { flex: none; margin-left: auto; color: var(--pb-t2); }
.pb-menu-note { margin: 0; padding: 4px 10px 8px; font: 400 12.5px/17px var(--pb-font); color: var(--pb-t2); }
.pb-menu-empty { margin: 0; padding: 20px 12px 24px; text-align: center; font: 400 14px/20px var(--pb-font); color: var(--pb-t2); }

/* ===== Google accounts popup (mirrors .acv-* in tab/styles/mail.css) ===== */
.pb-pop { padding: 0; border-radius: 20px; max-height: min(640px, calc(var(--pb-vh) - 78px)); }
.pb-acc { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; width: 100%; color: var(--pb-t1); }
.pb-acc-head { flex: none; display: flex; align-items: flex-start; gap: 12px; padding: 16px 16px 12px; }
.pb-acc-titles { flex: 1 1 auto; min-width: 0; }
.pb-acc-title { margin: 0; font: 600 16px/22px var(--pb-font); letter-spacing: -.01em; color: var(--pb-t1); }
.pb-acc-sub { margin: 0; min-height: 18px; font: 400 13px/18px var(--pb-font); color: var(--pb-t2); }
.pb-btn.pb-acc-add { width: 36px; height: 36px; padding: 0; border-radius: 12px; }
.pb-acc-body { padding: 0 8px 8px; }

.pb-acc-list { list-style: none; margin: 0; padding: 0; }
.pb-acc-row, .pb-acc-skel-row { position: relative; padding: 12px 8px 10px; border-radius: 12px; }
.pb-acc-row { transition: background-color .12s; }
.pb-acc-row:hover { background-color: var(--pb-hover); }
.pb-acc-top { display: flex; align-items: center; gap: 12px; }
.pb-acc-top .pb-av { --pb-av: 36px; }
.pb-acc-info { flex: 1 1 auto; min-width: 0; }
.pb-acc-name, .pb-acc-email { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pb-acc-name { font: 600 14px/20px var(--pb-font); color: var(--pb-t1); }
.pb-acc-email { font: 400 13px/18px var(--pb-font); color: var(--pb-t2); }

.pb-acc-svcs { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; margin-top: 10px; }
.pb-acc-svc {
  display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0; padding: 2px 0;
  border: 0; border-radius: 10px; background: transparent; color: var(--pb-t2); cursor: pointer;
}
.pb-acc-tile {
  display: flex; align-items: center; justify-content: center;
  width: 100%; max-width: 34px; aspect-ratio: 1; border-radius: 10px;
  background: var(--pb-q-bg); box-shadow: inset 0 0 0 1px var(--pb-q-bd);
  transition: box-shadow .12s;
}
.pb-acc-svc:hover .pb-acc-tile { box-shadow: inset 0 0 0 1px var(--pb-q-bd), inset 0 0 0 999px var(--pb-hover); }
.pb-acc-svc:active .pb-acc-tile { box-shadow: inset 0 0 0 1px var(--pb-q-bd), inset 0 0 0 999px var(--pb-press); }
.pb-acc-svc:hover .pb-acc-label { color: var(--pb-t1); }
.pb-acc-ico { display: block; width: 18px; height: 18px; object-fit: contain; border-radius: 4px; pointer-events: none; }
.pb-acc-letter { font: 600 14px/1 var(--pb-font); color: var(--pb-t1); }
.pb-acc-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; font: 500 11.5px/14px var(--pb-font); white-space: nowrap; }

/* Looking, none found, error */
.pb-skel { display: block; border-radius: 8px; background: linear-gradient(100deg, var(--pb-skel) 30%, var(--pb-skel-hi) 50%, var(--pb-skel) 70%); background-size: 200% 100%; animation: pb-shimmer 1.2s ease-in-out infinite; }
.pb-acc-skel-av { width: 36px; height: 36px; border-radius: 50%; flex: none; }
.pb-acc-skel .pb-acc-svc { cursor: default; }
.pb-acc-skel-bar { height: 12px; border-radius: 6px; }
.pb-acc-skel-bar--a { width: 45%; margin: 2px 0 6px; }
.pb-acc-skel-bar--b { width: 70%; }
.pb-acc-skel-tile { width: 100%; max-width: 34px; aspect-ratio: 1; border-radius: 10px; }
.pb-acc-skel-label { width: 70%; height: 8px; margin: 3px 0; border-radius: 4px; }
.pb-acc-panel { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 20px 24px 28px; text-align: center; }
.pb-acc-panel-ico {
  display: flex; align-items: center; justify-content: center; width: 48px; height: 48px; margin-bottom: 8px;
  border-radius: 50%; background: var(--pb-sel); color: var(--pb-t1);
}
.pb-acc-panel-ico--err { background: var(--pb-d-wash); color: var(--pb-d-t); box-shadow: inset 0 0 0 1px var(--pb-d-bd); }
.pb-acc-panel-title { margin: 0; font: 600 16px/22px var(--pb-font); letter-spacing: -.01em; color: var(--pb-t1); }
.pb-acc-panel-text { margin: 0; max-width: 300px; font: 400 14px/20px var(--pb-font); color: var(--pb-t2); }
.pb-acc-panel-btns { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 10px; }
.pb-acc-panel-btns .pb-btn { height: 36px; }
.pb-btn--primary { background: var(--pb-p-bg); color: var(--pb-p-fg); border-color: transparent; }
.pb-btn--primary:hover { background: var(--pb-p-hover); box-shadow: none; }

/* ===== Bookmark bubble (mirrors the g-field look of tab/styles/glass.css) ===== */
.pb-save { display: flex; flex-direction: column; gap: 12px; flex: 1 1 auto; min-height: 0; padding: 16px; overflow-y: auto; color: var(--pb-t1); }
.pb-save-title { margin: 0; font: 600 16px/22px var(--pb-font); letter-spacing: -.01em; color: var(--pb-t1); }
.pb-save-field { display: flex; flex-direction: column; gap: 6px; flex: none; }
.pb-save-label { font: 600 12px/16px var(--pb-font); color: var(--pb-t2); }
.pb-input {
  display: block; width: 100%; height: 40px; margin: 0; padding: 0 12px;
  border: 1px solid var(--pb-field-bd); border-radius: 10px; outline: none;
  background: var(--pb-field); color: var(--pb-t1); font: 400 14px/20px var(--pb-font);
  user-select: text; -webkit-user-select: text; -webkit-user-modify: read-write-plaintext-only;
  transition: border-color .12s, box-shadow .12s;
}
.pb-input:focus { border-color: var(--pb-ring); box-shadow: 0 0 0 3px var(--pb-ring-wash); outline: none; }
.pb-select {
  display: flex; align-items: center; gap: 8px; width: 100%; height: 40px; padding: 0 10px 0 12px;
  border: 1px solid var(--pb-field-bd); border-radius: 10px; background: var(--pb-field); color: var(--pb-t1);
  font: 400 14px/20px var(--pb-font); text-align: left; cursor: pointer;
}
.pb-select:hover { box-shadow: inset 0 0 0 999px var(--pb-hover); }
.pb-select[aria-expanded="true"] { border-color: var(--pb-ring); }
.pb-select-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pb-pick {
  flex: none; max-height: 220px; margin-top: 6px; padding: 4px; border-radius: 12px;
  border: 1px solid var(--pb-q-bd); background: var(--pb-q-bg);
}
.pb-pick-row[aria-selected="true"] { background: var(--pb-sel); }
.pb-save-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex: none; margin-top: 4px; }
.pb-link {
  display: inline-flex; align-items: center; height: 32px; padding: 0 6px; border: 0; border-radius: 8px;
  background: transparent; color: var(--pb-t2); font: 600 13px/18px var(--pb-font); white-space: nowrap; cursor: pointer;
}
.pb-save-foot .pb-link { margin: 0 auto 0 0; }
.pb-link:hover { color: var(--pb-t1); text-decoration: underline; }

/* ===== Toast ===== */
@keyframes pb-toast-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
.pb-toast-box { position: fixed; left: 0; right: 0; bottom: 24px; z-index: 3; display: flex; justify-content: center; pointer-events: none; }
.pb-toast {
  max-width: min(380px, calc(var(--pb-vw) - 32px)); padding: 12px 16px; border-radius: 14px;
  font: 500 14px/20px var(--pb-font); pointer-events: auto; animation: pb-toast-in .2s var(--pb-ease);
}

/* ===== 900 and below: icons only for bookmarks, no chevron on folders ===== */
@media (max-width: 900px) {
  .pb-bm { min-width: 36px; justify-content: center; padding: 0 8px; }
  .pb-bm .pb-label { display: none; }
  .pb-folder .pb-chev { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .pb-trig, .pb-wrap[data-icon] .pb-trig { transform: none; transition: opacity .12s linear, visibility 0s linear .12s; }
  .pb-wrap[data-icon] .pb-trig { transition: opacity .12s linear, visibility 0s; }
  .pb-menu, .pb-toast, .pb-fav.pb-in, .pb-mfav.pb-in { animation: none; }
  .pb-fav.pb-loading, .pb-mfav.pb-loading { animation: none; background: var(--pb-skel-hi); }
  .pb-skel { animation: none; background: var(--pb-skel-hi); }
  .pb-chip, .pb-ibtn, .pb-mi, .pb-btn, .pb-acc-row, .pb-acc-tile, .pb-input { transition: none; }
}

@media print { .pb-wrap { display: none !important; } }
`;
