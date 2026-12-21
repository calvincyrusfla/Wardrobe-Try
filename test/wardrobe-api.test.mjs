import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, {
  applyOp,
  config,
  emptyDoc,
  handleRequest,
  keyOk,
  MAX_IMAGE_BYTES,
} from '../netlify/functions/wardrobe.mjs';

const KEY = 'test-passcode';
const IMG_A = 'image-aaaa';
const IMG_B = 'image-bbbb';
const previousKey = process.env.EDIT_KEY;

beforeEach(() => {
  process.env.EDIT_KEY = KEY;
});
afterEach(() => {
  if (previousKey === undefined) delete process.env.EDIT_KEY;
  else process.env.EDIT_KEY = previousKey;
});

// In-memory stand-in for the parts of the Netlify Blobs store the API uses.
function fakeStore() {
  const blobs = new Map();
  let version = 0;
  const put = (key, data, metadata = {}) => {
    const etag = `"${++version}"`;
    blobs.set(key, { data, metadata, etag });
    return { modified: true, etag };
  };
  return {
    blobs,
    beforeSetJSON: null,
    async getWithMetadata(key, { type }) {
      const found = blobs.get(key);
      if (!found) return null;
      return { ...found, data: type === 'json' ? JSON.parse(found.data) : found.data };
    },
    async setJSON(key, value, { onlyIfMatch, onlyIfNew } = {}) {
      if (this.beforeSetJSON) await this.beforeSetJSON();
      const current = blobs.get(key);
      if (onlyIfNew && current) return { modified: false };
      if (onlyIfMatch && current?.etag !== onlyIfMatch) return { modified: false };
      return put(key, JSON.stringify(value));
    },
    async set(key, data, { metadata } = {}) {
      return put(key, data, metadata);
    },
    async delete(key) {
      blobs.delete(key);
    },
  };
}

function call(store, method, path, { body, headers = {}, key = KEY } = {}) {
  const req = new Request(`https://example.test${path}`, {
    method,
    body,
    headers: { ...(key ? { 'x-edit-key': key } : {}), ...headers },
  });
  return handleRequest(req, async () => store);
}

const post = (store, body) =>
  call(store, 'POST', '/api/wardrobe', { body: JSON.stringify(body) });

async function expectError(res, status, error) {
  assert.equal(res.status, status);
  assert.deepEqual(await res.json(), { error });
}

function ok(applied) {
  assert.equal(applied.error, undefined);
  return applied;
}

function docWithItems() {
  let n = 0;
  const options = { now: 'T1', newId: () => `item-${++n}` };
  let { doc } = ok(applyOp(emptyDoc(), { op: 'addItem', item: { imageId: IMG_A } }, options));
  ({ doc } = ok(applyOp(doc, { op: 'addItem', item: { imageId: IMG_B } }, options)));
  return doc;
}

// ---------- pure ops ----------

test('addItem normalises fields and assigns server fields', () => {
  const before = emptyDoc();
  const { doc, result } = ok(
    applyOp(
      before,
      {
        op: 'addItem',
        item: {
          id: 'mine',
          createdAt: 'mine',
          category: 'spaceship',
          name: `  ${'n'.repeat(300)}  `,
          colors: [' navy ', 'navy', '', 7],
          pattern: ' striped ',
          warmth: 99,
          formality: -4,
          seasons: ['winter', 'monsoon', 'fall'],
          notes: ' warm ',
          imageId: IMG_A,
          extra: true,
        },
      },
      { now: 'T1', newId: () => 'item-1' },
    ),
  );
  assert.deepEqual(result.item, {
    id: 'item-1',
    kind: 'item',
    category: 'other',
    name: 'n'.repeat(100),
    colors: ['navy'],
    pattern: 'striped',
    warmth: 5,
    formality: 1,
    seasons: ['fall', 'winter'],
    notes: 'warm',
    imageId: IMG_A,
    createdAt: 'T1',
    updatedAt: 'T1',
  });
  assert.equal(doc.rev, 1);
  assert.deepEqual(before, emptyDoc(), 'the input document is not modified');
});

