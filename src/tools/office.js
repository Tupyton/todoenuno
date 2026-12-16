import { writeDocx } from '../lib/docx.js';
import { encode } from '../lib/image.js';
import { eachPage, parseRanges, renderPage } from '../lib/pdf.js';
import { fileZone, resultView } from '../tool-page.js';
import { base, clamp, h } from '../ui.js';
import { pagesInWords } from './pdf.js';
import { csvRows } from './utilities.js';

const xlsx = () => import('xlsx/dist/xlsx.mini.min.js').then((m) => m.default ?? m);

/* Viewers for Word and PowerPoint */

const BLANK =
  '<!doctype html><html lang="es"><head><meta charset="utf-8"><style>html { background: #e5e7eb; } body { margin: 0; } @media print { html { background: none; } }</style><style id="fit"></style><style id="print"></style></head><body></body></html>';

/**
 * Tool page that shows one document and prints it (which is how it becomes a PDF).
 * `open(file, doc)` draws into `doc.body` and returns { width, print }: the content width in CSS pixels,
 * used to shrink it to the frame, and the CSS rules for printing.
 *
 * The document is drawn inside a sandboxed frame without `allow-scripts`: the file comes from anywhere,
 * and whatever markup it manages to produce, nothing in it can run.
 */
function viewer({ accept, title, open }) {
  return (root) => {
    const status = h('p', { class: 'status', role: 'status' });
    const frame = h('iframe', { class: 'doc tall', hidden: true, sandbox: 'allow-same-origin allow-modals', title });
    const print = h('button', { type: 'button', class: 'btn primary', onclick: () => frame.contentWindow.print() }, 'Guardar como PDF o imprimir');
    const actions = h(
      'div',
      { class: 'result', hidden: true },
      h('div', { class: 'result-row' }, print),
      h('p', { class: 'note' }, 'En la ventana de impresión elige «Guardar como PDF» como destino.'),
    );
    let token = 0;
    let width = 0;

    const setStatus = (message, isError) => {
      status.textContent = message || '';
      status.classList.toggle('error', !!isError);
    };
    const fit = () => {
      const doc = frame.contentDocument;
      // The root's width leaves out the scrollbar, which the frame's own width includes.
      const room = doc?.documentElement.clientWidth;
      if (room && width) doc.getElementById('fit').textContent = `@media screen { body { zoom: ${Math.min(1, room / width)}; } }`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(frame);

    const zone = fileZone({ accept, preview: false }, async ([file]) => {
      const mine = ++token;
      width = 0;
      actions.hidden = true;
      frame.hidden = !file;
      if (!file) return setStatus('');
      setStatus('Abriendo…');
      try {
        // A new document for every file, so nothing of the previous one is left behind.
        await new Promise((resolve) => {
          frame.addEventListener('load', resolve, { once: true });
          frame.srcdoc = BLANK;
        });
        if (mine !== token) return;
        const doc = frame.contentDocument;
        const opened = await open(file, doc);
        if (mine !== token) return;
        doc.getElementById('print').textContent = `@media print { ${opened.print} }`;
        width = opened.width;
        fit();
        actions.hidden = false;
        setStatus('');
      } catch (error) {
        if (mine !== token) return;
        console.error(error);
        frame.hidden = true;
        setStatus(error.message || String(error), true);
      }
    });

    root.append(zone.el, status, frame, actions);
    return () => {
      token++;
      observer.disconnect();
      zone.destroy();
    };
  };
}

async function openWord(file, doc) {
  const { renderAsync } = await import('docx-preview');
  const styles = doc.body.appendChild(doc.createElement('div'));
  const content = doc.body.appendChild(doc.createElement('div'));
  try {
    // Base64 images: blob URLs would belong to this page and outlive the frame.
    await renderAsync(await file.arrayBuffer(), content, styles, { useBase64URL: true });
  } catch (error) {
    console.error(error);
    throw new Error(`No se pudo abrir ${file.name}: no es un documento .docx válido.`);
  }
  const page = content.querySelector('section.docx');
  if (!page) throw new Error('El documento está vacío.');
  const { width, minHeight, paddingTop, paddingBottom } = page.style;
  return {
    // The wrapper adds 30px of padding on each side.
    width: page.offsetWidth + 60,
    // The page margins move from the section to @page, so they repeat on every printed page.
    print: `@page { size: ${width} ${minHeight}; margin: ${paddingTop || 0} 0 ${paddingBottom || 0}; }
      .docx-wrapper { display: block !important; padding: 0 !important; background: none !important; }
      .docx-wrapper > section.docx { min-height: 0 !important; margin: 0 !important; padding-top: 0 !important; padding-bottom: 0 !important; box-shadow: none !important; }`,
  };
}

const SLIDE_WIDTH = 960;

/**
 * Some generators list parts in [Content_Types].xml that are not in the file. PowerPoint ignores them;
 * the previewer gives up and shows nothing. This drops those entries.
 */
async function withoutMissingParts(buffer) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer);
  const types = zip.file('[Content_Types].xml');
  if (!types) throw new Error('missing [Content_Types].xml');
  const xml = await types.async('text');
  const fixed = xml.replace(/<Override\b[^>]*\bPartName="\/([^"]*)"[^>]*\/>/g, (entry, part) => (zip.file(decodeURI(part)) ? entry : ''));
  if (fixed === xml) return buffer;
  zip.file('[Content_Types].xml', fixed);
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function openSlides(file, doc) {
  const { init } = await import('pptx-preview');
  const holder = doc.body.appendChild(doc.createElement('div'));
  const previewer = init(holder, { width: SLIDE_WIDTH, mode: 'list' });
  try {
    await previewer.preview(await withoutMissingParts(await file.arrayBuffer()));
  } catch (error) {
    console.error(error);
    throw new Error(`No se pudo abrir ${file.name}: no es una presentación .pptx válida.`);
  }
  const slide = holder.querySelector('.pptx-preview-slide-wrapper');
  if (!slide) throw new Error(`No se pudieron leer las diapositivas de ${file.name}.`);
  // Charts without a title get the previewer's own placeholder, in Chinese. Charts are drawn later, so watch for it.
  new MutationObserver(() => {
    for (const text of holder.querySelectorAll('svg text')) if (text.textContent === '图表标题') text.remove();
  }).observe(holder, { childList: true, subtree: true });
  return {
    width: SLIDE_WIDTH,
    print: `@page { size: ${slide.offsetWidth}px ${slide.offsetHeight}px; margin: 0; }
      .pptx-preview-wrapper { height: auto !important; overflow: visible !important; background: none !important; }
      .pptx-preview-slide-wrapper { margin: 0 !important; break-after: page; }`,
  };
}

