import { pdfLib, save } from '../lib/pdf.js';
import { base } from '../ui.js';

const ONE = { accept: 'application/pdf,.pdf' };
const PT_PER_MM = 72 / 25.4;
// Paper sizes in points (portrait).
const PAPER = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a5: [419.53, 595.28], a3: [841.89, 1190.55] };
const PAPER_NAME = { a4: 'a4', letter: 'carta', legal: 'oficio', a5: 'a5', a3: 'a3' };
const paperOptions = [
  ['a4', 'A4'],
  ['letter', 'Carta'],
  ['legal', 'Oficio (Legal)'],
  ['a5', 'A5'],
  ['a3', 'A3'],
];

/** Opens a PDF without pdf-lib changing its producer and dates, which the metadata tool must show as they are. */
async function load(file) {
  const { PDFDocument } = await pdfLib();
  try {
    return await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  } catch (error) {
    const reason = /encrypt/i.test(error.message) ? 'está protegido con contraseña' : error.message;
    throw new Error(`No se pudo abrir ${file.name}: ${reason}`);
  }
}

/**
 * Every page of `src` embedded in `doc` as a reader shows it: only its visible area (CropBox) and turned
 * by its rotation, which pdf-lib's embedding ignores. `width` and `height` are as seen.
 */
async function embedAll(doc, src) {
  const pages = src.getPages();
  const boxes = pages.map((page) => {
    const { x, y, width, height } = page.getCropBox();
    return { left: x, bottom: y, right: x + width, top: y + height };
  });
  const embedded = await doc.embedPages(pages, boxes);
  return embedded.map((page, i) => {
    const angle = (((pages[i].getRotation().angle % 360) + 360) % 360) || 0;
    const turned = angle === 90 || angle === 270;
    return { page, angle, width: turned ? page.height : page.width, height: turned ? page.width : page.height };
  });
}

/** Draws a page from embedAll with its lower-left corner, as seen, at (x, y). */
async function place(sheet, { page, angle }, x, y, scale) {
  const { degrees } = await pdfLib();
  const w = page.width * scale;
  const h = page.height * scale;
  // drawPage turns around (x, y): the corner is moved back to where the turned page should start.
  const [ox, oy] = { 0: [x, y], 90: [x, y + w], 180: [x + w, y + h], 270: [x + h, y] }[angle];
  sheet.drawPage(page, { x: ox, y: oy, xScale: scale, yScale: scale, rotate: degrees(-angle) });
}

/** Scale and offset that fit a `w`×`h` box inside a `bw`×`bh` one, centred. */
function fit(w, h, bw, bh) {
  const scale = Math.min(bw / w, bh / h);
  return { scale, dx: (bw - w * scale) / 2, dy: (bh - h * scale) / 2 };
}

/* Metadata */

const INFO = [
  ['Title', 'Título'],
  ['Author', 'Autor'],
  ['Subject', 'Asunto'],
  ['Keywords', 'Palabras clave'],
  ['Creator', 'Programa de origen'],
  ['Producer', 'Generado con'],
  ['CreationDate', 'Creado'],
  ['ModDate', 'Modificado'],
];

function describe(doc, lib) {
  const info = doc.context.lookup(doc.context.trailerInfo.Info);
  const lines = [];
  if (info instanceof lib.PDFDict) {
    for (const [key, label] of INFO) {
      const value = info.get(lib.PDFName.of(key));
      if (!value) continue;
      let text = value.decodeText?.() ?? String(value);
      if (/Date$/.test(key)) {
        const date = value.decodeDate?.();
        if (date && !Number.isNaN(date.getTime())) text = date.toLocaleString('es');
      }
      lines.push(`${label}: ${text}`);
    }
  }
  if (doc.catalog.get(lib.PDFName.of('Metadata'))) lines.push('Tiene además metadatos XMP (pueden repetir los datos anteriores).');
  lines.push(`Páginas: ${doc.getPageCount()}`);
  return lines.join('\n');
}

