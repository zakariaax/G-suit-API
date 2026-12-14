// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const domainOf = (email) => email.split('@')[1] || '';
const localOf = (email) => email.split('@')[0];
const randInt = (n) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
const pick = (arr) => arr[randInt(arr.length)];

function toast(text, kind) {
  const t = document.createElement('div');
  t.className = 'toast ' + (kind || '');
  t.textContent = text;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), kind === 'err' ? 9000 : 4500);
}

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Account': localStorage.getItem('account') || '' }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Request failed (' + r.status + ')');
  return data;
}

function genPassword() {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%*?'];
  const all = sets.join('');
  const chars = sets.map((s) => pick(s));
  while (chars.length < 14) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) { const j = randInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

// Wait a random time between min and max seconds; can be cancelled by a run's stop flag.
function randomWait(minS, maxS, run, onTick) {
  const ms = (minS + Math.random() * Math.max(0, maxS - minS)) * 1000;
  const end = Date.now() + ms;
  return new Promise((resolve) => {
    const tick = () => {
      const left = end - Date.now();
      if (run.stopped || left <= 0) return resolve();
      onTick && onTick(left / 1000);
      setTimeout(tick, Math.min(200, left));
    };
    tick();
  });
}

// Typed-word confirmation dialog. Resolves true if confirmed.
function confirmTyped(title, bodyHtml, word) {
  return new Promise((resolve) => {
    $('cfTitle').textContent = title;
    $('cfBody').innerHTML = bodyHtml;
    $('cfWord').textContent = word;
    $('cfTyped').value = '';
    $('cfOk').disabled = true;
    const d = $('confirm');
    const done = (v) => { d.close(); resolve(v); };
    $('cfTyped').oninput = () => { $('cfOk').disabled = $('cfTyped').value.trim().toLowerCase() !== word.toLowerCase(); };
    $('cfOk').onclick = () => done(true);
    $('cfCancel').onclick = () => done(false);
    d.oncancel = () => resolve(false);
    d.showModal();
    $('cfTyped').focus();
  });
}

function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  return h ? `${h}h ${m}m ${x}s` : m ? `${m}m ${x}s` : `${x}s`;
}

// ---------- state ----------
let adminEmail = '';
let allUsers = [];
let domains = [];
const selected = new Set();

// ---------- tabs ----------
function showPanel(name) {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => (p.hidden = p.id !== 'tab-' + name));
  if (name === 'rename') fillFromDomains();
  if (name === 'history') loadHistory();
  if (name === 'manage') renderManageList();
  if (name === 'accounts') loadAccounts();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => showPanel(b.dataset.tab); });
document.querySelectorAll('[data-gen]').forEach((b) => {
  b.onclick = () => { b.closest('form').querySelector('[name=' + b.dataset.gen + ']').value = genPassword(); };
});

// ---------- domains ----------
function fillDomainSelects() {
  // Merge Google's list with domains seen on existing users, so the picker is never empty.
  const names = new Map(domains.map((d) => [d.name.toLowerCase(), d]));
  for (const u of allUsers) { const d = domainOf(u.email); if (d && !names.has(d.toLowerCase())) names.set(d.toLowerCase(), { name: d, verified: true }); }
  const list = [...names.values()].sort((x, y) => (y.primary ? 1 : 0) - (x.primary ? 1 : 0) || x.name.localeCompare(y.name));
  const opts = list.length
    ? list.map((d) => `<option value="${esc(d.name)}">${esc(d.name)}${d.primary ? ' (primary)' : d.alias ? ' (alias)' : ''}${d.verified === false ? ' (not verified)' : ''}</option>`).join('')
    : '<option value="">No domains found. See the note at the top.</option>';
  document.querySelectorAll('.domainSel').forEach((s) => { const cur = s.value; s.innerHTML = opts; if (cur && names.has(cur.toLowerCase())) s.value = cur; });
  updateFormatExample();
}
async function loadDomains() {
  try {
    const r = await api('GET', '/api/domains');
    domains = r.domains || [];
    if (r.source !== 'google') {
      $('domainNote').hidden = false;
      $('domainNote').innerHTML = 'Showing only this account\'s domains and those of your existing users, because Google refused the domain list' +
        (r.error ? ' (<em>' + esc(r.error) + '</em>)' : '') + '. To list all your domains, add the scope ' +
        '<code>https://www.googleapis.com/auth/admin.directory.domain.readonly</code> to this app\'s client ID in this Workspace\'s Admin console › Security › API controls › Domain-wide delegation (see the Setup guide, step 5).';
    } else $('domainNote').hidden = true;
  } catch (e) {
    domains = [];
    $('domainNote').hidden = false;
    $('domainNote').innerHTML = 'Could not load the domain list (' + esc(e.message) + ').' + (/404/.test(e.message)
      ? ' An older copy of the app is still running. Close every Terminal window running it (or restart your Mac), then double-click start.command.' : '');
  }
  fillDomainSelects();
}

// ---------- users list ----------
function statusPill(u) {
  if (!u.suspended) return '<span class="pill ok">Active</span>';
  const reasons = { ADMIN: 'by an admin', UNDER13: 'under 13', WEB_LOGIN_REQUIRED: 'sign-in needed', ABUSE: 'by Google (abuse check)' };
  const r = reasons[u.suspensionReason] || u.suspensionReason;
  return `<span class="pill sus" title="${esc(u.suspensionReason)}">Suspended${r ? ' · ' + esc(r) : ''}</span>`;
}

function visibleUsers() {
  const q = $('search').value.toLowerCase().trim();
  const fd = $('fDomain').value, fs = $('fStatus').value;
  return allUsers.filter((u) =>
    (!q || u.email.toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q)) &&
    (!fd || domainOf(u.email) === fd) &&
    (!fs || (fs === 'suspended') === u.suspended));
}

function renderUsers() {
  const list = visibleUsers();
  $('stTotal').textContent = allUsers.length;
  $('stSusp').textContent = allUsers.filter((u) => u.suspended).length;
  $('stActive').textContent = allUsers.filter((u) => !u.suspended).length;
  $('stAdmin').textContent = allUsers.filter((u) => u.isAdmin).length;
  if (!list.length) { $('users').innerHTML = '<tr><td colspan="6" class="muted center">No users match.</td></tr>'; }
  else {
    $('users').innerHTML = list.map((u) => {
      const me = u.email.toLowerCase() === adminEmail.toLowerCase();
      const last = u.lastLogin && !u.lastLogin.startsWith('1970') ? new Date(u.lastLogin).toLocaleString() : 'Never';
      return `<tr>
        <td class="cb">${me ? '' : `<input type="checkbox" data-sel="${esc(u.email)}" ${selected.has(u.email) ? 'checked' : ''}>`}</td>
        <td>${esc(u.name)}${u.isAdmin ? '<span class="pill admin">Admin</span>' : ''}</td>
        <td>${esc(u.email)}</td>
        <td>${statusPill(u)}</td>
        <td class="muted">${esc(last)}</td>
        <td class="right">${me ? '<span class="muted small">you</span>' :
          (u.suspended ? `<button class="btn ghost sm" data-unsus="${esc(u.email)}">Unsuspend</button> ` : '') +
          `<button class="btn danger sm" data-del="${esc(u.email)}">Delete</button>`}
          <button class="btn ghost sm" data-manage="${esc(u.email)}">Manage</button></td></tr>`;
    }).join('');
  }
  const selectable = list.filter((u) => u.email.toLowerCase() !== adminEmail.toLowerCase());
  $('selAll').checked = selectable.length > 0 && selectable.every((u) => selected.has(u.email));
  $('selbar').hidden = selected.size === 0;
  $('selCount').textContent = selected.size + ' selected';
}

async function loadUsers() {
  $('users').innerHTML = '<tr><td colspan="6" class="muted center">Loading…</td></tr>';
  try {
    allUsers = await api('GET', '/api/users');
    for (const e of [...selected]) if (!allUsers.some((u) => u.email === e)) selected.delete(e);
    const ds = [...new Set(allUsers.map((u) => domainOf(u.email)))].sort();
    const cur = $('fDomain').value;
    $('fDomain').innerHTML = '<option value="">All domains</option>' + ds.map((d) => `<option ${d === cur ? 'selected' : ''}>${esc(d)}</option>`).join('');
    renderUsers();
    renderManageList();
    fillDomainSelects();
  } catch (e) {
    $('users').innerHTML = '<tr><td colspan="6" class="muted center">Could not load users.</td></tr>';
    toast('Could not load users: ' + e.message, 'err');
  }
}

