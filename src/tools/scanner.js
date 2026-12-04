import { encode, loadImage, makeCanvas } from '../lib/image.js';
import { pdfLib } from '../lib/pdf.js';
import { draft, newId } from '../lib/session.js';
import { fieldEl, resultView } from '../tool-page.js';
import { clamp, h } from '../ui.js';

/*
 * Document scanner: photos of a document (both sides of an ID card, a letter…) are straightened,
 * cleaned up and laid out on printable pages, as a PDF or as JPG images.
 */

const PAPER = { a4: [210, 297], carta: [215.9, 279.4], oficio: [215.9, 330.2] };
const MARGIN = 15; // mm around the page
const GAP = 10; // mm between documents on the same page
const CARD = 85.6; // mm, long side of an ID card or driving licence (ISO/IEC 7810 ID-1)
const PX_PER_MM = 200 / 25.4; // JPG pages are drawn at 200 dpi
const PT_PER_MM = 72 / 25.4;
const MAX_SIDE = 2400; // px, longest side of a straightened photo
const THUMB_CSS = 600; // CSS px, widest a preview is shown; multiplied by the screen's pixel density
const THUMB_MAX = 1600; // px, longest side of a preview however dense the screen

const dist = ([x1, y1], [x2, y2]) => Math.hypot(x2 - x1, y2 - y1);
const fullQuad = (img) => [
  [0, 0],
  [img.naturalWidth, 0],
  [img.naturalWidth, img.naturalHeight],
  [0, img.naturalHeight],
];

/** The projective transform (8 coefficients of a 3×3 matrix) that takes each point of `from` to the same point of `to`. */
function homography(from, to) {
  const rows = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  // Gauss-Jordan elimination with partial pivoting.
  for (let c = 0; c < 8; c++) {
    let pivot = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    if (Math.abs(rows[c][c]) < 1e-9) throw new Error('Las esquinas marcadas no forman un documento.');
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = rows[r][c] / rows[c][c];
      for (let k = c; k < 9; k++) rows[r][k] -= f * rows[c][k];
    }
  }
  return rows.map((row, i) => row[8] / row[i]);
}

/** Cuts the area inside `quad` (top-left, top-right, bottom-right, bottom-left) out of the photo as a flat rectangle. */
function straighten(img, quad) {
  const width = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  const height = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const k = Math.min(1, MAX_SIDE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * k));
  const ht = Math.max(1, Math.round(height * k));
  const full = fullQuad(img);
  const out = makeCanvas(w, ht);
  const ctx = out.getContext('2d');
  // The whole photo needs no transform, only scaling.
  if (quad.every((p, i) => dist(p, full[i]) < 1)) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, ht);
    return out;
  }
  const src = makeCanvas(img.naturalWidth, img.naturalHeight);
  const sctx = src.getContext('2d');
  sctx.drawImage(img, 0, 0);
  const s = sctx.getImageData(0, 0, src.width, src.height).data;
  const result = ctx.createImageData(w, ht);
  const o = result.data;
  const [a, b, c, d, e, f, g, hh] = homography(
    [
      [0, 0],
      [w, 0],
      [w, ht],
      [0, ht],
    ],
    quad,
  );
  const sw = src.width;
  const maxX = src.width - 1;
  const maxY = src.height - 1;
  for (let y = 0; y < ht; y++) {
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const z = g * px + hh * py + 1;
      const u = clamp((a * px + b * py + c) / z - 0.5, 0, maxX);
      const v = clamp((d * px + e * py + f) / z - 0.5, 0, maxY);
      // Bilinear sampling between the four nearest pixels.
      const x0 = Math.max(0, Math.min(Math.floor(u), maxX - 1));
      const y0 = Math.max(0, Math.min(Math.floor(v), maxY - 1));
      const fx = u - x0;
      const fy = v - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;
      const at = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = s[i00 + ch] + (s[i10 + ch] - s[i00 + ch]) * fx;
        const bottom = s[i01 + ch] + (s[i11 + ch] - s[i01 + ch]) * fx;
        o[at + ch] = top + (bottom - top) * fy;
      }
      o[at + 3] = 255;
    }
  }
  ctx.putImageData(result, 0, 0);
  return out;
}

