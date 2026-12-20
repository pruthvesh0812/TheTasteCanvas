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
    checkPasscode_(passcode);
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

function checkPasscode_(passcode) {
  const expected = PropertiesService.getScriptProperties().getProperty('PASSCODE');
  if (!expected) throw new Error('PASSCODE is not set in Script Properties');
  if (String(passcode || '') !== expected) throw new Error('wrong passcode');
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
<meta name="theme-color" content="#14161a">
<title>The Taste Canvas capture</title>
<style>
  :root { --bg:#14161a; --panel:#1d2026; --line:#2c3038; --text:#eef0f3; --muted:#9aa1ad; --accent:#f2b84b; --ok:#6fcf97; --bad:#ff7a7a; }
  * { box-sizing: border-box; }
  body { margin:0; font:16px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:var(--bg); color:var(--text); }
  main { max-width:520px; margin:0 auto; padding:20px 16px 40px; }
  h1 { font-size:20px; margin:4px 0 16px; }
  .big { display:flex; gap:10px; }
  .big label, .big button { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; min-height:110px;
    border-radius:16px; border:1px solid var(--line); background:var(--panel); color:var(--text); font-size:16px; font-weight:600; cursor:pointer; }
  .big label.primary { background:var(--accent); color:#1b1400; border-color:var(--accent); }
  .big svg { width:30px; height:30px; }
  input[type=file] { display:none; }
  .field { margin-top:14px; }
  .field span { display:block; font-size:13px; color:var(--muted); margin-bottom:6px; }
  input[type=url], input[type=password], input[type=text], textarea { width:100%; padding:12px; border-radius:12px; border:1px solid var(--line); background:var(--panel); color:var(--text); font:inherit; }
  textarea { min-height:84px; resize:vertical; }
  .row { display:flex; gap:8px; align-items:center; }
  .row > *:first-child { flex:1; }
  .ghost { padding:12px 14px; border-radius:12px; border:1px solid var(--line); background:transparent; color:var(--text); font:inherit; cursor:pointer; }
  .ghost.on { border-color:var(--bad); color:var(--bad); }
  #preview { display:none; margin-top:14px; gap:8px; flex-wrap:wrap; }
  #preview img { width:88px; height:88px; object-fit:cover; border-radius:10px; border:1px solid var(--line); }
  #save { width:100%; margin-top:18px; min-height:52px; border-radius:26px; border:0; background:var(--accent); color:#1b1400; font:600 17px system-ui, sans-serif; cursor:pointer; }
  #save:disabled { opacity:.5; }
  #status { min-height:22px; margin-top:12px; color:var(--muted); font-size:14px; }
  #status.ok { color:var(--ok); } #status.bad { color:var(--bad); }
  #recent { margin-top:22px; border-top:1px solid var(--line); padding-top:12px; font-size:14px; color:var(--muted); }
  #recent div { padding:6px 0; border-bottom:1px solid var(--line); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  #setup { display:none; }
  .hint { font-size:13px; color:var(--muted); margin-top:6px; }
</style>
</head>
<body>
<main>
  <h1>Capture inspiration</h1>

  <section id="setup">
    <div class="field" id="endpointField"><span>Backend URL (your Apps Script /exec link)</span><input id="endpoint" type="url" placeholder="https://script.google.com/macros/s/…/exec"></div>
    <div class="field"><span>Passcode (the PASSCODE you set in Script Properties)</span><input id="passcode" type="password" autocomplete="off"></div>
    <button id="saveSetup" class="ghost" style="margin-top:12px;width:100%">Save on this phone</button>
    <p class="hint">Kept only in this browser's storage. You enter it once.</p>
  </section>

  <section id="form">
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
      <div class="row"><textarea id="note" placeholder="The rhythm of the tiles, the warm ochre…"></textarea></div>
      <button id="mic" class="ghost" type="button" style="margin-top:8px">Speak a note</button>
    </div>

    <button id="save">Save to inbox</button>
    <div id="status"></div>
    <div id="recent"></div>
    <p class="hint"><a href="#" id="resetSetup" style="color:var(--muted)">Change backend or passcode</a></p>
  </section>
</main>

<script>
(function () {
  const $ = id => document.getElementById(id);
  const inAppsScript = typeof google !== 'undefined' && google.script && google.script.run;
  const store = window.localStorage;
  let files = [];

  // ---------- setup ----------
  function configured() { return !!store.getItem('dc.passcode') && (inAppsScript || !!store.getItem('dc.endpoint')); }
  function showSetup(on) { $('setup').style.display = on ? 'block' : 'none'; $('form').style.display = on ? 'none' : 'block'; }
  if (inAppsScript) $('endpointField').style.display = 'none';
  $('endpoint').value = store.getItem('dc.endpoint') || '';
  $('saveSetup').onclick = () => {
    if (!inAppsScript) store.setItem('dc.endpoint', $('endpoint').value.trim());
    store.setItem('dc.passcode', $('passcode').value);
    $('passcode').value = '';
    showSetup(!configured());
  };
  $('resetSetup').onclick = e => { e.preventDefault(); showSetup(true); };
  showSetup(!configured());

  // ---------- transport ----------
  function send(payload) {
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

  // ---------- images ----------
  function shrink(file, max = 1600) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = c.toDataURL('image/jpeg', 0.85);
        URL.revokeObjectURL(img.src);
        resolve({ base64: dataUrl.split(',')[1], mime: 'image/jpeg', name: (file.name || 'photo').replace(/\.\w+$/, '') + '.jpg', width: w, height: h });
      };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }
  function onFiles(list) {
    files = files.concat(Array.from(list || []));
    const box = $('preview'); box.innerHTML = '';
    files.forEach(f => { const i = document.createElement('img'); i.src = URL.createObjectURL(f); box.appendChild(i); });
    box.style.display = files.length ? 'flex' : 'none';
  }
  $('camera').onchange = e => onFiles(e.target.files);
  $('upload').onchange = e => onFiles(e.target.files);

  // ---------- voice note (Chrome on Android supports this) ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) $('mic').style.display = 'none';
  let rec = null;
  $('mic').onclick = () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.interimResults = false; rec.lang = navigator.language || 'en-IN';
    rec.onresult = e => { const t = Array.from(e.results).map(r => r[0].transcript).join(' '); $('note').value = ($('note').value + ' ' + t).trim(); };
    rec.onend = () => { rec = null; $('mic').classList.remove('on'); $('mic').textContent = 'Speak a note'; };
    rec.start(); $('mic').classList.add('on'); $('mic').textContent = 'Listening… tap to stop';
  };

  // ---------- save ----------
  function status(msg, kind) { $('status').textContent = msg; $('status').className = kind || ''; }
  function addRecent(text) {
    const list = JSON.parse(store.getItem('dc.recent') || '[]'); list.unshift(text);
    store.setItem('dc.recent', JSON.stringify(list.slice(0, 5))); renderRecent();
  }
  function renderRecent() {
    const list = JSON.parse(store.getItem('dc.recent') || '[]');
    $('recent').innerHTML = list.length ? '<b>Saved recently</b>' : '';
    list.forEach(t => { const d = document.createElement('div'); d.textContent = t; $('recent').appendChild(d); });
  }
  renderRecent();

  $('save').onclick = async () => {
    const note = $('note').value.trim(), url = $('url').value.trim();
    if (!files.length && !url && !note) { status('Add a photo, a link or a note first.', 'bad'); return; }
    $('save').disabled = true;
    try {
      const jobs = [];
      if (files.length) {
        for (let i = 0; i < files.length; i++) {
          status('Saving photo ' + (i + 1) + ' of ' + files.length + '…');
          const image = await shrink(files[i]);
          const res = await send({ image, note, url: i === 0 ? url : '' });
          if (!res || !res.ok) throw new Error(res && res.error || 'save failed');
          jobs.push(res.item);
        }
      } else {
        status('Saving…');
        const res = await send({ url, note });
        if (!res || !res.ok) throw new Error(res && res.error || 'save failed');
        jobs.push(res.item);
      }
      addRecent(new Date().toLocaleTimeString() + ' · ' + (files.length ? files.length + ' photo' + (files.length > 1 ? 's' : '') : (url || note).slice(0, 60)));
      files = []; onFiles([]); $('note').value = ''; $('url').value = ''; $('camera').value = ''; $('upload').value = '';
      status('Saved to your inbox.', 'ok');
    } catch (err) {
      status('Not saved: ' + (err && err.message || err), 'bad');
      if (String(err).includes('passcode')) showSetup(true);
    } finally {
      $('save').disabled = false;
    }
  };
})();
</script>
</body>
</html>
`;
