import { ANDROID } from './env.js';
import { canShare, saveFile, shareFile } from './lib/platform.js';
import { draft, newId, reloadForUpdate } from './lib/session.js';
import { livePreview } from './lib/live-preview.js';
import { timeline } from './lib/timeline.js';
import { h, formatBytes, clamp, base, ext } from './ui.js';

const PDF_PAGES = 30; // pages in a PDF preview's row of thumbnails
const PDF_THUMB = 96; // CSS px, width of each thumbnail
// One preview is drawn at a time, so splitting a long PDF does not open dozens of documents at once.
let pdfQueue = Promise.resolve();
const queue = (work) => (pdfQueue = pdfQueue.then(work).catch(() => {}));

const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');

/**
 * Full-screen viewer for the pages of a PDF, opened from a preview's thumbnails: one page fitted to the
 * screen, previous/next (buttons, arrow keys or a swipe), and a tap to zoom in and scroll.
 */
let viewer = null;
function pdfViewer() {
  if (viewer) return viewer;
  let blob = null;
  let total = 0;
  let current = 1;
  let startX = null;
  const stage = h('div', { class: 'viewer-stage' });
  const counter = h('span', { class: 'viewer-count' });
  const button = (label, title, onclick) => h('button', { type: 'button', class: 'icon viewer-btn', title, 'aria-label': title, onclick }, label);
  const prev = button('‹', 'Página anterior', () => go(current - 1));
  const next = button('›', 'Página siguiente', () => go(current + 1));
  const dialog = h(
    'dialog',
    { class: 'viewer', 'aria-label': 'Vista previa del PDF' },
    h('div', { class: 'viewer-bar' }, counter, button('✕', 'Cerrar', () => dialog.close())),
    stage,
    h('div', { class: 'viewer-nav' }, prev, next),
  );
  // A tap on the dark area around the page closes it, as in a photo viewer.
  dialog.addEventListener('click', (e) => e.target === stage && dialog.close());
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') go(current - 1);
    if (e.key === 'ArrowRight') go(current + 1);
  });
  stage.addEventListener('pointerdown', (e) => (startX = e.pointerType === 'touch' && !stage.classList.contains('zoom') ? e.clientX : null));
  stage.addEventListener('pointerup', (e) => {
    if (startX === null) return;
    const dx = e.clientX - startX;
    startX = null;
    if (Math.abs(dx) > 60) go(current + (dx < 0 ? 1 : -1));
  });
  dialog.addEventListener('close', () => {
    stage.replaceChildren();
    blob = null;
  });

  function go(n) {
    if (!blob || n < 1 || n > total) return;
    current = n;
    counter.textContent = `Página ${n} de ${total}`;
    prev.disabled = n === 1;
    next.disabled = n === total;
    stage.classList.remove('zoom');
    stage.replaceChildren(h('p', { class: 'muted' }, 'Cargando…'));
    const dpr = window.devicePixelRatio || 1;
    // Sharp enough to zoom in twice on the screen it is shown on.
    const width = Math.min(3000, Math.round(Math.max(stage.clientWidth, 320) * dpr * 2));
    const shown = blob;
    queue(async () => {
      const { pdfPictures } = await import('./lib/pdf.js');
      const { canvases } = await pdfPictures(shown, () => [{ n, width }]);
      if (blob !== shown || current !== n) return;
      const [canvas] = canvases;
      canvas.title = 'Toca para acercar';
      canvas.addEventListener('click', () => stage.classList.toggle('zoom'));
      stage.replaceChildren(canvas);
    });
  }

  document.body.append(dialog);
  viewer = {
    open(file, pages, n) {
      blob = file;
      total = pages;
      dialog.showModal();
      go(n);
    },
  };
  return viewer;
}

/** Page numbers written as "1-3, 7, 5" (that order), as a list: [1, 2, 3, 7, 5]. */
function pageList(text) {
  const list = [];
  for (const part of String(text).split(/[,;]/)) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) continue;
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    for (let n = a; a <= b ? n <= b : n >= b; n += a <= b ? 1 : -1) if (!list.includes(n)) list.push(n);
  }
  return list;
}

/** The list back as text, joining runs of consecutive pages: [1, 2, 3, 7, 5] → "1-3, 7, 5". */
function pageText(list) {
  const parts = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    parts.push(j > i ? `${list[i]}-${list[j]}` : String(list[i]));
    i = j;
  }
  return parts.join(', ');
}

/**
 * A PDF as it will come out: a row of its pages, small so it takes little room on a phone. A tap opens
 * a page full screen to read it. Drawn when it scrolls into view. With `pick` (a tool's pages field),
 * a tap marks or unmarks the page in that field instead, in the order tapped; the magnifier opens it.
 */
