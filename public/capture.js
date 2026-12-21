// Photo capture + background removal. Self-contained ES module.
// capturePhoto({kind}) -> {blob, dataUrl, width, height} | null (cancelled)
// newImageId() -> random id matching /^[a-z0-9-]{8,64}$/

const BG_URL = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1/+esm';
const MAX_EDGE = 1600;
const TAG_EDGE = 768;
const MAX_BYTES = 4000000;

const CSS = `
.cap-root{position:fixed;inset:0;z-index:99999;background:#111;color:#fff;display:flex;flex-direction:column;font:16px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.cap-root *{box-sizing:border-box}
.cap-head{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;gap:8px}
.cap-title{font-weight:600;font-size:18px}
.cap-body{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:16px;min-height:0;overflow:auto}
.cap-btn{min-height:48px;min-width:48px;padding:12px 20px;border:0;border-radius:12px;background:#333;color:#fff;font:inherit;font-weight:600;cursor:pointer;touch-action:manipulation}
.cap-btn.cap-primary{background:#2f7df6}
.cap-btn:disabled{opacity:.5}
.cap-wide{width:100%;max-width:340px}
.cap-row{display:flex;gap:12px;flex-wrap:wrap;justify-content:center;width:100%}
.cap-preview{flex:1;min-height:0;max-width:100%;display:flex;align-items:center;justify-content:center;width:100%}
.cap-preview img{max-width:100%;max-height:100%;object-fit:contain;border-radius:8px;background:
 repeating-conic-gradient(#2a2a2a 0 25%,#3a3a3a 0 50%) 0 0/20px 20px}
.cap-msg{text-align:center;color:#ddd;max-width:340px}
.cap-bar{width:100%;max-width:340px;height:8px;background:#333;border-radius:4px;overflow:hidden}
.cap-bar>div{height:100%;width:0;background:#2f7df6;transition:width .2s}
.cap-spin{width:36px;height:36px;border:4px solid #444;border-top-color:#2f7df6;border-radius:50%;animation:cap-rot 1s linear infinite}
@keyframes cap-rot{to{transform:rotate(360deg)}}
.cap-file{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
`;

export function newImageId() {
  const a = new Uint8Array(16);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function toBlob(canvas, type, q) {
  return new Promise((res, rej) => {
    canvas.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), type, q);
  });
}