/** The canvas turned `turns` quarter turns clockwise. */
function rotate(canvas, turns) {
  const t = ((turns % 4) + 4) % 4;
  if (!t) return canvas;
  const out = t % 2 ? makeCanvas(canvas.height, canvas.width) : makeCanvas(canvas.width, canvas.height);
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((t * Math.PI) / 2);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/** `source` scaled down to fit `side` px, halving step by step so small text stays sharp instead of jagged. */
function shrink(source, side) {
  let current = source;
  const k = Math.min(1, side / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * k));
  const ht = Math.max(1, Math.round(source.height * k));
  while (current.width / 2 > w) {
    const half = makeCanvas(current.width / 2, current.height / 2);
    const ctx = half.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(current, 0, 0, half.width, half.height);
    current = half;
  }
  if (current.width === w && current.height === ht) return current;
  const out = makeCanvas(w, ht);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(current, 0, 0, w, ht);
  return out;
}

const luma = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** Levels that stretch the darkest 0.5 % to black and the lightest 0.5 % to white, like a scanner's auto exposure. */
function autoLevels(d) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) hist[Math.round(luma(d, i))]++;
  const total = d.length / 4;
  let lo = 0;
  let hi = 255;
  for (let n = 0; lo < 255 && (n += hist[lo]) < total * 0.005; ) lo++;
  for (let n = 0; hi > 0 && (n += hist[hi]) < total * 0.005; ) hi--;
  if (hi - lo < 10) [lo, hi] = [0, 255];
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / (hi - lo);
  return lut;
}

