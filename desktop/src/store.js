/**
 * Data access layer. The renderer only ever sees this interface:
 *   list() -> {items, groups}
 *   saveItems(items) / deleteItems(ids) / saveGroups(groups) / deleteGroups(ids)
 *   addCapture({image?: {buffer, mime, width, height, name}, url?, note?, title?}) -> item
 *   readImage(ref) -> {buffer, mime}
 * LocalStore keeps everything in the app's data folder. SheetsStore talks to the Apps Script
 * backend (Google Sheets + Drive). A later server and database only needs a third class.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const newId = () => 'c_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
const extFor = mime => (/png/.test(mime) ? '.png' : /webp/.test(mime) ? '.webp' : /gif/.test(mime) ? '.gif' : '.jpg');
const mimeFor = file => ({ '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' })[path.extname(file).toLowerCase()] || 'image/jpeg';

function baseItem(p, source) {
  return {
    id: newId(), kind: p.image ? 'image' : p.url ? 'link' : 'note', createdAt: new Date().toISOString(), source,
    title: p.title || '', note: p.note || '', url: p.url || '', imageRef: '',
    width: (p.image && p.image.width) || 0, height: (p.image && p.image.height) || 0,
    tags: [], colors: [], placed: !!p.placed, x: p.x || 0, y: p.y || 0, groupId: '',
  };
}

class LocalStore {
  constructor(dir) {
    this.dir = dir;
    this.imgDir = path.join(dir, 'images');
    this.dbFile = path.join(dir, 'db.json');
    fs.mkdirSync(this.imgDir, { recursive: true });
    this.db = fs.existsSync(this.dbFile) ? JSON.parse(fs.readFileSync(this.dbFile, 'utf8')) : { items: [], groups: [] };
  }
  flush() {
    const tmp = this.dbFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 1));
    fs.renameSync(tmp, this.dbFile);
  }
  async list() { return { items: this.db.items, groups: this.db.groups }; }
  upsert(key, records) {
    const byId = new Map(this.db[key].map(r => [r.id, r]));
    records.forEach(r => byId.set(r.id, r));
    this.db[key] = [...byId.values()];
    this.flush();
    return records.length;
  }
  remove(key, ids) {
    const set = new Set(ids);
    const before = this.db[key].length;
    this.db[key] = this.db[key].filter(r => !set.has(r.id));
    this.flush();
    return before - this.db[key].length;
  }
  async saveItems(items) { return this.upsert('items', items); }
  async deleteItems(ids) {
    this.db.items.filter(i => ids.includes(i.id) && i.imageRef).forEach(i => {
      const f = path.join(this.imgDir, path.basename(i.imageRef.replace(/^local:/, '')));
      if (fs.existsSync(f)) fs.unlinkSync(f);
    });
    return this.remove('items', ids);
  }
  async saveGroups(groups) { return this.upsert('groups', groups); }
  async deleteGroups(ids) { return this.remove('groups', ids); }
  async addCapture(p) {
    const item = baseItem(p, 'desktop');
    if (p.image) {
      const file = item.id + extFor(p.image.mime);
      fs.writeFileSync(path.join(this.imgDir, file), p.image.buffer);
      item.imageRef = 'local:' + file;
    }
    this.upsert('items', [item]);
    return item;
  }
  async setPreviewImage(item, image) {
    const file = item.id + '-preview' + extFor(image.mime);
    fs.writeFileSync(path.join(this.imgDir, file), image.buffer);
    return 'local:' + file;
  }
  async readImage(ref) {
    const file = path.join(this.imgDir, path.basename(String(ref).replace(/^local:/, '')));
    return { buffer: fs.readFileSync(file), mime: mimeFor(file) };
  }
}

class SheetsStore {
  constructor({ endpoint, passcode, cacheDir }) {
    if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(endpoint || '')) throw new Error('The Apps Script URL should start with https://script.google.com/');
    this.endpoint = endpoint;
    this.passcode = passcode;
    this.cacheDir = cacheDir;
    fs.mkdirSync(cacheDir, { recursive: true });
    this.local = new LocalStore(path.join(cacheDir, 'local-previews')); // link previews saved on desktop
  }
  async call(action, payload = {}) {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, passcode: this.passcode, ...payload }),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('The backend did not answer with JSON. Check the deployment URL and that access is set to Anyone.'); }
    if (!data.ok) throw new Error(data.error || 'backend error');
    return data;
  }
  async list() { const d = await this.call('list'); return { items: d.items, groups: d.groups }; }
  async saveItems(items) { return (await this.call('upsertItems', { items })).count; }
  async deleteItems(ids) { return (await this.call('deleteItems', { ids })).count; }
  async saveGroups(groups) { return (await this.call('upsertGroups', { groups })).count; }
  async deleteGroups(ids) { return (await this.call('deleteGroups', { ids })).count; }
  async addCapture(p) {
    const payload = { url: p.url || '', note: p.note || '', title: p.title || '', source: 'desktop' };
    if (p.image) payload.image = { base64: p.image.buffer.toString('base64'), mime: p.image.mime, name: p.image.name || 'image', width: p.image.width, height: p.image.height };
    const { item } = await this.call('capture', payload);
    if (p.placed) {
      Object.assign(item, { placed: true, x: p.x || 0, y: p.y || 0 });
      await this.saveItems([item]);
    }
    return item;
  }
  async setPreviewImage(item, image) { return this.local.setPreviewImage(item, image); }
  async readImage(ref) {
    if (String(ref).startsWith('local:')) return this.local.readImage(ref);
    const safe = String(ref).replace(/[^\w-]/g, '');
    const cached = fs.readdirSync(this.cacheDir).find(f => f.startsWith(safe + '.'));
    if (cached) return { buffer: fs.readFileSync(path.join(this.cacheDir, cached)), mime: mimeFor(cached) };
    const d = await this.call('image', { ref });
    const buffer = Buffer.from(d.base64, 'base64');
    fs.writeFileSync(path.join(this.cacheDir, safe + extFor(d.mime)), buffer);
    return { buffer, mime: d.mime };
  }
}

module.exports = { LocalStore, SheetsStore, mimeFor };
