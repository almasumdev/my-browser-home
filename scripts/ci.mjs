#!/usr/bin/env node
// The CI gates, in one place so the workflow and a local run do the same thing.
//
//   node scripts/ci.mjs syntax test version package   pick the ones you want
//   node scripts/ci.mjs all                           every gate
//
//   syntax    node --check over background, content, panel, tab (not tab/vendor) and scripts
//   test      every tab/tests/*.test.js, run with node (exit 0 = pass)
//   version   manifest.json version is a valid Chrome version
//   package   node scripts/build-store-zip.js (fails on a missing or invalid file)
//
// No dependencies. Exit code 1 when any gate fails; every selected gate still runs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYNTAX_DIRS = ['background', 'content', 'panel', 'tab', 'scripts'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);
const SKIP_PATHS = new Set(['tab/vendor']);
const GATES = ['syntax', 'test', 'version', 'package'];

function walk(rel, out) {
  if (SKIP_PATHS.has(rel)) return;
  for (const entry of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
    const next = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(next, out);
    } else if (/\.(m?js)$/.test(entry.name)) {
      out.push(next);
    }
  }
}

function run(args, options = {}) {
  return spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', ...options });
}

function syntax() {
  const files = [];
  for (const dir of SYNTAX_DIRS) if (fs.existsSync(path.join(ROOT, dir))) walk(dir, files);
  const bad = [];
  for (const file of files) {
    const result = run(['--check', file]);
    if (result.status !== 0) bad.push(`${file}\n${(result.stderr || '').trim()}`);
  }
  if (bad.length) {
    console.error(bad.join('\n\n'));
    console.error(`\nSyntax check failed in ${bad.length} of ${files.length} files.`);
    return false;
  }
  console.log(`Syntax OK: ${files.length} files.`);
  return true;
}

function test() {
  const dir = path.join(ROOT, 'tab', 'tests');
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.test.js')).sort();
  if (!files.length) {
    console.error('No tests found in tab/tests.');
    return false;
  }
  const failed = [];
  for (const name of files) {
    const result = run([`tab/tests/${name}`], { timeout: 120000 });
    if (result.status === 0) {
      console.log(`ok    ${name}`);
    } else {
      console.log(`FAIL  ${name}`);
      failed.push(name);
      process.stdout.write(`${result.stdout || ''}${result.stderr || ''}\n`);
    }
  }
  if (failed.length) {
    console.error(`${failed.length} of ${files.length} test files failed.`);
    return false;
  }
  console.log(`Tests OK: ${files.length} files.`);
  return true;
}

// Chrome: 1 to 4 dot-separated integers, each 0 to 65535, no leading zeros, not all zero.
function version() {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  } catch (err) {
    console.error(`Cannot read manifest.json: ${err.message}`);
    return false;
  }
  const v = manifest.version;
  const parts = typeof v === 'string' ? v.split('.') : [];
  const valid =
    parts.length >= 1 &&
    parts.length <= 4 &&
    parts.every((p) => /^(0|[1-9]\d*)$/.test(p) && Number(p) <= 65535) &&
    parts.some((p) => p !== '0');
  if (!valid) {
    console.error(`manifest.json version "${v}" is not a valid Chrome version (use 1 to 4 numbers like 2.3.0).`);
    return false;
  }
  console.log(`Version OK: ${v}`);
  return true;
}

function pack() {
  return run(['scripts/build-store-zip.js'], { stdio: 'inherit' }).status === 0;
}

const handlers = { syntax, test, version, package: pack };
let wanted = process.argv.slice(2);
if (wanted.includes('all')) wanted = GATES;
if (!wanted.length || wanted.some((g) => !handlers[g])) {
  console.error('usage: node scripts/ci.mjs <syntax|test|version|package|all> [...]');
  process.exit(2);
}

let ok = true;
for (const gate of wanted) {
  console.log(`\n== ${gate} ==`);
  if (!handlers[gate]()) ok = false;
}
process.exit(ok ? 0 : 1);
