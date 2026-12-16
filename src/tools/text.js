import { encode } from '../lib/image.js';
import { base, ext } from '../ui.js';

const LOREM =
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum'.split(
    ' ',
  );

/** Unbiased random integer in [0, max) from the crypto source. */
function randomInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const buffer = new Uint32Array(1);
  do crypto.getRandomValues(buffer);
  while (buffer[0] >= limit);
  return buffer[0] % max;
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text) {
  let binary;
  try {
    binary = atob(text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    throw new Error('El texto no es Base64 válido.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    throw new Error('El contenido decodificado no es texto UTF-8.');
  }
}

async function hash(data, algorithm, output = 'hex') {
  if (!crypto.subtle) throw new Error('El cálculo de hash requiere HTTPS o localhost.');
  const digest = new Uint8Array(await crypto.subtle.digest(algorithm, data));
  if (output === 'base64') return toBase64(digest);
  const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
  return output === 'HEX' ? hex.toUpperCase() : hex;
}

const words = (text) => text.match(/[\p{L}\p{N}]+/gu) || [];
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
const plain = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');

const CASES = {
  upper: (t) => t.toUpperCase(),
  lower: (t) => t.toLowerCase(),
  title: (t) => t.toLowerCase().replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_, sep, letter) => sep + letter.toUpperCase()),
  sentence: (t) => t.toLowerCase().replace(/(^\s*|[.!?¿¡]\s+)(\p{L})/gu, (_, sep, letter) => sep + letter.toUpperCase()),
  camel: (t) => words(plain(t)).map((w, i) => (i ? capital(w) : w.toLowerCase())).join(''),
  snake: (t) => words(plain(t)).map((w) => w.toLowerCase()).join('_'),
  kebab: (t) => words(plain(t)).map((w) => w.toLowerCase()).join('-'),
  pascal: (t) => words(plain(t)).map(capital).join(''),
  constant: (t) => words(plain(t)).map((w) => w.toUpperCase()).join('_'),
  invert: (t) => [...t].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(''),
  alternate: (t) => {
    let i = 0;
    return [...t].map((c) => (/\p{L}/u.test(c) ? (i++ % 2 ? c.toUpperCase() : c.toLowerCase()) : c)).join('');
  },
  plain: (t) => plain(t),
};

function count(text) {
  const wordCount = words(text).length;
  return [
    `Caracteres: ${[...text].length}`,
    `Caracteres sin espacios: ${[...text.replace(/\s/g, '')].length}`,
    `Palabras: ${wordCount}`,
    `Líneas: ${text.split('\n').length}`,
    `Párrafos: ${text.split(/\n\s*\n/).filter((p) => p.trim()).length}`,
    `Lectura estimada: ${Math.max(1, Math.round(wordCount / 200))} min`,
    `En voz alta: ${Math.max(1, Math.round(wordCount / 130))} min`,
    `Frases: ${(text.match(/[^.!?…]+[.!?…]+/g) || []).length}`,
    // The most used words of four letters or more ("de", "que"… say little about a text).
    `Más repetidas: ${top(text)}`,
  ].join('\n');
}

function top(text) {
  const tally = new Map();
  for (const w of words(text.toLowerCase())) if ([...w].length >= 4) tally.set(w, (tally.get(w) || 0) + 1);
  const list = [...tally].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 5);
  return list.length ? list.map(([w, n]) => `${w} (${n})`).join(', ') : '—';
}

function lines(text, v) {
  let list = text.split('\n');
  if (v.trim) list = list.map((line) => line.trim());
  if (v.noEmpty) list = list.filter((line) => line.trim());
  const key = (line) => (v.ignoreCase ? plain(line.toLowerCase()) : line);
  if (v.unique) {
    const seen = new Set();
    list = list.filter((line) => !seen.has(key(line)) && seen.add(key(line)));
  }
  const compare = (a, b) => key(a).localeCompare(key(b), 'es', { numeric: true, sensitivity: v.ignoreCase ? 'base' : 'variant' });
  if (v.order === 'az' || v.order === 'za') list.sort(compare);
  if (v.order === 'number') list.sort((a, b) => (parseFloat(a.replace(',', '.')) || 0) - (parseFloat(b.replace(',', '.')) || 0));
  if (v.order === 'length') list.sort((a, b) => [...a].length - [...b].length || compare(a, b));
  if (v.order === 'shuffle') {
    for (let i = list.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [list[i], list[j]] = [list[j], list[i]];
    }
  }
  if (v.order === 'za' || v.order === 'reverse') list.reverse();
  const width = String(list.length).length;
  return list.map((line, i) => `${v.number ? `${String(i + 1).padStart(width, ' ')}. ` : ''}${v.prefix || ''}${line}${v.suffix || ''}`).join('\n');
}

