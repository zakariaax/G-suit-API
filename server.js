// Workspace User Manager: a small local web app that lists, creates, renames
// and deletes Google Workspace users through the Admin SDK Directory API.
// It signs in as a service account with domain-wide delegation and acts
// on behalf of the admin email set in config.json.

const fs = require('fs');
const path = require('path');
const express = require('express');
const { google } = require('googleapis');

const CONFIG_PATH = path.join(__dirname, 'config.json');
if (!fs.existsSync(CONFIG_PATH)) {
  console.error('Missing config.json. Copy config.example.json to config.json and fill it in.');
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

const keyFile = path.resolve(__dirname, process.env.GOOGLE_KEY_FILE || config.keyFile || './service-account.json');
if (!fs.existsSync(keyFile)) {
  console.error(`Service account key not found at: ${keyFile}`);
  console.error('Put your downloaded JSON key there (name it service-account.json), or set keyFile in config.json.');
  process.exit(1);
}
const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));

function client(scope) {
  const auth = new google.auth.JWT({
    email: key.client_email,
    key: key.private_key,
    scopes: [scope],
    subject: config.adminEmail,
  });
  return google.admin({ version: 'directory_v1', auth });
}
// Users scope (required). The domains scope is optional and kept on its own
// client: if it isn't authorized in domain-wide delegation, only the domain
// list falls back to config.json, and everything else keeps working.
const directory = client('https://www.googleapis.com/auth/admin.directory.user');
const domainsDirectory = client('https://www.googleapis.com/auth/admin.directory.domain.readonly');
// Optional scopes used by the Manage account tab. Each has its own client so a
// missing one only disables its own feature.
const orgunitsDirectory = client('https://www.googleapis.com/auth/admin.directory.orgunit.readonly');
const securityDirectory = client('https://www.googleapis.com/auth/admin.directory.user.security');

// Every scope the app can use, for the Setup guide and its "Check my setup" button.
const SCOPES = [
  { scope: 'https://www.googleapis.com/auth/admin.directory.user', required: true, use: 'List, create, edit, suspend, rename and delete users, aliases, admin role' },
  { scope: 'https://www.googleapis.com/auth/admin.directory.domain.readonly', required: false, use: 'Show all your domains in the domain pickers' },
  { scope: 'https://www.googleapis.com/auth/admin.directory.orgunit.readonly', required: false, use: 'Pick an organizational unit from a list (Manage account)' },
  { scope: 'https://www.googleapis.com/auth/admin.directory.user.security', required: false, use: 'Sign a user out everywhere, backup codes, turn off 2-step verification (Manage account)' },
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
    run = { id: runId, type: body.runType === 'bulk' ? 'bulk' : 'single', domain: String(body.email).split('@')[1] || '', startedAt: new Date().toISOString(), users: [] };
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
const isAdminEmail = (e) => String(e).toLowerCase() === String(config.adminEmail).toLowerCase();

app.get('/api/config', (req, res) => {
  res.json({ domain: config.domain, adminEmail: config.adminEmail, clientId: key.client_id || '', serviceAccount: key.client_email || '', projectId: key.project_id || '', version: 6 });
});

// Domains of the Workspace account (primary, secondary and aliases).
// Always includes the domain from config.json, so the list is never empty.
app.get('/api/domains', async (req, res) => {
  const out = new Map();
  const add = (name, info) => { if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), { name, verified: true, primary: false, alias: false, ...info }); };
  let source = 'google', error = '';
  try {
    const r = await domainsDirectory.domains.list({ customer: 'my_customer' });
    for (const d of r.data.domains || []) {
      add(d.domainName, { verified: d.verified !== false, primary: !!d.isPrimary });
      for (const a of d.domainAliases || []) add(a.domainAliasName, { verified: a.verified !== false, alias: true });
    }
  } catch (err) {
    source = 'config';
    error = String(errMessage(err));
    console.error('Could not list domains:', error);
  }
  add(config.domain, { primary: source !== 'google' });
  for (const d of config.extraDomains || []) add(d, {});
  res.json({ source, error, domains: [...out.values()] });
});

