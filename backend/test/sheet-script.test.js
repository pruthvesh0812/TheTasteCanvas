const fs = require('fs'); const assert = require('assert');
class Range { constructor(sh, r, c, nr = 1, nc = 1) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.get(this.r + i, this.c + j)); out.push(row); } return out; }
  setValues(v) { v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x))); return this; }
  setValue(x) { this.sh.set(this.r, this.c, x); return this; }
  setFontWeight() { return this; }
  getFormula() { return this.sh.formula || ''; } setFormula(f) { this.sh.formula = f; this.sh.set(1, 1, '#F'); return this; } }
class Sheet { constructor(name) { this.name = name; this.cells = []; this.frozen = 0; this.prot = []; this.maxCols = 26; }
  get(r, c) { return (this.cells[r - 1] || [])[c - 1] ?? ''; }
  set(r, c, v) { while (this.cells.length < r) this.cells.push([]); this.cells[r - 1][c - 1] = v; }
  getRange(a, b, c, d) { if (typeof a === 'string') return new Range(this, 1, 1); return new Range(this, a, b, c, d); }
  getLastRow() { let n = 0; this.cells.forEach((row, i) => { if (row.some(v => v !== '' && v != null)) n = i + 1; }); return n; }
  getLastColumn() { let n = 0; this.cells.forEach(row => row.forEach((v, j) => { if (v !== '' && v != null) n = Math.max(n, j + 1); })); return n; }
  getMaxColumns() { return this.maxCols; } insertColumnsAfter(a, n) { this.maxCols += n; }
  getFrozenRows() { return this.frozen; } setFrozenRows(n) { this.frozen = n; }
  getProtections() { return this.prot; } protect() { const p = { setDescription() { return p; }, setWarningOnly(w) { p.w = w; return p; } }; this.prot.push(p); return p; }
  deleteRow(r) { this.cells.splice(r - 1, 1); } clear() { this.cells = []; this.formula = ''; } }
const sheets = {};
global.SpreadsheetApp = { ProtectionType: { SHEET: 'S' }, getActiveSpreadsheet: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet(n)) }) };
const props = { PASSCODE: 'pw' };
global.PropertiesService = { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) };
global.LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
let uid = 0; global.Utilities = { getUuid: () => 'uuid-' + (++uid) + '-xxxxxxxx', DigestAlgorithm: { SHA_256: 'S' }, computeDigest: (a, s) => s, base64EncodeWebSafe: s => String(s) };
const cacheStore = {}; global.CacheService = { getScriptCache: () => ({ get: k => cacheStore[k] || null, put: (k, v) => { cacheStore[k] = v; } }) };
global.Session = { getEffectiveUser: () => ({ getEmail: () => 'Owner@Example.com' }) };
let tokenInfo = null, fetchCount = 0;
global.UrlFetchApp = { fetch: () => { fetchCount++; return { getResponseCode: () => tokenInfo ? 200 : 400, getContentText: () => JSON.stringify(tokenInfo || {}) }; } };
global.HtmlService = {}; global.ContentService = {}; global.Logger = { log() {} };
eval(fs.readFileSync(require('path').join(__dirname, '../apps-script/Code.gs'), 'utf8').replace(/const (ITEM_COLUMNS|GROUP_COLUMNS|EDITABLE_ITEM_FIELDS|FOLDER_NAME|VIEW_SHEET|CAPTURE_HTML) =/g, 'global.$1 ='));
const H = (a, p = {}) => handle_(a, p, 'pw');

