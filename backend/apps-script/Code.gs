/**
 * The Taste Canvas backend: your own Google Sheet is the database, a folder in your own Drive holds photos.
 * Nothing leaves your Google account except to the devices you give the link and passcode to.
 *
 * Setup (once), this file is all you need:
 *  1. Make a blank Google Sheet. Extensions > Apps Script. Replace everything in Code.gs with this file. Save.
 *  2. Project Settings (gear) > Script Properties > Add: PASSCODE = any long random string you choose.
 *  3. Optional: pick "setup" in the function menu and press Run. It builds the tabs and asks for Google's permission.
 *  4. Deploy > New deployment > type Web app. Execute as: Me. Who has access: Anyone. Deploy, and allow access.
 *     Copy the /exec URL. Open it on your phone for the capture page; paste it into the desktop app.
 *
 * Tabs:
 *  - "items" and "groups": the app's data. Columns are found by their header names, so you can move,
 *    widen or add columns. They carry a warning if you edit them by hand. Every save checks that the
 *    tabs and headers exist and puts back anything missing.
 *  - "View": a read-only, newest-first view built with one formula. Sort, filter or copy it freely.
 */

const ITEM_COLUMNS = ['id', 'kind', 'createdAt', 'source', 'title', 'note', 'url', 'imageRef', 'tags', 'subject', 'description', 'placed', 'x', 'y', 'groupId', 'json'];
const GROUP_COLUMNS = ['id', 'label', 'x', 'y', 'w', 'h', 'json'];
const EDITABLE_ITEM_FIELDS = ['title', 'note', 'tags']; // hand edits to these cells flow back into the app
const FOLDER_NAME = 'The Taste Canvas captures';
const VIEW_SHEET = 'View';
// The web setup page fills this in for you. Or leave it empty and set a PASSCODE script property instead.
const SETUP_PASSCODE = '';
// Google sign-in: the OAuth client ID of the site that hosts the app (public, not a secret). The setup page fills it in.
const SETUP_CLIENT_ID = '';

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!p.action) {
    return HtmlService.createHtmlOutput(CAPTURE_HTML)
      .setTitle('The Taste Canvas capture')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return json_(handle_(p.action, p, p.passcode));
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents || '{}'); } catch (err) { return json_({ ok: false, error: 'bad json' }); }
  return json_(handle_(body.action, body, body.passcode));
}

/** Called from the Capture page with google.script.run. */
function captureFromPage(passcode, payload) {
  return handle_('capture', payload, passcode);
}

/** Run once from the editor: builds the tabs, the View and the photo folder, and triggers Google's permission prompt. */
function setup() {
  ensureAll_();
  folder_();
  Logger.log('The Taste Canvas is set up. Now deploy it as a web app.');
}

