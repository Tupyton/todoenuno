import { DESKTOP } from '../env.js';
import { runFFmpeg, runNative } from '../lib/ffmpeg.js';
import { resultView } from '../tool-page.js';
import { ext, h } from '../ui.js';

const TIME = /^(\d+:){0,2}\d+(\.\d+)?$/;

/** Validates a time written as seconds (90) or [hh:]mm:ss (1:30). Returns null when empty. */
function time(value, label, required = false) {
  const text = String(value).trim();
  if (!text) {
    if (required) throw new Error(`Indica ${label}.`);
    return null;
  }
  if (!TIME.test(text)) throw new Error(`${label} no es válido: usa segundos (90) o mm:ss (1:30).`);
  return text;
}

const range = (start, end) => [...(start ? ['-ss', start] : []), ...(end ? ['-to', end] : [])];

// yuv420p needs even dimensions, so odd sizes are rounded down.
const EVEN = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
const x264 = (crf = 23, filter) => [
  '-vf',
  [filter, EVEN].filter(Boolean).join(','),
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p',
];

/**
 * Scale so the short side is at most `p` pixels (720 = "720p", for horizontal and vertical videos alike),
 * never enlarging.
 */
const shortSide = (p) => `scale=w='if(gte(iw,ih),-2,min(${p},iw))':h='if(gte(iw,ih),min(${p},ih),-2)'`;

/** Quality levels of "Convertir video": x264 CRF, VP8 bitrate, MPEG-4 quantiser. */
const QUALITY = { high: [20, '2.5M', 3], medium: [23, '1M', 5], low: [28, '500k', 8] };

/** FFmpeg arguments to convert into `format` at a quality level, at most `p` short side, with or without sound. */
function videoArgs(format, { quality = 'medium', p = '', audio = true } = {}) {
  const [crf, vp8, q] = QUALITY[quality] || QUALITY.medium;
  const scale = p ? shortSide(p) : null;
  const sound = (codec) => (audio ? ['-c:a', codec] : ['-an']);
  if (format === 'webm') return [...(scale ? ['-vf', scale] : []), '-c:v', 'libvpx', '-b:v', vp8, ...sound('libvorbis')];
  if (format === 'avi') return [...(scale ? ['-vf', scale] : []), '-c:v', 'mpeg4', '-q:v', String(q), ...sound('libmp3lame')];
  return [...x264(crf, scale), ...sound('aac'), ...(format === 'mp4' || format === 'mov' ? ['-movflags', '+faststart'] : [])];
}

/** Seconds of a time already checked by time() ("1:30" → 90), or null. */
const seconds = (t) => (t ? t.split(':').reduce((total, part) => total * 60 + Number(part), 0) : null);

/** -filter:a with fades at the start and end of the cut (afade), or nothing when none was asked. */
async function fades(v, file, start, end) {
  const fadeIn = Number(v.fadeIn) || 0;
  const fadeOut = Number(v.fadeOut) || 0;
  if (!fadeIn && !fadeOut) return [];
  // -ss before the input makes the cut start at 0, so the fade-out needs the cut's own length.
  const length = (seconds(end) ?? (await duration(file))) - (seconds(start) ?? 0);
  const parts = [fadeIn && `afade=t=in:st=0:d=${fadeIn}`, fadeOut && length > 0 && `afade=t=out:st=${Math.max(0, length - fadeOut)}:d=${fadeOut}`];
  return ['-filter:a', parts.filter(Boolean).join(',')];
}

/** Length in seconds of a video or audio file, read by the browser; null when it cannot tell. */
function duration(file) {
  return new Promise((resolve) => {
    const media = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (value) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    media.preload = 'metadata';
    media.onloadedmetadata = () => done(Number.isFinite(media.duration) && media.duration > 0 ? media.duration : null);
    media.onerror = () => done(null);
    media.src = url;
  });
}

