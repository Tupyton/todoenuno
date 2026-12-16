import { drawn, encode, loadImage, makeCanvas, outputType, rename } from '../lib/image.js';
import { fieldEl, fileZone, resultView } from '../tool-page.js';
import { clamp, h } from '../ui.js';

const IMAGES = { accept: 'image/*', multiple: true };

const format = (value = 'same') => ({
  key: 'format',
  label: 'Formato de salida',
  type: 'select',
  value,
  options: [
    ['same', 'Igual que el original'],
    ['image/jpeg', 'JPG'],
    ['image/png', 'PNG (sin pérdida, admite transparencia)'],
    ['image/webp', 'WebP (pesa menos, admite transparencia)'],
  ],
});

/** Whether the chosen format loses quality (JPG, WebP), so a quality setting means something. */
const lossy = (v) => v.format === 'image/jpeg' || v.format === 'image/webp' || v.format === 'same';

const quality = (value = 92) => ({
  key: 'quality',
  label: 'Calidad (%)',
  type: 'range',
  min: 1,
  max: 100,
  value,
  // PNG is lossless: there is nothing to set.
  when: lossy,
});

/** JPG has no transparency: what fills the transparent parts of a PNG or WebP. */
const background = { key: 'background', label: 'Fondo para la transparencia', type: 'color', value: '#ffffff', when: (v) => v.format === 'image/jpeg' };

/** Applies `toCanvas(img, file)` to every file and encodes the result. */
async function each(files, v, progress, suffix, toCanvas) {
  const results = [];
  for (const [i, file] of files.entries()) {
    const type = outputType(file, v.format);
    const canvas = await toCanvas(await loadImage(file), file);
    results.push({ blob: await encode(canvas, type, (v.quality ?? 92) / 100, v.background), name: rename(file, suffix, type) });
    progress((i + 1) / files.length);
  }
  return results;
}

/**
 * The highest quality whose file is at most `kb` kilobytes (JPG and WebP), found by halving the range;
 * when even the lowest is bigger, the lowest.
 */
async function underSize(canvas, type, kb, background) {
  let [low, high, best] = [0.02, 1, null];
  for (let step = 0; step < 8; step++) {
    const q = (low + high) / 2;
    const blob = await encode(canvas, type, q, background);
    if (blob.size <= kb * 1024) {
      best = blob;
      low = q;
    } else high = q;
  }
  return best || encode(canvas, type, 0.02, background);
}

/** Draws `img` in a w × ht frame: stretched, fitted with borders, or filling it and cutting the edges. */
function framed(img, w, ht, fit, color) {
  const canvas = makeCanvas(w, ht);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  const [iw, ih] = [img.naturalWidth, img.naturalHeight];
  if (fit === 'stretch') {
    ctx.drawImage(img, 0, 0, w, ht);
    return canvas;
  }
  const scale = fit === 'fill' ? Math.max(w / iw, ht / ih) : Math.min(w / iw, ht / ih);
  if (fit === 'fit' && color !== 'transparent') {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, ht);
  }
  ctx.drawImage(img, (w - iw * scale) / 2, (ht - ih * scale) / 2, iw * scale, ih * scale);
  return canvas;
}

/** Turned by any angle: the canvas grows to hold the corners, filled with `color` or left transparent. */
function rotated(img, angle, flipH, flipV, color = 'transparent') {
  const { naturalWidth: w, naturalHeight: ht } = img;
  const rad = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(rad)), Math.abs(Math.sin(rad))];
  const canvas = makeCanvas(Math.round(w * cos + ht * sin), Math.round(w * sin + ht * cos));
  const ctx = canvas.getContext('2d');
  if (color !== 'transparent' && angle % 90 !== 0) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rad);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(img, -w / 2, -ht / 2);
  return canvas;
}

const FONTS = { sans: 'system-ui, sans-serif', serif: 'Georgia, serif', mono: 'ui-monospace, monospace', hand: '"Comic Sans MS", "Segoe Print", cursive' };

