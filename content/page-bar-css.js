/*
 * Styles of the bar on web pages. One constructable stylesheet, adopted by the closed shadow root.
 * Mirrors tab/styles/tokens.css and bar.css. Change both together.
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
.pb-bar {
  position: fixed; top: 8px; left: 8px; right: 8px; z-index: 1;
  display: flex; align-items: center; gap: 2px; height: 44px; padding: 0 6px; border-radius: 14px;
  pointer-events: auto;
  transform: translateY(-120%); opacity: 0; visibility: hidden;
  transition: transform .18s ease-out, opacity .18s ease-out, visibility 0s linear .18s;
}
.pb-wrap[data-open] .pb-bar {
  transform: none; opacity: 1; visibility: visible;
  transition: transform .18s ease-out, opacity .18s ease-out, visibility 0s;
}

/* The hint while the pointer is in the reveal band, before the bar shows. */
.pb-peek {
  position: fixed; top: 4px; left: 50%; width: 120px; height: 6px; margin-left: -60px; z-index: 0;
  border-radius: 3px; pointer-events: none; opacity: 0; visibility: hidden;
  background: var(--pb-sheen), var(--pb-tint);
  -webkit-backdrop-filter: var(--pb-filter); backdrop-filter: var(--pb-filter);
  border: 1px solid var(--pb-border);
  box-shadow: var(--pb-hi), 0 1px 3px rgba(0, 0, 0, .22);
  transition: opacity .12s ease-out, visibility 0s linear .12s;
}
.pb-wrap[data-peek] .pb-peek {
  opacity: .6; visibility: visible;
  transition: opacity .12s ease-out, visibility 0s;
}
.pb-wrap[data-open] .pb-peek { opacity: 0; visibility: hidden; }

.pb-items {
  display: flex; align-items: center; gap: 2px; flex: 1 1 0; min-width: 0; height: 100%;
  padding: 0 4px; overflow: hidden;
}
.pb-div { flex: none; width: 1px; height: 20px; margin: 0 4px; background: var(--pb-line); }

/* ===== Chips ===== */
.pb-chip {
  display: inline-flex; align-items: center; gap: 6px; flex: none;
  height: 32px; max-width: 202px; padding: 0 8px; border: 0; border-radius: 10px;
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
.pb-label[data-t]::before, .pb-mlabel[data-t]::before, .pb-menu-title[data-t]::before { content: attr(data-t); }
.pb-glyph { flex: none; color: var(--pb-fold); }
.pb-chev { flex: none; color: var(--pb-t2); }
.pb-chip svg, .pb-chip img { pointer-events: none; }
.pb-more { max-width: none; margin-left: auto; }
.pb-sep { flex: none; width: 1px; height: 20px; margin: 0 4px; background: var(--pb-line); }
.pb-ico { display: block; }

.pb-ibtn {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  width: 32px; height: 32px; padding: 0; border: 0; border-radius: 10px;
  background: transparent; color: var(--pb-t1); cursor: pointer; transition: background-color .12s;
}
.pb-ibtn:hover { background: var(--pb-hover); }
.pb-ibtn:active { background: var(--pb-press); }
.pb-ibtn[aria-expanded="true"] { background: var(--pb-sel); box-shadow: inset 0 0 0 1px var(--pb-line); }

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
  max-height: min(560px, calc(var(--pb-vh) - 68px));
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
.pb-menu-empty { margin: 0; padding: 20px 12px 24px; text-align: center; font: 400 14px/20px var(--pb-font); color: var(--pb-t2); }

/* ===== Toast ===== */
@keyframes pb-toast-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
.pb-toast-box { position: fixed; left: 0; right: 0; bottom: 24px; z-index: 3; display: flex; justify-content: center; pointer-events: none; }
.pb-toast {
  max-width: min(380px, calc(var(--pb-vw) - 32px)); padding: 12px 16px; border-radius: 14px;
  font: 500 14px/20px var(--pb-font); pointer-events: auto; animation: pb-toast-in .2s var(--pb-ease);
}

/* ===== 900 and below: icons only for bookmarks, no chevron on folders ===== */
@media (max-width: 900px) {
  .pb-bm { min-width: 32px; justify-content: center; padding: 0 8px; }
  .pb-bm .pb-label { display: none; }
  .pb-folder .pb-chev { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .pb-bar, .pb-wrap[data-open] .pb-bar { transition: none; }
  .pb-peek, .pb-wrap[data-peek] .pb-peek { transition: none; }
  .pb-menu, .pb-toast, .pb-fav.pb-in, .pb-mfav.pb-in { animation: none; }
  .pb-fav.pb-loading, .pb-mfav.pb-loading { animation: none; background: var(--pb-skel-hi); }
  .pb-chip, .pb-ibtn, .pb-mi, .pb-btn { transition: none; }
}

@media print { .pb-wrap { display: none !important; } }
`;