function pdfPreview(blob, pick) {
  const dpr = window.devicePixelRatio || 1;
  const info = h('p', { class: 'muted' }, 'Cargando vista previa…');
  const strip = h('div', { class: 'pdf-strip' });
  const el = h('div', { class: 'pdf-preview' }, info, strip);

  const load = () =>
    queue(async () => {
      if (!el.isConnected) return;
      try {
        const { pdfPictures } = await import('./lib/pdf.js');
        const { total, canvases } = await pdfPictures(blob, (count) =>
          Array.from({ length: Math.min(count, PDF_PAGES) }, (_, i) => ({ n: i + 1, width: PDF_THUMB * dpr })),
        );
        const count = `${total} ${total === 1 ? 'página' : 'páginas'}`;
        const more = total > PDF_PAGES ? ` (se muestran las primeras ${PDF_PAGES})` : '';
        info.textContent = pick ? `${count} · toca las páginas para elegirlas${more}` : `${count} · toca una para verla en grande${more}`;
        const buttons = canvases.map((canvas, i) => {
          const n = i + 1;
          const open = () => pdfViewer().open(blob, total, n);
          const badge = h('b', { class: 'pdf-pick' });
          const button = h(
            'button',
            {
              type: 'button',
              class: 'pdf-page',
              title: pick ? `Elegir la página ${n}` : `Ver la página ${n}`,
              onclick: pick
                ? () => {
                    const list = pageList(pick.value);
                    const at = list.indexOf(n);
                    if (at >= 0) list.splice(at, 1);
                    else list.push(n);
                    pick.value = pageText(list);
                    pick.dispatchEvent(new Event('input', { bubbles: true }));
                  }
                : open,
            },
            canvas,
            h('span', {}, String(n)),
            badge,
          );
          const zoom = pick && h('button', { type: 'button', class: 'pdf-zoom', title: `Ver la página ${n} en grande`, 'aria-label': `Ver la página ${n} en grande`, onclick: open }, '⤢');
          return { n, badge, el: pick ? h('div', { class: 'pdf-cell' }, button, zoom) : button, button };
        });
        // The field and the pages show the same choice: typing marks pages, tapping writes the field.
        const mark = () => {
          const list = pageList(pick.value);
          for (const { n, badge, button } of buttons) {
            const at = list.indexOf(n);
            button.classList.toggle('picked', at >= 0);
            badge.textContent = at >= 0 ? String(at + 1) : '';
          }
        };
        strip.replaceChildren(...buttons.map((b) => b.el));
        if (pick) {
          mark();
          pick.addEventListener('input', () => el.isConnected && mark());
        }
      } catch {
        info.textContent = 'No se pudo mostrar la vista previa.';
      }
    });
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      load();
    },
    { rootMargin: '300px' },
  );
  observer.observe(el);
  return el;
}

function mediaEl(type, url) {
  if (type.startsWith('image/')) return h('img', { src: url, alt: 'Vista previa' });
  if (type.startsWith('video/')) return h('video', { src: url, controls: true, preload: 'metadata' });
  if (type.startsWith('audio/')) return h('audio', { src: url, controls: true, preload: 'metadata' });
  return null;
}

/** "1920 × 1080 · 2:05 · 24.1 MB" under a video or audio preview, once the browser has read it. */
function mediaFacts(media, file) {
  const line = h('p', { class: 'muted media-facts' }, formatBytes(file.size));
  media.addEventListener('loadedmetadata', () => {
    const d = media.duration;
    const time = Number.isFinite(d) ? `${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, '0')}` : null;
    const size = media.videoWidth ? `${media.videoWidth} × ${media.videoHeight}` : null;
    line.textContent = [size, time, formatBytes(file.size)].filter(Boolean).join(' · ');
  });
  return line;
}

