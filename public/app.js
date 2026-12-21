import { getAll, op, putImage, imageUrl, tag } from './api.js';
import { capturePhoto, newImageId } from './capture.js';
import { mountOutfits } from './outfits.js';

const CATS = [['jacket', 'Jackets'], ['sweater', 'Sweaters'], ['top', 'Tops'], ['pants', 'Pants'], ['shoes', 'Shoes'], ['other', 'Other']];
const SEASONS = ['spring', 'summer', 'fall', 'winter'];
const state = { items: [], outfits: [], profile: { bodyImageId: null }, loaded: false, error: '', tab: 'closet', detailId: null, cat: 'all', colour: '', season: '' };

const $ = (s) => document.querySelector(s);
const view = $('#view');

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(kid));
  return e;
}

function toast(msg) {
  const t = h('div', { class: 'toast', text: msg });
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 4000);
}
function busy(text) {
  $('#busy').hidden = !text;
  $('#busyText').textContent = text || '';
}
function errText(e) {
  if (e && e.code === 'bad_key') return 'Passcode not accepted.';
  if (e && e.code === 'network') return 'No connection.';
  return 'The server refused that (' + ((e && e.code) || 'error') + ').';
}

function loadImg(img, id) {
  imageUrl(id).then((u) => { img.src = u; }).catch(() => { img.alt = 'Image unavailable'; });
}
function thumb(id, alt) {
  const img = h('img', { alt: alt || '', loading: 'lazy' });
  loadImg(img, id);
  return img;
}

// ---------- data ----------
async function load() {
  state.error = '';
  try {
    const d = await getAll();
    state.items = d.items || [];
    state.outfits = d.outfits || [];
    state.profile = d.profile || { bodyImageId: null };
    state.loaded = true;
  } catch (e) {
    state.error = errText(e);
  }
  render(true);
}

// ---------- routing / chrome ----------
let outfitsMounted = false;
function setTab(t) { state.tab = t; state.detailId = null; outfitsMounted = false; render(true); window.scrollTo(0, 0); }
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.tab === 'add') startAdd(); else setTab(b.dataset.tab);
}));