$('search').oninput = renderUsers;
$('fDomain').onchange = renderUsers;
$('fStatus').onchange = renderUsers;
$('refresh').onclick = loadUsers;
$('selClear').onclick = () => { selected.clear(); renderUsers(); };
$('selAll').onchange = () => {
  for (const u of visibleUsers()) if (u.email.toLowerCase() !== adminEmail.toLowerCase()) $('selAll').checked ? selected.add(u.email) : selected.delete(u.email);
  renderUsers();
};

$('users').onclick = async (ev) => {
  const t = ev.target;
  if (t.dataset.manage) { openManage(t.dataset.manage); return; }
  if (t.dataset.sel) { t.checked ? selected.add(t.dataset.sel) : selected.delete(t.dataset.sel); renderUsers(); return; }
  if (t.dataset.unsus) {
    t.disabled = true;
    try { await api('POST', '/api/users/' + encodeURIComponent(t.dataset.unsus) + '/unsuspend'); toast('Unsuspended ' + t.dataset.unsus, 'ok'); loadUsers(); }
    catch (e) { t.disabled = false; toast('Could not unsuspend: ' + e.message, 'err'); }
    return;
  }
  if (t.dataset.del) {
    const email = t.dataset.del;
    const ok = await confirmTyped('Delete this user?',
      `<p>This permanently deletes <strong>${esc(email)}</strong> with their mail and Drive files. An admin can restore a deleted user from the Admin console for about 20 days.</p>`, email);
    if (!ok) return;
    try { await api('DELETE', '/api/users/' + encodeURIComponent(email)); toast('Deleted ' + email, 'ok'); selected.delete(email); allUsers = allUsers.filter((u) => u.email !== email); renderUsers(); }
    catch (e) { toast('Could not delete: ' + e.message, 'err'); }
  }
};

async function runOnSelected(label, fn) {
  const emails = [...selected];
  let ok = 0, fail = 0;
  for (const e of emails) {
    try { await fn(e); ok++; selected.delete(e); } catch (err) { fail++; toast(`${label} failed for ${e}: ${err.message}`, 'err'); }
    $('selCount').textContent = `${label}… ${ok + fail}/${emails.length}`;
  }
  toast(`${label}: ${ok} done${fail ? ', ' + fail + ' failed' : ''}`, fail ? 'err' : 'ok');
  loadUsers();
}

async function deleteSelected() {
  const n = selected.size;
  const list = [...selected].slice(0, 50).map((e) => `<li>${esc(e)}</li>`).join('') + (n > 50 ? `<li>…and ${n - 50} more</li>` : '');
  const ok = await confirmTyped(`Delete ${n} users?`, `<p>These users and their data will be deleted:</p><ul>${list}</ul>`, 'DELETE ' + n);
  if (ok) runOnSelected('Delete', (e) => api('DELETE', '/api/users/' + encodeURIComponent(e)));
}
$('selActions').onclick = (ev) => { ev.stopPropagation(); $('selMenu').hidden = !$('selMenu').hidden; };
document.addEventListener('click', () => { $('selMenu').hidden = true; });
$('selMenu').onclick = (ev) => {
  const act = ev.target.closest('button[data-act]')?.dataset.act;
  if (!act) return;
  $('selMenu').hidden = true;
  if (act === 'copy') {
    navigator.clipboard.writeText([...selected].join('\n')).then(() => toast(`Copied ${selected.size} emails`, 'ok'));
  } else if (act === 'unsuspend') {
    runOnSelected('Unsuspend', (e) => api('POST', '/api/users/' + encodeURIComponent(e) + '/unsuspend'));
  } else if (act === 'delete') {
    deleteSelected();
  } else if (act === 'domain') {
    showPanel('rename');
    $('rnFrom').value = '__selected__';
    rnPlan = []; $('rnRows').innerHTML = '';
    $('rnStatus').textContent = `${selected.size} selected users. Pick the new domain, then click Preview changes.`;
    $('rnTo').focus();
  }
};

// ---------- create one ----------
$('genName').onclick = () => {
  const f = $('createForm');
  const p = randomPerson(f.nameStyle.value);
  f.firstName.value = p.first; f.lastName.value = p.last;
  f.username.dataset.auto = '1';
  fillUsername();
};
// Keep the email in step with the name and pattern until the user edits it by hand.
function fillUsername() {
  const f = $('createForm');
  if (f.username.dataset.auto !== '1' && f.username.value) return;
  const fn = f.firstName.value.trim(), ln = f.lastName.value.trim();
  f.username.value = fn || ln ? makeLocal(fn || ln, ln || fn, f.pattern.value, 0) : '';
  f.username.dataset.auto = '1';
}
['firstName', 'lastName'].forEach((n) => $('createForm')[n].addEventListener('input', fillUsername));
$('createForm').username.addEventListener('input', (e) => { e.target.dataset.auto = e.target.value ? '' : '1'; });
$('createForm').querySelectorAll('[name=pattern]').forEach((r) => r.addEventListener('change', () => { $('createForm').username.dataset.auto = '1'; fillUsername(); }));
$('createForm').addEventListener('change', () => { $('ownPwWrap').hidden = $('createForm').pwMode.value !== 'own'; });
$('createForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target, btn = f.querySelector('[type=submit]');
  if (!f.domain.value) return toast('Pick a domain first.', 'err');
  const email = f.username.value.trim().split('@')[0] + '@' + f.domain.value;
  const password = f.pwMode.value === 'own' ? f.password.value : genPassword();
  if (password.length < 8) return toast('Password must be at least 8 characters.', 'err');
  btn.disabled = true;
  try {
    await api('POST', '/api/users', { firstName: f.firstName.value.trim(), lastName: f.lastName.value.trim(), email, password, changePasswordAtNextLogin: f.changePw.checked, runType: 'single' });
    toast(`Created ${email} · password: ${password}`, 'ok');
    $('lastCreated').hidden = false;
    $('lastCreated').innerHTML = `Created <strong>${esc(email)}</strong> with password <code class="mono">${esc(password)}</code> <button type="button" class="btn ghost sm" id="copyCreated">Copy</button>`;
    $('copyCreated').onclick = () => navigator.clipboard.writeText(email + ':' + password).then(() => toast('Copied', 'ok'));
    f.firstName.value = f.lastName.value = f.username.value = f.password.value = ''; f.username.dataset.auto = '1';
    setTimeout(loadUsers, 1500);
  } catch (e) { toast('Could not create user: ' + e.message, 'err'); }
  finally { btn.disabled = false; }
};

// ---------- bulk create ----------
// Common first and last names: 160 x 160 = 25,600 combinations.
const FIRST = ('James John Robert Michael William David Richard Joseph Thomas Charles Christopher Daniel Matthew Anthony Mark Donald Steven Paul Andrew Joshua Kenneth Kevin Brian George Timothy Ronald Edward Jason Jeffrey Ryan Jacob Gary Nicholas Eric Jonathan Stephen Larry Justin Scott Brandon Benjamin Samuel Gregory Alexander Frank Patrick Raymond Jack Dennis Jerry Tyler Aaron Jose Adam Nathan Henry Douglas Zachary Peter Kyle Ethan Walter Noah Jeremy Christian Keith Roger Terry Gerald Harold Sean Austin Carl Arthur Lawrence Dylan Jesse Jordan Bryan Billy Joe Bruce Gabriel Logan Albert Willie Alan Juan Wayne Elijah Randy Roy Vincent Ralph Eugene Russell Bobby Mason Philip Louis ' +
  'Mary Patricia Jennifer Linda Elizabeth Barbara Susan Jessica Sarah Karen Lisa Nancy Betty Margaret Sandra Ashley Kimberly Emily Donna Michelle Carol Amanda Dorothy Melissa Deborah Stephanie Rebecca Sharon Laura Cynthia Kathleen Amy Angela Shirley Anna Brenda Pamela Emma Nicole Helen Samantha Katherine Christine Debra Rachel Carolyn Janet Catherine Maria Heather Diane Ruth Julie Olivia Joyce Virginia Victoria Kelly Lauren Christina Joan Evelyn Judith Megan Andrea Cheryl Hannah').split(' ');