/** File picker with drag and drop. `spec`: { accept, multiple, preview }. */
export function fileZone(spec, onChange) {
  let files = [];
  let previewUrl = null;
  const input = h('input', {
    type: 'file',
    accept: spec.accept,
    multiple: !!spec.multiple,
    hidden: true,
    onchange() {
      add(input.files);
      input.value = '';
    },
  });
  const list = h('ul', { class: 'files' });
  const preview = h('div', { class: 'preview' });
  const zone = h(
    'button',
    {
      type: 'button',
      class: 'drop',
      onclick: () => input.click(),
      ondragover(e) {
        e.preventDefault();
        zone.classList.add('over');
      },
      ondragleave: () => zone.classList.remove('over'),
      ondrop(e) {
        e.preventDefault();
        zone.classList.remove('over');
        add(e.dataTransfer.files);
      },
    },
    spec.multiple ? 'Arrastra archivos aquí o haz clic para elegirlos' : 'Arrastra un archivo aquí o haz clic para elegirlo',
  );

  const iconBtn = (label, title, onclick) => h('button', { type: 'button', class: 'icon', title, 'aria-label': title, onclick }, label);

  function add(fileList) {
    files = spec.multiple ? [...files, ...fileList] : [...fileList].slice(0, 1);
    draw();
  }

  function move(i, delta) {
    [files[i], files[i + delta]] = [files[i + delta], files[i]];
    draw();
  }

  function clearPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.replaceChildren();
  }

  function draw() {
    list.replaceChildren(
      ...files.map((f, i) =>
        h(
          'li',
          {},
          h('span', { class: 'fname' }, f.name),
          h('span', { class: 'muted' }, formatBytes(f.size)),
          spec.multiple && i > 0 && iconBtn('↑', 'Subir', () => move(i, -1)),
          spec.multiple && i < files.length - 1 && iconBtn('↓', 'Bajar', () => move(i, 1)),
          iconBtn('✕', 'Quitar', () => {
            files.splice(i, 1);
            draw();
          }),
        ),
      ),
    );
    clearPreview();
    if (spec.preview !== false && files.length === 1) {
      previewUrl = URL.createObjectURL(files[0]);
      const el = isPdf(files[0]) ? pdfPreview(files[0], spec.pick) : mediaEl(files[0].type, previewUrl);
      if (el) preview.append(el);
      else clearPreview();
      if (el?.tagName === 'VIDEO' || el?.tagName === 'AUDIO') preview.append(mediaFacts(el, files[0]));
      // Tools that pick a moment or a part of a video or audio get a timeline under the player.
      if (spec.timeline && (el?.tagName === 'VIDEO' || el?.tagName === 'AUDIO')) preview.append(spec.timeline(el));
    }
    onChange?.(files);
  }

  return {
    el: h('div', {}, zone, input, list, preview),
    get files() {
      return files;
    },
    /** Replaces the chosen files (used to bring back saved work). */
    set(list) {
      files = [...list];
      draw();
    },
    destroy: clearPreview,
  };
}

function textResult(text) {
  const area = h('textarea', {
    class: 'text-out',
    readOnly: true,
    value: text,
    rows: clamp(text.split('\n').length + 1, 3, 20),
    'aria-label': 'Resultado',
  });
  const copy = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      async onclick() {
        await navigator.clipboard.writeText(text);
        copy.textContent = 'Copiado';
        setTimeout(() => (copy.textContent = 'Copiar'), 1500);
      },
    },
    'Copiar',
  );
  return h('div', { class: 'result' }, area, h('div', { class: 'result-row' }, copy));
}

async function downloadZip(items) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const seen = new Map();
  for (const { blob, name } of items) {
    const n = seen.get(name) || 0;
    seen.set(name, n + 1);
    zip.file(n ? name.replace(/(\.[^.]*)?$/, `-${n}$1`) : name, blob);
  }
  return saveFile(await zip.generateAsync({ type: 'blob' }), 'todoenuno.zip');
}

/** Button for the system share sheet (phones mostly), or null where files cannot be shared. */
function shareButton(item) {
  if (!canShare(item.blob, item.name)) return null;
  return h('button', { type: 'button', class: 'btn', onclick: () => shareFile(item.blob, item.name) }, 'Compartir');
}

/**
 * The name of a result, which the user may change before saving it (optional: left as it is, or
 * emptied, the original name is used). Only the part before the extension is editable.
 */
function nameField(item, onRename) {
  const original = item.name;
  const extension = ext(original);
  const input = h('input', {
    class: 'fname-input',
    value: base(original),
    placeholder: base(original),
    spellcheck: false,
    title: 'Puedes cambiar el nombre del archivo',
    'aria-label': 'Nombre del archivo',
  });
  const apply = () => {
    // Characters that Windows and Android do not allow in file names are left out.
    const typed = input.value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
    item.name = typed ? (extension ? `${typed}.${extension}` : typed) : original;
    onRename();
  };
  input.addEventListener('input', apply);
  const el = h('label', { class: 'fname fname-edit' }, input, extension && h('span', { class: 'muted' }, `.${extension}`));
  /** Sets the name from outside (one name for every result); empty brings back the original. */
  el.setName = (name) => {
    input.value = name || base(original);
    apply();
  };
  return el;
}

/** One name for every result at once: "factura" names them factura-1, factura-2… Optional too. */
function nameAll(fields) {
  const digits = String(fields.length).length;
  const input = h('input', {
    class: 'fname-input',
    placeholder: 'Nombre para todos (opcional)',
    spellcheck: false,
    'aria-label': 'Nombre para todos los archivos',
  });
  input.addEventListener('input', () => {
    const typed = input.value.trim();
    fields.forEach((field, i) => field.setName(typed && `${typed}-${String(i + 1).padStart(digits, '0')}`));
  });
  return h('label', { class: 'fname-edit name-all' }, input);
}

/**
 * The download control of a result: a plain link in browsers; in the Android app a button that saves
 * the file and says where it went, since the WebView cannot follow blob: downloads.
 */