function handle_(action, p, passcode) {
  try {
    checkAuth_(p, passcode);
    switch (action) {
      case 'ping': return { ok: true };
      case 'list': return { ok: true, items: readAll_('items', ITEM_COLUMNS, true), groups: readAll_('groups', GROUP_COLUMNS, false) };
      case 'capture': return { ok: true, item: capture_(p) };
      case 'upsertItems': return { ok: true, count: upsert_('items', ITEM_COLUMNS, p.items || []) };
      case 'deleteItems': return { ok: true, count: remove_('items', ITEM_COLUMNS, p.ids || []) };
      case 'upsertGroups': return { ok: true, count: upsert_('groups', GROUP_COLUMNS, p.groups || []) };
      case 'deleteGroups': return { ok: true, count: remove_('groups', GROUP_COLUMNS, p.ids || []) };
      case 'image': return image_(p.ref);
      default: return { ok: false, error: 'unknown action' };
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

/**
 * Two ways in, either is enough:
 *  - the passcode (script property PASSCODE, or SETUP_PASSCODE), or
 *  - a Google sign-in token (p.idToken) for the owner's own Google account, or any address listed in
 *    the ALLOWED_EMAILS script property (comma separated). Needs CLIENT_ID / SETUP_CLIENT_ID.
 */
function checkAuth_(p, passcode) {
  const props = PropertiesService.getScriptProperties();
  const expected = props.getProperty('PASSCODE') || SETUP_PASSCODE;
  const clientId = props.getProperty('CLIENT_ID') || SETUP_CLIENT_ID;
  if (!expected && !clientId) throw new Error('PASSCODE is not set in Script Properties (or set up Google sign-in)');
  if (expected && passcode && String(passcode) === expected) return;
  if (clientId && p && p.idToken) { verifyIdToken_(String(p.idToken), clientId); return; }
  throw new Error(expected && !(p && p.idToken) ? 'wrong passcode' : 'sign in with Google first');
}

function verifyIdToken_(token, clientId) {
  const cache = CacheService.getScriptCache();
  const key = 'tok_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  let email = cache.get(key);
  if (!email) {
    const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('sign in expired, sign in with Google again');
    const t = JSON.parse(res.getContentText());
    if (t.aud !== clientId) throw new Error('sign in is for a different app');
    if (String(t.email_verified) !== 'true' || !t.email) throw new Error('Google has not verified this email');
    email = String(t.email).toLowerCase();
    cache.put(key, email, Math.max(1, Math.min(300, Number(t.exp) - Math.floor(Date.now() / 1000))));
  }
  const allowed = [Session.getEffectiveUser().getEmail()]
    .concat(String(PropertiesService.getScriptProperties().getProperty('ALLOWED_EMAILS') || '').split(','))
    .map(e => String(e).trim().toLowerCase()).filter(Boolean);
  if (allowed.indexOf(email) < 0) throw new Error('this Google account is not allowed');
}

/** p: { kind, note, url, title, image: {base64, mime, name, width, height}, groupId, source } */
function capture_(p) {
  const now = new Date().toISOString();
  const item = {
    id: 'c_' + Utilities.getUuid().slice(0, 12),
    kind: p.image ? 'image' : (p.url ? 'link' : 'note'),
    createdAt: now,
    source: p.source || 'phone',
    title: p.title || '',
    note: p.note || '',
    url: p.url || '',
    imageRef: '',
    width: 0, height: 0,
    tags: [], colors: [],
    placed: false, x: 0, y: 0, groupId: p.groupId || '',
  };
  if (p.image && p.image.base64) {
    const bytes = Utilities.base64Decode(p.image.base64);
    const blob = Utilities.newBlob(bytes, p.image.mime || 'image/jpeg', (p.image.name || item.id) + '');
    const file = folder_().createFile(blob);
    item.imageRef = file.getId();
    item.width = Number(p.image.width) || 0;
    item.height = Number(p.image.height) || 0;
  }
  upsert_('items', ITEM_COLUMNS, [item]);
  return item;
}

function image_(ref) {
  if (!ref) return { ok: false, error: 'no ref' };
  const file = DriveApp.getFileById(ref);
  // Only files inside the captures folder may be read.
  const parents = file.getParents();
  const folderId = folder_().getId();
  let inside = false;
  while (parents.hasNext()) if (parents.next().getId() === folderId) inside = true;
  if (!inside) return { ok: false, error: 'not a capture' };
  const blob = file.getBlob();
  return { ok: true, mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

function folder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* recreate */ } }
  const folder = DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('FOLDER_ID', folder.getId());
  return folder;
}

// ---------- self-repairing tabs ----------

function ensureAll_() {
  ensureView_(ensureSheet_('items', ITEM_COLUMNS).width);
  ensureSheet_('groups', GROUP_COLUMNS);
}

function colLetter_(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/**
 * Makes sure the tab exists and has every header the app needs, wherever those headers sit.
 * Returns the sheet, a map of header name -> column number, and the width in use.
 */
function ensureSheet_(name, columns) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  let width = Math.max(sh.getLastColumn(), 1);
  const header = sh.getRange(1, 1, 1, width).getValues()[0].map(v => String(v).trim());
  const col = {};
  header.forEach((h, i) => { if (h && !(h in col)) col[h] = i + 1; });
  const missing = columns.filter(c => !(c in col));
  if (missing.length) {
    let next = header.every(h => !h) ? 1 : width + 1;
    missing.forEach(c => { col[c] = next++; });
    if (next - 1 > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), next - 1 - sh.getMaxColumns());
    missing.forEach(c => sh.getRange(1, col[c]).setValue(c).setFontWeight('bold'));
    width = Math.max(width, next - 1);
  }
  if (sh.getFrozenRows() < 1) sh.setFrozenRows(1);
  if (!sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
    sh.protect().setDescription('The Taste Canvas writes here. Edit by hand only if you need to; the View tab is free to play with.').setWarningOnly(true);
  }
  return { sh, col, width };
}

/** The View tab: one formula that finds columns by header name, so it keeps working when columns move. */
function ensureView_(itemsWidth) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(VIEW_SHEET);
  if (!sh) sh = ss.insertSheet(VIEW_SHEET);
  const L = colLetter_(Math.max(itemsWidth || ITEM_COLUMNS.length, ITEM_COLUMNS.length));
  const formula = '=ARRAYFORMULA(LET(h, items!A1:' + L + '1, d, items!A2:' + L + ', ' +
    'col, LAMBDA(n, IFERROR(CHOOSECOLS(d, XMATCH(n, h)), MAKEARRAY(ROWS(d), 1, LAMBDA(r, c, "")))), ' +
    'img, col("imageRef"), ' +
    'out, HSTACK(col("createdAt"), col("kind"), col("title"), col("note"), col("tags"), col("subject"), col("url"), ' +
    'IF((img = "") + (LEFT(img, 6) = "local:"), "", HYPERLINK("https://drive.google.com/file/d/" & img & "/view", "photo"))), ' +
    'VSTACK({"Captured", "Kind", "Title", "Note", "Tags", "Subject", "Link", "Photo"}, ' +
    'IFERROR(SORT(FILTER(out, col("id") <> ""), 1, FALSE), HSTACK("No captures yet", "", "", "", "", "", "", "")))))';
  const a1 = sh.getRange('A1');
  if (a1.getFormula().replace(/\s/g, '') === formula.replace(/\s/g, '')) return; // already right
  sh.clear();
  a1.setFormula(formula);
  sh.getRange('A1:H1').setFontWeight('bold');
  sh.setFrozenRows(1);
}

