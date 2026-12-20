const assert = require('node:assert');
const test = require('node:test');
const M = require('../renderer/match.js');

test('orientation keywords', () => {
  assert.ok(M.matches({ kind: 'image', width: 900, height: 1600 }, 'portrait'));
  assert.ok(!M.matches({ kind: 'image', width: 1600, height: 900 }, 'portrait'));
  assert.ok(M.matches({ kind: 'image', width: 1600, height: 900 }, 'landscape photo'));
});

test('tags, notes and AI index text match', () => {
  const item = { kind: 'image', width: 1000, height: 1000, tags: ['Goan mural', 'texture'], note: 'Ochre wall in Panjim', subject: 'wall painting' };
  assert.ok(M.matches(item, 'mural'));
  assert.ok(M.matches(item, 'ochre wall'));
  assert.ok(!M.matches(item, 'flower'));
  assert.ok(M.matches(item, 'mural -flower'));
  assert.ok(!M.matches(item, 'mural -texture'));
});

test('colors by name and warmth', () => {
  const item = { kind: 'image', colors: ['#c8402a', '#f0d9a8'] };
  assert.strictEqual(M.colorName('#c8402a'), 'red');
  assert.ok(M.matches(item, 'red'));
  assert.ok(M.matches(item, 'warm'));
  assert.ok(!M.matches(item, 'blue'));
});

test('links and video', () => {
  assert.ok(M.matches({ kind: 'link', url: 'https://www.youtube.com/watch?v=x' }, 'video'));
  assert.ok(M.matches({ kind: 'link', url: 'https://example.com/a' }, 'link'));
});

test('empty query matches nothing', () => {
  assert.ok(!M.matches({ kind: 'image', tags: ['a'] }, '   '));
});

test('gather layout is centred on the cursor', () => {
  const pts = M.gatherLayout(4, 0, 0, 220, 220);
  assert.strictEqual(pts.length, 4);
  const xs = pts.map(p => p.x + 100), ys = pts.map(p => p.y + 100);
  assert.ok(Math.abs(xs.reduce((a, b) => a + b) / 4) < 20);
  assert.ok(Math.abs(ys.reduce((a, b) => a + b) / 4) < 20);
});
