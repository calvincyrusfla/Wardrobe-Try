// Wraps the wardrobe HTTP contract. The passcode lives only in localStorage
// ('wardrobe.key') and is sent as the x-edit-key header; it is never logged or shown.
const KEY_NAME = 'wardrobe.key';
const imageCache = new Map(); // imageId -> Promise<objectURL>
let pendingAsk = null;

export class ApiError extends Error {
  constructor(status, code) {
    super(code || 'http_' + status);
    this.status = status;
    this.code = code || 'http_' + status;
  }
}

function getKey() {
  try { return localStorage.getItem(KEY_NAME) || ''; } catch { return ''; }
}
function setKey(v) {
  try { localStorage.setItem(KEY_NAME, v); } catch { /* ignore */ }
}

function askPasscode(wrong) {
  if (pendingAsk) return pendingAsk;
  pendingAsk = new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-back';
    const box = document.createElement('form');
    box.className = 'modal';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const h = document.createElement('h2');
    h.textContent = 'Passcode';
    const p = document.createElement('p');
    p.textContent = wrong ? 'That passcode was not accepted. Try again.' : 'Enter your wardrobe passcode to continue.';
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'current-password';
    input.setAttribute('aria-label', 'Passcode');
    const row = document.createElement('div');
    row.className = 'row';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn ghost';
    cancel.textContent = 'Cancel';
    const ok = document.createElement('button');
    ok.type = 'submit';
    ok.className = 'btn primary';
    ok.textContent = 'Unlock';
    row.append(cancel, ok);
    box.append(h, p, input, row);
    wrap.append(box);
    document.body.append(wrap);
    input.focus();
    const done = (v) => { wrap.remove(); pendingAsk = null; resolve(v); };
    cancel.onclick = () => done(null);
    box.onsubmit = (e) => { e.preventDefault(); done(input.value.trim() || null); };
  });
  return pendingAsk;
}

async function request(path, init = {}, retried = false) {
  const headers = new Headers(init.headers || {});
  const key = getKey();
  if (key) headers.set('x-edit-key', key);
  let res;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (res.status === 401 && !retried) {
    const given = await askPasscode(!!key);
    if (!given) throw new ApiError(401, 'bad_key');
    setKey(given);
    return request(path, init, true);
  }
  if (!res.ok) {
    let code = '';
    try { code = (await res.clone().json()).error || ''; } catch { /* not json */ }
    throw new ApiError(res.status, code);
  }
  return res;
}

export async function getAll() {
  return (await request('/api/wardrobe', { cache: 'no-store' })).json();
}

export async function op(body) {
  const res = await request('/api/wardrobe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

export async function putImage(id, blob) {
  const type = blob.type || 'image/jpeg';
  const res = await request('/api/wardrobe/image/' + encodeURIComponent(id), {
    method: 'PUT',
    headers: { 'content-type': type },
    body: blob,
  });
  const out = await res.json();
  imageCache.delete(id);
  imageCache.set(id, Promise.resolve(URL.createObjectURL(blob)));
  return out;
}

// Resolves to an object URL (the image endpoint needs the header, so <img src> can't be used).
export function imageUrl(id) {
  if (!id) return Promise.reject(new ApiError(404, 'not_found'));
  if (!imageCache.has(id)) {
    const p = request('/api/wardrobe/image/' + encodeURIComponent(id))
      .then((r) => r.blob())
      .then((b) => URL.createObjectURL(b));
    p.catch(() => { if (imageCache.get(id) === p) imageCache.delete(id); });
    imageCache.set(id, p);
  }
  return imageCache.get(id);
}

export function forgetImage(id) {
  imageCache.delete(id);
}

export async function tag(dataUrl) {
  const res = await request('/api/wardrobe-tag', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ image: dataUrl }),
  });
  return res.json();
}
