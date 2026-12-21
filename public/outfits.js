// Outfits screen: a list of saved outfits and a 2D builder that lays garments
// over the body photo. No imports, and nothing touches the DOM at load time.
//
// A placement is relative to a fixed 3:4 stage: x and y are the centre of the
// garment (0..1 of the stage), scale is its width as a fraction of the stage
// width, and z is an integer stacking order (higher is in front).

const CATS = [['jacket', 'Jackets'], ['sweater', 'Sweaters'], ['top', 'Tops'], ['pants', 'Pants'], ['shoes', 'Shoes'], ['other', 'Other']];
const ONE_ONLY = ['pants', 'shoes'];
const MAX_Z = 999;
const TAP_SLOP = 6; // px a finger may wander and still count as a tap
const NUDGE = 0.02;
const ZOOM = 1.1;

const DEFAULTS = new Map([
  ['shoes', { x: 0.5, y: 0.93, scale: 0.26, z: 10 }],
  ['pants', { x: 0.5, y: 0.68, scale: 0.3, z: 20 }],
  ['top', { x: 0.5, y: 0.33, scale: 0.42, z: 30 }],
  ['sweater', { x: 0.5, y: 0.34, scale: 0.46, z: 40 }],
  ['jacket', { x: 0.5, y: 0.35, scale: 0.5, z: 50 }],
  ['other', { x: 0.5, y: 0.5, scale: 0.3, z: 60 }],
]);

// ---------- pure helpers ----------
export function defaultPlacement(category) {
  return { ...(DEFAULTS.get(category) || DEFAULTS.get('other')) };
}

export function clampPlacement(p) {
  const src = p || {};
  const d = DEFAULTS.get('other');
  const num = (key, min, max) => Math.min(max, Math.max(min, Number.isFinite(src[key]) ? src[key] : d[key]));
  return { x: num('x', 0, 1), y: num('y', 0, 1), scale: num('scale', 0.05, 1.5), z: Math.round(num('z', 0, MAX_Z)) };
}

export function bringToFront(placements, itemId) {
  const out = {};
  for (const [id, p] of Object.entries(placements || {})) out[id] = clampPlacement(p);
  if (!Object.hasOwn(out, itemId)) return out;
  const others = Object.keys(out).filter((id) => id !== itemId).sort((a, b) => out[a].z - out[b].z);
  if (!others.length) return out;
  const top = out[others[others.length - 1]].z;
  if (out[itemId].z > top) return out;
  if (top < MAX_Z) {
    out[itemId].z = top + 1;
  } else {
    // No room above: renumber everything from 0, keeping the order.
    [...others, itemId].forEach((id, i) => { out[id].z = Math.min(MAX_Z, i); });
  }
  return out;
}

// ---------- styles ----------
// The image rules carry two classes and an element on purpose: styles.css has
// `.cell img{width:100%;height:100%}`, which would otherwise resize the
// garments in the list previews and shift them away from their saved place.
const CSS = `
.of-stage{position:relative;isolation:isolate;overflow:hidden;width:100%;aspect-ratio:3/4;background:var(--tile)}
.of-stage.of-edit{width:min(100%,46vh);min-width:min(100%,240px);margin:0 auto 12px;border-radius:16px;touch-action:none;
  user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.of-stage img.of-body{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block;pointer-events:none}
.of-stage img.of-g{position:absolute;height:auto;max-width:none;max-height:none;object-fit:fill;display:block;transform:translate(-50%,-50%)}
.of-stage img.of-g.of-missing{aspect-ratio:1;background:var(--card);border:1px dashed var(--mute);font-size:.7rem}
.of-stage img.of-g.of-sel{outline:2px dashed var(--accent);outline-offset:2px}
.of-edit img.of-g{cursor:grab}
.of-figure{position:absolute;inset:0;pointer-events:none;opacity:.35}
.of-figure::before,.of-figure::after{content:"";position:absolute;left:50%;transform:translateX(-50%);background:var(--mute)}
.of-figure::before{top:5%;width:15%;height:11%;border-radius:50%}
.of-figure::after{top:18%;width:34%;height:76%;border-radius:18% 18% 8% 8%/12% 12% 4% 4%}
.of-new{margin-bottom:12px}
.of-tools{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:12px}
.of-tools[hidden]{display:none}
.of-tools .btn{min-width:0;padding:0 4px}
.of-hint{color:var(--mute);font-size:.9rem;text-align:center;margin:0 0 10px}
.of-hint[hidden]{display:none}
.of-layers .chip{max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.of-strip{display:flex;gap:8px;overflow-x:auto;padding:4px 2px 12px}
.of-thumb{flex:none;width:88px;padding:0;border:2px solid var(--line);border-radius:12px;background:var(--card);overflow:hidden;cursor:pointer}
.of-thumb[aria-pressed=true]{border-color:var(--accent)}
.of-thumb img{display:block;width:100%;height:80px;object-fit:contain;background:var(--tile)}
.of-thumb span{display:block;padding:4px 6px;font-size:.75rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.of-thumb[aria-pressed=true] span{background:var(--accent);color:var(--accent-ink)}
.of-need{margin-bottom:12px}
.of-need p{margin:0 0 8px}
`;