function lorem(v) {
  if (!(v.paragraphs >= 1 && v.paragraphs <= 1000)) throw new Error('La cantidad debe estar entre 1 y 1000.');
  if (v.unit === 'words') {
    const list = Array.from({ length: v.paragraphs }, () => LOREM[randomInt(LOREM.length)]);
    if (v.classic !== false) list.splice(0, 2, 'lorem', 'ipsum');
    const text = list.slice(0, v.paragraphs).join(' ');
    return `${capital(text.charAt(0))}${text.slice(1)}.`;
  }
  const sentence = () => {
    const length = 6 + randomInt(10);
    const text = Array.from({ length }, () => LOREM[randomInt(LOREM.length)]).join(' ');
    return `${capital(text.charAt(0))}${text.slice(1)}.`;
  };
  if (v.unit === 'sentences') {
    const list = Array.from({ length: v.paragraphs }, sentence);
    if (v.classic !== false) list[0] = 'Lorem ipsum dolor sit amet.';
    return list.join(' ');
  }
  return Array.from({ length: v.paragraphs }, (_, i) => {
    const body = Array.from({ length: 3 + randomInt(4) }, sentence).join(' ');
    return i === 0 && v.classic !== false ? `Lorem ipsum dolor sit amet. ${body}` : body;
  }).join(v.html ? '' : '\n\n');
}