app.get('/api/users', async (req, res) => {
  try {
    const users = [];
    let pageToken;
    do {
      const r = await directory.users.list({ customer: 'my_customer', maxResults: 500, orderBy: 'email', pageToken });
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
    const r = await directory.users.insert({
      requestBody: {
        primaryEmail: email,
        name: { givenName: firstName, familyName: lastName },
        password,
        changePasswordAtNextLogin: changePasswordAtNextLogin !== false,
      },
    });
    recordCreation(req.body, 'ok');
    res.json({ ok: true, email: r.data.primaryEmail });
  } catch (err) {
    // A taken address is retried with another one in bulk runs, so don't log it as a failure.
    if (!/already exists/i.test(errMessage(err))) recordCreation(req.body, String(errMessage(err)));
    sendError(res, err);
  }
});

const summary = (r) => ({
  id: r.id, type: r.type, domain: r.domain, startedAt: r.startedAt, endedAt: r.endedAt,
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
  if (isAdminEmail(req.params.email)) {
    return res.status(400).json({ error: 'Refusing to delete the admin account this app signs in as.' });
  }
  try {
    await directory.users.delete({ userKey: req.params.email });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/users/:email/unsuspend', async (req, res) => {
  try {
    await directory.users.update({ userKey: req.params.email, requestBody: { suspended: false } });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

// Change a user's primary email (e.g. move to another domain).
// Google keeps the old address as an alias, so mail to it still arrives.
app.post('/api/users/:email/rename', async (req, res) => {
  const { newEmail, keepOldAlias } = req.body || {};
  if (isAdminEmail(req.params.email)) {
    return res.status(400).json({ error: 'Skipping the admin account this app signs in as.' });
  }
  if (!newEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newEmail)) {
    return res.status(400).json({ error: 'The new email address is not valid.' });
  }
  try {
    const r = await directory.users.update({ userKey: req.params.email, requestBody: { primaryEmail: newEmail } });
    // Google keeps the old address as an alias automatically. Remove it if asked.
    if (keepOldAlias === false) {
      try { await directory.users.aliases.delete({ userKey: newEmail, alias: req.params.email }); }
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
  if (!isAdminEmail(req.params.email)) return false;
  res.status(400).json({ error: `Refusing to ${what} the admin account this app signs in as.` });
  return true;
};
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (err) { sendError(res, err); } };

// Full details of one user.
app.get('/api/users/:email/details', wrap(async (req, res) => {
  const r = await directory.users.get({ userKey: userKey(req), projection: 'full' });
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
    isSelf: isAdminEmail(u.primaryEmail),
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
  await directory.users.update({ userKey: userKey(req), requestBody: body });
  res.json({ ok: true });
}));

app.post('/api/users/:email/password', wrap(async (req, res) => {
  const { password, changePasswordAtNextLogin } = req.body || {};
  if (refuseSelf(req, res, 'change the password of')) return;
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  await directory.users.update({ userKey: userKey(req), requestBody: { password: String(password), changePasswordAtNextLogin: !!changePasswordAtNextLogin } });
  res.json({ ok: true });
}));

app.post('/api/users/:email/admin', wrap(async (req, res) => {
  if (refuseSelf(req, res, 'change the admin role of')) return;
  await directory.users.makeAdmin({ userKey: userKey(req), requestBody: { status: !!(req.body || {}).admin } });
  res.json({ ok: true });
}));

app.post('/api/users/:email/aliases', wrap(async (req, res) => {
  const alias = String((req.body || {}).alias || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alias)) return res.status(400).json({ error: 'The alias must be a full email address.' });
  await directory.users.aliases.insert({ userKey: userKey(req), requestBody: { alias } });
  res.json({ ok: true });
}));
app.delete('/api/users/:email/aliases/:alias', wrap(async (req, res) => {
  await directory.users.aliases.delete({ userKey: userKey(req), alias: req.params.alias });
  res.json({ ok: true });
}));

// Org units (optional scope). Falls back to typing the path by hand.
app.get('/api/orgunits', async (req, res) => {
  try {
    const r = await orgunitsDirectory.orgunits.list({ customerId: 'my_customer', type: 'all' });
    const units = (r.data.organizationUnits || []).map((o) => o.orgUnitPath).sort();
    res.json({ source: 'google', units: ['/', ...units.filter((x) => x !== '/')] });
  } catch (err) {
    res.json({ source: 'none', error: String(errMessage(err)), units: [] });
  }
});

// Security actions (optional scope admin.directory.user.security).
app.post('/api/users/:email/signout', wrap(async (req, res) => {
  if (refuseSelf(req, res, 'sign out')) return;
  await securityDirectory.users.signOut({ userKey: userKey(req) });
  res.json({ ok: true });
}));
app.get('/api/users/:email/backup-codes', wrap(async (req, res) => {
  const r = await securityDirectory.verificationCodes.list({ userKey: userKey(req) });
  res.json({ codes: (r.data.items || []).map((c) => c.verificationCode) });
}));
app.post('/api/users/:email/backup-codes', wrap(async (req, res) => {
  await securityDirectory.verificationCodes.generate({ userKey: userKey(req) });
  const r = await securityDirectory.verificationCodes.list({ userKey: userKey(req) });
  res.json({ codes: (r.data.items || []).map((c) => c.verificationCode) });
}));
app.post('/api/users/:email/2sv-off', wrap(async (req, res) => {
  if (refuseSelf(req, res, 'turn off 2-step verification for')) return;
  await securityDirectory.twoStepVerification.turnOff({ userKey: userKey(req) });
  res.json({ ok: true });
}));

// ---------- Setup guide: check which scopes domain-wide delegation allows ----------
app.get('/api/setup-check', async (req, res) => {
  const results = [];
  for (const s of SCOPES) {
    const auth = new google.auth.JWT({ email: key.client_email, key: key.private_key, scopes: [s.scope], subject: config.adminEmail });
    try { await auth.authorize(); results.push({ ...s, ok: true }); }
    catch (err) { results.push({ ...s, ok: false, error: String(errMessage(err)) }); }
  }
  // A real call proves the Admin SDK API is enabled and the admin has rights.
  let api = { ok: true };
  try { await directory.users.list({ customer: 'my_customer', maxResults: 1 }); }
  catch (err) { api = { ok: false, error: String(errMessage(err)) }; }
  res.json({ adminEmail: config.adminEmail, clientId: key.client_id || '', serviceAccount: key.client_email || '', projectId: key.project_id || '', scopes: results, api });
});

// Start on the configured port. If it is taken (for example by an older copy
// of this app that is still running), use the next free port instead.
const basePort = Number(config.port) || 3000;
function start(port, triesLeft) {
  const server = app.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}`;
    console.log(`Workspace User Manager is running: open ${url}`);
    if (port !== basePort) console.log(`(Port ${basePort} was busy, probably an old copy of the app, so this one uses ${port}.)`);
    console.log(`Acting as ${config.adminEmail}`);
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
