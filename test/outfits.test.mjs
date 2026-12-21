import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as mod from '../public/outfits.js';

const { defaultPlacement, clampPlacement, bringToFront } = mod;
const CATEGORIES = ['jacket', 'sweater', 'top', 'pants', 'shoes', 'other'];

test('exports exactly the contract', () => {
  assert.deepEqual(Object.keys(mod).sort(), ['bringToFront', 'clampPlacement', 'defaultPlacement', 'mountOutfits']);
});

test('defaultPlacement is already within limits for every category', () => {
  for (const c of CATEGORIES) {
    const p = defaultPlacement(c);
    assert.deepEqual(Object.keys(p).sort(), ['scale', 'x', 'y', 'z'], c);
    assert.deepEqual(clampPlacement(p), p, c);
  }
});

test('defaultPlacement layers and positions garments on the body', () => {
  const [jacket, sweater, top, pants, shoes] = CATEGORIES.map(defaultPlacement);
  assert.ok(top.z < sweater.z && sweater.z < jacket.z);
  assert.ok(shoes.z < pants.z);
  for (const torso of [jacket, sweater, top]) assert.ok(torso.y < pants.y);
  assert.ok(pants.y < shoes.y);
});

test('defaultPlacement treats unknown categories as other and returns fresh objects', () => {
  for (const c of ['hat', undefined, null, 'constructor']) assert.deepEqual(defaultPlacement(c), defaultPlacement('other'));
  defaultPlacement('top').x = 99;
  assert.notEqual(defaultPlacement('top').x, 99);
});

test('clampPlacement limits every field', () => {
  assert.deepEqual(clampPlacement({ x: -1, y: 2, scale: 0, z: -5 }), { x: 0, y: 1, scale: 0.05, z: 0 });
  assert.deepEqual(clampPlacement({ x: 2, y: -1, scale: 9, z: 5000 }), { x: 1, y: 0, scale: 1.5, z: 999 });
  assert.equal(clampPlacement({ x: 0, y: 0, scale: 1, z: 4.6 }).z, 5);
});

test('clampPlacement keeps valid values and does not mutate its input', () => {
  const p = Object.freeze({ x: 0.123456, y: 0.9, scale: 0.4, z: 7 });
  const out = clampPlacement(p);
  assert.deepEqual(out, p);
  assert.notEqual(out, p);
});

test('clampPlacement falls back to defaults for non-finite or missing values', () => {
  const d = defaultPlacement('other');
  for (const bad of [NaN, Infinity, -Infinity, undefined, null, '0.2']) {
    assert.deepEqual(clampPlacement({ x: bad, y: bad, scale: bad, z: bad }), d);
  }
  assert.deepEqual(clampPlacement({ x: NaN, y: 0.2, scale: 0.3, z: 4 }), { x: d.x, y: 0.2, scale: 0.3, z: 4 });
  assert.deepEqual(clampPlacement(undefined), d);
  assert.deepEqual(clampPlacement(null), d);
});

const at = (z) => ({ x: 0.5, y: 0.5, scale: 0.4, z });

test('bringToFront raises the item without mutating its input', () => {
  const input = { a: at(10), b: at(30), c: at(20) };
  const before = structuredClone(input);
  const out = bringToFront(input, 'a');
  assert.deepEqual(input, before);
  assert.notEqual(out, input);
  assert.notEqual(out.a, input.a);
  assert.deepEqual(out, { a: at(31), b: at(30), c: at(20) });
});

test('bringToFront breaks ties and leaves the front item alone', () => {
  assert.ok(bringToFront({ a: at(5), b: at(5) }, 'a').a.z > 5);
  assert.deepEqual(bringToFront({ a: at(5), b: at(9) }, 'b'), { a: at(5), b: at(9) });
});

test('bringToFront renumbers at the z limit and keeps the other items in order', () => {
  const out = bringToFront({ a: at(3), b: at(999), c: at(500) }, 'a');
  assert.ok(out.c.z < out.b.z && out.b.z < out.a.z);
  for (const p of Object.values(out)) assert.ok(Number.isInteger(p.z) && p.z >= 0 && p.z <= 999);
});

test('bringToFront ignores an unknown item', () => {
  assert.deepEqual(bringToFront({ a: at(1) }, 'zzz'), { a: at(1) });
  assert.deepEqual(bringToFront({}, 'a'), {});
});

// styles.css has `.cell img{height:100%}` (one class, one element), and the
// list previews are inside .cell. The garment rule must outrank it.
test('garment images outrank the shared .cell img rule', async () => {
  const source = await readFile(new URL('../public/outfits.js', import.meta.url), 'utf8');
  assert.match(source, /\n\.of-stage img\.of-g\{[^}]*height:auto/);
});