function watermarked(img, v) {
  const canvas = drawn(img);
  const ctx = canvas.getContext('2d');
  const { width: w, height: ht } = canvas;
  const size = Math.max(10, (w * v.size) / 100);
  ctx.font = `${v.bold ? 700 : 400} ${size}px ${FONTS[v.font] || FONTS.sans}`;
  ctx.fillStyle = v.color;
  ctx.globalAlpha = v.opacity / 100;
  ctx.textBaseline = 'middle';
  // A soft shadow keeps the text readable on light and dark parts alike.
  if (v.shadow) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
    ctx.shadowBlur = size / 6;
    ctx.shadowOffsetY = size / 20;
  }
  const draw = (x, y) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((-(v.angle || 0) * Math.PI) / 180);
    ctx.fillText(v.text, 0, 0);
    ctx.restore();
  };
  if (v.position === 'tile') {
    ctx.textAlign = 'center';
    ctx.translate(w / 2, ht / 2);
    ctx.rotate(-Math.PI / 6);
    const stepX = ctx.measureText(v.text).width + size * 2;
    const reach = Math.hypot(w, ht);
    for (let y = -reach; y < reach; y += size * 3) {
      for (let x = -reach; x < reach; x += stepX) ctx.fillText(v.text, x, y);
    }
    return canvas;
  }
  const pad = (Math.min(w, ht) * (v.margin ?? 3)) / 100 + size / 2;
  const [x, y, align] = {
    center: [w / 2, ht / 2, 'center'],
    tl: [pad, pad, 'left'],
    tc: [w / 2, pad, 'center'],
    tr: [w - pad, pad, 'right'],
    bl: [pad, ht - pad, 'left'],
    bc: [w / 2, ht - pad, 'center'],
    br: [w - pad, ht - pad, 'right'],
  }[v.position];
  ctx.textAlign = align;
  draw(x, y);
  return canvas;
}

async function joined(files, v) {
  if (files.length < 2) throw new Error('Selecciona al menos dos imágenes.');
  const images = await Promise.all(files.map(loadImage));
  const vertical = v.direction === 'vertical';
  const along = (i) => (vertical ? i.naturalHeight : i.naturalWidth);
  const across = (i) => (vertical ? i.naturalWidth : i.naturalHeight);
  // "same": every image scaled to the largest cross size so the edges line up; otherwise kept as they
  // are and lined up at the start, middle or end.
  const cross = Math.max(...images.map(across));
  const sizes = images.map((i) => {
    const scale = v.align === 'same' ? cross / across(i) : 1;
    return [Math.round(i.naturalWidth * scale), Math.round(i.naturalHeight * scale)];
  });
  const main = sizes.reduce((sum, [w, ht]) => sum + (vertical ? ht : w), 0) + v.gap * (images.length - 1) + v.border * 2;
  const side = cross + v.border * 2;
  const canvas = makeCanvas(vertical ? side : main, vertical ? main : side);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = v.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let offset = v.border;
  images.forEach((img, i) => {
    const [w, ht] = sizes[i];
    const free = cross - (vertical ? w : ht);
    const shift = v.border + (v.align === 'end' ? free : v.align === 'center' ? free / 2 : 0);
    ctx.drawImage(img, vertical ? shift : offset, vertical ? offset : shift, w, ht);
    offset += (vertical ? ht : w) + v.gap;
  });
  const type = v.format === 'image/jpeg' || v.format === 'image/webp' ? v.format : 'image/png';
  return { blob: await encode(canvas, type, 0.92, v.background), name: `imagenes-unidas.${type.split('/')[1].replace('jpeg', 'jpg')}` };
}

const FAVICONS = [
  [16, 'favicon-16x16.png'],
  [32, 'favicon-32x32.png'],
  [48, 'favicon-48x48.png'],
  [180, 'apple-touch-icon.png'],
  [192, 'android-chrome-192x192.png'],
  [512, 'android-chrome-512x512.png'],
];

/** A .ico holding PNG pictures (every browser and Windows since Vista read them). */
async function ico(pngs) {
  const header = new DataView(new ArrayBuffer(6 + pngs.length * 16));
  header.setUint16(2, 1, true); // icon
  header.setUint16(4, pngs.length, true);
  const datas = await Promise.all(pngs.map(([, blob]) => blob.arrayBuffer()));
  let offset = header.byteLength;
  pngs.forEach(([size], i) => {
    const at = 6 + i * 16;
    header.setUint8(at, size >= 256 ? 0 : size);
    header.setUint8(at + 1, size >= 256 ? 0 : size);
    header.setUint16(at + 4, 1, true);
    header.setUint16(at + 6, 32, true);
    header.setUint32(at + 8, datas[i].byteLength, true);
    header.setUint32(at + 12, offset, true);
    offset += datas[i].byteLength;
  });
  return new Blob([header, ...datas], { type: 'image/x-icon' });
}

