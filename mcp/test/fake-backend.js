/** A stand-in for the Apps Script backend. Preloaded with `node -r` it replaces fetch; records every action it sees. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const items = [
  { id: 'c_1', kind: 'image', createdAt: '2026-01-02T00:00:00Z', title: 'Ochre wall', tags: ['mural', 'texture'], colors: ['#c8402a', '#f0d9a8'], width: 900, height: 1600, imageRef: 'drv1', placed: true, groupId: 'g_1', subject: 'wall painting', details: ['peeling paint'], uses: ['hero background'] },
  { id: 'c_2', kind: 'image', createdAt: '2026-01-03T00:00:00Z', title: 'Blue door', tags: ['door'], colors: ['#2859d2'], width: 1600, height: 900, imageRef: 'local:x.jpg', placed: false, groupId: '' },
  { id: 'c_3', kind: 'link', createdAt: '2026-01-04T00:00:00Z', url: 'https://example.com/a', note: 'nice type', placed: true, groupId: 'g_1', tags: [], colors: [] },
];
const groups = [{ id: 'g_1', label: 'Test canvas' }];
global.__actions = [];
global.fetch = async (url, init) => {
  if (/generativelanguage/.test(url)) return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ids":["c_1","nope"]}' }] } }] }) };
  const b = JSON.parse(init.body);
  global.__actions.push(b.action);
  const out = b.passcode !== 'secret' ? { ok: false, error: 'wrong passcode' }
    : b.action === 'list' ? { ok: true, items, groups }
    : b.action === 'image' ? { ok: true, mime: 'image/png', base64: PNG.toString('base64') }
    : { ok: false, error: 'unknown action' };
  return { text: async () => JSON.stringify(out) };
};
