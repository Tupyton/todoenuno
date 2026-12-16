import { encode, loadImage, makeCanvas } from '../lib/image.js';
import { pdfLib } from '../lib/pdf.js';
import { base, clamp, h } from '../ui.js';

const MM_PER_INCH = 25.4;
const PT_PER_MM = 72 / MM_PER_INCH;

/* ID photos */

// Width × height of each photo, in millimetres.
const PHOTO_SIZES = {
  '30x40': [30, 40],
  '35x45': [35, 45],
  '40x40': [40, 40],
  '40x50': [40, 50],
  '50x50': [50, 50],
  '51x51': [50.8, 50.8],
};
// Printing sheets, in millimetres.
const SHEETS = { '100x150': [100, 150], a4: [210, 297], letter: [215.9, 279.4] };
const GAP_MM = 2;
const MARGIN_MM = 4;

/** `img` cut to the photo's shape. `focus` (0–100) is where the cut sits vertically, 0 being the top. */
function cutTo(img, ratio, focus) {
  const { naturalWidth: w, naturalHeight: ht } = img;
  const [cw, ch] = w / ht > ratio ? [ht * ratio, ht] : [w, w / ratio];
  return { sx: (w - cw) / 2, sy: ((ht - ch) * focus) / 100, sw: cw, sh: ch };
}

async function idPhotos({ file, v }) {
  const img = await loadImage(file);
  const [pw, ph] = PHOTO_SIZES[v.size];
  const [sw, sh] = SHEETS[v.sheet];
  const fits = (length, photo) => Math.max(0, Math.floor((length - 2 * MARGIN_MM + GAP_MM) / (photo + GAP_MM)));
  const cols = fits(sw, pw);
  const rows = fits(sh, ph);
  if (!cols || !rows) throw new Error('La foto no cabe en esa hoja.');
  const count = clamp(Math.round(v.count) || cols * rows, 1, cols * rows);
  const dpmm = v.dpi / MM_PER_INCH;
  const sheet = makeCanvas(sw * dpmm, sh * dpmm);
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.imageSmoothingQuality = 'high';
  const cut = cutTo(img, pw / ph, v.focus);
  // The photos are centred on the sheet, with a thin grey line to cut along.
  const x0 = (sw - cols * pw - (cols - 1) * GAP_MM) / 2;
  const y0 = MARGIN_MM;
  ctx.strokeStyle = '#bbb';
  ctx.lineWidth = Math.max(1, dpmm * 0.15);
  for (let i = 0; i < count; i++) {
    const x = (x0 + (i % cols) * (pw + GAP_MM)) * dpmm;
    const y = (y0 + Math.floor(i / cols) * (ph + GAP_MM)) * dpmm;
    ctx.drawImage(img, cut.sx, cut.sy, cut.sw, cut.sh, x, y, pw * dpmm, ph * dpmm);
    ctx.strokeRect(x, y, pw * dpmm, ph * dpmm);
  }
  const jpg = await encode(sheet, 'image/jpeg', 0.95);
  const name = `${base(file.name)}-carnet`;
  if (v.format === 'jpg') return { blob: jpg, name: `${name}.jpg` };
  // A PDF with the sheet's real size prints the photos at their exact size.
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  const page = doc.addPage([sw * PT_PER_MM, sh * PT_PER_MM]);
  page.drawImage(await doc.embedJpg(await jpg.arrayBuffer()), { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  return { blob: new Blob([await doc.save()], { type: 'application/pdf' }), name: `${name}.pdf` };
}

/* Split into a grid */

async function splitGrid({ files, v, progress }) {
  const rows = Math.round(v.rows);
  const cols = Math.round(v.cols);
  if (!(rows >= 1 && cols >= 1 && rows * cols <= 100 && rows * cols > 1)) throw new Error('Usa entre 2 y 100 partes en total.');
  const type = v.format;
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[type];
  const results = [];
  for (const [n, file] of files.entries()) {
    const img = await loadImage(file);
    const w = img.naturalWidth / cols;
    const ht = img.naturalHeight / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Edges rounded so the pieces share their borders exactly.
        const x = Math.round(c * w);
        const y = Math.round(r * ht);
        const tile = makeCanvas(Math.round((c + 1) * w) - x, Math.round((r + 1) * ht) - y);
        tile.getContext('2d').drawImage(img, x, y, tile.width, tile.height, 0, 0, tile.width, tile.height);
        const index = r * cols + c + 1;
        results.push({ blob: await encode(tile, type, 0.92), name: `${base(file.name)}-${String(index).padStart(2, '0')}.${extension}` });
      }
    }
    progress((n + 1) / files.length);
  }
  return results;
}

/* SVG */

