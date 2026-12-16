import { drawn, loadImage } from '../lib/image.js';
import { eachPage, renderPage } from '../lib/pdf.js';
import { base } from '../ui.js';

// Tesseract (WebAssembly) is too big to ship with the app: its library, engine and language data are
// downloaded from jsDelivr the first time; the language data stays in the browser's storage.
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.esm.min.js';
// PDF pages are drawn at about 216 dpi, enough for ordinary print.
const PDF_SCALE = 3;

const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

async function ocr({ files, v, progress }) {
  let lib;
  try {
    // The ESM build exports the library as its default.
    lib = (await import(/* @vite-ignore */ TESSERACT)).default;
  } catch {
    throw new Error('El reconocimiento de texto descarga su motor la primera vez y necesita conexión a internet.');
  }
  // Steps: each image, or each page of a PDF, counts the same.
  let done = 0;
  let steps = files.length;
  const worker = await lib.createWorker(v.lang, 1, {
    logger: (m) => m.status === 'recognizing text' && progress((done + m.progress) / steps),
  });
  try {
    const read = async (image) => {
      let text = (await worker.recognize(v.enhance ? await enhanced(image) : image)).data.text.trim();
      // Lines broken only by the width of the page are joined back into paragraphs.
      if (v.join) text = text.replace(/([^\n.:;!?])\n(?=[^\n])/g, '$1 ');
      return text;
    };
    const results = [];
    for (const file of files) {
      let text;
      if (isPdf(file)) {
        const pages = [];
        await eachPage(file, async (page, n, total) => {
          if (n === 1) steps += total - 1;
          const text = await read(await renderPage(page, PDF_SCALE));
          pages.push(total > 1 ? `— Página ${n} —\n${text}` : text);
          done++;
        });
        text = pages.join('\n\n');
      } else {
        text = await read(file);
        done++;
      }
      results.push({ name: file.name, text });
    }
    if (results.every((r) => !r.text.replace(/— Página \d+ —/g, '').trim())) throw new Error('No se encontró texto.');
    const joined = results.length === 1 ? results[0].text : results.map((r) => `=== ${r.name} ===\n${r.text}`).join('\n\n');
    const name = results.length === 1 ? `${base(results[0].name)}.txt` : 'texto-reconocido.txt';
    return [joined, { blob: new Blob([joined], { type: 'text/plain' }), name }];
  } finally {
    await worker.terminate();
  }
}

/**
 * The picture as Tesseract reads it best: grey, with more contrast, and small pictures (phone
 * screenshots of a line or two) enlarged so the letters have enough pixels.
 */
async function enhanced(image) {
  const img = image instanceof HTMLCanvasElement ? image : await loadImage(image);
  const [w, ht] = image instanceof HTMLCanvasElement ? [image.width, image.height] : [img.naturalWidth, img.naturalHeight];
  const scale = Math.max(w, ht) < 1500 ? 2 : 1;
  return drawn(img, w * scale, ht * scale, 'grayscale(1) contrast(1.5)');
}

export default [
  {
    id: 'ocr',
    name: 'Extraer texto de fotos (OCR)',
    desc: 'Reconoce el texto de fotos, capturas y PDF escaneados para copiarlo o editarlo.',
    cat: 'texto',
    files: { accept: 'image/*,application/pdf,.pdf', multiple: true },
    action: 'Reconocer texto',
    fields: [
      {
        key: 'lang',
        label: 'Idioma del texto',
        type: 'select',
        value: 'spa',
        options: [
          ['spa', 'Español'],
          ['eng', 'Inglés'],
          ['spa+eng', 'Español e inglés'],
          ['por', 'Portugués'],
          ['fra', 'Francés'],
          ['deu', 'Alemán'],
          ['ita', 'Italiano'],
          ['cat', 'Catalán'],
          ['nld', 'Neerlandés'],
          ['rus', 'Ruso'],
          ['ara', 'Árabe'],
          ['chi_sim', 'Chino simplificado'],
          ['jpn', 'Japonés'],
          ['kor', 'Coreano'],
        ],
      },
      { key: 'enhance', label: 'Mejorar la imagen antes de leerla', type: 'checkbox', value: true, hint: 'Gris, más contraste y agrandada si es pequeña: lee mejor fotos oscuras y capturas.' },
      { key: 'join', label: 'Unir las líneas de cada párrafo', type: 'checkbox', value: false },
    ],
    note: 'Necesita conexión a internet: la primera vez descarga el motor y el idioma (unos 5 MB). Funciona mejor con fotos nítidas y bien iluminadas.',
    run: ocr,
  },
];
