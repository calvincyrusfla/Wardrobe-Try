import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, { parseTagReply, buildPrompt, config } from '../netlify/functions/wardrobe-tag.mjs';

const GOOD = { category: 'jacket', name: 'Navy wool overcoat', colors: ['navy'], pattern: 'solid', warmth: 5, formality: 4, seasons: ['fall', 'winter'] };
const IMG = 'data:image/png;base64,iVBORw0KGgo=';
const realFetch = globalThis.fetch;
const env = { ...process.env };

beforeEach(() => {
  process.env.EDIT_KEY = 'secret-pass';
  process.env.ANTHROPIC_API_KEY = 'sk-ant-TESTKEY';
  delete process.env.WARDROBE_TAG_MODEL;
  globalThis.fetch = async () => { throw new Error('network call not stubbed'); };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...env };
});

const req = (body, key = 'secret-pass', raw) => new Request('http://x/api/wardrobe-tag', {
  method: 'POST',
  headers: { 'x-edit-key': key, 'content-type': 'application/json' },
  body: raw ?? JSON.stringify(body),
});

test('config path and prompt', () => {
  assert.equal(config.path, '/api/wardrobe-tag');
  assert.match(buildPrompt(), /category/);
});

test('parser: good reply', () => {
  assert.deepEqual(parseTagReply(JSON.stringify(GOOD)), GOOD);
});

test('parser: fenced reply', () => {
  assert.deepEqual(parseTagReply('Here:\n```json\n' + JSON.stringify(GOOD) + '\n```'), GOOD);
});

test('parser: partial and out-of-range values', () => {
  const r = parseTagReply('{"category":"Sweater","warmth":9,"formality":-2,"colors":["Red","blue","green","pink"],"seasons":["autumn","monsoon"]}');
  assert.equal(r.category, 'sweater');
  assert.equal(r.warmth, 5);
  assert.equal(r.formality, 1);
  assert.deepEqual(r.colors, ['red', 'blue', 'green']);
  assert.deepEqual(r.seasons, ['fall']);
  assert.equal(r.pattern, 'solid');
  assert.ok(r.name.length > 0);
});

test('parser: garbage replies fall back to defaults', () => {
  for (const g of ['', 'no json here', '{"category": "jacket", "name": ', null, undefined, '[1,2]', '{bad}']) {
    const r = parseTagReply(g);
    assert.equal(r.category, 'other');
    assert.ok(r.name && r.colors.length >= 1 && r.seasons.length >= 1);
    assert.ok(r.warmth >= 1 && r.warmth <= 5 && r.formality >= 1 && r.formality <= 5);
    assert.deepEqual(Object.keys(r).sort(), ['category', 'colors', 'formality', 'name', 'pattern', 'seasons', 'warmth']);
  }
});

test('handler: rejects bad key', async () => {
  const res = await handler(req({ image: IMG }, 'wrong'));
  assert.equal(res.status, 401);
});

test('handler: rejects non-image and oversize', async () => {
  assert.equal((await handler(req({ image: 'data:text/plain;base64,aGk=' }))).status, 400);
  assert.equal((await handler(req({ image: 'nope' }))).status, 400);
  assert.equal((await handler(req(null, 'secret-pass', 'not json'))).status, 400);
  const big = 'data:image/png;base64,' + 'A'.repeat(Math.ceil((5 * 1024 * 1024 + 10) / 3) * 4);
  assert.equal((await handler(req({ image: big }))).status, 400);
});

test('handler: 503 when API key unset', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const res = await handler(req({ image: IMG }));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'tagging_unavailable' });
});

test('handler: success with stubbed fetch', async () => {
  let call;
  globalThis.fetch = async (url, init) => {
    call = { url, init };
    return new Response(JSON.stringify({ content: [{ type: 'text', text: '```json\n' + JSON.stringify(GOOD) + '\n```' }] }), { status: 200 });
  };
  const res = await handler(req({ image: IMG }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), GOOD);
  assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(call.init.headers['x-api-key'], 'sk-ant-TESTKEY');
  assert.equal(call.init.headers['anthropic-version'], '2023-06-01');
  const sent = JSON.parse(call.init.body);
  assert.equal(sent.model, 'claude-haiku-5-5');
  assert.equal(sent.max_tokens, 400);
  assert.equal(sent.messages[0].content[0].source.media_type, 'image/png');
});

test('handler: upstream error gives 502 without leaking', async () => {
  globalThis.fetch = async () => new Response('upstream says sk-ant-TESTKEY is bad', { status: 401 });
  const res = await handler(req({ image: IMG }));
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { error: 'tagging_failed' });
  assert.ok(!text.includes('sk-ant'));
});

test('handler: fetch throwing gives 502', async () => {
  globalThis.fetch = async () => { throw new Error('boom sk-ant-TESTKEY'); };
  const res = await handler(req({ image: IMG }));
  assert.equal(res.status, 502);
  assert.ok(!(await res.text()).includes('sk-ant'));
});

test('handler: garbage model text still returns valid shape', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'sorry, cannot' }] }), { status: 200 });
  const res = await handler(req({ image: IMG }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).category, 'other');
});