/** Applies the colour mode: 'color' (as taken), 'mejorado', 'gris' or 'bn' (black and white). */
function applyMode(canvas, mode) {
  if (mode === 'color') return canvas;
  const out = makeCanvas(canvas.width, canvas.height);
  const ctx = out.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  const image = ctx.getImageData(0, 0, out.width, out.height);
  const d = image.data;
  const lut = autoLevels(d);
  if (mode === 'mejorado') {
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lut[d[i]];
      d[i + 1] = lut[d[i + 1]];
      d[i + 2] = lut[d[i + 2]];
    }
  } else {
    const { width: w, height: ht } = out;
    const gray = new Uint8ClampedArray(w * ht);
    for (let p = 0, i = 0; p < gray.length; p++, i += 4) gray[p] = lut[Math.round(luma(d, i))];
    if (mode === 'bn') {
      // Each pixel is compared with the average of its neighbourhood, so shadows and uneven light from
      // a phone photo do not turn whole areas black (Bradley's adaptive threshold).
      const sum = new Float64Array((w + 1) * (ht + 1));
      for (let y = 0; y < ht; y++) {
        let row = 0;
        for (let x = 0; x < w; x++) {
          row += gray[y * w + x];
          sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
        }
      }
      const half = Math.max(4, Math.round(Math.max(w, ht) / 32));
      for (let y = 0; y < ht; y++) {
        const y1 = Math.max(0, y - half);
        const y2 = Math.min(ht, y + half + 1);
        for (let x = 0; x < w; x++) {
          const x1 = Math.max(0, x - half);
          const x2 = Math.min(w, x + half + 1);
          const area = (x2 - x1) * (y2 - y1);
          const total = sum[y2 * (w + 1) + x2] - sum[y1 * (w + 1) + x2] - sum[y2 * (w + 1) + x1] + sum[y1 * (w + 1) + x1];
          gray[y * w + x] = gray[y * w + x] * area < total * 0.85 ? 0 : 255;
        }
      }
    }
    for (let p = 0, i = 0; p < gray.length; p++, i += 4) d[i] = d[i + 1] = d[i + 2] = gray[p];
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

/** Size on paper (mm) of a document whose picture is `canvas`. */
function paperSize(canvas, v) {
  const [pw, ph] = PAPER[v.paper];
  const aw = pw - 2 * MARGIN;
  const ah = ph - 2 * MARGIN;
  const ratio = canvas.height / canvas.width;
  let w;
  if (v.size === 'tarjeta') w = ratio <= 1 ? CARD : CARD / ratio;
  else w = Math.min(aw, (v.size === 'media' ? (ah - GAP) / 2 : ah) / ratio);
  w = Math.min((w * v.scale) / 100, aw, ah / ratio);
  return [w, w * ratio];
}

/** Groups the documents into pages and places them, centred, in mm from the top-left corner. */
function layout(sizes, v) {
  const [pw, ph] = PAPER[v.paper];
  const ah = ph - 2 * MARGIN;
  const pages = [];
  let page = null;
  sizes.forEach(([w, ht], i) => {
    if (!page || v.layout === 'separadas' || page.height + GAP + ht > ah) {
      page = { items: [], height: -GAP };
      pages.push(page);
    }
    page.items.push({ i, w, ht });
    page.height += GAP + ht;
  });
  for (const p of pages) {
    let y = MARGIN + (ah - p.height) / 2;
    for (const item of p.items) {
      item.x = (pw - item.w) / 2;
      item.y = y;
      y += item.ht + GAP;
    }
  }
  return pages;
}

async function buildPdf(pictures, pages, v) {
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  const [pw, ph] = PAPER[v.paper];
  // Black and white compresses far better (and without blur) as PNG.
  const embedded = await Promise.all(
    pictures.map(async (canvas) =>
      v.mode === 'bn'
        ? doc.embedPng(await (await encode(canvas, 'image/png')).arrayBuffer())
        : doc.embedJpg(await (await encode(canvas, 'image/jpeg', 0.9)).arrayBuffer()),
    ),
  );
  for (const { items } of pages) {
    const page = doc.addPage([pw * PT_PER_MM, ph * PT_PER_MM]);
    for (const { i, x, y, w, ht } of items) {
      // PDF coordinates start at the bottom of the page.
      page.drawImage(embedded[i], { x: x * PT_PER_MM, y: (ph - y - ht) * PT_PER_MM, width: w * PT_PER_MM, height: ht * PT_PER_MM });
    }
  }
  return { blob: new Blob([await doc.save()], { type: 'application/pdf' }), name: 'escaneo.pdf' };
}

async function buildJpgs(pictures, pages, v) {
  const [pw, ph] = PAPER[v.paper];
  return Promise.all(
    pages.map(async ({ items }, n) => {
      const sheet = makeCanvas(pw * PX_PER_MM, ph * PX_PER_MM);
      const ctx = sheet.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      ctx.imageSmoothingQuality = 'high';
      for (const { i, x, y, w, ht } of items) ctx.drawImage(pictures[i], x * PX_PER_MM, y * PX_PER_MM, w * PX_PER_MM, ht * PX_PER_MM);
      const name = pages.length > 1 ? `escaneo-${n + 1}.jpg` : 'escaneo.jpg';
      return { blob: await encode(sheet, 'image/jpeg', 0.92), name };
    }),
  );
}

/** Editor to mark the four corners of the document on the photo. */
function cornerEditor(onDone) {
  let page = null;
  let quad = null;
  let k = 1;
  let dragging = -1;
  const canvas = h('canvas', { class: 'crop', 'aria-label': 'Foto del documento con sus cuatro esquinas' });
  const ctx = canvas.getContext('2d');
  const radius = () => Math.max(8, canvas.width / 40);

  function paint() {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(page.img, 0, 0, canvas.width, canvas.height);
    const pts = quad.map(([x, y]) => [x * k, y * k]);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.beginPath();
    ctx.rect(0, 0, canvas.width, canvas.height);
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.lineWidth = Math.max(2, canvas.width / 300);
    ctx.strokeStyle = '#4f8cff';
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    for (const [x, y] of pts) {
      ctx.beginPath();
      ctx.arc(x, y, radius(), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(79, 140, 255, 0.35)';
      ctx.fill();
      ctx.stroke();
    }
  }

  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return [
      clamp(((event.clientX - rect.left) * canvas.width) / rect.width, 0, canvas.width),
      clamp(((event.clientY - rect.top) * canvas.height) / rect.height, 0, canvas.height),
    ];
  }

  canvas.addEventListener('pointerdown', (event) => {
    const [x, y] = point(event);
    let best = -1;
    let bestDistance = Infinity;
    quad.forEach(([qx, qy], i) => {
      const distance = dist([qx * k, qy * k], [x, y]);
      if (distance < bestDistance) [best, bestDistance] = [i, distance];
    });
    // Fingers are less precise than a mouse, so the grab area is generous.
    if (bestDistance > radius() * 4) return;
    dragging = best;
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (dragging < 0) return;
    const [x, y] = point(event);
    quad[dragging] = [x / k, y / k];
    paint();
  });
  const stop = () => (dragging = -1);
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);

  const button = (label, onclick, primary) => h('button', { type: 'button', class: primary ? 'btn primary' : 'btn', onclick }, label);
  const el = h(
    'div',
    { class: 'scan-editor', hidden: true },
    h('p', { class: 'note' }, 'Arrastra los cuatro círculos hasta las esquinas del documento. Se enderezará aunque la foto esté inclinada.'),
    canvas,
    h(
      'div',
      { class: 'result-row' },
      button('Aplicar', () => close(true), true),
      button('Toda la foto', () => {
        quad = fullQuad(page.img);
        paint();
      }),
      button('Cancelar', () => close(false)),
    ),
  );

  function close(apply) {
    el.hidden = true;
    const done = page;
    // Cleared first: `onDone` may open the editor again on the next photo.
    page = null;
    onDone(done, apply ? quad : null);
  }

  return {
    el,
    /** The photo being edited, or null. */
    get page() {
      return page;
    },
    open(target) {
      page = target;
      quad = page.quad.map((p) => [...p]);
      k = Math.min(1, 1400 / Math.max(page.img.naturalWidth, page.img.naturalHeight));
      canvas.width = Math.round(page.img.naturalWidth * k);
      canvas.height = Math.round(page.img.naturalHeight * k);
      el.hidden = false;
      paint();
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  };
}

/**
 * Camera shown inside the page, in every version: a computer's webcam, and on phones no trip to the
 * system camera, which runs as another app (Android often closes TodoEnUno, or the browser tab, to
 * make room for it, and the photo is lost). It stays open after each photo; whoever receives the
 * photos closes it with `stop`. `onClose(error)` gets the error when the camera could not open.
 */
function cameraView(onPhoto, onClose, setStatus) {
  let stream = null;
  const video = h('video', { class: 'camera' });
  video.muted = true;
  video.playsInline = true;
  const caption = h('p', { class: 'note', hidden: true });

  function stop() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    el.hidden = true;
  }

  function setCaption(text) {
    caption.textContent = text || '';
    caption.hidden = !text;
  }

  async function capture() {
    const track = stream?.getVideoTracks()[0];
    if (!track || !video.videoWidth) return;
    shoot.disabled = true;
    try {
      let blob = null;
      // A real photo uses the sensor's full resolution and focus; a frame of the video is the fallback.
      if (window.ImageCapture) {
        try {
          blob = await new ImageCapture(track).takePhoto();
        } catch {
          blob = null;
        }
      }
      if (!blob) {
        const frame = makeCanvas(video.videoWidth, video.videoHeight);
        frame.getContext('2d').drawImage(video, 0, 0);
        blob = await encode(frame, 'image/jpeg', 0.95);
      }
      await onPhoto(new File([blob], `foto-${Date.now()}.jpg`, { type: blob.type || 'image/jpeg' }));
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      shoot.disabled = false;
    }
  }

  const shoot = h('button', { type: 'button', class: 'btn primary', onclick: capture }, 'Capturar');
  const close = () => {
    stop();
    onClose();
  };
  const el = h(
    'div',
    { class: 'scan-camera', hidden: true },
    caption,
    video,
    h('div', { class: 'result-row' }, shoot, h('button', { type: 'button', class: 'btn', onclick: close }, 'Cerrar cámara')),
  );

  return {
    el,
    stop,
    setCaption,
    get open() {
      return !!stream;
    },
    async start(text) {
      setCaption(text);
      if (stream) return;
      setStatus('');
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: 'environment', width: { ideal: 4096 }, height: { ideal: 4096 } },
        });
      } catch (error) {
        onClose(error);
        return setStatus(error.name === 'NotAllowedError' ? 'Permiso de cámara denegado.' : 'No se pudo abrir la cámara.', true);
      }
      video.srcObject = stream;
      el.hidden = false;
      await video.play();
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  };
}

