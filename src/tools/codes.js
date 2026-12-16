import { encode, loadImage, makeCanvas } from '../lib/image.js';

/* Encrypt files with a password */

// File layout: MAGIC, salt, IV, then AES-256-GCM of [name length (2 bytes), name, contents].
const MAGIC = new TextEncoder().encode('TEU-AES1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const ITERATIONS = 600_000;
const SUFFIX = '.cifrado';

async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

async function encryptFile(file, password) {
  const name = new TextEncoder().encode(file.name).slice(0, 65535);
  const plain = new Uint8Array(2 + name.length + file.size);
  new DataView(plain.buffer).setUint16(0, name.length);
  plain.set(name, 2);
  plain.set(new Uint8Array(await file.arrayBuffer()), 2 + name.length);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt), plain);
  return { blob: new Blob([MAGIC, salt, iv, sealed], { type: 'application/octet-stream' }), name: `${file.name}${SUFFIX}` };
}

async function decryptFile(file, password) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = MAGIC.length + SALT_BYTES + IV_BYTES;
  if (bytes.length < header || MAGIC.some((b, i) => bytes[i] !== b)) throw new Error(`${file.name} no fue cifrado con esta herramienta.`);
  const salt = bytes.subarray(MAGIC.length, MAGIC.length + SALT_BYTES);
  const iv = bytes.subarray(MAGIC.length + SALT_BYTES, header);
  let plain;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt), bytes.subarray(header)));
  } catch {
    throw new Error(`Contraseña incorrecta, o ${file.name} está dañado.`);
  }
  const length = new DataView(plain.buffer).getUint16(0);
  const name = new TextDecoder().decode(plain.subarray(2, 2 + length)) || file.name.replace(SUFFIX, '');
  return { blob: new Blob([plain.subarray(2 + length)]), name };
}

async function cipher({ files, v, progress }) {
  if (!v.password) throw new Error('Escribe la contraseña.');
  if (v.mode === 'encrypt' && v.password.length < 8) throw new Error('Usa una contraseña de al menos 8 caracteres.');
  const results = [];
  for (const [i, file] of files.entries()) {
    results.push(await (v.mode === 'encrypt' ? encryptFile(file, v.password) : decryptFile(file, v.password)));
    progress((i + 1) / files.length);
  }
  return results;
}

/* Barcodes */

// Code 128: bar and space widths of each symbol value; 106 is the stop symbol.
const CODE128 = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 ' +
  '232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 ' +
  '313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 ' +
  '111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 ' +
  '114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'
).split(' ');
const START_B = 104;
const START_C = 105;

/** Modules (true = bar) of a Code 128 symbol for `text`. */
function code128(text) {
  if (!text) throw new Error('Escribe el contenido del código.');
  let values;
  if (/^(\d\d)+$/.test(text)) {
    // Only digits in pairs: set C packs two digits per symbol.
    values = [START_C, ...text.match(/\d\d/g).map(Number)];
  } else {
    if (/[^\x20-\x7e]/.test(text)) throw new Error('Code 128 solo admite letras sin tildes, números y signos básicos.');
    values = [START_B, ...[...text].map((c) => c.charCodeAt(0) - 32)];
  }
  const check = values.reduce((sum, value, i) => sum + value * (i || 1), 0) % 103;
  const bits = [];
  for (const value of [...values, check, 106]) {
    [...CODE128[value]].forEach((width, i) => bits.push(...Array(Number(width)).fill(i % 2 === 0)));
  }
  return { bits, label: text };
}

const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_R = EAN_L.map((code) => [...code].map((b) => (b === '0' ? '1' : '0')).join(''));
const EAN_G = EAN_R.map((code) => [...code].reverse().join(''));
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

const eanCheck = (digits) => (10 - ([...digits].reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 3 : 1), 0) % 10)) % 10;