const VIDEO_CODECS = {
  mp4: [...x264(), '-c:a', 'aac', '-movflags', '+faststart'],
  mkv: [...x264(), '-c:a', 'aac'],
  mov: [...x264(), '-c:a', 'aac'],
  webm: ['-c:v', 'libvpx', '-b:v', '1M', '-c:a', 'libvorbis'],
  avi: ['-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'libmp3lame'],
};

const AUDIO_CODECS = { mp3: 'libmp3lame', m4a: 'aac', wav: 'pcm_s16le', ogg: 'libvorbis', opus: 'libopus', flac: 'flac' };
const audioCodec = (fmt, kbps) => ['-c:a', AUDIO_CODECS[fmt], ...(fmt === 'wav' || fmt === 'flac' ? [] : ['-b:a', `${kbps}k`])];

const audioFormat = {
  key: 'format',
  label: 'Formato',
  type: 'select',
  value: 'mp3',
  options: [
    ['mp3', 'MP3'],
    ['m4a', 'M4A (AAC)'],
    ['wav', 'WAV'],
    ['ogg', 'OGG (Vorbis)'],
    ['opus', 'Opus'],
    ['flac', 'FLAC'],
  ],
};
const bitrate = {
  key: 'kbps',
  label: 'Calidad (kbps)',
  type: 'select',
  value: '192',
  options: [
    ['64', '64 (voz, pesa muy poco)'],
    ['96', '96'],
    ['128', '128'],
    ['160', '160'],
    ['192', '192'],
    ['256', '256'],
    ['320', '320 (máxima)'],
  ],
  // WAV and FLAC keep every sample: there is no bitrate to choose.
  when: (v) => !['wav', 'flac'].includes(v.format),
};
/** A time field's value in words: "1:30" → "1 min 30 s", or why it cannot be read. */
function timeInWords(text, empty, lead) {
  const t = String(text || '').trim();
  if (!t) return empty;
  if (!TIME.test(t)) return `No se entiende «${t}». Escribe los segundos (90) o minutos:segundos (1:30).`;
  const total = t.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  const [hr, min, sec] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, Math.round((total % 60) * 10) / 10];
  const parts = [hr && `${hr} h`, min && `${min} min`, (sec || !(hr || min)) && `${String(sec).replace('.', ',')} s`].filter(Boolean);
  return `${lead} ${parts.join(' ')}.`;
}

const TIME_HINT = 'Escribe los segundos (90) o minutos:segundos (1:30), o muévelo en la barra de abajo del reproductor.';
const startField = {
  key: 'start',
  label: 'Desde',
  placeholder: 'Por ejemplo: 0:15',
  hint: TIME_HINT,
  explain: (t) => timeInWords(t, 'Vacío: desde el principio.', 'Empieza en'),
};
const endField = {
  key: 'end',
  label: 'Hasta',
  placeholder: 'Por ejemplo: 1:30',
  hint: 'Vacío = hasta el final.',
  explain: (t) => timeInWords(t, 'Vacío: hasta el final.', 'Termina en'),
};

/** atempo accepts 0.5–2 per instance, so larger changes are chained. */
function atempo(factor) {
  const parts = [];
  while (factor > 2) {
    parts.push('atempo=2');
    factor /= 2;
  }
  while (factor < 0.5) {
    parts.push('atempo=0.5');
    factor /= 0.5;
  }
  parts.push(`atempo=${factor}`);
  return parts.join(',');
}

function speedFactor(v) {
  if (!(v.speed >= 0.25 && v.speed <= 4)) throw new Error('La velocidad debe estar entre 0.25 y 4.');
  return v.speed;
}

/** Re-encodes only the audio; the video stream is copied into a container that accepts it. */
function audioOnly(file) {
  const extension = ext(file.name);
  const mp4 = /^(mp4|m4v|mov)$/.test(extension);
  return { codec: ['-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', ...(mp4 ? ['-movflags', '+faststart'] : [])], outExt: mp4 ? extension : 'mkv' };
}

const SIZES = [
  ['1920x1080', 'Horizontal 1080p (1920×1080)'],
  ['1280x720', 'Horizontal 720p (1280×720)'],
  ['854x480', 'Horizontal 480p (854×480)'],
  ['1080x1920', 'Vertical 1080p (1080×1920)'],
  ['720x1280', 'Vertical 720p (720×1280)'],
  ['1080x1350', 'Vertical 4:5 (1080×1350)'],
  ['1080x1080', 'Cuadrado (1080×1080)'],
];

/**
 * Into a w×h frame: stretched, filling it and cutting the edges, fitted with bars of `color`, or fitted
 * over a blurred, enlarged copy of itself (the usual way to put a horizontal video in a vertical post).
 */
function resizeFilter(size, mode, color = 'black', tag = '') {
  const [w, ht] = size.split('x').map((n) => Math.round(Number(n) / 2) * 2);
  if (mode === 'stretch') return `scale=${w}:${ht},setsar=1`;
  if (mode === 'fill') return `scale=${w}:${ht}:force_original_aspect_ratio=increase,crop=${w}:${ht},setsar=1`;
  if (mode === 'blur') {
    // `tag` keeps the inner labels apart when several videos go through one filter graph.
    const [a, b, bg, fg] = ['a', 'b', 'bg', 'fg'].map((n) => `${n}${tag}`);
    return `split[${a}][${b}];[${a}]scale=${w}:${ht}:force_original_aspect_ratio=increase,crop=${w}:${ht},boxblur=20:2[${bg}];[${b}]scale=${w}:${ht}:force_original_aspect_ratio=decrease[${fg}];[${bg}][${fg}]overlay=(W-w)/2:(H-h)/2,setsar=1`;
  }
  return `scale=${w}:${ht}:force_original_aspect_ratio=decrease,pad=${w}:${ht}:(ow-iw)/2:(oh-ih)/2:color=${color.replace('#', '0x')},setsar=1`;
}

