/* The Taste Canvas renderer: inbox, infinite canvas, groups, inspector, gather selector, synthesis. */
(() => {
  const $ = id => document.getElementById(id);
  const M = window.DCMatch;
  const CARD_W = 200;

  const state = {
    items: new Map(), groups: new Map(),
    selection: new Set(), selectedGroup: null,
    view: { x: 80, y: 60, k: 1 },
    mouse: { x: 400, y: 300 }, // screen, relative to viewport
    carry: null, settings: null, dirty: new Set(), dirtyGroups: new Set(),
    indexing: new Set(), inspectorOpen: false,
  };
  const els = new Map(); // id -> card element
  const gEls = new Map(); // group id -> element
  const vp = $('viewport'), world = $('world');

  // ---------- helpers ----------
  const toast = (msg, ms = 2600) => { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), ms); };
  const fail = err => toast('Something went wrong: ' + (err && err.message || err), 5000);
  const imgUrl = window.dcImgUrl || (ref => 'dcimg://img/' + encodeURIComponent(ref)); // the web build swaps in blob URLs
  const imgUrlAsync = window.dcImgUrlAsync || (async ref => imgUrl(ref));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const host = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
  const toWorld = (sx, sy) => ({ x: (sx - state.view.x) / state.view.k, y: (sy - state.view.y) / state.view.k });
  const vpPoint = e => { const r = vp.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const typing = e => e.target instanceof Element && e.target.matches('input, textarea, select');
  const placed = () => [...state.items.values()].filter(i => i.placed);
  const label = it => it.title || it.subject || (it.kind === 'link' ? host(it.url) : (it.note || '').slice(0, 40)) || (it.kind === 'image' ? 'Photo' : 'Note');

  function cardHeight(it) {
    if (it.kind === 'image' && it.width && it.height) return Math.max(90, Math.min(320, CARD_W * it.height / it.width)) + 30;
    if (it.kind === 'image') return 230;
    if (it.kind === 'link') return it.imageRef ? 210 : 120;
    return 110;
  }

  // ---------- persistence (debounced) ----------
  function markDirty(ids) { ids.forEach(id => state.dirty.add(id)); clearTimeout(markDirty.h); markDirty.h = setTimeout(flush, 700); }
  function markGroupDirty(ids) { ids.forEach(id => state.dirtyGroups.add(id)); clearTimeout(markDirty.h); markDirty.h = setTimeout(flush, 700); }
  async function flush() {
    const items = [...state.dirty].map(id => state.items.get(id)).filter(Boolean);
    const groups = [...state.dirtyGroups].map(id => state.groups.get(id)).filter(Boolean);
    state.dirty.clear(); state.dirtyGroups.clear();
    try {
      if (items.length) await dc.store.saveItems(items);
      if (groups.length) await dc.store.saveGroups(groups);
      $('syncState').textContent = 'Saved';
    } catch (e) { items.forEach(i => state.dirty.add(i.id)); groups.forEach(g => state.dirtyGroups.add(g.id)); $('syncState').textContent = 'Not saved yet'; fail(e); }
  }

  // ---------- loading ----------
  async function load(quiet) {
    if (load.busy && quiet) return;
    load.busy = true;
    try {
      $('syncState').textContent = 'Syncing…';
      const { items, groups } = await dc.store.list();
      const seen = new Set();
      items.forEach(it => {
        seen.add(it.id);
        if (state.dirty.has(it.id) || (state.carry && state.carry.ids.includes(it.id))) return; // local edits win until saved
        state.items.set(it.id, Object.assign({ tags: [], colors: [] }, it));
      });
      [...state.items.keys()].forEach(id => { if (!seen.has(id) && !state.dirty.has(id)) state.items.delete(id); });
      const gseen = new Set();
      groups.forEach(g => { gseen.add(g.id); if (!state.dirtyGroups.has(g.id)) state.groups.set(g.id, g); });
      [...state.groups.keys()].forEach(id => { if (!gseen.has(id) && !state.dirtyGroups.has(id)) state.groups.delete(id); });
      renderAll();
      $('syncState').textContent = (state.settings.mode === 'sheets' ? 'Google Sheets' : 'Local') + ' · ' + state.items.size + ' items';
      autoIndex();
    } catch (e) { $('syncState').textContent = 'Offline'; if (!quiet) fail(e); }
    finally { load.busy = false; }
  }

  // ---------- rendering ----------
  function applyView() {
    world.style.transform = `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.k})`;
    vp.style.backgroundPosition = `${state.view.x}px ${state.view.y}px`;
    vp.style.backgroundSize = `${24 * state.view.k}px ${24 * state.view.k}px`;
    $('zoomLabel').textContent = Math.round(state.view.k * 100) + '%';
  }

  function cardInner(it) {
    const sw = (it.colors || []).length ? `<div class="swatches">${it.colors.slice(0, 6).map(c => `<i style="background:${esc(c)}"></i>`).join('')}</div>` : '';
    if (it.kind === 'image') {
      const h = cardHeight(it) - 30;
      return `<div class="imgWrap" style="height:${h}px"><img src="${imgUrl(it.imageRef)}" loading="lazy"></div>${sw}<div class="cap">${esc(label(it))}</div>`;
    }
    if (it.kind === 'link') {
      const img = it.imageRef ? `<div class="imgWrap" style="height:100px"><img src="${imgUrl(it.imageRef)}"></div>` : '';
      return `${img}<div class="linkBody"><div class="host">${esc(host(it.url))}</div>${esc(it.title || it.url).slice(0, 120)}</div>`;
    }
    return `<div class="noteBody">${esc(it.note).slice(0, 220)}</div>`;
  }

  function placeCard(el, it) { el.style.transform = `translate(${it.x}px, ${it.y}px)`; }

  function renderCards() {
    const live = new Set();
    placed().forEach(it => {
      live.add(it.id);
      let el = els.get(it.id);
      const sig = [it.kind, it.imageRef, it.title, it.subject, it.note, (it.colors || []).join(), it.width, it.height, it.url].join('|');
      if (!el) {
        el = document.createElement('div');
        el.className = 'card'; el.dataset.id = it.id;
        world.appendChild(el); els.set(it.id, el);
      }
      if (el.dataset.sig !== sig) { el.innerHTML = cardInner(it); el.dataset.sig = sig; }
      placeCard(el, it);
      el.classList.toggle('selected', state.selection.has(it.id));
    });
    [...els.keys()].forEach(id => { if (!live.has(id)) { els.get(id).remove(); els.delete(id); } });
    $('emptyHint').style.display = placed().length || state.groups.size ? 'none' : 'flex';
  }

  function renderGroups() {
    const live = new Set();
    state.groups.forEach(g => {
      live.add(g.id);
      let el = gEls.get(g.id);
      if (!el) {
        el = document.createElement('div'); el.className = 'group'; el.dataset.gid = g.id;
        el.innerHTML = '<div class="gHead"></div><div class="gResize"></div>';
        world.insertBefore(el, world.firstChild); gEls.set(g.id, el);
      }
      const head = el.querySelector('.gHead');
      if (!head.querySelector('input')) head.textContent = g.label;
      el.style.transform = `translate(${g.x}px, ${g.y}px)`;
      el.style.width = g.w + 'px'; el.style.height = g.h + 'px';
      el.classList.toggle('selected', state.selectedGroup === g.id);
    });
    [...gEls.keys()].forEach(id => { if (!live.has(id)) { gEls.get(id).remove(); gEls.delete(id); } });
  }

  function renderInbox() {
    const q = $('inboxFilter').value.trim();
    const list = [...state.items.values()].filter(i => !i.placed && (!q || M.matches(i, q))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    $('inboxCount').textContent = list.length ? String(list.length) : '';
    const box = $('inboxList');
    box.innerHTML = list.map(it => `<div class="inboxItem${state.selection.has(it.id) ? ' selected' : ''}" draggable="true" data-id="${it.id}">
      ${it.imageRef ? `<img src="${imgUrl(it.imageRef)}" loading="lazy">` : `<div class="noimg">${esc(it.kind === 'link' ? (it.title || host(it.url)) : it.note).slice(0, 90)}</div>`}
      <div class="t">${esc(label(it))}</div></div>`).join('') || '<div class="muted" style="grid-column:1/3;padding:8px">Nothing new. Captures from your phone land here.</div>';
  }

  function renderAll() { applyView(); renderGroups(); renderCards(); renderInbox(); renderInspector(); }

  // ---------- inspector ----------
  function renderInspector() {
    const box = $('inspector');
    if (box.contains(document.activeElement) && document.activeElement.matches('input,textarea')) return; // don't clobber typing
    if (state.selection.size !== 1) state.inspectorOpen = false;
    const it = state.selection.size === 1 ? state.items.get([...state.selection][0]) : null;
    const open = !!(it && state.inspectorOpen);
    box.hidden = !open; document.body.classList.toggle('inspectorOpen', open);
    if (!open) { box.innerHTML = ''; return; }
    const list = (arr) => (arr || []).length ? `<ul>${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<div class="muted">–</div>';
    const o = M.orientation(it);
    box.innerHTML = `
      <button class="close" id="aClose" title="Close details" aria-label="Close details">×</button>
      ${it.imageRef ? `<div class="preview"><img src="${imgUrl(it.imageRef)}"></div>` : ''}
      <div class="sec">
        <label>Title</label><input id="fTitle" value="${esc(it.title)}">
        <label>Your note</label><textarea id="fNote" rows="3">${esc(it.note)}</textarea>
        <label>Tags (comma separated)</label><input id="fTags" value="${esc((it.tags || []).join(', '))}">
      </div>
      <div class="sec">
        <div class="muted">${esc(it.kind)}${o ? ' · ' + o : ''}${it.width ? ` · ${it.width}×${it.height}` : ''} · ${esc(it.source || '')} · ${esc(String(it.createdAt || '').slice(0, 10))}</div>
        ${it.url ? `<label>Link</label><a id="fUrl">${esc(it.url)}</a>` : ''}
        ${it.subject ? `<label>Subject</label><div>${esc(it.subject)}</div>` : ''}
        ${it.description ? `<label>Description</label><div>${esc(it.description)}</div>` : ''}
        ${it.summary ? `<label>Summary</label><div>${esc(it.summary)}</div>` : ''}
        <label>Colors</label><div class="sw">${(it.colors || []).map(c => `<div><i style="background:${esc(c)}"></i>${esc(c)}</div>`).join('') || '<span class="muted">–</span>'}</div>
        ${it.kind !== 'note' ? `<label>Details worth noticing</label>${list(it.details)}<label>Could inspire</label>${list(it.uses)}` : ''}
        <div class="muted" style="margin-top:8px">${it.indexedAt ? 'Indexed ' + esc(String(it.indexedAt).slice(0, 16).replace('T', ' ')) : state.indexing.has(it.id) ? 'Indexing…' : 'Not indexed yet'}</div>
      </div>
      <div class="sec actions">
        ${it.kind !== 'note' ? '<button id="aIndex">Index again</button>' : ''}
        ${it.placed ? '<button id="aInbox">Back to inbox</button>' : '<button id="aPlace">Place on canvas</button>'}
        <button id="aDelete" class="danger">Delete</button>
      </div>`;
    const save = patch => { Object.assign(it, patch); markDirty([it.id]); renderCards(); renderInbox(); };
    $('aClose').onclick = () => { state.inspectorOpen = false; renderInspector(); };
    $('fTitle').onchange = e => save({ title: e.target.value.trim() });
    $('fNote').onchange = e => save({ note: e.target.value });
    $('fTags').onchange = e => save({ tags: e.target.value.split(',').map(s => s.trim()).filter(Boolean) });
    if ($('fUrl')) $('fUrl').onclick = () => dc.open(it.url);
    if ($('aIndex')) $('aIndex').onclick = () => indexItem(it, true);
    if ($('aInbox')) $('aInbox').onclick = () => { it.placed = false; it.groupId = ''; markDirty([it.id]); renderAll(); };
    if ($('aPlace')) $('aPlace').onclick = () => { const c = toWorld(vp.clientWidth / 2, vp.clientHeight / 2); Object.assign(it, { placed: true, x: c.x - CARD_W / 2, y: c.y - 100 }); markDirty([it.id]); renderAll(); };
    $('aDelete').onclick = async () => {
      if (!confirm('Delete this item for good? Its image is removed too (in Sheets mode the Drive file stays).')) return;
      try { await dc.store.deleteItems([it.id]); state.items.delete(it.id); state.selection.clear(); renderAll(); } catch (e) { fail(e); }
    };
  }

  // ---------- indexing (Stage 1) ----------
  function extractColors(it) {
    if (it.kind !== 'image' || (it.colors || []).length || !it.imageRef) return;
    imgUrlAsync(it.imageRef).then(src => {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas'); const s = 48; c.width = s; c.height = s;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, s, s);
      const data = ctx.getImageData(0, 0, s, s).data, buckets = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i] >> 5) << 10 | (data[i + 1] >> 5) << 5 | (data[i + 2] >> 5);
        const b = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
        b.n++; b.r += data[i]; b.g += data[i + 1]; b.b += data[i + 2]; buckets.set(key, b);
      }
      const hex = v => Math.round(v).toString(16).padStart(2, '0');
      it.colors = [...buckets.values()].sort((a, b) => b.n - a.n).slice(0, 5).map(b => '#' + hex(b.r / b.n) + hex(b.g / b.n) + hex(b.b / b.n));
      if (!it.width) { it.width = img.naturalWidth; it.height = img.naturalHeight; }
      markDirty([it.id]); renderCards(); if (state.selection.has(it.id)) renderInspector();
    };
    img.src = src;
    }).catch(() => {});
  }

  async function indexItem(it, loud) {
    if (state.indexing.has(it.id)) return;
    state.indexing.add(it.id); if (state.selection.has(it.id)) renderInspector();
    try {
      const patch = await dc.index(it);
      const fresh = state.items.get(it.id) || it;
      if (patch.tags && fresh.tags && fresh.tags.length) patch.tags = [...new Set([...fresh.tags, ...patch.tags])];
      Object.assign(fresh, patch);
      markDirty([fresh.id]);
      if (loud) toast('Indexed: ' + label(fresh));
    } catch (e) {
      if (loud) fail(e);
      else it.indexError = String(e.message || e);
    } finally {
      state.indexing.delete(it.id); renderCards(); renderInbox(); if (state.selection.has(it.id)) renderInspector();
    }
  }

  async function autoIndex() {
    [...state.items.values()].forEach(extractColors);
    if (autoIndex.running || !state.settings.autoIndex) return;
    autoIndex.running = true;
    try {
      const todo = [...state.items.values()].filter(i => !i.indexedAt && !i.indexError && i.kind !== 'note' && (i.kind === 'link' || state.settings.hasKey));
      for (const it of todo) await indexItem(it, false);
    } finally { autoIndex.running = false; }
  }

  // ---------- selection ----------
  function select(ids, additive) {
    if (!additive) state.selection.clear();
    ids.forEach(id => additive && state.selection.has(id) && ids.length === 1 ? state.selection.delete(id) : state.selection.add(id));
    state.selectedGroup = null;
    state.inspectorOpen = state.selection.size === 1; // details open only when one item is clicked
    renderCards(); renderGroups(); renderInbox(); renderInspector();
  }

  function groupAt(it) {
    const cx = it.x + CARD_W / 2, cy = it.y + cardHeight(it) / 2;
    const hit = [...state.groups.values()].filter(g => cx > g.x && cx < g.x + g.w && cy > g.y + 34 && cy < g.y + g.h);
    return hit.length ? hit[hit.length - 1].id : '';
  }

  // ---------- canvas pointer handling ----------
  let drag = null, spaceDown = false;

  vp.addEventListener('pointerdown', e => {
    vp.focus();
    const p = vpPoint(e);
    if (state.carry) { dropCarry(); e.preventDefault(); return; }
    if (e.button === 1 || (e.button === 0 && spaceDown)) {
      drag = { type: 'pan', sx: p.x, sy: p.y, vx: state.view.x, vy: state.view.y }; vp.classList.add('panning');
    } else if (e.button === 0) {
      const card = e.target.closest('.card'), gHead = e.target.closest('.gHead'), gRes = e.target.closest('.gResize');
      if (card) {
        const id = card.dataset.id;
        if (e.shiftKey || e.metaKey || e.ctrlKey) { select([id], true); return; }
        if (!state.selection.has(id)) select([id], false);
        const w = toWorld(p.x, p.y);
        drag = { type: 'move', start: w, moved: false, orig: [...state.selection].map(sid => state.items.get(sid)).filter(i => i && i.placed).map(i => ({ it: i, x: i.x, y: i.y })) };
      } else if (gRes) {
        const g = state.groups.get(gRes.parentElement.dataset.gid);
        drag = { type: 'resize', g, start: toWorld(p.x, p.y), w: g.w, h: g.h };
      } else if (gHead) {
        const g = state.groups.get(gHead.parentElement.dataset.gid);
        state.selection.clear(); state.selectedGroup = g.id; renderCards(); renderGroups(); renderInspector();
        const members = placed().filter(i => i.groupId === g.id);
        drag = { type: 'group', g, start: toWorld(p.x, p.y), gx: g.x, gy: g.y, orig: members.map(i => ({ it: i, x: i.x, y: i.y })) };
      } else {
        drag = { type: 'marquee', sx: p.x, sy: p.y, additive: e.shiftKey, base: new Set(state.selection) };
        if (!e.shiftKey) { state.selection.clear(); state.selectedGroup = null; renderCards(); renderGroups(); renderInspector(); renderInbox(); }
      }
    }
    if (drag) vp.setPointerCapture(e.pointerId);
  });

  vp.addEventListener('dblclick', e => {
    const head = e.target.closest('.gHead');
    if (head && !head.querySelector('input')) renameGroup(state.groups.get(head.parentElement.dataset.gid));
  });

  vp.addEventListener('pointermove', e => {
    const p = vpPoint(e); state.mouse = p;
    if (state.carry) { moveCarry(); return; }
    if (!drag) return;
    if (drag.type === 'pan') { state.view.x = drag.vx + p.x - drag.sx; state.view.y = drag.vy + p.y - drag.sy; applyView(); return; }
    const w = toWorld(p.x, p.y);
    if (drag.type === 'move' || drag.type === 'group') {
      const dx = w.x - drag.start.x, dy = w.y - drag.start.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      drag.orig.forEach(o => { o.it.x = o.x + dx; o.it.y = o.y + dy; placeCard(els.get(o.it.id), o.it); });
      if (drag.type === 'group') { drag.g.x = drag.gx + dx; drag.g.y = drag.gy + dy; renderGroups(); }
    } else if (drag.type === 'resize') {
      drag.g.w = Math.max(240, drag.w + w.x - drag.start.x); drag.g.h = Math.max(160, drag.h + w.y - drag.start.y); renderGroups();
    } else if (drag.type === 'marquee') {
      const x1 = Math.min(drag.sx, p.x), y1 = Math.min(drag.sy, p.y), x2 = Math.max(drag.sx, p.x), y2 = Math.max(drag.sy, p.y);
      Object.assign($('marquee').style, { display: 'block', left: x1 + 'px', top: y1 + 'px', width: x2 - x1 + 'px', height: y2 - y1 + 'px' });
      const a = toWorld(x1, y1), b = toWorld(x2, y2);
      state.selection = new Set(drag.base);
      placed().forEach(it => { if (it.x < b.x && it.x + CARD_W > a.x && it.y < b.y && it.y + cardHeight(it) > a.y) state.selection.add(it.id); });
      renderCards();
    }
  });

  vp.addEventListener('pointerup', () => {
    if (!drag) return;
    vp.classList.remove('panning');
    if (drag.type === 'move' && !drag.moved && state.selection.size === 1 && !state.inspectorOpen) { state.inspectorOpen = true; renderInspector(); }
    if (drag.type === 'move' && drag.moved) {
      drag.orig.forEach(o => { o.it.groupId = groupAt(o.it); });
      markDirty(drag.orig.map(o => o.it.id));
    } else if (drag.type === 'group') {
      markDirty(drag.orig.map(o => o.it.id)); markGroupDirty([drag.g.id]);
    } else if (drag.type === 'resize') {
      placed().forEach(it => { const g = groupAt(it); if (g !== it.groupId) { it.groupId = g; markDirty([it.id]); } });
      markGroupDirty([drag.g.id]);
    } else if (drag.type === 'marquee') {
      $('marquee').style.display = 'none'; renderInspector(); renderInbox();
    }
    drag = null;
  });

  vp.addEventListener('wheel', e => {
    e.preventDefault();
    const p = vpPoint(e);
    if (e.ctrlKey || e.metaKey || e.altKey) zoomAt(p, Math.exp(-e.deltaY * 0.0015));
    else { state.view.x -= e.deltaX; state.view.y -= e.deltaY; applyView(); }
    if (state.carry) moveCarry();
  }, { passive: false });

  function zoomAt(p, f) {
    const k = Math.min(3, Math.max(0.15, state.view.k * f));
    const w = toWorld(p.x, p.y);
    state.view.k = k; state.view.x = p.x - w.x * k; state.view.y = p.y - w.y * k; applyView();
  }
  $('btnZoomIn').onclick = () => zoomAt({ x: vp.clientWidth / 2, y: vp.clientHeight / 2 }, 1.2);
  $('btnZoomOut').onclick = () => zoomAt({ x: vp.clientWidth / 2, y: vp.clientHeight / 2 }, 1 / 1.2);

  // ---------- inbox drag & drop, file drop, paste ----------
  $('inboxList').addEventListener('dragstart', e => { const el = e.target.closest('.inboxItem'); if (el) e.dataTransfer.setData('text/dc-id', el.dataset.id); });
  $('inboxList').addEventListener('click', e => { const el = e.target.closest('.inboxItem'); if (el) select([el.dataset.id], e.shiftKey || e.metaKey || e.ctrlKey); });
  $('inboxFilter').addEventListener('input', renderInbox);
  vp.addEventListener('dragover', e => e.preventDefault());
  vp.addEventListener('drop', async e => {
    e.preventDefault();
    const w = toWorld(vpPoint(e).x, vpPoint(e).y);
    const id = e.dataTransfer.getData('text/dc-id');
    if (id && state.items.has(id)) {
      const it = state.items.get(id);
      Object.assign(it, { placed: true, x: w.x - CARD_W / 2, y: w.y - 40 }); it.groupId = groupAt(it);
      markDirty([id]); select([id], false); renderAll(); return;
    }
    const files = [...e.dataTransfer.files].filter(f => /^image\//.test(f.type));
    if (files.length) {
      try {
        toast('Adding ' + files.length + ' image' + (files.length > 1 ? 's' : '') + '…');
        const added = await dc.capture.files(files.map(f => dc.pathForFile(f)), { x: w.x - CARD_W / 2, y: w.y - 40 });
        added.forEach(it => state.items.set(it.id, it)); renderAll(); autoIndex();
      } catch (err) { fail(err); }
      return;
    }
    const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
    if (text) addLinkOrNote(text.trim(), { x: w.x - CARD_W / 2, y: w.y - 40 });
  });

  document.addEventListener('paste', async e => {
    if (typing(e)) return;
    const at = toWorld(state.mouse.x, state.mouse.y); at.x -= CARD_W / 2;
    const file = [...(e.clipboardData.items || [])].find(i => i.type.startsWith('image/'));
    if (file) {
      try { const buf = new Uint8Array(await file.getAsFile().arrayBuffer()); const it = await dc.capture.buffer(buf, at); state.items.set(it.id, it); renderAll(); autoIndex(); } catch (err) { fail(err); }
      return;
    }
    const text = e.clipboardData.getData('text/plain').trim();
    if (text) addLinkOrNote(text, at);
  });

  async function addLinkOrNote(text, at) {
    try {
      const isUrl = /^https?:\/\/\S+$/i.test(text);
      const it = isUrl ? await dc.capture.link(text, '', at) : await dc.capture.note(text, at);
      state.items.set(it.id, it); renderAll(); autoIndex();
    } catch (err) { fail(err); }
  }

  $('btnAddImages').onclick = async () => {
    try {
      const paths = await dc.openImages(); if (!paths.length) return;
      toast('Adding ' + paths.length + ' image(s)…');
      const added = await dc.capture.files(paths, null);
      added.forEach(it => state.items.set(it.id, it)); renderAll(); autoIndex();
    } catch (e) { fail(e); }
  };
  $('btnAddLink').onclick = () => {
    modal(`<h2>Add a link or note</h2><label>Link</label><input id="mUrl" placeholder="https://…"><label>Note</label><textarea id="mNote" rows="3"></textarea>
      <div class="row"><button id="mCancel">Cancel</button><button id="mOk" class="primary">Add to inbox</button></div>`);
    $('mOk').onclick = async () => {
      const url = $('mUrl').value.trim(), note = $('mNote').value.trim();
      if (!url && !note) return;
      try { const it = url ? await dc.capture.link(url, note, null) : await dc.capture.note(note, null); state.items.set(it.id, it); closeModal(); renderAll(); autoIndex(); } catch (e) { fail(e); }
    };
  };

  // ---------- groups ----------
  function createGroup() {
    const sel = [...state.selection].map(id => state.items.get(id)).filter(i => i && i.placed);
    if (!sel.length) { toast('Select some items on the canvas first.'); return; }
    const pad = 30;
    const x1 = Math.min(...sel.map(i => i.x)) - pad, y1 = Math.min(...sel.map(i => i.y)) - pad - 34;
    const x2 = Math.max(...sel.map(i => i.x + CARD_W)) + pad, y2 = Math.max(...sel.map(i => i.y + cardHeight(i))) + pad;
    const g = { id: 'g_' + Math.random().toString(36).slice(2, 12), label: 'Group ' + (state.groups.size + 1), x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    state.groups.set(g.id, g);
    sel.forEach(i => { i.groupId = g.id; });
    markDirty(sel.map(i => i.id)); markGroupDirty([g.id]);
    renderGroups(); renameGroup(g);
  }
  function renameGroup(g) {
    const head = gEls.get(g.id).querySelector('.gHead');
    head.innerHTML = `<input value="${esc(g.label)}">`;
    const input = head.querySelector('input');
    input.focus(); input.select();
    const done = () => { g.label = input.value.trim() || g.label; head.textContent = g.label; markGroupDirty([g.id]); };
    input.addEventListener('blur', done, { once: true });
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') input.blur(); });
    input.addEventListener('pointerdown', e => e.stopPropagation());
  }
  $('btnGroup').onclick = createGroup;

  // ---------- the gather selector ----------
  const sel = { scope: 'all', matches: [] };
  const SCOPES = { selection: 'In selection', canvas: 'Whole canvas', all: 'Canvas + inbox' };

  function scopeItems() {
    if (sel.scope === 'selection') return [...state.selection].map(id => state.items.get(id)).filter(Boolean);
    if (sel.scope === 'canvas') return placed();
    return [...state.items.values()];
  }

  function openSelector() {
    if (state.carry) return;
    sel.scope = state.selection.size >= 2 ? 'selection' : 'all';
    const r = vp.getBoundingClientRect();
    const box = $('selector');
    box.hidden = false;
    box.style.left = Math.min(window.innerWidth - 340, r.left + state.mouse.x + 12) + 'px';
    box.style.top = Math.min(window.innerHeight - 130, r.top + state.mouse.y + 12) + 'px';
    $('selectorInput').value = '';
    updateSelector();
    $('selectorInput').focus();
  }
  function closeSelector() {
    $('selector').hidden = true;
    els.forEach(el => el.classList.remove('match', 'dim'));
    document.querySelectorAll('.inboxItem.match').forEach(el => el.classList.remove('match'));
    vp.focus();
  }
  function highlight(ids) {
    const set = new Set(ids), any = $('selectorInput').value.trim().length > 0;
    els.forEach((el, id) => { el.classList.toggle('match', set.has(id)); el.classList.toggle('dim', any && !set.has(id)); });
    document.querySelectorAll('.inboxItem').forEach(el => el.classList.toggle('match', set.has(el.dataset.id)));
  }
  function updateSelector() {
    const q = $('selectorInput').value;
    sel.matches = scopeItems().filter(it => M.matches(it, q)).map(it => it.id);
    $('selectorScope').textContent = SCOPES[sel.scope] + (sel.scope === 'selection' ? ` (${state.selection.size})` : '');
    $('selectorCount').textContent = q.trim() ? sel.matches.length + ' match' + (sel.matches.length === 1 ? '' : 'es') : '';
    highlight(sel.matches);
  }
  $('selectorInput').addEventListener('input', updateSelector);
  $('selectorInput').addEventListener('keydown', async e => {
    e.stopPropagation();
    if (e.key === 'Escape') { closeSelector(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      const order = state.selection.size ? ['selection', 'canvas', 'all'] : ['canvas', 'all'];
      sel.scope = order[(order.indexOf(sel.scope) + 1) % order.length]; updateSelector(); return;
    }
    if (e.key !== 'Enter') return;
    const q = $('selectorInput').value.trim();
    if (!q) return;
    let ids = sel.matches;
    if (e.shiftKey) {
      if (!state.settings.hasKey) { toast('Smart gather needs an OpenRouter or Gemini key (.env or Settings).'); return; }
      $('selectorCount').textContent = 'Asking AI…';
      try {
        const cands = scopeItems().map(it => ({ id: it.id, text: M.keywords(it) }));
        ids = await dc.smartMatch(q, cands);
      } catch (err) { fail(err); return; }
    }
    if (!ids.length) { $('selectorCount').textContent = 'No matches'; return; }
    closeSelector();
    startCarry(ids);
  });
  $('btnGather').onclick = () => { state.mouse = { x: vp.clientWidth / 2, y: vp.clientHeight / 2 }; openSelector(); };

  function startCarry(ids) {
    const items = ids.map(id => state.items.get(id)).filter(Boolean);
    const originals = items.map(it => ({ id: it.id, x: it.x, y: it.y, placed: it.placed, groupId: it.groupId }));
    const cellH = Math.max(...items.map(cardHeight)) + 20;
    const c = toWorld(state.mouse.x, state.mouse.y);
    const slots = M.gatherLayout(items.length, c.x, c.y, CARD_W + 20, cellH);
    // Inbox items start at the cursor so they fly out from it.
    items.forEach(it => { if (!it.placed) { it.placed = true; it.x = c.x - CARD_W / 2; it.y = c.y - 60; } });
    renderCards();
    void world.offsetWidth; // commit start positions before the transition
    items.forEach((it, i) => {
      const el = els.get(it.id);
      el.classList.add('flying', 'carried');
      it.x = slots[i].x; it.y = slots[i].y; placeCard(el, it);
    });
    state.carry = { ids: items.map(i => i.id), originals, offsets: items.map((it) => ({ dx: it.x - c.x, dy: it.y - c.y })), landing: true };
    setTimeout(() => { if (state.carry) { state.carry.landing = false; items.forEach(it => els.get(it.id) && els.get(it.id).classList.remove('flying')); } }, 400);
    state.selection = new Set(state.carry.ids); state.inspectorOpen = false;
    $('carryHint').hidden = false;
    renderInbox(); renderInspector();
  }
  function moveCarry() {
    const c = toWorld(state.mouse.x, state.mouse.y);
    state.carry.ids.forEach((id, i) => {
      const it = state.items.get(id), el = els.get(id);
      it.x = c.x + state.carry.offsets[i].dx; it.y = c.y + state.carry.offsets[i].dy;
      if (el) placeCard(el, it);
    });
  }
  function endCarry() { state.carry.ids.forEach(id => { const el = els.get(id); if (el) el.classList.remove('carried', 'flying'); }); state.carry = null; $('carryHint').hidden = true; }
  function dropCarry() {
    const ids = state.carry.ids;
    ids.forEach(id => { const it = state.items.get(id); it.groupId = groupAt(it); });
    markDirty(ids); endCarry(); renderAll();
    toast('Dropped ' + ids.length + ' item' + (ids.length === 1 ? '' : 's') + '. Press G to group them.');
  }
  function cancelCarry() {
    state.carry.originals.forEach(o => Object.assign(state.items.get(o.id), { x: o.x, y: o.y, placed: o.placed, groupId: o.groupId }));
    endCarry(); renderAll();
  }

  // ---------- synthesis (Stage 2) ----------
  function selectedForSynthesis() {
    if (state.selectedGroup) return placed().filter(i => i.groupId === state.selectedGroup);
    return [...state.selection].map(id => state.items.get(id)).filter(Boolean);
  }
  function templateBrief(prompt, items) {
    return `# Creative brief\n\n## Goal\n${prompt || '(describe what to make)'}\n\n## References\n` + items.map((it, i) =>
      `\n### ${i + 1}. ${label(it)}\n- File: ${it.imageRef ? 'refs/' + String(i + 1).padStart(2, '0') + '-…jpg (see references.json)' : 'none'}\n- Note: ${it.note || '–'}\n- Colors: ${(it.colors || []).join(', ') || '–'}\n- TAKE: \n- IGNORE: \n`).join('') +
      `\n## Rules for the agent\n- Abstract the essence of each reference, never draw the literal object.\n- Use only what each reference's TAKE line says.\n`;
  }
  $('btnSynth').onclick = () => {
    const items = selectedForSynthesis();
    if (!items.length) { toast('Select items or a group first.'); return; }
    modal(`<h2>Synthesize a brief from ${items.length} reference${items.length > 1 ? 's' : ''}</h2>
      <div class="refs">${items.map(it => it.imageRef ? `<img src="${imgUrl(it.imageRef)}" title="${esc(label(it))}">` : `<span class="chip">${esc(label(it))}</span>`).join('')}</div>
      <label>What do you want to make, and what should be taken from these?</label>
      <textarea id="sPrompt" rows="4" placeholder="Create a dashboard using these images as inspiration only for the visual part.&#10;Use ONLY the structural geometry of the nature photo and the color warmth of the wall painting for an Instagram carousel."></textarea>
      <label>Brief (editable)</label><textarea id="sBrief" rows="14" placeholder="Generate with AI, or start from a template."></textarea>
      <div class="row"><button id="sClose">Close</button><button id="sTemplate">Use template</button><button id="sGen" ${state.settings.hasKey ? '' : 'disabled title="Add an OpenRouter or Gemini key in .env or Settings"'}>Generate with AI</button><button id="sExport" class="primary">Export bundle</button></div>`);
    $('sClose').onclick = closeModal;
    $('sTemplate').onclick = () => { $('sBrief').value = templateBrief($('sPrompt').value.trim(), items); };
    $('sGen').onclick = async () => {
      const prompt = $('sPrompt').value.trim(); if (!prompt) { toast('Write what you want to make first.'); return; }
      $('sGen').disabled = true; $('sGen').textContent = 'Generating…';
      try { $('sBrief').value = await dc.synthesize(prompt, items); } catch (e) { fail(e); } finally { $('sGen').disabled = false; $('sGen').textContent = 'Generate with AI'; }
    };
    $('sExport').onclick = async () => {
      const brief = $('sBrief').value.trim() || templateBrief($('sPrompt').value.trim(), items);
      try { const dir = await dc.exportBundle(brief, items); if (dir) toast('Bundle saved: ' + dir, 5000); } catch (e) { fail(e); }
    };
  };

  // ---------- settings ----------
  function openSettings() {
    const s = state.settings;
    modal(`<h2>Settings</h2>
      <label>Where your library lives</label>
      <select id="cMode"><option value="local">On this computer only</option><option value="sheets">Google Sheets (with phone capture)</option></select>
      <div id="cSheets">
        ${window.dcWeb ? '<div class="muted" style="margin-top:8px">New here? <a href="setup/" style="color:var(--focus)">Set up your own Google Sheet in 5 minutes</a>.</div>' : ''}
      <label>Apps Script web app URL (ends in /exec)</label><input id="cEndpoint" value="${esc(s.endpoint)}" placeholder="https://script.google.com/macros/s/…/exec">
        ${window.dcWeb ? `<label>How to sign in to your sheet</label>
        <select id="cAuth"><option value="passcode">Passcode</option><option value="google">Google sign-in (no passcode)</option></select>
        <div id="cGoogle"><label>Google client ID ${s.siteClientId ? '(leave blank to use this site\'s)' : ''}</label><input id="cClient" value="${esc(s.clientId)}" placeholder="…apps.googleusercontent.com"><div id="gBtn" style="margin-top:8px"></div></div>` : ''}
        <div id="cPassWrap"><label>Passcode ${s.hasPasscode ? '(saved; type to replace)' : ''}</label><input id="cPass" type="password" autocomplete="off"></div>
      </div>
      <label>AI provider</label>
      <select id="cProvider">
        <option value="">Use .env (AI_PROVIDER=${esc(s.envProvider || 'openrouter, the default')})</option>
        <option value="openrouter">OpenRouter</option>
        <option value="gemini">Gemini directly</option>
      </select>
      <div class="muted" style="font-size:12px;margin-top:4px">Now using: ${s.hasKey ? esc(s.activeProvider) + ' · ' + esc(s.activeModel) : 'no key yet, so AI features are off'}</div>
      <label>OpenRouter key ${s.openrouterKeyFromEnv ? '(from .env)' : s.hasOpenrouterKey ? '(saved; type to replace)' : ''}</label>
      <input id="cOrKey" type="password" autocomplete="off" placeholder="sk-or-…">
      <label>OpenRouter model</label><input id="cOrModel" value="${esc(s.openrouterModel)}" placeholder="${esc(s.defaults.openrouterModel)}">
      <label>Gemini API key ${s.geminiKeyFromEnv ? '(from .env)' : s.hasGeminiKey ? '(saved; type to replace)' : ''}</label>
      <input id="cGemKey" type="password" autocomplete="off" placeholder="AIza…">
      <label>Gemini model</label><input id="cGemModel" value="${esc(s.geminiModel)}" placeholder="${esc(s.defaults.geminiModel)}">
      <label><input id="cAuto" type="checkbox" style="width:auto" ${s.autoIndex ? 'checked' : ''}> Index new captures automatically</label>
      <div class="row">${(s.hasOpenrouterKey && !s.openrouterKeyFromEnv) || (s.hasGeminiKey && !s.geminiKeyFromEnv) ? '<button id="cClearKey" class="danger">Remove saved keys</button>' : ''}<button id="cCancel">Cancel</button><button id="cSave" class="primary">Save</button></div>`);
    $('cMode').value = s.mode; $('cProvider').value = s.provider;
    if ($('cAuth')) {
      $('cAuth').value = s.authMode;
      const authToggle = () => {
        const g = $('cAuth').value === 'google';
        $('cGoogle').style.display = g ? 'block' : 'none'; $('cPassWrap').style.display = g ? 'none' : 'block';
        if (g && $('gBtn') && !$('gBtn').firstChild && ($('cClient').value.trim() || s.siteClientId)) window.dcWebAuth.button($('gBtn')).catch(e => { $('gBtn').textContent = String(e.message || e); });
      };
      $('cAuth').onchange = authToggle; authToggle();
    }
    const toggle = () => { $('cSheets').style.display = $('cMode').value === 'sheets' ? 'block' : 'none'; };
    $('cMode').onchange = toggle; toggle();
    const save = async clearKey => {
      try {
        await dc.settings.set({ mode: $('cMode').value, endpoint: $('cEndpoint').value, passcode: $('cPass').value, authMode: $('cAuth') ? $('cAuth').value : 'passcode', clientId: $('cClient') ? $('cClient').value : '', provider: $('cProvider').value, openrouterKey: $('cOrKey').value, openrouterModel: $('cOrModel').value, geminiKey: $('cGemKey').value, geminiModel: $('cGemModel').value, clearKeys: clearKey, autoIndex: $('cAuto').checked });
        state.settings = await dc.settings.get();
        closeModal(); state.items.clear(); state.groups.clear(); state.selection.clear(); await load();
      } catch (e) { fail(e); }
    };
    $('cSave').onclick = () => save(false);
    if ($('cClearKey')) $('cClearKey').onclick = () => save(true);
  }
  $('btnSettings').onclick = openSettings;
  $('btnSync').onclick = () => load();

  function modal(html) {
    $('modalBox').innerHTML = html; $('modal').hidden = false;
    const c = $('mCancel') || $('cCancel'); if (c) c.onclick = closeModal;
  }
  function closeModal() { $('modal').hidden = true; $('modalBox').innerHTML = ''; vp.focus(); }


  // ---------- lens: hover over an item to read its attributes ----------
  const lens = { on: false, id: '', h: 0 };
  const lensEl = $('lens'), lensCard = $('lensCard');
  const lensList = a => (a || []).length ? `<ul>${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const lensChips = a => (a || []).length ? `<div class="chips">${a.map(x => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : '';
  function lensHtml(it) {
    const sec = (k, v) => v ? `<div class="lk">${k}</div>${v}` : '';
    const o = M.orientation(it);
    const meta = [it.kind, o, it.width ? it.width + '×' + it.height : '', it.source, String(it.createdAt || '').slice(0, 10)].filter(Boolean).join(' · ');
    const sw = (it.colors || []).length ? `<div class="sw">${it.colors.map(c => `<i style="background:${esc(c)}" title="${esc(c)}"></i>`).join('')}</div>` : '';
    const analysed = it.subject || it.description || it.summary || (it.details || []).length || (it.uses || []).length;
    return `<div class="lt">${esc(label(it))}</div><div class="muted">${esc(meta)}</div>`
      + sec('Subject', it.subject ? esc(it.subject) : '') + sec('Description', esc(it.description || it.summary || ''))
      + sec('Your note', esc(it.note || '')) + sec('Tags', lensChips(it.tags)) + sec('Colors', sw)
      + sec('Details worth noticing', lensList(it.details)) + sec('Could inspire', lensList(it.uses))
      + (!analysed && it.kind !== 'note' ? `<div class="empty" style="margin-top:8px">${state.indexing.has(it.id) ? 'Indexing…' : 'Not analysed yet. With an AI key (Settings) the lens also shows subject, details and uses.'}</div>` : '');
  }
  function lensTarget(t) {
    const el = t instanceof Element ? t.closest('.card, .inboxItem') : null;
    return el && el.dataset.id && state.items.has(el.dataset.id) ? el : null;
  }
  function setLens(on) {
    lens.on = on; document.body.classList.toggle('lensOn', on); $('btnLens').classList.toggle('on', on);
    lensEl.hidden = true; lens.id = ''; lensCard.innerHTML = '';
    els.forEach(el => el.classList.remove('lensHit'));
    if (on) toast('Lens on. Hover an item to see its attributes. Press L or Esc to put it away.');
  }
  function lensMove(e) {
    if (!lens.on) return;
    if (e.target instanceof Element && e.target.closest('#dock, #inspector, #modal, #selector')) { lensEl.hidden = true; return; }
    lensEl.hidden = false;
    lensEl.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    const hit = lensTarget(e.target), id = hit ? hit.dataset.id : '';
    if (id !== lens.id) {
      els.forEach((el, k) => el.classList.toggle('lensHit', k === id));
      lens.id = id; lensEl.classList.toggle('hit', !!id);
      lensCard.innerHTML = id ? lensHtml(state.items.get(id)) : '';
      lens.h = lensCard.offsetHeight;
    }
    lensEl.classList.toggle('flip', e.clientX > window.innerWidth - 400);
    if (id) lensCard.style.top = Math.max(12 - e.clientY, Math.min(-60, window.innerHeight - 12 - e.clientY - lens.h)) + 'px';
  }
  document.addEventListener('mousemove', lensMove);
  document.addEventListener('mouseleave', () => { if (lens.on) lensEl.hidden = true; });
  $('btnLens').onclick = () => setLens(!lens.on);

  // ---------- keyboard ----------
  document.addEventListener('keydown', e => {
    if (!$('modal').hidden) { if (e.key === 'Escape') closeModal(); return; }
    if (typing(e)) return;
    if (e.key === ' ') { spaceDown = true; e.preventDefault(); return; }
    if (state.carry) { if (e.key === 'Escape') cancelCarry(); return; }
    if (e.key === '/' || (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); openSelector(); }
    else if (e.key.toLowerCase() === 'g' && !e.ctrlKey && !e.metaKey) createGroup();
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); select(placed().map(i => i.id), false); }
    else if (e.key.toLowerCase() === 'l' && !e.ctrlKey && !e.metaKey) setLens(!lens.on);
    else if (e.key === 'Escape') { if (lens.on) { setLens(false); return; } state.selection.clear(); state.selectedGroup = null; renderAll(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (state.selectedGroup) {
        const id = state.selectedGroup; state.groups.delete(id); state.selectedGroup = null;
        placed().filter(i => i.groupId === id).forEach(i => { i.groupId = ''; markDirty([i.id]); });
        dc.store.deleteGroups([id]).catch(fail); renderAll();
      } else if (state.selection.size) {
        const ids = [...state.selection].filter(id => state.items.get(id) && state.items.get(id).placed);
        ids.forEach(id => Object.assign(state.items.get(id), { placed: false, groupId: '' }));
        markDirty(ids); state.selection.clear(); renderAll();
        toast(ids.length + ' moved back to the inbox.');
      }
    }
  });
  document.addEventListener('keyup', e => { if (e.key === ' ') spaceDown = false; });

  // ---------- start ----------
  (async () => {
    state.settings = await dc.settings.get();
    applyView();
    await load();
    setInterval(() => { if (state.settings.mode === 'sheets' && !state.carry && !drag) load(true); }, 10000);
  })();
})();