async function favicons(file, v) {
  const img = await loadImage(file);
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  const icon = async (size) => {
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (v.transparent === false || v.shape !== 'square') {
      ctx.beginPath();
      if (v.shape === 'circle') ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
      else ctx.roundRect(0, 0, size, size, v.shape === 'rounded' ? size * 0.2 : 0);
      ctx.clip();
    }
    if (!v.transparent) {
      ctx.fillStyle = v.color;
      ctx.fillRect(0, 0, size, size);
    }
    const inset = (size * (v.padding || 0)) / 100;
    ctx.drawImage(img, sx, sy, side, side, inset, inset, size - inset * 2, size - inset * 2);
    return encode(canvas, 'image/png');
  };
  const files = await Promise.all(FAVICONS.map(async ([size, name]) => ({ blob: await icon(size), name })));
  const small = await Promise.all([16, 32, 48].map(async (size) => [size, await icon(size)]));
  files.unshift({ blob: await ico(small), name: 'favicon.ico' });
  const manifest = {
    name: v.name || 'Mi sitio',
    icons: [192, 512].map((size) => ({ src: `/android-chrome-${size}x${size}.png`, sizes: `${size}x${size}`, type: 'image/png' })),
    theme_color: v.color,
    background_color: v.color,
    display: 'standalone',
  };
  files.push({ blob: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/manifest+json' }), name: 'site.webmanifest' });
  const html = [
    '<link rel="icon" href="/favicon.ico" sizes="48x48">',
    '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<link rel="manifest" href="/site.webmanifest">',
  ].join('\n');
  return [...files, `Pega esto en el <head> de tu página:\n\n${html}`];
}

const CROP_RATIOS = [
  ['free', 'Libre'],
  ['original', 'La de la foto'],
  ['1:1', 'Cuadrada 1:1'],
  ['4:5', 'Vertical 4:5 (Instagram)'],
  ['3:4', 'Vertical 3:4'],
  ['9:16', 'Vertical 9:16 (historias)'],
  ['2:3', 'Vertical 2:3'],
  ['4:3', 'Horizontal 4:3'],
  ['3:2', 'Horizontal 3:2'],
  ['16:9', 'Horizontal 16:9'],
];

/**
 * Crop by hand: the selection starts as the biggest area with the chosen shape; drag inside it to move
 * it, from a corner to resize it, or anywhere else to draw a new one.
 */
function renderCrop(root, keep) {
  let img = null;
  let file = null;
  let selection = null;
  let drag = null; // { mode: 'move' | 'new' | corner index, start, from }
  const canvas = h('canvas', { class: 'crop', hidden: true });
  const ctx = canvas.getContext('2d');
  const status = h('p', { class: 'status', role: 'status' });
  const out = resultView();
  const values = {};
  const ratioField = fieldEl({ key: 'ratio', label: 'Proporción', type: 'select', value: 'free', options: CROP_RATIOS }, values, () => {
    selection = biggest();
    paint();
    save();
  });
  const formatField = fieldEl(format(), values, () => (qualityField.hidden = !lossy(values)));
  const qualityField = fieldEl(quality(), values, () => {});
  const settings = h('div', { class: 'fields' }, ratioField, formatField, qualityField);

  /** Width / height of the chosen shape, or null when free. */
  function ratio() {
    if (values.ratio === 'free' || !img) return null;
    if (values.ratio === 'original') return img.naturalWidth / img.naturalHeight;
    const [a, b] = values.ratio.split(':').map(Number);
    return a / b;
  }

  /** The largest area of the chosen shape, centred (the whole picture when free). */
  function biggest() {
    const r = ratio();
    const [W, H] = [canvas.width, canvas.height];
    if (!r) return { x: 0, y: 0, w: W, ht: H };
    const w = Math.min(W, H * r);
    const ht = w / r;
    return { x: Math.round((W - w) / 2), y: Math.round((H - ht) / 2), w: Math.round(w), ht: Math.round(ht) };
  }

  const handle = () => Math.max(12, canvas.width / 40);
  const corners = ({ x, y, w, ht }) => [
    [x, y],
    [x + w, y],
    [x, y + ht],
    [x + w, y + ht],
  ];

  function paint() {
    ctx.drawImage(img, 0, 0);
    if (!selection) return;
    const { x, y, w, ht } = selection;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, canvas.width, canvas.height);
    ctx.rect(x, y, w, ht);
    ctx.fill('evenodd');
    const line = Math.max(1, canvas.width / 500);
    // Thirds, as cameras show them, to place the subject.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = line;
    ctx.beginPath();
    for (const f of [1 / 3, 2 / 3]) {
      ctx.moveTo(x + w * f, y);
      ctx.lineTo(x + w * f, y + ht);
      ctx.moveTo(x, y + ht * f);
      ctx.lineTo(x + w, y + ht * f);
    }
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = line * 2;
    ctx.strokeRect(x, y, w, ht);
    ctx.fillStyle = '#fff';
    const size = handle();
    for (const [cx, cy] of corners(selection)) ctx.fillRect(cx - size / 2, cy - size / 2, size, size);
    status.textContent = `Selección: ${w} × ${ht} px. Arrastra dentro para moverla o desde una esquina para cambiar su tamaño.`;
  }

  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return [
      clamp(((event.clientX - rect.left) * canvas.width) / rect.width, 0, canvas.width),
      clamp(((event.clientY - rect.top) * canvas.height) / rect.height, 0, canvas.height),
    ];
  }

  /** A box from a fixed corner to `p`, with the chosen shape and inside the picture. */
  function boxFrom([ax, ay], [px, py]) {
    let w = Math.abs(px - ax);
    let ht = Math.abs(py - ay);
    const r = ratio();
    if (r) {
      if (w / r > ht) ht = w / r;
      else w = ht * r;
      const maxW = px >= ax ? canvas.width - ax : ax;
      const maxH = py >= ay ? canvas.height - ay : ay;
      const fit = Math.min(1, maxW / w, maxH / ht);
      w *= fit;
      ht *= fit;
    }
    const x = px >= ax ? ax : ax - w;
    const y = py >= ay ? ay : ay - ht;
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), ht: Math.round(ht) };
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (!img) return;
    canvas.setPointerCapture(event.pointerId);
    const p = point(event);
    const near = selection && corners(selection).findIndex(([cx, cy]) => Math.hypot(cx - p[0], cy - p[1]) < handle() * 1.5);
    if (selection && near >= 0) {
      // The opposite corner stays where it is.
      drag = { mode: 'resize', anchor: corners(selection)[3 - near] };
    } else if (selection && p[0] > selection.x && p[0] < selection.x + selection.w && p[1] > selection.y && p[1] < selection.y + selection.ht) {
      drag = { mode: 'move', start: p, from: { ...selection } };
    } else drag = { mode: 'new', anchor: p };
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const p = point(event);
    if (drag.mode === 'move') {
      const { from } = drag;
      selection = {
        ...from,
        x: Math.round(clamp(from.x + p[0] - drag.start[0], 0, canvas.width - from.w)),
        y: Math.round(clamp(from.y + p[1] - drag.start[1], 0, canvas.height - from.ht)),
      };
    } else selection = boxFrom(drag.anchor, p);
    paint();
  });
  const save = () => keep?.save({ selection, ratio: values.ratio });
  canvas.addEventListener('pointerup', () => {
    drag = null;
    if (selection && (selection.w < 2 || selection.ht < 2)) selection = biggest();
    paint();
    save();
  });
  // The marked area comes back with the picture after Android restarts the app.
  keep?.onRestore((saved) => {
    if (!img || !saved?.selection) return;
    selection = saved.selection;
    paint();
  });

  const zone = fileZone({ accept: 'image/*', preview: false }, async (files) => {
    file = files[0] || null;
    selection = null;
    out.clear();
    canvas.hidden = true;
    status.classList.remove('error');
    status.textContent = '';
    if (!file) return;
    try {
      img = await loadImage(file);
    } catch (error) {
      status.classList.add('error');
      status.textContent = error.message;
      return;
    }
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.hidden = false;
    selection = biggest();
    paint();
  });

  const button = h(
    'button',
    {
      type: 'button',
      class: 'btn primary',
      async onclick() {
        if (!selection || selection.w < 1 || selection.ht < 1) {
          status.textContent = 'Elige una imagen primero.';
          return;
        }
        const { x, y, w, ht } = selection;
        const cropped = makeCanvas(w, ht);
        cropped.getContext('2d').drawImage(img, x, y, w, ht, 0, 0, w, ht);
        const type = outputType(file, values.format);
        out.show({ blob: await encode(cropped, type, (values.quality ?? 92) / 100), name: rename(file, 'recorte', type) });
      },
    },
    'Recortar',
  );

  root.append(zone.el, settings, canvas, status, button, out.el);
  return () => {
    out.clear();
    zone.destroy();
  };
}