function semitones(v) {
  if (!(Math.abs(v.semitones) <= 12)) throw new Error('El cambio de tono debe estar entre -12 y 12 semitonos.');
  if (!v.semitones) throw new Error('Elige un cambio de tono distinto de 0.');
  return v.semitones;
}

const FFMPEG_NOTE = DESKTOP
  ? 'Usa el FFmpeg incluido en la app y, si la hay, la tarjeta gráfica.'
  : 'La primera vez se carga FFmpeg (~7 MB). El proceso usa tu dispositivo: los archivos grandes tardan, sobre todo en el móvil.';

/** Declares an FFmpeg tool. `build(v, file)` returns { pre, args, outExt }. */
const ffmpegTool = ({ build, ...tool }) => ({
  // .opus by name too: some systems give those files no audio type.
  files: { accept: tool.cat === 'audio' ? 'audio/*,video/*,.opus' : 'video/*' },
  note: FFMPEG_NOTE,
  ...tool,
  run: async ({ file, v, progress }) => runFFmpeg({ file, progress, suffix: tool.id.split('-').pop(), ...(await build(v, file)) }),
});

/**
 * Desktop app: shows the screens and windows that can be recorded and tells the app which one was picked.
 * Resolves to false when the user cancels.
 */
async function pickSource(container) {
  const response = await fetch('/api/sources', { method: 'POST' });
  if (!response.ok) throw new Error(await response.text());
  const sources = await response.json();
  return new Promise((resolve) => {
    const done = async (id) => {
      container.replaceChildren();
      if (id) await fetch(`/api/sources/choose?${new URLSearchParams({ id })}`, { method: 'POST' });
      resolve(!!id);
    };
    container.replaceChildren(
      h('p', { class: 'note' }, 'Elige qué quieres grabar:'),
      h(
        'div',
        { class: 'thumbs' },
        sources.map(({ id, name, thumbnail }) =>
          h('button', { type: 'button', class: 'thumb source', title: name, onclick: () => done(id) }, h('img', { src: thumbnail, alt: '' }), h('span', {}, name)),
        ),
      ),
      h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, 'Cancelar'),
    );
  });
}

function renderRecorder(root) {
  let recorder = null;
  let stream = null;
  const out = resultView();
  const status = h('p', { class: 'status', role: 'status' });
  const source = h(
    'select',
    {},
    // Phones have no screen capture API.
    navigator.mediaDevices.getDisplayMedia ? h('option', { value: 'screen' }, 'Pantalla') : null,
    h('option', { value: 'camera' }, 'Cámara y micrófono'),
    h('option', { value: 'mic' }, 'Solo micrófono'),
  );

  function stop() {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    stream?.getTracks().forEach((track) => track.stop());
  }

  async function start() {
    const kind = source.value;
    status.classList.remove('error');
    try {
      if (DESKTOP && kind === 'screen') {
        button.disabled = true;
        const picked = await pickSource(picker).finally(() => (button.disabled = false));
        if (!picked) return;
      }
      stream =
        kind === 'screen'
          ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
          : await navigator.mediaDevices.getUserMedia({ audio: true, video: kind === 'camera' });
    } catch (error) {
      status.classList.add('error');
      status.textContent = error.name === 'NotAllowedError' ? 'Permiso denegado o captura cancelada.' : `No se pudo iniciar la captura: ${error.message}`;
      return;
    }
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      const type = recorder.mimeType.split(';')[0] || (kind === 'mic' ? 'audio/webm' : 'video/webm');
      const extension = type.includes('mp4') ? 'mp4' : type.includes('ogg') ? 'ogg' : 'webm';
      out.show({ blob: new Blob(chunks, { type }), name: `grabacion.${extension}` });
      button.textContent = 'Iniciar grabación';
      source.disabled = false;
      status.textContent = '';
    };
    // The browser's own "stop sharing" control ends the track without going through our button.
    stream.getTracks().forEach((track) => track.addEventListener('ended', stop));
    recorder.start();
    out.clear();
    button.textContent = 'Detener grabación';
    source.disabled = true;
    status.textContent = 'Grabando…';
  }

  const button = h(
    'button',
    { type: 'button', class: 'btn primary', onclick: () => (recorder?.state === 'recording' ? stop() : start()) },
    'Iniciar grabación',
  );
  const picker = h('div', { class: 'source-picker' });
  root.append(h('div', { class: 'fields' }, h('label', { class: 'field' }, h('span', {}, 'Fuente'), source)), button, picker, status, out.el);
  return () => {
    if (recorder) recorder.onstop = null;
    stop();
    out.clear();
  };
}