function saveControl(item, url, note) {
  if (!ANDROID) return h('a', { class: 'btn primary', href: url, download: item.name }, 'Descargar');
  return h(
    'button',
    {
      type: 'button',
      class: 'btn primary',
      async onclick() {
        try {
          note.textContent = await saveFile(item.blob, item.name);
          note.classList.remove('error');
        } catch (error) {
          note.textContent = `No se pudo guardar: ${error.message || error}`;
          note.classList.add('error');
        }
      },
    },
    'Guardar',
  );
}

const MAX_PREVIEWS = 12;

/**
 * Shows a tool result: strings, DOM nodes, or `{ blob, name }` files (one or an array).
 * `onRename(files)` is told when the user changes a file's name.
 */
export function resultView(onRename) {
  const el = h('div', { class: 'results' });
  let urls = [];
  // Inside a tool with its own page, the tool's result is kept by keepCustom.
  const keeper = collecting;

  function clear() {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    el.replaceChildren();
  }

  function show(result) {
    clear();
    if (result === null || result === undefined) return;
    // Copies, so a name the user types does not change the tool's own result objects.
    const items = [result].flat().map((i) => (i?.blob ? { ...i } : i));
    const blobs = items.filter((i) => i?.blob);
    const fields = [];
    if (blobs.length > 1) {
      const note = h('p', { class: 'status', role: 'status' });
      const all = async () => {
        const message = await downloadZip(blobs).catch((error) => `No se pudo guardar: ${error.message || error}`);
        if (message) note.textContent = message;
      };
      el.append(
        h('div', { class: 'result-row' }, h('button', { type: 'button', class: 'btn', onclick: all }, `Descargar todo (${blobs.length}) en ZIP`), nameAll(fields)),
        note,
      );
    }
    for (const item of items) {
      if (typeof item === 'string') el.append(textResult(item));
      else if (item instanceof Node) el.append(item);
      else {
        const url = URL.createObjectURL(item.blob);
        urls.push(url);
        const note = h('p', { class: 'status', role: 'status' });
        const save = saveControl(item, url, note);
        // A browser download link carries the name itself.
        const rename = () => {
          if (save.tagName === 'A') save.download = item.name;
          onRename?.(blobs);
          api.renamed?.(blobs);
        };
        const name = nameField(item, rename);
        fields.push(name);
        el.append(
          h(
            'div',
            { class: 'result' },
            // PDF previews are drawn only when scrolled to, so every result can have one.
            isPdf({ type: item.blob.type, name: item.name }) ? pdfPreview(item.blob) : blobs.length <= MAX_PREVIEWS && mediaEl(item.blob.type, url),
            h(
              'div',
              { class: 'result-row' },
              name,
              h('span', { class: 'muted' }, formatBytes(item.blob.size)),
              shareButton(item),
              save,
            ),
            note,
          ),
        );
      }
    }
  }

  const api = { el, show, clear };
  keeper?.push(api);
  return api;
}

/** While a tool with its own page is being built: the result views it creates (see keepCustom). */
let collecting = null;

// Settings of the file that comes out: with several options, they go together under "Salida".
const OUTPUT_KEYS = new Set(['format', 'quality', 'kbps']);

/**
 * The fields in titled sections, so a tool with many options reads in order: each field's `group`
 * (fields without one first, untitled), the output settings under "Salida" and the `more` ones folded
 * under "Más opciones". Checkboxes go on a row of their own in each section, aligned. `update()` hides
 * a section whose fields are all hidden (see `when`).
 */
function fieldLayout(specs, els) {
  const many = specs.length > 4;
  const sections = new Map();
  const bucket = (title) => sections.get(title) || sections.set(title, { fields: [], checks: [] }).get(title);
  const folded = { fields: [], checks: [] };
  specs.forEach((f, i) => {
    const place = f.more ? folded : bucket(f.group ?? (many && OUTPUT_KEYS.has(f.key) ? 'Salida' : ''));
    (f.type === 'checkbox' ? place.checks : place.fields).push(els[i]);
  });
  const body = ({ fields, checks }) => [fields.length > 0 && h('div', { class: 'fields' }, fields), checks.length > 0 && h('div', { class: 'checks' }, checks)];
  // Untitled first and "Salida" last, the rest in the order the tool lists them.
  const order = [...sections.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : (a === 'Salida') - (b === 'Salida')));
  const blocks = order.map((title) => h('section', { class: 'field-group' }, title && h('h3', {}, title), body(sections.get(title))));
  // "Más opciones" right before "Salida": the extras of the work itself, then how the file comes out.
  if (folded.fields.length || folded.checks.length) {
    const more = h('details', { class: 'field-group more' }, h('summary', {}, 'Más opciones'), body(folded));
    blocks.splice(order.at(-1) === 'Salida' ? blocks.length - 1 : blocks.length, 0, more);
  }
  return {
    el: h('div', { class: 'field-groups' }, blocks),
    update() {
      for (const block of blocks) block.hidden = [...block.querySelectorAll('.field')].every((field) => field.hidden);
    },
  };
}