test('updateItem changes only known patched fields', () => {
  const { doc, result } = ok(
    applyOp(
      docWithItems(),
      { op: 'updateItem', id: 'item-1', patch: { name: ' Coat ', id: 'x', kind: 'x', createdAt: 'x' } },
      { now: 'T2' },
    ),
  );
  assert.equal(result.item.name, 'Coat');
  assert.equal(result.item.id, 'item-1');
  assert.equal(result.item.kind, 'item');
  assert.equal(result.item.imageId, IMG_A);
  assert.equal(result.item.createdAt, 'T1');
  assert.equal(result.item.updatedAt, 'T2');
  assert.equal(doc.rev, 3);
});

test('saveOutfit creates, then replaces, keeping createdAt', () => {
  const created = ok(
    applyOp(
      docWithItems(),
      {
        op: 'saveOutfit',
        outfit: {
          name: ' Work ',
          itemIds: ['item-1', 'gone'],
          placements: { 'item-1': { x: 1, y: 2, scale: 1.5, z: 3, junk: 1 }, 'item-2': { x: 9 } },
          tags: ['smart'],
          junk: 1,
        },
      },
      { now: 'T2', newId: () => 'outfit-1' },
    ),
  );
  assert.deepEqual(created.result.outfit, {
    id: 'outfit-1',
    name: 'Work',
    itemIds: ['item-1'],
    placements: { 'item-1': { x: 1, y: 2, scale: 1.5, z: 3 } },
    tags: ['smart'],
    tryOnImageId: null,
    createdAt: 'T2',
    updatedAt: 'T2',
  });

  const replaced = ok(
    applyOp(created.doc, { op: 'saveOutfit', outfit: { id: 'outfit-1', name: 'New' } }, { now: 'T3' }),
  );
  assert.equal(replaced.doc.outfits.length, 1);
  assert.deepEqual(replaced.result.outfit, {
    id: 'outfit-1',
    name: 'New',
    itemIds: [],
    placements: {},
    tags: [],
    tryOnImageId: null,
    createdAt: 'T2',
    updatedAt: 'T3',
  });
});

test('deleteOutfit removes the outfit', () => {
  const { doc } = applyOp(emptyDoc(), { op: 'saveOutfit', outfit: {} }, { newId: () => 'outfit-1' });
  assert.deepEqual(ok(applyOp(doc, { op: 'deleteOutfit', id: 'outfit-1' })).doc.outfits, []);
});

test('setProfile sets and clears the body photo', () => {
  const set = ok(
    applyOp(emptyDoc(), { op: 'setProfile', profile: { bodyImageId: IMG_A, x: 1 } }, { now: 'T1' }),
  );
  assert.deepEqual(set.result.profile, { bodyImageId: IMG_A, updatedAt: 'T1' });
  const cleared = ok(applyOp(set.doc, { op: 'setProfile', profile: { bodyImageId: null } }));
  assert.equal(cleared.doc.profile.bodyImageId, null);
});

test('deleteItem drops the item from every outfit', () => {
  let doc = docWithItems();
  for (const name of ['one', 'two']) {
    const outfit = {
      name,
      itemIds: ['item-1', 'item-2'],
      placements: { 'item-1': { x: 1 }, 'item-2': { x: 2 } },
    };
    ({ doc } = ok(applyOp(doc, { op: 'saveOutfit', outfit })));
  }
  const deleted = ok(applyOp(doc, { op: 'deleteItem', id: 'item-1' }));
  assert.equal(deleted.deleteImageId, IMG_A);
  assert.deepEqual(deleted.doc.items.map((i) => i.id), ['item-2']);
  assert.equal(deleted.doc.outfits.length, 2);
  for (const outfit of deleted.doc.outfits) {
    assert.deepEqual(outfit.itemIds, ['item-2']);
    assert.deepEqual(Object.keys(outfit.placements), ['item-2']);
  }
});

test('deleteItem keeps a photo that is still used elsewhere', () => {
  const { doc } = applyOp(docWithItems(), { op: 'setProfile', profile: { bodyImageId: IMG_A } });
  assert.equal(ok(applyOp(doc, { op: 'deleteItem', id: 'item-1' })).deleteImageId, null);
});

