import { encode, loadImage, drawn } from '../lib/image.js';
import { eachPage, open, parseRanges, pdfLib, renderPage, save, subset } from '../lib/pdf.js';
import { DESKTOP } from '../env.js';
import { componentJob, ensureComponents, renamed } from '../lib/components.js';
import { base } from '../ui.js';

const ONE = { accept: 'application/pdf,.pdf' };
const MANY = { ...ONE, multiple: true };

const HOW = 'Tócalas en la vista previa o escribe sus números separados por comas. Un guion une varias seguidas: 2-5 son las páginas 2, 3, 4 y 5.';

/** "y" before the last item: ["a", "b", "c"] → "a, b y c". */
const listing = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} y ${items.at(-1)}` : items[0] || '');

/**
 * Pages written as "1-3, 5" said in words, or why they cannot be read. `files`: each part separated by
 * commas is a file of its own (Dividir).
 */
export function pagesInWords(text, { files = false, empty = '' } = {}) {
  const parts = String(text || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return empty;
  const words = [];
  let count = 0;
  for (const part of parts) {
    const m = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) return `No se entiende «${part}». Escribe solo números de página separados por comas; un guion une varias seguidas, por ejemplo 2-5.`;
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    count += Math.abs(b - a) + 1;
    words.push(a === b ? `la página ${a}` : Math.abs(b - a) === 1 ? `las páginas ${a} y ${b}` : `las páginas ${a} a ${b}`);
  }
  if (files) {
    if (parts.length === 1) return `Se creará 1 archivo con ${words[0]}.`;
    return `Se crearán ${parts.length} archivos: ${listing(words.map((w, i) => `${i ? 'otro' : 'uno'} con ${w}`))}.`;
  }
  return `Elegiste ${listing(words)}: ${count} ${count === 1 ? 'página' : 'páginas'}${parts.length > 1 ? ', en ese orden' : ''}.`;
}

// `pick`: the PDF's thumbnails fill this field when tapped (tool-page.js); `explain` says the choice in words.
const pagesField = (label, hint, empty = 'Vacío: todas las páginas.') => ({
  key: 'pages',
  label,
  placeholder: 'Por ejemplo: 1-3, 5',
  hint,
  pick: true,
  explain: (text) => pagesInWords(text, { empty }),
});

function hexToRgb(hex, rgb) {
  const n = parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

async function merge({ files, v = {}, progress }) {
  if (files.length < 2) throw new Error('Selecciona al menos dos PDF.');
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  for (const [i, file] of files.entries()) {
    const src = await open(file);
    const pages = await doc.copyPages(src, src.getPageIndices());
    pages.forEach((page) => doc.addPage(page));
    // Printed on both sides, each document then starts on a new sheet.
    const last = pages.at(-1);
    if (v.blank && pages.length % 2 && i < files.length - 1) doc.addPage([last.getWidth(), last.getHeight()]);
    progress((i + 1) / files.length);
  }
  const name = v.name?.trim() ? `${v.name.trim().replace(/\.pdf$/i, '')}.pdf` : 'unido.pdf';
  return save(doc, name);
}

async function split({ file, v, progress }) {
  const src = await open(file);
  const total = src.getPageCount();
  const all = src.getPageIndices();
  const every = Math.max(1, Math.round(v.every) || 1);
  const parts = Math.max(1, Math.min(total, Math.round(v.parts) || 2));
  const groups =
    v.mode === 'every'
      ? Array.from({ length: Math.ceil(total / every) }, (_, i) => all.slice(i * every, (i + 1) * every))
      : v.mode === 'parts'
        ? Array.from({ length: parts }, (_, i) => all.slice(Math.round((i * total) / parts), Math.round(((i + 1) * total) / parts)))
        : v.pages.trim()
          ? v.pages.split(/[,;]/).filter((part) => part.trim()).map((part) => parseRanges(part, total))
          : all.map((i) => [i]);
  const results = [];
  for (const [i, group] of groups.entries()) {
    const label = group.length > 1 ? `${group[0] + 1}-${group.at(-1) + 1}` : `${group[0] + 1}`;
    results.push(await save(await subset(src, group), `${base(file.name)}-${label}.pdf`));
    progress((i + 1) / groups.length);
  }
  return results;
}

async function extract({ file, v }) {
  const src = await open(file);
  return save(await subset(src, parseRanges(v.pages, src.getPageCount())), `${base(file.name)}-extraido.pdf`);
}

async function remove({ file, v }) {
  const src = await open(file);
  const drop = new Set(parseRanges(v.pages, src.getPageCount()));
  const keep = src.getPageIndices().filter((i) => !drop.has(i));
  if (!keep.length) throw new Error('No puedes eliminar todas las páginas.');
  return save(await subset(src, keep), `${base(file.name)}-sin-paginas.pdf`);
}

async function rotate({ file, v }) {
  const { degrees } = await pdfLib();
  const doc = await open(file);
  const pages = doc.getPages();
  const targets = v.pages.trim() ? parseRanges(v.pages, pages.length) : pages.map((_, i) => i);
  for (const i of new Set(targets)) {
    pages[i].setRotation(degrees((pages[i].getRotation().angle + Number(v.angle)) % 360));
  }
  return save(doc, `${base(file.name)}-rotado.pdf`);
}

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a5: [419.53, 595.28], a3: [841.89, 1190.55] };
const MM = 72 / 25.4; // points in a millimetre

async function imagesToPdf({ files, v, progress }) {
  const { PDFDocument, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = await pdfLib();
  const doc = await PDFDocument.create();
  for (const [i, file] of files.entries()) {
    // pdf-lib embeds JPG and PNG only; anything else goes through a canvas to PNG.
    const embedded =
      file.type === 'image/jpeg'
        ? await doc.embedJpg(await file.arrayBuffer())
        : await doc.embedPng(await (await encode(drawn(await loadImage(file)), 'image/png')).arrayBuffer());
    const margin = (v.mm ?? 7) * MM;
    if (v.size === 'fit') {
      doc.addPage([embedded.width + margin * 2, embedded.height + margin * 2]).drawImage(embedded, { x: margin, y: margin });
    } else {
      let [pw, ph] = PAGE_SIZES[v.size] || PAGE_SIZES.a4;
      const landscape = v.orientation === 'landscape' || (v.orientation !== 'portrait' && embedded.width > embedded.height);
      if (landscape) [pw, ph] = [ph, pw];
      const [aw, ah] = [pw - margin * 2, ph - margin * 2];
      if (!(aw > 0 && ah > 0)) throw new Error('El margen es demasiado grande para la página.');
      const page = doc.addPage([pw, ph]);
      if (v.fill) {
        // Fills the area and cuts what is left over, like a photo print without borders.
        const scale = Math.max(aw / embedded.width, ah / embedded.height);
        const [w, ht] = [embedded.width * scale, embedded.height * scale];
        page.pushOperators(pushGraphicsState(), rectangle(margin, margin, aw, ah), clip(), endPath());
        page.drawImage(embedded, { x: margin + (aw - w) / 2, y: margin + (ah - ht) / 2, width: w, height: ht });
        page.pushOperators(popGraphicsState());
      } else {
        const scale = Math.min(aw / embedded.width, ah / embedded.height, v.upscale === false ? 1 : Infinity);
        const [w, ht] = [embedded.width * scale, embedded.height * scale];
        page.drawImage(embedded, { x: (pw - w) / 2, y: (ph - ht) / 2, width: w, height: ht });
      }
    }
    progress((i + 1) / files.length);
  }
  return save(doc, 'imagenes.pdf');
}

async function pdfToImages({ file, v, progress }) {
  const type = v.format;
  const results = [];
  let wanted = null;
  await eachPage(file, async (page, n, total) => {
    wanted ??= v.pages?.trim() ? new Set(parseRanges(v.pages, total).map((i) => i + 1)) : null;
    if (wanted && !wanted.has(n)) return;
    const canvas = await renderPage(page, Number(v.scale));
    results.push({
      blob: await encode(canvas, type, (v.quality ?? 92) / 100),
      name: `${base(file.name)}-${String(n).padStart(String(total).length, '0')}.${{ 'image/png': 'png', 'image/webp': 'webp' }[type] || 'jpg'}`,
    });
    progress(n / total);
  });
  return results;
}

/** The number as it is written on a page: "Página 3 de 12", or the user's own text with {n} and {total}. */
function numberText(v, n, total) {
  const template = v.style && v.style !== 'custom' ? v.style : v.template || '{n}';
  return template.replaceAll('{n}', n).replaceAll('{total}', total);
}

async function numberPages({ file, v }) {
  const { StandardFonts, rgb } = await pdfLib();
  const doc = await open(file);
  const font = await doc.embedFont(v.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
  const pages = doc.getPages();
  // The first `skip` pages (a cover, an index) stay without a number; numbering starts after them.
  const skip = Math.max(0, Math.min(pages.length, Math.round(v.skip) || 0));
  const counted = pages.length - skip;
  pages.forEach((page, i) => {
    if (i < skip) return;
    const n = i - skip + v.start;
    const text = numberText(v, n, counted + v.start - 1);
    const textWidth = font.widthOfTextAtSize(text, v.size);
    const { width, height } = page.getSize();
    const margin = (v.mm ?? 10) * MM;
    // "Outer": right on odd pages and left on even ones, as books are numbered.
    const side = v.position === 'outer' ? (n % 2 ? 'right' : 'left') : v.position;
    const x = side === 'center' ? (width - textWidth) / 2 : side === 'right' ? width - textWidth - margin : margin;
    const y = v.vertical === 'top' ? height - margin - v.size * 0.7 : margin;
    page.drawText(text, { x, y, size: v.size, font, color: hexToRgb(v.color || '#333333', rgb) });
  });
  return save(doc, `${base(file.name)}-numerado.pdf`);
}

async function watermark({ file, v }) {
  if (!v.text.trim()) throw new Error('Escribe el texto de la marca de agua.');
  const { StandardFonts, degrees, rgb } = await pdfLib();
  const doc = await open(file);
  const font = await doc.embedFont(v.bold === false ? StandardFonts.Helvetica : StandardFonts.HelveticaBold);
  const angle = (v.angle * Math.PI) / 180;
  const pages = doc.getPages();
  const only = v.pages?.trim() ? new Set(parseRanges(v.pages, pages.length)) : null;
  for (const [i, page] of pages.entries()) {
    if (only && !only.has(i)) continue;
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(v.text, v.size);
    if (v.layout === 'tile') {
      // Repeated over the whole page, so it cannot be cut out.
      const stepX = textWidth + v.size * 2;
      const stepY = v.size * 3;
      for (let y = -height; y < height * 2; y += stepY) {
        for (let x = -width; x < width * 2; x += stepX) {
          page.drawText(v.text, { x, y, size: v.size, font, color: hexToRgb(v.color, rgb), opacity: v.opacity / 100, rotate: degrees(v.angle) });
        }
      }
      continue;
    }
    // Offset the origin so the rotated text is centered on the page.
    const x = width / 2 - (textWidth / 2) * Math.cos(angle) + (v.size / 3) * Math.sin(angle);
    const y = height / 2 - (textWidth / 2) * Math.sin(angle) - (v.size / 3) * Math.cos(angle);
    page.drawText(v.text, { x, y, size: v.size, font, color: hexToRgb(v.color, rgb), opacity: v.opacity / 100, rotate: degrees(v.angle) });
  }
  return save(doc, `${base(file.name)}-marca.pdf`);
}

async function extractText({ file, v = {}, progress }) {
  const parts = [];
  await eachPage(file, async (page, n, total) => {
    const content = await page.getTextContent();
    let text = content.items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('');
    // Lines broken only to fit the page are joined back into paragraphs.
    if (v.join) text = text.replace(/([^\n.:;!?])\n(?=[^\n])/g, '$1 ');
    parts.push(v.marks ? `--- Página ${n} ---\n${text.trim()}` : text);
    progress(n / total);
  });
  const text = parts.join('\n\n').trim();
  if (!text.replace(/--- Página \d+ ---/g, '').trim()) throw new Error('El PDF no contiene texto seleccionable (puede ser un escaneo). Prueba con «Extraer texto de fotos (OCR)».');
  if (v.download) return [{ blob: new Blob([text], { type: 'text/plain;charset=utf-8' }), name: `${base(file.name)}.txt` }, text];
  return text;
}

/** Desktop app: Ghostscript rewrites the PDF with smaller images and keeps its text. */
async function compressWithGhostscript({ file, v, progress }) {
  await ensureComponents(['ghostscript'], progress);
  const blob = await componentJob('/api/pdf-compress', { preset: v.preset }, file);
  return { blob: new Blob([blob], { type: 'application/pdf' }), name: renamed(file, 'comprimido', 'pdf') };
}

async function compress({ file, v, progress }) {
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  await eachPage(file, async (page, n, total) => {
    const { width, height } = page.getViewport({ scale: 1 });
    const jpeg = await encode(await renderPage(page, Number(v.scale)), 'image/jpeg', v.quality / 100);
    doc.addPage([width, height]).drawImage(await doc.embedJpg(await jpeg.arrayBuffer()), { x: 0, y: 0, width, height });
    progress(n / total);
  });
  const result = await save(doc, `${base(file.name)}-comprimido.pdf`);
  if (result.blob.size >= file.size) {
    throw new Error('El resultado no es más pequeño que el original. Prueba con menos calidad o resolución.');
  }
  return result;
}

const pdf = (tool) => ({ cat: 'pdf', files: ONE, ...tool });

export default [
  pdf({
    id: 'pdf-unir',
    name: 'Unir PDF',
    desc: 'Junta varios PDF en uno, en el orden que elijas.',
    files: MANY,
    action: 'Unir',
    fields: [
      { key: 'name', label: 'Nombre del archivo', placeholder: 'unido' },
      { key: 'blank', label: 'Página en blanco tras los documentos impares', type: 'checkbox', hint: 'Para imprimir a doble cara: cada documento empieza en una hoja nueva.' },
    ],
    note: 'Ordena los archivos con las flechas de la lista.',
    run: merge,
  }),
  pdf({
    id: 'pdf-dividir',
    name: 'Dividir PDF',
    desc: 'Separa un PDF por rangos, cada cierto número de páginas o en partes iguales.',
    action: 'Dividir',
    fields: [
      {
        key: 'mode',
        label: 'Cómo dividir',
        type: 'select',
        value: 'ranges',
        options: [
          ['ranges', 'Por rangos de páginas'],
          ['every', 'Cada cierto número de páginas'],
          ['parts', 'En partes iguales'],
        ],
      },
      {
        ...pagesField('Qué páginas van en cada archivo', 'Separa los archivos con comas: «1-3, 4-6» crea dos archivos, uno con las páginas 1 a 3 y otro con las 4 a 6.'),
        explain: (text) => pagesInWords(text, { files: true, empty: 'Vacío: un archivo por cada página.' }),
        when: (v) => v.mode === 'ranges',
      },
      { key: 'every', label: 'Páginas por archivo', type: 'number', min: 1, value: 2, when: (v) => v.mode === 'every', explain: (n) => (n > 0 ? `Cada archivo tendrá ${n} ${n === 1 ? 'página' : 'páginas'}: las 1 a ${n}, las ${n + 1} a ${n * 2}… El último lleva las que sobren.` : '') },
      { key: 'parts', label: 'En cuántos archivos', type: 'number', min: 2, value: 2, when: (v) => v.mode === 'parts', explain: (n) => (n > 1 ? `Se crearán ${n} archivos con casi las mismas páginas cada uno.` : '') },
    ],
    note: 'Antes de guardar ves cada PDF y puedes cambiarle el nombre.',
    run: split,
  }),
  pdf({
    id: 'pdf-extraer',
    name: 'Extraer y ordenar páginas',
    desc: 'Crea un PDF con las páginas que elijas, en ese orden.',
    action: 'Extraer',
    fields: [pagesField('Páginas que quieres en el PDF nuevo', `${HOW} Quedan en el orden en que las escribes: «3, 1, 2» pone la 3 primero.`, '')],
    run: extract,
  }),
  pdf({
    id: 'pdf-eliminar',
    name: 'Eliminar páginas',
    desc: 'Quita páginas de un PDF.',
    action: 'Eliminar',
    fields: [{ ...pagesField('Páginas que quieres quitar', HOW, ''), explain: (text) => pagesInWords(text).replace('Elegiste', 'Se quitarán').replace(', en ese orden', '') }],
    run: remove,
  }),
  pdf({
    id: 'pdf-rotar',
    name: 'Rotar PDF',
    desc: 'Gira todas las páginas o solo algunas.',
    action: 'Rotar',
    fields: [
      {
        key: 'angle',
        label: 'Rotación',
        type: 'select',
        value: '90',
        options: [
          ['90', '90° a la derecha'],
          ['180', '180°'],
          ['270', '90° a la izquierda'],
        ],
      },
      pagesField('Páginas', `Vacío = todas. ${HOW}`),
    ],
    run: rotate,
  }),
  pdf({
    id: 'pdf-desde-imagenes',
    name: 'Imágenes a PDF',
    desc: 'Convierte JPG, PNG o WebP en un PDF, una imagen por página.',
    files: { accept: 'image/*', multiple: true },
    action: 'Crear PDF',
    fields: [
      {
        key: 'size', group: 'Página',
        label: 'Tamaño de página',
        type: 'select',
        value: 'a4',
        options: [
          ['a4', 'A4'],
          ['letter', 'Carta'],
          ['legal', 'Oficio (Legal)'],
          ['a5', 'A5'],
          ['a3', 'A3'],
          ['fit', 'Del tamaño de cada imagen'],
        ],
      },
      {
        key: 'orientation', group: 'Página',
        label: 'Orientación',
        type: 'select',
        value: 'auto',
        options: [
          ['auto', 'Según cada imagen'],
          ['portrait', 'Vertical'],
          ['landscape', 'Horizontal'],
        ],
        when: (v) => v.size !== 'fit',
      },
      { key: 'mm', group: 'Página', label: 'Margen (mm)', type: 'number', min: 0, max: 50, value: 7 },
      { key: 'fill', group: 'Imagen', label: 'Llenar la página (recorta los bordes de la imagen)', type: 'checkbox', when: (v) => v.size !== 'fit' },
      { key: 'upscale', group: 'Imagen', label: 'Agrandar las imágenes pequeñas hasta el margen', type: 'checkbox', value: true, when: (v) => v.size !== 'fit' && !v.fill },
    ],
    note: 'Ordena las imágenes con las flechas de la lista.',
    run: imagesToPdf,
  }),
  pdf({
    id: 'pdf-a-imagenes',
    name: 'PDF a imágenes',
    desc: 'Exporta las páginas como PNG, JPG o WebP.',
    action: 'Convertir',
    fields: [
      {
        key: 'format',
        label: 'Formato',
        type: 'select',
        value: 'image/png',
        options: [
          ['image/png', 'PNG (nítido, pesa más)'],
          ['image/jpeg', 'JPG'],
          ['image/webp', 'WebP (pesa menos)'],
        ],
      },
      { key: 'quality', label: 'Calidad (%)', type: 'range', min: 30, max: 100, value: 90, when: (v) => v.format !== 'image/png' },
      {
        key: 'scale',
        label: 'Resolución',
        type: 'select',
        value: '2',
        options: [
          ['1', 'Pantalla (72 ppp)'],
          ['2', 'Alta (144 ppp)'],
          ['3', 'Muy alta (216 ppp)'],
          ['4.1667', 'Imprenta (300 ppp)'],
        ],
      },
      pagesField('Páginas', `Vacío = todas. ${HOW}`),
    ],
    run: pdfToImages,
  }),
  DESKTOP
    ? pdf({
        id: 'pdf-comprimir',
        name: 'Comprimir PDF',
        desc: 'Reduce el peso de un PDF sin perder el texto.',
        action: 'Comprimir',
        note: 'Usa Ghostscript: recomprime las imágenes y conserva el texto seleccionable. La primera vez descarga 14 MB.',
        fields: [
          {
            key: 'preset',
            label: 'Calidad',
            type: 'select',
            value: 'ebook',
            options: [
              ['screen', 'Baja: lo más ligero (72 ppp)'],
              ['ebook', 'Media: para pantalla y correo (150 ppp)'],
              ['printer', 'Alta: para imprimir (300 ppp)'],
            ],
          },
        ],
        run: compressWithGhostscript,
      })
    : pdf({
        id: 'pdf-comprimir',
        name: 'Comprimir PDF',
        desc: 'Reduce el peso convirtiendo las páginas en imágenes.',
        action: 'Comprimir',
        note: 'Las páginas pasan a ser imágenes: el texto deja de ser seleccionable. Funciona mejor con escaneos.',
        fields: [
          { key: 'quality', label: 'Calidad', type: 'range', min: 10, max: 95, value: 60 },
          {
            key: 'scale',
            label: 'Resolución',
            type: 'select',
            value: '1.5',
            options: [
              ['1', 'Baja (72 ppp)'],
              ['1.5', 'Media (108 ppp)'],
              ['2', 'Alta (144 ppp)'],
            ],
          },
        ],
        run: compress,
      }),
  pdf({
    id: 'pdf-numerar',
    name: 'Numerar páginas',
    desc: 'Añade el número de página arriba o abajo, con el formato que quieras.',
    action: 'Numerar',
    fields: [
      {
        key: 'style',
        group: 'Texto',
        label: 'Cómo se escribe el número',
        type: 'select',
        value: '{n} / {total}',
        options: [
          ['{n}', '3'],
          ['{n} / {total}', '3 / 12'],
          ['Página {n}', 'Página 3'],
          ['Página {n} de {total}', 'Página 3 de 12'],
          ['- {n} -', '- 3 -'],
          ['custom', 'Otro texto…'],
        ],
        explain: (_, v) => `Así se verá, por ejemplo en la tercera página numerada: «${numberText(v, 3, 12)}».`,
      },
      {
        key: 'template',
        group: 'Texto',
        label: 'Tu texto',
        value: 'Hoja {n} de {total}',
        hint: 'Escribe {n} donde va el número de la página y {total} donde va el número de la última.',
        when: (v) => v.style === 'custom',
      },
      {
        key: 'vertical', group: 'Posición',
        label: 'Arriba o abajo',
        type: 'select',
        value: 'bottom',
        options: [
          ['bottom', 'Abajo'],
          ['top', 'Arriba'],
        ],
      },
      {
        key: 'position', group: 'Posición',
        label: 'Lado',
        type: 'select',
        value: 'center',
        options: [
          ['left', 'Izquierda'],
          ['center', 'Centro'],
          ['right', 'Derecha'],
          ['outer', 'Exterior (como un libro)'],
        ],
      },
      { key: 'start', group: 'Texto', label: 'Empezar a contar desde', type: 'number', value: 1, hint: 'Normalmente 1. Pon otro si el documento continúa otro, por ejemplo 25.' },
      {
        key: 'skip',
        group: 'Texto',
        label: 'Páginas del principio sin número',
        type: 'number',
        min: 0,
        value: 0,
        explain: (n) => (n > 0 ? `Las primeras ${n === 1 ? 'página queda' : `${n} páginas quedan`} sin número (una portada, un índice); la siguiente lleva el primer número.` : 'Todas las páginas llevan número.'),
      },
      { key: 'size', group: 'Aspecto', label: 'Tamaño de letra (pt)', type: 'number', min: 4, value: 10 },
      { key: 'mm', group: 'Posición', label: 'Distancia al borde (mm)', type: 'number', min: 2, max: 40, value: 10 },
      { key: 'color', group: 'Aspecto', label: 'Color', type: 'color', value: '#333333' },
      { key: 'bold', group: 'Aspecto', label: 'Negrita', type: 'checkbox' },
    ],
    run: numberPages,
  }),
  pdf({
    id: 'pdf-marca-agua',
    name: 'Marca de agua en PDF',
    desc: 'Estampa un texto en el centro o repetido por toda la página.',
    action: 'Añadir marca',
    fields: [
      { key: 'text', group: 'Texto', label: 'Texto', value: 'CONFIDENCIAL' },
      {
        key: 'layout', group: 'Texto',
        label: 'Disposición',
        type: 'select',
        value: 'center',
        options: [
          ['center', 'Una vez, en el centro'],
          ['tile', 'Repetida por toda la página'],
        ],
      },
      { key: 'size', group: 'Aspecto', label: 'Tamaño de letra (pt)', type: 'number', min: 4, value: 60 },
      { key: 'angle', group: 'Aspecto', label: 'Ángulo (°)', type: 'number', value: 45 },
      { key: 'opacity', group: 'Aspecto', label: 'Opacidad (%)', type: 'range', min: 5, max: 100, value: 25 },
      { key: 'color', group: 'Aspecto', label: 'Color', type: 'color', value: '#ff0000' },
      { key: 'bold', group: 'Aspecto', label: 'Negrita', type: 'checkbox', value: true },
      pagesField('Páginas', `Vacío = todas. ${HOW}`),
    ],
    run: watermark,
  }),
  pdf({
    id: 'pdf-texto',
    name: 'Extraer texto de PDF',
    desc: 'Obtén el texto de un PDF para copiarlo o guardarlo.',
    action: 'Extraer texto',
    fields: [
      { key: 'join', label: 'Unir las líneas de cada párrafo', type: 'checkbox', value: true },
      { key: 'marks', label: 'Marcar dónde empieza cada página', type: 'checkbox' },
      { key: 'download', label: 'Guardarlo también como .txt', type: 'checkbox' },
    ],
    run: extractText,
  }),
];
