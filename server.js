// Workspace User Manager: a small local web app that lists, creates, renames
// and deletes Google Workspace users through the Admin SDK Directory API.
// It signs in as a service account with domain-wide delegation and acts
// on behalf of an admin. Several Workspaces (admin accounts) can be added in
// the Admin accounts tab; the page picks one with the X-Account header.

const fs = require('fs');
const path = require('path');
const express = require('express');
const { google } = require('googleapis');

const CONFIG_PATH = path.join(__dirname, 'config.json');
let config = {};
try { if (fs.existsSync(CONFIG_PATH)) config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); }
catch (e) { console.error('config.json is not valid JSON, ignoring it:', e.message); }

// ---------- admin accounts (one per Google Workspace) ----------
// Saved in accounts.json next to this file. Each account has its own admin
// email, domain and service account key. Uploaded keys go in ./keys/.
const ACCOUNTS_PATH = path.join(__dirname, 'accounts.json');
const KEYS_DIR = path.join(__dirname, 'keys');
const DEFAULT_KEY = path.resolve(__dirname, process.env.GOOGLE_KEY_FILE || config.keyFile || './service-account.json');
let store = { accounts: [] };
try { if (fs.existsSync(ACCOUNTS_PATH)) store = JSON.parse(fs.readFileSync(ACCOUNTS_PATH, 'utf8')); }
catch (e) { console.error('Could not read accounts.json:', e.message); }
if (!Array.isArray(store.accounts)) store.accounts = [];
function saveAccounts() {
  const tmp = ACCOUNTS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 1));
  fs.renameSync(tmp, ACCOUNTS_PATH);
}
const looksReal = (e) => e && /@/.test(e) && !/your-domain|yourdomain|example\.com/i.test(e);
// First run after the update: turn config.json into the first account.
if (!store.accounts.length && looksReal(config.adminEmail)) {
  store.accounts.push({ id: 'a' + Date.now().toString(36), label: config.domain || config.adminEmail, adminEmail: config.adminEmail,
    domain: config.domain || config.adminEmail.split('@')[1], extraDomains: config.extraDomains || [], keyFile: '' });
  store.defaultId = store.accounts[0].id;
  saveAccounts();
  console.log('Moved the account from config.json into accounts.json.');
}

