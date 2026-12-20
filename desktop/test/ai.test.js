const assert = require('node:assert');
const test = require('node:test');
const http = require('node:http');
const ai = require('../src/ai.js');

test('toggle and fallback', () => {
  assert.strictEqual(ai.resolve({ openrouterKey: 'a', geminiKey: 'b' }).provider, 'openrouter');
  assert.strictEqual(ai.resolve({ provider: 'gemini', openrouterKey: 'a', geminiKey: 'b' }).provider, 'gemini');
  assert.strictEqual(ai.resolve({ provider: 'openrouter', geminiKey: 'b' }).provider, 'gemini'); // no OpenRouter key yet
  assert.strictEqual(ai.resolve({}).ready, false);
  assert.strictEqual(ai.resolve({ provider: 'gemini', geminiKey: 'b' }).model, ai.DEFAULTS.geminiModel);
});

test('both providers send images and parse answers', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const b = JSON.parse(body); seen.push({ url: req.url, auth: req.headers.authorization || req.headers['x-goog-api-key'], b });
      res.setHeader('content-type', 'application/json');
      const answer = '```json\n{"title":"Goan mural","tags":["portrait","mural"],"colors":["#c74627"]}\n```';
      if (req.url.startsWith('/or/')) res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
      else res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: answer }] } }] }));
    });
  });
  await new Promise(r => srv.listen(0, r));
  const port = srv.address().port;
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${port}/or`;
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${port}/gm`;
  const image = { buffer: Buffer.from('fakejpeg'), mime: 'image/jpeg' };
  const a = await ai.indexImage({ openrouterKey: 'sk-or-x' }, { note: 'ochre' }, image);
  const b = await ai.indexImage({ provider: 'gemini', geminiKey: 'AIza-x' }, { note: 'ochre' }, image);
  srv.close();
  assert.deepStrictEqual(a.tags, ['portrait', 'mural']);
  assert.strictEqual(b.title, 'Goan mural');
  assert.strictEqual(seen[0].url, '/or/chat/completions');
  assert.strictEqual(seen[0].auth, 'Bearer sk-or-x');
  assert.strictEqual(seen[0].b.model, ai.DEFAULTS.openrouterModel);
  assert.ok(seen[0].b.messages[1].content[1].image_url.url.startsWith('data:image/jpeg;base64,'));
  assert.strictEqual(seen[1].url, '/gm/models/gemini-flash-latest:generateContent');
  assert.strictEqual(seen[1].auth, 'AIza-x');
  assert.strictEqual(seen[1].b.contents[0].parts[0].inline_data.mime_type, 'image/jpeg');
  assert.strictEqual(seen[1].b.generationConfig.responseMimeType, 'application/json');
});
