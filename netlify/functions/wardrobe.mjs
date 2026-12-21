// Wardrobe storage API. One JSON document holds items, outfits and the profile;
// each photo is its own blob under img/<imageId>.
import { timingSafeEqual, createHash } from 'node:crypto';

export const config = { path: ['/api/wardrobe', '/api/wardrobe/image/*'] };

const DOC_KEY = 'wardrobe';
const IMAGE_PATH = '/api/wardrobe/image/';
const IMAGE_ID = /^[a-z0-9-]{8,64}$/;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_RETRIES = 3;

const CATEGORIES = ['jacket', 'sweater', 'top', 'pants', 'shoes', 'other'];
const SEASONS = ['spring', 'summer', 'fall', 'winter'];

export function keyOk(given) {
  const want = process.env.EDIT_KEY || '';
  if (!want || !given) return false;
  const h = (x) => createHash('sha256').update(String(x)).digest();
  return timingSafeEqual(h(given), h(want));
}

// ---------- validation ----------

class OpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
const badInput = () => new OpError(400, 'bad_input');
const notFound = () => new OpError(404, 'not_found');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function requireObject(v) {
  if (!isObject(v)) throw badInput();
  return v;
}

function requireId(v) {
  if (typeof v !== 'string' || !v) throw badInput();
  return v;
}

function text(max) {
  return (v) => {
    if (typeof v !== 'string') throw badInput();
    return v.trim().slice(0, max).trim();
  };
}

function textList(maxCount, maxLength) {
  return (v) => {
    if (!Array.isArray(v)) throw badInput();
    const clean = v
      .filter((s) => typeof s === 'string')
      .map((s) => s.trim().slice(0, maxLength).trim())
      .filter(Boolean);
    return [...new Set(clean)].slice(0, maxCount);
  };
}

function rating(v) {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw badInput();
  return Math.min(5, Math.max(1, Math.round(n)));
}

function category(v) {
  const c = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return CATEGORIES.includes(c) ? c : 'other';
}

function seasons(v) {
  if (!Array.isArray(v)) throw badInput();
  const given = v.map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''));
  return SEASONS.filter((s) => given.includes(s));
}

function imageId(v) {
  if (typeof v !== 'string' || !IMAGE_ID.test(v)) throw badInput();
  return v;
}

const ITEM_FIELDS = {
  category,
  name: text(100),
  colors: textList(10, 40),
  pattern: text(60),
  warmth: rating,
  formality: rating,
  seasons,
  notes: text(1000),
  imageId,
};

// Cleans the known fields that are present; everything else is dropped.
function cleanItemFields(input) {
  const out = {};
  for (const [field, clean] of Object.entries(ITEM_FIELDS)) {
    if (input[field] !== undefined && input[field] !== null) out[field] = clean(input[field]);
  }
  return out;
}

function placement(input) {
  requireObject(input);
  const num = (v, fallback, min, max) => {
    if (v === undefined || v === null) return fallback;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw badInput();
    return Math.min(max, Math.max(min, v));
  };
  return {
    x: num(input.x, 0, -10000, 10000),
    y: num(input.y, 0, -10000, 10000),
    scale: num(input.scale, 1, 0.01, 100),
    z: num(input.z, 0, -10000, 10000),
  };
}

function cleanOutfit(input, items) {
  // Ids of items that no longer exist are dropped, so an outfit saved on one
  // phone cannot bring back an item just deleted on another.
  const known = new Set(items.map((i) => i.id));
  const itemIds = textList(100, 100)(input.itemIds ?? []).filter((id) => known.has(id));
  const given = requireObject(input.placements ?? {});
  const placements = {};
  for (const id of itemIds) {
    if (Object.hasOwn(given, id)) placements[id] = placement(given[id]);
  }
  return {
    name: text(100)(input.name ?? ''),
    itemIds,
    placements,
    tags: textList(20, 40)(input.tags ?? []),
    tryOnImageId: input.tryOnImageId == null ? null : imageId(input.tryOnImageId),
  };
}

// ---------- operations ----------

export function emptyDoc() {
  return { items: [], outfits: [], profile: { bodyImageId: null, updatedAt: null }, rev: 0 };
}

function imageInUse(doc, id) {
  return (
    doc.profile.bodyImageId === id ||
    doc.items.some((i) => i.imageId === id) ||
    doc.outfits.some((o) => o.tryOnImageId === id)
  );
}

