const { app, BrowserWindow, ipcMain, dialog, protocol, shell, nativeImage, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { LocalStore, SheetsStore, mimeFor } = require('./src/store');
const ai = require('./src/ai');
const links = require('./src/links');

protocol.registerSchemesAsPrivileged([{ scheme: 'dcimg', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

// Load .env (next to the app, then in the user data folder). Real environment variables win.
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
loadEnv(path.join(__dirname, '.env'));

let win;
let store;
const userDir = () => app.getPath('userData');
const configFile = () => path.join(userDir(), 'config.json');

// ---------- settings ----------
function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); } catch (e) { return {}; }
}
function writeConfig(cfg) { fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2)); }
function secret(cfg, key) {
  const v = cfg[key];
  if (!v) return '';
  if (v.enc && safeStorage.isEncryptionAvailable()) { try { return safeStorage.decryptString(Buffer.from(v.enc, 'base64')); } catch (e) { return ''; } }
  return v.plain || '';
}
function seal(value) {
  if (!value) return null;
  return safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(value).toString('base64') } : { plain: value };
}
function aiCfg() {
  const cfg = readConfig(), env = process.env;
  return {
    provider: cfg.provider || env.AI_PROVIDER || 'openrouter',
    openrouterKey: secret(cfg, 'openrouterKey') || env.OPENROUTER_API_KEY || '',
    openrouterModel: cfg.openrouterModel || env.OPENROUTER_MODEL || '',
    geminiKey: secret(cfg, 'geminiKey') || env.GEMINI_API_KEY || '',
    geminiModel: cfg.geminiModel || env.GEMINI_MODEL || '',
  };
}
const aiReady = () => ai.resolve(aiCfg()).ready;

function openStore() {
  const cfg = readConfig();
  if (cfg.mode === 'sheets') {
    store = new SheetsStore({ endpoint: cfg.endpoint, passcode: secret(cfg, 'passcode'), cacheDir: path.join(userDir(), 'sheets-cache') });
  } else {
    store = new LocalStore(path.join(userDir(), 'local-data'));
  }
}

// ---------- images ----------
function prepImage(buffer, maxSide = 1600) {
  let img = nativeImage.createFromBuffer(buffer);
  if (img.isEmpty()) throw new Error('This file is not an image Electron can read (JPEG, PNG, WebP, GIF).');
  let { width, height } = img.getSize();
  if (Math.max(width, height) > maxSide) {
    img = width >= height ? img.resize({ width: maxSide, quality: 'best' }) : img.resize({ height: maxSide, quality: 'best' });
    ({ width, height } = img.getSize());
  }
  return { buffer: img.toJPEG(85), mime: 'image/jpeg', width, height };
}

async function imageForAI(ref) {
  const raw = await store.readImage(ref);
  return prepImage(raw.buffer, 1400);
}

// ---------- IPC ----------
function handle(name, fn) {
  ipcMain.handle(name, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  });
}

handle('settings:get', () => {
  const cfg = readConfig();
  const active = ai.resolve(aiCfg());
  return {
    mode: cfg.mode || 'local', endpoint: cfg.endpoint || '', hasPasscode: !!secret(cfg, 'passcode'), autoIndex: cfg.autoIndex !== false,
    provider: cfg.provider || '', envProvider: process.env.AI_PROVIDER || '',
    hasOpenrouterKey: !!aiCfg().openrouterKey, openrouterKeyFromEnv: !secret(cfg, 'openrouterKey') && !!process.env.OPENROUTER_API_KEY,
    hasGeminiKey: !!aiCfg().geminiKey, geminiKeyFromEnv: !secret(cfg, 'geminiKey') && !!process.env.GEMINI_API_KEY,
    openrouterModel: cfg.openrouterModel || '', geminiModel: cfg.geminiModel || '', defaults: ai.DEFAULTS,
    hasKey: active.ready, activeProvider: active.provider, activeModel: active.model,
  };
});
handle('settings:set', s => {
  const cfg = readConfig();
  cfg.mode = s.mode === 'sheets' ? 'sheets' : 'local';
  cfg.endpoint = (s.endpoint || '').trim();
  if (s.passcode) cfg.passcode = seal(s.passcode);
  cfg.provider = ['openrouter', 'gemini'].includes(s.provider) ? s.provider : '';
  if (s.openrouterKey) cfg.openrouterKey = seal(s.openrouterKey.trim());
  if (s.geminiKey) cfg.geminiKey = seal(s.geminiKey.trim());
  if (s.clearKeys) { delete cfg.openrouterKey; delete cfg.geminiKey; }
  cfg.openrouterModel = (s.openrouterModel || '').trim();
  cfg.geminiModel = (s.geminiModel || '').trim();
  delete cfg.apiKey; delete cfg.model;
  cfg.autoIndex = !!s.autoIndex;
  writeConfig(cfg);
  openStore();
  return true;
});

