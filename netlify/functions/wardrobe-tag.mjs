import { timingSafeEqual, createHash } from 'node:crypto';

function keyOk(given) { const want = process.env.EDIT_KEY || ''; if (!want || !given) return false; const h = (x) => createHash('sha256').update(String(x)).digest(); return timingSafeEqual(h(given), h(want)); }

export const config = { path: '/api/wardrobe-tag' };

const MAX_BYTES = 5 * 1024 * 1024;
const CATEGORIES = ['jacket', 'sweater', 'top', 'pants', 'shoes', 'other'];
const PATTERNS = ['solid', 'striped', 'checked', 'floral', 'graphic', 'other'];
const SEASONS = ['spring', 'summer', 'fall', 'winter'];
const DATA_URL = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export function buildPrompt() {
  return [
    'Look at this clothing item photo and describe it as a single JSON object, with no other text.',
    'Fields:',
    '- category: one of "jacket", "sweater", "top", "pants", "shoes", "other"',
    '- name: a short name, e.g. "Navy wool overcoat"',
    '- colors: array of 1 to 3 plain colour words, e.g. ["navy", "white"]',
    '- pattern: one of "solid", "striped", "checked", "floral", "graphic", "other"',
    '- warmth: integer 1 (very light) to 5 (very warm)',
    '- formality: integer 1 (very casual) to 5 (very formal)',
    '- seasons: array of any of "spring", "summer", "fall", "winter" it suits',
    'Reply with the JSON object only.',
  ].join('\n');
}

function firstJsonObject(text) {
  const s = String(text ?? '');
  for (let start = s.indexOf('{'); start !== -1; start = s.indexOf('{', start + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try {
            const v = JSON.parse(s.slice(start, i + 1));
            if (v && typeof v === 'object' && !Array.isArray(v)) return v;
          } catch { /* try next start */ }
          break;
        }
      }
    }
  }
  return null;
}

function clampInt(v, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(5, Math.max(1, n));
}

function cleanText(v, max) {
  return String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function parseTagReply(text) {
  const raw = firstJsonObject(text) || {};
  const lc = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

  const category = CATEGORIES.includes(lc(raw.category)) ? lc(raw.category) : 'other';
  const pattern = PATTERNS.includes(lc(raw.pattern)) ? lc(raw.pattern) : 'solid';

  let name = typeof raw.name === 'string' ? cleanText(raw.name, 60) : '';
  if (!name) name = category === 'other' ? 'Clothing item' : category[0].toUpperCase() + category.slice(1);

  let colors = (Array.isArray(raw.colors) ? raw.colors : typeof raw.colors === 'string' ? [raw.colors] : [])
    .filter((c) => typeof c === 'string')
    .map((c) => cleanText(c, 24).toLowerCase())
    .filter(Boolean);
  colors = [...new Set(colors)].slice(0, 3);
  if (!colors.length) colors = ['neutral'];

  let seasons = (Array.isArray(raw.seasons) ? raw.seasons : [])
    .map(lc)
    .map((s) => (s === 'autumn' ? 'fall' : s))
    .filter((s) => SEASONS.includes(s));
  seasons = SEASONS.filter((s) => seasons.includes(s));
  if (!seasons.length) seasons = ['spring', 'fall'];

  return {
    category,
    name,
    colors,
    pattern,
    warmth: clampInt(raw.warmth, 3),
    formality: clampInt(raw.formality, 3),
    seasons,
  };
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'bad_op' }, 405);
  if (!keyOk(req.headers.get('x-edit-key'))) return json({ error: 'bad_key' }, 401);

  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BYTES * 1.4 + 1024) return json({ error: 'bad_input' }, 400);

  let body;
  try {
    const text = await req.text();
    if (text.length > MAX_BYTES * 1.4 + 1024) return json({ error: 'bad_input' }, 400);
    body = JSON.parse(text);
  } catch {
    return json({ error: 'bad_input' }, 400);
  }

  const m = body && typeof body.image === 'string' ? DATA_URL.exec(body.image) : null;
  if (!m) return json({ error: 'bad_input' }, 400);
  const mediaType = m[1] === 'image/jpg' ? 'image/jpeg' : m[1];
  const b64 = m[2];
  const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
  if (bytes > MAX_BYTES || bytes <= 0) return json({ error: 'bad_input' }, 400);

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return json({ error: 'tagging_unavailable' }, 503);

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.WARDROBE_TAG_MODEL || 'claude-haiku-5-5',
        max_tokens: 400,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: b64 } },
            { type: 'text', text: buildPrompt() },
          ],
        }],
      }),
    });
    if (!res.ok) return json({ error: 'tagging_failed' }, 502);
    const data = await res.json();
    const text = Array.isArray(data?.content)
      ? data.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
      : '';
    return json(parseTagReply(text));
  } catch {
    return json({ error: 'tagging_failed' }, 502);
  }
};