// ---------- reading and writing by header name ----------

function readAll_(name, columns, editable) {
  const { sh, col, width } = ensureSheet_(name, columns);
  if (name === 'items') ensureView_(width);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const rows = sh.getRange(2, 1, last - 1, width).getValues();
  const out = [];
  rows.forEach(r => {
    const id = String(r[col.id - 1] || '').trim();
    if (!id) return;
    let rec = null;
    try { rec = JSON.parse(r[col.json - 1]); } catch (e) { rec = null; }
    if (!rec || typeof rec !== 'object') rec = fromColumns_(r, col, columns); // json lost: rebuild from readable cells
    rec.id = id;
    if (editable) {
      EDITABLE_ITEM_FIELDS.forEach(f => {
        const cell = r[col[f] - 1];
        if (cell === undefined) return;
        rec[f] = f === 'tags' ? String(cell).split(',').map(s => s.trim()).filter(Boolean) : String(cell);
      });
    }
    out.push(rec);
  });
  return out;
}

function fromColumns_(r, col, columns) {
  const rec = {};
  columns.forEach(c => {
    if (c === 'json') return;
    let v = r[col[c] - 1];
    if (['x', 'y', 'w', 'h'].indexOf(c) >= 0) v = Number(v) || 0;
    else if (c === 'placed') v = String(v).toLowerCase() === 'true';
    else if (c === 'tags') v = String(v || '').split(',').map(s => s.trim()).filter(Boolean);
    else v = v === undefined || v === null ? '' : String(v);
    rec[c] = v;
  });
  rec.colors = [];
  return rec;
}