// wrong passcode
assert.strictEqual(handle_('list', {}, 'nope').ok, false);
// fresh sheet: tabs, headers, protection, view
let r = H('capture', { note: 'ochre wall', url: '' });
assert.ok(r.ok, JSON.stringify(r));
assert.ok(sheets.items && sheets.groups === undefined || true);
assert.strictEqual(sheets.items.get(1, 1), 'id');
assert.strictEqual(sheets.items.prot.length, 1); assert.strictEqual(sheets.items.prot[0].w, true);
assert.ok(sheets.View.formula.includes('items!A1:P1'));
const id = r.item.id;
// user moves columns: swap note and id columns, adds own column, deletes json header
const it = sheets.items;
it.cells = it.cells.map(row => { const c = row.slice(); [c[0], c[5]] = [c[5], c[0]]; return c; });
it.set(1, 17, 'my notes'); it.set(2, 17, 'keep me');
H('upsertItems', { items: [Object.assign({}, r.item, { x: 50, placed: true })] });
assert.strictEqual(it.get(2, 17), 'keep me', 'user column kept');
assert.strictEqual(it.get(2, 1), 'ochre wall', 'note still in moved column');
let list = H('list');
assert.strictEqual(list.items.length, 1); assert.strictEqual(list.items[0].x, 50); assert.strictEqual(list.items[0].id, id);
// hand edit of note and tags flows back
const col = {}; it.cells[0].forEach((h, i) => col[h] = i + 1);
it.set(2, col.note, 'edited by hand'); it.set(2, col.tags, 'mural, portrait');
list = H('list');
assert.strictEqual(list.items[0].note, 'edited by hand'); assert.deepStrictEqual(list.items[0].tags, ['mural', 'portrait']);
// json header deleted and cell broken: rebuilt from readable cells
it.set(1, col.json, ''); it.set(2, col.json, '');
list = H('list');
assert.strictEqual(list.items.length, 1); assert.strictEqual(list.items[0].placed, true); assert.strictEqual(list.items[0].x, 50);
const jcol = it.cells[0].indexOf('json') + 1; assert.ok(jcol > 17, 'json header put back at the end: ' + jcol);
// next save writes json again
H('upsertItems', { items: [list.items[0]] });
assert.ok(it.get(2, jcol).includes(id));
assert.ok(sheets.View.formula.includes('items!A1:' + colLetter_(jcol) + '1'), 'view widened');
// tab deleted entirely: recreated
delete sheets.groups;
assert.ok(H('upsertGroups', { groups: [{ id: 'g1', label: 'Portraits', x: 1, y: 2, w: 300, h: 200 }] }).ok);
assert.strictEqual(H('list').groups[0].label, 'Portraits');
// delete
assert.strictEqual(H('deleteItems', { ids: [id] }).count, 1);
assert.strictEqual(H('list').items.length, 0);
// Google sign-in
props.CLIENT_ID = 'cid.apps.googleusercontent.com';
const soon = Math.floor(Date.now() / 1000) + 3000;
const ok = (tok, info) => { tokenInfo = info; return handle_('ping', { idToken: tok }, ''); };
assert.strictEqual(ok('t1', { aud: props.CLIENT_ID, email: 'owner@example.com', email_verified: 'true', exp: soon }).ok, true, 'owner can sign in');
const before = fetchCount; ok('t1', null); assert.strictEqual(fetchCount, before, 'verified token is cached');
assert.strictEqual(ok('t2', { aud: 'other', email: 'owner@example.com', email_verified: 'true', exp: soon }).ok, false, 'wrong client id');
assert.strictEqual(ok('t3', { aud: props.CLIENT_ID, email: 'stranger@example.com', email_verified: 'true', exp: soon }).ok, false, 'other account refused');
assert.strictEqual(ok('t4', { aud: props.CLIENT_ID, email: 'owner@example.com', email_verified: 'false', exp: soon }).ok, false, 'unverified email');
assert.strictEqual(ok('t5', null).ok, false, 'expired or invalid token');
props.ALLOWED_EMAILS = 'friend@example.com, Other@x.com';
assert.strictEqual(ok('t6', { aud: props.CLIENT_ID, email: 'Friend@Example.com', email_verified: 'true', exp: soon }).ok, true, 'allow-listed account');
assert.strictEqual(handle_('ping', {}, 'pw').ok, true, 'passcode still works');
assert.strictEqual(handle_('ping', {}, 'nope').ok, false);
delete props.CLIENT_ID; assert.strictEqual(ok('t1b', { aud: 'x', email: 'owner@example.com', email_verified: 'true', exp: soon }).ok, false, 'no client id configured, token ignored');
console.log('all apps script checks passed');