/* Excel */

const MAX_ROWS = 1000;

function renderExcel(root) {
  const status = h('p', { class: 'status', role: 'status' });
  const sheets = h('select', { 'aria-label': 'Hoja', onchange: () => draw() });
  const picker = h('label', { class: 'field', hidden: true }, h('span', {}, 'Hoja'), sheets);
  const table = h('div', { class: 'sheet', hidden: true });
  const note = h('p', { class: 'note', hidden: true });
  const out = resultView();
  let token = 0;
  let book = null;
  let XLSX = null;
  let name = '';

  function draw() {
    const sheet = book.Sheets[sheets.value];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
    const columns = Math.max(0, ...rows.map((r) => r.length));
    const shown = rows.slice(0, MAX_ROWS);
    table.replaceChildren(
      h(
        'table',
        {},
        shown.map((row, i) =>
          h(
            'tr',
            {},
            h('th', {}, String(i + 1)),
            Array.from({ length: columns }, (_, c) => h('td', {}, String(row[c] ?? ''))),
          ),
        ),
      ),
    );
    table.hidden = false;
    note.hidden = rows.length <= MAX_ROWS;
    note.textContent = `Se muestran las primeras ${MAX_ROWS} filas de ${rows.length}. El CSV las incluye todas.`;
    status.textContent = rows.length ? '' : 'Esta hoja está vacía.';
    // The byte order mark makes Excel read the accents right when the CSV is opened there.
    out.show({ blob: new Blob(['﻿', XLSX.utils.sheet_to_csv(sheet)], { type: 'text/csv' }), name: `${name}-${sheets.value}.csv` });
  }

  const zone = fileZone({ accept: '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', preview: false }, async ([file]) => {
    const mine = ++token;
    status.classList.remove('error');
    picker.hidden = table.hidden = note.hidden = true;
    out.clear();
    if (!file) return (status.textContent = '');
    status.textContent = 'Abriendo…';
    try {
      XLSX = await xlsx();
      const opened = XLSX.read(await file.arrayBuffer());
      if (mine !== token) return;
      book = opened;
      name = base(file.name);
      sheets.replaceChildren(...book.SheetNames.map((s) => h('option', { value: s }, s)));
      picker.hidden = book.SheetNames.length < 2;
      draw();
    } catch (error) {
      if (mine !== token) return;
      console.error(error);
      status.classList.add('error');
      status.textContent = `No se pudo abrir ${file.name}: no es una hoja .xlsx válida.`;
    }
  });

  root.append(zone.el, picker, status, table, note, out.el);
  return () => {
    token++;
    out.clear();
    zone.destroy();
  };
}