const LAST = ('Smith Johnson Williams Brown Jones Garcia Miller Davis Rodriguez Martinez Hernandez Lopez Gonzalez Wilson Anderson Thomas Taylor Moore Jackson Martin Lee Perez Thompson White Harris Sanchez Clark Ramirez Lewis Robinson Walker Young Allen King Wright Scott Torres Nguyen Hill Flores Green Adams Nelson Baker Hall Rivera Campbell Mitchell Carter Roberts Gomez Phillips Evans Turner Diaz Parker Cruz Edwards Collins Reyes Stewart Morris Morales Murphy Cook Rogers Gutierrez Ortiz Morgan Cooper Peterson Bailey Reed Kelly Howard Ramos Kim Cox Ward Richardson Watson Brooks Chavez Wood James Bennett Gray Mendoza Ruiz Hughes Price Alvarez Castillo Sanders Patel Myers Long Ross Foster Jimenez Powell Jenkins Perry Russell Sullivan Bell Coleman Butler Henderson Barnes Fisher Vasquez Simmons Romero Jordan Patterson Alexander Hamilton Graham Reynolds Griffin Wallace West Cole Hayes Bryant Herrera Gibson Ellis Tran Medina Aguilar Stevens Murray Ford Castro Marshall Owens Harrison Fernandez Mcdonald Woods Washington Kennedy Wells Vargas Henry Chen Freeman Webb Tucker Guzman Burns Crawford Olson Simpson Porter Hunter Gordon Mendez Silva Shaw Snyder Mason Dixon Munoz Hunt Hicks Holmes Palmer Wagner Black Robertson Boyd Rose Stone Salazar Fox Warren Mills Meyer Rice').split(' ');

// Invented names built from syllables: hundreds of millions of combinations.
const SYL_START = ['ka','ki','ko','ma','mi','mo','na','ni','no','ta','ti','to','sa','si','so','ra','ri','ro','la','li','lo','da','di','do','ga','gi','go','ba','bi','bo','va','vi','ze','zo','ha','hi','fa','fe','pa','pe','ya','yo','be','de','ke','le','me','ne','re','se','te','xa','qui','sha','sho','cha','che','tra','tri','bra','dri','gra','pli','sto','vel','mar','tor','lun','dar','kel','sol'];
const SYL_MID = ['a','e','i','o','u','ka','ki','ma','mi','na','ni','ta','ti','ra','ri','la','li','da','di','ga','gi','sa','si','va','vi','zo','no','ro','lo','to','mo','do','be','re','ne','le','te','se','ru','nu','lu'];
const SYL_END = ['da','na','ra','ta','sa','la','ka','ma','ni','ri','si','ti','li','ki','mi','do','no','ro','to','so','lo','ko','mo','dan','nar','ris','tas','lin','kos','mir','vel','dor','zen','rin','san','tel','gan','lor','nis','rek','tum','vin','zar'];
function inventedName(minSyl, maxSyl) {
  const n = minSyl + randInt(maxSyl - minSyl + 1);
  let w = pick(SYL_START);
  for (let i = 2; i < n; i++) w += pick(SYL_MID);
  w += pick(SYL_END);
  w = w.replace(/(.)\1\1+/g, '$1$1');
  return w[0].toUpperCase() + w.slice(1);
}
function randomPerson(style) {
  return style === 'common'
    ? { first: pick(FIRST), last: pick(LAST) }
    : { first: inventedName(2, 3), last: inventedName(2, 4) };
}
// n people with no repeated first+last pair.
function uniquePeople(n, style) {
  const seen = new Set(), out = [];
  let guard = 0;
  while (out.length < n && guard++ < n * 50) {
    const p = randomPerson(style);
    const k = (p.first + ' ' + p.last).toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(p); }
  }
  return out;
}

function slug(s) { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function makeLocal(first, last, format, digits) {
  const f = slug(first), l = slug(last);
  let base = { 'first.last': `${f}.${l}`, firstlast: f + l, 'f.last': `${f[0] || ''}.${l}`, first_last: `${f}_${l}`, first: f }[format] || `${f}.${l}`;
  if (digits > 0) base += String(randInt(10 ** digits)).padStart(digits, '0');
  return base;
}
function updateFormatExample() {
  const f = $('bulkForm');
  const d = f.domain.value || 'example.com';
  const ex = f.nameMode.value === 'common' ? ['Donald', 'Peterson'] : ['Akimada', 'Gintasi'];
  $('fmtExample').textContent = makeLocal(ex[0], ex[1], f.format.value, +f.digits.value) + '@' + d;
  const n = f.nameMode.value === 'list' ? parseNames(f.nameList.value).length : +f.count.value || 0;
  const avg = ((+f.minWait.value || 0) + (+f.maxWait.value || 0)) / 2;
  const secs = Math.max(0, n - 1) * avg;
  $('bulkEta').textContent = n ? `About ${secs < 90 ? Math.round(secs) + ' seconds' : Math.round(secs / 60) + ' minutes'} of waiting for ${n} users.` : '';
}
function parseNames(text) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const parts = l.split(/[\s,;]+/).filter(Boolean);
    return { first: parts[0], last: parts.slice(1).join(' ') || parts[0] };
  });
}
$('bulkForm').addEventListener('input', () => {
  const f = $('bulkForm');
  $('nameListWrap').hidden = f.nameMode.value !== 'list';
  f.count.max = 5000;
  f.count.disabled = f.nameMode.value === 'list';
  $('samePwWrap').hidden = f.pwMode.value !== 'same';
  updateFormatExample();
});