async function decode(fileOrBlob) {
  try {
    return await createImageBitmap(fileOrBlob, { imageOrientation: 'from-image' });
  } catch (e) {
    // Fallback: <img> decoding (browsers apply EXIF orientation by default).
    const url = URL.createObjectURL(fileOrBlob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

function srcSize(s) {
  return { w: s.width || s.naturalWidth, h: s.height || s.naturalHeight };
}

function scaledCanvas(src, maxEdge, fill) {
  const { w, h } = srcSize(src);
  const k = Math.min(1, maxEdge / Math.max(w, h));
  const c = makeCanvas(w * k, h * k);
  const ctx = c.getContext('2d');
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function trimTransparent(canvas) {
  const { width: w, height: h } = canvas;
  const ctx = canvas.getContext('2d');
  let data;
  try {
    data = ctx.getImageData(0, 0, w, h).data;
  } catch (e) {
    return canvas;
  }
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return canvas; // fully transparent: nothing to trim to
  const tw = maxX - minX + 1;
  const th = maxY - minY + 1;
  if (tw === w && th === h) return canvas;
  const out = makeCanvas(tw, th);
  out.getContext('2d').drawImage(canvas, minX, minY, tw, th, 0, 0, tw, th);
  return out;
}

export function capturePhoto({ kind } = {}) {
  const isItem = kind === 'item';
  return new Promise((resolve) => {
    let done = false;
    let session = 0; // bumped to invalidate in-flight work
    let previewUrl = null;
    const style = el('style');
    style.textContent = CSS;
    const root = el('div', 'cap-root');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    const head = el('div', 'cap-head');
    const title = el('div', 'cap-title', isItem ? 'Photo of item' : 'Photo of you');
    const cancelBtn = el('button', 'cap-btn', 'Cancel');
    cancelBtn.type = 'button';
    head.append(title, cancelBtn);
    const body = el('div', 'cap-body');
    const camInput = el('input', 'cap-file');
    camInput.type = 'file';
    camInput.accept = 'image/*';
    camInput.setAttribute('capture', 'environment');
    const libInput = el('input', 'cap-file');
    libInput.type = 'file';
    libInput.accept = 'image/*';
    root.append(head, body, camInput, libInput);
    document.head.appendChild(style);
    document.body.appendChild(root);

    function revokePreview() {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        previewUrl = null;
      }
    }
    function finish(result) {
      if (done) return;
      done = true;
      session++;
      document.removeEventListener('keydown', onKey, true);
      revokePreview();
      root.remove();
      style.remove();
      resolve(result);
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    }
    document.addEventListener('keydown', onKey, true);
    cancelBtn.addEventListener('click', () => finish(null));

    function btn(label, cls, fn) {
      const b = el('button', 'cap-btn ' + (cls || ''), label);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    }

    function showPicker(message) {
      session++;
      revokePreview();
      body.replaceChildren();
      if (message) body.append(el('div', 'cap-msg', message));
      else body.append(el('div', 'cap-msg', isItem
        ? 'Lay the item flat or hang it up, with good light.'
        : 'Stand back so your whole body is in frame.'));
      const take = btn('Take photo', 'cap-primary cap-wide', () => camInput.click());
      const lib = btn('Choose from library', 'cap-wide', () => libInput.click());
      body.append(take, lib);
    }

    function showWorking(text) {
      body.replaceChildren();
      const msg = el('div', 'cap-msg', text);
      const bar = el('div', 'cap-bar');
      const fill = el('div');
      bar.append(fill);
      body.append(el('div', 'cap-spin'), msg, bar);
      return {
        set(t, frac) {
          if (t) msg.textContent = t;
          if (typeof frac === 'number' && isFinite(frac)) {
            fill.style.width = Math.max(0, Math.min(1, frac)) * 100 + '%';
          }
        },
      };
    }

    async function pack(canvas, type) {
      const enc = (c) => (type === 'image/png'
        ? toBlob(c, 'image/png')
        : toBlob(c, 'image/jpeg', 0.88));
      const small = scaledCanvas(canvas, TAG_EDGE, '#ffffff');
      const dataUrl = small.toDataURL('image/jpeg', 0.85);
      let out = canvas;
      let blob = await enc(out);
      let factor = 1;
      while (blob.size > MAX_BYTES && Math.max(out.width, out.height) >= 600) {
        factor *= 0.85;
        out = makeCanvas(canvas.width * factor, canvas.height * factor);
        out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height);
        blob = await enc(out);
      }
      return { blob, dataUrl, width: out.width, height: out.height };
    }

    function showPreview(result, opts) {
      revokePreview();
      previewUrl = URL.createObjectURL(result.blob);
      body.replaceChildren();
      const wrap = el('div', 'cap-preview');
      const img = el('img');
      img.alt = 'Preview';
      img.src = previewUrl;
      wrap.append(img);
      body.append(wrap);
      if (opts && opts.note) body.append(el('div', 'cap-msg', opts.note));
      const row = el('div', 'cap-row');
      row.append(btn('Use photo', 'cap-primary', () => finish(result)));
      if (opts && opts.original) row.append(btn('Use original', '', () => finish(opts.original)));
      row.append(btn('Retake', '', () => showPicker()));
      body.append(row);
    }

    async function handleFile(file) {
      if (!file || done) return;
      const my = ++session;
      const alive = () => !done && session === my;
      const ui = showWorking('Preparing photo…');
      let original;
      let base;
      try {
        const bmp = await decode(file);
        if (!alive()) return;
        base = scaledCanvas(bmp, MAX_EDGE, '#ffffff');
        if (bmp.close) bmp.close();
        original = await pack(base, 'image/jpeg');
      } catch (e) {
        if (alive()) showPicker("Couldn't read that photo. Try another one.");
        return;
      }
      if (!alive()) return;

      const useOriginalUI = (note) => {
        body.replaceChildren();
        const wrap = el('div', 'cap-preview');
        const img = el('img');
        img.alt = 'Original photo';
        revokePreview();
        previewUrl = URL.createObjectURL(original.blob);
        img.src = previewUrl;
        wrap.append(img);
        body.append(wrap, el('div', 'cap-msg', note));
        const row = el('div', 'cap-row');
        row.append(
          btn('Use original', 'cap-primary', () => finish(original)),
          btn('Retake', '', () => showPicker())
        );
        body.append(row);
      };

      ui.set('Removing background… the first time downloads a model, so it can take a minute.', 0);
      try {
        const mod = await import(BG_URL);
        if (!alive()) return;
        const removeBackground = mod.removeBackground || (mod.default && mod.default.removeBackground) || mod.default;
        if (typeof removeBackground !== 'function') throw new Error('unavailable');
        const input = await toBlob(base, 'image/png');
        const cut = await removeBackground(input, {
          output: { format: 'image/png' },
          progress: (key, cur, total) => {
            if (!alive()) return;
            const dl = String(key || '').indexOf('fetch') === 0;
            ui.set(dl ? 'Downloading model (first time only)…' : 'Removing background…', total ? cur / total : undefined);
          },
        });
        if (!alive()) return;
        const bmp = await decode(cut);
        if (!alive()) return;
        let c = scaledCanvas(bmp, MAX_EDGE);
        if (bmp.close) bmp.close();
        if (isItem) c = trimTransparent(c);
        const result = await pack(c, 'image/png');
        if (!alive()) return;
        showPreview(result, { original });
      } catch (e) {
        if (!alive()) return;
        useOriginalUI("Couldn't remove the background. You can still use the original photo.");
      }
    }

    function onPick(ev) {
      const f = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      handleFile(f);
    }
    camInput.addEventListener('change', onPick);
    libInput.addEventListener('change', onPick);

    showPicker();
  });
}