function injectCss() {
  if (document.getElementById('of-style')) return;
  const style = document.createElement('style');
  style.id = 'of-style';
  style.textContent = CSS;
  document.head.append(style);
}

// ---------- DOM helpers ----------
// Null children are skipped: DOM append() would print the word "null".
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
  return e;
}

function button(cls, text, onclick, props = {}) {
  return h('button', { type: 'button', class: cls, text, onclick, ...props });
}

function errText(e) {
  if (e && e.code === 'bad_key') return 'Passcode not accepted.';
  if (e && e.code === 'network') return 'No connection.';
  return (e && e.message) || 'Something went wrong.';
}

function place(node, p) {
  node.style.left = p.x * 100 + '%';
  node.style.top = p.y * 100 + '%';
  node.style.width = p.scale * 100 + '%';
  node.style.zIndex = String(p.z);
}

const itemName = (item) => item.name || 'Untitled';

// The garments of an outfit that still exist, with safe placements.
function readOutfit(outfit, itemsById) {
  const ids = [...new Set(outfit.itemIds || [])].filter((id) => itemsById.has(id));
  const given = outfit.placements || {};
  const placements = {};
  for (const id of ids) {
    const fallback = defaultPlacement(itemsById.get(id).category);
    placements[id] = clampPlacement(Object.hasOwn(given, id) ? { ...fallback, ...given[id] } : fallback);
  }
  return { ids, placements };
}