let bulkRun = null, bulkResults = [];
$('bulkForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const domain = f.domain.value, minW = +f.minWait.value, maxW = +f.maxWait.value;
  if (!domain) return toast('Pick a domain first.', 'err');
  if (maxW < minW) return toast('"At most" must be greater than or equal to "At least".', 'err');
  if (f.pwMode.value === 'same' && f.samePw.value.length < 8) return toast('The shared password must be at least 8 characters.', 'err');
  let people;
  if (f.nameMode.value === 'list') {
    people = parseNames(f.nameList.value);
    if (!people.length) return toast('Your name list is empty.', 'err');
  } else {
    const n = Math.min(5000, Math.max(1, +f.count.value || 0));
    people = uniquePeople(n, f.nameMode.value);
  }

  const taken = new Set(allUsers.map((u) => u.email.toLowerCase()));
  bulkResults = [];
  $('bulkRows').innerHTML = '';
  $('bulkCsv').disabled = true;
  $('bulkCopy').disabled = true;
  $('bulkStart').hidden = true; $('bulkStop').hidden = false;
  const run = (bulkRun = { stopped: false });
  let ok = 0, fail = 0;
  const runId = 'bulk-' + Date.now();
  const t0 = Date.now();
  const elapsed = () => (Date.now() - t0) / 1000;
  const avgWait = (minW + maxW) / 2;
  const tickStats = () => {
    const done = ok + fail, e = elapsed();
    $('bkElapsed').textContent = fmtDur(e);
    $('bkDone').textContent = `${done} / ${people.length}`;
    $('bkOk').textContent = ok; $('bkFail').textContent = fail;
    const per = done ? e / done : avgWait + 1;
    $('bkLeft').textContent = done >= people.length ? '0s' : fmtDur(per * (people.length - done));
  };
  tickStats();
  const clock = setInterval(tickStats, 250);

  for (let i = 0; i < people.length && !run.stopped; i++) {
    const p = people[i];
    const password = f.pwMode.value === 'same' ? f.samePw.value : genPassword();
    let email, attempt = 0, result;
    while (true) {
      do { email = makeLocal(p.first, p.last, f.format.value, attempt === 0 ? +f.digits.value : Math.max(3, +f.digits.value)) + '@' + domain; attempt++; }
      while (taken.has(email.toLowerCase()) && attempt < 20);
      const row = { n: i + 1, email, password, result: 'Creating…', name: p.first + ' ' + p.last };
      $('bulkStatus').textContent = `Creating ${i + 1} of ${people.length}: ${email}`;
      try {
        await api('POST', '/api/users', { firstName: p.first, lastName: p.last, email, password, changePasswordAtNextLogin: f.changePw.checked, runId, runType: 'bulk' });
        taken.add(email.toLowerCase()); result = 'ok'; ok++;
      } catch (e) {
        if (/already exists/i.test(e.message) && attempt < 5) { taken.add(email.toLowerCase()); continue; }
        result = e.message; fail++;
      }
      row.result = result;
      row.at = fmtDur(elapsed());
      bulkResults.push(row);
      tickStats();
      $('bulkRows').insertAdjacentHTML('afterbegin', `<tr><td>${row.n}</td><td class="muted mono">${row.at}</td><td>${esc(email)}</td><td class="mono">${esc(password)}</td><td>${result === 'ok' ? '<span class="pill ok">Created</span>' : `<span class="pill err" title="${esc(result)}">Failed</span> <span class="small muted">${esc(result)}</span>`}</td></tr>`);
      break;
    }
    $('bulkBar').style.width = ((i + 1) / people.length) * 100 + '%';
    $('bulkCsv').disabled = false;
    $('bulkCopy').disabled = !bulkResults.some((r) => r.result === 'ok');
    if (i < people.length - 1 && !run.stopped) {
      await randomWait(minW, maxW, run, (left) => { $('bulkStatus').textContent = `${ok} created${fail ? ', ' + fail + ' failed' : ''}. Next user in ${left.toFixed(1)}s…`; });
    }
  }
  clearInterval(clock); tickStats();
  $('bkLeft').textContent = '–';
  $('bulkStatus').textContent = `${run.stopped ? 'Stopped' : 'Finished'} in ${fmtDur(elapsed())}: ${ok} created${fail ? ', ' + fail + ' failed' : ''}. Saved in the History tab.`;
  $('bulkStart').hidden = false; $('bulkStop').hidden = true;
  toast(`Bulk create ${run.stopped ? 'stopped' : 'finished'}: ${ok} created`, fail ? 'err' : 'ok');
  loadUsers();
};
$('bulkStop').onclick = () => { if (bulkRun) bulkRun.stopped = true; $('bulkStatus').textContent = 'Stopping after the current user…'; };
$('bulkCopy').onclick = () => {
  const ok = bulkResults.filter((r) => r.result === 'ok');
  navigator.clipboard.writeText(ok.map((r) => r.email + ':' + r.password).join('\n'))
    .then(() => toast(`Copied ${ok.length} users as user:password`, 'ok'))
    .catch(() => toast('Could not copy. Click on the page first, then try again.', 'err'));
};
$('bulkCsv').onclick = () => {
  const lines = [['email', 'name', 'password', 'result', 'time'], ...bulkResults.map((r) => [r.email, r.name, r.password, r.result, r.at])];
  const csv = lines.map((l) => l.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'created-users-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.csv';
  a.click();
};

// ---------- change domain ----------
let rnPlan = [], rnRun = null;
function fillFromDomains() {
  const ds = [...new Set(allUsers.map((u) => domainOf(u.email)))].sort();
  const cur = $('rnFrom').value;
  $('rnFrom').innerHTML = (selected.size ? `<option value="__selected__">Users selected on the Users tab (${selected.size})</option>` : '') +
    '<option value="">Any domain</option>' + ds.map((d) => `<option ${d === cur ? 'selected' : ''}>${esc(d)}</option>`).join('');
}
function renderPlan() {
  $('rnRows').innerHTML = rnPlan.map((p, i) => `<tr>
    <td class="cb">${p.skip ? '' : `<input type="checkbox" data-i="${i}" ${p.on ? 'checked' : ''}>`}</td>
    <td>${esc(p.from)}</td><td>${p.skip ? '<span class="muted">—</span>' : esc(p.to)}</td>
    <td>${p.skip ? `<span class="pill wait">Skipped · ${esc(p.skip)}</span>` : p.result === 'ok' ? '<span class="pill ok">Changed</span>' : p.result ? `<span class="pill err" title="${esc(p.result)}">Failed</span> <span class="small muted">${esc(p.result)}</span>` : ''}</td></tr>`).join('');
  const n = rnPlan.filter((p) => !p.skip && p.on).length;
  $('rnCount').textContent = `${n} of ${rnPlan.length} users will change`;
  $('rnStart').disabled = n === 0;
  $('rnStart').textContent = n ? `Change ${n} users…` : 'Change selected users…';
}
$('rnPreview').onclick = () => {
  const from = $('rnFrom').value, to = $('rnTo').value, skipSusp = $('rnSkipSusp').checked;
  if (!to) return toast('Pick the domain to move users to.', 'err');
  const existing = new Set(allUsers.map((u) => u.email.toLowerCase()));
  const pickUser = (u) => from === '__selected__' ? selected.has(u.email) : !from || domainOf(u.email) === from;
  rnPlan = allUsers.filter(pickUser).map((u) => {
    const target = localOf(u.email) + '@' + to;
    let skip = '';
    if (u.email.toLowerCase() === adminEmail.toLowerCase()) skip = 'admin account';
    else if (domainOf(u.email) === to) skip = 'already on this domain';
    else if (skipSusp && u.suspended) skip = 'suspended';
    else if (existing.has(target.toLowerCase())) skip = 'new address is taken';
    return { from: u.email, to: target, skip, on: !skip, result: '' };
  });
  if (!rnPlan.length) $('rnRows').innerHTML = '<tr><td colspan="4" class="muted center">No users on that domain.</td></tr>';
  else renderPlan();
  $('rnStatus').textContent = 'Uncheck anyone you want to leave as is, then click Change.';
  $('rnBar').style.width = '0';
};
$('rnRows').onchange = (ev) => { const i = ev.target.dataset.i; if (i !== undefined) { rnPlan[i].on = ev.target.checked; renderPlan(); } };
$('rnAll').onchange = () => { rnPlan.forEach((p) => { if (!p.skip) p.on = $('rnAll').checked; }); renderPlan(); };

$('renameForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target, minW = +f.minWait.value, maxW = +f.maxWait.value, to = $('rnTo').value;
  if (maxW < minW) return toast('"Wait at most" must be greater than or equal to "Wait at least".', 'err');
  const todo = rnPlan.filter((p) => !p.skip && p.on);
  const list = todo.slice(0, 30).map((p) => `<li>${esc(p.from)} → ${esc(p.to)}</li>`).join('') + (todo.length > 30 ? `<li>…and ${todo.length - 30} more</li>` : '');
  const ok = await confirmTyped(`Change the main email of ${todo.length} users?`,
    `<p>Their main address moves to <strong>${esc(to)}</strong>. They will sign in with the new address. ${$('rnKeepAlias').checked ? 'The old address stays as an alias.' : 'The old address is removed.'}</p><ul>${list}</ul>`, to);
  if (!ok) return;

  $('rnStart').hidden = true; $('rnStop').hidden = false; $('rnPreview').disabled = true;
  const run = (rnRun = { stopped: false });
  let done = 0, okN = 0, fail = 0;
  for (const p of todo) {
    if (run.stopped) break;
    $('rnStatus').textContent = `Changing ${p.from}…`;
    try { await api('POST', '/api/users/' + encodeURIComponent(p.from) + '/rename', { newEmail: p.to, keepOldAlias: $('rnKeepAlias').checked }); selected.delete(p.from); p.result = 'ok'; okN++; }
    catch (e) { p.result = e.message; fail++; }
    p.on = false; done++;
    renderPlan();
    $('rnBar').style.width = (done / todo.length) * 100 + '%';
    if (done < todo.length && !run.stopped) {
      await randomWait(minW, maxW, run, (left) => { $('rnStatus').textContent = `${okN} changed${fail ? ', ' + fail + ' failed' : ''}. Next in ${left.toFixed(1)}s…`; });
    }
  }
  $('rnStatus').textContent = `${run.stopped ? 'Stopped' : 'Finished'}: ${okN} changed${fail ? ', ' + fail + ' failed' : ''}.`;
  $('rnStart').hidden = false; $('rnStop').hidden = true; $('rnPreview').disabled = false;
  toast(`Domain change ${run.stopped ? 'stopped' : 'finished'}: ${okN} changed`, fail ? 'err' : 'ok');
  await loadUsers();
  fillFromDomains();
};
$('rnStop').onclick = () => { if (rnRun) rnRun.stopped = true; $('rnStatus').textContent = 'Stopping after the current user…'; };

// ---------- history ----------
let hRun = null;
function csvOf(rows) { return rows.map((l) => l.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\n'); }
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name; a.click();
}
async function loadHistory() {
  try {
    const runs = await api('GET', '/api/history');
    $('hRuns').innerHTML = runs.length ? runs.map((r) => {
      const took = r.endedAt ? fmtDur((new Date(r.endedAt) - new Date(r.startedAt)) / 1000) : '–';
      return `<tr data-run="${esc(r.id)}" class="${hRun && hRun.id === r.id ? 'sel' : ''}">
        <td>${esc(new Date(r.startedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" }))}</td>
        <td>${r.type === 'bulk' ? 'Bulk' : 'Single'}</td><td>${esc(r.domain)}</td>
        <td><span class="pill ok">${r.created}</span>${r.failed ? ` <span class="pill err">${r.failed} ✗</span>` : ''}</td>
        <td class="muted">${r.type === 'bulk' ? took : '–'}</td></tr>`;
    }).join('') : '<tr><td colspan="5" class="muted center">Nothing created yet.</td></tr>';
  } catch (e) { toast('Could not load history: ' + e.message, 'err'); }
}
function renderHistoryUsers() {
  if (!hRun) return;
  const q = $('hSearch').value.toLowerCase().trim();
  const t0 = new Date(hRun.startedAt);
  const rows = hRun.users.map((u, i) => ({ ...u, n: i + 1, t: fmtDur((new Date(u.at) - t0) / 1000) }))
    .filter((u) => !q || (u.email + ' ' + u.firstName + ' ' + u.lastName).toLowerCase().includes(q));
  $('hUsers').innerHTML = rows.map((u) => `<tr><td>${u.n}</td><td class="muted mono">${hRun.type === 'bulk' ? u.t : esc(new Date(u.at).toLocaleTimeString())}</td>
    <td>${esc(u.firstName)} ${esc(u.lastName)}</td><td>${esc(u.email)}</td><td class="mono">${esc(u.password)}</td>
    <td>${u.result === 'ok' ? '<span class="pill ok">Created</span>' : `<span class="pill err">Failed</span> <span class="small muted">${esc(u.result)}</span>`}</td></tr>`).join('')
    || '<tr><td colspan="6" class="muted center">No match.</td></tr>';
}
$('hRuns').onclick = async (ev) => {
  const tr = ev.target.closest('tr[data-run]');
  if (!tr) return;
  try {
    hRun = await api('GET', '/api/history/' + encodeURIComponent(tr.dataset.run));
    document.querySelectorAll('#hRuns tr').forEach((x) => x.classList.toggle('sel', x === tr));
    $('hTitle').textContent = `${hRun.type === 'bulk' ? 'Bulk' : 'Single'} · ${new Date(hRun.startedAt).toLocaleString()} · ${hRun.created} created`;
    ['hCsv', 'hCopy', 'hDel'].forEach((id) => ($(id).disabled = false));
    renderHistoryUsers();
  } catch (e) { toast('Could not open this run: ' + e.message, 'err'); }
};
$('hSearch').oninput = renderHistoryUsers;
$('hRefresh').onclick = loadHistory;
$('hCsv').onclick = () => {
  download('users-' + hRun.startedAt.slice(0, 16).replace(/[:T]/g, '-') + '.csv',
    csvOf([['email', 'first name', 'last name', 'password', 'result', 'created at'], ...hRun.users.map((u) => [u.email, u.firstName, u.lastName, u.password, u.result, u.at])]));
};
$('hCopy').onclick = () => {
  const okU = hRun.users.filter((u) => u.result === 'ok');
  navigator.clipboard.writeText(okU.map((u) => u.email + ':' + u.password).join('\n')).then(() => toast(`Copied ${okU.length} users as user:password`, 'ok'));
};
$('hDel').onclick = async () => {
  const ok = await confirmTyped('Remove this run from history?', '<p>This only removes the saved record and passwords from this app. The Google accounts are not deleted.</p>', 'REMOVE');
  if (!ok) return;
  await api('DELETE', '/api/history/' + encodeURIComponent(hRun.id));
  hRun = null; $('hUsers').innerHTML = ''; $('hTitle').textContent = 'Pick a run';
  ['hCsv', 'hCopy', 'hDel'].forEach((id) => ($(id).disabled = true));
  loadHistory();
};

// Warn before closing the tab while a bulk job runs.
window.addEventListener('beforeunload', (e) => {
  if ((bulkRun && !bulkRun.stopped && !$('bulkStop').hidden) || (rnRun && !$('rnStop').hidden)) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- manage account ----------
let mUser = null;       // details of the account being managed
let orgUnits = null;    // list from Google, or [] when the scope isn't allowed
const enc = encodeURIComponent;
const fmtDate = (d) => (d && !String(d).startsWith('1970') ? new Date(d).toLocaleString() : 'Never');

function renderManageList() {
  const q = $('mSearch').value.toLowerCase().trim();
  const list = allUsers.filter((u) => !q || u.email.toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q));
  $('mList').innerHTML = list.length ? list.slice(0, 500).map((u) => `<tr data-email="${esc(u.email)}" class="${mUser && mUser.email === u.email ? 'sel' : ''}">
      <td>${esc(u.name)}${u.isAdmin ? '<span class="pill admin">Admin</span>' : ''}<div class="sub">${esc(u.email)}</div></td>
      <td class="right">${u.suspended ? '<span class="pill sus">Suspended</span>' : '<span class="pill ok">Active</span>'}</td></tr>`).join('')
    + (list.length > 500 ? `<tr><td colspan="2" class="muted center">${list.length - 500} more, type to narrow down</td></tr>` : '')
    : '<tr><td class="muted center">No users match.</td></tr>';
}
$('mSearch').oninput = renderManageList;
$('mRefreshList').onclick = () => loadUsers();
$('mList').onclick = (ev) => { const tr = ev.target.closest('tr[data-email]'); if (tr) openManage(tr.dataset.email); };

async function loadOrgUnits() {
  if (orgUnits) return;
  try { const r = await api('GET', '/api/orgunits'); orgUnits = r.units || []; } catch (e) { orgUnits = []; }
}

async function openManage(email) {
  showPanel('manage');
  $('mEmpty').hidden = true; $('mAccount').hidden = false;
  $('mName').textContent = 'Loading…'; $('mEmail').textContent = email; $('mPills').innerHTML = ''; $('mFacts').innerHTML = '';
  $('mCodes').hidden = true; $('mPwDone').hidden = true;
  try {
    const [d] = await Promise.all([api('GET', '/api/users/' + enc(email) + '/details'), loadOrgUnits()]);
    mUser = d;
    renderManage();
  } catch (e) {
    $('mName').textContent = 'Could not load this account';
    toast('Could not load ' + email + ': ' + e.message, 'err');
  }
  renderManageList();
}
const reloadManage = () => mUser && openManage(mUser.email);
$('mBack').onclick = () => showPanel('users');
$('mReload').onclick = reloadManage;

function renderManage() {
  const u = mUser;
  $('mAvatar').textContent = ((u.firstName || '?')[0] + (u.lastName || '')[0]).toUpperCase();
  $('mName').textContent = u.name || u.email;
  $('mEmail').textContent = u.email;
  $('mPills').innerHTML = statusPill(u) + (u.isAdmin ? '<span class="pill admin">Super admin</span>' : u.isDelegatedAdmin ? '<span class="pill admin">Delegated admin</span>' : '')
    + (u.isEnrolledIn2Sv ? '<span class="pill info">2-step on</span>' : '') + (u.changePasswordAtNextLogin ? '<span class="pill info">Must change password</span>' : '');
  const facts = [['Created', fmtDate(u.created)], ['Last sign-in', fmtDate(u.lastLogin)], ['Org unit', u.orgUnitPath],
    ['Accepted terms', u.agreedToTerms ? 'Yes' : 'Not yet'], ['Mailbox ready', u.isMailboxSetup ? 'Yes' : 'Not yet'], ['User ID', u.id]];
  $('mFacts').innerHTML = facts.map(([k, v]) => `<div><label>${esc(k)}</label>${esc(v)}</div>`).join('');
  $('mSelfNote').hidden = !u.isSelf;

  // Profile
  const f = $('mProfile');
  f.firstName.value = u.firstName; f.lastName.value = u.lastName; f.title.value = u.title; f.department.value = u.department;
  f.phone.value = u.phone; f.recoveryEmail.value = u.recoveryEmail; f.recoveryPhone.value = u.recoveryPhone; f.gal.checked = u.includeInGlobalAddressList;
  const useList = orgUnits && orgUnits.length;
  $('mOuSel').hidden = !useList; $('mOuTxt').hidden = !!useList;
  if (useList) {
    const units = orgUnits.includes(u.orgUnitPath) ? orgUnits : [...orgUnits, u.orgUnitPath];
    $('mOuSel').innerHTML = units.map((o) => `<option ${o === u.orgUnitPath ? 'selected' : ''}>${esc(o)}</option>`).join('');
  } else $('mOuTxt').value = u.orgUnitPath;

  // Status and role
  $('mStatusTxt').textContent = u.suspended ? 'Suspended' + (u.suspensionReason ? ' (' + u.suspensionReason + ')' : '') + '. The user cannot sign in.' : 'Active. The user can sign in.';
  $('mSuspend').textContent = u.suspended ? 'Unsuspend' : 'Suspend';
  $('mSuspend').className = 'btn self-lock ' + (u.suspended ? 'primary' : 'danger');
  $('mAdminTxt').textContent = u.isAdmin ? 'Has full control of the Workspace.' : 'Regular user.';
  $('mAdmin').textContent = u.isAdmin ? 'Remove admin' : 'Make super admin';
  $('mForceTxt').textContent = u.changePasswordAtNextLogin ? 'On: they must pick a new password next time.' : 'Off.';
  $('mForce').textContent = u.changePasswordAtNextLogin ? 'Turn off' : 'Turn on';

  // Email and aliases
  const r = $('mRename');
  r.username.value = localOf(u.email);
  if ([...r.domain.options].some((o) => o.value === domainOf(u.email))) r.domain.value = domainOf(u.email);
  $('mAliases').innerHTML = u.aliases.length || u.nonEditableAliases.length
    ? u.aliases.map((a) => `<li>${esc(a)}<button class="btn danger sm" data-unalias="${esc(a)}">Remove</button></li>`).join('')
      + u.nonEditableAliases.map((a) => `<li>${esc(a)}<span class="muted small">automatic</span></li>`).join('')
    : '<li class="muted">No aliases.</li>';
  if ([...$('mAlias').domain.options].some((o) => o.value === domainOf(u.email))) $('mAlias').domain.value = domainOf(u.email);

  $('m2svTxt').textContent = u.isEnrolledIn2Sv ? 'On' + (u.isEnforcedIn2Sv ? ' (required by policy)' : '') + '. Turning it off lets them sign in with just the password.' : 'Off for this user.';
  applyLocks();
}
// Lock actions that must not be used on the admin the app signs in as.
function applyLocks() {
  if (!mUser) return;
  document.querySelectorAll('#mAccount .self-lock').forEach((b) => { b.disabled = mUser.isSelf; b.title = mUser.isSelf ? 'Locked for the admin account the app signs in as' : ''; });
  $('m2sv').disabled = mUser.isSelf || !mUser.isEnrolledIn2Sv;
}

// Run an action on the managed account, then reload it.
async function mAction(btn, label, fn, after) {
  if (btn) btn.disabled = true;
  try { const r = await fn(); toast(label, 'ok'); if (after) after(r); else { await reloadManage(); loadUsers(); } }
  catch (e) { toast('That didn\'t work: ' + e.message, 'err'); if (/insufficient|not authorized|unauthorized_client|scope/i.test(e.message)) toast('This may need an extra scope. See the Setup guide.', 'err'); }
  finally { if (btn) btn.disabled = false; applyLocks(); }
}
const mUrl = (p) => '/api/users/' + enc(mUser.email) + (p || '');

$('mProfile').onsubmit = (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const ou = orgUnits && orgUnits.length ? $('mOuSel').value : $('mOuTxt').value;
  // Send only what changed, so untouched fields are left alone in Google.
  const now = { firstName: f.firstName.value.trim(), lastName: f.lastName.value.trim(), title: f.title.value.trim(), department: f.department.value.trim(), phone: f.phone.value.trim(),
    recoveryEmail: f.recoveryEmail.value.trim(), recoveryPhone: f.recoveryPhone.value.trim(), includeInGlobalAddressList: f.gal.checked, orgUnitPath: (ou || '/').trim() };
  const was = { ...mUser };
  const body = {};
  for (const k of Object.keys(now)) if (now[k] !== was[k]) body[k] = now[k];
  if ('firstName' in body || 'lastName' in body) { body.firstName = now.firstName; body.lastName = now.lastName; }
  if ('title' in body || 'department' in body) { body.title = now.title; body.department = now.department; }
  if (!Object.keys(body).length) return toast('Nothing changed.', 'ok');
  mAction(f.querySelector('[type=submit]'), 'Saved profile', () => api('PATCH', mUrl(), body));
};

$('mPw').querySelectorAll('[name=pwMode]').forEach((r) => { r.onchange = () => { $('mOwnPwWrap').hidden = $('mPw').pwMode.value !== 'own'; }; });
$('mPw').onsubmit = (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const password = f.pwMode.value === 'own' ? f.password.value : genPassword();
  if (password.length < 8) return toast('Password must be at least 8 characters.', 'err');
  const email = mUser.email;
  mAction(f.querySelector('[type=submit]'), 'Password changed', () => api('POST', mUrl('/password'), { password, changePasswordAtNextLogin: f.changePw.checked }), () => {
    $('mPwDone').hidden = false;
    $('mPwDone').innerHTML = `New password for <strong>${esc(email)}</strong>: <code>${esc(password)}</code> <button type="button" class="btn ghost sm" id="mPwCopy">📋 Copy email:password</button>`;
    $('mPwCopy').onclick = () => navigator.clipboard.writeText(email + ':' + password).then(() => toast('Copied', 'ok'));
    f.password.value = '';
    reloadManage().then(() => { $('mPwDone').hidden = false; });
  });
};

$('mSuspend').onclick = async () => {
  const s = !mUser.suspended;
  if (s && !(await confirmTyped('Suspend this user?', `<p><strong>${esc(mUser.email)}</strong> will be signed out and won't be able to sign in until you unsuspend them. Their data is kept.</p>`, 'SUSPEND'))) return;
  mAction($('mSuspend'), s ? 'Suspended ' + mUser.email : 'Unsuspended ' + mUser.email, () => api('PATCH', mUrl(), { suspended: s }));
};
$('mAdmin').onclick = async () => {
  const make = !mUser.isAdmin;
  if (make && !(await confirmTyped('Make this user a super admin?', `<p><strong>${esc(mUser.email)}</strong> will get full control of your Workspace: all users, settings and billing.</p>`, 'ADMIN'))) return;
  mAction($('mAdmin'), make ? 'Made super admin' : 'Removed admin role', () => api('POST', mUrl('/admin'), { admin: make }));
};
$('mForce').onclick = () => mAction($('mForce'), 'Updated', () => api('PATCH', mUrl(), { changePasswordAtNextLogin: !mUser.changePasswordAtNextLogin }));

$('mRename').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const newEmail = f.username.value.trim().toLowerCase() + '@' + f.domain.value;
  if (newEmail.toLowerCase() === mUser.email.toLowerCase()) return toast('That is already the main email.', 'err');
  const old = mUser.email;
  if (!(await confirmTyped('Change the main email?', `<p><strong>${esc(old)}</strong> becomes <strong>${esc(newEmail)}</strong>. The user signs in with the new address from now on.${f.keepAlias.checked ? ' Mail to the old address still arrives.' : ' The old address stops working.'}</p>`, 'CHANGE'))) return;
  mAction(f.querySelector('[type=submit]'), 'Email changed to ' + newEmail, () => api('POST', '/api/users/' + enc(old) + '/rename', { newEmail, keepOldAlias: f.keepAlias.checked }),
    () => { loadUsers(); setTimeout(() => openManage(newEmail), 1500); });
};
$('mAlias').onsubmit = (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const alias = f.username.value.trim().toLowerCase() + '@' + f.domain.value;
  mAction(f.querySelector('[type=submit]'), 'Added alias ' + alias, () => api('POST', mUrl('/aliases'), { alias }), () => { f.username.value = ''; reloadManage(); });
};
$('mAliases').onclick = (ev) => {
  const a = ev.target.dataset.unalias;
  if (a) mAction(ev.target, 'Removed alias ' + a, () => api('DELETE', mUrl('/aliases/' + enc(a))));
};

$('mSignout').onclick = () => mAction($('mSignout'), 'Signed out of all devices', () => api('POST', mUrl('/signout')), () => {});
function showCodes(r) {
  $('mCodes').hidden = false;
  $('mCodes').innerHTML = r.codes.length ? r.codes.map((c) => `<span>${esc(c)}</span>`).join('') : '<span style="grid-column:1/-1">No codes yet. Click Make new codes.</span>';
}
$('mCodesShow').onclick = () => mAction($('mCodesShow'), 'Loaded backup codes', () => api('GET', mUrl('/backup-codes')), showCodes);
$('mCodesNew').onclick = () => mAction($('mCodesNew'), 'Made new backup codes', () => api('POST', mUrl('/backup-codes')), showCodes);
$('m2sv').onclick = async () => {
  if (!(await confirmTyped('Turn off 2-step verification?', `<p><strong>${esc(mUser.email)}</strong> will be able to sign in with just the password. If 2-step is required by policy, they'll have to set it up again at next sign-in.</p>`, 'TURN OFF'))) return;
  mAction($('m2sv'), 'Turned off 2-step verification', () => api('POST', mUrl('/2sv-off')));
};
$('mDelete').onclick = async () => {
  const email = mUser.email;
  if (!(await confirmTyped('Delete this user?', `<p>This permanently deletes <strong>${esc(email)}</strong> with their mail and Drive files. An admin can restore a deleted user from the Admin console for about 20 days.</p>`, email))) return;
  mAction($('mDelete'), 'Deleted ' + email, () => api('DELETE', '/api/users/' + enc(email)), () => {
    mUser = null; $('mAccount').hidden = true; $('mEmpty').hidden = false;
    allUsers = allUsers.filter((u) => u.email !== email); renderManageList(); loadUsers();
  });
};

// ---------- setup guide ----------
document.querySelectorAll('[data-copy]').forEach((b) => {
  b.onclick = () => navigator.clipboard.writeText($(b.dataset.copy).textContent.trim()).then(() => toast('Copied', 'ok'));
});
$('gCheck').onclick = async () => {
  $('gCheck').disabled = true; $('gCheckNote').textContent = 'Checking with Google…'; $('gResult').innerHTML = '';
  try {
    const r = await api('GET', '/api/setup-check');
    const row = (ok, label, detail, optional) => `<tr><td>${ok ? '<span class="pill ok">OK</span>' : optional ? '<span class="pill wait">Not allowed</span>' : '<span class="pill err">Problem</span>'}</td><td>${label}</td><td class="muted">${detail}</td></tr>`;
    const allOk = r.api.ok && r.scopes.every((s) => s.ok);
    $('gResult').innerHTML = `<div class="tablewrap checkres"><table><thead><tr><th></th><th>Check</th><th>Details</th></tr></thead><tbody>
      ${row(true, 'Key file found', `Service account <code>${esc(r.serviceAccount)}</code>, project <code>${esc(r.projectId)}</code>, client ID <code>${esc(r.clientId)}</code>`)}
      ${row(r.api.ok, 'Admin SDK API works as ' + esc(r.adminEmail), r.api.ok ? 'Users can be listed.' : esc(r.api.error))}
      ${r.scopes.map((s) => row(s.ok, `<code>${esc(s.scope.replace('https://www.googleapis.com/auth/', ''))}</code>${s.required ? '' : ' <span class="muted small">(optional)</span>'}`, s.ok ? esc(s.use) : esc(s.use) + '. Not allowed in domain-wide delegation yet (step 5).', !s.required)).join('')}
    </tbody></table></div>`;
    $('gCheckNote').textContent = allOk ? 'Everything is set up.' : r.api.ok ? 'The app works. Optional features are off until you add their scopes.' : 'Something needs fixing. See the details and Common errors below.';
  } catch (e) { $('gCheckNote').textContent = 'Check failed: ' + e.message; }
  $('gCheck').disabled = false;
};

// ---------- admin accounts ----------
let accounts = [];
let current = null;
let sharedKey = null;
let editingId = null;
let uploadedKey = null;   // { text, info } of the file picked in the form
const SCOPE_LINE = 'https://www.googleapis.com/auth/admin.directory.user,https://www.googleapis.com/auth/admin.directory.domain.readonly,https://www.googleapis.com/auth/admin.directory.orgunit.readonly,https://www.googleapis.com/auth/admin.directory.user.security';

function fillSwitcher() {
  $('acctSwitchWrap').hidden = !accounts.length;
  $('acctSwitch').innerHTML = accounts.map((a) => `<option value="${esc(a.id)}" ${current && a.id === current.id ? 'selected' : ''}>${esc(a.label)} · ${esc(a.adminEmail)}</option>`).join('');
}
function switchTo(id) {
  if (bulkRun && !$('bulkStop').hidden || rnRun && !$('rnStop').hidden) return toast('Wait for the running job to finish (or stop it) before switching.', 'err');
  localStorage.setItem('account', id);
  location.reload();
}
$('acctSwitch').onchange = () => switchTo($('acctSwitch').value);

function keyText(k) {
  if (!k.ok) return `<span class="pill err">Key problem</span> ${esc(k.error)}`;
  return `${k.shared ? 'Shared key' : 'Own key'} · <code>${esc(k.serviceAccount)}</code> · client ID <code>${esc(k.clientId)}</code>`;
}
async function loadAccounts() {
  try {
    const r = await api('GET', '/api/accounts');
    accounts = r.accounts; sharedKey = r.sharedKey;
  } catch (e) { return toast('Could not load admin accounts: ' + e.message, 'err'); }
  $('aCount').textContent = accounts.length + (accounts.length === 1 ? ' account' : ' accounts');
  $('aList').innerHTML = accounts.length ? accounts.map((a) => `<div class="acct ${current && a.id === current.id ? 'cur' : ''}" data-id="${esc(a.id)}">
      <div class="acct-top"><div><strong>${esc(a.label)}</strong>${current && a.id === current.id ? '<span class="pill ok" style="margin-left:6px">In use</span>' : ''}${a.isDefault ? '<span class="pill info">Default</span>' : ''}
        <div class="muted small">${esc(a.adminEmail)} · ${esc([a.domain, ...a.extraDomains].join(', '))}</div></div></div>
      <div class="muted small" style="margin:4px 0 8px">${keyText(a.key)}</div>
      <div class="actions" style="margin:0">
        ${current && a.id === current.id ? '' : `<button class="btn primary sm" data-use="${esc(a.id)}">Use this one</button>`}
        <button class="btn ghost sm" data-test="${esc(a.id)}">Test</button>
        <button class="btn ghost sm" data-edit="${esc(a.id)}">Edit</button>
        ${a.isDefault ? '' : `<button class="btn ghost sm" data-default="${esc(a.id)}">Make default</button>`}
        <button class="btn danger sm" data-remove="${esc(a.id)}">Remove</button>
      </div>
      <div class="acct-test" id="test-${esc(a.id)}"></div>
    </div>`).join('') : '<p class="muted center" style="margin:24px 0">No admin account yet. Add your first one on the right.</p>';
  updateKeyInfo();
}

function updateKeyInfo() {
  const f = $('aForm');
  const mode = f.keyMode.value;
  $('aFileWrap').hidden = mode !== 'upload';
  $('aSharedInfo').innerHTML = mode === 'shared' ? (sharedKey && sharedKey.ok ? `Found: <code>${esc(sharedKey.serviceAccount)}</code>` : 'No <code>service-account.json</code> in the app folder yet. Put it there (Setup guide, step 7) or upload a key.') : '';
  let clientId = '';
  if (mode === 'shared' && sharedKey && sharedKey.ok) clientId = sharedKey.clientId;
  if (mode === 'upload' && uploadedKey) clientId = uploadedKey.info.client_id;
  if (mode === 'keep') { const a = accounts.find((x) => x.id === editingId); if (a && a.key.ok) clientId = a.key.clientId; }
  const admin = f.adminEmail.value.trim() || 'this admin';
  $('aDwd').innerHTML = `<strong>Before it works:</strong> sign in to <a href="https://admin.google.com/ac/owl/domainwidedelegation" target="_blank" rel="noopener">admin.google.com</a> as <strong>${esc(admin)}</strong>, go to Security › API controls › Domain-wide delegation, click <strong>Add new</strong> and paste:<br>
    Client ID: <code>${esc(clientId || 'the client_id from the JSON key')}</code> ${clientId ? '<button type="button" class="btn ghost sm" data-copytext="' + esc(clientId) + '">Copy</button>' : ''}<br>
    Scopes: <button type="button" class="btn ghost sm" data-copytext="${SCOPE_LINE}">Copy scope line</button> <span class="small">(only the first one is required)</span>`;
}
$('aForm').addEventListener('change', (ev) => { if (ev.target.name === 'keyMode') updateKeyInfo(); });
$('aForm').adminEmail.addEventListener('input', updateKeyInfo);
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-copytext]');
  if (t) navigator.clipboard.writeText(t.dataset.copytext).then(() => toast('Copied', 'ok'));
});
$('aFile').onchange = async () => {
  uploadedKey = null; $('aFileInfo').textContent = '';
  const file = $('aFile').files[0];
  if (!file) return updateKeyInfo();
  const text = await file.text();
  try {
    const info = JSON.parse(text);
    if (info.type !== 'service_account' || !info.private_key) throw new Error();
    uploadedKey = { text, info };
    $('aFileInfo').innerHTML = `Key for <code>${esc(info.client_email)}</code> (project <code>${esc(info.project_id)}</code>)`;
  } catch (e) { $('aFileInfo').innerHTML = '<span style="color:var(--danger)">That is not a service account JSON key.</span>'; }
  updateKeyInfo();
};

