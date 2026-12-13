#!/usr/bin/env node
// One-time helper the owner runs on their own machine: gets the Chrome Web Store refresh
// token and (optionally) sends the store secrets to GitHub.
//
//   node scripts/cws-auth.mjs [--gh] [--repo owner/name] [--env name] [--no-browser]
//
// 1. Reads CLIENT_ID and CLIENT_SECRET from .cws.env (or CWS_CLIENT_ID / CWS_CLIENT_SECRET
//    in the environment), and asks for whatever is missing.
// 2. Signs you in with Google (browser, loopback on 127.0.0.1, PKCE, state check) for the
//    scope https://www.googleapis.com/auth/chromewebstore.
// 3. Writes REFRESH_TOKEN into .cws.env.
// 4. With --gh, and the GitHub CLI installed and logged in, stores CLIENT_ID, CLIENT_SECRET,
//    REFRESH_TOKEN and EXTENSION_ID as the CWS_* secrets of the GitHub environment (the
//    values go to gh over stdin, never on a command line).
//
// The OAuth client must be of type "Desktop app" (docs/CI.md). No value of a secret or a
// token is ever printed. No dependencies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GH_SECRETS = ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN', 'EXTENSION_ID'];
const WAIT_SECONDS = 300;

function fail(message) {
  console.error(message);
  process.exit(1);
}

// ---- Arguments ----

let useGh = false;
let openBrowser = true;
let repo = 'almasumdev/my-browser-home';
let environment = 'production';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--gh') useGh = true;
  else if (argv[i] === '--no-browser') openBrowser = false;
  else if (argv[i] === '--repo') repo = argv[(i += 1)] ?? '';
  else if (argv[i] === '--env') environment = argv[(i += 1)] ?? '';
  else fail(`unknown argument: ${argv[i]}\nusage: node scripts/cws-auth.mjs [--gh] [--repo owner/name] [--env name] [--no-browser]`);
}
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail('--repo needs owner/name');
if (!/^[\w.-]+$/.test(environment)) fail('--env needs an environment name');

// ---- .cws.env ----

const envFile = process.env.CWS_ENV_FILE ? path.resolve(process.env.CWS_ENV_FILE) : path.join(ROOT, '.cws.env');

function readValue(text, key) {
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}=`);
  const lines = text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => re.test(l));
  let value = lines.at(-1) ?? '';
  value = value.slice(value.indexOf('=') + 1);
  if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
  return value.trim();
}

function loadFile() {
  return fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
}

// Set KEY=value in the file: replace the existing line or append one. Other lines stay.
function writeValue(key, value) {
  const text = loadFile();
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}=`);
  const lines = text === '' ? [] : text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const index = lines.findLastIndex((l) => re.test(l));
  if (index >= 0) lines[index] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  fs.writeFileSync(envFile, lines.join(eol) + eol, { mode: 0o600 });
}

function value(key) {
  return (process.env[`CWS_${key}`] || '').trim() || readValue(loadFile(), key);
}

// ---- Prompt (hidden for secrets) ----

function ask(question, hidden) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    if (!hidden || !stdin.isTTY) {
      stdin.setEncoding('utf8');
      stdin.resume();
      let buffer = '';
      const onData = (chunk) => {
        buffer += chunk;
        const nl = buffer.indexOf('\n');
        if (nl >= 0) {
          stdin.off('data', onData);
          stdin.pause();
          resolve(buffer.slice(0, nl).replace(/\r$/, '').trim());
        }
      };
      stdin.on('data', onData);
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let input = '';
    const onKey = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.off('data', onKey);
          stdin.pause();
          process.stdout.write('\n');
          resolve(input.trim());
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') input = input.slice(0, -1);
        else input += ch;
      }
    };
    stdin.on('data', onKey);
  });
}

// ---- OAuth loopback flow ----

const b64url = (buf) => buf.toString('base64url');

function open(url) {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // The address is printed too, so the owner can open it by hand.
  }
}

const PAGE = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;margin:3rem auto;max-width:32rem"><h1>${title}</h1><p>${body}</p>`;

