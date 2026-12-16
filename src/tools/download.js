import { ANDROID, DESKTOP } from '../env.js';
import { ensureComponents } from '../lib/components.js';
import { h } from '../ui.js';

// A browser cannot fetch video sites by itself: yt-dlp does it on this computer. The desktop app
// answers on the page's own address; in a browser it is the local server in server/downloader.js.
const SERVER = DESKTOP ? `${location.origin}/api` : 'http://127.0.0.1:47821';
const OFFLINE = DESKTOP
  ? 'No se pudo conectar con el descargador de la app. Cierra TodoEnUno y vuelve a abrirlo.'
  : 'No se encuentra el servidor de descargas. Inícialo en tu equipo con: npm run downloader';

/**
 * Android app: yt-dlp runs on the phone (android/…/DownloaderPlugin.java) and saves the file to
 * Download/TodoEnUno itself, so the result is only a message saying where it went.
 */
let downloaderPlugin;
async function phone() {
  downloaderPlugin ??= (await import('@capacitor/core')).registerPlugin('Downloader');
  return downloaderPlugin;
}

async function downloadOnPhone(url, v, progress) {
  const downloader = await phone();
  const listener = await downloader.addListener('progress', (event) => progress(event.progress));
  try {
    const { location: saved } = await downloader.download({ url: url.href, ...choices(v) });
    return h('p', { class: 'note' }, `Guardado en ${saved}`);
  } catch (error) {
    throw new Error(error.message || String(error));
  } finally {
    listener.remove();
  }
}

/** What yt-dlp knows of the video without downloading it: its -J JSON, read on the phone or this computer. */
async function videoInfo(url) {
  if (ANDROID) {
    try {
      return JSON.parse((await (await phone()).info({ url })).json);
    } catch (error) {
      throw new Error(error.message || String(error));
    }
  }
  if (DESKTOP) await ensureComponents(['yt-dlp']);
  let response;
  try {
    response = await fetch(`${SERVER}/download/info`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
  } catch {
    throw new Error(OFFLINE);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `El servidor respondió ${response.status}.`);
  return data;
}

const clock = (seconds) => {
  const s = Math.round(seconds);
  const hms = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  return (hms[0] ? hms : hms.slice(1)).map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');
};

/**
 * The video qualities in `info` (best first) and its best audio bitrate. A quality is named after the
 * short side, as phones and sites do (a vertical 1080×1920 video is 1080p), and filtered by height.
 */
function qualities(info) {
  const byHeight = new Map();
  let abr = 0;
  for (const f of info.formats || []) {
    if (f.height && f.vcodec !== 'none') {
      const known = byHeight.get(f.height) || { width: 0, fps: 0 };
      byHeight.set(f.height, { width: Math.max(known.width, f.width || 0), fps: Math.max(known.fps, f.fps || 0) });
    }
    // Audio-only tracks: what yt-dlp turns into the MP3 (combined formats report odd bitrates).
    if (f.vcodec === 'none' && f.acodec && f.acodec !== 'none' && f.abr) abr = Math.max(abr, f.abr);
  }
  const video = [...byHeight]
    .sort((a, b) => b[0] - a[0])
    .map(([height, { width, fps }]) => {
      const side = width ? Math.min(width, height) : height;
      const extra = [fps > 31 && `${Math.round(fps)} fps`, width && width < height && 'vertical'].filter(Boolean).join(', ');
      return [String(height), `${side}p${side >= 2160 ? ' (4K)' : side >= 1440 ? ' (2K)' : ''}${extra ? ` · ${extra}` : ''}`];
    });
  return { video, abr: Math.round(abr) };
}

/**
 * Under the fields: once a link is pasted, the video's picture, title and length, and the quality list
 * becomes the one the video really has (it may go up to 4K, or only to 720p).
 */
function infoPanel({ values, control }) {
  const urlInput = control('url');
  const quality = control('quality');
  const standard = [...quality.options].map((o) => [o.value, o.textContent]);
  const picture = h('img', { alt: '', referrerPolicy: 'no-referrer', loading: 'lazy' });
  const title = h('strong', {});
  const details = h('span', { class: 'muted' });
  const message = h('span', { class: 'muted' });
  const el = h('div', { class: 'video-info', hidden: true }, picture, h('div', {}, title, details, message));
  let token = 0;
  let timer = 0;

  function setOptions(list) {
    const keep = quality.value;
    quality.replaceChildren(...list.map(([value, text]) => h('option', { value }, text)));
    quality.value = list.some(([value]) => value === keep) ? keep : '';
    quality.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function look() {
    const mine = ++token;
    let url;
    try {
      url = new URL(values.url.trim());
      if (!/^https?:$/.test(url.protocol)) throw new Error();
    } catch {
      el.hidden = true;
      setOptions(standard);
      return;
    }
    el.hidden = false;
    el.classList.add('loading');
    picture.hidden = true;
    title.textContent = '';
    details.textContent = '';
    message.textContent = 'Leyendo el video…';
    try {
      const info = await videoInfo(url.href);
      if (mine !== token) return;
      const { video, abr } = qualities(info);
      title.textContent = info.title || url.hostname;
      const best = video[0]?.[1].split(' · ')[0];
      details.textContent = [
        info.uploader || info.channel,
        info.duration && clock(info.duration),
        best && `video hasta ${best}`,
        abr && `audio de ${abr} kbps`,
      ]
        .filter(Boolean)
        .join(' · ');
      message.textContent = abr && abr < 320 ? `El audio original es de ${abr} kbps: convertirlo a más no mejora el sonido, solo pesa más.` : '';
      if (info.thumbnail) {
        picture.src = info.thumbnail;
        picture.hidden = false;
      }
      if (video.length) setOptions([['', `La mejor · ${best}`], ...video]);
    } catch (error) {
      if (mine !== token) return;
      message.textContent = `No se pudo leer el video: ${error.message}`;
      setOptions(standard);
    } finally {
      if (mine === token) el.classList.remove('loading');
    }
  }

  // Typing a link letter by letter does not ask yt-dlp about each half-written address.
  urlInput.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(look, 700);
  });
  if (values.url) look();
  return el;
}