function resetAcctForm() {
  editingId = null; uploadedKey = null;
  const f = $('aForm'); f.reset(); $('aFileInfo').textContent = '';
  $('aFormTitle').textContent = 'Add an admin account'; $('aKeepWrap').hidden = true; $('aCancel').hidden = true;
  f.keyMode.value = 'shared'; updateKeyInfo();
}
$('aCancel').onclick = resetAcctForm;

function showTest(id, r) {
  const el = $('test-' + id);
  if (!el) return;
  const ok = (b) => b ? '<span class="pill ok">OK</span>' : '<span class="pill err">No</span>';
  el.innerHTML = r.keyError ? `<p class="small" style="color:var(--danger)">${esc(r.keyError)}</p>` :
    `<table class="mini"><tr><td>${ok(r.api.ok)}</td><td>Can list users${r.api.ok ? '' : ': <span class="muted">' + esc(r.api.error) + '</span>'}</td></tr>` +
    r.scopes.map((s) => `<tr><td>${s.ok ? '<span class="pill ok">OK</span>' : s.required ? '<span class="pill err">No</span>' : '<span class="pill wait">Off</span>'}</td><td><code>${esc(s.scope.replace('https://www.googleapis.com/auth/', ''))}</code>${s.required ? '' : ' <span class="muted small">optional</span>'}</td></tr>`).join('') + '</table>';
}
async function testAcct(id, btn) {
  if (btn) btn.disabled = true;
  const el = $('test-' + id); if (el) el.innerHTML = '<p class="muted small">Testing with Google…</p>';
  try { const r = await api('POST', '/api/accounts/' + id + '/test'); showTest(id, r); return r; }
  catch (e) { if (el) el.innerHTML = `<p class="small" style="color:var(--danger)">${esc(e.message)}</p>`; }
  finally { if (btn) btn.disabled = false; }
}