function keyPathOf(acct) { return acct.keyFile ? path.resolve(__dirname, acct.keyFile) : DEFAULT_KEY; }
function readKey(acct) {
  const f = keyPathOf(acct);
  if (!fs.existsSync(f)) throw Object.assign(new Error(acct.keyFile ? `Key file missing: ${acct.keyFile}. Upload the key again in Admin accounts.` : 'No service-account.json in the app folder. Put your key there, or upload one for this account in Admin accounts.'), { code: 400 });
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
function keyInfo(acct) {
  try { const k = readKey(acct); return { ok: true, serviceAccount: k.client_email, clientId: k.client_id, projectId: k.project_id, shared: !acct.keyFile }; }
  catch (e) { return { ok: false, error: e.message, shared: !acct.keyFile }; }
}
function validateKey(text) {
  let k;
  try { k = JSON.parse(text); } catch (e) { throw Object.assign(new Error('That file is not valid JSON.'), { code: 400 }); }
  if (k.type !== 'service_account' || !k.client_email || !k.private_key) throw Object.assign(new Error('That is not a service account key (the JSON must have type "service_account", client_email and private_key).'), { code: 400 });
  return k;
}

// Google clients per account, built on first use.
const cache = new Map();
function clientsFor(acct) {
  const key = readKey(acct);
  const sig = acct.id + '|' + acct.adminEmail + '|' + key.private_key_id;
  if (cache.has(sig)) return cache.get(sig);
  const mk = (scope) => google.admin({ version: 'directory_v1', auth: new google.auth.JWT({ email: key.client_email, key: key.private_key, scopes: [scope], subject: acct.adminEmail }) });
  // Users scope is required. The others are optional, each on its own client,
  // so a missing one only turns off its own feature.
  const c = {
    key,
    directory: mk('https://www.googleapis.com/auth/admin.directory.user'),
    domains: mk('https://www.googleapis.com/auth/admin.directory.domain.readonly'),
    orgunits: mk('https://www.googleapis.com/auth/admin.directory.orgunit.readonly'),
    security: mk('https://www.googleapis.com/auth/admin.directory.user.security'),
  };
  cache.set(sig, c);
  return c;
}
const findAcct = (id) => store.accounts.find((a) => a.id === id) || store.accounts.find((a) => a.id === store.defaultId) || store.accounts[0];

// Every scope the app can use, for the Setup guide and its "Check my setup" button.
const SCOPES = [
  { scope: 'https://www.googleapis.com/auth/admin.directory.user', required: true, use: 'List, create, edit, suspend, rename and delete users, aliases, admin role' },
  { scope: 'https://www.googleapis.com/auth/admin.directory.domain.readonly', required: false, use: 'Show all your domains in the domain pickers' },
  { scope: 'https://www.googleapis.com/auth/admin.directory.orgunit.readonly', required: false, use: 'Pick an organizational unit from a list (Manage user)' },
  { scope: 'https://www.googleapis.com/auth/admin.directory.user.security', required: false, use: 'Sign a user out everywhere, backup codes, turn off 2-step verification (Manage user)' },
];

// ---------- creation history (saved in history.json next to this file) ----------
const HISTORY_PATH = path.join(__dirname, 'history.json');
let history = { runs: [] };
try { if (fs.existsSync(HISTORY_PATH)) history = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); } catch (e) { console.error('Could not read history.json, starting a new one.'); }
if (!Array.isArray(history.runs)) history.runs = [];
let saveTimer = null;
function saveHistory() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = HISTORY_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(history, null, 1));
    fs.renameSync(tmp, HISTORY_PATH);
  }, 300);
}
function recordCreation(body, result) {
  const runId = String(body.runId || 'single-' + Date.now());
  let run = history.runs.find((r) => r.id === runId);
  if (!run) {
    run = { id: runId, account: body.accountEmail || '', type: body.runType === 'bulk' ? 'bulk' : 'single', domain: String(body.email).split('@')[1] || '', startedAt: new Date().toISOString(), users: [] };
    history.runs.unshift(run);
  }
  run.users.push({
    email: body.email, firstName: body.firstName, lastName: body.lastName, password: body.password,
    result, at: new Date().toISOString(),
  });
  run.endedAt = new Date().toISOString();
  saveHistory();
}

const app = express();
app.use(express.json());
// Never cache the page, so an update shows up on a normal refresh.
app.use(express.static(path.join(__dirname, 'public'), { etag: false, lastModified: false, setHeaders: (res) => res.set('Cache-Control', 'no-store') }));

function errMessage(err) {
  const d = err.response && err.response.data;
  return (d && (d.error_description || (d.error && d.error.message) || d.error)) || err.message || 'Unknown error';
}
function sendError(res, err) {
  const status = Number.isInteger(err.code) && err.code >= 400 && err.code < 600 ? err.code : 500;
  const message = String(errMessage(err));
  console.error('Google API error:', status, message);
  res.status(status).json({ error: message });
}
const isAdminEmail = (req, e) => String(e).toLowerCase() === String(req.acct.adminEmail).toLowerCase();

const publicAcct = (a) => ({ id: a.id, label: a.label, adminEmail: a.adminEmail, domain: a.domain, extraDomains: a.extraDomains || [], key: keyInfo(a), isDefault: a.id === store.defaultId });
app.get('/api/config', (req, res) => {
  const a = findAcct(req.get('X-Account'));
  res.json({ version: 7, account: a ? publicAcct(a) : null, accounts: store.accounts.map(publicAcct) });
});

// Every other Google call needs an account: chosen by the page with the
// X-Account header, else the default one.
app.use('/api', (req, res, next) => {
  if (/^\/(accounts|history|config)(\/|$)/.test(req.path)) return next();
  req.acct = findAcct(req.get('X-Account'));
  if (!req.acct) return res.status(409).json({ error: 'No admin account yet. Add one in the Admin accounts tab.' });
  try { req.g = clientsFor(req.acct); } catch (err) { return sendError(res, err); }
  next();
});

