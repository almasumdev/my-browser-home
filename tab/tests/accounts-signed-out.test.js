const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

// Minimal HTML tree: tag, classes, attrs, children, text. Enough for the account chooser rows.
function parseHtml(html) {
  const root = makeNode('#root', {});
  const stack = [root];
  const re = /<(\/?)([a-zA-Z0-9]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) { top.texts.push(m[5]); continue; }
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    const attrs = {};
    m[3].replace(/([a-zA-Z-]+)\s*=\s*"([^"]*)"/g, function (all, k, v) { attrs[k] = v; return all; });
    const node = makeNode(m[2].toLowerCase(), attrs);
    top.children.push(node);
    if (!m[4] && node.tag !== 'img') stack.push(node);
  }
  return root;
}

function makeNode(tag, attrs) {
  const node = {
    tag, attrs, children: [], texts: [],
    get textContent() { return this.texts.join('') + this.children.map(function (c) { return c.textContent; }).join(''); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    querySelectorAll(selector) {
      const out = [];
      (function walk(n) {
        n.children.forEach(function (c) { if (matches(c, selector)) out.push(c); walk(c); });
      })(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  };
  return node;
}

function matches(node, selector) {
  if (selector === '*') return true;
  if (selector.charAt(0) !== '.') return node.tag === selector;
  const have = (node.attrs.class || '').split(/\s+/);
  return selector.split('.').filter(Boolean).every(function (c) { return have.indexOf(c) !== -1; });
}

function row(name, email, extra) {
  return '<div class="VV3oRb YZVTmd SmR8" data-authuser="0"><img src="https://lh3.googleusercontent.com/a">' +
    '<div class="pGzURd">' + name + '</div><div class="yAlK0b" data-email="' + email + '">' + email + '</div>' +
    (extra || '') + '</div>';
}
const OTHER = '<div class="VV3oRb YZVTmd SmR8"><div class="x">Use another account</div></div>';

function load(html, stored) {
  const saves = [];
  let store = stored;
  class FakeDOMParser { parseFromString() { return parseHtml(html); } }
  const context = {
    console, Array, Object, Promise, String, RegExp, URL,
    fetch: async function () { return { ok: true, text: async function () { return html; } }; },
    DOMParser: FakeDOMParser,
    FileReader: function () {},
    localStorage: { getItem() { return null; }, setItem() {} },
    chrome: {
      storage: {
        local: {
          get(key, cb) { cb(store === undefined ? {} : { mailShortcuts: store }); },
          set(obj, cb) { store = obj.mailShortcuts; saves.push(obj.mailShortcuts); cb(); }
        }
      }
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('tab/accounts-services.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('tab/accounts-core.js', 'utf8'), context);
  return { context, saves, get store() { return store; } };
}

(async function () {
  const stored = [
    { name: 'Gone', email: 'gone@example.com', image: '' },
    { name: 'Keep', email: 'keep@example.com', image: '' }
  ];

  // Helper on its own.
  const h = load('', undefined).context;
  const doc = (html) => parseHtml(html).children[0];
  assert('helper: .lrLKwc marks a row signed out', h.isSignedOutRow(doc(row('A', 'a@x.com', '<div class="lrLKwc">Signed out</div>'))) === true);
  assert('helper: plain row is signed in', h.isSignedOutRow(doc(row('A', 'a@x.com'))) === false);
  assert('helper: text fallback without the class', h.isSignedOutRow(doc(row('A', 'a@x.com', '<span class="zzz">  Signed out </span>'))) === true);
  assert('helper: session expired text', h.isSignedOutRow(doc(row('A', 'a@x.com', '<span>Session expired</span>'))) === true);
  assert('helper: verify it’s you text', h.isSignedOutRow(doc(row('A', 'a@x.com', '<span>Verify it’s you</span>'))) === true);
  assert('helper: a name that only contains the words is kept', h.isSignedOutRow(doc(row('Signed out Sam', 'sam@x.com'))) === false);
  assert('helper: null is not signed out', h.isSignedOutRow(null) === false);

  // Mixed page: signed out account is dropped, order of stored accounts is kept.
  let t = load(row('Keep', 'keep@example.com') + row('Gone', 'gone@example.com', '<div class="lrLKwc">Signed out</div>') +
    row('New', 'new@example.com') + OTHER, stored);
  let r = await t.context.scanAccounts();
  assert('mixed: status ok', r.status === 'ok');
  assert('mixed: only signed in accounts', r.accounts.map(a => a.email).join() === 'keep@example.com,new@example.com');
  assert('mixed: stale stored account removed from storage', t.store.length === 2 && t.store.every(a => a.email !== 'gone@example.com'));

  // Everything signed out: empty list is saved.
  t = load(row('Keep', 'keep@example.com', '<div class="lrLKwc">Signed out</div>') +
    row('Gone', 'gone@example.com', '<div class="lrLKwc">Signed out</div>') + OTHER, stored);
  r = await t.context.scanAccounts();
  assert('all signed out: status ok with empty list', r.status === 'ok' && r.accounts.length === 0);
  assert('all signed out: storage cleared', Array.isArray(t.store) && t.store.length === 0 && t.saves.length === 1);

  // No account rows at all (layout change): storage untouched.
  t = load(OTHER, stored);
  r = await t.context.scanAccounts();
  assert('no rows: status none, stored list returned', r.status === 'none' && r.accounts.length === 2);
  assert('no rows: storage untouched', t.saves.length === 0);

  console.log('All accounts-signed-out tests passed');
})().catch(function (e) { console.error(e); process.exit(1); });