/** Why the camera cannot be used here, or null when it can (or it is not known until trying). */
async function cameraProblem() {
  const devices = navigator.mediaDevices;
  if (!devices?.getUserMedia) return 'Este dispositivo o navegador no permite usar la cámara.';
  try {
    // Before permission is granted the list still says whether there is a camera, without its name.
    if (!(await devices.enumerateDevices()).some((d) => d.kind === 'videoinput')) return 'No se encontró ninguna cámara.';
  } catch {
    // Unknown: trying to open it will tell.
  }
  try {
    if ((await navigator.permissions?.query({ name: 'camera' }))?.state === 'denied') return DENIED;
  } catch {
    // Browsers that cannot report the camera permission ask when it is opened.
  }
  return null;
}

const DENIED = 'El permiso de cámara está bloqueado. Actívalo en los ajustes del navegador o de la app para tomar fotos.';

/** What each side is called while it is being photographed. */
const SIDE = { frente: 'el frente', reverso: 'la parte de atrás' };

function renderScanner(root) {
  let teardown = null;
  let alive = true;
  // The work in progress is kept so it survives Android closing the app (see lib/session.js).
  const store = draft('scanner');
  store.load().then((saved) => {
    if (alive) teardown = buildScanner(root, store, saved);
  });
  return () => {
    alive = false;
    teardown?.();
    store.clear();
  };
}