/** Removes what editors leave in an SVG and the browser does not need. */
function cleanSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error('El archivo no es un SVG válido.');
  // Comments, and the blank lines between tags (not the spaces inside a text or a style sheet).
  const walker = doc.createTreeWalker(svg, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_TEXT);
  const junk = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.COMMENT_NODE || (!node.data.trim() && !node.parentElement.closest('text, style'))) junk.push(node);
  }
  junk.forEach((node) => node.remove());
  svg.querySelectorAll('metadata, title:empty, desc:empty').forEach((el) => el.remove());
  // Elements and attributes of editors such as Inkscape, Sodipodi, Illustrator or Sketch.
  const editor = /^(inkscape|sodipodi|sketch|i|x|xap|xmp|rdf|cc|dc|serif|figma)$/;
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    if (el.prefix && editor.test(el.prefix)) {
      el.remove();
      continue;
    }
    for (const attr of [...el.attributes]) {
      const prefix = attr.name.includes(':') ? attr.name.split(':')[0] : null;
      const xmlns = attr.name.startsWith('xmlns:') ? attr.name.slice(6) : null;
      if ((prefix && prefix !== 'xmlns' && prefix !== 'xlink' && prefix !== 'xml' && editor.test(prefix)) || (xmlns && editor.test(xmlns))) {
        el.removeAttribute(attr.name);
      }
    }
  }
  return new XMLSerializer().serializeToString(svg);
}

/** Natural size of an SVG: its width and height, or its viewBox. */
function svgSize(svg) {
  const number = (value) => (/^[\d.]+(px)?$/.test(value || '') ? parseFloat(value) : 0);
  const box = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const width = number(svg.getAttribute('width')) || box[2] || 300;
  const height = number(svg.getAttribute('height')) || box[3] || (width * (box[3] || 150)) / (box[2] || 300);
  return { width, height };
}

async function svgConvert({ files, v, progress }) {
  const results = [];
  for (const [n, file] of files.entries()) {
    const text = await file.text();
    if (v.format === 'svg') {
      results.push({ blob: new Blob([cleanSvg(text)], { type: 'image/svg+xml' }), name: `${base(file.name)}-limpio.svg` });
    } else {
      const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
      if (svg.nodeName !== 'svg' || svg.querySelector('parsererror')) throw new Error(`${file.name} no es un SVG válido.`);
      const size = svgSize(svg);
      const width = v.width > 0 ? v.width : size.width;
      const height = (width * size.height) / size.width;
      // Explicit sizes, so the browser draws the vector at the wanted resolution instead of scaling pixels.
      if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
      svg.setAttribute('width', width);
      svg.setAttribute('height', height);
      const img = await loadImage(new File([new XMLSerializer().serializeToString(svg)], file.name, { type: 'image/svg+xml' }));
      const canvas = makeCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (v.background) {
        ctx.fillStyle = v.color;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[v.format];
      results.push({ blob: await encode(canvas, v.format, 0.92), name: `${base(file.name)}.${extension}` });
    }
    progress((n + 1) / files.length);
  }
  return results;
}

/* Compare two images */

async function compareImages({ files, v }) {
  if (files.length !== 2) throw new Error('Elige exactamente dos imágenes.');
  const [a, b] = await Promise.all(files.map(loadImage));
  const w = a.naturalWidth;
  const ht = a.naturalHeight;
  const pixels = (img) => {
    const canvas = makeCanvas(w, ht);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, ht);
    return { canvas, data: ctx.getImageData(0, 0, w, ht).data };
  };
  const { canvas: before, data: da } = pixels(a);
  const { canvas: after, data: db } = pixels(b);
  const diff = makeCanvas(w, ht);
  const out = diff.getContext('2d').createImageData(w, ht);
  const threshold = (v.tolerance / 100) * 255;
  let changed = 0;
  for (let i = 0; i < da.length; i += 4) {
    const delta = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
    if (delta > threshold) {
      changed++;
      out.data.set([230, 30, 60, 255], i);
    } else {
      // Unchanged pixels in faded grey, so the changes stand out.
      const grey = 0.299 * da[i] + 0.587 * da[i + 1] + 0.114 * da[i + 2];
      const faded = 255 - (255 - grey) * 0.25;
      out.data.set([faded, faded, faded, 255], i);
    }
  }
  diff.getContext('2d').putImageData(out, 0, 0);

  const slider = h('input', {
    type: 'range',
    min: 0,
    max: 100,
    value: 50,
    'aria-label': 'Deslizador de comparación',
    oninput: () => after.style.setProperty('clip-path', `inset(0 0 0 ${slider.value}%)`),
  });
  after.style.setProperty('clip-path', 'inset(0 0 0 50%)');
  const share = ((changed / (w * ht)) * 100).toLocaleString('es', { maximumFractionDigits: 2 });
  const sameSize = a.naturalWidth === b.naturalWidth && a.naturalHeight === b.naturalHeight;
  const summary = `${share} % de los píxeles cambian.${sameSize ? '' : ' Las imágenes tienen distinto tamaño: la segunda se ajustó a la primera.'}`;
  const view = h('div', { class: 'compare' }, h('div', { class: 'compare-stage', style: `aspect-ratio: ${w} / ${ht}; width: min(100%, ${(70 * w) / ht}vh)` }, before, after), slider, h('p', { class: 'status' }, summary));
  return [view, { blob: await encode(diff, 'image/png'), name: 'diferencias.png' }];
}