function password(v) {
  // Without the characters that are easy to mix up when reading or typing: 0 O o, 1 l I, 5 S…
  const clear = (set) => (v.similar ? set.replace(/[0Oo1lI5S2Z|`'";:,.]/g, '') : set);
  const sets = [
    v.lower && clear('abcdefghijklmnopqrstuvwxyz'),
    v.upper && clear('ABCDEFGHIJKLMNOPQRSTUVWXYZ'),
    v.digits && clear('0123456789'),
    v.symbols && clear('!@#$%^&*()-_=+[]{};:,.?'),
  ].filter(Boolean);
  if (!sets.length) throw new Error('Marca al menos un tipo de carácter.');
  if (!(v.length >= sets.length && v.length <= 256)) throw new Error(`La longitud debe estar entre ${sets.length} y 256.`);
  if (!(v.count >= 1 && v.count <= 100)) throw new Error('La cantidad debe estar entre 1 y 100.');
  const all = sets.join('');
  const one = () => {
    // One character from every chosen set, the rest from all of them, then shuffled.
    const chars = sets.map((set) => set[randomInt(set.length)]);
    while (chars.length < v.length) chars.push(all[randomInt(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  };
  const bits = Math.round(v.length * Math.log2(all.length));
  const strength = bits >= 100 ? 'muy fuerte' : bits >= 75 ? 'fuerte' : bits >= 50 ? 'aceptable' : 'débil';
  return `${Array.from({ length: v.count }, one).join('\n')}\n\nFuerza: ${strength} (${bits} bits de entropía).`;
}

/**
 * UUID v7: the time in milliseconds first, so they sort by creation date (good as database keys), then
 * random bits; v4: all random.
 */
function uuid(version) {
  if (version !== '7') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let ms = Date.now();
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function color(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const [rf, gf, bf] = [r / 255, g / 255, b / 255];
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const delta = max - min;
  const light = (max + min) / 2;
  const saturation = delta ? delta / (1 - Math.abs(2 * light - 1)) : 0;
  let hue = 0;
  if (delta) {
    if (max === rf) hue = ((gf - bf) / delta) % 6;
    else if (max === gf) hue = (bf - rf) / delta + 2;
    else hue = (rf - gf) / delta + 4;
  }
  hue = Math.round(hue * 60 + 360) % 360;
  const k = 1 - max;
  const cmyk = k === 1 ? [0, 0, 0, 100] : [rf, gf, bf].map((c) => Math.round(((1 - c - k) / (1 - k)) * 100)).concat(Math.round(k * 100));
  const hsv = [hue, Math.round((max ? delta / max : 0) * 100), Math.round(max * 100)];
  // Contrast with white and black text, as WCAG measures it: 4.5 or more reads well.
  const lum = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const L = 0.2126 * lum(rf) + 0.7152 * lum(gf) + 0.0722 * lum(bf);
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const [onWhite, onBlack] = [ratio(L, 1), ratio(L, 0)];
  const grade = (x) => `${x.toFixed(2)}:1 ${x >= 7 ? '(AAA)' : x >= 4.5 ? '(AA)' : x >= 3 ? '(solo texto grande)' : '(no se lee bien)'}`;
  const toHex = (rgb) => `#${rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  const mix = (target, t) => toHex([r, g, b].map((c, i) => c + (target[i] - c) * t));
  const lighter = [0.2, 0.4, 0.6, 0.8].map((t) => mix([255, 255, 255], t));
  const darker = [0.2, 0.4, 0.6, 0.8].map((t) => mix([0, 0, 0], t));
  return [
    `HEX: ${hex.toUpperCase()}`,
    `RGB: rgb(${r}, ${g}, ${b})`,
    `HSL: hsl(${hue}, ${Math.round(saturation * 100)}%, ${Math.round(light * 100)}%)`,
    `HSV: ${hsv[0]}°, ${hsv[1]}%, ${hsv[2]}%`,
    `CMYK: ${cmyk.join('%, ')}%`,
    '',
    `Contraste con texto blanco: ${grade(onWhite)}`,
    `Contraste con texto negro: ${grade(onBlack)}`,
    `Mejor texto encima: ${onWhite >= onBlack ? 'blanco' : 'negro'}`,
    '',
    `Complementario: ${toHex([255 - r, 255 - g, 255 - b])}`,
    `Más claros: ${lighter.join('  ')}`,
    `Más oscuros: ${darker.join('  ')}`,
  ].join('\n');
}

function timestamp(input) {
  const text = input.trim();
  let date;
  if (!text) date = new Date();
  // Values below 1e11 are seconds (until year 5138); larger ones are milliseconds.
  else if (/^-?\d+(\.\d+)?$/.test(text)) date = new Date(Math.abs(Number(text)) < 1e11 ? Number(text) * 1000 : Number(text));
  else date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error('No se reconoce la fecha. Usa un timestamp Unix o un formato como 2026-11-10 14:30.');
  return [
    `Unix (segundos): ${Math.floor(date.getTime() / 1000)}`,
    `Unix (milisegundos): ${date.getTime()}`,
    `ISO 8601 (UTC): ${date.toISOString()}`,
    `Hora local: ${date.toLocaleString('es', { dateStyle: 'full', timeStyle: 'long' })}`,
  ].join('\n');
}

async function qr({ text, v }) {
  const { default: QRCode } = await import('qrcode');
  let canvas;
  try {
    const options = { width: v.size, margin: v.margin ?? 2, errorCorrectionLevel: v.level, color: { dark: v.dark, light: v.light } };
    // SVG stays sharp at any size, for print.
    if (v.format === 'svg') {
      const svg = await QRCode.toString(text, { ...options, type: 'svg' });
      return { blob: new Blob([svg], { type: 'image/svg+xml' }), name: 'codigo-qr.svg' };
    }
    canvas = await QRCode.toCanvas(text, options);
  } catch (error) {
    throw new Error(/too big/i.test(error.message) ? 'El texto es demasiado largo para un código QR.' : error.message);
  }
  return { blob: await encode(canvas, 'image/png'), name: 'codigo-qr.png' };
}

async function zipCreate({ files, v = {}, progress }) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const seen = new Map();
  for (const file of files) {
    const n = seen.get(file.name) || 0;
    seen.set(file.name, n + 1);
    zip.file(n ? file.name.replace(/(\.[^.]*)?$/, `-${n}$1`) : file.name, file);
  }
  const level = Number(v.level ?? 6);
  // Level 0 only stores: fast for photos and videos, which barely shrink anyway.
  const options = level ? { compression: 'DEFLATE', compressionOptions: { level } } : { compression: 'STORE' };
  const blob = await zip.generateAsync({ type: 'blob', ...options }, ({ percent }) => progress(percent / 100));
  const name = v.name?.trim() ? v.name.trim().replace(/\.zip$/i, '') : files.length === 1 ? base(files[0].name) : 'archivos';
  return { blob, name: `${name}.zip` };
}

/** Reads 7z, RAR, TAR, GZ and other formats with libarchive (WebAssembly, loaded only when needed). */
async function archiveEntries(file, progress) {
  const { Archive } = await import('libarchive.js');
  Archive.init({ workerUrl: new URL('/libarchive/worker-bundle.js', location.href).href });
  let archive;
  try {
    archive = await Archive.open(file);
    if (await archive.hasEncryptedData()) throw new Error('encrypted');
  } catch {
    throw new Error('No se pudo abrir el archivo: no es un comprimido compatible o está protegido con contraseña.');
  }
  // After extractFiles() the listing holds the extracted files themselves.
  await archive.extractFiles();
  const entries = (await archive.getFilesArray()).filter((e) => e.file instanceof File).map((e) => ({ blob: e.file, path: `${e.path}${e.file.name}` }));
  progress(1);
  await archive.close();
  return entries;
}

async function zipEntries(file, progress) {
  const { default: JSZip } = await import('jszip');
  let zip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('El archivo no es un ZIP válido o está protegido con contraseña.');
  }
  const files = Object.values(zip.files).filter((entry) => !entry.dir);
  const entries = [];
  for (const [i, entry] of files.entries()) {
    entries.push({ blob: await entry.async('blob'), path: entry.name });
    progress((i + 1) / files.length);
  }
  return entries;
}

async function archiveExtract({ file, v, progress }) {
  // JSZip is already part of the app; everything else needs libarchive.
  const entries = ext(file.name) === 'zip' ? await zipEntries(file, progress) : await archiveEntries(file, progress);
  if (!entries.length) throw new Error('El comprimido no contiene archivos.');
  if (v.output === 'zip') {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    for (const { blob, path } of entries) zip.file(path, blob);
    return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), name: `${base(file.name.replace(/\.tar(\.\w+)$/i, '$1'))}.zip` };
  }
  // Entry names come from the archive: flatten the path so it is a plain file name.
  return entries.map(({ blob, path }) => ({ blob, name: path.replace(/[\\/]+/g, '_') }));
}

