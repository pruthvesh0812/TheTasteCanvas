/** Reads the library and answers questions about it. Matching is the canvas's own (desktop/renderer/match.js). */
const fs = require('node:fs');
const path = require('node:path');
const M = require('../../desktop/renderer/match.js');
const AI = require('../../desktop/src/ai.js');
const MAX_CANDIDATES = 300;

const TTL_MS = 30_000;
const extFor = mime => (/png/.test(mime) ? '.png' : /webp/.test(mime) ? '.webp' : /gif/.test(mime) ? '.gif' : '.jpg');
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u || ''; } };

/** Same label the canvas shows on a card. */
const label = it => it.title || it.subject || (it.kind === 'link' ? host(it.url) : (it.note || '').slice(0, 40)) || (it.kind === 'image' ? 'Photo' : 'Note');

class Library {
  constructor(client, cacheDir, aiConfig = {}) { this.client = client; this.cacheDir = cacheDir; this.aiConfig = aiConfig; this.snap = null; this.at = 0; }

  async load(refresh = false) {
    if (!this.snap || refresh || Date.now() - this.at > TTL_MS) {
      const { items, groups } = await this.client.list();
      this.snap = { items, groups, byId: new Map(items.map(i => [i.id, i])), groupsById: new Map(groups.map(g => [g.id, g])) };
      this.at = Date.now();
    }
    return this.snap;
  }

  groupLabel(snap, it) { const g = it.groupId && snap.groupsById.get(it.groupId); return g ? g.label || '(unnamed group)' : ''; }

  summary(snap, it) {
    return {
      id: it.id, label: label(it), kind: it.kind, shape: M.orientation(it) || undefined,
      subject: it.subject || undefined, tags: it.tags && it.tags.length ? it.tags : undefined,
      colors: it.colors && it.colors.length ? it.colors : undefined,
      where: it.placed ? 'canvas' : 'inbox', group: this.groupLabel(snap, it) || undefined,
      hasImage: this.hasImage(it),
    };
  }

  hasImage(it) { return !!it.imageRef && !String(it.imageRef).startsWith('local:'); }

  /** Items in groups whose label contains `name` (case-insensitive), or whose id equals it. */
  groupIds(snap, name) {
    const n = String(name).trim().toLowerCase();
    return new Set(snap.groups.filter(g => g.id === name || String(g.label || '').toLowerCase().includes(n)).map(g => g.id));
  }

  async search({ query = '', group, where = 'all', kind, limit = 20, refresh = false }) {
    const snap = await this.load(refresh);
    if (!String(query).trim() && !group) throw new Error('Give a query, a group, or both.');
    let pool = snap.items;
    if (where === 'canvas') pool = pool.filter(i => i.placed);
    if (where === 'inbox') pool = pool.filter(i => !i.placed);
    if (kind) pool = pool.filter(i => i.kind === kind);
    if (group) { const ids = this.groupIds(snap, group); pool = pool.filter(i => ids.has(i.groupId)); }
    if (String(query).trim()) pool = pool.filter(i => M.matches(i, query));
    pool = pool.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { total: pool.length, shown: Math.min(limit, pool.length), items: pool.slice(0, limit).map(i => this.summary(snap, i)) };
  }