function render(force) {
  // Background work must not wipe an open outfit editor.
  if (force !== true && state.loaded && state.tab === 'outfits' && outfitsMounted) return;
  if (state.tab !== 'outfits') outfitsMounted = false;
  document.querySelectorAll('.tab').forEach((b) => {
    if (b.dataset.tab === state.tab && !state.detailId) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const action = $('#topAction');
  action.replaceChildren();
  view.replaceChildren();
  if (!state.loaded) {
    $('#title').textContent = 'Wardrobe';
    if (state.error) {
      view.append(h('div', { class: 'empty' }, h('p', { class: 'err', text: state.error }), h('button', { class: 'btn primary', text: 'Try again', onclick: load })));
    } else view.append(h('div', { class: 'empty', text: 'Loading…' }));
    return;
  }
  const item = state.detailId && state.items.find((i) => i.id === state.detailId);
  if (item) return renderDetail(item);
  state.detailId = null;
  if (state.tab === 'me') return renderMe();
  if (state.tab === 'outfits') return renderOutfits();
  renderCloset();
}

// ---------- closet ----------
function renderCloset() {
  $('#title').textContent = 'Closet';
  if (!state.items.length) {
    view.append(h('div', { class: 'empty' },
      h('h2', { text: 'Your closet is empty' }),
      h('p', { text: 'Tap “+ Add”, photograph a jacket, sweater, top, pants or shoes on a plain background, and it appears here with tags filled in for you.' }),
      h('button', { class: 'btn primary', text: 'Add your first item', onclick: startAdd })));
    return;
  }
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Category' },
    [['all', 'All'], ...CATS].map(([v, label]) => h('button', {
      class: 'chip', type: 'button', text: label, 'aria-pressed': String(state.cat === v),
      onclick: () => { state.cat = v; render(); },
    })));
  const colours = [...new Set(state.items.flatMap((i) => i.colors || []))].sort();
  const colourSel = h('select', { 'aria-label': 'Filter by colour', onchange: (e) => { state.colour = e.target.value; render(); } },
    h('option', { value: '', text: 'Any colour' }), colours.map((c) => h('option', { value: c, text: c, selected: c === state.colour })));
  const seasonSel = h('select', { 'aria-label': 'Filter by season', onchange: (e) => { state.season = e.target.value; render(); } },
    h('option', { value: '', text: 'Any season' }), SEASONS.map((s) => h('option', { value: s, text: s, selected: s === state.season })));
  const shown = state.items.filter((i) =>
    (state.cat === 'all' || i.category === state.cat) &&
    (!state.colour || (i.colors || []).includes(state.colour)) &&
    (!state.season || (i.seasons || []).includes(state.season)));
  view.append(chips, h('div', { class: 'filters' }, colourSel, seasonSel));
  if (!shown.length) { view.append(h('div', { class: 'empty', text: 'Nothing matches these filters.' })); return; }
  view.append(h('div', { class: 'grid' }, shown.map((i) => h('button', {
    class: 'cell' + (i.pending ? ' pending' : ''), type: 'button', disabled: !!i.pending,
    onclick: () => { state.detailId = i.id; render(); window.scrollTo(0, 0); },
  }, h('div', { class: 'pic' }, thumb(i.imageId, i.name)), h('div', { class: 'cap', text: i.name || 'Untitled' })))));
}

// ---------- item form (review + detail) ----------
const clamp = (n) => Math.min(5, Math.max(1, Math.round(Number(n)) || 3));
function normaliseTags(t = {}) {
  return {
    category: CATS.some(([c]) => c === t.category) ? t.category : 'other',
    name: typeof t.name === 'string' ? t.name : '',
    colors: Array.isArray(t.colors) ? t.colors.map(String) : [],
    pattern: typeof t.pattern === 'string' ? t.pattern : '',
    warmth: clamp(t.warmth),
    formality: clamp(t.formality),
    seasons: Array.isArray(t.seasons) ? t.seasons.filter((s) => SEASONS.includes(s)) : [],
    notes: typeof t.notes === 'string' ? t.notes : '',
  };
}

function itemForm(v, onSubmit, submitLabel, extra) {
  const f = { ...v, seasons: [...v.seasons] };
  const name = h('input', { type: 'text', value: f.name, maxLength: 80 });
  const cat = h('select', {}, CATS.map(([c, l]) => h('option', { value: c, text: l.replace(/s$/, ''), selected: c === f.category })));
  const colors = h('input', { type: 'text', value: f.colors.join(', '), placeholder: 'e.g. navy, white' });
  const pattern = h('input', { type: 'text', value: f.pattern, placeholder: 'solid, striped…' });
  const slider = (key) => {
    const out = h('output', { text: String(f[key]) });
    const inp = h('input', { type: 'range', min: 1, max: 5, step: 1, value: f[key], oninput: () => { f[key] = Number(inp.value); out.textContent = inp.value; } });
    return h('div', { class: 'range' }, inp, out);
  };
  const seasonBox = h('div', { class: 'seasons' }, SEASONS.map((s) => {
    const b = h('button', { class: 'chip', type: 'button', text: s, 'aria-pressed': String(f.seasons.includes(s)) });
    b.onclick = () => {
      f.seasons = f.seasons.includes(s) ? f.seasons.filter((x) => x !== s) : [...f.seasons, s];
      b.setAttribute('aria-pressed', String(f.seasons.includes(s)));
    };
    return b;
  }));
  const notes = h('textarea', { value: f.notes });
  const fld = (label, el) => h('label', { class: 'fld' }, label, el);
  return h('form', {
    class: 'f',
    onsubmit: (e) => {
      e.preventDefault();
      onSubmit({
        category: cat.value, name: name.value.trim() || 'Untitled',
        colors: colors.value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
        pattern: pattern.value.trim(), warmth: f.warmth, formality: f.formality,
        seasons: SEASONS.filter((s) => f.seasons.includes(s)), notes: notes.value.trim(),
      });
    },
  }, fld('Name', name), fld('Category', cat), fld('Colours (comma separated)', colors), fld('Pattern', pattern),
  fld('Warmth (1 light – 5 heavy)', slider('warmth')), fld('Formality (1 casual – 5 formal)', slider('formality')),
  h('div', { class: 'fld' }, 'Seasons', seasonBox), fld('Notes', notes),
  h('button', { class: 'btn primary block', type: 'submit', text: submitLabel }), extra);
}

// ---------- add flow ----------
let adding = false;
async function startAdd() {
  if (adding) return;
  adding = true;
  try {
    const shot = await capturePhoto({ kind: 'item' });
    if (!shot) return;
    busy('Reading the garment…');
    let tags = normaliseTags({});
    let tagFailed = false;
    try { tags = normaliseTags(await tag(shot.dataUrl)); } catch { tagFailed = true; }
    busy('');
    showReview({ shot, tagFailed, url: URL.createObjectURL(shot.blob), imageId: null }, tags);
  } finally {
    busy('');
    adding = false;
  }
}

// rv = { shot, tagFailed, url (object URL of the photo), imageId (set once uploaded) }
function showReview(rv, tags) {
  state.detailId = null;
  document.querySelectorAll('.tab').forEach((b) => b.removeAttribute('aria-current'));
  $('#title').textContent = 'Review item';
  $('#topAction').replaceChildren(h('button', {
    class: 'btn ghost', text: 'Discard',
    onclick: () => { URL.revokeObjectURL(rv.url); setTab('closet'); },
  }));
  view.replaceChildren(...[
    h('div', { class: 'big' }, h('img', { src: rv.url, alt: 'New item' })),
    rv.tagFailed ? h('p', { class: 'note', text: 'Auto-tagging isn’t available right now. Fill in the tags yourself and save.' }) : null,
    itemForm(tags, (v) => saveNew(rv, v), 'Save to closet'),
  ].filter(Boolean));
  window.scrollTo(0, 0);
}

async function saveNew(rv, v) {
  busy('Saving…');
  try {
    if (!rv.imageId) {
      const id = newImageId();
      await putImage(id, rv.shot.blob);
      rv.imageId = id;
    }
    const r = await op({ op: 'addItem', item: { kind: 'item', imageId: rv.imageId, ...v } });
    state.items.unshift(r.item);
    state.cat = 'all'; state.colour = ''; state.season = '';
    URL.revokeObjectURL(rv.url);
    busy('');
    setTab('closet');
  } catch (e) {
    busy('');
    toast('Couldn’t save the item. ' + errText(e));
    showReview(rv, v);
  }
}

// ---------- detail ----------
function renderDetail(item) {
  $('#title').textContent = item.name || 'Item';
  $('#topAction').append(h('button', { class: 'btn ghost', text: '‹ Back', onclick: () => setTab('closet') }));
  view.append(
    h('div', { class: 'big' }, thumb(item.imageId, item.name)),
    itemForm(normaliseTags(item), (v) => saveEdit(item.id, v), 'Save changes',
      h('button', { class: 'btn danger block', type: 'button', text: 'Delete item', onclick: () => removeItem(item.id) })));
}

async function saveEdit(id, patch) {
  const i = state.items.findIndex((x) => x.id === id);
  if (i < 0) return;
  const before = state.items[i];
  state.items[i] = { ...before, ...patch };
  setTab('closet');
  try {
    const r = await op({ op: 'updateItem', id, patch });
    const j = state.items.findIndex((x) => x.id === id);
    if (j >= 0 && r.item) state.items[j] = r.item;
  } catch (e) {
    const j = state.items.findIndex((x) => x.id === id);
    if (j >= 0) state.items[j] = before;
    toast('Couldn’t save changes. ' + errText(e));
  }
  render();
}

async function removeItem(id) {
  if (!confirm('Delete this item from your closet?')) return;
  const i = state.items.findIndex((x) => x.id === id);
  if (i < 0) return;
  const before = state.items[i];
  state.items.splice(i, 1);
  setTab('closet');
  let deleted = true;
  try {
    await op({ op: 'deleteItem', id });
  } catch (e) {
    if (!e || e.code !== 'not_found') {
      deleted = false;
      state.items.splice(Math.min(i, state.items.length), 0, before);
      toast('Couldn’t delete the item. ' + errText(e));
    }
  }
  if (deleted) {
    state.outfits = state.outfits.map((o) => {
      const placements = { ...(o.placements || {}) };
      delete placements[id];
      return { ...o, itemIds: (o.itemIds || []).filter((x) => x !== id), placements };
    });
  }
  render();
}

// ---------- me ----------
function renderMe() {
  $('#title').textContent = 'Me';
  const id = state.profile && state.profile.bodyImageId;
  view.append(
    id ? h('div', { class: 'big tall' }, thumb(id, 'My full-body photo')) : h('p', { class: 'note', text: 'No full-body photo yet. You’ll need one for trying outfits on.' }),
    h('button', { class: 'btn primary block', text: id ? 'Retake my full-body photo' : 'Take my full-body photo', onclick: takeBody }),
    h('h2', { text: 'Tips for a good photo' }),
    h('ul', { class: 'tips' }, ['Stand against a plain wall', 'Use good, even light', 'Wear fitted, neutral clothes', 'Hold your arms slightly away from your body', 'Hold the phone at waist height'].map((t) => h('li', { text: t }))));
}

async function takeBody() {
  const shot = await capturePhoto({ kind: 'body' });
  if (!shot) return;
  const imageId = newImageId();
  const before = state.profile;
  busy('Saving photo…');
  try {
    await putImage(imageId, shot.blob);
    state.profile = { ...before, bodyImageId: imageId };
    render();
    const r = await op({ op: 'setProfile', profile: { bodyImageId: imageId } });
    if (r.profile) state.profile = r.profile;
  } catch (e) {
    state.profile = before;
    toast('Couldn’t save your photo. ' + errText(e));
  } finally { busy(''); }
  render();
}

// ---------- outfits ----------
function renderOutfits() {
  $('#title').textContent = 'Outfits';
  outfitsMounted = true;
  mountOutfits(view, {
    items: state.items.filter((i) => !i.pending),
    outfits: state.outfits,
    bodyImageId: state.profile && state.profile.bodyImageId,
    imageUrl,
    async saveOutfit(outfit) {
      try {
        const r = await op({ op: 'saveOutfit', outfit });
        const saved = r.outfit;
        const i = state.outfits.findIndex((x) => x.id === saved.id);
        if (i >= 0) state.outfits[i] = saved; else state.outfits.push(saved);
        return saved;
      } catch (e) {
        throw new Error(errText(e));
      }
    },
    async deleteOutfit(id) {
      try {
        await op({ op: 'deleteOutfit', id });
      } catch (e) {
        if (!e || e.code !== 'not_found') throw new Error(errText(e));
      }
      state.outfits = state.outfits.filter((x) => x.id !== id);
    },
    toast,
    setTitle: (text) => { $('#title').textContent = text; },
    setTopAction: (el) => { $('#topAction').replaceChildren(...(el ? [el] : [])); },
    goToMe: () => setTab('me'),
  });
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render();
load();