// ---------- admin accounts API ----------
function cleanAcct(b, existing) {
  const adminEmail = String(b.adminEmail || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail)) throw Object.assign(new Error('The admin email is not valid.'), { code: 400 });
  if (store.accounts.some((a) => a.adminEmail === adminEmail && (!existing || a.id !== existing.id))) throw Object.assign(new Error('That admin account is already added.'), { code: 400 });
  const domain = String(b.domain || '').trim().toLowerCase() || adminEmail.split('@')[1];
  const extraDomains = String(Array.isArray(b.extraDomains) ? b.extraDomains.join(',') : b.extraDomains || '').split(/[\s,]+/).map((d) => d.trim().toLowerCase()).filter(Boolean);
  return { label: String(b.label || '').trim() || domain, adminEmail, domain, extraDomains };
}
function saveUploadedKey(id, text) {
  validateKey(text);
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  const rel = './keys/' + id + '.json';
  fs.writeFileSync(path.join(__dirname, rel), text, { mode: 0o600 });
  return rel;
}
function removeKeyFile(acct) {
  if (acct.keyFile && acct.keyFile.startsWith('./keys/')) { try { fs.unlinkSync(path.join(__dirname, acct.keyFile)); } catch (e) { /* already gone */ } }
}
app.get('/api/accounts', (req, res) => res.json({ accounts: store.accounts.map(publicAcct), sharedKey: keyInfo({}) }));
app.post('/api/accounts', (req, res) => {
  try {
    const b = req.body || {};
    const a = { id: 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...cleanAcct(b), keyFile: '' };
    if (b.keyJson) a.keyFile = saveUploadedKey(a.id, b.keyJson);
    store.accounts.push(a);
    if (!store.defaultId || store.accounts.length === 1) store.defaultId = a.id;
    saveAccounts();
    res.json(publicAcct(a));
  } catch (err) { sendError(res, err); }
});
app.put('/api/accounts/:id', (req, res) => {
  try {
    const a = store.accounts.find((x) => x.id === req.params.id);
    if (!a) return res.status(404).json({ error: 'Account not found' });
    const b = req.body || {};
    Object.assign(a, cleanAcct(b, a));
    if (b.keyJson) a.keyFile = saveUploadedKey(a.id, b.keyJson);
    else if (b.useSharedKey) { removeKeyFile(a); a.keyFile = ''; }
    if (b.makeDefault) store.defaultId = a.id;
    saveAccounts();
    res.json(publicAcct(a));
  } catch (err) { sendError(res, err); }
});
app.delete('/api/accounts/:id', (req, res) => {
  const a = store.accounts.find((x) => x.id === req.params.id);
  if (!a) return res.status(404).json({ error: 'Account not found' });
  removeKeyFile(a);
  store.accounts = store.accounts.filter((x) => x !== a);
  if (store.defaultId === a.id) store.defaultId = store.accounts[0] ? store.accounts[0].id : undefined;
  saveAccounts();
  res.json({ ok: true });
});
app.post('/api/accounts/:id/test', async (req, res) => {
  const a = store.accounts.find((x) => x.id === req.params.id);
  if (!a) return res.status(404).json({ error: 'Account not found' });
  res.json(await checkAccount(a));
});

// Domains of the Workspace account (primary, secondary and aliases).
// Always includes the account's own domain, so the list is never empty.
app.get('/api/domains', async (req, res) => {
  const out = new Map();
  const add = (name, info) => { if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), { name, verified: true, primary: false, alias: false, ...info }); };
  let source = 'google', error = '';
  try {
    const r = await req.g.domains.domains.list({ customer: 'my_customer' });
    for (const d of r.data.domains || []) {
      add(d.domainName, { verified: d.verified !== false, primary: !!d.isPrimary });
      for (const a of d.domainAliases || []) add(a.domainAliasName, { verified: a.verified !== false, alias: true });
    }
  } catch (err) {
    source = 'config';
    error = String(errMessage(err));
    console.error('Could not list domains:', error);
  }
  add(req.acct.domain, { primary: source !== 'google' });
  for (const d of req.acct.extraDomains || []) add(d, {});
  res.json({ source, error, domains: [...out.values()] });
});