test('setProfile deletes the replaced or cleared body photo', () => {
  const { doc } = ok(applyOp(emptyDoc(), { op: 'setProfile', profile: { bodyImageId: IMG_A } }));
  const replaced = ok(applyOp(doc, { op: 'setProfile', profile: { bodyImageId: IMG_B } }));
  assert.equal(replaced.deleteImageId, IMG_A);
  const cleared = ok(applyOp(doc, { op: 'setProfile', profile: { bodyImageId: null } }));
  assert.equal(cleared.deleteImageId, IMG_A);
  const same = ok(applyOp(doc, { op: 'setProfile', profile: { bodyImageId: IMG_A } }));
  assert.equal(same.deleteImageId, null);
});

test('setProfile keeps a replaced body photo that an item still uses', () => {
  let { doc } = ok(applyOp(docWithItems(), { op: 'setProfile', profile: { bodyImageId: IMG_A } }));
  doc = ok(applyOp(doc, { op: 'setProfile', profile: { bodyImageId: IMG_B } })).doc;
  assert.equal(ok(applyOp(doc, { op: 'setProfile', profile: { bodyImageId: null } })).deleteImageId, null);
});

test('saveOutfit and deleteOutfit delete an unused try-on photo', () => {
  const IMG_C = 'image-cccc';
  const saved = ok(
    applyOp(emptyDoc(), { op: 'saveOutfit', outfit: { tryOnImageId: IMG_C } }, { newId: () => 'outfit-1' }),
  );
  const same = ok(
    applyOp(saved.doc, { op: 'saveOutfit', outfit: { id: 'outfit-1', tryOnImageId: IMG_C } }),
  );
  assert.equal(same.deleteImageId, null);
  const replaced = ok(
    applyOp(saved.doc, { op: 'saveOutfit', outfit: { id: 'outfit-1', tryOnImageId: IMG_B } }),
  );
  assert.equal(replaced.deleteImageId, IMG_C);
  const cleared = ok(applyOp(saved.doc, { op: 'saveOutfit', outfit: { id: 'outfit-1' } }));
  assert.equal(cleared.deleteImageId, IMG_C);
  const deleted = ok(applyOp(saved.doc, { op: 'deleteOutfit', id: 'outfit-1' }));
  assert.equal(deleted.deleteImageId, IMG_C);
});

test('a try-on photo still used elsewhere is not deleted', () => {
  let doc = ok(applyOp(docWithItems(), { op: 'setProfile', profile: { bodyImageId: IMG_B } })).doc;
  doc = ok(
    applyOp(doc, { op: 'saveOutfit', outfit: { tryOnImageId: IMG_A } }, { newId: () => 'o1' }),
  ).doc;
  doc = ok(
    applyOp(doc, { op: 'saveOutfit', outfit: { tryOnImageId: IMG_B } }, { newId: () => 'o2' }),
  ).doc;
  // IMG_A is also an item photo, IMG_B is also the body photo.
  assert.equal(ok(applyOp(doc, { op: 'deleteOutfit', id: 'o1' })).deleteImageId, null);
  assert.equal(ok(applyOp(doc, { op: 'deleteOutfit', id: 'o2' })).deleteImageId, null);
  assert.equal(
    ok(applyOp(doc, { op: 'saveOutfit', outfit: { id: 'o1', tryOnImageId: null } })).deleteImageId,
    null,
  );
});