function buildScanner(root, store, saved) {
  /** { id, name, file, img, quad, turns, straight (cached canvas), small } in output order. */
  let pages = [];
  /** Photos waiting for their corners to be marked, one after another. */
  let editQueue = [];
  /** While photographing one document: the sides still to take (an ID card has two) and the photos taken. */
  let shoot = null;
  let alive = true;
  let ready = false;
  const values = {};
  const status = h('p', { class: 'status', role: 'status' });
  const out = resultView();
  const grid = h('div', { class: 'thumbs' });
  const setStatus = (message, isError) => {
    status.textContent = message || '';
    status.classList.toggle('error', !!isError);
  };

  const straight = (page) => (page.straight ||= straighten(page.img, page.quad));
  // Previews come from a smaller copy, so changing the mode or turning a page stays quick.
  const small = (page) =>
    (page.small ||= shrink(straight(page), Math.min(THUMB_MAX, THUMB_CSS * (window.devicePixelRatio || 1))));
  const picture = (page) => applyMode(rotate(straight(page), page.turns), values.mode);

  /** Saves the current state; the photos themselves are saved once, when added. */
  function persist() {
    if (!alive || !ready) return;
    store.save({
      pages: pages.map(({ id, name, quad, turns }) => ({ id, name, quad, turns })),
      values: { ...values },
      shoot: shoot && { sides: shoot.sides, taken: shoot.taken.map((p) => p.id) },
      editing: [editor.page, ...editQueue].filter(Boolean).map((p) => p.id),
    });
  }

  const editor = cornerEditor((page, quad) => {
    if (page && quad) {
      page.quad = quad;
      page.straight = null;
      page.small = null;
    }
    draw();
    editNext();
  });

  function editNext() {
    const next = editQueue.shift();
    if (next) editor.open(next);
    persist();
  }

  function edit(list) {
    editQueue.push(...list);
    if (!editor.page) editNext();
  }

  async function addPage(file, id = newId(), saved = {}) {
    const img = await loadImage(file);
    const page = { id, name: file.name, file, img, quad: saved.quad || fullQuad(img), turns: saved.turns || 0, straight: null, small: null };
    pages.push(page);
    return page;
  }

  /** Adds photos and returns the pages made from them. A single photo opens the corner editor unless `open` is false. */
  async function add(fileList, { open = true } = {}) {
    out.clear();
    const files = [...fileList].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
    if (!files.length) {
      setStatus('Elige fotos o imágenes del documento.', true);
      return [];
    }
    setStatus('Cargando…');
    const added = [];
    try {
      for (let file of files) {
        if (/heic|heif/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
          const { default: heic2any } = await import('heic2any');
          file = new File([await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 })], file.name, { type: 'image/jpeg' });
        }
        if (!alive) return [];
        const page = await addPage(file);
        added.push(page);
        await store.putFile(page.id, file);
      }
      setStatus('');
    } catch (error) {
      setStatus(error.message, true);
    }
    draw();
    // A new photo usually needs its corners marked, so the editor opens on it.
    if (open && added.length === 1) edit(added);
    else persist();
    return added;
  }

  /** The label of the photo button: what the next photo is of. */
  function drawShoot() {
    const next = shoot?.taken.length ? shoot.sides[shoot.taken.length] : null;
    takePhoto.textContent = next ? `Tomar foto de ${SIDE[next]}` : 'Tomar foto';
    skip.hidden = !next || liveCamera.open;
  }

  function caption() {
    const n = shoot.taken.length;
    return shoot.sides.length > 1 ? `Foto de ${SIDE[shoot.sides[n]]} (${n + 1} de ${shoot.sides.length})` : '';
  }

  function startShoot() {
    // An ID card or licence has two sides: the camera asks for the front and then the back.
    shoot ||= { sides: values.size === 'tarjeta' ? ['frente', 'reverso'] : ['documento'], taken: [] };
    persist();
    liveCamera.start(caption()).then(drawShoot);
  }

  async function onShot(file) {
    const [page] = await add([file], { open: false });
    if (!page || !shoot) return;
    shoot.taken.push(page);
    if (shoot.taken.length < shoot.sides.length) {
      liveCamera.setCaption(caption());
      drawShoot();
      persist();
    } else finishShoot();
  }

  /** Ends the photos of a document (all taken, or the rest skipped) and marks the corners of each. */
  function finishShoot() {
    liveCamera.stop();
    const taken = shoot?.taken || [];
    shoot = null;
    setStatus('');
    drawShoot();
    if (taken.length) edit(taken);
    else persist();
  }

  const picker = (attrs, onFiles) => {
    const input = h('input', { type: 'file', accept: 'image/*', hidden: true, ...attrs });
    input.addEventListener('change', () => {
      onFiles([...input.files]);
      input.value = '';
    });
    return input;
  };
  const gallery = picker({ multiple: true }, (files) => add(files));
  const liveCamera = cameraView(
    onShot,
    (error) => {
      finishShoot();
      if (error) checkCamera(error);
    },
    setStatus,
  );

  /** Blocks "Tomar foto" while there is no camera or its permission is denied, saying why. */
  async function checkCamera(error) {
    let problem = await cameraProblem();
    if (!problem && error?.name === 'NotAllowedError') problem = DENIED;
    if (!problem && (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError')) problem = 'No se encontró ninguna cámara.';
    if (!alive) return;
    takePhoto.disabled = !!problem;
    takePhoto.title = problem || '';
    cameraNote.textContent = problem || '';
    cameraNote.hidden = !problem;
  }
  // Checked again when coming back from the settings, or when a camera is plugged in or removed.
  const recheck = () => document.visibilityState === 'visible' && checkCamera();
  document.addEventListener('visibilitychange', recheck);
  navigator.mediaDevices?.addEventListener?.('devicechange', recheck);
  navigator.permissions
    ?.query({ name: 'camera' })
    .then((p) => p.addEventListener('change', recheck))
    .catch(() => {});

  const iconBtn = (label, title, onclick, disabled) => h('button', { type: 'button', class: 'icon', title, 'aria-label': title, onclick, disabled }, label);

  const changed = () => {
    out.clear();
    draw();
    persist();
  };

  function move(i, delta) {
    [pages[i], pages[i + delta]] = [pages[i + delta], pages[i]];
    changed();
  }

  function remove(i) {
    const [page] = pages.splice(i, 1);
    editQueue = editQueue.filter((p) => p !== page);
    if (shoot) shoot.taken = shoot.taken.filter((p) => p !== page);
    store.deleteFile(page.id);
    drawShoot();
    changed();
  }

  const thumbnail = (page) => applyMode(rotate(small(page), page.turns), values.mode);

  function draw() {
    create.hidden = !pages.length;
    grid.replaceChildren(
      ...pages.map((page, i) =>
        h(
          'figure',
          { class: 'thumb' },
          thumbnail(page),
          h(
            'figcaption',
            {},
            iconBtn('←', 'Mover antes', () => move(i, -1), i === 0),
            h('span', {}, pages.length === 2 ? (i ? 'Atrás' : 'Frente') : `Pág. ${i + 1}`),
            iconBtn('→', 'Mover después', () => move(i, 1), i === pages.length - 1),
          ),
          h(
            'figcaption',
            {},
            iconBtn('⤢', 'Ajustar bordes', () => editor.open(page)),
            iconBtn('↺', 'Girar a la izquierda', () => {
              page.turns--;
              changed();
            }),
            iconBtn('↻', 'Girar a la derecha', () => {
              page.turns++;
              changed();
            }),
            iconBtn('✕', 'Quitar', () => remove(i)),
          ),
        ),
      ),
    );
  }

  const fields = [
    {
      key: 'mode',
      label: 'Color',
      type: 'select',
      value: 'mejorado',
      options: [
        ['mejorado', 'Color mejorado'],
        ['color', 'Color original'],
        ['gris', 'Escala de grises'],
        ['bn', 'Blanco y negro'],
      ],
    },
    {
      key: 'size',
      label: 'Tamaño',
      type: 'select',
      value: 'tarjeta',
      options: [
        ['tarjeta', 'Tarjeta (cédula, licencia: 85,6 mm)'],
        ['media', 'Media hoja'],
        ['completa', 'Hoja completa'],
      ],
      hint: 'Con «Tarjeta», la cámara pide primero el frente y luego la parte de atrás.',
    },
    { key: 'scale', label: 'Escala %', type: 'range', min: 25, max: 200, step: 5, value: 100 },
    {
      key: 'paper',
      label: 'Papel',
      type: 'select',
      value: 'carta',
      options: [
        ['carta', 'Carta'],
        ['a4', 'A4'],
        ['oficio', 'Oficio'],
      ],
    },
    {
      key: 'layout',
      label: 'Páginas',
      type: 'select',
      value: 'juntas',
      options: [
        ['juntas', 'Todo en la misma hoja si cabe'],
        ['separadas', 'Una hoja por foto'],
      ],
    },
    {
      key: 'format',
      label: 'Formato',
      type: 'select',
      value: 'pdf',
      options: [
        ['pdf', 'PDF'],
        ['jpg', 'JPG'],
      ],
    },
  ].map((f) => fieldEl({ ...f, value: saved?.values?.[f.key] ?? f.value }, values, changed));

  const create = h(
    'button',
    {
      type: 'button',
      class: 'btn primary',
      hidden: true,
      async onclick() {
        create.disabled = true;
        setStatus('Creando el escaneo…');
        try {
          // Let the status paint before the heavy work blocks the page.
          await new Promise((resolve) => setTimeout(resolve, 30));
          const v = { ...values };
          const pictures = pages.map(picture);
          const sheets = layout(
            pictures.map((c) => paperSize(c, v)),
            v,
          );
          out.show(v.format === 'pdf' ? await buildPdf(pictures, sheets, v) : await buildJpgs(pictures, sheets, v));
          setStatus('');
        } catch (error) {
          console.error(error);
          setStatus(error.message, true);
        } finally {
          create.disabled = false;
        }
      },
    },
    'Crear escaneo',
  );

  const takePhoto = h('button', { type: 'button', class: 'btn primary', onclick: startShoot }, 'Tomar foto');
  const cameraNote = h('p', { class: 'status error', hidden: true });
  const skip = h('button', { type: 'button', class: 'btn', hidden: true, onclick: finishShoot }, 'Omitir la parte de atrás');

  root.addEventListener('dragover', (e) => e.preventDefault());
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    add(e.dataTransfer.files);
  });

  root.append(
    h('div', { class: 'result-row' }, takePhoto, skip, h('button', { type: 'button', class: 'btn', onclick: () => gallery.click() }, 'Elegir imágenes'), gallery),
    cameraNote,
    h('p', { class: 'note' }, 'Fotografía cada cara sobre una superficie oscura y con buena luz. Las fotos se procesan en tu dispositivo y no se suben a ningún servidor.'),
    liveCamera.el,
    editor.el,
    grid,
    h('div', { class: 'fields' }, fields),
    create,
    status,
    out.el,
  );

  /** Brings back the photos and the step the user was on before Android closed the app. */
  async function restore() {
    if (!saved?.pages?.length && !saved?.shoot) return;
    setStatus('Recuperando las fotos…');
    const byId = new Map();
    for (const p of saved.pages || []) {
      const file = await store.getFile(p.id);
      if (!alive) return;
      if (!file) continue;
      try {
        byId.set(p.id, await addPage(file, p.id, p));
      } catch {
        // A photo that cannot be read is left out.
      }
    }
    const find = (ids) => (ids || []).map((id) => byId.get(id)).filter(Boolean);
    if (saved.shoot) shoot = { sides: saved.shoot.sides, taken: find(saved.shoot.taken) };
    setStatus(shoot?.taken.length ? `Falta la foto de ${SIDE[shoot.sides[shoot.taken.length]]}.` : '');
    draw();
    drawShoot();
    editQueue = find(saved.editing);
  }

  restore()
    .catch(() => setStatus(''))
    .finally(() => {
      if (!alive) return;
      ready = true;
      if (editQueue.length) editNext();
      else persist();
    });

  checkCamera();

  return () => {
    alive = false;
    document.removeEventListener('visibilitychange', recheck);
    navigator.mediaDevices?.removeEventListener?.('devicechange', recheck);
    liveCamera.stop();
    pages = [];
    out.clear();
  };
}

export default [
  {
    id: 'documento-escanear',
    name: 'Escanear documento',
    desc: 'Fotografía una cédula, licencia o documento por delante y por detrás y crea un escaneo en PDF o JPG.',
    cat: 'documentos',
    render: renderScanner,
    keepsState: true, // saves its own work for Android restarts (see buildScanner)
  },
];
