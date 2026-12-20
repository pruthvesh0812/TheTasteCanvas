/**
 * Browser backend for the canvas: the same window.dc interface the Electron preload provides,
 * so desktop/renderer runs unchanged on GitHub Pages.
 *  - "On this computer only" keeps everything in this browser (IndexedDB).
 *  - "Google Sheets" talks to your Apps Script /exec URL, the same library as the desktop app and the phone.
 *  - AI calls go straight from the browser to OpenRouter or Gemini with the key you paste in Settings.
 * Settings, keys and the passcode live in this browser's localStorage only. They are never in the repo.
 */
(() => {
  const AI = window.DCAI;
  const CFG = 'dcw.cfg';
  const readCfg = () => { try { return JSON.parse(localStorage.getItem(CFG) || '{}'); } catch (e) { return {}; } };
  const writeCfg = c => localStorage.setItem(CFG, JSON.stringify(c));
  const aiCfg = () => { const c = readCfg(); return { provider: c.provider || '', openrouterKey: c.openrouterKey || '', openrouterModel: c.openrouterModel || '', geminiKey: c.geminiKey || '', geminiModel: c.geminiModel || '' }; };
  const newId = () => 'c_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);

  // ---------- tiny IndexedDB wrapper ----------
  const dbp = new Promise((res, rej) => {
    const r = indexedDB.open('taste-canvas', 1);
    r.onupgradeneeded = () => { ['items', 'groups', 'images'].forEach(n => r.result.createObjectStore(n, n === 'images' ? undefined : { keyPath: 'id' })); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const db = await dbp;
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode), out = fn(t.objectStore(store));
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined); t.onerror = () => rej(t.error);
    });
  };
  const idb = {
    all: s => tx(s, 'readonly', st => st.getAll()),
    put: (s, rows) => tx(s, 'readwrite', st => rows.forEach(r => st.put(r))),
    del: (s, ids) => tx(s, 'readwrite', st => ids.forEach(i => st.delete(i))),
    getBlob: k => tx('images', 'readonly', st => st.get(k)),
    putBlob: (k, b) => tx('images', 'readwrite', st => st.put(b, k)),
    delBlob: k => tx('images', 'readwrite', st => st.delete(k)),
  };

  // ---------- images ----------
  async function prep(blob, maxSide = 1600, q = 0.85) {
    let bmp;
    try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { throw new Error('This file is not an image the browser can read (JPEG, PNG, WebP, GIF).'); }
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(bmp, 0, 0, w, h); bmp.close && bmp.close();
    const out = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    return { blob: out, mime: 'image/jpeg', width: w, height: h };
  }
  const toB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
  const fromB64 = (b64, mime) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type: mime }); };

  // ---------- stores ----------
  function baseItem(p, source) {
    return { id: newId(), kind: p.image ? 'image' : p.url ? 'link' : 'note', createdAt: new Date().toISOString(), source,
      title: p.title || '', note: p.note || '', url: p.url || '', imageRef: '', width: (p.image && p.image.width) || 0, height: (p.image && p.image.height) || 0,
      tags: [], colors: [], placed: !!p.placed, x: p.x || 0, y: p.y || 0, groupId: '' };
  }
  const merge = async (store, rows) => {
    const by = new Map((await idb.all(store)).map(r => [r.id, r]));
    rows.forEach(r => by.set(r.id, r)); await idb.put(store, rows); return rows.length;
  };

  const localStore = {
    list: async () => ({ items: await idb.all('items'), groups: await idb.all('groups') }),
    saveItems: items => merge('items', items),
    saveGroups: groups => merge('groups', groups),
    async deleteItems(ids) {
      const items = (await idb.all('items')).filter(i => ids.includes(i.id));
      for (const i of items) if (i.imageRef) await idb.delBlob(i.imageRef);
      await idb.del('items', ids); return ids.length;
    },
    deleteGroups: async ids => { await idb.del('groups', ids); return ids.length; },
    async addCapture(p) {
      const item = baseItem(p, 'web');
      if (p.image) { item.imageRef = 'local:' + item.id + '.jpg'; await idb.putBlob(item.imageRef, p.image.blob); }
      await idb.put('items', [item]); return item;
    },
    async setPreviewImage(item, image) { const ref = 'local:' + item.id + '-preview.jpg'; await idb.putBlob(ref, image.blob); return ref; },
    readImage: async ref => { const b = await idb.getBlob(ref); if (!b) throw new Error('image missing'); return b; },
  };

  // ---------- Google sign-in (an alternative to the passcode) ----------
  const auth = (() => {
    let token = sessionStorage.getItem('dcw.idt') || '', exp = Number(sessionStorage.getItem('dcw.idt.exp') || 0), ready = null, inited = false;
    const waiters = [];
    const clientId = () => readCfg().clientId || (window.DC_SITE && window.DC_SITE.clientId) || '';
    const valid = () => !!token && exp * 1000 > Date.now() + 60000;
    const load = () => (ready = ready || new Promise((res, rej) => {
      if (window.google && google.accounts && google.accounts.id) return res();
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => res(); s.onerror = () => rej(new Error('Could not load Google sign-in. Are you offline?'));
      document.head.appendChild(s);
    }));
    function onCredential(r) {
      token = r.credential;
      exp = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp;
      sessionStorage.setItem('dcw.idt', token); sessionStorage.setItem('dcw.idt.exp', String(exp));
      waiters.splice(0).forEach(w => w.res(token));
      window.dispatchEvent(new Event('dc-signed-in'));
    }
    async function init() {
      if (!clientId()) throw new Error('Add your Google client ID in Settings first.');
      await load();
      if (!inited) { google.accounts.id.initialize({ client_id: clientId(), callback: onCredential, auto_select: true, cancel_on_tap_outside: false }); inited = true; }
    }
    async function get() {
      if (valid()) return token;
      await init();
      return new Promise((res, rej) => {
        const w = { res, rej }; waiters.push(w);
        google.accounts.id.prompt();
        setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); window.dispatchEvent(new Event('dc-need-signin')); rej(new Error('Sign in with Google (use the button at the bottom left), then try again.')); } }, 12000);
      });
    }
    async function button(el) { await init(); google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' }); }
    return { get, button, valid };
  })();
  window.dcWebAuth = auth;
  // When silent sign-in is not possible, show a Google button in the corner.
  (() => {
    let box;
    window.addEventListener('dc-need-signin', async () => {
      if (box || auth.valid()) return;
      box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:270px;bottom:18px;z-index:80;background:#fbf8f1;border:1px solid #e3dbcb;border-radius:12px;padding:10px 12px;box-shadow:0 6px 18px rgba(43,38,34,.2);font:14px system-ui';
      box.innerHTML = '<div style="margin-bottom:6px">Sign in to reach your library</div><div id="dcwGoogleBtn"></div>';
      document.body.appendChild(box);
      try { await auth.button(box.querySelector('#dcwGoogleBtn')); } catch (e) { box.textContent = String(e.message || e); }
    });
    window.addEventListener('dc-signed-in', () => { if (box) { box.remove(); box = null; } const b = document.getElementById('btnSync'); if (b) b.click(); });
  })();

  const sheetsStore = {
    async call(action, payload = {}) {
      const c = readCfg();
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(c.endpoint || '')) throw new Error('The Apps Script URL should start with https://script.google.com/');
      const cred = c.authMode === 'google' ? { idToken: await auth.get() } : { passcode: c.passcode || '' };
      const res = await fetch(c.endpoint, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, ...cred, ...payload }) });
      let data; try { data = JSON.parse(await res.text()); } catch (e) { throw new Error('The backend did not answer with JSON. Check the deployment URL and that access is set to Anyone.'); }
      if (!data.ok) throw new Error(data.error || 'backend error');
      return data;
    },
    async list() { const d = await this.call('list'); return { items: d.items, groups: d.groups }; },
    async saveItems(items) { return (await this.call('upsertItems', { items })).count; },
    async deleteItems(ids) { return (await this.call('deleteItems', { ids })).count; },
    async saveGroups(groups) { return (await this.call('upsertGroups', { groups })).count; },
    async deleteGroups(ids) { return (await this.call('deleteGroups', { ids })).count; },
    async addCapture(p) {
      const payload = { url: p.url || '', note: p.note || '', title: p.title || '', source: 'web' };
      if (p.image) payload.image = { base64: await toB64(p.image.blob), mime: p.image.mime, name: p.image.name || 'image', width: p.image.width, height: p.image.height };
      const { item } = await this.call('capture', payload);
      if (p.placed) { Object.assign(item, { placed: true, x: p.x || 0, y: p.y || 0 }); await this.saveItems([item]); }
      return item;
    },
    setPreviewImage: (item, image) => localStore.setPreviewImage(item, image),
    async readImage(ref) {
      if (String(ref).startsWith('local:')) return localStore.readImage(ref);
      const key = 'sheets:' + ref, hit = await idb.getBlob(key);
      if (hit) return hit;
      const d = await this.call('image', { ref });
      const blob = fromB64(d.base64, d.mime); await idb.putBlob(key, blob); return blob;
    },
  };
  const store = () => (readCfg().mode === 'sheets' ? sheetsStore : localStore);

  // ---------- image URLs: blob URLs, filled in as images load ----------
  const urls = new Map(), pending = new Map();
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==#';
  function load(ref) {
    if (urls.has(ref)) return Promise.resolve(urls.get(ref));
    if (!pending.has(ref)) pending.set(ref, store().readImage(ref).then(b => { const u = URL.createObjectURL(b); urls.set(ref, u); return u; }).finally(() => pending.delete(ref)));
    return pending.get(ref);
  }
  window.dcImgUrl = ref => urls.get(ref) || BLANK + encodeURIComponent(ref);
  window.dcImgUrlAsync = load;
  function fill(img) {
    const src = img.getAttribute('src') || '';
    if (!src.startsWith(BLANK) || src === BLANK) return;
    const ref = decodeURIComponent(src.slice(BLANK.length));
    load(ref).then(u => { if ((img.getAttribute('src') || '') === src) img.src = u; }).catch(() => {});
  }
  new MutationObserver(list => list.forEach(m => {
    if (m.type === 'attributes') fill(m.target);
    else m.addedNodes.forEach(n => { if (n.nodeType === 1) { if (n.tagName === 'IMG') fill(n); else n.querySelectorAll('img').forEach(fill); } });
  })).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });

  // ---------- AI helpers ----------
  async function imageForAI(ref) {
    const p = await prep(await store().readImage(ref), 1400);
    return { base64: await toB64(p.blob), mime: p.mime };
  }
  const refFile = (item, i) => (String(i + 1).padStart(2, '0') + '-' + (String(item.title || item.subject || item.kind).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ref') + '.jpg');
  const download = (name, text) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };

  const at = a => (a ? { placed: true, x: a.x, y: a.y } : {});
  const fileList = files => Array.from(files || []);

  window.dc = {
    settings: {
      async get() {
        const c = readCfg(), active = AI.resolve(aiCfg());
        return { mode: c.mode || 'local', endpoint: c.endpoint || '', hasPasscode: !!c.passcode, authMode: c.authMode === 'google' ? 'google' : 'passcode', clientId: c.clientId || '', siteClientId: (window.DC_SITE && window.DC_SITE.clientId) || '', autoIndex: c.autoIndex !== false,
          provider: c.provider || '', envProvider: '', hasOpenrouterKey: !!c.openrouterKey, openrouterKeyFromEnv: false, hasGeminiKey: !!c.geminiKey, geminiKeyFromEnv: false,
          openrouterModel: c.openrouterModel || '', geminiModel: c.geminiModel || '', defaults: AI.DEFAULTS, hasKey: active.ready, activeProvider: active.provider, activeModel: active.model };
      },
      async set(s) {
        const c = readCfg();
        c.mode = s.mode === 'sheets' ? 'sheets' : 'local'; c.endpoint = (s.endpoint || '').trim();
        if (s.passcode) c.passcode = s.passcode;
        c.authMode = s.authMode === 'google' ? 'google' : 'passcode'; c.clientId = (s.clientId || '').trim();
        c.provider = ['openrouter', 'gemini'].includes(s.provider) ? s.provider : '';
        if (s.openrouterKey) c.openrouterKey = s.openrouterKey.trim();
        if (s.geminiKey) c.geminiKey = s.geminiKey.trim();
        if (s.clearKeys) { delete c.openrouterKey; delete c.geminiKey; }
        c.openrouterModel = (s.openrouterModel || '').trim(); c.geminiModel = (s.geminiModel || '').trim(); c.autoIndex = !!s.autoIndex;
        writeCfg(c); urls.clear(); return true;
      },
    },
    store: { list: () => store().list(), saveItems: i => store().saveItems(i), deleteItems: i => store().deleteItems(i), saveGroups: g => store().saveGroups(g), deleteGroups: i => store().deleteGroups(i) },
    capture: {
      async files(files, pos) {
        const out = [];
        for (const [i, f] of fileList(files).entries()) {
          const image = await prep(f); image.name = f.name || 'image';
          out.push(await store().addCapture({ image, title: (f.name || '').replace(/\.\w+$/, ''), ...(pos ? { placed: true, x: pos.x + i * 30, y: pos.y + i * 30 } : {}) }));
        }
        return out;
      },
      async buffer(bytes, pos) { return store().addCapture({ image: await prep(new Blob([bytes])), ...at(pos) }); },
      link: async (url, note, pos) => store().addCapture({ url, note, ...at(pos) }),
      note: async (note, pos) => store().addCapture({ note, ...at(pos) }),
    },
    pathForFile: f => f, // the browser keeps the File itself in place of a path
    openImages: () => new Promise(res => {
      const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.multiple = true;
      i.onchange = () => res(fileList(i.files)); i.oncancel = () => res([]); i.click();
    }),
    async index(item) {
      const patch = {}, cfg = aiCfg(), ready = AI.resolve(cfg).ready;
      if (item.kind === 'link' && item.url) {
        // A browser cannot read other sites' pages (CORS), so a link is indexed from its address and your note.
        let host = ''; try { host = new URL(item.url).hostname.replace(/^www\./, ''); } catch (e) { /* keep empty */ }
        patch.title = item.title || host;
        if (ready) Object.assign(patch, await AI.indexLink(cfg, item, { title: '', description: '', text: '' }));
      } else if (item.kind === 'image' && item.imageRef) {
        if (!ready) throw new Error('Add an OpenRouter or Gemini key in Settings to index photos.');
        Object.assign(patch, await AI.indexImage(cfg, item, await imageForAI(item.imageRef)));
        if (item.title) delete patch.title;
      } else return {};
      patch.indexedAt = new Date().toISOString(); return patch;
    },
    smartMatch: (query, candidates) => AI.smartMatch(aiCfg(), query, candidates),
    async synthesize(prompt, items) {
      const refs = [];
      for (const [i, it] of items.entries()) refs.push({ ...it, file: it.imageRef ? refFile(it, i) : null, image: it.imageRef ? await imageForAI(it.imageRef) : null });
      return AI.synthesize(aiCfg(), prompt, refs);
    },
    async exportBundle(brief, items) {
      const index = items.map(it => ({ file: null, title: it.title, note: it.note, url: it.url, subject: it.subject, description: it.description, colors: it.colors, tags: it.tags, summary: it.summary }));
      if (window.showDirectoryPicker) {
        const root = await window.showDirectoryPicker({ mode: 'readwrite' });
        const name = 'design-brief-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        const dir = await root.getDirectoryHandle(name, { create: true }), refs = await dir.getDirectoryHandle('refs', { create: true });
        const write = async (d, n, data) => { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(data); await w.close(); };
        for (const [i, it] of items.entries()) if (it.imageRef) { index[i].file = 'refs/' + refFile(it, i); await write(refs, refFile(it, i), (await prep(await store().readImage(it.imageRef), 2400)).blob); }
        await write(dir, 'brief.md', brief); await write(dir, 'references.json', JSON.stringify(index, null, 2));
        return name;
      }
      download('brief.md', brief); return 'brief.md (your browser downloads only the text; use Chrome or Edge to save the images too)';
    },
    open: url => { if (/^https?:\/\//.test(url)) window.open(url, '_blank', 'noopener'); return true; },
  };
  window.dcWeb = true;
  document.title = 'The Taste Canvas';
})();