const IMAGE_FORMATS = [
  ['image/png', 'PNG'],
  ['image/jpeg', 'JPG'],
  ['image/webp', 'WebP'],
];

export default [
  {
    id: 'imagen-carnet',
    name: 'Fotos tamaño carné',
    desc: 'Recorta una foto a 3×4, pasaporte o visa y arma la hoja lista para imprimir.',
    cat: 'imagen',
    files: { accept: 'image/*' },
    action: 'Crear hoja',
    preview: true,
    fields: [
      {
        key: 'size',
        label: 'Tamaño de la foto',
        type: 'select',
        value: '30x40',
        options: [
          ['30x40', '3 × 4 cm (cédula, carné)'],
          ['35x45', '3,5 × 4,5 cm (visa Schengen, Europa)'],
          ['40x40', '4 × 4 cm'],
          ['40x50', '4 × 5 cm (pasaporte Colombia)'],
          ['50x50', '5 × 5 cm'],
          ['51x51', '2 × 2 in (pasaporte y visa EE. UU.)'],
        ],
      },
      {
        key: 'sheet',
        label: 'Hoja',
        type: 'select',
        value: '100x150',
        options: [
          ['100x150', '10 × 15 cm (foto)'],
          ['a4', 'A4'],
          ['letter', 'Carta'],
        ],
      },
      { key: 'count', label: 'Cantidad de fotos', type: 'number', min: 0, value: 0, hint: '0 = todas las que quepan.' },
      { key: 'focus', label: 'Posición vertical del recorte', type: 'range', min: 0, max: 100, value: 30, hint: '0 = parte de arriba de la foto, 100 = parte de abajo.' },
      {
        key: 'format',
        label: 'Formato',
        type: 'select',
        value: 'jpg',
        options: [
          ['jpg', 'JPG (para laboratorio de fotos)'],
          ['pdf', 'PDF (para imprimir a tamaño real)'],
        ],
      },
      { key: 'dpi', label: 'Resolución', type: 'select', value: '300', options: [['300', '300 ppp'], ['600', '600 ppp']] },
    ],
    note: 'Usa una foto de frente con fondo claro. Si el recorte no queda bien, recórtala antes con «Recortar imagen». Imprime al 100 %, sin ajustar a la página.',
    run: ({ file, v }) => idPhotos({ file, v: { ...v, dpi: Number(v.dpi) } }),
  },
  {
    id: 'imagen-cuadricula',
    name: 'Dividir imagen en cuadrícula',
    desc: 'Corta una imagen en partes iguales para un carrusel o un mosaico de Instagram.',
    cat: 'imagen',
    files: { accept: 'image/*', multiple: true },
    action: 'Dividir',
    preview: true,
    fields: [
      { key: 'rows', label: 'Filas', type: 'number', min: 1, max: 10, value: 1 },
      { key: 'cols', label: 'Columnas', type: 'number', min: 1, max: 10, value: 3 },
      { key: 'format', label: 'Formato', type: 'select', value: 'image/jpeg', options: IMAGE_FORMATS },
    ],
    note: '1 × 3 sirve para un carrusel panorámico; 3 × 3, para un mosaico.',
    run: splitGrid,
  },
  {
    id: 'imagen-svg',
    name: 'SVG a PNG y limpiar SVG',
    desc: 'Exporta un SVG a PNG, JPG o WebP al ancho que quieras, o quítale lo que dejan los editores.',
    cat: 'imagen',
    files: { accept: '.svg,image/svg+xml', multiple: true },
    action: 'Convertir',
    preview: true,
    fields: [
      { key: 'format', label: 'Salida', type: 'select', value: 'image/png', options: [...IMAGE_FORMATS, ['svg', 'SVG limpio']] },
      { key: 'width', label: 'Ancho (px)', type: 'number', min: 0, value: 1024, hint: '0 = tamaño original del SVG.', when: (v) => v.format !== 'svg' },
      { key: 'background', label: 'Fondo de color en vez de transparente', type: 'checkbox', value: false, when: (v) => v.format !== 'svg' },
      { key: 'color', label: 'Color de fondo', type: 'color', value: '#ffffff', when: (v) => v.format !== 'svg' && (v.background || v.format === 'image/jpeg') },
    ],
    run: svgConvert,
  },
  {
    id: 'imagen-comparar',
    name: 'Comparar imágenes',
    desc: 'Antes y después con un deslizador, y las diferencias píxel a píxel marcadas en rojo.',
    cat: 'imagen',
    files: { accept: 'image/*', multiple: true, preview: false },
    action: 'Comparar',
    folder: false,
    fields: [{ key: 'tolerance', label: 'Tolerancia (%)', type: 'range', min: 0, max: 50, value: 4, hint: 'Ignora cambios pequeños, como los de la compresión JPG.' }],
    note: 'Elige dos imágenes: la de antes y la de después.',
    run: compareImages,
  },
];