handle('store:list', () => store.list());
handle('store:saveItems', items => store.saveItems(items));
handle('store:deleteItems', ids => store.deleteItems(ids));
handle('store:saveGroups', groups => store.saveGroups(groups));
handle('store:deleteGroups', ids => store.deleteGroups(ids));

handle('capture:files', async (filePaths, at) => {
  const out = [];
  for (const [i, p] of filePaths.entries()) {
    const image = prepImage(fs.readFileSync(p));
    image.name = path.basename(p);
    const pos = at ? { placed: true, x: at.x + i * 30, y: at.y + i * 30 } : {};
    out.push(await store.addCapture({ image, title: path.basename(p).replace(/\.\w+$/, ''), ...pos }));
  }
  return out;
});
handle('capture:buffer', async (bytes, at) => {
  const image = prepImage(Buffer.from(bytes));
  return store.addCapture({ image, ...(at ? { placed: true, x: at.x, y: at.y } : {}) });
});
handle('capture:link', (url, note, at) => store.addCapture({ url, note, ...(at ? { placed: true, x: at.x, y: at.y } : {}) }));
handle('capture:note', (note, at) => store.addCapture({ note, ...(at ? { placed: true, x: at.x, y: at.y } : {}) }));
handle('dialog:openImages', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }] });
  return r.canceled ? [] : r.filePaths;
});

// Stage 1: reads the page for links (no key needed), then asks Claude when a key is set.
handle('index:item', async item => {
  const patch = {};
  if (item.kind === 'link' && item.url) {
    const page = await links.readPage(item.url);
    patch.title = item.title || page.title || '';
    patch.summary = page.description || '';
    if (page.image && !item.imageRef) {
      try {
        const img = prepImage((await links.downloadImage(page.image)).buffer, 1200);
        patch.imageRef = await store.setPreviewImage(item, img);
        patch.width = img.width; patch.height = img.height;
      } catch (e) { /* no preview */ }
    }
    if (aiReady()) Object.assign(patch, await ai.indexLink(aiCfg(), item, page));
  } else if (item.kind === 'image' && item.imageRef) {
    if (!aiReady()) throw new Error('Add an OpenRouter or Gemini key (.env or Settings) to index photos.');
    const r = await ai.indexImage(aiCfg(), item, await imageForAI(item.imageRef));
    Object.assign(patch, r);
    if (item.title) delete patch.title;
  } else {
    return {};
  }
  patch.indexedAt = new Date().toISOString();
  return patch;
});

handle('ai:match', (query, candidates) => ai.smartMatch(aiCfg(), query, candidates));

function refFile(item, i) {
  const slug = String(item.title || item.subject || item.kind).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ref';
  return String(i + 1).padStart(2, '0') + '-' + slug + '.jpg';
}

handle('ai:synthesize', async (prompt, items) => {
  const refs = [];
  for (const [i, it] of items.entries()) {
    refs.push({ ...it, file: it.imageRef ? refFile(it, i) : null, image: it.imageRef ? await imageForAI(it.imageRef) : null });
  }
  return ai.synthesize(aiCfg(), prompt, refs);
});

handle('export:bundle', async (brief, items) => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose a folder for the bundle', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = path.join(r.filePaths[0], 'design-brief-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-'));
  fs.mkdirSync(path.join(dir, 'refs'), { recursive: true });
  const index = [];
  for (const [i, it] of items.entries()) {
    const entry = { file: null, title: it.title, note: it.note, url: it.url, subject: it.subject, description: it.description, colors: it.colors, tags: it.tags, summary: it.summary };
    if (it.imageRef) {
      const img = await store.readImage(it.imageRef);
      entry.file = 'refs/' + refFile(it, i);
      fs.writeFileSync(path.join(dir, entry.file), prepImage(img.buffer, 2400).buffer);
    }
    index.push(entry);
  }
  fs.writeFileSync(path.join(dir, 'brief.md'), brief);
  fs.writeFileSync(path.join(dir, 'references.json'), JSON.stringify(index, null, 2));
  shell.showItemInFolder(path.join(dir, 'brief.md'));
  return dir;
});

handle('shell:open', url => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return true; });

// ---------- window ----------
app.whenReady().then(() => {
  protocol.handle('dcimg', async request => {
    try {
      const ref = decodeURIComponent(new URL(request.url).pathname.slice(1));
      const { buffer, mime } = await store.readImage(ref);
      return new Response(buffer, { headers: { 'Content-Type': mime || mimeFor(ref), 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=31536000' } });
    } catch (e) {
      return new Response('not found', { status: 404 });
    }
  });
  try { openStore(); } catch (e) { store = new LocalStore(path.join(userDir(), 'local-data')); }
  win = new BrowserWindow({
    width: 1440, height: 900, backgroundColor: '#121317', title: 'The Taste Canvas',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
});
app.on('window-all-closed', () => app.quit());