const algorithm = { key: 'algorithm', label: 'Algoritmo', type: 'select', value: 'SHA-256', options: ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'] };
const hashOutput = {
  key: 'output',
  label: 'Resultado en',
  type: 'select',
  value: 'hex',
  options: [
    ['hex', 'Hexadecimal (minúsculas)'],
    ['HEX', 'Hexadecimal (MAYÚSCULAS)'],
    ['base64', 'Base64'],
  ],
};
const text = (tool) => ({ cat: 'texto', text: true, live: true, ...tool });
const util = (tool) => ({ cat: 'utilidades', ...tool });

export default [
  text({ id: 'texto-contar', name: 'Contador de palabras', desc: 'Cuenta caracteres, palabras, líneas y párrafos.', run: ({ text: t }) => count(t) }),
  text({
    id: 'texto-mayusculas',
    name: 'Mayúsculas y minúsculas',
    desc: 'Cambia a MAYÚSCULAS, minúsculas, Título, camelCase y más.',
    fields: [
      {
        key: 'mode',
        label: 'Convertir a',
        type: 'select',
        value: 'upper',
        options: [
          ['upper', 'MAYÚSCULAS'],
          ['lower', 'minúsculas'],
          ['title', 'Tipo Título'],
          ['sentence', 'Tipo oración'],
          ['camel', 'camelCase'],
          ['snake', 'snake_case'],
          ['kebab', 'kebab-case (slug)'],
          ['pascal', 'PascalCase'],
          ['constant', 'CONSTANTE_EN_MAYÚSCULAS'],
          ['invert', 'iNVERTIR mAYÚSCULAS'],
          ['alternate', 'aLtErNaR'],
          ['plain', 'Quitar tildes'],
        ],
      },
    ],
    run: ({ text: t, v }) => CASES[v.mode](t),
  }),
  text({
    id: 'texto-lineas',
    name: 'Ordenar y limpiar líneas',
    desc: 'Ordena, quita duplicados y líneas vacías.',
    fields: [
      {
        key: 'order', group: 'Orden',
        label: 'Orden',
        type: 'select',
        value: 'az',
        options: [
          ['none', 'Sin ordenar'],
          ['az', 'A → Z'],
          ['za', 'Z → A'],
          ['number', 'Por número (de menor a mayor)'],
          ['length', 'Por longitud (de corta a larga)'],
          ['shuffle', 'Al azar'],
          ['reverse', 'Invertir el orden'],
        ],
      },
      { key: 'unique', group: 'Limpieza', label: 'Quitar duplicados', type: 'checkbox', value: true },
      { key: 'noEmpty', group: 'Limpieza', label: 'Quitar líneas vacías', type: 'checkbox', value: true },
      { key: 'trim', group: 'Limpieza', label: 'Quitar espacios sobrantes', type: 'checkbox', value: true },
      { key: 'ignoreCase', group: 'Orden', label: 'Sin distinguir mayúsculas ni tildes', type: 'checkbox', value: false },
      { key: 'number', group: 'Añadir', label: 'Numerar las líneas', type: 'checkbox', value: false },
      { key: 'prefix', group: 'Añadir', label: 'Añadir al inicio de cada línea', placeholder: '- ' },
      { key: 'suffix', group: 'Añadir', label: 'Añadir al final de cada línea', placeholder: ',' },
    ],
    run: ({ text: t, v }) => lines(t, v),
  }),
  text({
    id: 'texto-json',
    name: 'Formatear JSON',
    desc: 'Valida, ordena o minifica JSON.',
    fields: [
      {
        key: 'mode',
        label: 'Salida',
        type: 'select',
        value: '2',
        options: [
          ['2', 'Sangría de 2 espacios'],
          ['4', 'Sangría de 4 espacios'],
          ['tab', 'Sangría con tabulador'],
          ['0', 'Minificado'],
        ],
      },
      { key: 'sort', label: 'Ordenar las claves A → Z', type: 'checkbox', value: false },
    ],
    run({ text: t, v }) {
      let data;
      try {
        data = JSON.parse(t);
      } catch (error) {
        throw new Error(`JSON inválido: ${error.message}`);
      }
      const sorted = (value) =>
        Array.isArray(value)
          ? value.map(sorted)
          : value && typeof value === 'object'
            ? Object.fromEntries(Object.keys(value).sort((a, b) => a.localeCompare(b)).map((k) => [k, sorted(value[k])]))
            : value;
      return JSON.stringify(v.sort ? sorted(data) : data, null, v.mode === 'tab' ? '\t' : Number(v.mode));
    },
  }),
  text({
    id: 'texto-base64',
    name: 'Base64',
    desc: 'Codifica o decodifica texto en Base64.',
    fields: [
      {
        key: 'mode',
        label: 'Acción',
        type: 'select',
        value: 'encode',
        options: [
          ['encode', 'Codificar'],
          ['decode', 'Decodificar'],
        ],
      },
      { key: 'urlSafe', label: 'Variante para URL (sin + / =)', type: 'checkbox', value: false, when: (v) => v.mode === 'encode' },
    ],
    run: ({ text: t, v }) => {
      if (v.mode !== 'encode') return fromBase64(t);
      const encoded = toBase64(new TextEncoder().encode(t));
      // The URL variant (RFC 4648): - and _ instead of + and /, without = at the end.
      return v.urlSafe ? encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : encoded;
    },
  }),
  text({
    id: 'texto-url',
    name: 'Codificar URL',
    desc: 'Codifica o decodifica texto para URL.',
    fields: [
      {
        key: 'mode',
        label: 'Acción',
        type: 'select',
        value: 'encode',
        options: [
          ['encode', 'Codificar'],
          ['decode', 'Decodificar'],
        ],
      },
      {
        key: 'scope',
        label: 'Qué es el texto',
        type: 'select',
        value: 'part',
        options: [
          ['part', 'Una parte (un parámetro, un nombre): lo codifica todo'],
          ['full', 'Una dirección completa: deja / ? & = como están'],
        ],
        when: (v) => v.mode === 'encode',
      },
    ],
    run({ text: t, v }) {
      if (v.mode === 'encode') return v.scope === 'full' ? encodeURI(t) : encodeURIComponent(t);
      try {
        return decodeURIComponent(t);
      } catch {
        throw new Error('El texto contiene secuencias % inválidas.');
      }
    },
  }),
  text({
    id: 'texto-hash',
    name: 'Hash de texto',
    desc: 'Calcula SHA-1, SHA-256, SHA-384 o SHA-512.',
    fields: [algorithm, hashOutput],
    run: ({ text: t, v }) => hash(new TextEncoder().encode(t), v.algorithm, v.output),
  }),
  {
    id: 'texto-lorem',
    name: 'Lorem ipsum',
    desc: 'Genera texto de relleno.',
    cat: 'texto',
    action: 'Generar',
    fields: [
      { key: 'paragraphs', label: 'Cantidad', type: 'number', min: 1, max: 1000, value: 3 },
      {
        key: 'unit',
        label: 'De',
        type: 'select',
        value: 'paragraphs',
        options: [
          ['paragraphs', 'Párrafos'],
          ['sentences', 'Frases'],
          ['words', 'Palabras'],
        ],
      },
      { key: 'classic', label: 'Empezar por «Lorem ipsum»', type: 'checkbox', value: true },
    ],
    run: ({ v }) => lorem(v),
  },
  util({
    id: 'qr',
    name: 'Generar código QR',
    desc: 'Crea un QR de un enlace o texto.',
    text: { placeholder: 'https://ejemplo.com' },
    live: true,
    fields: [
      { key: 'size', group: 'Tamaño y formato', label: 'Tamaño (px)', type: 'number', min: 64, max: 2048, value: 512, when: (v) => v.format !== 'svg' },
      { key: 'margin', group: 'Tamaño y formato', label: 'Borde en blanco', type: 'number', min: 0, max: 10, value: 2, hint: 'En cuadritos del código. Los lectores necesitan al menos 2 para encontrarlo.' },
      {
        key: 'format', group: 'Tamaño y formato',
        label: 'Formato',
        type: 'select',
        value: 'png',
        options: [
          ['png', 'PNG'],
          ['svg', 'SVG (nítido a cualquier tamaño, para imprimir)'],
        ],
      },
      {
        key: 'level', group: 'Tamaño y formato',
        label: 'Resistencia a daños',
        type: 'select',
        value: 'M',
        options: [
          ['L', 'Baja (código más simple)'],
          ['M', 'Media (normal)'],
          ['Q', 'Alta'],
          ['H', 'Máxima (para poner un logo encima)'],
        ],
        hint: 'Más alta: se sigue leyendo aunque esté sucio, roto o tapado en parte, pero el código lleva más cuadritos.',
      },
      { key: 'dark', group: 'Colores', label: 'Color', type: 'color', value: '#000000' },
      { key: 'light', group: 'Colores', label: 'Fondo', type: 'color', value: '#ffffff' },
    ],
    run: qr,
  }),
  util({
    id: 'contrasena',
    name: 'Generar contraseñas',
    desc: 'Contraseñas aleatorias seguras, creadas en tu equipo.',
    action: 'Generar',
    fields: [
      { key: 'length', group: 'Contraseña', label: 'Longitud', type: 'number', min: 4, max: 256, value: 20 },
      { key: 'count', group: 'Contraseña', label: 'Cantidad', type: 'number', min: 1, max: 100, value: 1 },
      { key: 'lower', group: 'Caracteres', label: 'Minúsculas', type: 'checkbox', value: true },
      { key: 'upper', group: 'Caracteres', label: 'Mayúsculas', type: 'checkbox', value: true },
      { key: 'digits', group: 'Caracteres', label: 'Números', type: 'checkbox', value: true },
      { key: 'symbols', group: 'Caracteres', label: 'Símbolos', type: 'checkbox', value: true },
      { key: 'similar', group: 'Caracteres', label: 'Evitar caracteres parecidos (0 y O, 1 y l…)', type: 'checkbox', value: false },
    ],
    run: ({ v }) => password(v),
  }),
  util({
    id: 'uuid',
    name: 'Generar UUID',
    desc: 'Identificadores únicos UUID v4 o v7, en el formato que necesites.',
    action: 'Generar',
    fields: [
      { key: 'count', label: 'Cantidad', type: 'number', min: 1, max: 1000, value: 5 },
      {
        key: 'version',
        label: 'Versión',
        type: 'select',
        value: '4',
        options: [
          ['4', 'v4 (aleatorio)'],
          ['7', 'v7 (ordenable por fecha, para bases de datos)'],
        ],
      },
      { key: 'upper', label: 'En mayúsculas', type: 'checkbox', value: false },
      { key: 'noHyphens', label: 'Sin guiones', type: 'checkbox', value: false },
      { key: 'braces', label: 'Entre llaves { }', type: 'checkbox', value: false },
    ],
    run({ v }) {
      if (!(v.count >= 1 && v.count <= 1000)) throw new Error('La cantidad debe estar entre 1 y 1000.');
      return Array.from({ length: v.count }, () => {
        let id = uuid(v.version);
        if (v.noHyphens) id = id.replaceAll('-', '');
        if (v.upper) id = id.toUpperCase();
        return v.braces ? `{${id}}` : id;
      }).join('\n');
    },
  }),
  util({
    id: 'color',
    name: 'Convertir color',
    desc: 'Elige un color y obtén HEX, RGB y HSL.',
    live: true,
    fields: [{ key: 'color', label: 'Color', type: 'color', value: '#2563eb' }],
    run: ({ v }) => color(v.color),
  }),
  util({
    id: 'fecha-unix',
    name: 'Convertir fecha y timestamp',
    desc: 'Pasa entre timestamp Unix y fecha legible.',
    live: true,
    fields: [{ key: 'input', label: 'Fecha o número Unix', placeholder: 'Por ejemplo: 2026-11-10 14:30 o 1794268800', hint: 'Vacío = ahora. El número Unix es como los programas guardan las fechas: segundos desde el 1 de enero de 1970.' }],
    run: ({ v }) => timestamp(v.input),
  }),
  util({
    id: 'archivo-hash',
    name: 'Hash de archivo',
    desc: 'Verifica la integridad de un archivo con SHA.',
    files: { accept: '', preview: false },
    action: 'Calcular',
    fields: [algorithm, hashOutput, { key: 'expected', label: 'Comparar con (opcional)', placeholder: 'Pega el hash publicado', hint: 'Dice si coincide, para comprobar una descarga.' }],
    run: async ({ file, v }) => {
      const result = await hash(await file.arrayBuffer(), v.algorithm, v.output);
      const expected = (v.expected || '').trim();
      if (!expected) return result;
      const same = v.output === 'base64' ? expected === result : expected.toLowerCase() === result.toLowerCase();
      return `${result}\n\n${same ? '✓ Coincide con el hash que pegaste.' : '✗ NO coincide con el hash que pegaste.'}`;
    },
  }),
  util({
    id: 'archivo-base64',
    name: 'Archivo a Base64',
    desc: 'Convierte un archivo en una URL de datos (data URI).',
    files: { accept: '' },
    action: 'Convertir',
    fields: [
      {
        key: 'form',
        label: 'Resultado',
        type: 'select',
        value: 'data',
        options: [
          ['data', 'Data URL (data:…;base64,…), para HTML y CSS'],
          ['plain', 'Solo el Base64'],
          ['css', 'Regla CSS url(…)'],
          ['img', 'Etiqueta <img>'],
        ],
      },
    ],
    run: async ({ file, v = {} }) => {
      const b64 = toBase64(new Uint8Array(await file.arrayBuffer()));
      const data = `data:${file.type || 'application/octet-stream'};base64,${b64}`;
      return { plain: b64, css: `background-image: url("${data}");`, img: `<img src="${data}" alt="">` }[v.form] || data;
    },
  }),
  util({
    id: 'zip-crear',
    name: 'Crear ZIP',
    desc: 'Comprime varios archivos en un ZIP.',
    files: { accept: '', multiple: true, preview: false },
    action: 'Comprimir',
    fields: [
      { key: 'name', label: 'Nombre del ZIP', placeholder: 'archivos' },
      {
        key: 'level',
        label: 'Compresión',
        type: 'select',
        value: '6',
        options: [
          ['9', 'Máxima (más lenta)'],
          ['6', 'Normal'],
          ['1', 'Rápida'],
          ['0', 'Sin comprimir (fotos y videos: casi no se reducen)'],
        ],
      },
    ],
    run: zipCreate,
  }),
  util({
    id: 'zip-extraer',
    name: 'Extraer comprimido',
    desc: 'Abre un ZIP, 7z, RAR, TAR o GZ y descarga su contenido, o pásalo a ZIP.',
    files: { accept: '.zip,.7z,.rar,.tar,.gz,.tgz,.bz2,.tbz2,.xz,.txz,.cab,.iso,application/zip', preview: false },
    fields: [
      {
        key: 'output',
        label: 'Resultado',
        type: 'select',
        value: 'files',
        options: [
          ['files', 'Los archivos sueltos'],
          ['zip', 'Un ZIP con todo (convertir a ZIP)'],
        ],
      },
    ],
    note: 'Los formatos distintos de ZIP cargan un módulo de 1 MB la primera vez. Los comprimidos con contraseña no se pueden abrir.',
    action: 'Extraer',
    run: archiveExtract,
  }),
];