/** CSS filters of the "Estilo" choices of Filtros de imagen. */
const PRESETS = {
  bn: 'grayscale(100%)',
  'bn-contraste': 'grayscale(100%) contrast(140%)',
  sepia: 'sepia(90%)',
  vintage: 'sepia(45%) contrast(90%) brightness(105%) saturate(80%)',
  calido: 'sepia(25%) saturate(130%) hue-rotate(-10deg)',
  frio: 'saturate(90%) hue-rotate(15deg) brightness(102%)',
  vivo: 'saturate(170%) contrast(110%)',
  suave: 'contrast(85%) brightness(108%) saturate(85%)',
  dramatico: 'contrast(150%) saturate(120%) brightness(90%)',
  negativo: 'invert(100%)',
};

/** A "Restablecer" button that puts the given fields back to these values ({ key: value }). */
function resetPanel(defaults) {
  return ({ control }) => {
    const entries = Object.entries(defaults).map(([key, value]) => [control(key), value]).filter(([input]) => input);
    return h(
      'div',
      { class: 'panel-actions' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          onclick() {
            for (const [input, value] of entries) {
              input.value = String(value);
              input.dispatchEvent(new Event('input', { bubbles: true }));
            }
          },
        },
        'Restablecer ajustes',
      ),
    );
  };
}

