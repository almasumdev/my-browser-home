#!/usr/bin/env node
/**
 * Builds the Chrome Web Store upload package: dist/my-chrome-tab-<version>.zip
 *
 *   node scripts/build-store-zip.js [--keep-key]
 *
 * Only runtime files go in. The "key" field is removed from the zipped manifest.json
 * (the Web Store rejects it); the repo manifest is never changed. --keep-key keeps it.
 * No npm dependencies. Fails loudly if a referenced file is missing or the package is invalid.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const KEEP_KEY = process.argv.includes('--keep-key');
const MAX_FILE_BYTES = 10 * 1024 * 1024;

// Top-level entries that belong in the package.
const INCLUDE_ROOTS = ['manifest.json', 'background', 'content', 'panel', 'tab', 'icons', 'fonts'];
// Never packaged, wherever they sit under the included roots (docs/, screenshots/, root scripts/ are
// already out because they are not in INCLUDE_ROOTS; tab/scripts/ is runtime code and must stay).
const EXCLUDE_DIRS = new Set(['tests', 'test', 'dist', 'node_modules',
  '.git', '.github', '.claude', '.idea', '.vscode', '.firebase']);
const EXCLUDE_FILE = /(\.md$|\.test\.js$|\.pem$|(^|[\\/])\.env(\..*)?$|^firebase\.json$|^firestore\.rules$|^\.firebaserc$|\.zip$|^Thumbs\.db$|^\.DS_Store$|\.swp$)/i;

function fail(msg) {
  console.error('ERROR: ' + msg);
  process.exit(1);
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walk(absDir, relDir, out) {
  for (const name of fs.readdirSync(absDir).sort()) {
    const abs = path.join(absDir, name);
    const rel = relDir ? relDir + '/' + name : name;
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      if (EXCLUDE_DIRS.has(name)) continue;
      walk(abs, rel, out);
    } else if (st.isFile()) {
      if (EXCLUDE_FILE.test(name) || EXCLUDE_FILE.test(rel)) continue;
      out.push(rel);
    }
  }
}

function collectFiles() {
  const files = [];
  for (const entry of INCLUDE_ROOTS) {
    const abs = path.join(ROOT, entry);
    if (!fs.existsSync(abs)) fail('Required entry missing from repo: ' + entry);
    if (fs.statSync(abs).isDirectory()) walk(abs, entry, files);
    else files.push(entry);
  }
  return files;
}

// ---- Manifest ----

function readManifest() {
  let raw;
  try {
    raw = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  } catch (e) {
    fail('Cannot read manifest.json: ' + e.message);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    fail('manifest.json is not valid JSON: ' + e.message);
  }
}

function manifestPaths(m) {
  const refs = [];
  const add = (p, where) => { if (typeof p === 'string' && p) refs.push({ file: p, where }); };
  (m.content_scripts || []).forEach((cs, i) => {
    (cs.js || []).forEach((p) => add(p, 'content_scripts[' + i + '].js'));
    (cs.css || []).forEach((p) => add(p, 'content_scripts[' + i + '].css'));
  });
  if (m.background) {
    add(m.background.service_worker, 'background.service_worker');
    add(m.background.page, 'background.page');
    (m.background.scripts || []).forEach((p) => add(p, 'background.scripts'));
  }
  if (m.side_panel) add(m.side_panel.default_path, 'side_panel.default_path');
  Object.entries(m.icons || {}).forEach(([k, p]) => add(p, 'icons.' + k));
  if (m.action) {
    add(m.action.default_popup, 'action.default_popup');
    const di = m.action.default_icon;
    if (typeof di === 'string') add(di, 'action.default_icon');
    else Object.entries(di || {}).forEach(([k, p]) => add(p, 'action.default_icon.' + k));
  }
  Object.entries(m.chrome_url_overrides || {}).forEach(([k, p]) => add(p, 'chrome_url_overrides.' + k));
  if (m.options_page) add(m.options_page, 'options_page');
  if (m.options_ui) add(m.options_ui.page, 'options_ui.page');
  (m.web_accessible_resources || []).forEach((w) => {
    (w.resources || []).forEach((p) => { if (!/[*?]/.test(p)) add(p, 'web_accessible_resources'); });
  });
  return refs;
}

// ---- Reference scanning (HTML, importScripts, CSS url()) ----

function isExternal(p) {
  return /^(https?:|data:|blob:|chrome:|chrome-extension:|about:|#|\/\/)/i.test(p);
}

function resolveRef(fromFile, ref) {
  const clean = ref.split('#')[0].split('?')[0];
  if (!clean || isExternal(ref)) return null;
  if (clean.startsWith('/')) return path.posix.normalize(clean.slice(1));
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), clean));
}

function scanReferences(relFile) {
  const text = fs.readFileSync(path.join(ROOT, relFile), 'utf8');
  const found = [];
  const ext = path.extname(relFile).toLowerCase();
  if (ext === '.html') {
    const re = /<(?:script|link|img|source|audio|video|iframe)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
    let m;
    while ((m = re.exec(text))) found.push(m[1]);
  }
  if (ext === '.css') {
    const re = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
    let m;
    while ((m = re.exec(text))) found.push(m[1]);
  }
  if (ext === '.js' && /importScripts\s*\(/.test(text)) {
    const call = /importScripts\s*\(([^)]*)\)/g;
    let c;
    while ((c = call.exec(text))) {
      const str = /["']([^"']+)["']/g;
      let s;
      while ((s = str.exec(c[1]))) found.push(s[1]);
    }
  }
  return found.map((r) => ({ raw: r, file: resolveRef(relFile, r) })).filter((r) => r.file);
}

// ---- Zip writer (store/deflate, no deps) ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Fixed timestamp keeps the zip byte-identical for identical inputs (2026-01-01 00:00).
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    let method = 8;
    let body = zlib.deflateRawSync(e.data, { level: 9 });
    if (body.length >= e.data.length) { method = 0; body = e.data; }

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 names
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(DOS_TIME, 10);
    lh.writeUInt16LE(DOS_DATE, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(DOS_TIME, 12);
    ch.writeUInt16LE(DOS_DATE, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);

    offset += lh.length + name.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

// ---- Main ----

function main() {
  const manifest = readManifest();
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) fail('manifest.json has no "version".');
  if (!/^\d+(\.\d+){0,3}$/.test(manifest.version)) fail('manifest.json version is not a valid Chrome version: ' + manifest.version);
  if (!manifest.name) fail('manifest.json has no "name".');

  const files = collectFiles();
  const inZip = new Set(files);

  // Every path the manifest names must be in the zip.
  const problems = [];
  const norm = (p) => path.posix.normalize(p.replace(/^\.\//, '').replace(/^\//, ''));
  for (const ref of manifestPaths(manifest)) {
    if (!inZip.has(norm(ref.file))) problems.push('manifest ' + ref.where + ' -> ' + ref.file);
  }

  // Follow references from the entry pages, scripts and styles in the package.
  const queue = [];
  const seen = new Set();
  const enqueue = (f) => { if (inZip.has(f) && !seen.has(f)) { seen.add(f); queue.push(f); } };
  for (const ref of manifestPaths(manifest)) enqueue(norm(ref.file));
  files.filter((f) => f.endsWith('.html')).forEach(enqueue);
  while (queue.length) {
    const cur = queue.shift();
    if (!/\.(html|css|js)$/i.test(cur)) continue;
    for (const r of scanReferences(cur)) {
      if (!inZip.has(r.file)) problems.push(cur + ' references ' + r.raw + ' (' + r.file + ')');
      else enqueue(r.file);
    }
  }
  if (problems.length) {
    console.error('Missing files in package:');
    problems.forEach((p) => console.error('  ' + p));
    fail(problems.length + ' referenced file(s) are not in the package.');
  }

  // Size checks.
  const entries = [];
  let total = 0;
  for (const rel of files) {
    let data = fs.readFileSync(path.join(ROOT, rel));
    if (rel === 'manifest.json' && !KEEP_KEY) {
      const copy = Object.assign({}, manifest);
      delete copy.key;
      data = Buffer.from(JSON.stringify(copy, null, 2) + '\n', 'utf8');
    }
    if (data.length > MAX_FILE_BYTES) fail(rel + ' is over 10 MB (' + data.length + ' bytes).');
    total += data.length;
    entries.push({ name: toPosix(rel), data });
  }

  // Manifest goes first, the rest sorted for a repeatable archive.
  entries.sort((a, b) => (a.name === 'manifest.json' ? -1 : b.name === 'manifest.json' ? 1 : a.name < b.name ? -1 : 1));

  const zip = buildZip(entries);
  fs.mkdirSync(DIST, { recursive: true });
  const outName = 'my-chrome-tab-' + manifest.version + '.zip';
  const outPath = path.join(DIST, outName);
  fs.writeFileSync(outPath, zip);

  // Re-check the written manifest.
  const written = JSON.parse(entries[0].data.toString('utf8'));
  if (!KEEP_KEY && 'key' in written) fail('key still present in packaged manifest.');

  const tops = {};
  for (const e of entries) {
    const top = e.name.split('/')[0];
    tops[top] = (tops[top] || 0) + 1;
  }
  console.log('Package:   ' + outPath);
  console.log('Version:   ' + manifest.version);
  console.log('Key field: ' + (KEEP_KEY ? 'kept (--keep-key)' : 'removed from zipped manifest'));
  console.log('Files:     ' + entries.length);
  console.log('Raw size:  ' + total + ' bytes (' + (total / 1048576).toFixed(2) + ' MB)');
  console.log('Zip size:  ' + zip.length + ' bytes (' + (zip.length / 1048576).toFixed(2) + ' MB)');
  console.log('Top-level entries:');
  Object.keys(tops).sort().forEach((t) => console.log('  ' + t + (tops[t] > 1 || t !== 'manifest.json' ? '/ (' + tops[t] + ' files)' : '')));
  console.log('OK: manifest valid, all referenced files present, no file over 10 MB.');
}

main();