test('invalid ops are refused with the contract error codes', () => {
  const cases = [
    [null, 400, 'bad_input'],
    [[], 400, 'bad_input'],
    [{}, 400, 'bad_op'],
    [{ op: 'explode' }, 400, 'bad_op'],
    [{ op: 'toString' }, 400, 'bad_op'],
    [{ op: 'addItem' }, 400, 'bad_input'],
    [{ op: 'addItem', item: { name: 'no image' } }, 400, 'bad_input'],
    [{ op: 'addItem', item: { imageId: '../wardrobe' } }, 400, 'bad_input'],
    [{ op: 'addItem', item: { imageId: IMG_A, warmth: 'hot' } }, 400, 'bad_input'],
    [{ op: 'addItem', item: { imageId: IMG_A, colors: 'red' } }, 400, 'bad_input'],
    [{ op: 'updateItem', patch: {} }, 400, 'bad_input'],
    [{ op: 'updateItem', id: 'item-1' }, 400, 'bad_input'],
    [{ op: 'updateItem', id: 'item-1', patch: { name: 5 } }, 400, 'bad_input'],
    [{ op: 'updateItem', id: 'nope', patch: {} }, 404, 'not_found'],
    [{ op: 'deleteItem' }, 400, 'bad_input'],
    [{ op: 'deleteItem', id: 'nope' }, 404, 'not_found'],
    [{ op: 'setProfile' }, 400, 'bad_input'],
    [{ op: 'setProfile', profile: {} }, 400, 'bad_input'],
    [{ op: 'setProfile', profile: { bodyImageId: 'BAD' } }, 400, 'bad_input'],
    [{ op: 'saveOutfit' }, 400, 'bad_input'],
    [{ op: 'saveOutfit', outfit: { tryOnImageId: 'BAD' } }, 400, 'bad_input'],
    [{ op: 'saveOutfit', outfit: { placements: [] } }, 400, 'bad_input'],
    [
      { op: 'saveOutfit', outfit: { itemIds: ['item-1'], placements: { 'item-1': { x: 'a' } } } },
      400,
      'bad_input',
    ],
    [{ op: 'saveOutfit', outfit: { id: 'nope' } }, 404, 'not_found'],
    [{ op: 'deleteOutfit' }, 400, 'bad_input'],
    [{ op: 'deleteOutfit', id: 'nope' }, 404, 'not_found'],
  ];
  for (const [body, status, error] of cases) {
    assert.deepEqual(applyOp(docWithItems(), body), { status, error }, JSON.stringify(body));
  }
});

// ---------- passcode ----------

test('keyOk accepts only the configured key', () => {
  assert.equal(keyOk(KEY), true);
  assert.equal(keyOk('wrong'), false);
  assert.equal(keyOk(''), false);
  assert.equal(keyOk(null), false);
  delete process.env.EDIT_KEY;
  assert.equal(keyOk(KEY), false);
  assert.equal(keyOk(''), false);
});

test('every endpoint answers 401 without a valid key', async () => {
  const store = fakeStore();
  const image = `/api/wardrobe/image/${IMG_A}`;
  const routes = [
    ['GET', '/api/wardrobe'],
    ['POST', '/api/wardrobe', '{}'],
    ['DELETE', '/api/wardrobe'],
    ['GET', image],
    ['PUT', image, 'x'],
    ['GET', '/api/wardrobe/image/BAD'],
  ];
  for (const [method, path, body] of routes) {
    for (const key of [null, 'wrong']) {
      await expectError(await call(store, method, path, { body, key }), 401, 'bad_key');
    }
  }
  await expectError(await handler(new Request(`https://example.test${image}`)), 401, 'bad_key');
});

// ---------- HTTP ----------

test('the function serves both contract paths', () => {
  assert.deepEqual(config, { path: ['/api/wardrobe', '/api/wardrobe/image/*'] });
});

test('GET returns an empty wardrobe, then what was saved', async () => {
  const store = fakeStore();
  const empty = await call(store, 'GET', '/api/wardrobe');
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), emptyDoc());

  const added = await (await post(store, { op: 'addItem', item: { imageId: IMG_A } })).json();
  assert.equal(added.ok, true);
  assert.equal(added.rev, 1);
  const saved = await (await call(store, 'GET', '/api/wardrobe')).json();
  assert.deepEqual(saved.items, [added.item]);
  assert.equal(saved.rev, 1);
});

test('bad requests get 400 or 404', async () => {
  const store = fakeStore();
  await expectError(await call(store, 'POST', '/api/wardrobe', { body: '{oops' }), 400, 'bad_input');
  await expectError(await post(store, { op: 'explode' }), 400, 'bad_op');
  await expectError(await post(store, { op: 'deleteItem', id: 'nope' }), 404, 'not_found');
  await expectError(await call(store, 'DELETE', '/api/wardrobe'), 400, 'bad_op');
  await expectError(await call(store, 'DELETE', `/api/wardrobe/image/${IMG_A}`), 400, 'bad_op');
  assert.equal(store.blobs.size, 0);
});