function upsert_(name, columns, records) {
  if (!records.length) return 0;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sh, col, width } = ensureSheet_(name, columns);
    if (name === 'items') ensureView_(width);
    const last = sh.getLastRow();
    const ids = last >= 2 ? sh.getRange(2, col.id, last - 1, 1).getValues().map(r => String(r[0]).trim()) : [];
    let appendAt = Math.max(last, 1) + 1;
    records.forEach(rec => {
      if (!rec || !rec.id) return;
      const i = ids.indexOf(String(rec.id));
      const rowNo = i >= 0 ? i + 2 : appendAt++;
      const range = sh.getRange(rowNo, 1, 1, width);
      const row = i >= 0 ? range.getValues()[0] : new Array(width).fill(''); // keeps columns the app doesn't own
      columns.forEach(c => { row[col[c] - 1] = c === 'json' ? JSON.stringify(rec) : cell_(rec[c]); });
      range.setValues([row]);
      if (i < 0) ids.push(String(rec.id));
    });
    return records.length;
  } finally {
    lock.releaseLock();
  }
}

function remove_(name, columns, idsToRemove) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sh, col } = ensureSheet_(name, columns);
    if (sh.getLastRow() < 2) return 0;
    const ids = sh.getRange(2, col.id, sh.getLastRow() - 1, 1).getValues().map(r => String(r[0]).trim());
    const want = idsToRemove.map(String);
    let n = 0;
    for (let i = ids.length - 1; i >= 0; i--) {
      if (want.indexOf(ids[i]) >= 0) { sh.deleteRow(i + 2); n++; }
    }
    return n;
  } finally {
    lock.releaseLock();
  }
}

