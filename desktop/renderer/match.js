/* Matching for the typed selector. Plain JS so it runs in the renderer and in Node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DCMatch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const NAMED = [
    ['red', [210, 40, 40]], ['orange', [235, 130, 30]], ['yellow', [235, 205, 50]], ['green', [60, 160, 70]],
    ['teal', [30, 150, 150]], ['blue', [40, 90, 210]], ['purple', [130, 60, 180]], ['pink', [230, 110, 170]],
    ['brown', [130, 80, 40]], ['beige', [220, 200, 160]], ['black', [20, 20, 20]], ['white', [245, 245, 245]], ['gray', [128, 128, 128]],
  ];
  const WARM = new Set(['red', 'orange', 'yellow', 'pink', 'brown', 'beige']);
  const COOL = new Set(['blue', 'teal', 'green', 'purple']);
  const SYNONYMS = {
    portrait: ['vertical', 'tall'], landscape: ['horizontal', 'wide'], grey: ['gray'], colour: ['color'],
    photo: ['image', 'picture'], image: ['photo'], picture: ['photo'], link: ['url', 'web'], video: ['youtube'],
  };

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function colorName(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return null;
    let best = null, bestD = Infinity;
    for (const [name, c] of NAMED) {
      const d = (rgb[0] - c[0]) ** 2 * 0.3 + (rgb[1] - c[1]) ** 2 * 0.59 + (rgb[2] - c[2]) ** 2 * 0.11;
      if (d < bestD) { bestD = d; best = name; }
    }
    return best;
  }

  function orientation(item) {
    const w = Number(item.width) || 0, h = Number(item.height) || 0;
    if (!w || !h) return null;
    const r = w / h;
    if (r < 0.9) return 'portrait';
    if (r > 1.1) return 'landscape';
    return 'square';
  }

  /** Every word that the item can be found by, lower case. */
  function keywords(item) {
    const words = [];
    const add = v => { if (v == null) return; (Array.isArray(v) ? v : [v]).forEach(x => words.push(String(x).toLowerCase())); };
    add(item.title); add(item.note); add(item.tags); add(item.subject); add(item.description);
    add(item.details); add(item.uses); add(item.summary); add(item.kind); add(item.url);
    const o = orientation(item); if (o) add(o);
    if (item.kind === 'image') add('photo');
    if (item.kind === 'link') { add('link'); if (/youtu\.?be/.test(item.url || '')) add('video'); }
    const names = (item.colors || []).map(colorName).filter(Boolean);
    add(names);
    if (names.some(n => WARM.has(n))) add('warm');
    if (names.some(n => COOL.has(n))) add('cool');
    return words.join(' \u0001 ');
  }

  function terms(query) {
    return String(query || '').toLowerCase().split(/[\s,]+/).map(t => t.trim()).filter(Boolean);
  }

  /** True when every term of the query (or one of its synonyms) occurs in the item. */
  function matches(item, query) {
    const ts = terms(query);
    if (!ts.length) return false;
    const hay = keywords(item);
    return ts.every(t => {
      if (t.startsWith('-')) return t.length > 1 && !hay.includes(t.slice(1));
      return [t].concat(SYNONYMS[t] || []).some(v => hay.includes(v));
    });
  }

  /** Grid positions for n cards around a point, nearest cells first. */
  function gatherLayout(n, cx, cy, cellW, cellH) {
    const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
    const rows = Math.ceil(n / cols);
    const out = [];
    for (let i = 0; i < n; i++) {
      const c = i % cols, r = Math.floor(i / cols);
      out.push({ x: cx + (c - (cols - 1) / 2) * cellW - cellW / 2 + 10, y: cy + (r - (rows - 1) / 2) * cellH - cellH / 2 + 10 });
    }
    return out;
  }

  return { matches, keywords, colorName, orientation, gatherLayout, terms };
});
