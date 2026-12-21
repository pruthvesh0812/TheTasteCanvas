const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { ReadOnlyClient } = require('../src/client.js');

const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-mcp-'));
const env = { ...process.env, TASTE_CANVAS_URL: 'https://script.google.com/macros/s/x/exec', TASTE_CANVAS_PASSCODE: 'secret', TASTE_CANVAS_CACHE: cache, TASTE_CANVAS_CONFIG: path.join(cache, 'none.json') };
const text = r => r.content.find(c => c.type === 'text').text;

async function connect(extraEnv = {}) {
  const t = new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'fake-backend.js'), path.join(__dirname, '../src/server.js')], env: { ...env, ...extraEnv }, stderr: 'pipe' });
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(t);
  return c;
}

test('lists five read-only tools', async () => {
  const c = await connect();
  const { tools } = await c.listTools();
  assert.deepStrictEqual(tools.map(t => t.name).sort(), ['ask_canvas', 'get_image', 'get_item', 'list_groups', 'search_items']);
  assert.ok(tools.every(t => t.annotations.readOnlyHint === true));
  await c.close();
});

test('search uses the canvas matching, group filter and exclusion', async () => {
  const c = await connect();
  let r = JSON.parse(text(await c.callTool({ name: 'search_items', arguments: { query: 'portrait warm' } })));
  assert.deepStrictEqual(r.items.map(i => i.id), ['c_1']);
  r = JSON.parse(text(await c.callTool({ name: 'search_items', arguments: { group: 'test' } })));
  assert.deepStrictEqual(r.items.map(i => i.id), ['c_3', 'c_1']);
  r = JSON.parse(text(await c.callTool({ name: 'search_items', arguments: { query: 'photo -mural' } })));
  assert.deepStrictEqual(r.items.map(i => i.id), ['c_2']);
  r = await c.callTool({ name: 'search_items', arguments: {} });
  assert.ok(r.isError);
  await c.close();
});

test('get_item shows lens fields; get_list groups', async () => {
  const c = await connect();
  const it = JSON.parse(text(await c.callTool({ name: 'get_item', arguments: { id: 'c_1' } })));
  assert.strictEqual(it.subject, 'wall painting');
  assert.deepStrictEqual(it.colors.map(x => x.name), ['red', 'beige']);
  assert.deepStrictEqual(it.uses, ['hero background']);
  assert.strictEqual(it.group, 'Test canvas');
  const g = JSON.parse(text(await c.callTool({ name: 'list_groups', arguments: {} })));
  assert.strictEqual(g.groups[0].count, 2);
  assert.strictEqual(g.inInbox, 1);
  await c.close();
});

test('get_image returns the picture; desktop-only previews give a clear error', async () => {
  const c = await connect();
  const r = await c.callTool({ name: 'get_image', arguments: { id: 'c_1' } });
  const img = r.content.find(x => x.type === 'image');
  assert.strictEqual(img.mimeType, 'image/png');
  assert.ok(img.data.length > 20);
  assert.ok(fs.existsSync(text(r).split('Local copy: ')[1]));
  const bad = await c.callTool({ name: 'get_image', arguments: { id: 'c_2' } });
  assert.ok(bad.isError && /desktop/.test(text(bad)));
  await c.close();
});

test('only list and image actions can ever be sent; passcode never leaks', async () => {
  const rc = new ReadOnlyClient({ endpoint: 'https://script.google.com/x', passcode: 'secret' });
  for (const a of ['upsertItems', 'deleteItems', 'saveGroups', 'capture', 'upsertGroups', 'deleteGroups']) {
    await assert.rejects(rc.call(a), /not a read-only action/);
  }
  assert.strictEqual(rc.scrub('bad secret here'), 'bad *** here');
});

test('missing config fails with a helpful message', () => {
  const { loadConfig } = require('../src/config.js');
  assert.throws(() => loadConfig({ TASTE_CANVAS_CONFIG: path.join(cache, 'nope.json') }), /endpoint/);
});

test('ask_canvas needs a key, then returns only real ids', async () => {
  let c = await connect();
  const no = await c.callTool({ name: 'ask_canvas', arguments: { request: 'calm warm texture' } });
  assert.ok(no.isError && /AI key/.test(text(no)));
  await c.close();
  c = await connect({ GEMINI_API_KEY: 'k' });
  const r = JSON.parse(text(await c.callTool({ name: 'ask_canvas', arguments: { request: 'calm warm texture', group: 'test' } })));
  assert.deepStrictEqual(r.items.map(i => i.id), ['c_1']);
  await c.close();
});
