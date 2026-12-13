#!/usr/bin/env node
// Chrome Web Store client (Chrome Web Store API v2, plain fetch, no dependencies).
// Used by scripts/release-extension.sh, the release workflow and by hand.
//
//   node scripts/cws.mjs status [--want <version>] [--raw]
//   node scripts/cws.mjs upload --zip <file> --want <version>
//   node scripts/cws.mjs publish
//
// status reads the store's view of the item and, with --want, decides what a release of
// that version should do:
//
//   skip     the store already has exactly that version, live or in review
//   wait     an older version is in review, or an upload is still being processed
//   staged   a version is approved and staged; publish it from the dashboard first
//   blocked  a person has to act: the manifest version is older than the store's, the
//            wanted version was rejected or never submitted, or an upload of it was made
//            earlier and never submitted (CWS_PENDING_UPLOAD=1, see below)
//   upload   nothing blocks it (this includes an item that was never published)
//
// It prints decision=, reason= and version= lines and appends them to $GITHUB_OUTPUT when
// that is set. When the store cannot be read it exits 1 (fail closed: no upload on a guess).
//
// The store only reports the published and the submitted revision. An uploaded draft that
// was never submitted is invisible to it. So the caller records an upload that was not
// followed by a successful submit (the release workflow tags the commit ext-pending-v<version>)
// and passes CWS_PENDING_UPLOAD=1 to status; that blocks another upload of the same version.
//
// upload reads the version from the zip's manifest.json first and refuses a zip that is not
// --want. It then sends the raw zip, waits (bounded) until the store has processed it and
// shows the store's error details when it did not accept it. It retries only when an
// earlier version is in review. publish submits the uploaded version for review. The
// audience is whatever the item's visibility is set to in the developer dashboard (trusted
// testers now). If the listing is ever switched to public, the same call publishes to all.
//
// Credentials: CWS_EXTENSION_ID, CWS_PUBLISHER_ID, CWS_CLIENT_ID, CWS_CLIENT_SECRET and
// CWS_REFRESH_TOKEN from the environment (CI), otherwise the same five without the CWS_
// prefix from a file: $CWS_ENV_FILE or .cws.env in the repo root (gitignored). A value in
// the environment wins over the file; the file is only read when something is missing.
// Values are never printed.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://chromewebstore.googleapis.com';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const KEYS = ['EXTENSION_ID', 'PUBLISHER_ID', 'CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN'];

const UPLOAD_ATTEMPTS = 5;
const retryEnv = Number.parseInt(process.env.CWS_RETRY_SECONDS ?? '', 10);
const UPLOAD_RETRY_SECONDS = Number.isFinite(retryEnv) && retryEnv >= 0 ? retryEnv : 120;
const PROCESS_POLLS = 30;
const pollEnv = Number.parseInt(process.env.CWS_POLL_SECONDS ?? '', 10);
const PROCESS_POLL_SECONDS = Number.isFinite(pollEnv) && pollEnv >= 0 ? pollEnv : 10;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

// ---- Credentials ----

// One KEY=value line from the file, without running anything. Last match wins, a leading
// "export " and CR line endings are dropped, one pair of quotes is stripped.
function readEnvFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  const values = {};
  for (const key of KEYS) {
    const re = new RegExp(`^\\s*(?:export\\s+)?${key}=`);
    const lines = text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => re.test(l));
    let value = lines.at(-1) ?? '';
    value = value.slice(value.indexOf('=') + 1);
    if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
    values[key] = value.trim();
  }
  return values;
}

function loadCreds() {
  const file = process.env.CWS_ENV_FILE
    ? path.resolve(process.env.CWS_ENV_FILE)
    : path.join(ROOT, '.cws.env');
  const creds = {};
  const missing = [];
  for (const key of KEYS) {
    creds[key] = (process.env[`CWS_${key}`] || '').trim();
    if (!creds[key]) missing.push(key);
  }
  if (missing.length && fs.existsSync(file)) {
    const fromFile = readEnvFile(file);
    for (const key of missing) creds[key] = fromFile[key] || '';
  }
  const still = KEYS.filter((key) => !creds[key]);
  if (still.length) {
    fail(
      `Missing store credentials: ${still.join(', ')}.\n` +
        `Set CWS_<NAME> environment variables, or put them in ${path.relative(process.cwd(), file) || file} ` +
        `(${KEYS.join(', ')}). See docs/CI.md.`,
    );
  }
  return creds;
}

