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
  res.json({ domain: config.domain, adminEmail: config.adminEmail, version: 5 });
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