async function openExcelDoc(file, doc) {
  const XLSX = await xlsx();
  let book;
  try {
    book = XLSX.read(await file.arrayBuffer());
  } catch (error) {
    console.error(error);
    throw new Error(`No se pudo abrir ${file.name}: no es una hoja .xlsx válida.`);
  }
  const style = doc.head.appendChild(doc.createElement('style'));
  style.textContent = `body { background: #fff; color: #111; font: 11px/1.35 Calibri, Carlito, Arial, sans-serif; padding: 16px; }
    h2 { font-size: 14px; margin: 0 0 8px; }
    section + section { margin-top: 24px; }
    table { border-collapse: collapse; }
    td { border: 1px solid #c8c8c8; padding: 2px 6px; white-space: pre-wrap; vertical-align: top; }`;
  let width = 0;
  for (const name of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: '' });
    if (!rows.length) continue;
    const columns = Math.max(...rows.map((r) => r.length));
    const section = doc.body.appendChild(doc.createElement('section'));
    if (book.SheetNames.length > 1) section.appendChild(doc.createElement('h2')).textContent = name;
    const table = section.appendChild(doc.createElement('table'));
    for (const row of rows) {
      const tr = table.appendChild(doc.createElement('tr'));
      for (let c = 0; c < columns; c++) tr.appendChild(doc.createElement('td')).textContent = String(row[c] ?? '');
    }
    width = Math.max(width, table.offsetWidth + 32);
  }
  if (!width) throw new Error('El libro está vacío.');
  return { width, print: '@page { size: A4 landscape; margin: 12mm; } body { padding: 0; } section { break-after: page; } section:last-child { break-after: auto; }' };
}

/* PDF to HTML */

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Whether page `n` (1-based) of `total` is among the chosen ones ("1-3, 5"; empty = all). */
function chosen(v, n, total) {
  if (!v.pages?.trim()) return true;
  v.chosenSet ??= new Set(parseRanges(v.pages, total).map((i) => i + 1));
  return v.chosenSet.has(n);
}

async function pdfToHtml({ file, v, progress }) {
  const pages = [];
  v = { ...v };
  await eachPage(file, async (page, n, total) => {
    if (!chosen(v, n, total)) return;
    const viewport = page.getViewport({ scale: 1 });
    if (v.mode === 'image') {
      const canvas = await renderPage(page, Number(v.scale) || 2);
      pages.push(`<img src="${canvas.toDataURL('image/jpeg', (v.quality ?? 85) / 100)}" width="${Math.round(viewport.width)}" alt="Página ${n}">`);
    } else {
      const { paragraphs } = layout(await page.getTextContent(), viewport);
      const body = paragraphs.map(({ text, size, center }) => {
        // The largest text on a page is usually a title.
        const tag = size >= 20 ? 'h1' : size >= 15 ? 'h2' : 'p';
        return `<${tag}${center ? ' class="center"' : ''}>${escapeHtml(text.replace(/\t/g, ' '))}</${tag}>`;
      });
      pages.push(body.join('\n'));
    }
    progress(n / total);
  });
  if (v.mode === 'text' && !pages.some(Boolean)) {
    throw new Error('El PDF no contiene texto seleccionable (puede ser un escaneo). Prueba el modo «Idéntico».');
  }
  const title = escapeHtml(base(file.name));
  const css =
    v.mode === 'image'
      ? 'body { margin: 0; background: #e5e7eb; } section { margin: 16px auto; width: fit-content; box-shadow: 0 1px 4px #0003; } img { display: block; max-width: 100%; height: auto; }'
      : 'body { max-width: 760px; margin: 32px auto; padding: 0 16px; font: 16px/1.6 system-ui, sans-serif; color: #111; } .center { text-align: center; } section + section { border-top: 1px solid #ddd; margin-top: 32px; }';
  const html = `<!doctype html>\n<html lang="es">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n<style>${css}</style>\n</head>\n<body>\n${pages.map((p) => `<section>\n${p}\n</section>`).join('\n')}\n</body>\n</html>\n`;
  return { blob: new Blob([html], { type: 'text/html' }), name: `${base(file.name)}.html` };
}