async function pdfMetadata({ file, v }) {
  const lib = await pdfLib();
  const doc = await load(file);
  const before = describe(doc, lib);
  if (v.mode === 'view') return before;
  // The XMP copy holds the same data again, often with the editing history, and some readers would
  // still show its old values. The object itself goes too: an unreferenced one would still be saved.
  const xmp = doc.catalog.get(lib.PDFName.of('Metadata'));
  doc.catalog.delete(lib.PDFName.of('Metadata'));
  if (xmp instanceof lib.PDFRef) doc.context.delete(xmp);
  if (v.mode === 'clear') {
    const info = doc.context.trailerInfo.Info;
    if (info instanceof lib.PDFRef) doc.context.delete(info);
    doc.context.trailerInfo.Info = undefined;
  } else {
    if (v.title) doc.setTitle(v.title);
    if (v.author) doc.setAuthor(v.author);
    if (v.subject) doc.setSubject(v.subject);
    if (v.keywords) doc.setKeywords(v.keywords.split(',').map((k) => k.trim()).filter(Boolean));
  }
  const result = await save(doc, `${base(file.name)}-${v.mode === 'clear' ? 'sin-metadatos' : 'metadatos'}.pdf`);
  const after = describe(await load(new File([result.blob], result.name)), lib);
  return [`Antes:\n${before}\n\nDespués:\n${after}`, result];
}

/* Several pages per sheet */

/** Order of the pages on the sheets of a booklet folded in half; null is a blank page. */
function bookletOrder(total) {
  const n = Math.ceil(total / 4) * 4;
  const page = (i) => (i < total ? i : null);
  const order = [];
  for (let s = 0; s < n / 4; s++) order.push(page(n - 1 - 2 * s), page(2 * s), page(2 * s + 1), page(n - 2 - 2 * s));
  return order;
}

async function nUp({ file, v, progress }) {
  const { PDFDocument } = await pdfLib();
  const src = await load(file);
  const total = src.getPageCount();
  const booklet = v.layout === 'booklet';
  const perSheet = booklet ? 2 : Number(v.layout);
  const [cols, rows] = { 2: [2, 1], 4: [2, 2], 6: [3, 2], 8: [4, 2], 9: [3, 3], 16: [4, 4] }[perSheet];
  // Two or eight pages side by side fit a landscape sheet; the others, a portrait one.
  let [sw, sh] = PAPER[v.paper];
  if (cols > rows === sw < sh) [sw, sh] = [sh, sw];
  const order = booklet ? bookletOrder(total) : [...Array(total).keys()];
  const doc = await PDFDocument.create();
  const embedded = await embedAll(doc, src);
  const margin = v.margin * PT_PER_MM;
  const cw = (sw - 2 * margin) / cols;
  const ch = (sh - 2 * margin) / rows;
  for (let start = 0; start < order.length; start += perSheet) {
    const sheet = doc.addPage([sw, sh]);
    for (const [k, index] of order.slice(start, start + perSheet).entries()) {
      if (index === null) continue;
      const page = embedded[index];
      const col = k % cols;
      const row = Math.floor(k / cols);
      const { scale, dx, dy } = fit(page.width, page.height, cw, ch);
      await place(sheet, page, margin + col * cw + dx, sh - margin - (row + 1) * ch + dy, scale);
      if (v.border) sheet.drawRectangle({ x: margin + col * cw, y: sh - margin - (row + 1) * ch, width: cw, height: ch, borderWidth: 0.5, borderOpacity: 0.4 });
    }
    progress(Math.min(1, (start + perSheet) / order.length));
  }
  return save(doc, `${base(file.name)}-${booklet ? 'folleto' : `${perSheet}-por-hoja`}.pdf`);
}

/* Paper size and margins */

async function pageSize({ file, v, progress }) {
  const { PDFDocument } = await pdfLib();
  const src = await load(file);
  const total = src.getPageCount();
  const mm = v.mm * PT_PER_MM;
  if (v.mode === 'crop') {
    if (!(v.mm > 0)) throw new Error('Indica cuántos milímetros recortar.');
    for (const page of src.getPages()) {
      const { x, y, width, height } = page.getCropBox();
      if (2 * mm >= Math.min(width, height)) throw new Error('El recorte es más grande que la página.');
      page.setCropBox(x + mm, y + mm, width - 2 * mm, height - 2 * mm);
      page.setMediaBox(x + mm, y + mm, width - 2 * mm, height - 2 * mm);
    }
    return save(src, `${base(file.name)}-recortado.pdf`);
  }
  const doc = await PDFDocument.create();
  const embedded = await embedAll(doc, src);
  for (const [i, page] of embedded.entries()) {
    let w;
    let ht;
    if (v.mode === 'margin') {
      w = page.width + 2 * mm;
      ht = page.height + 2 * mm;
    } else {
      [w, ht] = PAPER[v.paper];
      // Each page keeps its own orientation.
      if (page.width > page.height) [w, ht] = [ht, w];
    }
    const sheet = doc.addPage([w, ht]);
    const { scale, dx, dy } = v.mode === 'margin' ? { scale: 1, dx: 0, dy: 0 } : fit(page.width, page.height, w - 2 * mm, ht - 2 * mm);
    await place(sheet, page, mm + dx, mm + dy, scale);
    progress((i + 1) / total);
  }
  return save(doc, `${base(file.name)}-${v.mode === 'margin' ? 'con-margen' : PAPER_NAME[v.paper]}.pdf`);
}