/** Modules of an EAN-13 (or a UPC-A, which is an EAN-13 starting with 0). */
function ean13(text, upc) {
  let digits = text.replace(/\s/g, '');
  const full = upc ? 12 : 13;
  if (!new RegExp(`^\\d{${full - 1},${full}}$`).test(digits)) throw new Error(`${upc ? 'UPC-A' : 'EAN-13'} lleva ${full - 1} dígitos (o ${full} con el de control).`);
  if (upc) digits = `0${digits}`;
  const check = eanCheck(digits.slice(0, 12));
  if (digits.length === 13 && Number(digits[12]) !== check) throw new Error(`El dígito de control no es correcto: debería ser ${check}.`);
  digits = digits.slice(0, 12) + check;
  const parity = EAN_PARITY[digits[0]];
  let pattern = '101';
  for (let i = 1; i <= 6; i++) pattern += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[digits[i]];
  pattern += '01010';
  for (let i = 7; i <= 12; i++) pattern += EAN_R[digits[i]];
  pattern += '101';
  return { bits: [...pattern].map((b) => b === '1'), label: upc ? digits.slice(1) : digits };
}

const MODULE = 3;
const QUIET = 10;
const BAR_HEIGHT = 120;

/**
 * The bars as SVG. `v`: color, background (or transparent), module (width of the thinnest bar in px),
 * height of the bars in px and whether the number goes under them.
 */
function barcodeSvg({ bits, label }, v) {
  const module = Number(v.module) || MODULE;
  const barHeight = Number(v.height) || BAR_HEIGHT;
  const textHeight = v.label === false ? 0 : Math.round(module * 10);
  const width = (bits.length + 2 * QUIET) * module;
  const height = barHeight + textHeight;
  let path = '';
  for (let i = 0; i < bits.length; i++) {
    if (!bits[i] || bits[i - 1]) continue;
    let run = 1;
    while (bits[i + run]) run++;
    path += `M${(QUIET + i) * module} 0h${run * module}v${barHeight}h-${run * module}z`;
  }
  const text = label.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);
  const back = v.transparent ? '' : `<rect width="100%" height="100%" fill="${v.background || '#fff'}"/>`;
  const caption = textHeight ? `<text x="${width / 2}" y="${height - module * 2.5}" font-family="monospace" font-size="${module * 7.3}" text-anchor="middle" fill="${v.color}">${text}</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${back}<path fill="${v.color}" d="${path}"/>${caption}</svg>`;
}

async function barcode({ text, v }) {
  const value = text.trim();
  const symbol = v.type === 'code128' ? code128(value) : ean13(value, v.type === 'upc');
  const svg = barcodeSvg(symbol, v);
  const svgBlob = new Blob([svg], { type: 'image/svg+xml' });
  const img = await loadImage(new File([svgBlob], 'codigo.svg', { type: 'image/svg+xml' }));
  const canvas = makeCanvas(img.naturalWidth, img.naturalHeight);
  canvas.getContext('2d').drawImage(img, 0, 0);
  const name = `codigo-${symbol.label.replace(/[^\w-]+/g, '_').slice(0, 40)}`;
  return [{ blob: await encode(canvas, 'image/png'), name: `${name}.png` }, { blob: svgBlob, name: `${name}.svg` }];
}

/* JWT */

function base64UrlJson(part, label) {
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error(`La parte «${label}» no es JSON en Base64URL.`);
  }
}

function jwt({ text }) {
  const parts = text.trim().replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) throw new Error('Un JWT tiene tres partes separadas por puntos.');
  const header = base64UrlJson(parts[0], 'encabezado');
  const payload = base64UrlJson(parts[1], 'contenido');
  const dates = ['iat', 'nbf', 'exp']
    .filter((key) => typeof payload[key] === 'number')
    .map((key) => `${{ iat: 'Emitido', nbf: 'Válido desde', exp: 'Caduca' }[key]}: ${new Date(payload[key] * 1000).toLocaleString('es')}`);
  if (typeof payload.exp === 'number') dates.push(payload.exp * 1000 < Date.now() ? 'Estado: caducado' : 'Estado: vigente');
  return [
    `Encabezado:\n${JSON.stringify(header, null, 2)}`,
    `Contenido:\n${JSON.stringify(payload, null, 2)}`,
    dates.length ? dates.join('\n') : null,
    'La firma no se comprueba: eso necesita la clave del servidor.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/* Time zones */

// Browsers list UTC under its own name only sometimes.
const ZONES = (() => {
  try {
    return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'UTC')];
  } catch {
    return ['UTC', 'America/Bogota', 'America/Mexico_City', 'America/New_York', 'Europe/Madrid'];
  }
})();
const LOCAL_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const COMMON_ZONES = [
  'America/Bogota', 'America/Mexico_City', 'America/Lima', 'America/Santiago', 'America/Argentina/Buenos_Aires', 'America/Caracas',
  'America/New_York', 'America/Los_Angeles', 'Europe/Madrid', 'Europe/London', 'Asia/Tokyo', 'UTC',
];