const image = (tool) => ({ cat: 'imagen', files: IMAGES, ...tool });

export default [
  image({
    id: 'imagen-convertir',
    name: 'Convertir imagen',
    desc: 'Pasa imágenes a JPG, PNG o WebP.',
    action: 'Convertir',
    preview: true,
    fields: [format('image/jpeg'), quality(), background],
    run: ({ files, v, progress }) => each(files, v, progress, 'convertida', (img) => drawn(img)),
  }),
  image({
    id: 'imagen-comprimir',
    name: 'Comprimir imagen',
    desc: 'Reduce el peso por calidad o hasta un tamaño en KB.',
    action: 'Comprimir',
    preview: true,
    fields: [
      {
        key: 'mode', group: 'Compresión',
        label: 'Cómo comprimir',
        type: 'select',
        value: 'quality',
        options: [
          ['quality', 'Elegir la calidad'],
          ['size', 'Que pese como máximo…'],
        ],
      },
      { ...quality(70), when: (v) => v.mode !== 'size' && lossy(v) },
      { key: 'kb', group: 'Compresión', label: 'Peso máximo (KB)', type: 'number', min: 5, value: 200, when: (v) => v.mode === 'size' },
      {
        ...format('image/jpeg'),
        options: [
          ['same', 'Igual que el original'],
          ['image/jpeg', 'JPG'],
          ['image/webp', 'WebP (pesa menos)'],
          ['image/png', 'PNG (solo reduce si se achica)'],
        ],
      },
      { key: 'maxSide', group: 'Compresión', label: 'Lado máximo (px)', type: 'number', min: 0, value: 0, hint: '0 = mismo tamaño. Achicar es lo que más reduce el peso.' },
      background,
    ],
    run: async ({ files, v, progress }) => {
      if (v.mode !== 'size') {
        return each(files, v, progress, 'comprimida', (img) => {
          const scale = v.maxSide > 0 ? Math.min(1, v.maxSide / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
          return drawn(img, img.naturalWidth * scale, img.naturalHeight * scale);
        });
      }
      if (!(v.kb > 0)) throw new Error('Indica el peso máximo en KB.');
      const results = [];
      for (const [i, file] of files.entries()) {
        const img = await loadImage(file);
        // PNG has no quality to lower: a size goal means JPG unless WebP was chosen.
        const type = outputType(file, v.format) === 'image/webp' ? 'image/webp' : 'image/jpeg';
        const scale = v.maxSide > 0 ? Math.min(1, v.maxSide / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
        const blob = await underSize(drawn(img, img.naturalWidth * scale, img.naturalHeight * scale), type, v.kb, v.background);
        results.push({ blob, name: rename(file, 'comprimida', type) });
        progress((i + 1) / files.length);
      }
      return results;
    },
  }),
  image({
    id: 'imagen-redimensionar',
    name: 'Redimensionar imagen',
    desc: 'Cambia el tamaño en píxeles o en porcentaje.',
    action: 'Redimensionar',
    preview: true,
    fields: [
      {
        key: 'unit', group: 'Tamaño',
        label: 'Medida',
        type: 'select',
        value: 'px',
        options: [
          ['px', 'Píxeles'],
          ['percent', 'Porcentaje'],
        ],
      },
      { key: 'percent', group: 'Tamaño', label: 'Porcentaje (%)', type: 'number', min: 1, max: 1000, value: 50, when: (v) => v.unit === 'percent' },
      { key: 'width', group: 'Tamaño', label: 'Ancho (px)', type: 'number', min: 0, value: 1280, when: (v) => v.unit !== 'percent' },
      { key: 'height', group: 'Tamaño', label: 'Alto (px)', type: 'number', min: 0, value: 0, hint: '0 = proporcional al otro lado.', when: (v) => v.unit !== 'percent' },
      {
        key: 'fit', group: 'Tamaño',
        label: 'Si cambia la proporción',
        type: 'select',
        value: 'fit',
        options: [
          ['fit', 'Encajar con bordes'],
          ['fill', 'Llenar recortando los bordes'],
          ['stretch', 'Estirar'],
        ],
        when: (v) => v.unit !== 'percent' && v.width > 0 && v.height > 0,
      },
      { key: 'frame', group: 'Tamaño', label: 'Color de los bordes', type: 'color', value: '#ffffff', when: (v) => v.unit !== 'percent' && v.width > 0 && v.height > 0 && v.fit === 'fit' },
      format(),
      quality(),
    ],
    run: ({ files, v, progress }) => {
      if (v.unit === 'percent' && !(v.percent > 0)) throw new Error('Indica el porcentaje.');
      if (v.unit !== 'percent' && !(v.width > 0) && !(v.height > 0)) throw new Error('Indica el ancho, el alto o ambos.');
      return each(files, v, progress, 'redimensionada', (img) => {
        const ratio = img.naturalWidth / img.naturalHeight;
        if (v.unit === 'percent') return drawn(img, (img.naturalWidth * v.percent) / 100, (img.naturalHeight * v.percent) / 100);
        if (v.width > 0 && v.height > 0) return framed(img, v.width, v.height, v.fit, v.frame);
        return drawn(img, v.width > 0 ? v.width : v.height * ratio, v.height > 0 ? v.height : v.width / ratio);
      });
    },
  }),
  { id: 'imagen-recortar', name: 'Recortar imagen', desc: 'Marca un área con el ratón y recórtala.', cat: 'imagen', render: renderCrop },
  image({
    id: 'imagen-rotar',
    name: 'Rotar y voltear imagen',
    desc: 'Gira a cualquier ángulo y aplica espejo.',
    action: 'Aplicar',
    preview: true,
    fields: [
      {
        key: 'angle',
        label: 'Rotación',
        type: 'select',
        value: '90',
        options: [
          ['0', 'Sin rotar'],
          ['90', '90° a la derecha'],
          ['180', '180°'],
          ['270', '90° a la izquierda'],
          ['custom', 'Otro ángulo…'],
        ],
      },
      { key: 'degrees', label: 'Ángulo (°, a la derecha)', type: 'number', min: -360, max: 360, step: 0.5, value: 5, when: (v) => v.angle === 'custom' },
      { key: 'corners', label: 'Esquinas que quedan', type: 'color', value: '#ffffff', when: (v) => v.angle === 'custom', hint: 'En PNG y WebP quedan transparentes.' },
      { key: 'flipH', label: 'Espejo horizontal', type: 'checkbox' },
      { key: 'flipV', label: 'Espejo vertical', type: 'checkbox' },
      format(),
      quality(),
    ],
    run: ({ files, v, progress }) =>
      each(files, v, progress, 'rotada', (img, file) => {
        const angle = v.angle === 'custom' ? Number(v.degrees) || 0 : Number(v.angle);
        const opaque = outputType(file, v.format) === 'image/jpeg';
        return rotated(img, angle, v.flipH, v.flipV, opaque ? v.corners : 'transparent');
      }),
  }),
  image({
    id: 'imagen-filtros',
    name: 'Filtros de imagen',
    desc: 'Estilos listos y ajustes de brillo, contraste, color y desenfoque.',
    action: 'Aplicar filtros',
    preview: true,
    fields: [
      {
        key: 'preset', group: 'Estilo',
        label: 'Estilo',
        type: 'select',
        value: '',
        options: [
          ['', 'Ninguno'],
          ['bn', 'Blanco y negro'],
          ['bn-contraste', 'Blanco y negro con contraste'],
          ['sepia', 'Sepia'],
          ['vintage', 'Antiguo'],
          ['calido', 'Cálido'],
          ['frio', 'Frío'],
          ['vivo', 'Colores vivos'],
          ['suave', 'Suave'],
          ['dramatico', 'Dramático'],
          ['negativo', 'Negativo'],
        ],
        hint: 'Los ajustes de abajo se suman al estilo.',
      },
      { key: 'brightness', group: 'Ajustes', label: 'Brillo (%)', type: 'range', min: 0, max: 200, value: 100 },
      { key: 'contrast', group: 'Ajustes', label: 'Contraste (%)', type: 'range', min: 0, max: 200, value: 100 },
      { key: 'saturate', group: 'Ajustes', label: 'Saturación (%)', type: 'range', min: 0, max: 300, value: 100 },
      { key: 'hue', group: 'Ajustes', label: 'Tono (°)', type: 'range', min: 0, max: 360, value: 0 },
      { key: 'grayscale', more: true, label: 'Escala de grises (%)', type: 'range', min: 0, max: 100, value: 0 },
      { key: 'sepia', more: true, label: 'Sepia (%)', type: 'range', min: 0, max: 100, value: 0 },
      { key: 'invert', more: true, label: 'Invertir (%)', type: 'range', min: 0, max: 100, value: 0 },
      { key: 'blur', more: true, label: 'Desenfoque (px)', type: 'range', min: 0, max: 40, value: 0 },
      format(),
      quality(),
    ],
    panel: resetPanel({ preset: '', brightness: 100, contrast: 100, saturate: 100, hue: 0, grayscale: 0, sepia: 0, invert: 0, blur: 0 }),
    run: ({ files, v, progress }) => {
      const filter =
        `${PRESETS[v.preset] || ''} grayscale(${v.grayscale}%) sepia(${v.sepia}%) invert(${v.invert}%) blur(${v.blur}px) ` +
        `brightness(${v.brightness}%) contrast(${v.contrast}%) saturate(${v.saturate}%) hue-rotate(${v.hue}deg)`;
      return each(files, v, progress, 'filtro', (img) => drawn(img, undefined, undefined, filter.trim()));
    },
  }),
  image({
    id: 'imagen-marca-agua',
    name: 'Marca de agua en imagen',
    desc: 'Añade un texto sobre tus imágenes, en una esquina o en mosaico.',
    action: 'Añadir marca',
    preview: true,
    fields: [
      { key: 'text', group: 'Texto', label: 'Texto', value: '© Mi marca' },
      {
        key: 'position', group: 'Posición',
        label: 'Posición',
        type: 'select',
        value: 'br',
        options: [
          ['tl', 'Arriba izquierda'],
          ['tc', 'Arriba centro'],
          ['tr', 'Arriba derecha'],
          ['center', 'Centro'],
          ['bl', 'Abajo izquierda'],
          ['bc', 'Abajo centro'],
          ['br', 'Abajo derecha'],
          ['tile', 'Mosaico (toda la imagen)'],
        ],
      },
      { key: 'size', group: 'Aspecto', label: 'Tamaño (% del ancho)', type: 'range', min: 1, max: 20, value: 4 },
      { key: 'opacity', group: 'Aspecto', label: 'Opacidad (%)', type: 'range', min: 5, max: 100, value: 50 },
      { key: 'color', group: 'Aspecto', label: 'Color', type: 'color', value: '#ffffff' },
      {
        key: 'font', group: 'Texto',
        label: 'Letra',
        type: 'select',
        value: 'sans',
        options: [
          ['sans', 'Sin remates'],
          ['serif', 'Con remates'],
          ['mono', 'Monoespaciada'],
          ['hand', 'Manuscrita'],
        ],
      },
      { key: 'bold', group: 'Texto', label: 'Negrita', type: 'checkbox', value: true },
      { key: 'shadow', group: 'Aspecto', label: 'Sombra (se lee sobre fondos claros)', type: 'checkbox', value: true },
      { key: 'angle', group: 'Posición', label: 'Giro (°)', type: 'range', min: -45, max: 45, value: 0, when: (v) => v.position !== 'tile' },
      { key: 'margin', group: 'Posición', label: 'Margen (%)', type: 'range', min: 0, max: 20, value: 3, when: (v) => v.position !== 'tile' && v.position !== 'center' },
      format(),
      quality(),
    ],
    run: ({ files, v, progress }) => {
      if (!v.text.trim()) throw new Error('Escribe el texto de la marca de agua.');
      return each(files, v, progress, 'marca', (img) => watermarked(img, v));
    },
  }),
  image({
    id: 'imagen-esquinas',
    name: 'Redondear esquinas',
    desc: 'Esquinas redondeadas, círculo o elipse, con borde opcional.',
    action: 'Redondear',
    preview: true,
    fields: [
      {
        key: 'shape', group: 'Forma',
        label: 'Forma',
        type: 'select',
        value: 'rounded',
        options: [
          ['rounded', 'Esquinas redondeadas'],
          ['circle', 'Círculo (recorta al centro)'],
          ['ellipse', 'Elipse'],
        ],
      },
      { key: 'radius', group: 'Forma', label: 'Radio (% del lado menor)', type: 'range', min: 1, max: 50, value: 12, when: (v) => v.shape === 'rounded' },
      { key: 'border', group: 'Borde', label: 'Borde (px)', type: 'number', min: 0, max: 200, value: 0 },
      { key: 'borderColor', group: 'Borde', label: 'Color del borde', type: 'color', value: '#ffffff', when: (v) => v.border > 0 },
      {
        key: 'format',
        label: 'Formato de salida',
        type: 'select',
        value: 'image/png',
        options: [
          ['image/png', 'PNG'],
          ['image/webp', 'WebP (pesa menos)'],
        ],
      },
    ],
    run: ({ files, v, progress }) =>
      each(files, { ...v, quality: 92 }, progress, 'redondeada', (img) => {
        const [iw, ih] = [img.naturalWidth, img.naturalHeight];
        const side = Math.min(iw, ih);
        const [w, ht] = v.shape === 'circle' ? [side, side] : [iw, ih];
        const canvas = makeCanvas(w, ht);
        const ctx = canvas.getContext('2d');
        const outline = () => {
          ctx.beginPath();
          const b = v.border / 2;
          if (v.shape === 'rounded') ctx.roundRect(b, b, w - v.border, ht - v.border, Math.max(0, (side * v.radius) / 100 - b));
          else ctx.ellipse(w / 2, ht / 2, w / 2 - b, ht / 2 - b, 0, 0, Math.PI * 2);
        };
        outline();
        ctx.save();
        ctx.clip();
        ctx.drawImage(img, (iw - w) / -2, (ih - ht) / -2);
        ctx.restore();
        if (v.border > 0) {
          outline();
          ctx.lineWidth = v.border;
          ctx.strokeStyle = v.borderColor;
          ctx.stroke();
        }
        return canvas;
      }),
  }),
  image({
    id: 'imagen-unir',
    name: 'Unir imágenes',
    desc: 'Combina varias imágenes en una, en vertical u horizontal.',
    action: 'Unir',
    preview: 'all',
    fields: [
      {
        key: 'direction', group: 'Disposición',
        label: 'Dirección',
        type: 'select',
        value: 'vertical',
        options: [
          ['vertical', 'Vertical (una debajo de otra)'],
          ['horizontal', 'Horizontal (una al lado de otra)'],
        ],
      },
      {
        key: 'align', group: 'Disposición',
        label: 'Si tienen distinto tamaño',
        type: 'select',
        value: 'same',
        options: [
          ['same', 'Igualar el tamaño'],
          ['start', 'Mantenerlo, alineadas al inicio'],
          ['center', 'Mantenerlo, centradas'],
          ['end', 'Mantenerlo, alineadas al final'],
        ],
      },
      { key: 'gap', group: 'Separación y fondo', label: 'Separación (px)', type: 'number', min: 0, value: 0 },
      { key: 'border', group: 'Separación y fondo', label: 'Marco exterior (px)', type: 'number', min: 0, value: 0 },
      { key: 'background', group: 'Separación y fondo', label: 'Color de fondo y separación', type: 'color', value: '#ffffff' },
      {
        key: 'format',
        label: 'Formato de salida',
        type: 'select',
        value: 'image/png',
        options: [
          ['image/png', 'PNG'],
          ['image/jpeg', 'JPG (pesa menos)'],
          ['image/webp', 'WebP (pesa menos)'],
        ],
      },
    ],
    run: ({ files, v }) => joined(files, v),
  }),
  image({
    id: 'imagen-favicons',
    name: 'Generar favicons',
    desc: 'Crea favicon.ico, los iconos PNG y el manifiesto de un sitio web.',
    files: { accept: 'image/*' },
    action: 'Generar',
    preview: true,
    fields: [
      { key: 'name', label: 'Nombre del sitio', value: '', placeholder: 'Mi sitio', hint: 'Para site.webmanifest.' },
      {
        key: 'shape', group: 'Aspecto',
        label: 'Forma',
        type: 'select',
        value: 'square',
        options: [
          ['square', 'Cuadrada'],
          ['rounded', 'Redondeada'],
          ['circle', 'Círculo'],
        ],
      },
      { key: 'padding', group: 'Aspecto', label: 'Margen interior (%)', type: 'range', min: 0, max: 30, value: 0 },
      { key: 'transparent', group: 'Aspecto', label: 'Fondo transparente', type: 'checkbox', value: true },
      { key: 'color', group: 'Aspecto', label: 'Color de fondo y del tema', type: 'color', value: '#ffffff' },
    ],
    note: 'Si la imagen no es cuadrada, se recorta al centro.',
    run: ({ file, v }) => favicons(file, v),
  }),
];