  /**
   * Ask in plain language, e.g. "warm textures for a landing page". Same as the canvas's Shift+Enter smart gather:
   * the model sees each item's searchable text (never the pictures) and returns the ids that fit.
   */
  async ask({ request, group, where = 'all', kind, limit = 20, refresh = false }) {
    if (!AI.resolve(this.aiConfig).ready) throw new Error('ask_canvas needs an AI key. Add an "ai" block (geminiKey or openrouterKey) to mcp/config.json, or set GEMINI_API_KEY / OPENROUTER_API_KEY. Until then use search_items.');
    const snap = await this.load(refresh);
    let pool = snap.items;
    if (where === 'canvas') pool = pool.filter(i => i.placed);
    if (where === 'inbox') pool = pool.filter(i => !i.placed);
    if (kind) pool = pool.filter(i => i.kind === kind);
    if (group) { const ids = this.groupIds(snap, group); pool = pool.filter(i => ids.has(i.groupId)); }
    pool = pool.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const considered = pool.slice(0, MAX_CANDIDATES);
    if (!considered.length) return { total: 0, shown: 0, items: [] };
    const ids = await AI.smartMatch(this.aiConfig, request, considered.map(i => ({ id: i.id, text: M.keywords(i).replace(/ \u0001 /g, ' | ') })));
    const hits = ids.map(id => snap.byId.get(id)).filter(Boolean);
    return {
      total: hits.length, shown: Math.min(limit, hits.length), items: hits.slice(0, limit).map(i => this.summary(snap, i)),
      note: pool.length > considered.length ? `Only the newest ${MAX_CANDIDATES} of ${pool.length} items were considered; narrow with group/where/kind.` : undefined,
    };
  }

  /** Everything the lens shows, plus the ids and link. */
  async details(id) {
    const snap = await this.load();
    const it = snap.byId.get(id);
    if (!it) throw new Error(`No item with id "${id}". Use search_items to find ids.`);
    return {
      id: it.id, label: label(it), kind: it.kind, shape: M.orientation(it) || undefined,
      size: it.width ? `${it.width}x${it.height}` : undefined, source: it.source, captured: String(it.createdAt || '').slice(0, 10),
      subject: it.subject || undefined, description: it.description || it.summary || undefined, note: it.note || undefined,
      tags: it.tags || [], colors: (it.colors || []).map(hex => ({ hex, name: M.colorName(hex) })),
      details: it.details || [], uses: it.uses || [], url: it.url || undefined,
      where: it.placed ? 'canvas' : 'inbox', group: this.groupLabel(snap, it) || undefined,
      hasImage: this.hasImage(it),
      analysed: !!(it.subject || it.description || it.summary || (it.details || []).length || (it.uses || []).length),
    };
  }

  async groups({ refresh = false } = {}) {
    const snap = await this.load(refresh);
    const inbox = snap.items.filter(i => !i.placed).length;
    const groups = snap.groups.map(g => {
      const members = snap.items.filter(i => i.groupId === g.id);
      return { id: g.id, label: g.label || '(unnamed group)', count: members.length, sample: members.slice(0, 5).map(i => label(i)) };
    });
    const ungrouped = snap.items.filter(i => i.placed && !i.groupId).length;
    return { groups, onCanvasUngrouped: ungrouped, inInbox: inbox, totalItems: snap.items.length };
  }

  /** The picture. Cached on disk so the same image is fetched once; the path is returned for clients that cannot render images. */
  async image(id) {
    const snap = await this.load();
    const it = snap.byId.get(id);
    if (!it) throw new Error(`No item with id "${id}".`);
    if (!it.imageRef) throw new Error(`"${label(it)}" has no image (it is a ${it.kind}).`);
    if (!this.hasImage(it)) throw new Error(`"${label(it)}" has a preview saved only on the desktop app's computer, so it cannot be read here.`);
    const safe = String(it.imageRef).replace(/[^\w-]/g, '');
    const dir = path.join(this.cacheDir, 'images');
    fs.mkdirSync(dir, { recursive: true });
    const hit = fs.readdirSync(dir).find(f => f.startsWith(safe + '.'));
    let file, mime;
    if (hit) { file = path.join(dir, hit); mime = /png/.test(hit) ? 'image/png' : /webp/.test(hit) ? 'image/webp' : /gif/.test(hit) ? 'image/gif' : 'image/jpeg'; }
    else {
      const d = await this.client.image(it.imageRef);
      mime = d.mime || 'image/jpeg';
      file = path.join(dir, safe + extFor(mime));
      fs.writeFileSync(file, Buffer.from(d.base64, 'base64'));
    }
    return { base64: fs.readFileSync(file).toString('base64'), mime, file, label: label(it) };
  }
}

module.exports = { Library, label };