// Each op edits `doc` (a private copy) and returns the extra response fields.
const OPS = {
  addItem(doc, body, { now, newId }) {
    const input = requireObject(body.item);
    imageId(input.imageId);
    const item = {
      id: newId(),
      kind: 'item',
      category: 'other',
      name: '',
      colors: [],
      pattern: '',
      warmth: 3,
      formality: 3,
      seasons: [],
      notes: '',
      ...cleanItemFields(input),
      createdAt: now,
      updatedAt: now,
    };
    doc.items.push(item);
    return { item };
  },

  updateItem(doc, body, { now }) {
    const id = requireId(body.id);
    const patch = cleanItemFields(requireObject(body.patch));
    const item = doc.items.find((i) => i.id === id);
    if (!item) throw notFound();
    Object.assign(item, patch, { updatedAt: now });
    return { item };
  },

  deleteItem(doc, body, { now }) {
    const id = requireId(body.id);
    const index = doc.items.findIndex((i) => i.id === id);
    if (index < 0) throw notFound();
    doc.items.splice(index, 1);
    for (const outfit of doc.outfits) {
      if (!outfit.itemIds.includes(id) && !Object.hasOwn(outfit.placements, id)) continue;
      outfit.itemIds = outfit.itemIds.filter((x) => x !== id);
      delete outfit.placements[id];
      outfit.updatedAt = now;
    }
    return {};
  },

  setProfile(doc, body, { now }) {
    const { bodyImageId } = requireObject(body.profile);
    doc.profile = {
      bodyImageId: bodyImageId === null ? null : imageId(bodyImageId),
      updatedAt: now,
    };
    return { profile: doc.profile };
  },

  saveOutfit(doc, body, { now, newId }) {
    const input = requireObject(body.outfit);
    const isNew = input.id === undefined || input.id === null || input.id === '';
    const id = isNew ? newId() : requireId(input.id);
    const fields = cleanOutfit(input, doc.items);
    const index = isNew ? -1 : doc.outfits.findIndex((o) => o.id === id);
    if (!isNew && index < 0) throw notFound();
    const createdAt = isNew ? now : doc.outfits[index].createdAt;
    const outfit = { id, ...fields, createdAt, updatedAt: now };
    if (isNew) doc.outfits.push(outfit);
    else doc.outfits[index] = outfit;
    return { outfit };
  },

  deleteOutfit(doc, body) {
    const id = requireId(body.id);
    const index = doc.outfits.findIndex((o) => o.id === id);
    if (index < 0) throw notFound();
    doc.outfits.splice(index, 1);
    return {};
  },
};

/**
 * Applies one op without touching storage or the document passed in.
 * Returns {doc, result, deleteImageId} on success or {status, error} on failure.
 * deleteImageId is the photo to remove once doc is saved, or null.
 */
export function applyOp(doc, body, options = {}) {
  const context = {
    now: options.now ?? new Date().toISOString(),
    newId: options.newId ?? (() => globalThis.crypto.randomUUID()),
  };
  try {
    requireObject(body);
    if (typeof body.op !== 'string' || !Object.hasOwn(OPS, body.op)) {
      throw new OpError(400, 'bad_op');
    }
    const next = structuredClone(doc);
    const result = OPS[body.op](next, body, context);
    next.rev = doc.rev + 1;

    let deleteImageId = null;
    let removed = null;
    if (body.op === 'deleteItem') {
      removed = doc.items.find((i) => i.id === body.id).imageId;
    } else if (body.op === 'setProfile') {
      removed = doc.profile.bodyImageId;
    } else if (body.op === 'saveOutfit' || body.op === 'deleteOutfit') {
      const id = body.op === 'deleteOutfit' ? body.id : body.outfit.id;
      removed = doc.outfits.find((o) => o.id === id)?.tryOnImageId ?? null;
    }
    // Keep the photo if something else still shows it.
    if (removed && !imageInUse(next, removed)) deleteImageId = removed;
    return { doc: next, result, deleteImageId };
  } catch (err) {
    if (err instanceof OpError) return { status: err.status, error: err.code };
    throw err;
  }
}

// ---------- HTTP ----------

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function openBlobStore() {
  // Loaded on first use so the logic above can be tested without Netlify.
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: 'wardrobe', consistency: 'strong' });
}

async function loadDoc(store) {
  const found = await store.getWithMetadata(DOC_KEY, { type: 'json' });
  return found ? { doc: found.data, etag: found.etag } : { doc: emptyDoc(), etag: null };
}

async function handleOp(req, store) {
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'bad_input' }, 400);
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const { doc, etag } = await loadDoc(store);
    const applied = applyOp(doc, body);
    if (applied.error) return json({ error: applied.error }, applied.status);

    const condition = etag === null ? { onlyIfNew: true } : { onlyIfMatch: etag };
    const { modified } = await store.setJSON(DOC_KEY, applied.doc, condition);
    if (!modified) continue; // another phone saved first: reapply to its version

    if (applied.deleteImageId) await store.delete(`img/${applied.deleteImageId}`);
    return json({ ok: true, rev: applied.doc.rev, ...applied.result });
  }
  return json({ error: 'conflict' }, 500);
}

async function handleImage(req, store, id) {
  if (req.method !== 'GET' && req.method !== 'PUT') return json({ error: 'bad_op' }, 400);
  if (!IMAGE_ID.test(id)) return json({ error: 'bad_input' }, 400);
  const key = `img/${id}`;

  if (req.method === 'GET') {
    const found = await store.getWithMetadata(key, { type: 'arrayBuffer' });
    if (!found) return json({ error: 'not_found' }, 404);
    return new Response(found.data, {
      headers: {
        'content-type': found.metadata.contentType,
        'cache-control': 'private, max-age=31536000',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  const contentType = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!IMAGE_TYPES.includes(contentType)) return json({ error: 'bad_input' }, 400);
  if (Number(req.headers.get('content-length')) > MAX_IMAGE_BYTES) {
    return json({ error: 'bad_input' }, 400);
  }
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    return json({ error: 'bad_input' }, 400);
  }
  await store.set(key, bytes, { metadata: { contentType } });
  return json({ ok: true, imageId: id });
}

export async function handleRequest(req, openStore = openBlobStore) {
  if (!keyOk(req.headers.get('x-edit-key'))) return json({ error: 'bad_key' }, 401);

  const { pathname } = new URL(req.url);
  if (pathname.startsWith(IMAGE_PATH)) {
    return handleImage(req, await openStore(), pathname.slice(IMAGE_PATH.length));
  }
  if (req.method === 'GET') {
    const { doc } = await loadDoc(await openStore());
    const { items, outfits, profile, rev } = doc;
    return json({ items, outfits, profile, rev });
  }
  if (req.method === 'POST') return handleOp(req, await openStore());
  return json({ error: 'bad_op' }, 400);
}

export default async (req) => handleRequest(req);