export default [
  {
    id: 'pdf-metadatos',
    name: 'Metadatos de PDF',
    desc: 'Mira, cambia o borra el autor, el programa, las fechas y el título ocultos en un PDF.',
    cat: 'pdf',
    files: ONE,
    action: 'Aplicar',
    fields: [
      {
        key: 'mode',
        label: 'Qué hacer',
        type: 'select',
        value: 'view',
        options: [
          ['view', 'Solo ver los metadatos'],
          ['clear', 'Borrarlos todos'],
          ['edit', 'Cambiarlos'],
        ],
      },
      { key: 'title', label: 'Título', hint: 'Vacío = se queda igual.', when: (v) => v.mode === 'edit' },
      { key: 'author', label: 'Autor', when: (v) => v.mode === 'edit' },
      { key: 'subject', label: 'Asunto', when: (v) => v.mode === 'edit' },
      { key: 'keywords', label: 'Palabras clave', placeholder: 'separadas, por, comas', when: (v) => v.mode === 'edit' },
    ],
    run: pdfMetadata,
  },
  {
    id: 'pdf-por-hoja',
    name: 'Varias páginas por hoja',
    desc: 'Pon 2, 4 o más páginas en cada hoja, o arma un folleto, para ahorrar papel al imprimir.',
    cat: 'pdf',
    files: ONE,
    action: 'Crear PDF',
    fields: [
      {
        key: 'layout',
        label: 'Páginas por hoja',
        type: 'select',
        value: '2',
        options: [
          ['2', '2 por hoja'],
          ['4', '4 por hoja'],
          ['6', '6 por hoja'],
          ['8', '8 por hoja'],
          ['9', '9 por hoja'],
          ['16', '16 por hoja'],
          ['booklet', 'Folleto (doblar por la mitad)'],
        ],
      },
      { key: 'paper', label: 'Hoja', type: 'select', value: 'a4', options: paperOptions },
      { key: 'margin', label: 'Margen (mm)', type: 'number', min: 0, max: 30, value: 5 },
      { key: 'border', label: 'Borde alrededor de cada página', type: 'checkbox', value: false },
    ],
    note: 'Folleto: imprime a doble cara, volteando por el borde corto, y dobla las hojas por la mitad.',
    run: nUp,
  },
  {
    id: 'pdf-tamano',
    name: 'Tamaño de papel y márgenes de PDF',
    desc: 'Lleva todas las páginas a A4 o Carta, añade margen o recorta los bordes, sin perder la calidad del texto.',
    cat: 'pdf',
    files: ONE,
    action: 'Aplicar',
    fields: [
      {
        key: 'mode',
        label: 'Qué hacer',
        type: 'select',
        value: 'paper',
        options: [
          ['paper', 'Ajustar todas las páginas a un tamaño de papel'],
          ['margin', 'Añadir margen blanco'],
          ['crop', 'Recortar los bordes'],
        ],
      },
      { key: 'paper', label: 'Papel', type: 'select', value: 'a4', options: paperOptions, when: (v) => v.mode === 'paper' },
      { key: 'mm', label: 'Margen o recorte de cada lado (mm)', type: 'number', min: 0, max: 100, step: 'any', value: 0, hint: 'Al ajustar a un papel es el margen alrededor de la página.' },
    ],
    note: 'Al ajustar el tamaño o añadir margen se pierden los enlaces y los campos de formulario.',
    run: pageSize,
  },
];