test('images round-trip with their type and private caching', async () => {
  const store = fakeStore();
  const path = `/api/wardrobe/image/${IMG_A}`;
  const bytes = new Uint8Array([1, 2, 3, 255]);
  for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
    const put = await call(store, 'PUT', path, { body: bytes, headers: { 'content-type': type } });
    assert.equal(put.status, 200);
    assert.deepEqual(await put.json(), { ok: true, imageId: IMG_A });
    const got = await call(store, 'GET', path);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), type);
    assert.equal(got.headers.get('cache-control'), 'private, max-age=31536000');
    assert.deepEqual(new Uint8Array(await got.arrayBuffer()), bytes);
  }
  await expectError(await call(store, 'GET', `/api/wardrobe/image/${IMG_B}`), 404, 'not_found');
});

test('bad image uploads are refused', async () => {
  const store = fakeStore();
  const path = `/api/wardrobe/image/${IMG_A}`;
  const png = { 'content-type': 'image/png' };
  const put = (p, body, headers) => call(store, 'PUT', p, { body, headers });

  await expectError(await put(path, 'x', { 'content-type': 'image/svg+xml' }), 400, 'bad_input');
  await expectError(await put(path, new Uint8Array([1]), {}), 400, 'bad_input');
  await expectError(await put(path, new Uint8Array(0), png), 400, 'bad_input');
  await expectError(await put(path, new Uint8Array(MAX_IMAGE_BYTES + 1), png), 400, 'bad_input');
  await expectError(
    await put(path, 'x', { ...png, 'content-length': String(MAX_IMAGE_BYTES + 1) }),
    400,
    'bad_input',
  );
  await expectError(await put('/api/wardrobe/image/short', 'x', png), 400, 'bad_input');
  await expectError(await put('/api/wardrobe/image/UPPERCASE-ID', 'x', png), 400, 'bad_input');
  assert.equal(store.blobs.size, 0);

  assert.equal((await put(path, new Uint8Array(MAX_IMAGE_BYTES), png)).status, 200);
});

test('deleteItem removes the image blob', async () => {
  const store = fakeStore();
  await call(store, 'PUT', `/api/wardrobe/image/${IMG_A}`, {
    body: 'x',
    headers: { 'content-type': 'image/png' },
  });
  const { item } = await (await post(store, { op: 'addItem', item: { imageId: IMG_A } })).json();
  assert.equal(store.blobs.has(`img/${IMG_A}`), true);
  const res = await post(store, { op: 'deleteItem', id: item.id });
  assert.deepEqual(await res.json(), { ok: true, rev: 2 });
  assert.equal(store.blobs.has(`img/${IMG_A}`), false);
});

test('two phones saving at once both keep their changes', async () => {
  const store = fakeStore();
  const interleave = (imageId) => {
    store.beforeSetJSON = async () => {
      store.beforeSetJSON = null;
      await post(store, { op: 'addItem', item: { imageId } });
    };
  };
  interleave(IMG_B); // both create the document
  assert.equal((await post(store, { op: 'addItem', item: { imageId: IMG_A } })).status, 200);
  interleave('image-cccc'); // both change an existing document
  assert.equal((await post(store, { op: 'addItem', item: { imageId: 'image-dddd' } })).status, 200);

  const { items, rev } = await (await call(store, 'GET', '/api/wardrobe')).json();
  assert.deepEqual(items.map((i) => i.imageId), [IMG_B, IMG_A, 'image-cccc', 'image-dddd']);
  assert.equal(rev, 4);
});

test('a write that keeps losing gives up after three retries', async () => {
  const store = fakeStore();
  let tries = 0;
  store.setJSON = async () => {
    tries++;
    return { modified: false };
  };
  const res = await post(store, { op: 'addItem', item: { imageId: IMG_A } });
  assert.equal(res.status, 500);
  assert.equal(tries, 4);
});