/** Minutes `zone` is ahead of UTC at the instant `ms`. */
function zoneOffset(ms, zone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, Number(p.value)]),
  );
  return (Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(ms / 1000) * 1000) / 60000;
}

function timeZones({ v }) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v.when);
  if (!match) throw new Error('Elige la fecha y la hora.');
  const [, y, mo, d, hh, mm] = match.map(Number);
  const wall = Date.UTC(y, mo - 1, d, hh, mm);
  // The offset depends on the instant itself (summer time), so it is worked out twice.
  let ms = wall - zoneOffset(wall, v.from) * 60000;
  ms = wall - zoneOffset(ms, v.from) * 60000;
  const show = (zone) => {
    const time = new Date(ms).toLocaleString('es', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const offset = zoneOffset(ms, zone);
    const sign = offset < 0 ? '−' : '+';
    const utc = `UTC${sign}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`;
    return `${zone.replace(/_/g, ' ').padEnd(32)} ${time}  (${utc})`;
  };
  const zones = [...new Set([v.to, ...COMMON_ZONES])].filter((z) => z !== v.from);
  return [`${show(v.from)}  ← origen`, '', ...zones.map(show)].join('\n');
}

/* Number bases */

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';

function parseBig(text, radix) {
  const clean = text.trim().toLowerCase().replace(/[\s_]/g, '');
  const negative = clean.startsWith('-');
  const body = clean.replace(/^-/, '').replace(radix === 16 ? /^0x/ : radix === 2 ? /^0b/ : radix === 8 ? /^0o/ : /^$/, '');
  if (!body) throw new Error('Escribe un número.');
  let n = 0n;
  for (const c of body) {
    const d = DIGITS.indexOf(c);
    if (d < 0 || d >= radix) throw new Error(`«${c}» no es un dígito en base ${radix}.`);
    n = n * BigInt(radix) + BigInt(d);
  }
  return negative ? -n : n;
}

function bases({ text, v }) {
  const n = parseBig(text, Number(v.from));
  const group = (s, size) => s.replace(new RegExp(`\\B(?=(\\w{${size}})+$)`, 'g'), ' ');
  return [
    `Decimal:      ${n.toString(10)}`,
    `Hexadecimal:  ${n.toString(16).toUpperCase()}`,
    `Octal:        ${n.toString(8)}`,
    `Binario:      ${group(n.toString(2), 4)}`,
    `Base 36:      ${n.toString(36).toUpperCase()}`,
  ].join('\n');
}

/* Days between dates */