const LOSSY = new Set(['mp3', 'm4a', 'ogg', 'opus']);
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', opus: 'audio/ogg', ogg: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac', wav: 'audio/wav', mkv: 'video/x-matroska', mp4: 'video/mp4' };

/** What is sent to yt-dlp (the formats are under "Más opciones": MP3 and MP4 unless changed there). */
function choices(v) {
  return {
    kind: v.kind,
    quality: v.quality,
    audioQuality: v.audioQuality,
    audioFormat: v.audioFormat || 'mp3',
    videoFormat: v.videoFormat || 'mp4',
    videoCodec: v.videoCodec || '',
  };
}

async function download({ v, progress }) {
  let url;
  try {
    url = new URL(v.url.trim());
  } catch {
    throw new Error('Pega una URL completa, por ejemplo https://…');
  }
  if (ANDROID) return downloadOnPhone(url, v, progress);
  // The first time, the app downloads yt-dlp (see electron/components.js).
  if (DESKTOP) await ensureComponents(['yt-dlp'], progress);
  let response;
  try {
    response = await fetch(`${SERVER}/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.href, ...choices(v) }),
    });
  } catch {
    throw new Error(OFFLINE);
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw new Error(error || `El servidor respondió ${response.status}.`);
  }
  const encoded = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''(.+)$/)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : `descarga.${v.kind === 'audio' ? 'mp3' : 'mp4'}`;
  const type = TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream';
  return { blob: new Blob([await response.blob()], { type }), name };
}

export default [
  {
    id: 'descargar',
    name: 'Descargar video o audio',
    desc: DESKTOP || ANDROID ? 'Descarga un video o su audio desde una URL.' : 'Descarga desde una URL con yt-dlp en tu equipo.',
    cat: 'descargas',
    action: 'Descargar',
    // The published site cannot rely on a server on the visitor's machine, and a phone cannot run one.
    // Its lock card says where the tool does work instead of the generic text.
    desktopOnly: true,
    alsoAndroid: true,
    blocked: () =>
      !DESKTOP &&
      !ANDROID &&
      !['localhost', '127.0.0.1'].includes(location.hostname) &&
      'Solo en las versiones para Windows y Android de TodoEnUno. Descargar de sitios de video necesita un programa en el equipo (yt-dlp); un navegador no puede hacerlo solo.',
    note: ANDROID
      ? 'Se guarda en Descargas/TodoEnUno. La primera descarga tarda un poco más mientras se prepara yt-dlp. Descarga solo contenido que tengas derecho a guardar.'
      : DESKTOP
      ? 'Descarga solo contenido que tengas derecho a guardar.'
      : 'Requiere el servidor local (npm run downloader) con yt-dlp y ffmpeg instalados. Descarga solo contenido que tengas derecho a guardar.',
    fields: [
      { key: 'url', label: 'URL del video', type: 'url', placeholder: 'https://…' },
      {
        key: 'kind',
        label: 'Tipo',
        type: 'select',
        value: 'video',
        options: [
          ['video', 'Video'],
          ['audio', 'Solo audio'],
        ],
      },
      {
        key: 'quality',
        group: '', // with the link and the kind, not under "Salida"
        label: 'Calidad máxima de video',
        when: (v) => v.kind === 'video',
        type: 'select',
        value: '1080',
        options: [
          ['', 'La mejor disponible'],
          ['2160', '2160p (4K)'],
          ['1440', '1440p (2K)'],
          ['1080', '1080p'],
          ['720', '720p'],
          ['480', '480p'],
          ['360', '360p'],
        ],
      },
      {
        key: 'audioQuality',
        group: '', // with the link and the kind, not under "Salida"
        label: 'Calidad del audio',
        // Lossless formats and the original track keep the sound as it is: there is nothing to choose.
        when: (v) => v.kind === 'audio' && LOSSY.has(choices(v).audioFormat),
        type: 'select',
        value: '192',
        options: [
          ['', 'La mejor (variable)'],
          ['320', '320 kbps'],
          ['256', '256 kbps'],
          ['192', '192 kbps'],
          ['160', '160 kbps'],
          ['128', '128 kbps'],
          ['96', '96 kbps'],
          ['64', '64 kbps (voz, pesa muy poco)'],
        ],
      },
      {
        key: 'audioFormat',
        label: 'Formato del audio',
        more: true,
        when: (v) => v.kind === 'audio',
        type: 'select',
        value: 'mp3',
        // The formats of the app's audio tools (tools/media.js), and the track as the site has it.
        options: [
          ['mp3', 'MP3 (se reproduce en todo)'],
          ['m4a', 'M4A (AAC)'],
          ['wav', 'WAV (sin comprimir, pesa mucho)'],
          ['ogg', 'OGG (Vorbis)'],
          ['opus', 'Opus (menos peso, misma calidad)'],
          ['flac', 'FLAC (sin pérdida)'],
          ['best', 'Original, sin convertir'],
        ],
      },
      {
        key: 'videoFormat',
        label: 'Formato del video',
        more: true,
        when: (v) => v.kind === 'video',
        type: 'select',
        value: 'mp4',
        // The formats of "Convertir video" (tools/media.js).
        options: [
          ['mp4', 'MP4 (se reproduce en todo)'],
          ['webm', 'WebM'],
          ['mkv', 'MKV'],
          ['mov', 'MOV'],
          ['avi', 'AVI'],
        ],
        hint: 'WebM y AVI se convierten si el sitio no los ofrece, y eso tarda.',
      },
      {
        key: 'videoCodec',
        label: 'Códec de video',
        // MOV and AVI always get H.264, WebM always VP9: only MP4 and MKV leave a choice.
        more: true,
        when: (v) => v.kind === 'video' && ['mp4', 'mkv'].includes(v.videoFormat),
        type: 'select',
        value: '',
        options: [
          ['', 'El de mejor calidad (AV1 o VP9 si los hay)'],
          ['h264', 'H.264, compatible con todo (a veces solo hasta 1080p)'],
        ],
        hint: 'Los videos en 4K suelen venir en AV1 o VP9, que algunos reproductores antiguos no abren.',
      },
    ],
    panel: infoPanel,
    run: download,
  },
];