$('aForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const mode = f.keyMode.value;
  if (mode === 'upload' && !uploadedKey) return toast('Pick the JSON key file first.', 'err');
  if (mode === 'shared' && !(sharedKey && sharedKey.ok)) return toast('There is no service-account.json in the app folder. Upload a key instead.', 'err');
  const body = { label: f.label.value, adminEmail: f.adminEmail.value, domain: f.domain.value, extraDomains: f.extraDomains.value };
  if (mode === 'upload') body.keyJson = uploadedKey.text;
  if (mode === 'shared') body.useSharedKey = true;
  $('aSave').disabled = true;
  try {
    const a = editingId ? await api('PUT', '/api/accounts/' + editingId, body) : await api('POST', '/api/accounts', body);
    toast((editingId ? 'Saved ' : 'Added ') + a.adminEmail, 'ok');
    const first = !current;
    resetAcctForm();
    await loadAccounts();
    if (first) return switchTo(a.id);
    testAcct(a.id);
    fillSwitcher();
  } catch (e) { toast('Could not save: ' + e.message, 'err'); }
  $('aSave').disabled = false;
};

$('aList').onclick = async (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.use) switchTo(d.use);
  else if (d.test) testAcct(d.test, b);
  else if (d.default) { try { await api('PUT', '/api/accounts/' + d.default, { ...accounts.find((a) => a.id === d.default), makeDefault: true }); loadAccounts(); } catch (e) { toast(e.message, 'err'); } }
  else if (d.edit) {
    const a = accounts.find((x) => x.id === d.edit); const f = $('aForm');
    editingId = a.id; uploadedKey = null; $('aFile').value = ''; $('aFileInfo').textContent = '';
    f.label.value = a.label; f.adminEmail.value = a.adminEmail; f.domain.value = a.domain; f.extraDomains.value = a.extraDomains.join(', ');
    $('aKeepWrap').hidden = false; f.keyMode.value = 'keep';
    $('aFormTitle').textContent = 'Edit ' + a.label; $('aCancel').hidden = false;
    updateKeyInfo(); f.adminEmail.focus();
  } else if (d.remove) {
    const a = accounts.find((x) => x.id === d.remove);
    const ok = await confirmTyped('Remove this admin account from the app?', `<p><strong>${esc(a.adminEmail)}</strong> is removed from this app${a.key.shared ? '' : ' and its uploaded key file is deleted from the <code>keys</code> folder'}. Nothing changes in Google: no user is deleted.</p>`, 'REMOVE');
    if (!ok) return;
    try {
      await api('DELETE', '/api/accounts/' + a.id); toast('Removed ' + a.adminEmail, 'ok');
      if (current && current.id === a.id) { localStorage.removeItem('account'); location.reload(); } else { loadAccounts().then(fillSwitcher); }
    } catch (e) { toast('Could not remove: ' + e.message, 'err'); }
  }
};