// ---------- screen ----------
export function mountOutfits(container, ctx) {
  injectCss();
  // ctx.outfits may be a snapshot, so remember what this screen changed itself.
  const saved = new Map();
  const deleted = new Set();

  const itemsById = () => new Map((ctx.items || []).filter((i) => !i.pending).map((i) => [i.id, i]));

  function outfits() {
    const base = ctx.outfits || [];
    const known = new Set(base.map((o) => o.id));
    return [...base.map((o) => saved.get(o.id) || o), ...[...saved.values()].filter((o) => !known.has(o.id))]
      .filter((o) => !deleted.has(o.id));
  }

  function setImage(img, id, onFail) {
    Promise.resolve().then(() => ctx.imageUrl(id)).then((u) => { img.src = u; }).catch(onFail);
  }

  function bodyLayer() {
    const figure = () => h('div', { class: 'of-figure' });
    if (!ctx.bodyImageId) return figure();
    const img = h('img', { class: 'of-body', alt: '' });
    setImage(img, ctx.bodyImageId, () => img.replaceWith(figure()));
    return img;
  }

  function garment(item, p, alt) {
    const img = h('img', { class: 'of-g', alt });
    img.draggable = false;
    img.dataset.id = item.id;
    place(img, p);
    setImage(img, item.imageId, () => { img.classList.add('of-missing'); img.alt = itemName(item); });
    return img;
  }

  // ---------- list ----------
  function showList() {
    ctx.setTitle('Outfits');
    ctx.setTopAction(null);
    const items = itemsById();
    const list = outfits();
    const root = h('div', { class: 'of-root' });
    if (!items.size) {
      root.append(h('div', { class: 'empty' },
        h('h2', { text: 'Add clothes first' }),
        h('p', { text: 'Outfits are made from the clothes in your closet. Add a few items, then come back here to put them together.' })));
    } else if (!list.length) {
      root.append(h('div', { class: 'empty' },
        h('h2', { text: 'No outfits yet' }),
        h('p', { text: 'Lay your clothes over your photo and save the combinations you like.' }),
        button('btn primary', 'New outfit', () => showEditor(null))));
    } else {
      root.append(button('btn primary block of-new', 'New outfit', () => showEditor(null)));
    }
    if (list.length) {
      root.append(h('div', { class: 'grid' }, list.map((outfit) => {
        const { ids, placements } = readOutfit(outfit, items);
        return h('button', { type: 'button', class: 'cell', onclick: () => showEditor(outfit) },
          h('div', { class: 'of-stage' }, bodyLayer(), ids.map((id) => garment(items.get(id), placements[id], ''))),
          h('div', { class: 'cap', text: outfit.name || 'Untitled outfit' }));
      })));
    }
    container.replaceChildren(root);
  }

  // ---------- editor ----------
  function showEditor(outfit) {
    const items = itemsById();
    let { ids, placements } = readOutfit(outfit || {}, items);
    let selected = null;
    let category = 'all';
    let busy = false;
    const nodes = new Map(); // itemId -> garment <img>

    ctx.setTitle(outfit ? 'Edit outfit' : 'New outfit');
    const back = button('btn ghost', '‹ Back', () => { if (mayLeave()) leave(); });
    ctx.setTopAction(back);

    const stage = h('div', { class: 'of-stage of-edit', role: 'group', 'aria-label': 'Outfit preview' }, bodyLayer());
    const hint = h('p', { class: 'of-hint' });
    const layers = h('div', { class: 'chips of-layers', role: 'group', 'aria-label': 'Select a garment on the outfit' });
    const act = (cls, text, fn, label) => button('btn' + cls, text, () => { if (selected && !busy) fn(selected); }, { 'aria-label': label });
    const tools = h('div', { class: 'of-tools', role: 'group', 'aria-label': 'Selected garment' },
      act('', 'Smaller', (id) => change(id, { scale: placements[id].scale / ZOOM })),
      act('', 'Bigger', (id) => change(id, { scale: placements[id].scale * ZOOM })),
      act('', 'To front', (id) => { placements = bringToFront(placements, id); placeAll(); }),
      act(' danger', 'Remove', (id) => removeItem(id)),
      act('', '←', (id) => change(id, { x: placements[id].x - NUDGE }), 'Move left'),
      act('', '↑', (id) => change(id, { y: placements[id].y - NUDGE }), 'Move up'),
      act('', '↓', (id) => change(id, { y: placements[id].y + NUDGE }), 'Move down'),
      act('', '→', (id) => change(id, { x: placements[id].x + NUDGE }), 'Move right'));
    const catChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Category' });
    const strip = h('div', { class: 'of-strip', role: 'group', 'aria-label': 'Your clothes' });
    const nameInput = h('input', { type: 'text', maxLength: 100, value: (outfit && outfit.name) || '', placeholder: 'e.g. Friday office' });
    const tagsInput = h('input', { type: 'text', value: ((outfit && outfit.tags) || []).join(', '), placeholder: 'e.g. work, winter' });
    const saveBtn = h('button', { type: 'submit', class: 'btn primary block', text: 'Save outfit' });
    const deleteBtn = outfit ? button('btn danger block', 'Delete outfit', remove) : null;

    const root = h('div', { class: 'of-root' },
      stage,
      ctx.bodyImageId ? null : h('div', { class: 'note of-need' },
        h('p', { text: 'Add a full-body photo to see outfits on yourself.' }),
        button('btn block', 'Take my full-body photo', () => { if (mayLeave()) ctx.goToMe(); })),
      hint, layers, tools, catChips, strip,
      h('form', { class: 'f', onsubmit: (e) => { e.preventDefault(); save(); } },
        h('label', { class: 'fld' }, 'Name', nameInput),
        h('label', { class: 'fld' }, 'Tags (comma separated)', tagsInput),
        saveBtn, deleteBtn));

    const snapshot = () => JSON.stringify([nameInput.value, tagsInput.value, ids, ids.map((id) => {
      const { x, y, scale, z } = placements[id];
      return [x, y, scale, z];
    })]);

    // ----- garments -----
    function placeAll() {
      for (const [id, node] of nodes) place(node, placements[id]);
    }
    function change(id, patch) {
      placements[id] = clampPlacement({ ...placements[id], ...patch });
      place(nodes.get(id), placements[id]);
    }
    function select(id) {
      selected = id;
      for (const [nodeId, node] of nodes) node.classList.toggle('of-sel', nodeId === id);
      for (const chip of layers.children) chip.setAttribute('aria-pressed', String(chip.dataset.id === id));
      tools.hidden = !id;
      hint.hidden = !!id;
      hint.textContent = ids.length ? 'Tap a garment to move or resize it.' : 'Tap clothes below to add them.';
    }
    function garmentsChanged(nextSelected) {
      layers.replaceChildren(...ids.map((id) => {
        const chip = button('chip', itemName(items.get(id)), () => { if (!busy) select(id); });
        chip.dataset.id = id;
        return chip;
      }));
      for (const thumb of strip.children) thumb.setAttribute('aria-pressed', String(ids.includes(thumb.dataset.id)));
      select(nextSelected);
    }
    function mountGarment(id) {
      const item = items.get(id);
      const node = garment(item, placements[id], itemName(item));
      nodes.set(id, node);
      stage.append(node);
    }
    function drop(id) {
      ids = ids.filter((x) => x !== id);
      delete placements[id];
      nodes.get(id).remove();
      nodes.delete(id);
    }
    function removeItem(id) {
      drop(id);
      garmentsChanged(selected === id ? null : selected);
    }
    function addItem(id) {
      const cat = items.get(id).category;
      if (ONE_ONLY.includes(cat)) ids.filter((x) => items.get(x).category === cat).forEach(drop);
      ids = [...ids, id];
      placements[id] = defaultPlacement(cat);
      mountGarment(id);
      garmentsChanged(id);
    }

    // ----- clothes strip -----
    function renderStrip() {
      const shown = [...items.values()].filter((i) => category === 'all' || i.category === category);
      strip.replaceChildren(...shown.map((item) => {
        const img = h('img', { alt: '' });
        setImage(img, item.imageId, () => {});
        const thumb = h('button', {
          type: 'button', class: 'of-thumb', 'aria-pressed': String(ids.includes(item.id)),
          onclick: () => {
            if (busy) return;
            if (ids.includes(item.id)) removeItem(item.id); else addItem(item.id);
          },
        }, img, h('span', { text: itemName(item) }));
        thumb.dataset.id = item.id;
        return thumb;
      }));
      strip.scrollLeft = 0;
    }
    const present = new Set([...items.values()].map((i) => i.category));
    for (const [value, label] of [['all', 'All'], ...CATS.filter(([c]) => present.has(c))]) {
      const chip = button('chip', label, () => {
        category = value;
        for (const c of catChips.children) c.setAttribute('aria-pressed', String(c === chip));
        renderStrip();
      }, { 'aria-pressed': String(value === category) });
      catChips.append(chip);
    }

    // ----- gestures -----
    // Every listener is on the stage itself, so it goes away with the view.
    const points = new Map(); // pointerId -> {x, y}
    let active = null; // garment being moved
    let tapped = null; // garment under the first finger
    let moved = false;
    let base = null; // finger geometry and placement the gesture is measured from

    function geometry() {
      const [a, b = a] = [...points.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
    }
    function rebase() {
      base = active && placements[active] && points.size ? { ...geometry(), start: placements[active] } : null;
    }
    function insideSelected(e) {
      if (!selected) return false;
      const r = nodes.get(selected).getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    }
    stage.addEventListener('pointerdown', (e) => {
      if (busy || e.button > 0 || points.size >= 2) return;
      const node = e.target.closest('.of-g');
      const under = node ? node.dataset.id : null;
      if (!points.size) {
        moved = false;
        tapped = under;
        // The selected garment stays draggable even when another covers it.
        active = insideSelected(e) ? selected : under || selected;
      } else {
        moved = true;
        active = active || under;
        if (active) select(active);
      }
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { stage.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      rebase();
    });
    stage.addEventListener('pointermove', (e) => {
      if (!points.has(e.pointerId)) return;
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (busy || !base || !placements[active]) return;
      const now = geometry();
      if (!moved) {
        if (Math.hypot(now.x - base.x, now.y - base.y) < TAP_SLOP) return;
        moved = true;
        select(active);
        rebase();
        return;
      }
      const r = stage.getBoundingClientRect();
      if (!r.width || !r.height) return;
      change(active, {
        x: base.start.x + (now.x - base.x) / r.width,
        y: base.start.y + (now.y - base.y) / r.height,
        scale: points.size === 2 && base.dist > 0 ? base.start.scale * (now.dist / base.dist) : base.start.scale,
      });
    });
    const release = (e) => {
      if (!points.delete(e.pointerId)) return;
      if (points.size) { rebase(); return; }
      if (!moved && !busy && e.type === 'pointerup') select(tapped && placements[tapped] ? tapped : null);
      active = null;
      base = null;
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, release);

    // ----- leaving, saving, deleting -----
    function mayLeave() {
      return !busy && (snapshot() === initial || window.confirm('Leave without saving your changes?'));
    }
    function leave() {
      showList();
      window.scrollTo(0, 0);
    }
    function setBusy(on) {
      busy = on;
      root.inert = on;
      back.disabled = on;
      saveBtn.disabled = on;
      saveBtn.textContent = on ? 'Saving…' : 'Save outfit';
      if (deleteBtn) deleteBtn.disabled = on;
    }
    async function save() {
      if (busy) return;
      if (!outfit && !ids.length) { ctx.toast('Add at least one item first.'); return; }
      const next = {
        ...(outfit || {}),
        name: nameInput.value.trim() || 'Untitled outfit',
        itemIds: [...ids],
        placements: Object.fromEntries(ids.map((id) => [id, clampPlacement(placements[id])])),
        tags: [...new Set(tagsInput.value.split(',').map((t) => t.trim()).filter(Boolean))],
        tryOnImageId: (outfit && outfit.tryOnImageId) || null,
      };
      setBusy(true);
      try {
        const result = (await ctx.saveOutfit(next)) || next;
        if (result.id) saved.set(result.id, result);
      } catch (e) {
        setBusy(false);
        ctx.toast('Couldn’t save the outfit. ' + errText(e));
        return;
      }
      ctx.toast('Outfit saved.');
      // The user may have gone to another tab meanwhile: don't draw over it.
      if (root.isConnected) leave();
    }
    async function remove() {
      if (busy || !window.confirm('Delete this outfit?')) return;
      setBusy(true);
      saveBtn.textContent = 'Save outfit';
      try {
        await ctx.deleteOutfit(outfit.id);
        deleted.add(outfit.id);
      } catch (e) {
        setBusy(false);
        ctx.toast('Couldn’t delete the outfit. ' + errText(e));
        return;
      }
      if (root.isConnected) leave();
    }

    ids.forEach(mountGarment);
    renderStrip();
    garmentsChanged(null);
    const initial = snapshot();
    container.replaceChildren(root);
    window.scrollTo(0, 0);
  }

  showList();
}