app.get('/api/users', async (req, res) => {
  try {
    const users = [];
    let pageToken;
    do {
      const r = await req.g.directory.users.list({ customer: 'my_customer', maxResults: 500, orderBy: 'email', pageToken });
      for (const u of r.data.users || []) {
        users.push({
          id: u.id,
          email: u.primaryEmail,
          name: u.name ? u.name.fullName : '',
          firstName: u.name ? u.name.givenName : '',
          lastName: u.name ? u.name.familyName : '',
          isAdmin: !!u.isAdmin,
          suspended: !!u.suspended,
          suspensionReason: u.suspensionReason || '',
          aliases: u.aliases || [],
          lastLogin: u.lastLoginTime,
          created: u.creationTime,
        });
      }
      pageToken = r.data.nextPageToken;
    } while (pageToken);
    res.json(users);
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/users', async (req, res) => {
  const { firstName, lastName, email, password, changePasswordAtNextLogin } = req.body || {};
  if (!firstName || !lastName || !email || !password) {
    return res.status(400).json({ error: 'First name, last name, email and password are all required.' });
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address is not valid.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  try {
    const r = await req.g.directory.users.insert({
      requestBody: {
        primaryEmail: email,
        name: { givenName: firstName, familyName: lastName },
        password,
        changePasswordAtNextLogin: changePasswordAtNextLogin !== false,
      },
    });
    req.body.accountEmail = req.acct.adminEmail;
    recordCreation(req.body, 'ok');
    res.json({ ok: true, email: r.data.primaryEmail });
  } catch (err) {
    // A taken address is retried with another one in bulk runs, so don't log it as a failure.
    if (!/already exists/i.test(errMessage(err))) recordCreation(req.body, String(errMessage(err)));
    sendError(res, err);
  }
});

const summary = (r) => ({
  id: r.id, account: r.account || '', type: r.type, domain: r.domain, startedAt: r.startedAt, endedAt: r.endedAt,
  created: r.users.filter((u) => u.result === 'ok').length, failed: r.users.filter((u) => u.result !== 'ok').length,
});
app.get('/api/history', (req, res) => res.json(history.runs.map(summary)));
app.get('/api/history/:id', (req, res) => {
  const r = history.runs.find((x) => x.id === req.params.id);
  r ? res.json({ ...summary(r), users: r.users }) : res.status(404).json({ error: 'Not found' });
});
app.delete('/api/history/:id', (req, res) => {
  history.runs = history.runs.filter((x) => x.id !== req.params.id);
  saveHistory();
  res.json({ ok: true });
});

app.delete('/api/users/:email', async (req, res) => {
  if (isAdminEmail(req, req.params.email)) {
    return res.status(400).json({ error: 'Refusing to delete the admin account this app signs in as.' });
  }
  try {
    await req.g.directory.users.delete({ userKey: req.params.email });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/users/:email/unsuspend', async (req, res) => {
  try {
    await req.g.directory.users.update({ userKey: req.params.email, requestBody: { suspended: false } });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

// Change a user's primary email (e.g. move to another domain).
// Google keeps the old address as an alias, so mail to it still arrives.
app.post('/api/users/:email/rename', async (req, res) => {
  const { newEmail, keepOldAlias } = req.body || {};
  if (isAdminEmail(req, req.params.email)) {
    return res.status(400).json({ error: 'Skipping the admin account this app signs in as.' });
  }
  if (!newEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newEmail)) {
    return res.status(400).json({ error: 'The new email address is not valid.' });
  }
  try {
    const r = await req.g.directory.users.update({ userKey: req.params.email, requestBody: { primaryEmail: newEmail } });
    // Google keeps the old address as an alias automatically. Remove it if asked.
    if (keepOldAlias === false) {
      try { await req.g.directory.users.aliases.delete({ userKey: newEmail, alias: req.params.email }); }
      catch (e) { console.error('Could not remove old alias', req.params.email, errMessage(e)); }
    }
    res.json({ ok: true, email: r.data.primaryEmail });
  } catch (err) {
    sendError(res, err);
  }
});

// ---------- Manage account ----------
const userKey = (req) => req.params.email;
const refuseSelf = (req, res, what) => {
  if (!isAdminEmail(req, req.params.email)) return false;
  res.status(400).json({ error: `Refusing to ${what} the admin account this app signs in as.` });
  return true;
};
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (err) { sendError(res, err); } };

// Full details of one user.
app.get('/api/users/:email/details', wrap(async (req, res) => {
  const r = await req.g.directory.users.get({ userKey: userKey(req), projection: 'full' });
  const u = r.data;
  const pick = (arr, f) => ((arr || []).find((x) => x.primary) || (arr || [])[0] || {})[f] || '';
  res.json({
    id: u.id, email: u.primaryEmail,
    firstName: u.name ? u.name.givenName : '', lastName: u.name ? u.name.familyName : '', name: u.name ? u.name.fullName : '',
    isAdmin: !!u.isAdmin, isDelegatedAdmin: !!u.isDelegatedAdmin,
    suspended: !!u.suspended, suspensionReason: u.suspensionReason || '', archived: !!u.archived,
    changePasswordAtNextLogin: !!u.changePasswordAtNextLogin,
    orgUnitPath: u.orgUnitPath || '/',
    aliases: u.aliases || [], nonEditableAliases: u.nonEditableAliases || [],
    recoveryEmail: u.recoveryEmail || '', recoveryPhone: u.recoveryPhone || '',
    phone: pick(u.phones, 'value'), title: pick(u.organizations, 'title'), department: pick(u.organizations, 'department'),
    includeInGlobalAddressList: u.includeInGlobalAddressList !== false,
    isEnrolledIn2Sv: !!u.isEnrolledIn2Sv, isEnforcedIn2Sv: !!u.isEnforcedIn2Sv,
    agreedToTerms: !!u.agreedToTerms, isMailboxSetup: !!u.isMailboxSetup,
    created: u.creationTime, lastLogin: u.lastLoginTime,
    isSelf: isAdminEmail(req, u.primaryEmail),
  });
}));

// Edit profile fields and switches. Only the fields sent are changed.
app.patch('/api/users/:email', wrap(async (req, res) => {
  const b = req.body || {};
  const body = {};
  if (b.firstName !== undefined || b.lastName !== undefined) {
    if (!String(b.firstName || '').trim() || !String(b.lastName || '').trim()) return res.status(400).json({ error: 'First and last name are both required.' });
    body.name = { givenName: String(b.firstName).trim(), familyName: String(b.lastName).trim() };
  }
  if (b.suspended !== undefined) {
    if (b.suspended && refuseSelf(req, res, 'suspend')) return;
    body.suspended = !!b.suspended;
  }
  if (b.changePasswordAtNextLogin !== undefined) body.changePasswordAtNextLogin = !!b.changePasswordAtNextLogin;
  if (b.includeInGlobalAddressList !== undefined) body.includeInGlobalAddressList = !!b.includeInGlobalAddressList;
  if (b.orgUnitPath !== undefined) body.orgUnitPath = String(b.orgUnitPath || '/').trim() || '/';
  if (b.recoveryEmail !== undefined) body.recoveryEmail = String(b.recoveryEmail).trim();
  if (b.recoveryPhone !== undefined) {
    const p = String(b.recoveryPhone).trim();
    if (p && !/^\+[1-9]\d{6,14}$/.test(p)) return res.status(400).json({ error: 'Recovery phone must be in international format, for example +212600000000.' });
    body.recoveryPhone = p;
  }
  if (b.phone !== undefined) body.phones = String(b.phone).trim() ? [{ value: String(b.phone).trim(), type: 'work', primary: true }] : [];
  if (b.title !== undefined || b.department !== undefined) {
    body.organizations = (b.title || b.department) ? [{ title: b.title || '', department: b.department || '', primary: true }] : [];
  }
  if (!Object.keys(body).length) return res.status(400).json({ error: 'Nothing to change.' });
  await req.g.directory.users.update({ userKey: userKey(req), requestBody: body });
  res.json({ ok: true });
}));

app.post('/api/users/:email/password', wrap(async (req, res) => {
  const { password, changePasswordAtNextLogin } = req.body || {};
  if (refuseSelf(req, res, 'change the password of')) return;
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  await req.g.directory.users.update({ userKey: userKey(req), requestBody: { password: String(password), changePasswordAtNextLogin: !!changePasswordAtNextLogin } });
  res.json({ ok: true });
}));

app.post('/api/users/:email/admin', wrap(async (req, res) => {
  if (refuseSelf(req, res, 'change the admin role of')) return;
  await req.g.directory.users.makeAdmin({ userKey: userKey(req), requestBody: { status: !!(req.body || {}).admin } });
  res.json({ ok: true });
}));

app.post('/api/users/:email/aliases', wrap(async (req, res) => {
  const alias = String((req.body || {}).alias || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alias)) return res.status(400).json({ error: 'The alias must be a full email address.' });
  await req.g.directory.users.aliases.insert({ userKey: userKey(req), requestBody: { alias } });
  res.json({ ok: true });
}));
app.delete('/api/users/:email/aliases/:alias', wrap(async (req, res) => {
  await req.g.directory.users.aliases.delete({ userKey: userKey(req), alias: req.params.alias });
  res.json({ ok: true });
}));

// Org units (optional scope). Falls back to typing the path by hand.
app.get('/api/orgunits', async (req, res) => {
  try {
    const r = await req.g.orgunits.orgunits.list({ customerId: 'my_customer', type: 'all' });
    const units = (r.data.organizationUnits || []).map((o) => o.orgUnitPath).sort();
    res.json({ source: 'google', units: ['/', ...units.filter((x) => x !== '/')] });
  } catch (err) {
    res.json({ source: 'none', error: String(errMessage(err)), units: [] });
  }
});

// Security actions (optional scope admin.directory.user.security).
app.post('/api/users/:email/signout', wrap(async (req, res) => {
  if (refuseSelf(req, res, 'sign out')) return;
  await req.g.security.users.signOut({ userKey: userKey(req) });
  res.json({ ok: true });
}));
app.get('/api/users/:email/backup-codes', wrap(async (req, res) => {
  const r = await req.g.security.verificationCodes.list({ userKey: userKey(req) });
  res.json({ codes: (r.data.items || []).map((c) => c.verificationCode) });
}));
app.post('/api/users/:email/backup-codes', wrap(async (req, res) => {
  await req.g.security.verificationCodes.generate({ userKey: userKey(req) });
  const r = await req.g.security.verificationCodes.list({ userKey: userKey(req) });
  res.json({ codes: (r.data.items || []).map((c) => c.verificationCode) });
}));
app.post('/api/users/:email/2sv-off', wrap(async (req, res) => {
  if (refuseSelf(req, res, 'turn off 2-step verification for')) return;
  await req.g.security.twoStepVerification.turnOff({ userKey: userKey(req) });
  res.json({ ok: true });
}));

// ---------- Setup guide: check which scopes domain-wide delegation allows ----------
async function checkAccount(acct) {
  let key;
  try { key = readKey(acct); } catch (e) { return { adminEmail: acct.adminEmail, keyError: e.message, scopes: [], api: { ok: false, error: e.message } }; }
  const results = [];
  for (const s of SCOPES) {
    const auth = new google.auth.JWT({ email: key.client_email, key: key.private_key, scopes: [s.scope], subject: acct.adminEmail });
    try { await auth.authorize(); results.push({ ...s, ok: true }); }
    catch (err) { results.push({ ...s, ok: false, error: String(errMessage(err)) }); }
  }
  // A real call proves the Admin SDK API is enabled and the admin has rights.
  let api = { ok: true };
  try { await clientsFor(acct).directory.users.list({ customer: 'my_customer', maxResults: 1 }); }
  catch (err) { api = { ok: false, error: String(errMessage(err)) }; }
  return { adminEmail: acct.adminEmail, clientId: key.client_id || '', serviceAccount: key.client_email || '', projectId: key.project_id || '', scopes: results, api };
}
app.get('/api/setup-check', async (req, res) => res.json(await checkAccount(req.acct)));

// Start on the configured port. If it is taken (for example by an older copy
// of this app that is still running), use the next free port instead.
const basePort = Number(config.port) || 3000;
function start(port, triesLeft) {
  const server = app.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}`;
    console.log(`Workspace User Manager is running: open ${url}`);
    if (port !== basePort) console.log(`(Port ${basePort} was busy, probably an old copy of the app, so this one uses ${port}.)`);
    console.log(store.accounts.length ? `Admin accounts: ${store.accounts.map((a) => a.adminEmail).join(', ')}` : 'No admin account yet: add one in the Admin accounts tab.');
    console.log('Keep this window open while you use the app. Close it to stop the app.');
    if (process.env.OPEN_BROWSER && process.platform === 'darwin') require('child_process').exec(`open ${url}`);
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && triesLeft > 0) return start(port + 1, triesLeft - 1);
    console.error(err.code === 'EADDRINUSE' ? `No free port found from ${basePort}.` : err);
    process.exit(1);
  });
}
start(basePort, 20);