function dayCount({ v }) {
  const day = (text) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!m) throw new Error('Elige las dos fechas.');
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };
  const a = day(v.from);
  const b = day(v.to);
  const [start, end] = a <= b ? [a, b] : [b, a];
  const days = (end - start) / 86_400_000;
  let workdays = 0;
  for (let t = start; t < end; t += 86_400_000) {
    const weekday = new Date(t).getUTCDay();
    if (weekday !== 0 && weekday !== 6) workdays++;
  }
  // Calendar difference: whole months from the start (the day clamped to shorter months), then days.
  const addMonths = (t, n) => {
    const d = new Date(t);
    const month = d.getUTCMonth() + n;
    const last = new Date(Date.UTC(d.getUTCFullYear(), month + 1, 0)).getUTCDate();
    return Date.UTC(d.getUTCFullYear(), month, Math.min(d.getUTCDate(), last));
  };
  const s = new Date(start);
  const e = new Date(end);
  let total = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + e.getUTCMonth() - s.getUTCMonth();
  if (addMonths(start, total) > end) total--;
  const rest = (end - addMonths(start, total)) / 86_400_000;
  const years = Math.floor(total / 12);
  const months = total % 12;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const plus = v.add ? new Date(a + v.add * 86_400_000).toLocaleDateString('es', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : null;
  return [
    `${plural(days, 'día', 'días')} (${plural(Math.floor(days / 7), 'semana', 'semanas')} y ${plural(days % 7, 'día', 'días')})`,
    `${plural(years, 'año', 'años')}, ${plural(months, 'mes', 'meses')} y ${plural(rest, 'día', 'días')}`,
    `${plural(workdays, 'día hábil', 'días hábiles')} (de lunes a viernes, sin contar festivos)`,
    plus && `\nLa primera fecha más ${plural(v.add, 'día', 'días')}: ${plus}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/* Numbers in words (Spanish) */

const UNITS = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const HUNDREDS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

function below1000(n) {
  if (n === 100) return 'cien';
  const h100 = Math.floor(n / 100);
  const r = n % 100;
  const tail = r < 30 ? UNITS[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` y ${UNITS[r % 10]}` : ''}`;
  return [HUNDREDS[h100], tail].filter(Boolean).join(' ');
}

/** "uno" before a noun: "un millón", "veintiún mil". */
const apocope = (text) => text.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');

/** `n` (a whole number below 10^18) in Spanish words. */
function words(n) {
  if (n === 0n) return 'cero';
  const groups = [
    [10n ** 12n, 'billón', 'billones'],
    [10n ** 6n, 'millón', 'millones'],
  ];
  for (const [size, one, many] of groups) {
    if (n >= size) {
      const count = n / size;
      const rest = n % size;
      const head = count === 1n ? `un ${one}` : `${apocope(words(count))} ${many}`;
      return rest ? `${head} ${words(rest)}` : head;
    }
  }
  const value = Number(n);
  const thousands = Math.floor(value / 1000);
  const rest = value % 1000;
  const head = thousands === 0 ? '' : thousands === 1 ? 'mil' : `${apocope(below1000(thousands))} mil`;
  return [head, below1000(rest)].filter(Boolean).join(' ');
}

function numberWords({ text, v }) {
  const clean = text.trim().replace(/\s/g, '');
  // "1.234.567,89" or "1,234,567.89": the last separator followed by one or two digits is the decimal one.
  const match = /^(-?)([\d.,]*?)(?:[.,](\d{1,2}))?$/.exec(clean);
  if (!match || !/\d/.test(match[2] + (match[3] || ''))) throw new Error('Escribe un número, por ejemplo 1.250.000,50.');
  const whole = BigInt(match[2].replace(/[.,]/g, '') || '0');
  if (whole >= 10n ** 18n) throw new Error('El número es demasiado grande.');
  const cents = match[3] ? Number(match[3].padEnd(2, '0')) : 0;
  let result = words(whole);
  if (v.style === 'money') {
    const currency = v.currency.trim() || 'pesos';
    // "un millón de pesos", "dos millones de pesos".
    const de = whole > 0n && whole % 1_000_000n === 0n ? ' de' : '';
    const single = currency.replace(/([^aeiou])es$/, '$1').replace(/s$/, '');
    result = `${apocope(result)}${de} ${whole === 1n ? single : currency}`;
    if (cents) result += ` con ${apocope(words(BigInt(cents)))} centavo${cents === 1 ? '' : 's'}`;
    result += v.upper ? ' M/CTE' : '';
  } else if (cents) result += ` con ${words(BigInt(cents))}`;
  if (match[1]) result = `menos ${result}`;
  return v.upper ? result.toUpperCase() : result.charAt(0).toUpperCase() + result.slice(1);
}

const now = () => {
  const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
};

export default [
  {
    id: 'archivo-cifrar',
    name: 'Cifrar archivos con contraseña',
    desc: 'Protege cualquier archivo con AES-256 antes de enviarlo por correo o WhatsApp, y descífralo después.',
    cat: 'utilidades',
    files: { accept: '', multiple: true, preview: false },
    action: 'Aplicar',
    fields: [
      {
        key: 'mode',
        label: 'Qué hacer',
        type: 'select',
        value: 'encrypt',
        options: [
          ['encrypt', 'Cifrar'],
          ['decrypt', 'Descifrar'],
        ],
      },
      { key: 'password', label: 'Contraseña', type: 'password', autocomplete: 'new-password' },
    ],
    note: 'Si olvidas la contraseña no hay forma de recuperar el archivo. Para abrirlo, quien lo reciba usa esta misma herramienta y la contraseña.',
    run: cipher,
  },
  {
    id: 'codigo-barras',
    name: 'Generar código de barras',
    desc: 'Code 128, EAN-13 y UPC-A en PNG o SVG, para productos, inventario o etiquetas.',
    cat: 'utilidades',
    live: true,
    text: { placeholder: '7701234567890' },
    fields: [
      {
        key: 'type', group: 'Código',
        label: 'Tipo',
        type: 'select',
        value: 'code128',
        options: [
          ['code128', 'Code 128 (texto y números)'],
          ['ean13', 'EAN-13 (productos)'],
          ['upc', 'UPC-A (productos de EE. UU.)'],
        ],
      },
      { key: 'color', group: 'Colores', label: 'Color', type: 'color', value: '#000000' },
      { key: 'module', group: 'Tamaño', label: 'Grosor de las barras (px)', type: 'number', min: 1, max: 10, value: 3, hint: 'Más grueso = más ancho y más fácil de leer.' },
      { key: 'height', group: 'Tamaño', label: 'Alto de las barras (px)', type: 'number', min: 20, max: 600, value: 120 },
      { key: 'label', group: 'Tamaño', label: 'Mostrar el número debajo', type: 'checkbox', value: true },
      { key: 'transparent', group: 'Colores', label: 'Fondo transparente', type: 'checkbox', value: false },
      { key: 'background', group: 'Colores', label: 'Color de fondo', type: 'color', value: '#ffffff', when: (v) => !v.transparent },
    ],
    run: barcode,
  },
  {
    id: 'texto-jwt',
    name: 'Decodificar JWT',
    desc: 'Muestra el encabezado, el contenido y la caducidad de un token JWT sin enviarlo a ningún sitio.',
    cat: 'texto',
    live: true,
    text: { placeholder: 'eyJhbGciOi…' },
    run: jwt,
  },
  {
    id: 'zonas-horarias',
    name: 'Conversor de zonas horarias',
    desc: 'Qué hora es en otras ciudades a una hora dada, con horario de verano incluido.',
    cat: 'utilidades',
    live: true,
    fields: [
      { key: 'when', label: 'Fecha y hora', type: 'datetime-local', value: now() },
      { key: 'from', label: 'Zona de origen', type: 'select', value: LOCAL_ZONE, options: ZONES },
      { key: 'to', label: 'Zona de destino', type: 'select', value: 'UTC', options: ZONES, hint: 'Se muestra también en las zonas más usadas.' },
    ],
    run: timeZones,
  },
  {
    id: 'bases-numericas',
    name: 'Conversor de bases numéricas',
    desc: 'Pasa números entre decimal, binario, octal, hexadecimal y base 36.',
    cat: 'utilidades',
    live: true,
    text: { placeholder: '255' },
    fields: [
      {
        key: 'from',
        label: 'El número está en',
        type: 'select',
        value: '10',
        options: [
          ['10', 'Decimal'],
          ['16', 'Hexadecimal'],
          ['2', 'Binario'],
          ['8', 'Octal'],
          ['36', 'Base 36'],
        ],
      },
    ],
    run: bases,
  },
  {
    id: 'dias-entre-fechas',
    name: 'Días entre fechas',
    desc: 'Cuenta días, semanas, meses y días hábiles entre dos fechas, o suma días a una fecha.',
    cat: 'utilidades',
    live: true,
    fields: [
      { key: 'from', label: 'Desde', type: 'date', value: now().slice(0, 10) },
      { key: 'to', label: 'Hasta', type: 'date', value: now().slice(0, 10) },
      { key: 'add', label: 'Sumar días a la primera fecha', type: 'number', step: 1, value: 0 },
    ],
    run: dayCount,
  },
  {
    id: 'numeros-letras',
    name: 'Números a letras',
    desc: 'Escribe una cantidad en palabras, para cheques, facturas y recibos.',
    cat: 'texto',
    live: true,
    text: { placeholder: '1.250.000,50' },
    fields: [
      {
        key: 'style',
        label: 'Formato',
        type: 'select',
        value: 'money',
        options: [
          ['money', 'Dinero'],
          ['plain', 'Solo el número'],
        ],
      },
      { key: 'currency', label: 'Moneda', value: 'pesos' },
      { key: 'upper', label: 'En mayúsculas (con M/CTE para dinero)', type: 'checkbox', value: false },
    ],
    run: numberWords,
  },
];