function cell_(v) {
  const s = Array.isArray(v) ? v.join(', ') : (v === undefined || v === null ? '' : String(v));
  return s.length > 40000 ? s.slice(0, 40000) : s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// The phone capture page (same as capture/index.html).
const CAPTURE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="theme-color" content="#f7f3ec">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<title>The Taste Canvas capture</title>
<style>
  /* Same paper-and-ink tokens as ThinkingCanvas: the interface defers, your captures stay vivid. */
  :root { --surface:#f7f3ec; --node:#fffefa; --node-border:#cfc6b6; --ink:#2b2622; --chrome:#8a8072; --hairline:#e6dfd0;
    --panel:#fbf8f1; --panel-border:#e3dbcb; --amber:#c9903a; --focus:#3f6db3; --ok:#4f7d4a; --bad:#b4483c;
    --font:ui-rounded, "SF Pro Rounded", Nunito, "Source Sans 3", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; --display:"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif; }
  * { box-sizing: border-box; }
  body { margin:0; font:17px/1.4 var(--font); background:var(--surface); color:var(--ink); -webkit-tap-highlight-color:transparent; }
  main { max-width:520px; margin:0 auto; padding:20px 16px 48px; }
  h1 { font:italic 600 30px/1.15 var(--display); margin:6px 0 2px; letter-spacing:.2px; }
  .sub { color:var(--chrome); font-size:14px; margin:0 0 18px; }
  .big { display:flex; gap:10px; }
  .big label { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; min-height:104px;
    border-radius:14px; border:1px solid var(--node-border); background:var(--node); color:var(--ink); font-size:16px; font-weight:600; cursor:pointer; transition:transform .12s, border-color .12s; }
  .big label:active { transform:scale(.97); }
  .big label.primary { background:var(--ink); color:var(--node); border-color:var(--ink); }
  .big svg { width:28px; height:28px; }
  input[type=file] { display:none; }
  .field { margin-top:16px; }
  .field > span { display:block; font-size:13px; color:var(--chrome); margin-bottom:6px; }
  input[type=url], input[type=password], input[type=text], textarea { width:100%; padding:12px; border-radius:10px; border:1px solid var(--node-border); background:var(--node); color:var(--ink); font:inherit; }
  input:focus, textarea:focus { outline:2px solid var(--focus); outline-offset:1px; border-color:transparent; }
  textarea { min-height:84px; resize:vertical; }
  .ghost { padding:11px 14px; border-radius:10px; border:1px solid var(--node-border); background:transparent; color:var(--ink); font:inherit; cursor:pointer; }
  .ghost.on { border-color:var(--bad); color:var(--bad); background:#fbeeeb; }
  #mic { margin-top:8px; display:inline-flex; gap:8px; align-items:center; }
  #mic svg { width:16px; height:16px; }
  #heard { min-height:18px; margin-top:6px; font-size:14px; color:var(--chrome); font-style:italic; }
  #micMsg { margin-top:4px; font-size:13px; color:var(--bad); }
  #preview { display:none; margin-top:14px; gap:8px; flex-wrap:wrap; }
  #preview .th { position:relative; width:84px; height:84px; }
  #preview img { width:100%; height:100%; object-fit:cover; border-radius:10px; border:1px solid var(--node-border); }
  #preview button { position:absolute; top:-6px; right:-6px; width:24px; height:24px; border-radius:50%; border:1px solid var(--node-border); background:var(--node); color:var(--ink); font-size:14px; line-height:1; padding:0; cursor:pointer; }
  #save { width:100%; margin-top:20px; min-height:52px; border-radius:26px; border:0; background:var(--ink); color:var(--node); font:600 17px var(--font); cursor:pointer; }
  #save:active { transform:scale(.98); }
  #status { min-height:22px; margin-top:12px; color:var(--chrome); font-size:14px; }
  #status.ok { color:var(--ok); } #status.bad { color:var(--bad); }
  #queue { margin-top:18px; border-top:1px solid var(--hairline); padding-top:10px; font-size:14px; }
  #queue:empty { display:none; }
  #queue .job { display:flex; gap:8px; align-items:center; padding:7px 0; border-bottom:1px solid var(--hairline); }
  #queue .job .t { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  #queue .job .s { color:var(--chrome); }
  #queue .job.done .s { color:var(--ok); } #queue .job.failed .s { color:var(--bad); }
  #queue .job button { padding:4px 10px; font-size:13px; }
  #queue .job .dot { width:8px; height:8px; border-radius:50%; background:var(--node-border); flex:none; }
  #queue .job.sending .dot { background:var(--amber); animation:pulse 1s infinite; } #queue .job.done .dot { background:var(--ok); } #queue .job.failed .dot { background:var(--bad); }
  @keyframes pulse { 50% { opacity:.3; } }
  #setup { display:none; }
  .hint { font-size:13px; color:var(--chrome); margin-top:6px; }
</style>
</head>
<body>
<main>
  <h1>Capture inspiration</h1>
  <p class="sub">Snap it, note it, move on. It lands in your inbox.</p>

  <section id="setup">
    <div class="field" id="endpointField"><span>Backend URL (your Apps Script /exec link)</span><input id="endpoint" type="url" placeholder="https://script.google.com/macros/s/…/exec"></div>
    <div class="field" id="googleField"><label style="font-size:14px"><input type="checkbox" id="useGoogle" style="width:auto"> Sign in with Google instead of a passcode</label><input id="clientId" type="text" placeholder="Google client ID (…apps.googleusercontent.com)" style="margin-top:6px"></div>
    <div class="field"><span>Passcode (the PASSCODE you set in Script Properties)</span><input id="passcode" type="password" autocomplete="off"></div>
    <button id="saveSetup" class="ghost" style="margin-top:12px;width:100%">Save on this phone</button>
    <p class="hint">Kept only in this browser's storage. You enter it once.</p>
  </section>

  <section id="form">
    <div id="googleBar" style="display:none;margin-bottom:14px"><div class="sub" style="margin:0 0 6px">Sign in to save to your library</div><div id="googleBtn"></div></div>
    <div class="big">
      <label class="primary" for="camera">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
        Take photo
      </label>
      <label for="upload">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 16l5-5 4 4 3-3 4 4"/></svg>
        Upload
      </label>
    </div>
    <input id="camera" type="file" accept="image/*" capture="environment">
    <input id="upload" type="file" accept="image/*" multiple>
    <div id="preview"></div>

    <div class="field"><span>Link (Reddit, YouTube, Instagram, article, paper)</span><input id="url" type="url" placeholder="Paste a link"></div>
    <div class="field">
      <span>What caught your eye?</span>
      <textarea id="note" placeholder="The rhythm of the tiles, the warm ochre…"></textarea>
      <button id="mic" class="ghost" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/></svg>
        <span id="micLabel">Speak a note</span>
      </button>
      <div id="heard"></div>
      <div id="micMsg"></div>
    </div>

    <button id="save">Save to inbox</button>
    <div id="status"></div>
    <div id="queue"></div>
    <p class="hint"><a href="#" id="resetSetup" style="color:var(--chrome)">Change backend or passcode</a></p>
  </section>
</main>

<script>
(function () {
  const $ = id => document.getElementById(id);
  const inAppsScript = typeof google !== 'undefined' && google.script && google.script.run;
  const store = window.localStorage;
  // A setup link (capture/#e=<exec url>&p=<passcode>) fills in the backend once, then removes itself from the address bar.
  (function () {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get('e') && (h.get('p') || h.get('c'))) {
      store.setItem('dc.endpoint', h.get('e'));
      if (h.get('c')) { store.setItem('dc.clientId', h.get('c')); store.setItem('dc.auth', 'google'); store.removeItem('dc.passcode'); } else { store.setItem('dc.passcode', h.get('p')); store.removeItem('dc.auth'); }
      history.replaceState(null, '', location.pathname + location.search);
    }
  })();
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // ---------- setup ----------
  const googleMode = () => !inAppsScript && store.getItem('dc.auth') === 'google' && !!store.getItem('dc.clientId');
  function configured() { return (googleMode() || !!store.getItem('dc.passcode')) && (inAppsScript || !!store.getItem('dc.endpoint')); }
  function showSetup(on) { $('setup').style.display = on ? 'block' : 'none'; $('form').style.display = on ? 'none' : 'block'; }
  if (inAppsScript) $('endpointField').style.display = 'none';
  $('endpoint').value = store.getItem('dc.endpoint') || '';
  $('clientId').value = store.getItem('dc.clientId') || ''; $('useGoogle').checked = googleMode();
  if (inAppsScript) $('googleField').style.display = 'none';
  $('saveSetup').onclick = () => {
    if (!inAppsScript) store.setItem('dc.endpoint', $('endpoint').value.trim());
    if ($('useGoogle').checked && $('clientId').value.trim()) { store.setItem('dc.auth', 'google'); store.setItem('dc.clientId', $('clientId').value.trim()); store.removeItem('dc.passcode'); }
    else { store.setItem('dc.passcode', $('passcode').value); store.removeItem('dc.auth'); }
    $('passcode').value = '';
    showSetup(!configured()); startGoogle();
  };
  $('resetSetup').onclick = e => { e.preventDefault(); showSetup(true); };
  showSetup(!configured());

  // ---------- transport ----------
  // Google sign-in (only on the standalone page: Google does not allow it inside the Apps Script frame)
  let idToken = '', idExp = 0, gisReady = null;
  function gis() {
    return gisReady = gisReady || new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => {
        google.accounts.id.initialize({ client_id: store.getItem('dc.clientId'), auto_select: true, cancel_on_tap_outside: false, callback: r => {
          idToken = r.credential; idExp = JSON.parse(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp;
          $('googleBar').style.display = 'none';
        } });
        res();
      };
      s.onerror = () => rej(new Error('Could not load Google sign-in'));
      document.head.appendChild(s);
    });
  }
  const tokenOk = () => idToken && idExp * 1000 > Date.now() + 60000;
  function startGoogle() {
    if (!googleMode()) return;
    gis().then(() => {
      google.accounts.id.renderButton($('googleBtn'), { theme: 'outline', size: 'large', shape: 'pill' });
      $('googleBar').style.display = tokenOk() ? 'none' : 'block';
      google.accounts.id.prompt();
    }).catch(() => {});
  }
  async function needToken() {
    for (let i = 0; i < 40 && !tokenOk(); i++) await new Promise(r => setTimeout(r, 250)); // silent sign-in usually lands within a second
    if (!tokenOk()) { $('googleBar').style.display = 'block'; throw new Error('Sign in with Google first (button at the top), then Retry'); }
    return idToken;
  }
  function send(payload) {
    if (googleMode()) {
      return needToken().then(t => fetch(store.getItem('dc.endpoint'), {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: 'capture', idToken: t }, payload)),
      }).then(r => r.json()));
    }
    const passcode = store.getItem('dc.passcode');
    if (inAppsScript) {
      return new Promise((resolve, reject) => {
        google.script.run.withSuccessHandler(resolve).withFailureHandler(reject).captureFromPage(passcode, payload);
      });
    }
    return fetch(store.getItem('dc.endpoint'), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids a CORS preflight
      body: JSON.stringify(Object.assign({ action: 'capture', passcode }, payload)),
    }).then(r => r.json());
  }

  // ---------- images: shrink in the background the moment a photo is picked ----------
  const MAX_SIDE = 1600, QUALITY = 0.8;
  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }
  async function decode(file) {
    if (window.createImageBitmap) {
      try { const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); return { src: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close && bmp.close() }; } catch (e) { /* fall through */ }
    }
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => resolve({ src: img, w: img.naturalWidth, h: img.naturalHeight, close: () => URL.revokeObjectURL(url) });
      img.onerror = reject;
      img.src = url;
    });
  }
  async function shrink(file) {
    const d = await decode(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(d.w, d.h));
    const w = Math.round(d.w * scale), h = Math.round(d.h * scale);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(d.src, 0, 0, w, h);
    d.close();
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', QUALITY));
    return { base64: await toBase64(blob), mime: 'image/jpeg', name: (file.name || 'photo').replace(/\\.\\w+$/, '') + '.jpg', width: w, height: h };
  }

  let picked = []; // { file, thumb, ready: Promise<image> }
  function renderPreview() {
    const box = $('preview'); box.innerHTML = '';
    picked.forEach((p, i) => {
      const th = el('div', 'th'), img = el('img'), x = el('button', '', '×');
      img.src = p.thumb; x.type = 'button'; x.setAttribute('aria-label', 'Remove photo');
      x.onclick = () => { URL.revokeObjectURL(p.thumb); picked.splice(i, 1); renderPreview(); };
      th.appendChild(img); th.appendChild(x); box.appendChild(th);
    });
    box.style.display = picked.length ? 'flex' : 'none';
  }
  function onFiles(list) {
    Array.from(list || []).forEach(file => {
      const p = { file, thumb: URL.createObjectURL(file) };
      p.ready = shrink(file); p.ready.catch(() => {}); // starts now, so Save has nothing left to wait for
      picked.push(p);
    });
    renderPreview();
  }
  $('camera').onchange = e => { onFiles(e.target.files); e.target.value = ''; };
  $('upload').onchange = e => { onFiles(e.target.files); e.target.value = ''; };

  // ---------- voice note ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const inFrame = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  let rec = null;
  function micMessage(code) {
    switch (code) {
      case 'not-allowed': case 'service-not-allowed':
        return inFrame && inAppsScript
          ? 'Chrome blocks the microphone inside Google\\u2019s page frame. Host capture/index.html on any https page (see the README) to dictate, or type the note.'
          : 'Microphone is blocked. Tap the lock icon in Chrome\\u2019s address bar, allow Microphone for this site, then try again.';
      case 'no-speech': return 'Didn\\u2019t hear anything. Tap and try again.';
      case 'audio-capture': return 'No microphone found.';
      case 'network': return 'Chrome\\u2019s speech service needs an internet connection.';
      case 'language-not-supported': return 'Speech recognition doesn\\u2019t support this language here.';
      default: return code ? 'Speech failed: ' + code : '';
    }
  }
  function micIdle() { rec = null; $('mic').classList.remove('on'); $('micLabel').textContent = 'Speak a note'; $('heard').textContent = ''; }
  if (!SR) {
    $('mic').disabled = true; $('micLabel').textContent = 'Speaking a note needs Chrome';
  }
  $('mic').onclick = () => {
    if (!SR) return;
    if (rec) { rec.stop(); return; }
    $('micMsg').textContent = '';
    const r = new SR(); rec = r;
    r.lang = navigator.language || 'en-IN';
    r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    r.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) $('note').value = ($('note').value + ' ' + t).trim(); else interim += t;
      }
      $('heard').textContent = interim;
    };
    r.onerror = e => { $('micMsg').textContent = micMessage(e.error); };
    r.onend = micIdle;
    try { r.start(); } catch (e) { micIdle(); $('micMsg').textContent = micMessage(e && e.name === 'InvalidStateError' ? '' : 'not-allowed'); return; }
    $('mic').classList.add('on'); $('micLabel').textContent = 'Listening… tap to stop';
  };

  // ---------- save: instant for the person, uploads happen in the background ----------
  function status(msg, kind) { $('status').textContent = msg; $('status').className = kind || ''; }
  const jobs = []; // { title, payload, ready, state: sending|done|failed, error, row }
  let running = 0;
  const CONCURRENCY = 3;

  function paintJob(j) {
    j.row.className = 'job ' + j.state;
    j.row.querySelector('.s').textContent = j.state === 'sending' ? 'Sending…' : j.state === 'done' ? 'Saved' : 'Not saved';
    let b = j.row.querySelector('button');
    if (j.state === 'failed' && !b) {
      b = el('button', 'ghost', 'Retry'); b.type = 'button';
      b.onclick = () => { j.state = 'queued'; j.row.className = 'job sending'; b.remove(); pump(); paintJob(j); };
      j.row.appendChild(b);
    }
    if (j.state === 'failed') j.row.title = j.error || '';
    if (j.state === 'done') setTimeout(() => { if (j.row.parentNode) j.row.remove(); }, 4000);
  }
  async function attempt(j) {
    const payload = Object.assign({}, j.payload);
    if (j.ready) payload.image = await j.ready;
    let res;
    try { res = await send(payload); }
    catch (e) { res = await send(payload); } // one quiet retry for flaky mobile data
    if (!res || !res.ok) throw new Error(res && res.error || 'save failed');
  }
  function pump() {
    while (running < CONCURRENCY) {
      const j = jobs.find(x => x.state === 'queued');
      if (!j) break;
      j.state = 'sending'; running++; paintJob(j);
      attempt(j).then(() => { j.state = 'done'; }, err => {
        j.state = 'failed'; j.error = String(err && err.message || err);
        if (/passcode/.test(j.error)) { showSetup(true); status('Wrong passcode. Enter it again.', 'bad'); }
        if (/sign in/i.test(j.error) && googleMode()) { $('googleBar').style.display = 'block'; status('Sign in with Google, then tap Retry.', 'bad'); }
      }).then(() => { running--; paintJob(j); pump(); });
    }
  }
  function enqueue(title, payload, ready) {
    const row = el('div', 'job sending');
    row.appendChild(el('span', 'dot')); row.appendChild(el('span', 't', title)); row.appendChild(el('span', 's', 'Sending…'));
    $('queue').insertBefore(row, $('queue').firstChild);
    jobs.push({ title, payload, ready, state: 'queued', row });
    pump();
  }
  window.addEventListener('beforeunload', e => { if (jobs.some(j => j.state === 'queued' || j.state === 'sending')) { e.preventDefault(); e.returnValue = ''; } });

  $('save').onclick = () => {
    if (!configured()) { showSetup(true); return; }
    const note = $('note').value.trim(), url = $('url').value.trim();
    if (!picked.length && !url && !note) { status('Add a photo, a link or a note first.', 'bad'); return; }
    if (picked.length) {
      picked.forEach((p, i) => { enqueue('Photo' + (picked.length > 1 ? ' ' + (i + 1) : '') + (note ? ' · ' + note.slice(0, 30) : ''), { note, url: i === 0 ? url : '' }, p.ready); URL.revokeObjectURL(p.thumb); });
    } else {
      enqueue(url || note.slice(0, 40), { url, note }, null);
    }
    picked = []; renderPreview(); $('note').value = ''; $('url').value = '';
    if (rec) rec.abort();
    status('On its way. You can take the next one.', 'ok');
  };
  startGoogle();
})();
</script>
</body>
</html>
`;