/** Plain numbers become numeric cells; anything else (dates, codes with leading zeros) stays as written. */
const cellValue = (text) => (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) && text.length < 16 ? Number(text) : text);

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET_TYPES = { xlsx: XLSX_TYPE, ods: 'application/vnd.oasis.opendocument.spreadsheet', csv: 'text/csv' };

/** "1.234,56" → 1234.56 when the file writes decimals with a comma (Spanish, most of Europe). */
const commaNumber = (text) => (/^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/.test(text) ? Number(text.replace(/\./g, '').replace(',', '.')) : text);

/** A sheet with a filter on the header row and columns as wide as their longest value. */
function tidySheet(XLSX, sheet, rows, { filter, widths }) {
  if (!rows.length || !sheet['!ref']) return sheet;
  if (filter) sheet['!autofilter'] = { ref: sheet['!ref'] };
  if (widths) {
    const columns = Math.max(...rows.map((r) => r.length));
    sheet['!cols'] = Array.from({ length: columns }, (_, c) => ({ wch: Math.min(60, Math.max(6, ...rows.map((r) => String(r[c] ?? '').length + 1))) }));
  }
  return sheet;
}

const sheetName = (name) => String(name || 'Hoja1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Hoja1';

async function csvToExcel({ file, v = {} }) {
  const delimiter = { comma: ',', semicolon: ';', tab: '\t', pipe: '|' }[v.delimiter];
  const rows = csvRows(await file.text(), delimiter);
  if (!rows.length) throw new Error('El CSV está vacío.');
  const convert = v.numbers === false ? (t) => t : v.decimal === 'comma' ? commaNumber : cellValue;
  const values = rows.map((row) => row.map(convert));
  const XLSX = await xlsx();
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, tidySheet(XLSX, XLSX.utils.aoa_to_sheet(values), values, { filter: v.filter, widths: v.widths !== false }), sheetName(v.sheet));
  const type = v.format === 'ods' ? 'ods' : 'xlsx';
  const bytes = XLSX.write(book, { type: 'array', bookType: type, compression: true });
  return { blob: new Blob([bytes], { type: SHEET_TYPES[type] }), name: `${base(file.name)}.${type}` };
}


/** JSON (a list of objects, or of lists) to a sheet; a spreadsheet to JSON, one list of objects per sheet. */
async function jsonExcel({ file, v = {} }) {
  const XLSX = await xlsx();
  if (/\.json$/i.test(file.name) || file.type === 'application/json') {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch (error) {
      throw new Error(`JSON no válido: ${error.message}`);
    }
    // { "Hoja": [...] } gives one sheet per key; a single list, one sheet.
    const sheets = Array.isArray(data) ? { Hoja1: data } : data;
    const book = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) {
      if (!Array.isArray(rows)) throw new Error('El JSON debe ser una lista de objetos, o un objeto con una lista por hoja.');
      // Nested values do not fit in a cell: they are written as JSON text.
      const flat = rows.map((row) =>
        Array.isArray(row)
          ? row.map((c) => (c && typeof c === 'object' ? JSON.stringify(c) : c))
          : row && typeof row === 'object'
            ? Object.fromEntries(Object.entries(row).map(([k, c]) => [k, c && typeof c === 'object' ? JSON.stringify(c) : c]))
            : { valor: row },
      );
      const sheet = Array.isArray(flat[0]) ? XLSX.utils.aoa_to_sheet(flat) : XLSX.utils.json_to_sheet(flat);
      const table = XLSX.utils.sheet_to_json(sheet, { header: 1 });
      XLSX.utils.book_append_sheet(book, tidySheet(XLSX, sheet, table, { filter: v.filter, widths: true }), sheetName(name));
    }
    const type = ['ods', 'csv'].includes(v.format) ? v.format : 'xlsx';
    if (type === 'csv') {
      // One CSV per sheet.
      return book.SheetNames.map((name) => ({
        blob: new Blob([XLSX.utils.sheet_to_csv(book.Sheets[name])], { type: 'text/csv' }),
        name: `${base(file.name)}${book.SheetNames.length > 1 ? `-${name}` : ''}.csv`,
      }));
    }
    const bytes = XLSX.write(book, { type: 'array', bookType: type, compression: true });
    return { blob: new Blob([bytes], { type: SHEET_TYPES[type] }), name: `${base(file.name)}.${type}` };
  }
  const book = XLSX.read(await file.arrayBuffer(), { cellDates: true });
  const sheets = Object.fromEntries(book.SheetNames.map((name) => [name, XLSX.utils.sheet_to_json(book.Sheets[name], { defval: null })]));
  const indent = { '2': 2, '4': 4, tab: '\t', min: 0 }[v.indent ?? '2'];
  const json = JSON.stringify(book.SheetNames.length === 1 ? sheets[book.SheetNames[0]] : sheets, null, indent);
  return [json, { blob: new Blob([json], { type: 'application/json' }), name: `${base(file.name)}.json` }];
}