/**
 * One option of a tool. `explain(value, values)`, when given, says in plain words what the value means
 * ("Se crearán 3 archivos…") on a line under it, kept up to date as any option changes.
 */
export function fieldEl(field, values, onInput) {
  const { key, label, type = 'text', value, options, hint, when, pick, group, more, explain, ...attrs } = field;
  const numeric = type === 'number' || type === 'range';
  const read = (input) => (type === 'checkbox' ? input.checked : numeric ? Number(input.value) : input.value);

  let input;
  if (type === 'select') {
    input = h(
      'select',
      {},
      options.map((o) => {
        const [val, text] = Array.isArray(o) ? o : [o, o];
        return h('option', { value: val, selected: val === value }, text);
      }),
    );
  } else if (type === 'textarea') input = h('textarea', { rows: 3, value: value ?? '', ...attrs });
  else if (type === 'checkbox') input = h('input', { type, checked: !!value });
  // min/max go before value: a range input clamps its value to the limits already set.
  else input = h('input', { type, ...attrs, value: value ?? '' });

  values[key] = read(input);
  const shown = type === 'range' && h('output', {}, String(values[key]));
  input.addEventListener('input', () => {
    values[key] = read(input);
    if (shown) shown.textContent = String(values[key]);
    onInput();
  });
  const meaning = explain && h('output', { class: 'explain', 'aria-live': 'polite' });
  const el = h(
    'label',
    { class: type === 'checkbox' ? 'field check' : 'field' },
    h('span', {}, label, shown && ' ', shown),
    input,
    meaning,
    hint && h('small', {}, hint),
  );
  if (meaning) {
    el.explain = () => {
      const text = explain(values[key], values) || '';
      meaning.textContent = text;
      // Text that could not be read is said in the error colour.
      meaning.classList.toggle('error', text.startsWith('No se entiende'));
    };
    input.addEventListener('input', el.explain);
  }
  return el;
}

/** Whether `file` is one of the types an `accept` list ("image/*,.pdf") names. */
function accepts(file, accept) {
  if (!accept) return true;
  const name = file.name.toLowerCase();
  return accept.split(',').some((rule) => {
    const r = rule.trim().toLowerCase();
    if (r.startsWith('.')) return name.endsWith(r);
    if (r.endsWith('/*')) return file.type.startsWith(r.slice(0, -1));
    return file.type === r;
  });
}

/**
 * Runs a tool on the matching files of a folder the user picks and writes the results to a "TodoEnUno"
 * folder inside it: once per file, or once with all of them for tools that take several files.
 * Chromium browsers and the desktop app only (File System Access API).
 */