// ---------- start ----------
const PAGE_VERSION = 7;
api('GET', '/api/config').then((c) => {
  if (c.version !== PAGE_VERSION) {
    // The page and the server running in Terminal are from different versions: block use.
    document.querySelector('main').innerHTML = '<div class="card" style="border-color:#fca5a5;background:#fef2f2;color:#991b1b">' +
      '<h2>An old copy of the app is still running</h2><p>This page is new, but the program behind it is an older version, so creating users would fail.</p>' +
      '<p><strong>Fix:</strong> double-click <code>start.command</code> again. It opens the new version in a new tab, maybe on a different address such as localhost:3001. Use that tab and close this one. Restarting your Mac also clears the old copy.</p></div>';
    $('domainNote').hidden = true;
    return;
  }
  accounts = c.accounts; current = c.account;
  fillSwitcher();
  if (!current) {
    $('who').textContent = 'No admin account yet';
    $('users').innerHTML = '<tr><td colspan="6" class="muted center">Add an admin account first.</td></tr>';
    showPanel('accounts');
    return;
  }
  localStorage.setItem('account', current.id);
  adminEmail = current.adminEmail;
  $('who').textContent = 'Signed in as ' + current.adminEmail;
  if (current.key.ok && current.key.clientId) $('gClientId').textContent = current.key.clientId;
  loadDomains().catch((e) => toast('Could not load domains: ' + e.message, 'err'));
  loadUsers();
}).catch((e) => toast('Could not reach the app: ' + e.message, 'err'));
// When moving selected users, show the preview as soon as a domain is picked.
$('rnTo').addEventListener('change', () => { if ($('rnFrom').value === '__selected__') $('rnPreview').click(); });
