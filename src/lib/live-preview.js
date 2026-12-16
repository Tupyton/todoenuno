// Live preview of an image tool: the tool's own run() applied to the chosen picture each time an option
// changes, shown next to the original with its size and weight, so the options are not set blindly.
// Tools ask for it with `preview: true` (the first file) or `preview: 'all'` (tools that combine files).
import { formatBytes, h } from '../ui.js';

const WAIT = 350; // ms after the last change: dragging a slider does not run the tool at every step

/** Width and height of an image Blob, or null when it is not one the browser can read. */
function size(blob) {
  return createImageBitmap(blob)
    .then((bitmap) => {
      const answer = [bitmap.width, bitmap.height];
      bitmap.close();
      return answer;
    })
    .catch(() => null);
}

function figure(label) {
  const img = h('img', { alt: label });
  const caption = h('figcaption', {}, h('strong', {}, label), h('span', { class: 'muted' }));
  return { el: h('figure', {}, img, caption), img, info: caption.lastChild };
}

/** Returns { el, update(files, values) }. `run` is the tool's own run(). */
export function livePreview(run, mode) {
  const before = figure('Original');
  const after = figure('Resultado');
  const message = h('p', { class: 'muted live-message' });
  const el = h('div', { class: 'live-preview', hidden: true }, h('div', { class: 'live-pair' }, before.el, after.el), message);
  const urls = new Set();
  let token = 0;
  let timer = 0;
  let original = null;

  const show = (fig, blob) => {
    const url = URL.createObjectURL(blob);
    urls.add(url);
    const old = fig.img.src;
    fig.img.src = url;
    if (old.startsWith('blob:')) {
      URL.revokeObjectURL(old);
      urls.delete(old);
    }
  };

  async function draw(files, values) {
    const mine = ++token;
    if (!files.length) {
      el.hidden = true;
      original = null;
      return;
    }
    el.hidden = false;
    el.classList.add('working');
    if (original !== files[0]) {
      original = files[0];
      show(before, original);
      const dims = await size(original);
      if (mine !== token) return;
      before.info.textContent = [dims && `${dims[0]} × ${dims[1]} px`, formatBytes(original.size)].filter(Boolean).join(' · ');
    }
    try {
      const result = await run({ files: mode === 'all' ? files : [files[0]], file: files[0], v: { ...values }, progress: () => {} });
      if (mine !== token) return;
      // Tools that give several pictures (favicons, tiles…) are shown by the biggest one.
      const blob = [result]
        .flat()
        .map((r) => r?.blob)
        .filter((b) => b instanceof Blob && b.type.startsWith('image/') && b.type !== 'image/x-icon')
        .sort((a, b) => b.size - a.size)[0];
      if (!blob) throw new Error('Sin vista previa para esta opción.');
      show(after, blob);
      const dims = await size(blob);
      if (mine !== token) return;
      const change = mode !== 'all' && original.size ? Math.round(((blob.size - original.size) / original.size) * 100) : null;
      after.info.textContent = [
        dims && `${dims[0]} × ${dims[1]} px`,
        formatBytes(blob.size) + (change === null || change === 0 ? '' : ` (${change > 0 ? '+' : '−'}${Math.abs(change)} %)`),
      ]
        .filter(Boolean)
        .join(' · ');
      message.textContent = files.length > 1 && mode !== 'all' ? `Vista previa de la primera imagen; se aplicará a las ${files.length}.` : '';
      after.el.classList.remove('failed');
    } catch (error) {
      if (mine !== token) return;
      after.el.classList.add('failed');
      after.info.textContent = error.message || String(error);
    } finally {
      if (mine === token) el.classList.remove('working');
    }
  }

  return {
    el,
    update(files, values) {
      clearTimeout(timer);
      timer = setTimeout(() => draw(files, values), WAIT);
    },
    destroy() {
      token++;
      clearTimeout(timer);
      for (const url of urls) URL.revokeObjectURL(url);
    },
  };
}