export default [
  ffmpegTool({
    id: 'video-recortar',
    name: 'Recortar video',
    desc: 'Corta un fragmento indicando inicio y fin.',
    cat: 'video',
    action: 'Recortar',
    timeline: { start: 'start', end: 'end' },
    fields: [
      startField,
      endField,
      { key: 'exact', label: 'Corte exacto (recodifica, más lento)', type: 'checkbox', hint: 'Sin marcar: instantáneo, pero el corte cae en el fotograma clave más cercano.' },
      { key: 'fadeIn', label: 'Entrada desde negro (s)', type: 'number', min: 0, max: 10, step: 0.5, value: 0, when: (v) => v.exact },
      { key: 'fadeOut', label: 'Salida a negro (s)', type: 'number', min: 0, max: 10, step: 0.5, value: 0, when: (v) => v.exact },
    ],
    async build(v, file) {
      const [start, end] = [time(v.start, 'El inicio'), time(v.end, 'El fin')];
      const pre = range(start, end);
      if (!pre.length) throw new Error('Indica el inicio, el fin o ambos.');
      if (!v.exact) return { pre, args: ['-c', 'copy', '-avoid_negative_ts', 'make_zero'], outExt: ext(file.name) || 'mp4' };
      const sound = await fades(v, file, start, end);
      if (!sound.length) return { pre, args: VIDEO_CODECS.mp4, outExt: 'mp4' };
      // The same fades for the picture: from and to black.
      const picture = sound[1].replaceAll('afade', 'fade');
      return { pre, args: [...x264(23, picture), ...sound, '-c:a', 'aac', '-movflags', '+faststart'], outExt: 'mp4' };
    },
  }),
  ffmpegTool({
    id: 'video-convertir',
    name: 'Convertir video',
    desc: 'Cambia entre MP4, WebM, MKV, MOV y AVI.',
    cat: 'video',
    action: 'Convertir',
    fields: [
      {
        key: 'format',
        label: 'Formato',
        type: 'select',
        value: 'mp4',
        options: [
          ['mp4', 'MP4 (H.264)'],
          ['webm', 'WebM (VP8, muy lento)'],
          ['mkv', 'MKV (H.264)'],
          ['mov', 'MOV (H.264)'],
          ['avi', 'AVI (MPEG-4)'],
        ],
      },
      {
        key: 'quality',
        label: 'Calidad',
        type: 'select',
        value: 'medium',
        options: [
          ['high', 'Alta (pesa más)'],
          ['medium', 'Media'],
          ['low', 'Baja (pesa poco)'],
        ],
      },
      {
        key: 'p',
        label: 'Resolución máxima',
        type: 'select',
        value: '',
        options: [
          ['', 'La original'],
          ['2160', '4K (2160p)'],
          ['1080', '1080p'],
          ['720', '720p'],
          ['480', '480p'],
        ],
      },
      { key: 'audio', label: 'Conservar el audio', type: 'checkbox', value: true },
    ],
    build: (v) => ({ args: videoArgs(v.format, { quality: v.quality, p: v.p, audio: v.audio !== false }), outExt: v.format }),
  }),
  ffmpegTool({
    id: 'video-comprimir',
    name: 'Comprimir video',
    desc: 'Reduce el peso por calidad o hasta un tamaño en MB (para WhatsApp, correo…).',
    cat: 'video',
    action: 'Comprimir',
    fields: [
      {
        key: 'mode', group: 'Compresión',
        label: 'Cómo comprimir',
        type: 'select',
        value: 'quality',
        options: [
          ['quality', 'Elegir la compresión'],
          ['size', 'Que pese como máximo…'],
        ],
      },
      { key: 'crf', group: 'Compresión', label: 'Compresión (CRF)', type: 'range', min: 18, max: 40, value: 28, hint: 'Más alto = menos peso y menos calidad. 23 se ve casi igual.', when: (v) => v.mode !== 'size' },
      { key: 'mb', group: 'Compresión', label: 'Peso máximo (MB)', type: 'number', min: 1, step: 'any', value: 16, hint: 'WhatsApp: 16 MB para enviarlo como video. Correo: unos 25 MB.', when: (v) => v.mode === 'size' },
      {
        key: 'height', group: 'Compresión',
        label: 'Resolución máxima',
        type: 'select',
        value: '',
        options: [
          ['', 'Original'],
          ['1080', '1080p'],
          ['720', '720p'],
          ['480', '480p'],
          ['360', '360p'],
        ],
      },
      {
        key: 'abr',
        label: 'Audio',
        type: 'select',
        value: '128',
        options: [
          ['160', '160 kbps'],
          ['128', '128 kbps'],
          ['96', '96 kbps'],
          ['64', '64 kbps (voz)'],
          ['none', 'Sin audio'],
        ],
      },
    ],
    async build(v, file) {
      const audio = v.abr === 'none' ? ['-an'] : ['-c:a', 'aac', '-b:a', `${v.abr || 128}k`];
      const scale = v.height && shortSide(v.height);
      if (v.mode !== 'size') return { args: [...x264(v.crf, scale), ...audio, '-movflags', '+faststart'], outExt: 'mp4' };
      if (!(v.mb > 0)) throw new Error('Indica el peso máximo en MB.');
      const seconds = await duration(file);
      if (!seconds) throw new Error('No se pudo leer la duración del video para calcular la compresión.');
      // The whole budget in kilobits, minus the sound and an 8 % margin for the container and rate control.
      const total = (v.mb * 8192 * 0.92) / seconds;
      const video = Math.floor(total - (v.abr === 'none' ? 0 : Number(v.abr || 128)));
      if (video < 80) throw new Error(`Para ${v.mb} MB el video quedaría demasiado comprimido. Prueba con más MB, menos audio o recórtalo antes.`);
      const rate = ['-b:v', `${video}k`, '-maxrate', `${Math.round(video * 1.2)}k`, '-bufsize', `${video * 2}k`];
      const args = x264(23, scale).filter((a, i, all) => a !== '-crf' && all[i - 1] !== '-crf');
      return { args: [...args, ...rate, ...audio, '-movflags', '+faststart'], outExt: 'mp4' };
    },
  }),
  ffmpegTool({
    id: 'video-audio',
    name: 'Extraer audio de video',
    desc: 'Guarda la pista de audio como MP3, M4A, WAV, OGG o FLAC.',
    cat: 'video',
    action: 'Extraer audio',
    fields: [audioFormat, bitrate],
    build: (v) => ({ args: ['-vn', ...audioCodec(v.format, v.kbps)], outExt: v.format }),
  }),
  ffmpegTool({
    id: 'video-silenciar',
    name: 'Quitar audio de video',
    desc: 'Deja el video sin sonido, sin recodificar.',
    cat: 'video',
    action: 'Quitar audio',
    build: (v, file) => ({ args: ['-an', '-c:v', 'copy'], outExt: ext(file.name) || 'mp4' }),
  }),
  ffmpegTool({
    id: 'video-gif',
    name: 'Video a GIF',
    desc: 'Convierte un fragmento de video en un GIF animado.',
    cat: 'video',
    action: 'Crear GIF',
    timeline: { start: 'start', length: 'duration' },
    fields: [
      { ...startField, group: 'Fragmento' },
      { key: 'duration', group: 'Fragmento', label: 'Duración (s)', type: 'number', min: 0.1, step: 0.1, value: 5 },
      { key: 'fps', group: 'Imagen', label: 'Fotogramas por segundo', type: 'number', min: 1, max: 30, value: 12 },
      { key: 'width', group: 'Imagen', label: 'Ancho (px)', type: 'number', min: 16, value: 480 },
      {
        key: 'loop', group: 'Imagen',
        label: 'Repetición',
        type: 'select',
        value: '0',
        options: [
          ['0', 'Sin fin'],
          ['-1', 'Una sola vez'],
          ['2', '3 veces'],
        ],
      },
      { key: 'speed', group: 'Fragmento', label: 'Velocidad', type: 'select', value: '1', options: [['0.5', '0,5×'], ['1', 'Normal'], ['1.5', '1,5×'], ['2', '2×']] },
    ],
    build(v) {
      if (!(v.duration > 0) || !(v.fps > 0) || !(v.width > 0)) throw new Error('Duración, fotogramas y ancho deben ser mayores que cero.');
      const start = time(v.start, 'El inicio');
      return {
        pre: [...(start ? ['-ss', start] : []), '-t', String(v.duration)],
        args: [
          '-vf',
          `setpts=PTS/${Number(v.speed) || 1},fps=${v.fps},scale=${v.width}:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse`,
          '-loop',
          String(v.loop ?? 0),
        ],
        outExt: 'gif',
      };
    },
  }),
  ffmpegTool({
    id: 'video-velocidad',
    name: 'Cambiar velocidad de video',
    desc: 'Acelera o ralentiza video y audio.',
    cat: 'video',
    action: 'Aplicar',
    fields: [
      {
        key: 'preset',
        label: 'Velocidad',
        type: 'select',
        value: '2',
        options: [
          ['0.25', '0,25× (cámara muy lenta)'],
          ['0.5', '0,5× (cámara lenta)'],
          ['0.75', '0,75×'],
          ['1.25', '1,25×'],
          ['1.5', '1,5×'],
          ['2', '2× (el doble de rápido)'],
          ['3', '3×'],
          ['4', '4× (timelapse)'],
          ['custom', 'Otra…'],
        ],
      },
      { key: 'speed', label: 'Velocidad exacta', type: 'number', min: 0.25, max: 4, step: 0.05, value: 2, hint: 'Entre 0.25 y 4.', when: (v) => v.preset === 'custom' },
      { key: 'mute', label: 'Quitar el audio', type: 'checkbox', value: false },
    ],
    build(v) {
      const speed = speedFactor(v.preset && v.preset !== 'custom' ? { speed: Number(v.preset) } : v);
      const sound = v.mute ? ['-an'] : ['-filter:a', atempo(speed), '-c:a', 'aac'];
      return { args: [...x264(23, `setpts=PTS/${speed}`), ...sound, '-movflags', '+faststart'], outExt: 'mp4' };
    },
  }),
  ffmpegTool({
    id: 'video-rotar',
    name: 'Rotar video',
    desc: 'Gira o voltea un video.',
    cat: 'video',
    action: 'Rotar',
    fields: [
      {
        key: 'filter',
        label: 'Transformación',
        type: 'select',
        value: 'transpose=1',
        options: [
          ['transpose=1', '90° a la derecha'],
          ['transpose=2', '90° a la izquierda'],
          ['hflip,vflip', '180°'],
          ['hflip', 'Espejo horizontal'],
          ['vflip', 'Espejo vertical'],
        ],
      },
    ],
    build: (v) => ({ args: [...x264(23, v.filter), '-c:a', 'copy'], outExt: 'mp4' }),
  }),
  ffmpegTool({
    id: 'video-fotograma',
    name: 'Capturar fotograma',
    desc: 'Guarda un instante del video como imagen PNG.',
    cat: 'video',
    action: 'Capturar',
    timeline: { at: 'at' },
    fields: [
      { key: 'at', label: 'Momento del video', value: '0', hint: TIME_HINT, explain: (t) => timeInWords(t, 'Escribe un momento del video.', 'La foto se toma en') },
      {
        key: 'format',
        label: 'Formato',
        type: 'select',
        value: 'png',
        options: [
          ['png', 'PNG (sin pérdida)'],
          ['jpg', 'JPG (pesa menos)'],
          ['webp', 'WebP (pesa menos)'],
        ],
      },
    ],
    build: (v) => ({
      pre: ['-ss', time(v.at, 'El instante', true)],
      args: ['-frames:v', '1', ...(v.format === 'jpg' ? ['-q:v', '2'] : v.format === 'webp' ? ['-c:v', 'libwebp', '-quality', '90'] : [])],
      outExt: ['jpg', 'webp'].includes(v.format) ? v.format : 'png',
    }),
  }),
  ffmpegTool({
    id: 'video-bucle',
    name: 'Repetir video en bucle',
    desc: 'Repite un video varias veces seguidas, sin recomprimir.',
    cat: 'video',
    action: 'Repetir',
    fields: [{ key: 'times', label: 'Veces en total', type: 'number', min: 2, max: 50, value: 3 }],
    build(v, file) {
      if (!(v.times >= 2 && v.times <= 50)) throw new Error('Elige entre 2 y 50 repeticiones.');
      return { pre: ['-stream_loop', String(v.times - 1)], args: ['-c', 'copy'], outExt: ext(file.name) || 'mp4' };
    },
  }),
  ffmpegTool({
    id: 'video-volumen',
    name: 'Volumen de video',
    desc: 'Sube o baja el volumen de un video sin tocar la imagen.',
    cat: 'video',
    action: 'Aplicar',
    fields: [
      { key: 'volume', label: 'Volumen (%)', type: 'range', min: 0, max: 400, step: 5, value: 150 },
      { key: 'even', label: 'Igualar el volumen (las partes bajas suben, las altas no saturan)', type: 'checkbox', value: false },
    ],
    build(v, file) {
      const { codec, outExt } = audioOnly(file);
      const filter = [v.even && 'dynaudnorm=f=250:g=15', `volume=${v.volume / 100}`, 'alimiter=limit=0.98'].filter(Boolean).join(',');
      return { args: ['-map', '0:v', '-map', '0:a', '-filter:a', filter, ...codec], outExt };
    },
  }),
  ffmpegTool({
    id: 'video-redimensionar',
    name: 'Redimensionar video',
    desc: 'Cambia el tamaño a uno estándar: horizontal, vertical o cuadrado.',
    cat: 'video',
    action: 'Redimensionar',
    fields: [
      { key: 'size', label: 'Tamaño', type: 'select', value: '1280x720', options: [...SIZES, ['custom', 'Otro tamaño…']] },
      { key: 'width', label: 'Ancho (px)', type: 'number', min: 16, max: 7680, value: 1280, when: (v) => v.size === 'custom' },
      { key: 'height', label: 'Alto (px)', type: 'number', min: 16, max: 7680, value: 720, when: (v) => v.size === 'custom' },
      {
        key: 'mode',
        label: 'Si la forma no coincide',
        type: 'select',
        value: 'fit',
        options: [
          ['fit', 'Encajar con bandas'],
          ['blur', 'Encajar sobre el mismo video desenfocado'],
          ['fill', 'Llenar recortando los bordes'],
          ['stretch', 'Estirar'],
        ],
      },
      { key: 'bars', label: 'Color de las bandas', type: 'color', value: '#000000', when: (v) => v.mode === 'fit' },
    ],
    build(v) {
      const size = v.size === 'custom' ? `${v.width}x${v.height}` : v.size;
      if (v.size === 'custom' && !(v.width >= 16 && v.height >= 16)) throw new Error('Indica el ancho y el alto.');
      return { args: [...x264(23, resizeFilter(size, v.mode, v.bars)), '-c:a', 'aac', '-movflags', '+faststart'], outExt: 'mp4' };
    },
  }),
  {
    ...ffmpegTool({
      id: 'video-estabilizar',
      name: 'Estabilizar video',
      desc: 'Reduce el temblor de un video grabado a mano.',
      cat: 'video',
      action: 'Estabilizar',
      build: () => ({ args: [...x264(23, 'deshake'), '-c:a', 'aac', '-movflags', '+faststart'], outExt: 'mp4' }),
    }),
    ...(DESKTOP && {
      note: 'Analiza el video en dos pasadas para un resultado más suave. Puede tardar varios minutos.',
      run: ({ file }) => runNative({ file, job: 'stabilize', outExt: 'mp4', suffix: 'estabilizar' }),
    }),
    ...(!DESKTOP && {
      note: `${FFMPEG_NOTE} Es un proceso lento en el navegador; la versión para Windows usa un estabilizador mejor y más rápido.`,
    }),
  },
  {
    id: 'grabar',
    name: 'Grabar pantalla, cámara o micrófono',
    desc: 'Graba desde el navegador y descarga el resultado.',
    cat: 'video',
    blocked: () =>
      !(navigator.mediaDevices?.getUserMedia && window.MediaRecorder) && 'Este navegador no permite grabar desde la web.',
    render: renderRecorder,
  },
  ffmpegTool({
    id: 'audio-convertir',
    name: 'Convertir audio',
    desc: 'Cambia entre MP3, M4A, WAV, OGG, Opus y FLAC.',
    cat: 'audio',
    action: 'Convertir',
    fields: [audioFormat, bitrate],
    build: (v) => ({ args: ['-vn', ...audioCodec(v.format, v.kbps)], outExt: v.format }),
  }),
  ffmpegTool({
    id: 'audio-recortar',
    name: 'Recortar audio',
    desc: 'Corta un fragmento de un audio.',
    cat: 'audio',
    action: 'Recortar',
    timeline: { start: 'start', end: 'end' },
    fields: [
      startField,
      endField,
      { key: 'fadeIn', label: 'Entrada suave (s)', type: 'number', min: 0, max: 30, step: 0.5, value: 0 },
      { key: 'fadeOut', label: 'Salida suave (s)', type: 'number', min: 0, max: 30, step: 0.5, value: 0 },
      audioFormat,
      bitrate,
    ],
    async build(v, file) {
      const [start, end] = [time(v.start, 'El inicio'), time(v.end, 'El fin')];
      const pre = range(start, end);
      if (!pre.length) throw new Error('Indica el inicio, el fin o ambos.');
      return { pre, args: ['-vn', ...(await fades(v, file, start, end)), ...audioCodec(v.format, v.kbps)], outExt: v.format };
    },
  }),
  ffmpegTool({
    id: 'audio-ajustar',
    name: 'Volumen y velocidad de audio',
    desc: 'Sube o baja el volumen y cambia la velocidad.',
    cat: 'audio',
    action: 'Aplicar',
    fields: [
      { key: 'volume', label: 'Volumen (%)', type: 'range', min: 0, max: 400, step: 5, value: 150 },
      { key: 'speed', label: 'Velocidad', type: 'number', min: 0.25, max: 4, step: 0.05, value: 1, hint: 'Entre 0.25 y 4. 1,25 o 1,5 para escuchar clases y audios más rápido.' },
      { key: 'chipmunk', label: 'Cambiar también el tono (como un disco acelerado)', type: 'checkbox', value: false, when: (v) => v.speed !== 1 },
      audioFormat,
      bitrate,
    ],
    build(v) {
      const speed = speedFactor(v);
      // atempo keeps the voice as it is; asetrate plays the samples faster, so it also goes higher.
      const tempo = v.chipmunk ? `aresample=48000,asetrate=${Math.round(48000 * speed)},aresample=48000` : atempo(speed);
      return { args: ['-vn', '-filter:a', `volume=${v.volume / 100},${tempo},alimiter=limit=0.98`, ...audioCodec(v.format, v.kbps)], outExt: v.format };
    },
  }),
  ffmpegTool({
    id: 'audio-invertir',
    name: 'Invertir audio',
    desc: 'Reproduce un audio al revés.',
    cat: 'audio',
    action: 'Invertir',
    fields: [audioFormat, bitrate],
    build: (v) => ({ args: ['-vn', '-filter:a', 'areverse', ...audioCodec(v.format, v.kbps)], outExt: v.format }),
  }),
  {
    ...ffmpegTool({
      id: 'audio-tono',
      name: 'Cambiar tono de audio',
      desc: 'Hace la voz o la música más aguda o más grave sin cambiar la velocidad.',
      cat: 'audio',
      action: 'Cambiar tono',
      fields: [
        { key: 'semitones', label: 'Semitonos', type: 'range', min: -12, max: 12, step: 1, value: 3, hint: 'Positivo = más agudo. 12 = una octava.' },
        audioFormat,
        bitrate,
      ],
      build(v) {
        const factor = 2 ** (semitones(v) / 12);
        // Playing the samples faster raises the pitch; atempo then restores the original speed.
        return { args: ['-vn', '-filter:a', `aresample=48000,asetrate=${48000 * factor},aresample=48000,${atempo(1 / factor)}`, ...audioCodec(v.format, v.kbps)], outExt: v.format };
      },
    }),
    ...(DESKTOP && {
      note: 'Usa Rubber Band, que conserva el timbre natural de la voz.',
      run: ({ file, v }) =>
        runNative({ file, job: 'pitch', params: { semitones: semitones(v), format: v.format, kbps: v.kbps }, outExt: v.format, suffix: 'tono' }),
    }),
  },
  ffmpegTool({
    id: 'audio-ecualizador',
    name: 'Ecualizador',
    desc: 'Ajusta graves, medios y agudos de un audio.',
    cat: 'audio',
    action: 'Aplicar',
    fields: [
      {
        key: 'preset', group: 'Sonido',
        label: 'Estilo',
        type: 'select',
        value: 'custom',
        options: [
          ['custom', 'A mi gusto (los controles de abajo)'],
          ['bass', 'Más graves'],
          ['voice', 'Voz más clara (podcast, clases)'],
          ['bright', 'Más brillo'],
          ['phone', 'Altavoz de teléfono'],
          ['radio', 'Radio antigua'],
          ['less-bass', 'Menos graves (quitar retumbe)'],
        ],
      },
      { key: 'bass', group: 'Sonido', label: 'Graves (dB)', type: 'range', min: -15, max: 15, step: 1, value: 4, when: (v) => v.preset === 'custom' || !v.preset },
      { key: 'mid', group: 'Sonido', label: 'Medios (dB)', type: 'range', min: -15, max: 15, step: 1, value: 0, when: (v) => v.preset === 'custom' || !v.preset },
      { key: 'treble', group: 'Sonido', label: 'Agudos (dB)', type: 'range', min: -15, max: 15, step: 1, value: 0, when: (v) => v.preset === 'custom' || !v.preset },
      audioFormat,
      bitrate,
    ],
    build: (v) => {
      const [bass, mid, treble] = EQ_PRESETS[v.preset] || [v.bass, v.mid, v.treble];
      // "phone" and "radio" also cut what those speakers cannot play.
      const band = { phone: 'highpass=f=300,lowpass=f=3400,', radio: 'highpass=f=200,lowpass=f=5000,' }[v.preset] || '';
      return {
        args: [
          '-vn',
          '-filter:a',
          `${band}bass=g=${bass}:f=100,equalizer=f=1000:t=q:w=1:g=${mid},treble=g=${treble}:f=8000,alimiter=limit=0.98`,
          ...audioCodec(v.format, v.kbps),
        ],
        outExt: v.format,
      };
    },
  }),
];

/** Graves, medios, agudos (dB) of the equalizer's styles. */
const EQ_PRESETS = { bass: [8, 0, 1], voice: [-4, 4, 3], bright: [0, 1, 6], phone: [-6, 6, -6], radio: [-3, 5, -3], 'less-bass': [-8, 0, 0] };

export { timeInWords, TIME_HINT, resizeFilter, ffmpegTool, FFMPEG_NOTE, time, range, x264, audioCodec, audioFormat, bitrate, startField, endField };