async function processFolder(tool, values, setStatus) {
  let folder;
  try {
    folder = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch {
    return; // Closing the picker is not an error.
  }
  const files = [];
  for await (const handle of folder.values()) {
    if (handle.kind !== 'file') continue;
    const file = await handle.getFile();
    if (accepts(file, tool.files.accept)) files.push(file);
  }
  if (!files.length) return setStatus('La carpeta no tiene archivos que esta herramienta pueda usar.', true);
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const target = await folder.getDirectoryHandle('TodoEnUno', { create: true });
  const used = new Set();
  const save = async (blob, name) => {
    let unique = name;
    for (let n = 1; used.has(unique); n++) unique = name.replace(/(\.[^.]*)?$/, `-${n}$1`);
    used.add(unique);
    const writable = await (await target.getFileHandle(unique, { create: true })).createWritable();
    await writable.write(blob);
    await writable.close();
  };
  let saved = 0;
  const keep = async (result, from) => {
    for (const item of [result].flat()) {
      if (item?.blob) await save(item.blob, item.name);
      else if (typeof item === 'string') await save(new Blob([item], { type: 'text/plain' }), `${base(from)}.txt`);
      else continue;
      saved++;
    }
  };
  const run = (batch) => tool.run({ files: batch, file: batch[0], text: '', v: { ...values }, progress: () => {} });
  const failed = [];
  if (tool.files.multiple) {
    setStatus(`Procesando ${files.length} archivos…`);
    await keep(await run(files), folder.name);
  } else {
    for (const [i, file] of files.entries()) {
      setStatus(`Procesando ${i + 1} de ${files.length}: ${file.name}`);
      try {
        await keep(await run([file]), file.name);
      } catch (error) {
        failed.push(`${file.name}: ${error.message || error}`);
      }
    }
  }
  const done = `Listo: ${saved} ${saved === 1 ? 'archivo guardado' : 'archivos guardados'} en la carpeta «TodoEnUno».`;
  setStatus(failed.length ? `${done}\nNo se pudieron procesar:\n${failed.join('\n')}` : done, failed.length > 0);
}

/**
 * Renders a declarative tool:
 * { files?: {accept, multiple, optional}, text?: true|{placeholder}, fields?, panel?, timeline?, live?, action?, note?, folder?, run(ctx) }
 * (`folder: false` hides "Procesar una carpeta" for tools whose result is not a file),
 * or a custom one with `render(root)`. Returns a cleanup function.
 */
export function renderTool(tool, root) {
  if (tool.keepsState) return tool.render(root);
  // The work in progress is saved so it survives Android closing the app (see lib/session.js).
  const store = draft(`tool:${tool.id}`);
  let alive = true;
  let teardown = null;
  store.load().then((saved) => {
    if (alive) teardown = (tool.render ? keepCustom : buildTool)(tool, root, store, saved);
  });
  return () => {
    alive = false;
    teardown?.();
    store.clear();
  };
}

/** A declarative tool, with its files, text, options and last result saved as they change. */
function buildTool(tool, root, store, saved) {
  let alive = true;
  let ready = false;
  const fileIds = new WeakMap();
  let storedIds = new Set();
  /** The last result as saved: [{ text } | { id, name }], or null when there is none worth keeping. */
  let kept = null;

  function idFor(file) {
    let id = fileIds.get(file);
    if (!id) {
      id = newId();
      fileIds.set(file, id);
      store.putFile(id, file);
    }
    return id;
  }

  function persist() {
    if (!alive || !ready) return;
    const files = (zone?.files || []).map(idFor);
    const used = new Set([...files, ...(kept || []).map((r) => r.id).filter(Boolean)]);
    for (const id of storedIds) if (!used.has(id)) store.deleteFile(id);
    storedIds = used;
    store.save({ files, text: textIn?.value ?? '', values: { ...values }, result: kept });
  }

  /** Keeps a result to show again. Live results are worked out again instead, and page parts cannot be saved. */
  function keep(result) {
    const items = [result].flat().filter((i) => i !== null && i !== undefined);
    kept =
      tool.live || !items.length || items.some((i) => typeof i !== 'string' && !i.blob)
        ? null
        : items.map((i) => (typeof i === 'string' ? { text: i } : { id: idFor(i.blob), name: i.name }));
    persist();
  }

  const values = {};
  const out = resultView((files) => {
    if (!kept) return;
    let n = 0;
    for (const r of kept) if (r.id) r.name = files[n++]?.name ?? r.name;
    persist();
  });
  const status = h('p', { class: 'status', role: 'status' });
  const bar = h('progress', { hidden: true, max: 1 });
  let token = 0;

  const setStatus = (message, isError) => {
    status.textContent = message || '';
    status.classList.toggle('error', !!isError);
  };
  const onInput = () => {
    showFields();
    live?.update(zone?.files || [], values);
    persist();
    if (tool.live) run();
  };

  const fields = (tool.fields || []).map((f) => fieldEl({ ...f, value: saved?.values?.[f.key] ?? f.value }, values, onInput));
  /** The input of the field with that key, for the timeline (`tool.timeline`: { start, end } / { start, length } / { at }). */
  /** Fields with `when(values)` are shown only while it is true (audio quality only for audio…). */
  const layout = fieldLayout(tool.fields || [], fields);
  function showFields() {
    (tool.fields || []).forEach((f, i) => {
      if (f.when) fields[i].hidden = !f.when(values);
      fields[i].explain?.();
    });
    layout.update();
  }
  showFields();
  const inputOf = (key) => fields[(tool.fields || []).findIndex((f) => f.key === key)]?.querySelector('input, select, textarea');
  /** `tool.panel({ values, control })`: an element of the tool's own under its fields (`control(key)` is a field's input). */
  const panel = tool.panel?.({ values, control: inputOf });
  const timelineFor =
    tool.timeline && ((media) => timeline(media, Object.fromEntries(Object.entries(tool.timeline).map(([role, key]) => [role, inputOf(key)]))));
  // `tool.preview`: the result drawn as options change (lib/live-preview.js), next to the original.
  const live = tool.preview && livePreview(tool.run, tool.preview);
  // A "pages" field marked `pick`: the PDF's thumbnails choose its pages.
  const pick = (tool.fields || []).find((f) => f.pick) && inputOf((tool.fields || []).find((f) => f.pick).key);
  const zone = tool.files && fileZone({ ...tool.files, timeline: timelineFor, pick, ...(live && { preview: false }) }, onInput);
  const textIn =
    tool.text &&
    h('textarea', {
      class: 'text-in',
      rows: 8,
      placeholder: tool.text.placeholder || 'Escribe o pega el texto aquí…',
      'aria-label': 'Texto de entrada',
      oninput: onInput,
    });
  if (textIn && typeof saved?.text === 'string') textIn.value = saved.text;
  const button = !tool.live && h('button', { type: 'button', class: 'btn primary', onclick: run }, tool.action || 'Procesar');
  const folderButton =
    button &&
    zone &&
    tool.folder !== false &&
    // The Android WebView has the function but no folder picker to show.
    !ANDROID &&
    'showDirectoryPicker' in window &&
    h(
      'button',
      {
        type: 'button',
        class: 'btn',
        title: 'Aplica la herramienta a todos los archivos de una carpeta',
        async onclick() {
          button.disabled = folderButton.disabled = true;
          out.clear();
          try {
            await processFolder(tool, values, setStatus);
          } catch (error) {
            setStatus(error.message || String(error), true);
          } finally {
            button.disabled = folderButton.disabled = false;
          }
        },
      },
      'Procesar una carpeta',
    );

  async function run() {
    const files = zone ? zone.files : [];
    const text = textIn ? textIn.value : '';
    const missing =
      zone && !tool.files.optional && !files.length
        ? 'Selecciona un archivo primero.'
        : textIn && !text.trim() && !files.length
          ? 'Escribe un texto primero.'
          : null;
    const mine = ++token;
    if (missing) {
      out.clear();
      setStatus(tool.live ? '' : missing, true);
      return;
    }
    if (button) {
      button.disabled = true;
      bar.removeAttribute('value');
      bar.hidden = false;
      setStatus('Procesando…');
    }
    try {
      const result = await tool.run({
        files,
        file: files[0],
        text,
        v: { ...values },
        progress: (p) => {
          if (Number.isFinite(p)) bar.value = clamp(p, 0, 1);
        },
      });
      if (mine !== token) return;
      out.show(result);
      keep(result);
      setStatus('');
    } catch (error) {
      if (mine !== token || reloadForUpdate(error)) return;
      console.error(error);
      out.clear();
      keep(null);
      setStatus(error.message || String(error), true);
    } finally {
      if (mine === token) {
        if (button) button.disabled = false;
        bar.hidden = true;
      }
    }
  }

  root.append(
    ...[
      zone?.el,
      textIn,
      fields.length > 0 && layout.el,
      panel,
      live?.el,
      tool.note && h('p', { class: 'note' }, tool.note),
      folderButton ? h('div', { class: 'result-row' }, button, folderButton) : button,
      bar,
      status,
      out.el,
    ].filter(Boolean),
  );
  /** Brings back the files, and the result that was on screen, before Android closed the app. */
  async function restore() {
    const files = [];
    for (const id of saved?.files || []) {
      const file = await store.getFile(id);
      if (!file) continue;
      fileIds.set(file, id);
      storedIds.add(id);
      files.push(file);
    }
    if (!alive) return;
    if (files.length) zone?.set(files);
    if (!saved?.result || tool.live) return;
    const items = [];
    for (const r of saved.result) {
      if (r.id) {
        const blob = await store.getFile(r.id);
        if (!blob) return; // a result with a file missing is not shown half
        fileIds.set(blob, r.id);
        storedIds.add(r.id);
        items.push({ blob, name: r.name });
      } else items.push(r.text);
    }
    if (!alive || !items.length) return;
    out.show(items.length === 1 ? items[0] : items);
    kept = saved.result;
  }

  restore()
    .catch(() => {})
    .finally(() => {
      if (!alive) return;
      ready = true;
      persist();
      if (tool.live) run();
    });

  return () => {
    alive = false;
    token++;
    out.clear();
    live?.destroy();
    zone?.destroy();
  };
}

const CONTROLS = 'input:not([type=file]), select, textarea';
const signature = (el) => `${el.tagName}:${el.type || ''}`;
const isToggle = (el) => el.type === 'checkbox' || el.type === 'radio';

/** Waits until the tool stops changing the page (it is loading a file), at most a few seconds. */
function settle(root) {
  return new Promise((resolve) => {
    let quiet;
    const done = () => {
      observer.disconnect();
      clearTimeout(quiet);
      clearTimeout(limit);
      resolve();
    };
    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(done, 600);
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true });
    quiet = setTimeout(done, 600);
    const limit = setTimeout(done, 8000);
  });
}