// ---- HTTP ----

// A short, safe description of a failed response: the API's own message, never a request.
function describe(status, text) {
  let message = '';
  try {
    const body = JSON.parse(text);
    message = body?.error?.message || body?.error_description || body?.error || '';
    if (typeof message !== 'string') message = JSON.stringify(message);
  } catch {
    message = '';
  }
  message = (message || text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  return `HTTP ${status}${message ? `: ${message}` : ''}`;
}

async function accessToken(creds) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.CLIENT_ID,
      client_secret: creds.CLIENT_SECRET,
      refresh_token: creds.REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const text = await res.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    // handled below
  }
  if (!res.ok || !body.access_token) {
    const hint =
      body.error === 'invalid_grant'
        ? ' The refresh token was revoked or expired. Make a new one (docs/CI.md, step 4).'
        : '';
    fail(`Could not get a store access token (${describe(res.status, text)}).${hint}`);
  }
  return body.access_token;
}

function itemPath(creds) {
  return `publishers/${encodeURIComponent(creds.PUBLISHER_ID)}/items/${encodeURIComponent(creds.EXTENSION_ID)}`;
}

async function fetchStatus(token, creds) {
  const res = await fetch(`${API}/v2/${itemPath(creds)}:fetchStatus`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(describe(res.status, text));
  return JSON.parse(text);
}

// ---- Status and the release decision ----

// Numeric dotted compare: 0.10.0 > 0.9.0. Returns a negative, zero or positive number.
function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const IN_PROGRESS = ['IN_PROGRESS', 'UPLOAD_IN_PROGRESS'];

// published: version string or ''. submitted: { version, state }. uploadState: the store's
// lastAsyncUploadState. pending: an earlier upload of `want` was never submitted.
export function decide(want, published, submitted, uploadState = '', pending = false) {
  if (IN_PROGRESS.includes(uploadState)) {
    return ['wait', 'The store is still processing an earlier upload. Try again later.'];
  }

  // The store already has exactly this version.
  if (published && compareVersions(want, published) === 0) {
    return ['skip', `v${want} is already live`];
  }
  if (submitted.version && compareVersions(want, submitted.version) === 0) {
    if (['PUBLISHED', 'PUBLISHED_TO_TESTERS'].includes(submitted.state)) {
      return ['skip', `v${want} is already live`];
    }
    if (submitted.state === 'PENDING_REVIEW') return ['skip', `v${want} is already in review`];
    if (submitted.state === 'STAGED') {
      return ['staged', `v${want} is approved and staged. Publish it from the Chrome Web Store dashboard (or run node scripts/cws.mjs publish).`];
    }
    if (['REJECTED', 'CANCELLED'].includes(submitted.state)) {
      return ['blocked', `v${want} was ${submitted.state.toLowerCase()} by the store. Open the Chrome Web Store dashboard to see why. Do not bump the version.`];
    }
    return ['blocked', `v${want} is in the store but was not submitted. Open the Chrome Web Store dashboard and press Submit for review.`];
  }

  // Older than something the store has: bumping is the only way forward.
  const newest = [published, submitted.version].filter(Boolean).sort(compareVersions).at(-1);
  if (newest && compareVersions(want, newest) < 0) {
    return ['blocked', `The manifest version v${want} is older than the store version v${newest}. Bump the version in manifest.json.`];
  }

  // A different, older version is waiting on the store.
  if (submitted.version && submitted.state === 'PENDING_REVIEW') {
    return ['wait', `v${submitted.version} is in review. v${want} uploads after it clears.`];
  }
  if (submitted.version && submitted.state === 'STAGED') {
    return ['staged', `v${submitted.version} is approved and staged. Publish it from the Chrome Web Store dashboard before v${want} can go up.`];
  }

  // The store cannot show an uploaded draft. A recorded upload that was never submitted
  // is not uploaded a second time on a guess.
  if (pending) {
    return ['blocked', `v${want} was uploaded earlier but never submitted. Open the Chrome Web Store dashboard and press Submit for review. If you removed that upload, delete the ext-pending-v${want} tag to allow a new one.`];
  }

  return ['upload', published || submitted.version ? `v${want} is not in the store yet` : `v${want} is the first version for this item`];
}

async function status(args) {
  let want = '';
  let raw = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--want') want = args[(i += 1)] ?? '';
    else if (args[i] === '--raw') raw = true;
    else fail(`unknown argument: ${args[i]}`);
  }
  if (args.includes('--want') && !want) fail('--want needs a version');

  const creds = loadCreds();
  const token = await accessToken(creds);
  let response;
  try {
    response = await fetchStatus(token, creds);
  } catch (err) {
    fail(`Could not read the store status: ${err instanceof Error ? err.message : 'request failed'}`);
  }
  if (raw) console.log(JSON.stringify(response, null, 2));

  // An item that was never published has neither revision. That is readable, not an error.
  if (!response || !(response.itemId || response.name)) fail('Could not read the store status (no item in the answer).');
  if (response.takenDown) fail('The store reports this item as taken down. Open the Chrome Web Store dashboard.');

  const published = response.publishedItemRevisionStatus?.distributionChannels?.[0]?.crxVersion ?? '';
  const submittedStatus = response.submittedItemRevisionStatus;
  const submitted = {
    state: submittedStatus?.state ?? '',
    version: submittedStatus?.distributionChannels?.[0]?.crxVersion ?? '',
  };
  const uploadState = response.lastAsyncUploadState ?? '';

  console.log(`published=${published || 'none'}`);
  console.log(`submitted=${submitted.version || 'none'}${submitted.state ? ` (${submitted.state})` : ''}`);
  console.log(`last_upload=${uploadState || 'none'}`);

  if (want) {
    const pending = ['1', 'true'].includes(String(process.env.CWS_PENDING_UPLOAD ?? '').toLowerCase());
    const [decision, reason] = decide(want, published, submitted, uploadState, pending);
    const lines = [`decision=${decision}`, `reason=${reason}`, `version=${want}`];
    console.log(lines.join('\n'));
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  }
}