/* PDF to Word */

/** Product of two PDF transforms ([a, b, c, d, e, f]). */
const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** Text of a line: pieces far apart are separated by a tab, as in table columns. */
function lineText(items) {
  let text = '';
  let end = null;
  for (const item of items) {
    if (end !== null) {
      const gap = item.x - end;
      if (gap > item.size * 2) text += '\t';
      else if (gap > item.size * 0.2 && !text.endsWith(' ') && !item.str.startsWith(' ')) text += ' ';
    }
    text += item.str;
    end = item.x + item.width;
  }
  return text.replace(/ {2,}/g, ' ').replace(/ ?\t ?/g, '\t').trim();
}

/** Rebuilds the paragraphs of a PDF page from its loose pieces of text. Returns { paragraphs, margin }. */
function layout(content, viewport) {
  const items = content.items
    .filter((item) => item.str)
    .map((item) => {
      const t = multiply(viewport.transform, item.transform);
      return { str: item.str, x: t[4], y: t[5], size: Math.hypot(t[2], t[3]), width: item.width };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);

  const rows = [];
  for (const item of items) {
    const row = rows.at(-1);
    if (row && Math.abs(item.y - row.y) < Math.max(item.size, row.size) * 0.4) row.items.push(item);
    else rows.push({ y: item.y, size: item.size, items: [item] });
  }
  const lines = rows
    .map((row) => {
      const sorted = row.items.sort((a, b) => a.x - b.x);
      const visible = sorted.filter((item) => item.str.trim());
      if (!visible.length) return null;
      return {
        y: row.y,
        size: Math.max(...visible.map((item) => item.size)),
        left: visible[0].x,
        right: Math.max(...visible.map((item) => item.x + item.width)),
        text: lineText(sorted),
      };
    })
    .filter((line) => line?.text);
  if (!lines.length) return { paragraphs: [] };

  const left = Math.min(...lines.map((line) => line.left));
  const right = Math.max(...lines.map((line) => line.right));
  const paragraphs = [];
  let previous = null;
  for (const line of lines) {
    const current = paragraphs.at(-1);
    // A line continues the paragraph when it looks like the one above and that one reached the right edge.
    const continues =
      previous &&
      Math.abs(line.size - previous.size) < 0.5 &&
      line.y - previous.y < previous.size * 1.6 &&
      previous.right > right - (right - left) * 0.12 &&
      !previous.text.includes('\t') &&
      !line.text.includes('\t');
    if (continues) {
      // A word split at the end of the line is put back together.
      const split = /\p{L}-$/u.test(current.text) && /^\p{Ll}/u.test(line.text);
      current.text = split ? current.text.slice(0, -1) + line.text : `${current.text} ${line.text}`;
      current.center = false;
    } else {
      const centered = Math.abs((line.left + line.right) / 2 - viewport.width / 2) < 4 && line.left - left > 20;
      paragraphs.push({ text: line.text, size: Math.round(line.size * 2) / 2 || 11, center: centered });
    }
    previous = line;
  }
  const side = (space) => clamp(space, 18, viewport.width / 3);
  return {
    paragraphs,
    margin: { left: side(left), right: side(viewport.width - right), top: clamp(lines[0].y - lines[0].size, 18, viewport.height / 3), bottom: 28 },
  };
}

async function pdfToWord({ file, v, progress }) {
  const pages = [];
  v = { ...v };
  await eachPage(file, async (page, n, total) => {
    if (!chosen(v, n, total)) return;
    const viewport = page.getViewport({ scale: 1 });
    const size = { width: viewport.width, height: viewport.height };
    if (v.mode === 'image') pages.push({ ...size, jpeg: await encode(await renderPage(page, Number(v.scale) || 2), 'image/jpeg', (v.quality ?? 85) / 100) });
    else pages.push({ ...size, ...layout(await page.getTextContent(), viewport) });
    progress(n / total);
  });
  if (v.mode === 'text' && !pages.some((page) => page.paragraphs.length)) {
    throw new Error('El PDF no contiene texto seleccionable (puede ser un escaneo). Prueba el modo «Idéntico».');
  }
  return { blob: await writeDocx(pages), name: `${base(file.name)}.docx` };
}

export default [
  {
    id: 'word-pdf',
    cat: 'documentos',
    name: 'Word a PDF',
    desc: 'Abre y mira un documento Word (.docx) y guárdalo como PDF.',
    render: viewer({ accept: '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document', title: 'Documento', open: openWord }),
  },
  {
    id: 'pdf-word',
    cat: 'documentos',
    name: 'PDF a Word',
    desc: 'Convierte un PDF en un documento Word (.docx).',
    files: { accept: 'application/pdf,.pdf' },
    fields: [
      {
        key: 'mode',
        label: 'Resultado',
        type: 'select',
        value: 'text',
        options: [
          ['text', 'Texto editable (se pierde el diseño)'],
          ['image', 'Idéntico al PDF (páginas como imagen, no editable)'],
        ],
      },
      {
        key: 'scale',
        label: 'Resolución de las páginas',
        type: 'select',
        value: '2',
        options: [
          ['1.5', 'Media (108 ppp, pesa menos)'],
          ['2', 'Alta (144 ppp)'],
          ['3', 'Muy alta (216 ppp)'],
        ],
        when: (v) => v.mode === 'image',
      },
      { key: 'quality', label: 'Calidad de las páginas (%)', type: 'range', min: 40, max: 100, value: 85, when: (v) => v.mode === 'image' },
      { key: 'pages', label: 'Páginas', placeholder: 'Por ejemplo: 1-3, 5', hint: 'Vacío = todas. Tócalas en la vista previa o escribe sus números separados por comas; 2-5 son las páginas 2 a 5.', pick: true, explain: (t) => pagesInWords(t, { empty: 'Vacío: todas las páginas.' }) },
    ],
    note: 'El modo de texto recupera los párrafos, no las tablas, columnas ni imágenes. Un PDF escaneado solo se puede convertir en modo idéntico.',
    action: 'Convertir a Word',
    run: pdfToWord,
  },
  {
    id: 'diapositivas',
    cat: 'documentos',
    name: 'Ver diapositivas',
    desc: 'Abre una presentación PowerPoint (.pptx) y guárdala como PDF.',
    render: viewer({ accept: '.pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation', title: 'Presentación', open: openSlides }),
  },
  {
    id: 'excel-ver',
    cat: 'documentos',
    name: 'Ver Excel',
    desc: 'Abre una hoja de cálculo (.xlsx) y pásala a CSV.',
    render: renderExcel,
  },
  {
    id: 'excel-pdf',
    cat: 'documentos',
    name: 'Excel a PDF',
    desc: 'Abre una hoja de cálculo (.xlsx) y guárdala como PDF.',
    render: viewer({ accept: '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', title: 'Hoja de cálculo', open: openExcelDoc }),
  },
  {
    id: 'pdf-html',
    cat: 'documentos',
    name: 'PDF a HTML',
    desc: 'Convierte un PDF en una página web.',
    files: { accept: 'application/pdf,.pdf' },
    fields: [
      {
        key: 'mode',
        label: 'Resultado',
        type: 'select',
        value: 'text',
        options: [
          ['text', 'Texto (se adapta a la pantalla, se pierde el diseño)'],
          ['image', 'Idéntico al PDF (páginas como imagen)'],
        ],
      },
      {
        key: 'scale',
        label: 'Resolución de las páginas',
        type: 'select',
        value: '2',
        options: [
          ['1.5', 'Media (108 ppp, pesa menos)'],
          ['2', 'Alta (144 ppp)'],
          ['3', 'Muy alta (216 ppp)'],
        ],
        when: (v) => v.mode === 'image',
      },
      { key: 'quality', label: 'Calidad de las páginas (%)', type: 'range', min: 40, max: 100, value: 85, when: (v) => v.mode === 'image' },
      { key: 'pages', label: 'Páginas', placeholder: 'Por ejemplo: 1-3, 5', hint: 'Vacío = todas. Tócalas en la vista previa o escribe sus números separados por comas; 2-5 son las páginas 2 a 5.', pick: true, explain: (t) => pagesInWords(t, { empty: 'Vacío: todas las páginas.' }) },
    ],
    note: 'El modo de texto recupera títulos y párrafos, no las tablas ni las imágenes.',
    action: 'Convertir a HTML',
    run: pdfToHtml,
  },
  {
    id: 'csv-excel',
    cat: 'documentos',
    name: 'CSV a Excel',
    desc: 'Convierte un CSV en una hoja de cálculo Excel o LibreOffice, con números y filtros listos.',
    files: { accept: '.csv,.tsv,.txt,text/csv', preview: false },
    action: 'Convertir',
    fields: [
      {
        key: 'delimiter', group: 'Lectura del CSV',
        label: 'Separador',
        type: 'select',
        value: 'auto',
        options: [
          ['auto', 'Detectarlo'],
          ['comma', 'Coma ( , )'],
          ['semicolon', 'Punto y coma ( ; )'],
          ['tab', 'Tabulador'],
          ['pipe', 'Barra ( | )'],
        ],
      },
      { key: 'numbers', group: 'Lectura del CSV', label: 'Convertir los números (para poder sumarlos)', type: 'checkbox', value: true },
      {
        key: 'decimal', group: 'Lectura del CSV',
        label: 'Decimales escritos con',
        type: 'select',
        value: 'point',
        options: [
          ['point', 'Punto (1234.56)'],
          ['comma', 'Coma (1.234,56)'],
        ],
        when: (v) => v.numbers,
      },
      { key: 'sheet', group: 'Hoja', label: 'Nombre de la hoja', value: 'Hoja1' },
      { key: 'filter', group: 'Hoja', label: 'Filtros en la primera fila', type: 'checkbox', value: true },
      { key: 'widths', group: 'Hoja', label: 'Ancho de columnas según el contenido', type: 'checkbox', value: true },
      {
        key: 'format',
        label: 'Formato',
        type: 'select',
        value: 'xlsx',
        options: [
          ['xlsx', 'Excel (.xlsx)'],
          ['ods', 'LibreOffice (.ods)'],
        ],
      },
    ],
    run: csvToExcel,
  },
  {
    id: 'json-excel',
    cat: 'documentos',
    name: 'JSON ↔ Excel',
    desc: 'Convierte una lista JSON en hoja de cálculo, o un Excel en JSON.',
    files: { accept: '.json,application/json,.xlsx,.xlsm', preview: false },
    action: 'Convertir',
    fields: [
      {
        key: 'format',
        label: 'De JSON a',
        type: 'select',
        value: 'xlsx',
        options: [
          ['xlsx', 'Excel (.xlsx)'],
          ['ods', 'LibreOffice (.ods)'],
          ['csv', 'CSV'],
        ],
      },
      { key: 'filter', label: 'Filtros en la primera fila', type: 'checkbox', value: true },
      {
        key: 'indent',
        label: 'De Excel a JSON, con sangría',
        type: 'select',
        value: '2',
        options: [
          ['2', '2 espacios'],
          ['4', '4 espacios'],
          ['tab', 'Tabulador'],
          ['min', 'Sin espacios (compacto)'],
        ],
      },
    ],
    note: 'Un JSON con varias listas ({ "Hoja1": [...], "Hoja2": [...] }) da una hoja por lista; un Excel con varias hojas da un objeto con una lista por hoja.',
    run: jsonExcel,
  },
];