/**
 * A tool with its own page. Its inner state is its own, so what is kept is what the user gave it:
 * the files picked or dropped (the last ones in each place) and what is written or chosen in its
 * fields. They are given back the same way, as if the user picked them again.
 */
function keepCustom(tool, root, store, saved) {
  let alive = true;
  let ready = false;
  let restoreState = null;
  let state = saved?.state;
  /** The result on screen, as saved: [{ text } | { file, name }] (files inside the record), or null. */
  let result = saved?.result || null;
  // Passed to the tool: it keeps here what only it knows (a marked area, texts on a picture…).
  const keep = {
    /** Saves the tool's own state, which may hold files (Blobs). */
    save(value) {
      // While the work is being brought back, the saved state is the one to keep.
      if (!ready) return;
      state = value;
      persist();
    },
    /** `fn(state)` runs once the files and fields are back, if there is a state to bring back. */
    onRestore(fn) {
      restoreState = fn;
    },
  };
  const views = [];
  collecting = views;
  let cleanup;
  try {
    cleanup = tool.render(root, keep);
  } finally {
    collecting = null;
  }
  for (const view of views) {
    const show = view.show;
    view.show = (value) => {
      show(value);
      if (!ready) return;
      const items = [value].flat().filter((i) => i !== null && i !== undefined);
      result = items.length && items.every((i) => typeof i === 'string' || i.blob) ? items.map((i) => (typeof i === 'string' ? { text: i } : { file: i.blob, name: i.name })) : null;
      persist();
    };
    const clear = view.clear;
    view.clear = () => {
      clear();
      if (!ready) return;
      result = null;
      persist();
    };
    view.renamed = (files) => {
      let n = 0;
      for (const r of result || []) if (r.file) r.name = files[n++]?.name ?? r.name;
      persist();
    };
  }
  /** [{ kind: 'input' | 'drop', sel, index, ids }] */
  let picks = saved?.picks || [];
  let controls = saved?.controls || [];
  const fileIds = new WeakMap();
  let timer;

  // An element is found again by its tag and classes and its position among the elements alike.
  const locate = (el) => {
    const sel = el.tagName.toLowerCase() + [...el.classList].map((c) => `.${CSS.escape(c)}`).join('');
    return { sel, index: [...root.querySelectorAll(sel)].indexOf(el) };
  };
  const find = ({ sel, index }) => root.querySelectorAll(sel)[index];

  function persist() {
    if (!alive || !ready) return;
    store.save({ picks, controls, state, result });
  }

  function snapshot() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      controls = [...root.querySelectorAll(CONTROLS)].map((el) => ({ sig: signature(el), value: isToggle(el) ? el.checked : el.value }));
      persist();
    }, 300);
  }

  function pick(kind, el, files) {
    if (!ready || !files?.length) return;
    const ids = [...files].map((file) => {
      let id = fileIds.get(file);
      if (!id) {
        id = newId();
        fileIds.set(file, id);
        store.putFile(id, file);
      }
      return id;
    });
    const where = { kind, ...locate(el) };
    const same = (p) => p.kind === where.kind && p.sel === where.sel && p.index === where.index;
    for (const old of picks.filter(same)) for (const id of old.ids) if (!ids.includes(id)) store.deleteFile(id);
    picks = [...picks.filter((p) => !same(p)), { ...where, ids }];
    persist();
  }

  // Capture phase: the tool's own handlers run after these and often empty the file input.
  const onChange = (e) => {
    if (e.target.matches?.('input[type=file]')) pick('input', e.target, e.target.files);
    else if (ready) snapshot();
  };
  const onDrop = (e) => pick('drop', e.target, e.dataTransfer?.files);
  const onInput = () => ready && snapshot();
  root.addEventListener('change', onChange, true);
  root.addEventListener('drop', onDrop, true);
  root.addEventListener('input', onInput, true);

  async function restore() {
    for (const p of picks) {
      const files = (await Promise.all(p.ids.map((id) => store.getFile(id)))).filter(Boolean);
      const el = alive && find(p);
      if (!el || !files.length) continue;
      const transfer = new DataTransfer();
      for (const [i, file] of files.entries()) {
        fileIds.set(file, p.ids[i]);
        transfer.items.add(file);
      }
      if (p.kind === 'input') {
        el.files = transfer.files;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else el.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
      await settle(root);
    }
    if (!alive) return;
    const els = [...root.querySelectorAll(CONTROLS)];
    controls.forEach((c, i) => {
      const el = els[i];
      if (!el || signature(el) !== c.sig) return;
      if (isToggle(el) ? el.checked === c.value : el.value === c.value) return;
      if (isToggle(el)) el.checked = c.value;
      else el.value = c.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (controls.length) await settle(root);
    if (!alive) return;
    if (state !== undefined && restoreState) await restoreState(state);
    // The result last, since bringing back the files and fields usually clears it.
    if (saved?.result && views[0]) {
      result = saved.result;
      const items = result.map((r) => (r.file ? { blob: r.file, name: r.name } : r.text));
      views[0].show(items.length === 1 ? items[0] : items);
    }
  }

  restore()
    .catch(() => {})
    .finally(() => {
      if (!alive) return;
      ready = true;
      persist();
    });

  return () => {
    alive = false;
    clearTimeout(timer);
    root.removeEventListener('change', onChange, true);
    root.removeEventListener('drop', onDrop, true);
    root.removeEventListener('input', onInput, true);
    cleanup?.();
  };
}