// ---- Upload and publish ----

// The version in the zip's manifest.json, read from the zip itself (central directory,
// then the file's own bytes). No dependencies.
export function zipManifestVersion(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('The file is not a zip.');
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('The zip directory is damaged.');
    const method = buf.readUInt16LE(offset + 10);
    const size = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const local = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    if (name === 'manifest.json') {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('The zip is damaged.');
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method !== 0 && method !== 8) throw new Error('The zip uses an unsupported compression.');
      const text = (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
      return JSON.parse(text).version;
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('No manifest.json at the top of the zip.');
}

// The store's own words for a refused upload: itemError entries, never anything we sent.
function itemErrors(body) {
  const list = body?.itemError ?? body?.itemErrors ?? [];
  return (Array.isArray(list) ? list : [list])
    .map((e) => {
      if (!e || typeof e !== 'object') return String(e ?? '');
      const code = e.error_code ?? e.errorCode ?? e.code ?? '';
      const detail = e.error_detail ?? e.errorDetail ?? e.detail ?? e.message ?? '';
      return `${code}${code && detail ? ': ' : ''}${detail}`;
    })
    .filter(Boolean)
    .join('; ')
    .replace(/\s+/g, ' ')
    .slice(0, 400);
}

// The documented "an earlier version is in review" refusal, nothing else.
const IN_REVIEW = /ITEM_NOT_UPDATABLE|ITEM_PENDING_REVIEW|pending review/i;

class NotUpdatable extends Error {}

async function uploadOnce(token, creds, zip, want) {
  const res = await fetch(`${API}/upload/v2/${itemPath(creds)}:upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' },
    body: zip,
  });
  const text = await res.text();
  if (!res.ok) {
    if (IN_REVIEW.test(text)) throw new NotUpdatable(describe(res.status, text));
    throw new Error(`${describe(res.status, text)}. Check the Chrome Web Store dashboard.`);
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('The store answered the upload with something unreadable. Check the Chrome Web Store dashboard.');
  }
  let state = body.uploadState ?? '';
  const details = itemErrors(body);

  // Processing can finish after the call returns. Wait, bounded, and never publish on a
  // state that has not settled.
  for (let i = 0; i < PROCESS_POLLS && IN_PROGRESS.includes(state); i += 1) {
    await sleep(PROCESS_POLL_SECONDS);
    state = (await fetchStatus(token, creds)).lastAsyncUploadState ?? '';
  }
  if (IN_PROGRESS.includes(state)) {
    throw new Error('The store is still processing the upload. Not submitting. Check the Chrome Web Store dashboard.');
  }
  if (state !== 'SUCCEEDED') {
    if (IN_REVIEW.test(details)) throw new NotUpdatable(details);
    throw new Error(`The store did not accept the upload (state ${state || 'unknown'})${details ? `: ${details}` : ''}. Check the Chrome Web Store dashboard.`);
  }
  if (body.crxVersion && compareVersions(body.crxVersion, want) !== 0) {
    throw new Error(`The store read version ${body.crxVersion} from the zip, expected ${want}. Not submitting.`);
  }
  console.log(`Uploaded v${want}.`);
}

async function upload(args) {
  let zipPath = '';
  let want = '';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--zip') zipPath = args[(i += 1)] ?? '';
    else if (args[i] === '--want') want = args[(i += 1)] ?? '';
    else fail(`unknown argument: ${args[i]}`);
  }
  if (!zipPath || !fs.existsSync(zipPath)) fail('upload needs --zip <existing file>');
  if (!want) fail('upload needs --want <version>');
  const zip = fs.readFileSync(zipPath);

  // The zip must be the version the release decided on, whatever the store says later.
  let inZip;
  try {
    inZip = zipManifestVersion(zip);
  } catch (err) {
    fail(`Cannot read the version from ${path.basename(zipPath)}: ${err instanceof Error ? err.message : 'unreadable'}`);
  }
  if (typeof inZip !== 'string' || compareVersions(inZip, want) !== 0) {
    fail(`The zip contains version ${inZip ?? 'none'}, expected ${want}. Not uploading.`);
  }

  const creds = loadCreds();
  const token = await accessToken(creds);
  // The store holds one pending version per item. An upload while an earlier one is in
  // review is refused, so wait out a review that is just finishing, then stop. Do not
  // bump the version: the changes would ship under a number the store never received.
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
    try {
      await uploadOnce(token, creds, zip, want);
      return;
    } catch (err) {
      if (!(err instanceof NotUpdatable)) fail(`Upload failed. ${err instanceof Error ? err.message : ''}`);
      if (attempt === UPLOAD_ATTEMPTS) {
        fail(`The upload was NOT accepted: an earlier version is still in review (${err.message}). Run it again once the review clears. Do not bump the version.`);
      }
      console.log(`An earlier version is still in review. Retrying in ${UPLOAD_RETRY_SECONDS}s (${attempt}/${UPLOAD_ATTEMPTS}).`);
      await sleep(UPLOAD_RETRY_SECONDS);
    }
  }
}

async function publish() {
  const creds = loadCreds();
  const token = await accessToken(creds);
  const res = await fetch(`${API}/v2/${itemPath(creds)}:publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }),
  });
  const text = await res.text();
  const notSubmitted = 'The upload was NOT submitted: open the Chrome Web Store dashboard and press Submit for review. It is not uploaded again automatically.';
  if (!res.ok) fail(`Submitting for review failed (${describe(res.status, text)}). ${notSubmitted}`);
  let state = '';
  try {
    state = JSON.parse(text).state ?? '';
  } catch {
    // handled below
  }
  if (!['PENDING_REVIEW', 'STAGED', 'PUBLISHED', 'PUBLISHED_TO_TESTERS'].includes(state)) {
    fail(`The store did not take it for review (state ${state || 'unknown'}). ${notSubmitted}`);
  }
  console.log(`Submitted (${state}).`);
}

// ---- Main ----

const [command, ...rest] = process.argv.slice(2);
const commands = { status, upload, publish };
// Only run as a command, so tests can import decide() and zipManifestVersion().
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!commands[command]) {
    fail('usage: node scripts/cws.mjs status [--want <version>] [--raw] | upload --zip <file> --want <version> | publish');
  }
  try {
    await commands[command](rest);
  } catch (err) {
    fail(err instanceof Error ? err.message : 'Request failed');
  }
}