function waitForCode(server, state) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for the Google sign-in.')), WAIT_SECONDS * 1000);
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/') {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const finish = (status, title, body, outcome) => {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE(title, body));
        clearTimeout(timer);
        outcome();
      };
      if (error) {
        finish(400, 'Sign-in was not completed', 'You can close this tab.', () =>
          reject(new Error(`Google sign-in returned: ${error.replace(/[^\w.-]/g, '').slice(0, 60)}`)));
      } else if (!code || url.searchParams.get('state') !== state) {
        // Not our request (a stray hit or a forged one). Keep waiting for the real one.
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE('Unexpected request', 'Go back to the terminal.'));
      } else {
        finish(200, 'Signed in', 'You can close this tab and go back to the terminal.', () => resolve(code));
      }
    });
  });
}

async function getRefreshToken(clientId, clientSecret) {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const redirectUri = `http://127.0.0.1:${server.address().port}`;
  const verifier = b64url(crypto.randomBytes(64));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(24));
  const authUrl = `${AUTH_URL}?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  })}`;

  const pending = waitForCode(server, state);
  pending.catch(() => {});
  console.log('Opening Google sign-in. Use the account that owns the store item.');
  console.log(`If the browser does not open, open this address yourself:\n${authUrl}\n`);
  if (openBrowser) open(authUrl);

  let code;
  try {
    code = await pending;
  } finally {
    server.close();
    server.closeAllConnections?.();
  }

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  let body = {};
  try {
    body = await res.json();
  } catch {
    // reported below
  }
  if (!res.ok || !body.refresh_token) {
    const why = res.ok
      ? 'Google returned no refresh token. Remove this app at myaccount.google.com/permissions and run it again.'
      : `HTTP ${res.status} ${String(body.error ?? '').replace(/[^\w.-]/g, '')} ${String(body.error_description ?? '').slice(0, 200)}`.trim();
    throw new Error(`Could not exchange the code: ${why}`);
  }
  return body.refresh_token;
}

// ---- GitHub secrets ----

function pushSecrets() {
  const probe = spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' });
  if (probe.error || probe.status !== 0) {
    console.error('Skipped --gh: the GitHub CLI (gh) is missing or not logged in. Run `gh auth login` and repeat with --gh.');
    return false;
  }
  let ok = true;
  for (const key of GH_SECRETS) {
    const secret = value(key);
    const name = `CWS_${key}`;
    if (!secret) {
      console.error(`Skipped ${name}: ${key} is not in ${path.basename(envFile)} yet. Add it and run with --gh again.`);
      ok = false;
      continue;
    }
    const result = spawnSync('gh', ['secret', 'set', name, '--env', environment, '-R', repo], {
      input: secret,
      stdio: ['pipe', 'ignore', 'pipe'],
      encoding: 'utf8',
    });
    if (result.status === 0) {
      console.log(`Set GitHub secret ${name} (${environment}, ${repo}).`);
    } else {
      console.error(`Could not set ${name}: ${(result.stderr || 'gh failed').split('\n')[0].slice(0, 160)}`);
      ok = false;
    }
  }
  return ok;
}

// ---- Main ----

let clientId = value('CLIENT_ID');
let clientSecret = value('CLIENT_SECRET');
let askedAny = false;
if (!clientId) {
  clientId = await ask('OAuth client id: ', false);
  askedAny = true;
}
if (!clientSecret) {
  clientSecret = await ask('OAuth client secret (not shown): ', true);
  askedAny = true;
}
if (!clientId || !clientSecret) fail('A client id and a client secret are needed (docs/CI.md, step 3).');

let refreshToken;
try {
  refreshToken = await getRefreshToken(clientId, clientSecret);
} catch (err) {
  fail(err instanceof Error ? err.message : 'Sign-in failed.');
}

if (askedAny) {
  writeValue('CLIENT_ID', clientId);
  writeValue('CLIENT_SECRET', clientSecret);
}
writeValue('REFRESH_TOKEN', refreshToken);
console.log(`Saved REFRESH_TOKEN in ${path.basename(envFile)} (the file is gitignored).`);

if (useGh) {
  if (!pushSecrets()) process.exitCode = 1;
} else {
  console.log('Next: add the CWS_* secrets to GitHub by hand, or run this again with --gh.');
}
